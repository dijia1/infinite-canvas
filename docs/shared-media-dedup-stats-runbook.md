# 历史重复文件统计：执行方案

本文是 [shared-media-dedup-plan.md](shared-media-dedup-plan.md) 步骤 1 的执行说明，交给执行人在生产环境运行。写于 2026-12-08。

目的：弄清以前「发送副本」复制出来的重复文件有多少，占多少空间。结果用来决定要不要做合并。

## 1. 范围

| 做 | 不做 |
|---|---|
| 第 3 节的一组只读查询 | 任何写入、迁移、重启、配置改动 |
| 第 4 节的 OSS 抽样核对，只读取文件信息 | 下载以外的 OSS 操作：不复制、不删除、不改属性 |
| 按第 5 节的格式回报汇总数字 | 合并、清理、补校验值。这些等用户看过结果再定 |

## 2. 执行约束

1. 全部查询放在一个只读事务里执行。第 3 节的脚本已经带了 `BEGIN READ ONLY` 和结尾的 `ROLLBACK`，按原样执行，不拆开。
2. 脚本设了 30 秒的单条语句超时。超时就停下并回报，不要调大后重试。
3. 用应用自己的数据库账号连接，这样默认就在应用的专属 schema 里。脚本第一条查询会显示当前 schema 和 `media` 的行数。看不到 `media` 表就停下并回报。
4. 连接信息只在执行环境里使用。回报里不出现连接串、密码、密钥。
5. 回报只含汇总数字。不出现用户编号、文件名、素材编号、签名地址。
6. 服务器上不留脚本和输出文件。临时文件用完即删。
7. 时间不限，查询量很小。`media` 表全表读取 7 次，没有写锁。

## 3. 数据库查询

下面的脚本已在临时的 PostgreSQL 17 里用假数据验证过语法和结果。没有在真实数据上执行过。

```sql
BEGIN READ ONLY;
SET LOCAL statement_timeout = '30s';

-- 0. 确认连接位置
SELECT current_schema() AS schema, COUNT(*) AS media_rows FROM media;

-- A. 全部文件
SELECT COUNT(*) AS active_files,
       COALESCE(SUM(bytes), 0) AS total_bytes,
       pg_size_pretty(COALESCE(SUM(bytes), 0)) AS total_size
FROM (
    SELECT DISTINCT ON (object_key) object_key, bytes
    FROM media
    WHERE cleanup_status = 'active'
    ORDER BY object_key
) files;

-- B. 重复文件，按图片和视频分开
WITH files AS (
    SELECT DISTINCT object_key, object_etag, bytes, content_type
    FROM media
    WHERE cleanup_status = 'active' AND object_etag <> '' AND bytes > 0
),
duplicate_groups AS (
    SELECT object_etag, bytes, content_type, COUNT(*) AS copies
    FROM files
    GROUP BY object_etag, bytes, content_type
    HAVING COUNT(*) > 1
)
SELECT CASE WHEN content_type LIKE 'video/%' THEN '视频' ELSE '图片' END AS kind,
       COUNT(*) AS duplicate_groups,
       SUM(copies - 1) AS redundant_files,
       SUM((copies - 1) * bytes) AS redundant_bytes,
       pg_size_pretty(SUM((copies - 1) * bytes)) AS redundant_size
FROM duplicate_groups
GROUP BY 1
ORDER BY 1;

-- C. 没有校验值、无法参与比对的文件
SELECT COUNT(*) AS files_without_checksum,
       COALESCE(SUM(bytes), 0) AS total_bytes,
       pg_size_pretty(COALESCE(SUM(bytes), 0)) AS total_size
FROM (
    SELECT DISTINCT ON (object_key) object_key, bytes
    FROM media
    WHERE cleanup_status = 'active' AND COALESCE(object_etag, '') = ''
    ORDER BY object_key
) files;

-- D. 重复来自哪里：跨用户的更可能是发送副本，同一用户的是重复上传或重复生成
WITH files AS (
    SELECT object_key, MIN(object_etag) AS object_etag, MIN(bytes) AS bytes,
           MIN(content_type) AS content_type, MIN(owner_uid) AS owner_uid
    FROM media
    WHERE cleanup_status = 'active' AND object_etag <> '' AND bytes > 0
    GROUP BY object_key
),
duplicate_groups AS (
    SELECT object_etag, bytes, content_type, COUNT(*) AS copies, COUNT(DISTINCT owner_uid) AS owners
    FROM files
    GROUP BY object_etag, bytes, content_type
    HAVING COUNT(*) > 1
)
SELECT CASE WHEN owners > 1 THEN '跨用户' ELSE '同一用户' END AS scope,
       COUNT(*) AS duplicate_groups,
       SUM(copies - 1) AS redundant_files,
       pg_size_pretty(SUM((copies - 1) * bytes)) AS redundant_size
FROM duplicate_groups
GROUP BY 1
ORDER BY 1;

-- E. 多余文件是哪个月产生的：每组最早的一份算原件，其余按创建月份统计
WITH files AS (
    SELECT object_key, MIN(object_etag) AS object_etag, MIN(bytes) AS bytes,
           MIN(content_type) AS content_type, MIN(created_at) AS created_at
    FROM media
    WHERE cleanup_status = 'active' AND object_etag <> '' AND bytes > 0
    GROUP BY object_key
),
ranked AS (
    SELECT bytes, created_at,
           ROW_NUMBER() OVER (PARTITION BY object_etag, bytes, content_type ORDER BY created_at, object_key) AS position
    FROM files
)
SELECT left(created_at, 7) AS month,
       COUNT(*) AS redundant_files,
       pg_size_pretty(SUM(bytes)) AS redundant_size
FROM ranked
WHERE position > 1
GROUP BY 1
ORDER BY 1;

-- F. 每组有几份
WITH files AS (
    SELECT DISTINCT object_key, object_etag, bytes, content_type
    FROM media
    WHERE cleanup_status = 'active' AND object_etag <> '' AND bytes > 0
),
duplicate_groups AS (
    SELECT object_etag, bytes, content_type, COUNT(*) AS copies
    FROM files
    GROUP BY object_etag, bytes, content_type
    HAVING COUNT(*) > 1
)
SELECT CASE WHEN copies = 2 THEN '1: 2 份'
            WHEN copies <= 5 THEN '2: 3 到 5 份'
            WHEN copies <= 10 THEN '3: 6 到 10 份'
            ELSE '4: 10 份以上' END AS group_size,
       COUNT(*) AS duplicate_groups,
       SUM(copies - 1) AS redundant_files,
       pg_size_pretty(SUM((copies - 1) * bytes)) AS redundant_size
FROM duplicate_groups
GROUP BY 1
ORDER BY 1;

-- G. 已经共用同一个文件的记录数。共用开关打开之前应为 0
SELECT COUNT(*) - COUNT(DISTINCT object_key) AS rows_sharing_a_file
FROM media
WHERE cleanup_status = 'active';

ROLLBACK;
```

怎么读结果：

- B 的 `redundant_size` 是合并后能省下的空间上限。
- C 的数量很大时，B 偏低。回报里要写明。
- D 的「跨用户」是发送副本的近似值。两个人各自上传同一张图也会算进去。
- E 能看出重复是不是还在增长。
- G 不为 0 而开关还没打开时，停下并回报。

## 4. OSS 抽样核对

合并依赖一个前提：校验值相同，内容就相同。这一点还没有在这个存储桶里验证过。

做法：

1. 从 B 的重复组里取样：图片 5 组，视频 3 组，每组取全部文件。取样查询另写，同样放在只读事务里。取出的文件名和版本号只在执行环境里使用。
2. 对每个文件按版本号读取文件信息。只发读取文件信息的请求，不下载、不复制。
3. 对每组比较这几项：

| 项目 | 看什么 |
|---|---|
| 大小 | 与数据库一致，组内相同 |
| ETag | 与数据库一致，组内相同 |
| ETag 的形式 | 是否带连字符。带连字符表示分片上传，这时 ETag 不是内容的 MD5 |
| CRC64 | 组内相同。响应头是 `x-oss-hash-crc64ecma` |
| 服务端加密 | 响应里有没有 `x-oss-server-side-encryption`。有就记下取值 |

4. 再取 2 组图片，把组内文件下载到临时目录逐字节比对，比完即删。这一步确认「ETag 和 CRC64 都相同」确实等于「内容相同」。

任何一项不一致就记下来，不做处理。

## 5. 回报格式

```
执行时间：
schema 是否正确、media 行数：
开关 CANVAS_SHARE_REUSE_FILES_ENABLED 当前是否打开：

A 全部文件：      个，      （字节数      ）
B 图片重复：      组，多余      个，
B 视频重复：      组，多余      个，
  重复占全部空间的比例：      %
C 没有校验值：      个，
D 跨用户：      组，多余      个，
D 同一用户：      组，多余      个，
E 按月：（表）
F 每组份数：（表）
G 已共用的记录数：

OSS 抽样：
  图片 5 组：一致 / 不一致（哪一项）
  视频 3 组：一致 / 不一致（哪一项）
  ETag 是否带连字符：
  是否有服务端加密：
  逐字节比对 2 组：一致 / 不一致

有没有超时、报错或跳过的步骤：
```

## 6. 拿到结果之后怎么判断

| 结果 | 建议 |
|---|---|
| 重复占比低于 10%，或者绝对值很小 | 不做合并。历史文件保持原样 |
| 重复占比高，C 的数量小，抽样全部一致 | 进入 [shared-media-dedup-plan.md](shared-media-dedup-plan.md) 的步骤 2 |
| C 的数量大 | 先补校验值，再重新统计 |
| 抽样有不一致，或者 ETag 带连字符，或者开了服务端加密 | 不能只靠 ETag 合并。改为每组都比对 CRC64 或内容，方案要先调整 |

这条 10% 的线由用户决定。

## 7. 停下并回报的情况

- 看不到 `media` 表，或者列名对不上。
- 任何一条查询超时。
- G 不为 0 而共用开关没有打开。
- 读取文件信息时大量文件不存在。这说明数据库和 OSS 不一致，属于另一个问题。
