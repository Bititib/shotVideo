# Pokoo 渠道接入说明

协议依据：https://pokoo.wiki/api-docs （2026-12-07 核对）。

## 配置方式
- 后台「渠道管理」新增渠道选择 **Pokoo（视频 / 图片）**。
- **Base URL**：默认 `https://pokoo.wiki/v1`（也兼容输入 `https://pokoo.wiki` 或 `https://pokoo.wiki/openapi/v1`）。
- **API Key**：填入 Pokoo 控制台生成的 `sk-...` 密钥，鉴权使用 `Authorization: Bearer sk-...`。
- **模型同步与手动添加**：
  - 点击「测试连接」调用 `GET /v1/models` 校验鉴权与可用模型数。
  - 点击「同步模型」批量导入视频与图片型号（新模型默认停用，管理员设置本站售价后启用；支持重同步保留手动添加模型）。
  - 点击「模型与参数」可手动添加/编辑自定义本站模型 ID 映射，并支持请求体预览。

## 协议与错误处理
- **异步视频**：`POST /v1/videos`（JSON：`model`, `prompt`, `duration`, `resolution` 大写 `480P/720P/1080P`, `ratio`, `images`, `videos`, `audios`）→ 轮询 `GET /v1/videos/:id`（状态 `submitting`/`running`/`completed`/`failed`）→ 成片下载支持 `video_url` 或回退 `GET /v1/videos/:id/content?download=1`（同源附带 Bearer 鉴权，跨域不泄露密钥）。
- **同步图片**：`POST /v1/images/generations`（JSON：`model`, `prompt`, `ratio`, `resolution`, `images`）→ 返回 `data[0].url`。
- **错误分类**：
  - 无任务 ID 且返回 `400 / 401 / 402 / 403 / 404 / 422 / 429` 明确报错：标记明确拒绝，立即结束并幂等退款，不误入待核实。
  - 无任务 ID 且遇到 `5xx`、断线、超时或非 JSON：保留为提交结果未知，不盲目重发（渠道默认 `maxRetries = 0`）。
  - 已获取任务 ID 后查询接口异常：保留原任务 ID 继续轮询，不误判失败或退款。

## 价格监控
- Pokoo 官方文档目前未公开实时价格查询接口，在「价格监控」面板中明确标注为未监控及原因。
