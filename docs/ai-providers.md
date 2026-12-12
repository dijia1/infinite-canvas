# 模型接入

## 注册与任务执行

内置供应商通过 `ai.MustRegister` 注册。类型 ID 不得重复。构造函数、能力、参数定义和图片请求规范化函数须匹配，改图需要声明参考图上限。配置字段名称唯一，密钥声明为 `password`。注册错误会中止启动。`ai/providers/contracts_test.go` 用模拟参数构造每个适配器并检查其接口。管理端密钥读写规则见[系统设置](system-settings.md)。

APIMart 的鉴权、提交、查询和错误处理集中在 `ai/providers/apimart_video.go`。同协议新模型在 `apimart_video_models.go` 定义参数及映射，在注册列表加入该定义。用请求体测试覆盖文生视频、参考素材和模型特有模式。保留既有模型 ID 和请求语义，避免已保存任务恢复到不同的模型。

`service/generation_worker.go` 统一领取任务、并发控制、停机等待、超时解析和失败退避。停机时先停止领取新任务，进行中的任务继续受执行上下文和租约约束。

| 任务 | 默认并发 | 单次执行 | 租约 | 正常查询间隔 |
| --- | --- | --- | --- | --- |
| 图片 | 4 | 默认 3 分钟 | 45 秒，每 10 秒续期 | 2 秒 |
| 视频 | 2 | 每步骤 90 秒 | 2 分钟 | 12 秒 |

两类任务默认等待上限为 30 分钟。查询或保存发生可重试错误时，依次等待 12、24、36、48 秒，第五次失败暂停。服务中断保留失败次数。已有上游编号时继续查询原任务。提交结果不确定且没有编号时标记为待核对，禁止自动补发。

视频入队前批量校验素材和时长。写任务的事务锁定素材，检查可用状态和权限。执行前重新检查，按唯一素材签名，再按原顺序组装请求。重复引用保留次数并参与计费。工作流预检在一次验证中复用同一批元数据。

## 画布改图能力

`GET /api/settings` 返回的 `imageModels` 和 `videoModels` 在每个可用实例上提供 `capabilities`，取值来自供应商注册信息。选定图片实例后，普通改图、角度生成和重新提交都按请求的 `providerId` 判断是否包含 `image_edit`。已移除的实例不能借用默认模型的能力。顶层 `imageEditable` 仍表示默认图片实例的能力，供未指定模型的请求和旧客户端使用。旧服务未下发实例能力时，前端沿用顶层标记。服务端继续按实际请求校验。

## Maizi 协议与模型定义

`ai/providers/maizi.go` 负责请求发送、任务查询、状态和错误解析。
`ai/providers/maizi_image_models.go` 定义模型类型、接口地址、参数 Schema、规范化规则及固定请求字段。
同协议、同结果结构的模型在这里注册；不同协议不强行使用 Maizi 适配器。

旧类型 `maizi-image`、`maizi-seedream-5-pro-nsfw` 的 ID、规范化规则和原请求行为保留，保证已保存任务的 Schema 快照与幂等哈希可以重放。新增模型不能修改旧模型定义来替代注册。

Maizi 视频创建仅对能确认 POST 尚未发出的临时连接故障重试。后台在同一个任务上按 2、5、10 秒排期，最多尝试四次。提交次数在拿到上游任务 ID 后清零，随后使用该 ID 查询。提交回执不明确或执行中断时仍待核对。提交日志保留任务 ID、次数、阶段、耗时、HTTP 状态及响应头中的请求追踪 ID。

## 参数、参考素材与计费

- 在供应商实例上配置分辨率、价格和比例。图片用 `defaultImageResolution`、`defaultImageAspectRatio`，视频用 `defaultVideoResolution`、`defaultVideoAspectRatio`。默认项必须已启用。调整顺序保留显式默认值，移除该项时表单清空默认值。不支持独立比例的模型只配置分辨率，正式片专用分辨率不能作为普通视频的默认值。
- `ImageRequestField.fixedOptions` 表示后台只能从模型声明的选项中启用子集。公开参数定义保留后台顺序。新建节点和切换模型时，优先使用管理员指定的默认值，其次使用仍启用的模型默认值，最后取首个可用选项。允许自定义尺寸的旧图片模型未指定默认值时仍使用首项。已有节点保留有效选择。
- 两个编辑器使用 `web/src/lib/model-references.ts` 检查输入。工作流预检读取上传视频时长或上游计划秒数。正式提交读取实际素材时长。两条路径在 `service/video_media.go` 共用单段、合计和严格区间校验，重复引用按出现次数计入。
- 图片按张预估，视频按成片秒数预估。仅 `billReferenceVideoDuration` 开启时加上参考时长。缺少单价或计费所需时长时不显示估算数字。单次任务金额四舍五入到人民币小数点后四位，再按任务累加。历史统计取任务记录的金额。前后端共用 `web/src/test-utils/generation-cost-cases.json` 核对金额。

## Gemini Nano Banana 3

在系统配置的「图片供应商」页添加类型 `maizi-nano-banana-3`。填写有此模型调用权限的 MaiziAI API Key、开放比例和人民币每张记录单价。上游型号固定为 `gemini-nano-banana-3`。管理员启用该实例后，画布和自动化流程都可以选择它。

- 首批支持 1K、2K、4K，默认 1K。宽高比默认 1:1，可配置自动、1:1、3:2、2:3、4:3、3:4、5:4、4:5、16:9、9:16、21:9。
- 思考档位默认中。低、中、高分别对应 `minimal`、`medium`、`high`。
- 文生图和最多 9 张参考图的改图共用 `https://www.maizitech.ai/v1/images/generations`。参考图传任务快照的短期签名地址。上游每次请求一张，批量使用现有多任务调度。收到任务 ID 后通过 `/v1/tasks/{id}` 获取结果，保存为应用素材。
- 第一阶段使用普通背景和上游默认输出格式。遮罩不受支持。透明背景和图层拆分单独规划。
- 8K 在真实 MaiziAI 和 OSS 验收通过后补入可选分辨率。验收时检查返回图片的实际像素、大小、预览和下载。当前单张图片入库上限为 50 MiB。

后台金额继续按人民币配置，账单按 MaiziAI 实际扣费核对。[MaiziAI 模型文档](https://www.maizitech.xyz/docs/image-nano-banana-3)

## Seedream 5.5

新增后台类型：`maizi-seedream-5-5`，建议模型名称 `seedream-5-5`。
接口地址固定为 `https://www.maizitech.ai/v1`，后台填写现有 API Key 和模型名称，不自动新增运行环境配置。

- 支持文生图和 0–10 张参考图，不支持遮罩。
- 分辨率：1K、1.5K、2K，默认 2K。
- 比例：1:1、4:3、3:4、16:9、9:16、3:2、2:3、21:9、2:1、1:2，默认 1:1。
- 输出：PNG（默认）、JPEG；背景：自动（默认）、不透明、透明。透明必须 PNG。
- 每次上游请求 `n: 1`，多张使用现有批量任务机制。
- 不发送 quality、nsfw_check、图层拆分、OCR 或提示词优化参数。
- 提交 `/images/generations` 后按 `data[0].task_id` 查询 `/tasks/{id}`，结果仍通过现有素材存储链路处理。

启用模型前按现有后台机制配置分辨率及记录单价、比例。记录金额不是供应商实际账单；本次不增加参考图附加费或新的计价规则。
工作流允许最多 11 个输入（例如 10 图加 1 文本），输出仍最多 9 个，具体图片数量继续受所选模型限制。

普通生图同时用于我的画布与自动化流程。本次不包含图层拆分、OCR、精确像素尺寸或新的数据表。

供应商文档：https://www.maizitech.xyz/docs/image-seedream-55

## Seedance 2.5 视频

`maizi-video-seedance-2-5` 使用 Maizi `/v1/videos/generations` 和 `/v1/tasks/{id}`，模型为 `doubao-seedance-2.5`。它与旧 `maizi-video-seedance` 分别声明能力；旧类型的参数与请求字段保持原状。

普通生成和样片支持 4–30 秒、最多 30 张图片及 10 个视频。样片发送 `draft:true`，固定 480p MP4。正式片提交本系统的 `sourceDraftTaskId`；服务端验证样片所有者、完成状态、原供应商和类型，读取 Maizi 样片 UUID。上游只收到 `model`、`draft_task_id`、1080p 和 MP4，不重新提交提示词、素材、时长或声音参数。正式片的本地展示和记录金额继承样片快照中的时长与比例，使用当前 1080p 每秒记录金额。样片与正式片分别记账。

新视频媒体通过 `media.generation_task_id` 关联生成任务，访问接口只返回浏览器安全的生成信息。样片本身和正式片分别转存 OSS。上游样片转正式片有效期从创建起为 3–7 天，建议 3 天内提交；OSS 文件保存时间不延长该资格。工作流的正式片步骤只接受一个样片视频；从结果卡片创建时固定该次运行的媒体，并建立单独包裹框，运行该框不会重跑原样片。

普通历史视频请求仍使用原 v1 幂等哈希；样片和正式片采用带模式的 v2 身份。正式片身份使用来源样片任务及供应商，不受派生展示字段影响。提交结果不确定时仍禁止自动重复提交。

## Seedance 2.5 Flash 视频

新增后台类型 `maizi-video-seedance-2-5-flash`，模型名称必须为 `doubao-seedance-2.5-flash`，复用现有 Maizi Key。`ai/providers/maizi_video.go` 处理共用请求和查询协议，`ai/providers/maizi_video_models.go` 集中声明各 Seedance 型号的能力、固定模型名及输出格式。旧类型 ID、配置字段和有效请求保持兼容；MiniMax H3 的请求实现不变。

- 普通文生视频、参考图片和参考视频；4–30 秒，默认 5 秒。仅 MP4，可切换生成声音。
- 分辨率仅 480p、720p，默认 480p。比例仅 16:9、9:16、1:1、4:3、3:4、21:9、adaptive，默认 16:9。
- 图片与视频合计最多 6 个，其中视频最多 3 个，单段及累计不超过 15 秒。按实际提交数量计数，保留排序及重复素材。时长由服务端媒体记录校验，不额外下载视频测量。
- 不支持样片、正式片或 1080p。切换到 Flash 时清除旧样片模式与来源身份。本次不开放首尾帧指定、参考音频或尾帧返回。
- 同步用于我的画布和自动化流程。素材总数校验同时覆盖前端、工作流连线/模型切换、后端任务准入和适配器。`violation` 规范化为终态失败，不作为未知状态反复查询或重新提交。

视频 Schema 中非空的 `resolutions`、`aspectRatios` 表示模型允许的后台配置选项；旧模型未声明列表时继续允许自定义上游参数。公开 Schema 只包含后台启用的合法选项并保留其顺序。`maxReferenceMedia` 为 0 或缺省时不额外限制混合素材总数。

视频供应商实例可以分别配置 `defaultVideoResolution` 和 `defaultVideoAspectRatio`。这两个可选值必须出现在已配置的分辨率和比例列表里。未填写时沿用模型内置默认值，内置值不可用时取列表首项。后台调整列表顺序会同步到画布和工作流的选项。节点保存且仍可用的值优先于默认值，样片和正式片继续使用固定分辨率。

Flash 本地记录单价为 480p **0.40 元/秒**、720p **0.90 元/秒**，仍按配置单价乘生成时长记录。参考视频时长不增加本地金额，不引入参考视频费率、汇率换算或账单同步。该金额不是供应商实际账单；管理员需在启用模型时填写这两档价格和比例，不自动创建生产配置。

使用现有视频任务、OSS 转存和素材保存链路，无数据库迁移。供应商文档：https://www.maizitech.xyz/docs/video-seedance-25-flash

## MAGI-2 视频

后台类型为 `maizi-video-magi-2`，模型名称固定为 `magi-2`。沿用现有 Maizi API Key、创建和轮询接口、后台任务及 OSS 转存链路。管理员配置 1080p 及可用比例。本地 1080p 记录单价为 0.56 元/秒，金额按生成时长计算。

- 输出固定 1080p，时长 4–30 秒整数，默认 5 秒。支持 16:9、9:16、1:1、4:3、3:4、21:9，默认 16:9。默认生成声音，可关闭。
- 支持纯文字生成、图片参考和视频参考。最多 10 张参考图片、5 段参考视频。纯图片参考使用 `image_with_roles` 的 `reference_image`，混合参考使用 `image_urls` 和 `video_urls`。有参考素材时使用 `omni_reference_task_type: reference`。
- 提交回执接受 `id` 或 `task_id`。两个 ID 冲突时沿用提交结果待确认规则。

[Maizi MAGI-2 接口文档](https://www.maizitech.xyz/docs/video-magi-2)

## APIMart Seedance 2.5 视频

在系统设置新增类型 `apimart-video-seedance-2-5`（Seedance 2.5（APIMart）），填写独立的 APIMart API Key、480p 和 720p 的人民币每秒记录单价，以及要开放的比例。模型固定为 `seedance-2.5`，默认 720p、16:9、5 秒和开启输出声音。两个供应商实例各自管理任务，按画布或自动化流程所选模型提交。

- 样片固定 480p MP4，提交时添加 `draft:true`。管理员为同一个供应商配置 1080p 记录单价后，可用本人已成功的样片生成正式片。1080p 档用于正式片，普通生成使用 480p 或 720p。样片有效期为 3 天，画布根据本系统的任务创建时间保守提示过期。
- 正式片沿用现有任务和自动化流程入口。上游只收到 `model`、样片的 APIMart `draft_task_id`、1080p 和 MP4；APIMart 从样片继承提示词、比例、时长、参考素材和音频。样片与正式片分别记账，APIMart 正式片计费也会考虑样片的原参考视频时长。
- 普通文生视频、图片参考和视频参考使用 MP4，输出时长为 4–30 秒。最多 30 张图片及 10 段 MP4 参考视频，参考视频单段至少 2 秒，累计最多 30 秒。普通素材通过 OSS 签名链接按原顺序提交。只要有参考素材就声明 `omni_reference_task_type: reference`。真人脸素材需要先走 APIMart 私域素材库，首版未接入该素材库。
- 创建时保存 `data[0].task_id`，查询完成后读取 `data.result.videos[].url` 中每条视频的首个地址，并通过已有后台队列转存 OSS。明确的拒绝显示脱敏原因。确认未发送的临时连接错误沿用 2、5、10 秒的重试排期，可能已发送的请求保留待核对状态。
- 画布金额继续使用输出时长乘后台配置的每秒单价。APIMart 返回的 `data.cost` 按美元独立保存，可用于对账。APIMart 的账单规则还计入参考视频时长。

[APIMart Seedance 2.5 文档](https://docs.apimart.ai/cn/api-reference/videos/seedance-2-5/generation)

## APIMart MAGI-2 视频

在系统设置添加 `apimart-video-magi-2`（MAGI-2（APIMart））。填写有权调用该模型的 APIMart API Key、1080p 的人民币每秒记录单价和开放比例。模型固定为 `magi-2`，默认参数为 1080p、9:16、5 秒和开启输出声音。时长为 4–30 秒整数，支持 16:9、9:16、1:1、4:3、3:4、21:9。

- 支持文生视频、参考图和参考视频。最多 10 张图和 5 段 MP4 视频。视频每段至少 2 秒，累计最多 30 秒。有参考素材时通过 OSS 签名链接传入，并显式指定 `omni_reference_task_type: reference`，包括纯图片参考。
- 沿用 APIMart 的提交回执、查询与 OSS 转存逻辑。只在确认未发送时自动重试，提交结果不确定时保留原任务待核对。
- 画布按输出时长乘后台配置的单价记录人民币金额，APIMart 返回的实际美元费用单独保存。

[APIMart MAGI-2 文档](https://docs.apimart.ai/cn/api-reference/videos/magi-2/generation)

## APIMart Seedance 2.0 Mini 视频

在系统设置添加 `apimart-video-seedance-2-0-mini`（Seedance 2.0 Mini（APIMart）），填写现有 APIMart API Key 和要开放的分辨率、人民币每秒记录单价及比例。上游模型固定为 `seedance-2.0-mini`，支持 480p 和 720p，默认 480p、9:16、5 秒和开启输出声音，输出时长为 4–15 秒整数。

- 支持文生视频、参考图和参考视频混用。最多 9 张图和 3 段 MP4。使用参考视频时，累计时长须大于 1.8 秒且小于 15.2 秒，画布和工作流都在提交前检查。请求使用 OSS 签名链接，分别填入 `image_urls` 和 `video_urls`。
- 画布金额按后台配置的单价乘输出时长记录，APIMart 返回的美元金额单独保存。有参考视频时，APIMart 按参考和输出总秒数乘参考视频费率扣费。

[APIMart Seedance 2.0 文档](https://docs.apimart.ai/cn/api-reference/videos/seedance-2-0/generation)

## APIMart HappyWan 普通版

在系统设置的「视频供应商」添加 `apimart-video-happywan`，配置有权调用 `happywan` 的 APIMart API Key、开放比例和人民币每秒记录单价。支持 480p、720p、1080p 和有声或无声 MP4，默认 720p、16:9、5 秒、有声。比例支持 16:9、9:16、1:1、4:3、3:4、21:9、自适应。

- 画布和自动化流程使用提示词生成，可同时提供参考图和 MP4 参考视频。最多 40 份参考素材，其中视频最多 10 段，每段至少 2 秒，累计最多 45 秒。素材按输入顺序使用 OSS 签名地址。传参考图时显式指定 `generation_type: reference`，有参考素材时指定 `omni_reference_task_type: reference`。
- 单条人民币预估按「请求的成片时长 + 参考视频总时长」乘配置单价。入队时保存预估金额，后续查询继续保存 APIMart 返回的美元扣费供对账。同一视频被用作多份参考时按实际输入次数计算。
- 首批固定输出时长为 2–30 秒。放开到 45 秒前，用 1080p 的真实成片检查转存、播放和下载，以及 100 MiB 文件上限。首尾帧、Prime、参考音频、编辑和延长留到后续。

[APIMart HappyWan 文档](https://docs.apimart.ai/cn/api-reference/videos/happywan/generation) · [普通版价格](https://apimart.ai/zh/model/happywan)
