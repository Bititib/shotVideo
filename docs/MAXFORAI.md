# MaxForAI（迈柯斯）渠道接入说明

协议依据：https://maxforai.top/developer?section=docs 及官方 OpenAPI 3.0.1 规范 `https://maxforai.top/docs/openapi/relay.json`（2026-12-08 核对）。

## 配置方式
- 后台「渠道管理」新增渠道选择 **MaxForAI / 迈柯斯（文本 / 图片 / 视频）**。
- **Base URL**：默认 `https://maxforai.top`（自动规范化去掉重复 `/v1` 或 `/developer`）。
- **API Key**：填入控制台 `sk-...` 密钥，鉴权使用 `Authorization: Bearer sk-...`。
- **测试连接**：调用 `GET /v1/models` 校验鉴权并附带查询 `GET /v1/balance` 展示人民币余额。
- **模型同步与手动添加**：
  - 点击「同步模型」批量导入视频、图片、文本模型（新模型默认停用，管理员配置售价后启用；重同步保留手动添加的型号）。
  - 点击「模型与参数」可手动添加/编辑任意视频、图片、文本模型映射，并支持请求体预览。

## 协议与错误处理
- **异步视频**：`POST /v1/videos`（附带 `Idempotency-Key` 请求头；JSON：`model`, `prompt`, `duration`, `resolution`, `aspect_ratio`, `images`, `videos`, `audios`, `first_frame`, `last_frame`）→ `GET /v1/videos/{id}` 轮询（等待 `completed` 且 `delivery_status === 'ready'` 或可用 URL）→ 成片下载支持 `r2_url` / `official_url` / `url` 或回退 `GET /v1/videos/{id}/content`（仅同源附带 Bearer 鉴权）。
- **图片生成**：`POST /v1/images/generations`（附带 `Idempotency-Key`）→ 同步返回 `data[0].url`；若返回 `202` 则按 `Retry-After` 轮询 `GET /v1/images/generations/{idempotency_key}`。
- **文本对话**：标准 OpenAI 兼容 `POST /v1/chat/completions`。
- **错误分类**：
  - 无任务 ID 且返回 `400/401/402/403/404/422/429` 明确错误或 `503 reference_check_unavailable` 预检失败：明确拒绝并幂等退款，不误入待核实。
  - 无任务 ID 且遇到其他 `5xx`、断线、超时或非 JSON：保留提交未知，不更换 `Idempotency-Key` 盲目重发（渠道默认 `maxRetries = 0`）。
  - 已获取任务 ID 后查询异常：保留原 ID 继续轮询。
