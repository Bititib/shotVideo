# 2026-12-19 模型同步与型号传递修复

基线为 `e301873`。后台通过 `POST /api/admin/channels/:id/sync-models` 调用 `ChannelService.syncModels`。旧的共用导入引用了仓库不存在的 `shared/hussVideo.js`，在发起目录请求前就会报错。HUSS 现在独立加载同步实现，三个渠道共用写入事务。

## 目录和型号

- [MJ](MJ_CHANNEL.md) 只接收授权目录中的 `mj_imagine`，保留 `mj-imagine-1k`、图片类型和四图交付。沿用既有 KMAI 命名迁移。
- [FunAI](funai-omni-flash-11-switch.md) 按适配器识别图片和视频，图片销售规格按分辨率分开。保留原内部销售 ID，对外仍使用无渠道前缀的型号。Omni 只将旧默认映射升级到 `omniomni-flash-1.1`，保留手动覆写。仅返回旧型号时提示授权缺失。
- [HUSS 统一视频协议](https://www.huss.top/api-docs/unified-video.md) 区分账号 `GET /v1/models` 与带 `X-Huss-Video-API: unified-v1` 的 `GET /v1/videos/models`。同步对新视频取二者交集，按真实返回解析时长、比例、分辨率、参考素材和最少图片数。未确认的能力不新建线路。新型号优先沿用已保存的本站名称，无映射时使用经校验的授权型号，遇到其他提供商或别名冲突保留原项并提示。新模型默认停用。
- [HUSS Midjourney V8.2](https://www.huss.top/api-docs/midjourney-style.md) 按图片接入，1K / 2K、单张普通参考图。既有 [BB 渠道 A](HUSS_BB_CHANNEL_A.md) 和手动选择的 B 沿用独立配置。BB/HSS 已由 KK 或 Mo 管理时不重新绑定。管理员把原目录线路改指统一视频时，重启检查保留协议、型号和渠道匹配的线路。

目录查询在事务外进行。写入时重新检查渠道身份，按最新删除记录、逐渠道解除关联记录、手工映射和规格合并。模型、线路与渠道绑定在事务中注册，写入失败回滚。有效的 MJ、FunAI 授权列表不再包含某个已接入型号时，暂停该渠道的对应可用项，保留映射与规格，重新授权后可恢复。HUSS 空授权目录或目录请求失败时保留原配置。同步本身不创建价格、不改余额、不重放生成，也不更新历史任务。

## 页面与接口

- 探索、社区、技能、电商与模型链接向图片和视频页传递选中型号。原作品复刻优先。明确指定但当前不可用时，提示重新选择，避免套用其他型号提交。
- 后台资金流水按关联任务、操作与账户类型推断来源，仅读取和展示，不新增账本列。
- 桌宠润色使用有权限的已启用文本模型。游客、不可用或调用失败时返回模板。登录用户每分钟最多 10 次，想法最多 6,000 字，风格与运镜各 200 字，模型输出上限 512 tokens。沿用现有润色接口的计费行为，未新增用户扣款。已登录的有效请求可能产生上游文本用量。
- 恢复 [插件所需的公开能力](lingxu-plugin-1.1.0.txt)。仅模型目录按字段白名单输出 `routingLimits`。渠道、路由标识、成本和密钥仍从该字段剔除。匿名目录和标准价格目录分别验证。

## 验证

- TypeScript 和前端生产构建通过。针对性回归覆盖 66 个文件、1,145 项，全部通过。
- 在内存数据库和模拟上游下，使用 tsx 运行真实同步服务，三条渠道各同步两次。第二次新增均为 0。只发生 8 次模拟 GET。
- 关键测试包括 `channelCatalogPreservation`、`hussModelConfiguration`、`hussMidjourney`、`mjIntegration`、`funAiIntegration`、`funAiOmniSwitch`、`modelCatalog`、`publicApiErrorPrivacy`、`fundLedgerTaskLinks`、`skillPromptEnhancement` 和 `studioHandoff`。
- 未使用生产账号、真实生成、线上同步或 VPS 部署。

## 扩展回归对比

扩展运行 132 个测试文件，2,069 项通过，20 项失败，另有 1 个未捕获异常。将原版 `e301873` 的代码和原始测试单独解包，复测失败文件。最终 20 项失败均在基线复现，未捕获异常同样来自模型目录页面测试缺少 `getModelSuccessRates` 模拟方法。原来失败的 FunAI 公开模型参数检查已经通过。

- 10 项涉及后台价格按钮、KK 路由入口、模型中心路由和页面模拟。
- 3 项涉及后台模型统计的查询次数断言。
- 7 项涉及其他渠道的旧目录、默认定价或启动配置预期，分布在 `channelBaseUrlPersistence`、`developerModels`、`integratedModelSync`、`pidoiChannelSync` 和 `wxHaidiYueChannelConfig`。

本次不修改上述无关产品行为。HUSS 面板测试按实际列表项核对跨标签的原因文字。BB/HSS 和 V6K 的标准目录测试保留原价格断言，同时检查匿名目录不返回价格。
