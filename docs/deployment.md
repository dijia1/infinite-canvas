# Portal 生产部署

无限画板以私有 GHCR 镜像部署到 Portal Gateway 后方。浏览器访问入口是：

```text
https://www.semetaloa.com/apps/infinite-canvas/canvas
```

应用容器不公开宿主机端口（本地 Compose 同样不配置 `ports`）；Portal Gateway 负责登录、应用访问权限和带签名的身份注入。应用在本地验证签名，不信任仅有明文身份头的请求。

## 启动与恢复

应用启动先等待数据库连接，最长 60 秒，每次连接尝试最多 2 秒；连接失败不会提前触发数据库迁移或任务 Worker。连接恢复后才按原有顺序初始化，密码或数据库名错误会直接失败。

容器等待 Go API 的 `/api/healthz` 就绪后才启动前端，整体就绪等待最多 120 秒。任一子进程退出会停止另一个进程并以失败状态退出容器，由现有 `restart: unless-stopped` 策略重启。正常停止会向两个进程发送 SIGTERM，8 秒后仍未退出的进程会被终止。该机制不重新提交任务，任务恢复仍使用现有状态与上游任务 ID。

本地更新应用（保留现有数据库和数据目录）：先核对 `.env` 的数据库目标并备份应用 schema，再运行下面的入口。脚本先构建新镜像，使用新镜像执行 `/app/migrate`，迁移成功后才更新 `app`；构建或迁移失败会立即停止。仅运行 `up --build` 不会执行迁移，数据库可连接的健康检查也不能证明新字段已存在。

```bash
cd /Users/Admin/codexprogram/infinite-canvas
bash scripts/rebuild-local.sh
docker compose -f docker-compose.local.yml ps app
docker compose -f docker-compose.local.yml logs --tail=100 app
```

若只是旧版本在 Docker 同时启动时后端退出，数据库恢复健康后可用 `docker compose -f docker-compose.local.yml restart app` 临时恢复。新版镜像会管理前后端退出联动；健康检查失败本身不会触发 Docker 重启，不能把 healthcheck 当作进程监护。

## 开启画布素材收藏

先使用迁移入口发布支持 `canvas_material_favorites` 表及删除保护的兼容镜像。确认线上运行和回退候选镜像均包含删除保护后，再设置 `CANVAS_MATERIAL_FAVORITES_ENABLED=true`，使用现有镜像重新创建 `app` 容器并检查健康状态。

首次创建收藏后，兼容镜像是回退的最低版本。关闭开关会暂停新增收藏，已有收藏仍可查看、取消并继续保护素材。旧镜像的删除代码无法识别收藏引用，不能作为回退候选。

## OSS 公网区域 Endpoint

`OSS_PUBLIC_ENDPOINT` 填写区域 Endpoint，不包含 Bucket 名。公网客户端使用 SDK 默认的虚拟主机寻址，由 `OSS_BUCKET` 自动拼接完整资源域名，不再使用自定义域名模式。例如：

```dotenv
OSS_REGION=cn-hongkong
OSS_BUCKET=companyfabricdataimageinformation
OSS_PUBLIC_ENDPOINT=https://oss-cn-hongkong.aliyuncs.com
```

生成的上传 PUT、读取 GET、缩略图、视频第一帧、播放及下载签名均使用 `https://companyfabricdataimageinformation.oss-cn-hongkong.aliyuncs.com/<ObjectKey>`。保留原来的对象版本、处理参数和签名有效期。`OSS_INTERNAL_ENDPOINT` 仍供服务端读写，不随公网配置切换而改变。

同一个 Bucket 只切换访问配置，不迁移文件或数据库。已入库媒体按 `mediaId`、ObjectKey 和版本重新生成签名；不要直接替换旧签名 URL 的域名。图片及视频封面缓存按素材 ID 保留。页面重新进入或上传重试后获取新地址。本地环境保留自己的 Bucket，不能复制生产 Bucket 配置。

生产 Compose 按 `.env` 的 `OSS_REGION` 派生 `https://oss-<region>.aliyuncs.com`，覆盖容器的 `OSS_PUBLIC_ENDPOINT`。该配置与 SDK 随同一 Git 版本发布，不原地改写生产 `.env`；若发布失败，旧版 Compose 仍从原文件读取旧 Endpoint，随旧镜像一起回滚。发布前记录旧镜像和旧 Endpoint。独立启动和本地 Compose 仍使用上面示例中的区域 Endpoint。此次切换无需数据库迁移，也不改变 Bucket 的私有访问权限。

验收需覆盖我的画布和自动化流程的图片、视频上传及重试、旧素材显示、缩略图、视频封面、播放与拖动、文件下载，并核对 CORS。官方域名的强制下载规则仍然适用，必须通过浏览器实际验证，不能只以签名或上传成功作为完成依据。参见 [Endpoint 与 Bucket 域名](https://help.aliyun.com/zh/oss/user-guide/access-oss-via-bucket-domain-name) 和 [视频播放限制](https://help.aliyun.com/zh/oss/how-to-play-videos-online-in-oss)。

## 一次性生产初始化

1. 启动 Portal，并确认外部 Docker 网络 `portal_gateway`、`internal_tools_database` 与 `portal_directory` 已存在。
2. 创建应用目录和持久化数据目录：

   ```bash
   mkdir -p /program/apps/infinite-canvas /program/data/infinite-canvas/media
   ```

3. 在 `/program/apps/infinite-canvas/.env` 写入生产配置。文件不得提交到 Git，`DATABASE_DSN` 为必填项，必须连接到专属 PostgreSQL schema；应用没有数据库类型选择项，也不会创建本地数据库文件。该文件至少还包含 OSS 配置、`PORTAL_DIRECTORY_APP_KEY=infinite-canvas`、`PORTAL_DIRECTORY_SECRET` 和 AI 供应商配置所需的运行变量。专属服务凭据从 Portal 管理后台取得；缺少密钥或应用键无效时应用启动失败。
4. 在 Portal 后台登记应用：
   - 应用键：`infinite-canvas`
   - 上游端口：`3000`
   - 启用应用，并向需要使用的角色授予 `app:infinite-canvas:access`。
5. 按以下顺序发布签名身份接入（新建数据库和升级部署均适用）：
   1. 先发布支持身份签名及公开健康路由的 Portal API、App Router 和 Nginx，核对 `infinite-canvas` 的注册端口、启用状态与 Docker 网络别名。仅更新规范文档不代表网关已部署。
   2. 确认 Portal 为本应用签发身份，应用配置持有其中一把有效服务凭据；然后部署本应用。未签名、签名错误或过期的用户 API 请求统一返回 `401 PORTAL_IDENTITY_INVALID`，没有旧头回退。
   3. 使用已获应用入口权限的 `portal-admin` 进入 `/admin/members`。该已验签角色拥有全局管理权限，不依赖本地管理员记录或目录同步是否已完成。
   4. 按需同步用户目录，并在“成员管理”中分配本地 `admin` 或 `public_assets_manager`。其他 Portal 角色名及 `app:infinite-canvas:access` 不能替代本地业务角色。
   5. 移除旧环境中的 `APP_RBAC_INITIAL_ADMIN_UIDS`；应用不再读取或执行此引导。既有本地角色和业务数据保留，不清空旧引导状态表。

Portal 停用用户或撤回入口权限时，目录同步会正常记录停用，不能被“最后一位本地管理员”规则拒绝。本地管理员变更仍保留最后管理员保护；已验签的全局管理员可以撤销最后一位本地管理员。管理页面区分身份失效、权限不足与暂时不可用，提供返回工作台入口；暂时不可用时可以重试。

6. 在 GitHub 仓库的 `production` Environment 配置 Secrets：
   - `DEPLOY_HOST`
   - `DEPLOY_USER`
   - `DEPLOY_SSH_PRIVATE_KEY`
   - `DEPLOY_KNOWN_HOSTS`

镜像读取使用 GitHub 为部署 Job 自动生成的 `GITHUB_TOKEN`，该 Job 仅授予 `contents: read` 和 `packages: read`。令牌通过 SSH 标准输入用于临时登录 GHCR，部署退出时注销。

## 首次发布基线

首次 GitHub Actions 会将当前 release 配置上传到
`/program/apps/infinite-canvas/releases/<SHA>/`，但在没有健康基线时停止，不覆盖正在运行的服务。

在服务器完成一次受控启动后建立基线：

```bash
export DEPLOY_SHA=<40 位 Git SHA>
export INFINITE_CANVAS_IMAGE=ghcr.io/dijia1/infinite-canvas:sha-$DEPLOY_SHA
export RELEASE_DIR=/program/apps/infinite-canvas/releases/$DEPLOY_SHA

docker login ghcr.io
docker pull "$INFINITE_CANVAS_IMAGE"
INFINITE_CANVAS_ENV_FILE=/program/apps/infinite-canvas/.env \
INFINITE_CANVAS_MEDIA_DIR=/program/data/infinite-canvas/media \
docker compose --project-name infinite-canvas \
  --env-file /program/apps/infinite-canvas/.env \
  -f "$RELEASE_DIR/docker-compose.yml" up -d --no-build --force-recreate app
"$RELEASE_DIR/scripts/initialize-release-state.sh" "$DEPLOY_SHA" "$INFINITE_CANVAS_IMAGE" "$RELEASE_DIR"
docker logout ghcr.io
```

初始化脚本只会在 Compose 配置有效、容器实际镜像引用及镜像 ID 均匹配、Docker healthcheck 与完整生产网关健康检查均通过后记录首个健康版本；不会虚构上一版本。

默认网关验收地址为 `https://www.semetaloa.com/apps/infinite-canvas/api/healthz`。确需更换环境时通过 `INFINITE_CANVAS_GATEWAY_HEALTH_URL` 指定完整网关地址，不使用容器地址代替。检查不携带 Cookie、Authorization 或查询参数，不跟随重定向；必须为 HTTP 200、JSON 类型和 `{"ok":true}`。登录跳转、404、SPA 页面或依赖失败均不能建立健康基线。

## 常规发布与回滚

推送到 `main` 后，GitHub Actions 会先运行 Go 与前端测试、构建 `linux/amd64` 镜像并发布：

```text
ghcr.io/dijia1/infinite-canvas:sha-<GITHUB_SHA>
```

部署 Job 使用受限 SSH 密钥连接服务器，由固定发布入口从 GitHub 读取 `main` 的提交。入口核对请求 SHA、最低版本和可回退镜像，再临时登录 GHCR，拉取通过验证的镜像并重建唯一的 `app` 服务。旧工作流的任意 SSH 命令会在调动容器前被拒绝。

手动触发的工作流也只有 `main` 分支可以执行生产部署。发布前检查当前记录的 Compose、唯一应用容器的镜像引用及镜像 ID，任何不一致都会停止发布。目标镜像标签中的 SHA 必须与发布 SHA 完全一致。

发布允许以下两种起始状态：

- 容器正在运行且 healthcheck 为 `healthy`：正常发布；失败后启动此次发布前记录的版本，并验证 Docker 与网关均恢复健康。
- 容器已正常停止（`exited`、退出码 `0`、未发生 OOM），或上次失败恢复留下的未启动容器（`created`、退出码 `0`、未发生 OOM）：允许直接部署新镜像，不需要先启动旧版。失败后先停止目标容器，再使用原版本的 Compose 和本地镜像重建容器，但**不启动旧版**；发布记录保持不变，下次可直接重试。

仍在运行但不健康、异常退出、OOM、暂停（`docker pause`）、重启中、容器缺失或存在多个匹配容器时均拒绝发布，不自动绕过校验。为故障止血而执行 `docker stop infinite-canvas` 后，可以保持停止状态推送修复；不要为通过部署前置检查而先启动故障旧版。

部署后最多检查 90 次健康状态，间隔 2 秒，总等待窗口约 180 秒（单次 Docker 或 HTTP 命令可能跨过截止时间）。网关请求连接超时 3 秒、总超时 5 秒、响应上限 4 KiB。只有目标容器身份、Docker healthcheck 和完整网关健康检查均通过后才更新发布记录。部署或记录更新失败时，按上述起始状态恢复并返回失败；恢复失败会输出需要人工介入的错误。不会跳过当前版本而回退到更早的 previous。数据库在启动目标容器前通过独立迁移入口执行 GORM 扩展迁移；应用镜像回滚不会回退数据库 schema 或数据。

### 共用素材的最低版本

生产回退底线为已通过验证的 `0323eeb`。最低 SHA 保存在 `/program/data/infinite-canvas/infinite-canvas-release.minimum-sha`，固定入口位于同目录下的 `release-gate`。入口与发布目录分开。目标提交或当前健康版本低于底线时，部署停止。自动恢复继续使用发布前的健康镜像，并检查同一个底线。

首次安装通过 Actions 的生产环境暂存 SSH 公钥 `CANVAS_RELEASE_GATE_INSTALL_PUBLIC_KEY` 和对应私钥 `CANVAS_RELEASE_GATE_STAGED_PRIVATE_KEY`。第一轮由原密钥执行版本化安装程序，再由暂存密钥发布。确认受限密钥可发布后，将它替换为生产环境的 `DEPLOY_SSH_PRIVATE_KEY`，删除两项暂存配置。以后生产 Actions 在发布前检查该密钥已无法运行普通 SSH 命令。调整共用发送开关时保留最低版本文件。

## 共享画布首次发布与回滚

发布前用隔离账号和启用版本控制的测试 OSS 验证观看者上传 MP4。验收包括浏览器直传、素材归属、播放、下载，以及上传中撤销邀请后无法完成登记。测试桶的跨域配置与生产域名的规则应分别核对。

`f8c1358` 是首个识别 `canvas_materials` 登记的版本。现有自动回滚会恢复发布前镜像。首次发布时，在新镜像通过生产健康检查并登记为当前版本后再开放素材栏上传，避免检测失败时旧镜像接手新登记。开始使用素材栏上传后，回滚目标必须包含素材栏保留检查。若没有符合条件的历史镜像，保持应用停写并发布修复镜像。

## Canvas 本地草稿格式升级与回滚

本次保存修复没有数据库 schema 变更，但浏览器 Canvas IndexedDB 改为按账号和画布 ID 独立存储。发布前提醒有未同步内容的用户先保留草稿，发布后关闭旧版标签页并重新进入；不能通过清浏览器缓存解决冲突。

新客户端在同一事务核对旧记录并完成迁移，保留旧 Key 与迁移依据，不删除尚未同步的旧草稿。只有取得编辑锁的页面或列表操作可以修改已有草稿，陈旧持久写入会被拒绝。旧版页面没有列表锁保护，所以发布时仍应关闭旧页面；后续发现其对旧记录的修改会另存恢复副本，而不会覆盖新记录。

应用镜像回滚不会删除新格式的 IndexedDB，但旧客户端无法读取新版本期间只保存在新格式中的本地修改；这些修改需再次升级后恢复。旧格式保留的不一定是最新内容，不能承诺回滚后能看到新草稿。回滚期间对旧格式做出的修改，在重新升级时另存为“旧版本恢复副本”。已经同步到服务器的画布继续按现有 API 读取。

冲突后“加载服务器版本”先确认、再将不同的本地内容保存为冲突副本。未完成上传的本地图片仍依赖原浏览器缓存，需要进入副本继续上传；清缓存、换浏览器或换设备不能恢复尚未上传的文件。本轮不做服务器上的历史布局或草稿迁移。

## 版本记录与历史镜像清理

状态文件仍为 `/program/data/infinite-canvas/infinite-canvas-release.last-known-good`。版本 2 同时记录 current 与 previous 的 SHA、镜像引用和 release 目录。只在目标容器镜像、Docker 和网关健康检查通过后，以权限 `0600` 的临时文件原子替换状态。不同 SHA 发布成功时，原 current 成为 previous；同 SHA 重发保留原 previous。

旧的三行状态文件仍可读取，但必须通过实际容器校验，才允许后续发布并转换为版本 2。首次初始化或仅有一个健康版本时，自动清理跳过；第二个不同版本发布成功后才具备清理条件。状态损坏、镜像缺失、保护信息无法读取时，不执行清理。

每次发布成功并提交状态后，脚本在同一发布锁内自动清理本机历史镜像：

- 只处理 `ghcr.io/dijia1/infinite-canvas:sha-<40 位 SHA>`，按完整引用逐个删除，不使用强制删除或全局 prune。
- 保护 current、previous、此次发布目标，以及所有运行或停止容器引用的镜像 ID。多个标签指向同一个受保护 ID 时，一并保留。
- 删除前再次检查标签 ID 和容器引用；清理失败输出警告，不回滚已经健康的服务。
- 不清理 GHCR 远端镜像、release 目录、数据卷、构建缓存、无标签镜像或其他应用镜像。

上线前先核对生产状态、容器镜像和健康检查，再在已上传的新 release 目录运行预览：

```bash
bash "$RELEASE_DIR/scripts/cleanup-release-images.sh" --dry-run
```

确认输出范围后，可在受控维护中执行 `--apply`。独立执行同样获取发布锁，避免与发布同时运行。脚本依赖生产 Linux 上现有的 Bash、flock、curl 和 Docker Compose；预览和应用均不访问视频或图片数据。

CI 在镜像构建前执行 Shell 语法、Compose 配置检查及 Go 中的模拟 Docker 行为测试。模拟测试不操作本机 Docker 镜像，不能替代首次上线时对真实服务器状态的核对。

## PostgreSQL 变更前的备份与恢复验证

在发布会改变数据库运行方式、模型或迁移逻辑的版本前，先由生产数据库操作人员完成以下验证，再允许部署：

1. 在不停写的生产库上创建 Infinite Canvas 专属 schema 的一致性备份；不要导出或修改其他应用的 schema。
2. 将备份恢复到隔离的 PostgreSQL 实例或数据库中，绝不覆盖生产库。
3. 对比恢复前后的各表行数，并用当前或待发布镜像连接隔离库，验证能够读取画布、媒体、图片任务、Portal 成员和应用内角色。
4. 记录备份位置、恢复结果和验证时间；失败时停止发布，先解决恢复问题。

该验证只证明备份可恢复，不会替代常规数据库备份策略，也不应通过回滚应用镜像来尝试回退已执行的数据库迁移。

Portal 验收应分别验证：未登录用户跳转登录页、无权限用户显示禁止页，以及被授权用户可进入 `/apps/infinite-canvas/canvas`。应用 `/api/healthz` 与 `/api/health` 均支持公开 GET/HEAD，使用两秒超时检查 PostgreSQL；不可用时返回脱敏的 503 JSON。目录同步回调通过 `portal_directory` 网络访问 `infinite-canvas-directory:3000`。


### 独立迁移与精确版本发布

应用启动只连接数据库，结构和旧媒体数据迁移必须显式运行 `go run ./cmd/migrate`，镜像中使用 `/app/migrate`。开发环境首次启动也先运行该命令。迁移可重复执行；普通流水线只执行兼容旧版本的扩展迁移。最早只有 `id` 主键的 canvas_projects 会被迁移入口拒绝，必须另排维护窗口升级主键，不能混入普通发布。

Actions 以完整 commit SHA 构建镜像。服务器固定入口从 GitHub 读取同一提交，在独立的 releases/SHA 目录创建 detached checkout。发布脚本要求目标和基线目录 HEAD 精确一致且跟踪文件干净，先校验当前容器与公开 HTTPS 网关，再拉取目标镜像、运行独立迁移、启动并验证目标。网关响应由 Node JSON 解析器验证 HTTP 200 和严格布尔 `ok: true`，不携带会话且不跟随重定向。失败恢复基线配置与镜像并返回非零；未初始化或不健康的基线会拒绝普通发布。首次发布须在受控窗口完成健康验证后运行 initialize-release-state.sh，不会自动用当前未知镜像推断基线。

运行 `node --test scripts/deployment.test.mjs scripts/check-gateway-health.test.mjs` 验证隔离发布模拟，不操作真实 Docker 服务。

### Node 24、非 root 与原生停机

Next 构建及运行使用 `node:24-bookworm-slim`，Go 保留 1.25，Bun 保留锁文件对应的 1.4.0。运行身份为镜像内 `node`（uid/gid 1000），Next 缓存目录和镜像内的默认媒体目录在构建时设置可写权限。Compose 必须启用 `init: true` 和 `stop_grace_period: 30s`，入口保持直接 `node /app/start-app.mjs`。

容器收到 SIGTERM/SIGINT 后，监督进程先向 Go 发送 SIGUSR1，只停止后台任务领取，保留 HTTP 服务供前端在途请求调用。随后让 Next 的原生 HTTP 服务排空，再向 Go 发送 SIGTERM。Go 停止新连接，排空 HTTP（包括客户端断开后仍执行的处理函数）、后台任务及清理器，最后关闭 PostgreSQL 连接池。图片任务在排空期间保留执行上下文及租约心跳；当前视频步骤也会完成。重复停止信号不跳过排空。现有路由没有 SSE/WebSocket；ZIP 流式下载继续使用原有接口与中断语义。

监督进程对整个停止过程设置 25 秒预算；Go 自身收到停止信号后的预算为 24 秒。预算耗尽返回非零并强制退出，不能把被杀掉的请求或任务报告为正常完成。Next 16.2.3 原生 SIGTERM 清理成功后返回 143，监督进程只在这是预期退出且 Go 正常退出时返回 0。空闲状态可以快速结束；真实长请求或供应商任务需要等待，不能保证一两秒完成。

生产当前明确配置 `MEDIA_STORAGE=oss`，本地媒体挂载为空且不会作为 OSS 失败的回退存储。非 root 上线保留 `/program/data/infinite-canvas/media` 的既有 `root:root/0755` 权限；不得为这个 OSS 部署擅自 chown/chmod 宿主机。使用 `MEDIA_STORAGE=local` 的环境必须单独提供 uid 1000 可写的目录，并先确认其现有数据、路径及权限，再由目录所有者安排最小权限变更。

CI 在发布镜像前运行实际镜像测试：

```bash
TEST_IMAGE=infinite-canvas:phase2-local node --test scripts/test-production-image.test.mjs
```

测试仅创建临时 PostgreSQL、容器、网络及卷，全部自动清理，不读取应用 `.env` 或生产凭证，不访问业务 UI。它覆盖签名身份、OSS 上传签名与不可写媒体卷、在途数据库保存、客户端断开后的查询、拒绝新连接、连接池释放、重复停止信号、25 秒硬超时和空闲退出。完整 Go/PostgreSQL 回归另行运行 `scripts/test-backend-postgres.sh`，后台 worker 竞态检查使用 `scripts/test-backend-postgres.sh -race ./service`。
