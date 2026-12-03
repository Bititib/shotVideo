# HUSS 后台模型配置

核对日期：2026-11-20。

## 协议依据与范围

- https://www.huss.top/api-docs/unified-video.md
- https://www.huss.top/api-docs/unified-capabilities.json
- https://www.huss.top/api-docs/video-error-handling.md
- https://www.huss.top/api-docs/huss_video_client.py
- https://www.huss.top/api-docs/midjourney-style.md

以上公开文档已直接读取成功。公开能力表当时包含 7 个视频型号，但它不是账号完整授权目录。
后台读取当前渠道 Key 的 GET /v1/models **全部 ID**，再请求
GET /v1/videos/models，携带 X-Huss-Video-API: unified-v1，按真实能力描述匹配。
不存在 7 个型号的后台准入白名单；测试包含 12 个没有预先写入代码的账号视频型号。

统一能力解析使用 duration（范围/枚举/步长/默认值）、resolutions、ratios、reference_limits、
reference_transport 和 requirements。暂不能解析或有未适配专属要求的型号仍显示在列表中并注明原因，
不猜参数，也不作为已接入型号保存。能力接口失败时保留完整授权列表与错误原因，不静默切回旧固定列表。
Midjourney V8.2 继续使用原图片异步契约；原渠道 B 保留已有专属协议能力。
shared/hussUnifiedModels.ts 的公开表快照用于兼容已核对的旧直接调用/恢复，不用于裁剪后台授权列表。

## 配置及执行路径

渠道管理 → HUSS → 模型与参数 → 添加新模型 → 读取已授权的上游型号。
选择型号后自动填写能力，可收窄规格，超范围时指出具体字段。新本站模型 ID 由管理员填写，
不自动添加渠道前缀；Midjourney 保留原公共 ID，以继续使用原风格控件和四图交付。
新模型默认停用，本站售价由管理员单独设置，不覆盖现有价格、余额或启用状态。

后台 HTTP 路由沿用 channelModelConfigurationService：读取、授权目录、预览、保存均接入 HUSS 分支。
保存前重新读取授权与实时能力，并检查配置版本、Key 变更、ID 占用和删除标记。
视频线路保存 huss.protocol=unified-v1 以及经过校验的 limits；启动关联清理识别这些线路。
HUSS 同步保留管理员创建的线路和参数，不自动恢复 deleted_model_ids 中的模型。

网站、外部 API、批量入口仍进入原规格执行器。specificationAdapters 将线路能力交给 HUSS 构造器，
预览也调用同一构造器，不发送付费 POST。
统一视频 POST /v1/videos 使用 reference_images/reference_videos/reference_audios；
提交前持久化原幂等键、请求体、统一模式与配置能力快照，能力快照不发送上游。
未知受理不降级到旧回执接口；按原键和原请求找回。已有 ID 继续 GET 原任务及 /content 下载。
查询暂时错误不判失败，保存失败保留成品证据并重试；明确拒绝沿原幂等账本结束/退款。
Midjourney 保留原 images/*/async 提交、images/tasks 查询和图片交付恢复。

## 验证

12 个相关测试文件，170 项通过；TypeScript 检查通过；前端生产构建通过（已有分包大小提示）。
覆盖完整授权列表、超过公开表数量的动态型号、缺失能力的可见原因、参数与权限拒绝、
预览字段、默认停用、价格不变、重复同步、启动清理、已删除模型不恢复，以及真实规格执行器的
提交/查询/完成、查询 503 恢复、保存失败重试和一次性扣退费。
恢复测试核对相同幂等键与相同请求体，内部能力快照不泄露到上游。
旧 HUSS 诊断测试已校正为：内部保留请求编号，用户错误显示具体原因而隐藏编号与密钥。

只进行了公开文档读取和模拟验证，未执行生产部署、账号授权查询或付费生成。

## 2026-11-29：MJ 默认质量

HUSS MJ 未传 quality 或传空值时明确使用 `1`（上游文档默认值），保留显式 `0.25`、`0.5`、`1`、`2`。
图片生成页不再按质量列表第一项选择 `0.25`；提交以当前质量控件为准，避免套用历史任务后的风格参数覆盖新选择。
无限画布质量控件未设置时显示 `1`，提交经共享 MJ 参数解析器补入 `1`；已有草稿中显式选择的质量不被覆盖。
未修改定价、任务状态、查询、下载或退款；没有重新提交历史任务，也不认定质量默认值是历史 invalid_parameter 的根因。
验证：图片生成、画布真实提交入口、MJ 参数及任务流程共 161 项测试通过；类型检查和生产构建通过。未进行生产部署或付费出图。

## 2026-11-29：HUSS 图片状态展示

后台内容列表/详情和图片生成页此前会把超过 30 分钟的 HUSS 图片任务误判为待核实/核实中。
两处现在排除由 hussImage 标记的后台异步任务，遵循后台状态与 requiresReview 标记；不会仅因耗时变更状态。
真正的审核标记仍显示待核实，图片生成页的上游完成保存阶段仍显示保存中。未修改任务、账本或退款。
68 项回归测试通过，覆盖两小时仍生成、真正待核实、保存中、列表和详情及原有其他渠道状态；类型检查、生产构建通过。
未部署 VPS 或进行付费生成。

## 2026-12-03：bb-2.5-301010-渠道C

协议依据：https://www.huss.top/api-docs/models/bb-2.5-301010-%E6%B8%A0%E9%81%93C.md ，以及 unified-video.md / unified-capabilities.json。
渠道 C 使用 unified-v1：POST /v1/videos + 原 Idempotency-Key；GET 原任务；GET 原任务 /content 下载。
4–30 整数秒，默认 30 秒；480p/720p/1080p；至少 1 张 reference_images，最多 30 图/10 视频/10 音频，合计 50。

- 实时能力解析将 requirements.min_images 转成 minImages；其他未知专属要求继续明确标记未适配，不能盲目放行。
- 后台可选择并添加渠道 C，默认停用；不替管理员命名本站模型、不恢复已删除模型、不改售价。
- 配置保存不能降低上游最少图片数。模型目录返回 routingLimits.minImages 和 requireRef，前端/画布、公开 API 示例使用同一规格。
- 网站、外部 API 及队列进入 handleSpecificationGeneration；routingMismatches 和适配器均校验最少图片数。缺图在创建订单/预扣/发送前返回具体原因。
- HUSS 配置线路未填时长时使用已保存 defaultSeconds，渠道 C 为 30 秒。
- 原提交快照保存统一协议与能力限制，查询原编号、下载原成品，恢复原键原参数；未新增付费重试规则。
- 查询错误不判任务失败；保存失败保留成功证据重试；明确拒绝和任务失败沿原账本退款，重复恢复不重复扣退。

验证：7 个主要测试文件 219 项通过，含后台配置、网站/画布、实际规格执行与账本、渠道 C 原键恢复、下载跳转与续传回归；扩展规格路由和批量入口测试通过。
扩展能力测试原有伪造线路缺少必填 id，已补齐测试数据后通过（未改变其他渠道运行逻辑）。类型检查和前端构建通过。
未进行生产部署、生产 Key 授权列表查询或付费生成；线上是否已开通渠道 C 以当前账号授权为准。
