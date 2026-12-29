# 拉片分段交付

在「剧本定稿」或「单页全览」中选择「分段交付」。页面读取当前分镜脚本表、项目画幅、画风和镜头提示词。纯文本剧本的独立修改不会自动解析成分镜。分段编辑不会回写原剧本或触发付费模型。

- 默认按 30 秒参考时长分组，保留完整镜头。分段设置可指定递增的结束镜序，末段自动补齐。单个长镜可能超过参考时长。
- 生成秒数只影响提示词。按秒数重排从分镜重建当前段。中文双引号内的文案受锁定保护，确认新文案会重设基线。
- 原片由网站已有媒体接口预览。导出使用登录态请求项目的 `GET /demo/projects/:id/reference-part?start=0&end=8`，也支持原有 API 挂载路径。每段最多 600 秒，每个服务进程最多同时处理两段。FFmpeg 按原速导出，FFprobe 校验音轨和时长。纯剧本项目仅输出文本。
- 可导入连续分镜 JSON、原工作台的 `segment-project-v1` 进度或单段 TXT。检查导入内容确实属于当前原片。带原片的项目会核对总时长。没有分镜表的旧进度只能逐段编辑。
- 本标签页按项目暂存编辑，关闭前可下载进度。全部 TXT 打包包含每段文本和进度 JSON，不含视频。精修指令可复制后手动使用，图片编号仍需与实际参考图核对。

## 本地预览

在仓库根目录运行 `node scripts/reconstruction-preview.mjs`，打开终端打印的链接。需要项目依赖、FFmpeg 和 FFprobe。示例服务只监听 127.0.0.1:4187，使用独立的 .runtime/demo 模拟数据。15 秒示例可将每段参考秒数改为 8，查看两段之间的切换。用 Ctrl+C 结束预览。

## 验证

运行 `npm run lint`、`npm run build` 和 `npm test -- tests/reconstructionDelivery.test.tsx tests/reconstructionRepair.test.ts tests/reconstructionTextAnalysis.test.ts tests/videoReconstructionMainIntegration.test.ts`。
