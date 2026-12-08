# Xdeal 渠道接入说明

协议依据：https://xdeal.dev/console/docs 官方 Markdown 文档 `x-deal-api-docs.md`（2026-12-08 核对）。

## 配置方式
- 后台「渠道管理」新增渠道选择 **Xdeal（视频 / 图片）**。
- **Base URL**：默认 `https://api.xdeal.dev`（填写 `https://xdeal.dev` 或控制台链接时自动规范化为 `https://api.xdeal.dev`）。
- **API Key**：填入控制台生成的 API Key，鉴权使用 `Authorization: Bearer YOUR_API_KEY`（自动去除误粘贴的 `Bearer ` 前缀）。
- **模型同步与手动添加**：
  - 点击「测试连接」调用 `GET /v1/models` 校验鉴权与可用型号数量。
  - 点击「同步模型」批量导入全部启用视频与图片型号（内置 20 款文档型号的精确规格，新模型默认停用，重同步保留手动添加的型号）。
  - 点击「模型与参数」可手动添加/编辑自定义模型 ID 映射并预览真实 JSON 请求体。

## 5 类协议自动适配（统一 `POST /v1/videos` 异步任务）
1. **Seedance / HappyWan / MiniMax-H3**：`{ model, prompt, ratio, duration, resolution }`，支持 `first_image`/`last_image`（互斥）或 `referenceImages`/`referenceVideos`/`referenceAudios`。
2. **豆包官转直通（`doubao-seedance-*`）**：严格按白名单构造 `content[]`（`text`、`image_url`、`video_url`、`audio_url` 及 `role`），避免未知字段触发 `422`。
3. **Google 视频（`veo3.1`、`omni-flash`、`veo3.1-fast`、`veo3.1-lite`）**：按参考图/首尾帧自动推导 `mode` 与 `images_url`。
4. **Google 图片（`nano-banana2`、`nano-banana-pro`）**：走 `POST /v1/videos` 异步提交 + 轮询 `GET /v1/videos/{id}`。
5. **OpenAI 图片（`gpt-image-2-official`）**：走 `POST /v1/videos`（`quality`, `size`, `urls`, `n: 1`）异步提交 + 轮询。

## 错误判定与防重提
- `POST /v1/videos` 非幂等，渠道默认 `maxRetries = 0`。
- 无任务 ID 的 `400/401/402/403/404/422/429` 明确拒绝立即失败并幂等退款；无 ID 的 `5xx`/超时保持提交未知不盲目重发；已有任务 ID 后查询异常保留原 ID 继续轮询。
- 下载成片时仅对同源 `api.xdeal.dev` 附带 Bearer 鉴权，对 `cdn.xdeal.dev` 签名直链不发送 Bearer。
