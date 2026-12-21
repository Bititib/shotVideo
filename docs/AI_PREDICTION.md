# AI 视频预测与 3D 试映厅

桌面和手机工作台通过「AI 试映」进入 /app/predictions，开关关闭时导航隐藏。插件、自动采集、模型训练、自动校准和付费调用均未启用。

## 内部运行

仅接收 5–180 秒、150 MB 内的 H.264 MP4。默认关闭时不挂载预测路由、不初始化预测表。侧栏通过现有用户资料中的 predictionAccess 字段判断入口可见性，服务端对每个请求单独校验权限。

1. 以现有网站正常安装流程准备 Node、npm ci、持久化 data 目录和可执行的 ffmpeg、ffprobe。执行 npm run build。使用已有网站登录系统。
2. 启动同机 Gemma。Windows 本地模型目录须含 bin/llama-server.exe 及 gemma4 下的模型、投影文件。依赖和权重不在补丁里。

```powershell
.\scripts\start-prediction-model.ps1 -ModelRoot 'D:\models\local-run'
```

3. 在网站后端环境设置 PREDICTION_ENABLED=1。管理员和超级管理员可进入。其他内部用户用 PREDICTION_USERS 指定逗号分隔的用户数字 ID。重启网站服务。未设置时功能默认关闭。只读访问 /api/predictions/health 需要站内登录，返回 ready=true 后可上传。
4. 服务只连接自身网络命名空间的 127.0.0.1:18644/v1/。容器或异地服务器需预先在该地址配置私有转发或同机部署。不要把未鉴权的 llama-server 暴露到公网。服务器上传限制应大于 150 MB 加表单开销。视频与 SQLite 数据应同步备份，当前不自动清除内部试映原片。
5. 验证命令为 npm run lint、npm run build、npm test -- tests/prediction.test.ts tests/authSession.test.tsx。浏览器需要 WebGL 2 和 H.264 解码。Chrome 或 Edge 可直接查看。

## 方法及限制

每个任务采用 500 个固定画像，开场两个时间窗各抽取每秒两帧并保留现有声轨，静音片段只看画面。画像为合成样本。每次请求只生成 A 或 B，先统一留下方向，再对两次对数几率取均值，最后用 sigmoid 得到 p 和 q。q 指已经留到 2 秒时留至 5 秒的条件概率。全体 2 秒跳出为 1−mean(p)，5 秒留存为 mean(p×q)。同一模型的不同画像存在相关性。未验证真实准确率。剪辑建议根据两个时间段和画像组间概率差生成，不能证明因果关系。

同一用户、视频 SHA-256、语言、方法版本复用任务，类别是元数据。每账号一次一个未完成任务，全站单队列。数据库保存提示词、模型参数、窗口哈希、画像、回执、耗时和本地接口费用 0，不含硬件成本。持久化进度逐条提交，进程异常后约 60 秒租约到期自动接续。未入库的在途本地推理可能重算。显式失败从记录页手动续跑。模型或提示词升级需更新方法版本，避免复用旧结果。运行前确保旧任务已完成。未改变网站订单、渠道、计费及退款逻辑。

## 接口边界

所有路径以 /api/predictions 为前缀，使用当前用户 Bearer 认证并按所有者隔离。原始结果概率为 0 到 1，影院按期望人数取整后带权抽样。

- POST / 上传 multipart 字段 video、language、category。GET / 列出自己的任务。GET /:id 查看详情。GET /:id/video 读取私有视频。POST /:id/resume 继续失败任务。
- POST /:id/observations 是第一阶段手工快照入口。字段为 videoId（字符串）、published（ISO 时间）、market、paid（布尔）、views（正整数）、stay2 和 stay5（百分数）。只追加快照。后续采集插件需要独立授权、平台作品映射、采样时间、去重键和来源校验，不允许客户端冒充官方来源。
- GET /:id/calibration-input 返回 schema=2 的原始预测和快照，开场指标单位为百分数。simulatedCounts 中的 count 是各节点的模拟在场人数，expected 是本轮模型留存概率之和。包含文件哈希、模型方法版本、锁定时间和语言等。后期训练和验证应隔离同源视频并按发布时间划分，剔除非盲测样本。
- prediction_calibrations 按任务与校准版本独立存储。详情返回 calibrations 数组。未开放直接写校准结果的公网接口，不会覆盖原始预测。

## 全片分段试映 v2

前 5 秒保持原实验的 2,000 次推理。按固定种子和各自流失风险选出留下的观众。此后约每 5 秒评估一次，末尾不足一秒的余段合并进上一段，片尾必有节点。每轮仅给尚在场的画像传入该时间窗的音画和已观看时长，交换选项进行两次推理。头像相同，模型不携带此前每段的内容记忆。后段新增推理次数等于各段开始人数之和的两倍。若所有人已离场，后续节点留存为零。

每段根据仍在场画像的条件留存概率总和取整，按各自流失风险抽取本轮离场者。已划走的观众不再加入。此法给出固定种子下的一条模拟路径，受样本抽取、时间窗和模型偏差影响。第 5 秒后离场时刻在对应区间内按固定种子分散，只用于可视化。时轴金点和报告人数对应实际推理节点。旧版本只有 2 秒与 5 秒结果，回看不补造后段数据。升级前应先完成旧版队列，重新提交同一视频可创建 v2 任务。

## 从已合并的 main 在 VPS 上启用试映

适用于项目在 `/opt/shotVideo`、使用仓库默认 Compose、数据库在 `data/app.db` 的 Linux VPS。请先等生成和预测队列清空，确认磁盘可存放新镜像和完整数据备份。部署期间会短暂停机。下列操作需要具有 Docker 权限的同一部署用户。保留现有的生产配置和管理员价格。

```bash
cd /opt/shotVideo &&
git diff --quiet HEAD -- &&
git fetch --no-tags origin main &&
git merge --ff-only FETCH_HEAD &&
bash scripts/deploy-ai-screening.sh
```

脚本从当前提交构建镜像，停机备份 data，保留旧镜像和配置，再重建 app、cinema-bridge。开关由 Compose 覆盖文件设置为 1。无需另外改写 .env.production，也不向公网映射模型端口。重启服务时应继续带上覆盖文件，否则可能关闭入口。不要清除 backups 目录，里面有当前使用的配置和私有备份。

```bash
cd /opt/shotVideo
docker compose -f docker-compose.yml -f "$(cat backups/cinema-current)/cinema.yml" ps
curl -fsS http://127.0.0.1:3001/api/health
```

使用 Windows 电脑提供模型时，在该电脑的仓库目录打开 PowerShell。按实际部署账号、SSH 端口和本地模型目录填写参数。连接脚本会启动或复用本机 Gemma，通过 SSH 远程 Unix 套接字转发，并在应用容器内检查模型名。SSH 服务需要允许远程 Unix 套接字转发。试映期间保持电脑在线和终端运行，授权用户的音画采样会经此连接传到该电脑。

```powershell
.\scripts\connect-ai-screening.ps1 -Server 'user@vps-host' -Port 22 -ModelRoot 'D:\models\local-run'
```

VPS 端可执行 `bash /opt/shotVideo/backups/ai-screening-link/verify.sh` 重新验证模型。网站健康和试映接口未登录返回 401 只说明路由已开启。识别到 gemma-4-E4B-it 后，再由管理员登录前台「AI 试映」并新建预测。模型名匹配不代表已经跑通上传和音画推理。

更新失败先核对日志和备份路径。需要恢复应用镜像时，核实 `backups/cinema-attempt` 指向本次发布目录，再执行该目录的 `rollback.sh`。此操作只回退容器，不恢复数据库或 Git 工作树。若存在数据库迁移，先核实旧版兼容性，避免覆盖新订单及账务数据。
