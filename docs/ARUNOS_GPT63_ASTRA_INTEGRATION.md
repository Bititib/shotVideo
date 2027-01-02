# Arunos（GPT-6.3 Astra）渠道接入说明

## 本次目标

- **用户要求**：为当前网站接入 `https://a.arunos.com` 的 `gpt6.3 Astra` 模型。
- **渠道 / 模型 / 变更类型**：新增独立渠道类型 `arunos`，接入文本与视觉对话模型 `gpt-6.3-astra`（显示名 `GPT-6.3 Astra`）。
- **官方文档核对日期与依据**：2027-01-02 核对公开文档 `https://a.arunos.com/#/docs`、`https://a.arunos.com/docs/astra`、`https://a.arunos.com/docs/gpt`。
- **尚未完成的真实验证**：本次仅完成本地实现与模拟回归测试；因未提供真实 Arunos API Key 且未授权真实付费调用，生产线上真实 Key 连通性与端到端扣费尚待管理员配置 Key 后验证。

## 协议核对事实

- **Base URL**：`https://a.arunos.com`（兼容输入 `https://a.arunos.com/v1`、`https://a.arunos.com/#/docs`、`https://a.arunos.com/docs/astra` 等，自动规范化避免重复 `/v1`）。
- **鉴权方式**：`Authorization: Bearer <API_KEY>`（保存和发送时自动清理误粘贴的 `Bearer ` 前缀；禁止跟随跨源重定向 `redirect: 'error'`）。
- **模型身份与规格**：
  - 对外公开模型 ID / 内部模型 ID / 上游真实模型 ID：`gpt-6.3-astra`（不加渠道前缀）；显示名称：`GPT-6.3 Astra`。
  - 能力登记：`["text"]`（不会误暴露到图片生成页面或 `/v1/images/generations`；定价分类为 `text` / `per_token`；网站对话 `/api/chat/models` 与 `websiteChatAttachments` 明确识别 `arunos` `gpt-6.3-astra` 为 `imageInput: true` 支持 `image_url` 看图）。
  - 规格上限：上下文 `1,050,000` Tokens、最大输入 `922,000` Tokens、最大输出 `128,000` Tokens。
  - 推理强度（`reasoning_effort`）：`gpt-6.3-astra` 支持 `low` / `medium` / `high` / `xhigh` / `max`（不传由上游默认处理；不支持 `none`，本地预检拦截）。
  - 文档参考成本（仅供后台查看，不自动作为本站售价）：每百万 Tokens 输入 ¥1.20 / 缓存命中 ¥0.07 / 输出 ¥6.00（输入+输出+缓存 > 272,000 同价）。
- **已接入端点**：
  - `GET /v1/models`：测试连接与同步授权核对、模型与参数授权目录读取。
  - `GET /v1/balance`：免费只读余额查询，测试连接时展示人民币余额与可用额度。
  - `POST /v1/chat/completions`：支持同步 JSON 与流式 SSE（流式自动附带 `stream_options.include_usage = true`）、多轮消息、`image_url`、`tools`/`tool_choice`、`reasoning_effort`、按后台配置放开最大输出（`gpt-6.3-astra` 默认 `128,000`）。
  - `POST /v1/responses`：开放原生 OpenAI Responses API 转发，支持 JSON 与 SSE（`response.output_text.delta` / `response.completed` 等事件）、`reasoning.effort`、`max_output_tokens`、`store` 及 `input_tokens`/`output_tokens` 精准结算。

## 实际调用链与渠道专属判定

1. **后台渠道管理**：`ChannelsPage.tsx` → `ChannelService.createChannel/updateChannel`（强制 `maxRetries = 0`、规范化 URL 与 Key）→ `ChannelService.testChannel`（并发调用 `GET /v1/models` + `GET /v1/balance`，报告 `gpt-6.3-astra` 是否已授权与人民币余额）→ `syncArunosModels`（默认同步 `gpt-6.3-astra`，新模型 `isActive = 0`，不覆盖重名异渠道产品或管理员售价/开关，保留手动添加的其他 Arunos 文本模型）。
2. **后台模型与参数**：`ChannelModelConfigurationPanel.tsx` → `channelModelConfigurationService.ts` + `arunosModelConfigService.ts`（仅允许 `text` 型号，读取授权目录并展示 `gpt-6.3-astra` 官方参考价说明；支持逐模型自定义**最大输出 Tokens**、**是否支持网站对话看图**、**允许的推理强度列表**及**站内默认推理强度**，并支持请求体样例预览）。
3. **对外 API & 网站对话**：`server/routes/v1.ts` (`handleChatCompletion`、`handleResponses`)、`server/routes/websiteChat.ts`、`client/src/pages/ChatPage.tsx`：
   - 网站对话页在选中支持推理强度的 Arunos 模型时显示「推理强度」选择器（默认读取后台配置的站内默认强度，不传则交由上游默认），提交前严格校验并透传 `reasoning_effort`。
   - 预扣前执行 `arunosChatParameterError` / `arunosResponsesParameterError` 本地校验（遵循后台自定义的最大输出与推理强度范围；不扣费、不发送）。
   - 开发者模型目录（`developerModelService.ts`）、复制示例（`apiModelExamples.ts`）与接口文档页（`DocsPage.tsx`、`ApiModelsPage.tsx`）同步暴露 `/v1/responses`。
   - Arunos 独立错误判定（`classifyArunosChatError`）：
     - 文档明确的不扣费拒绝：HTTP `400/401/402/403/404/422/429`（含 `error.message`）及 Arunos OpenAI 风格结构化 JSON `502`（含 `error.message` 与 `error.type`，依据文档“只有 HTTP 200 扣费；4xx/5xx 不扣费”）→ 幂等退款（`reservation.cancel()`），不误入待核实，保留脱敏后的状态码/原因/请求编号。
     - 非 JSON 网关 `502`/HTML、未列明 `5xx`、断线超时、流式返回 JSON、SSE 缺 `[DONE]`/`response.completed`、非法 JSON、`data.error`/`response.failed`、缺用量、非流式 HTTP 200 缺 `choices`/`output`/`usage` 或含 `error` → 保留 `reservation.review()`，绝不盲目重试或自动退款。
4. **站内文本分析与技能链**：
   - `server/services/aiService.ts`：`analyzeImage` 遵循后台 `imageInput` 与 `defaultReasoningEffort` 配置经 `arunos` `/v1/chat/completions` 看图分析；整段视频上传分析明确提示切换支持视频直传的模型，不误走 Gemini。
   - `server/services/studioSkillService.ts`、`server/services/reconstructionTextAnalysisService.ts`、`server/services/precisionAnalysis.ts`、`server/services/reconstructionTextResponse.ts`：统一规范化 Arunos URL，遵循后台配置的 `defaultReasoningEffort` 与 `maxOutputTokens`，使用独立 `'Arunos'` 协议错误分类，一键复刻拆解对 Arunos 直接走已核实的 `image_url` 关键帧拼图路径。
   - `server/services/priceMonitorService.ts`：标注 `arunos` 未开放实时单价接口的原因说明。

## 管理员上线配置步骤

1. 在后台「渠道管理」点击「添加渠道」，渠道类型选择 **Arunos（GPT-6.3 Astra / 文本对话）**（Base URL 默认 `https://a.arunos.com`）。
2. 填入 Arunos API Key，保存后点击「测试连接」确认 `gpt-6.3-astra` 授权状态与余额。
3. 点击「同步模型」导入 `gpt-6.3-astra`（默认停用）。
4. 在「定价管理」中为 `gpt-6.3-astra` 配置本站百万 Token 输入/输出售价（可选配置「推理等级分档价」按 `low / medium / high / xhigh / max` 分别设置输入与输出单价，留空自动沿用基础单价），再于「模型管理」中启用。

## 验证记录

- **新增回归测试**（全量通过）：
  - `tests/arunosIntegration.test.ts`（6/6 通过）：URL/Key 规范化、Chat 与 Responses 本地参数校验、`ChannelService` 建/测/同步、重名异渠道保护、后台自定义 Arunos 参数（最大输出/看图/推理强度/站内默认强度）持久化与校验、非文本草稿拒绝、`PricingService` 文本分类、开发者目录暴露 `/v1/chat/completions` 与 `/v1/responses` 及示例生成、不泄露到生图目录、`studioSkillService` / `reconstructionTextAnalysisService` / `AIService.analyzeImage` 路由及跨渠道错误隔离。
  - `tests/arunosChatRoutes.test.ts`（12/12 通过）：真实 `/v1/chat/completions`、`/v1/responses` 与 `/api/chat` 路由 + 独立 SQLite 账本，覆盖非流式与流式 SSE 精准结算、网站对话推理强度下拉元数据与参数校验/透传、后台自定义输出上限与推理强度生效、本地校验零扣费、文档明确拒绝（`400/401/402/403/404/429` 及结构化 Arunos JSON `502`）一次性幂等退款、非 JSON HTML `502`/未列 `500`/断线/不完整流进入 `review` 不重发及密钥脱敏。
- **相关既有回归测试**（全部通过，无新增回归）：
  - `image2proChatRoutes`、`websiteChat`、`channelModelConfiguration`、`maxforaiIntegration`、`developerModels`、`priceMonitorService`、`channelNameRedaction`、`publicApiErrorPrivacy`、`generationErrorPrivacy`、`channelProtocolAvailability`、`channelModelRegistration`、`channelCatalogPreservation`、`channelBaseUrlPersistence`、`publicApiErrorPrivacyIntegration`、`reconstructionStoryChannel`、`reconstructionTextAnalysis`、`studioSkills`、`skillPromptEnhancement`、`billingReservation`（共 21 个测试文件、248 项测试通过）。
- **类型检查与构建（核实既有环境/基线问题）**：
  - `tsc --noEmit`：本次全部改动文件 0 报错；唯一报错为 `origin/main` 基线既有问题 `server/services/hmFaceProcessingService.ts(95,9)`（`ort-wasm-simd.wasm` 类型定义不匹配，已在未改动基线 `scratch/zy-snapshot` 复现）。
  - `vite build`：全部 2,080 个模块正常转换（含本次修改的前端页面与面板）；打包阶段在既有文件 `client/src/utils/imageNormalization.ts` 的 `referenceImage.worker` 处因 esbuild target 解构限制失败（已在未改动基线 `scratch/zy-snapshot` 复现）。
  - jsdom 前端单测（`websiteChatPage.test.tsx`、`channelDetailsWorkflow.test.tsx`）：因共享依赖目录 `jsdom` 的 `LRUCache is not a constructor` 既有环境问题无法启动 worker。
- **尚未完成项**：尚未推送至远端、尚未部署，且尚未在生产环境使用真实 Arunos API Key 进行付费连通实测。
