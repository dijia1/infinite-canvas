# AI 供应商设置

`settings` 表中 `key = ai` 的记录保存全部供应商实例、默认图片和视频模型 ID。版本号在同一行的 `revision` 列。服务内部和已有任务快照仍使用原来的配置格式。无需迁移。

## 读取

- `GET /api/settings` 返回可用模型、能力、参数选项及默认值，供画布和工作流使用。
- `GET /api/admin/ai/provider-types` 返回注册类型。每个 `configFields` 字段声明为 `text` 或 `password`。
- `GET /api/admin/settings` 和保存成功的响应均使用 `service.AdminSettingsDocument`。顶层包含 `revision` 和 `ai`。后者包含 `providers`、`imageProviderId`、`videoProviderId`。每个实例保留名称、类型、定价、排序、默认选项等业务字段。`config` 只返回声明过的文本参数，`configuredSecrets` 仅列出已配置的密钥字段名。未注册类型和未知字段均不会回传原始配置。

## 默认图片格式

图片供应商的「默认图片格式」读取模型 `imageRequestSchema` 中 `outputFormat` 的选项。未提供格式选项的模型和视频供应商不显示此设置。每个实例可单独设置 `defaultImageOutputFormat`，清空后使用模型原有默认值。画布和自动化流程从 `/api/settings` 读取生效的默认值。保存过的显式选择优先，已提交任务沿用原快照。

## 保存

在编辑抽屉点「确认」只修改当前页面的草稿。点击「保存配置」才会通过 `POST /api/admin/settings` 提交完整配置和读取时的版本号。停用默认供应商会同时取消该默认选择。

| 操作 | 实例上的 `secretActions.apiKey` | `config.apiKey` |
| --- | --- | --- |
| 保留 | `keep` | 不传。只复用同一实例 ID、同一类型的原密钥 |
| 新增或更换 | `replace` | 必须填写非空新值 |
| 清除 | `clear` | 不传。必须先停用实例 |

服务端以持久化配置为准，忽略客户端提交的 `configuredSecrets`。旧客户端未传操作时，非空值表示更换，空值或省略表示保留。启用实例时仍须具备所有必填密钥。旧版页面若要求重新输入密钥，刷新加载新版页面后即可选择保留。

保存成功后版本加一。读取后发生并发修改时，服务端返回 HTTP 409，数据区只有 `currentRevision`。重新读取配置后再编辑，避免用旧页面覆盖新密钥。

清除只修改供应商当前配置，不改写历史任务快照，也不会撤销上游账号的密钥。已清除密钥的实例需要先重新配置，才能手动恢复原任务查询。恢复时只更新身份凭据，保留原任务的模型和参数。
