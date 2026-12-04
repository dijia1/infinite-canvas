# 后端数据库说明

后端只支持 PostgreSQL。应用启动时必须提供非空的 `DATABASE_DSN`，并使用 Portal 之外的专属应用账号和 schema；没有数据库类型选择项，也不会回退到本地数据库文件。

数据库结构由 `cmd/migrate`（镜像内 `/app/migrate`）显式执行 `AutoMigrate`，应用启动与健康检查只连接数据库，不执行迁移。普通迁移会拒绝需要独立维护窗口的旧画布主键升级。连接池由 `DB_MAX_OPEN_CONNS`、`DB_MAX_IDLE_CONNS` 和 `DB_CONN_MAX_LIFETIME` 控制。

## 当前表结构

| 表 | 用途 |
| --- | --- |
| `canvas_projects` | 按 Portal 用户隔离的画布标题、完整 document 和 revision。 |
| `shared_canvases` | 记录创建者分享的原画布，按所有者和画布 ID 定位。 |
| `shared_canvas_viewers` | 按画布记录获邀观看的 Portal 用户。取消共享同时清空名单。 |
| `canvas_materials` | 记录侧边栏上传以及实际上传者。文件归创建者；直传确认与登记在同一事务完成。 |
| `canvas_save_requests` | 短期保存已接受画布写入的幂等回执，供浏览器在结果未知时安全重试。 |
| `media` | 私人图片媒体的对象 Key、MIME、尺寸、字节数、所属用户和来源。 |
| `media_upload_intents` | 浏览器直传媒体存储前的短期上传意图，以及确认后的媒体引用。 |
| `image_generation_tasks` | 异步图片生成任务、供应商请求快照、状态、进度、结果媒体和计费记录。 |
| `video_generation_tasks` | 异步视频任务、原供应商任务、等待截止时间、失败次数和结果媒体。 |
| `video_mute_tasks` | 画布静音任务、原素材、预留的输出对象、处理租约、存储重试次数和结果素材。 |
| `private_folders` | 按用户隔离的私人素材文件夹。 |
| `public_folders` | 全体用户可读取的公共素材文件夹。 |
| `public_images` | 对公共素材的媒体引用、目录、标题和上传者。 |
| `settings` | 管理员维护的 AI 供应商与默认模型配置 JSON。 |
| `portal_members` | 从 Portal 同步的用户目录快照和启用状态。 |
| `app_member_roles` | 应用内显式角色分配；无记录即为普通成员。 |
| `app_rbac_state` | 角色写入与目录同步的协调状态；保留历史一次性引导标记，不再执行引导。 |
| `operation_logs` | 服务端业务操作、执行状态与审计上下文。 |

私人媒体和画布始终按 Portal 用户 UUID 隔离。公共图片和公共文件夹可由已验签的 `portal-admin` 或本地 `admin`、`public_assets_manager` 管理，所有已获应用入口权限的 Portal 用户可读取。公共素材管理权限不会授予管理后台的其他权限。

已验签的 `portal-admin` 拥有全局最高管理权限，不依赖本地角色或目录快照。其他用户通过 `app_member_roles` 的显式 `admin`、`public_assets_manager` 分配取得业务权限，且 `portal_members` 中对应成员必须已同步并启用；无有效分配即为普通成员。除 `portal-admin` 外，Portal 角色只用于展示和审计，不自动转成本地业务角色。

不再使用 `APP_RBAC_INITIAL_ADMIN_UIDS`；既有本地分配和历史引导记录保留。目录同步必须应用 Portal 停用状态，同时保留本地角色以便后续重新启用；不能因停用最后一位本地管理员而拒绝同步。目录同步与本地角色写入继续在同一协调行上加锁，普通本地管理员之间的并发降级仍不能移除全部有效管理员。

## 兼容升级与数据维护

早期 PostgreSQL 版本的 `canvas_projects` 主键只有 `id`。普通迁移会拒绝该旧结构，必须在独立维护窗口升级为复合主键 `(id, owner_uid)`；新库直接以复合主键创建。此升级必须保留既有行，用于保证不同用户的画布写入和 revision 乐观锁按所有者隔离。

`AutoMigrate` 只补充当前模型所需的表、列和索引，不会清理停用的表或列，也不能用来迁移其他数据库引擎的数据。生产数据库变更前应先完成备份及隔离恢复验证，具体流程见 [生产部署](deployment.md)。

图片任务追加 `deadline`（可空时间）和 `poll_failures`（默认 0）。`paused` 保留输入和供应商任务 ID，只能恢复查询原任务；`uncertain` 可由所有者确认风险后重新生成，或由管理员核对原任务。两者均不属于保留策略的成功／失败终态。管理员核对记录使用 `operation_logs`，并与任务状态变更在同一事务写入。兼容与回退边界见 [流程运行维护](workflow-operations.md)。图片完成时间暂保留历史字符串列，统计和过期清理将其转换为时间值比较，避免秒／小数秒及时区写法影响范围边界。

图片和视频达到 `succeeded` 或 `failed` 时清空 `provider_config` 中的供应商凭据。独立迁移对历史终态执行相同的可重复清理，保留请求 hash、schema、上游任务 ID、结果和费用；暂停、待核对及其他活动任务保留恢复所需配置。此清理不删除任务记录，也不更改统计保留期。

图片和视频任务追加 `error_kind`、`error_stage` 字符串列，记录查询／保存异常类别及发生阶段。空值兼容历史任务，不改变生命周期状态。API 的 `issue` 为派生字段，组合原有失败计数及下次查询时间；流程输出的 `taskStatus`、`issue` 也只在读取时附加，不写入输出表。

视频素材增加可空兼容的 `media.generation_task_id` 列和索引，通过现有迁移入口添加。旧素材空值继续可读。新视频结果写入本地生成任务来源，样片与正式片模式及来源任务存放在已有任务 `request_json` 中；不保存供应商凭据到素材或画布。此列无需回填，回滚镜像不会删除它。

共享画布沿用现有文档和版本号。观看接口按所有者、画布 ID 和邀请关系鉴权。素材签名需要当前文档引用、上传登记或收藏。`canvas_material_favorites` 按所有者、画布 ID 与素材 ID 唯一，成员共用收藏，并沿用现有媒体版本。删除画布时清除分享、名单、上传登记和收藏。收藏单独阻止物理清理，素材原有的到期时间继续生效。首次创建收藏后，回退镜像必须包含收藏保留检查。见 [开启画布素材收藏](deployment.md#开启画布素材收藏)。
