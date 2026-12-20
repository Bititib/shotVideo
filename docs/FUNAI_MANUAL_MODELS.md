# QQ-Fecher 后台添加模型

从「渠道管理 → QQ-Fecher → 模型与参数 → 添加新模型」进入。此功能适用于渠道类型 `funai`，渠道的显示名称可以修改。

1. 选择图片或视频，填写唯一的本站 API 模型 ID、显示名称和渠道实际提供的上游模型 ID。本站 ID 不加 `funai-` 前缀。用户只需传本站 ID。
2. 选择与上游文档一致的协议，填写画面比例、分辨率、素材上限等。视频还需配置时长和默认秒数。已有预设的型号可用「填入该型号规格」后核对参数。
3. 在请求预览中检查上游路径、型号和字段。保存和预览均不调用生成接口，也不核实渠道 Key 的授权范围。
4. 新模型默认停用。通过「关联模型与价格」配置本站售价，并在模型管理中启用。核对模型列表展示的参数和价格后再开放给用户。

手动添加的模型可在原条目编辑映射和规格，本站 ID 和生成类型保持不变。同步目录、重启服务和旧版 Omni 型号迁移会保留手动映射。同步导入的型号仍按原有流程管理。上游取消授权后，管理员需自行检查并停用相应手动条目。

## 适用范围

| 后台协议 | 上游提交接口 | 参考素材与结果 |
| --- | --- | --- |
| OpenAI 异步图片 | `POST /v1/videos` | `images` 最多 16 张，按配置发送质量档位，每个上游任务生成一张 |
| Gemini 图片 | `POST /v1beta/models/{model}:generateContent` | `inlineData` 最多 14 张，直接读取返回的图片 |
| 异步视频 | `POST /v1/videos` | 通用型号使用 `images` 传参考图或首尾帧。音视频参考、专用角色和声音开关仅按已适配型号支持 |

图片规格可选择 1K、2K、4K。已知型号的可选范围还受型号自身限制。填写新 ID 只适用于相同协议的型号。使用不同端点、字段或任务回执的新协议需要适配器支持。

网站对外继续使用 `POST /v1/images/generations` 和 `POST /v1/videos`。异步回执先保存上游编号，再用原渠道和原密钥查询 `GET /v1/videos/{id}`。已受理的图片任务查询中断时，用户可用原 API Key 访问响应中的 `status_url`。查询异常不重发生成请求。明确拒绝或任务失败按原订单结算退款，提交结果无法确认时保留原订单待核实。

协议来源见[接口概览](https://ztyunjuan.com/docs/#/overview)、[兼容接口](https://ztyunjuan.com/docs/#/compatibility)、[图片任务](https://ztyunjuan.com/docs/#/tasks/images)和[视频任务](https://ztyunjuan.com/docs/#/tasks/videos)。

## 本地验证

运行 `npm test -- tests/funAiConfigurationPanel.test.tsx tests/funAiManualConfiguration.test.ts tests/funAiManualGeneration.test.ts`，覆盖面板、配置保存、价格和启用、同步、重启、网站批量视频、用户 API、失败退款与原任务恢复。测试使用模拟上游，不验证生产密钥或具体新型号的授权。
