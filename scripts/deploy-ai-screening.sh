#!/usr/bin/env bash
# Run from a normal SSH session on the deployment host.
set -Eeuo pipefail
umask 077
cd /opt/shotVideo
revision=$(git rev-parse --verify HEAD)
fail() { printf '停止更新，%s\n' "$*" >&2; exit 1; }
for tool in git docker curl tar realpath mktemp flock; do command -v "$tool" >/dev/null || fail "缺少 $tool"; done
test -s .env.production && test -s data/app.db && test -s docker-compose.yml || fail '生产文件、数据库或 Compose 文件缺失'
[[ ! -L data ]] || fail 'data 是符号链接，请先核对实际挂载及备份路径'
[[ -z "${COMPOSE_FILE:-}" ]] || fail '存在自定义 COMPOSE_FILE，需保留现有部署配置'
for f in compose.{yml,yaml} compose.override.{yml,yaml} docker-compose.override.{yml,yaml}; do
  [[ ! -f "$f" ]] || fail "检测到额外 Compose 文件 $f，需先核对部署配置"
done
git diff --quiet HEAD -- || fail '本机有未提交的受控文件变更，已保留现场'
cid=$(docker inspect -f '{{.Id}}' shot-video)
[[ "$(docker compose -f docker-compose.yml ps -q app)" == "$cid" ]] || fail '当前应用容器与 Compose 项目不符'
mount=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Source}}{{end}}{{end}}' shot-video)
[[ "$mount" == "$(realpath data)" ]] || fail '当前数据库挂载不在项目的 data 目录'
git cat-file -e "$revision:server/routes/prediction.ts"
git cat-file -e "$revision:client/src/pages/prediction/PredictionPage.tsx"
[[ ! -L backups ]] || fail '请核对备份目录'
mkdir -p backups
exec 9>backups/.cinema-deploy.lock
flock -n 9 || fail '已有试映更新正在运行'
bak=$(mktemp -d "$PWD/backups/cinema-$(date +%Y%m%d-%H%M%S)-XXXXXX")
label=$(basename "$bak")
image="shot-video:$label"
linkdir="$PWD/backups/ai-screening-link"
[[ ! -L "$linkdir" ]] || fail '请核对模型转发目录'
mkdir -p "$linkdir"
chmod 700 "$linkdir"
echo "备份及配置目录 $bak"
printf '%s\n' "$revision" > "$bak/revision.txt"
old=$(docker inspect -f '{{.Image}}' shot-video)
previous_image=$(docker inspect -f '{{.Config.Image}}' shot-video)
printf '%s\n' "$old" > "$bak/previous-image.txt"
docker tag "$old" "shot-video:rollback-$label"
cp .env.production "$bak/env.production"
cp docker-compose.yml "$bak/compose-before.yml"
printf 'services:\n  app:\n    image: shot-video:rollback-%s\n' "$label" > "$bak/rollback.yml"
if [[ -s backups/cinema-current ]]; then
  prev=$(cat backups/cinema-current)
  if [[ "$prev" == "$PWD"/backups/cinema-* && -f "$prev/cinema.yml" && "$previous_image" == "shot-video:$(basename "$prev")" ]]; then
    [[ "$(docker image inspect -f '{{.Id}}' "$previous_image")" == "$old" ]] || fail '旧版本镜像标记已变化'
    printf '%s\n' "$prev" > "$bak/previous-release"
  fi
fi
# Keep database recovery separate. A code rollback must never overwrite newer orders.
cat > "$bak/rollback.sh" <<'ROLLBACK'
#!/usr/bin/env bash
set -euo pipefail
dir=$(cd "$(dirname "$0")" && pwd)
cd /opt/shotVideo
if [[ -s "$dir/previous-release" ]]; then
  prev=$(cat "$dir/previous-release")
  [[ "$(docker image inspect -f '{{.Id}}' "shot-video:$(basename "$prev")")" == "$(cat "$dir/previous-image.txt")" ]] || { echo "旧试映镜像已经变化，请核对回退版本"; exit 1; }
  docker compose -f docker-compose.yml -f "$prev/cinema.yml" up -d --no-build --force-recreate app cinema-bridge
  printf '%s\n' "$prev" > backups/cinema-current
else
  docker compose -f docker-compose.yml -f "$dir/cinema.yml" stop cinema-bridge || true
  docker compose -f docker-compose.yml -f "$dir/rollback.yml" up -d --no-deps --no-build --force-recreate app
  : > backups/cinema-current
fi
curl -fsS --retry 20 --retry-delay 3 --retry-connrefused --max-time 5 http://127.0.0.1:3001/api/health
ROLLBACK

# Build only committed sources, with no live database, secrets or local uploads.
git archive "$revision" | docker build --label "org.opencontainers.image.revision=$revision" -t "$image" -
docker run --rm --network none --entrypoint sh "$image" -ec '
  command -v ffmpeg
  command -v ffprobe
  test -s server/services/prediction.ts
  grep -rq "/app/predictions" client/dist/assets
'
cat > "$bak/relay.cjs" <<'NODE'
const net = require('node:net');
const relay = net.createServer(client => {
  const peer = net.connect('/link/active.sock');
  const close = () => { peer.destroy(); client.destroy(); };
  for (const s of [client, peer]) {
    s.setTimeout(200000,close);
    s.once('error',close);
    s.once('close',close);
  }
  client.pipe(peer).pipe(client);
});
relay.listen(18644,'127.0.0.1');
NODE
cat > "$bak/cinema.yml" <<YAML
services:
  app:
    image: "$image"
    environment:
      PREDICTION_ENABLED: "1"
  cinema-bridge:
    image: "$image"
    restart: unless-stopped
    network_mode: "service:app"
    depends_on: [app]
    entrypoint: ["node", "/relay.cjs"]
    command: []
    healthcheck:
      disable: true
    volumes:
      - "$linkdir:/link:ro"
      - "$bak/relay.cjs:/relay.cjs:ro"
YAML
compose=(docker compose -f docker-compose.yml -f "$bak/cinema.yml")
"${compose[@]}" config -q
"${compose[@]}" run --rm --no-deps --entrypoint node app --import tsx -e "import('./server/config/env.ts')"
echo '正在准备备份，备份期间网站会短暂停机。'
df -h "$PWD"
du -sh data
[[ "$(docker inspect -f '{{.Id}}' shot-video)" == "$cid" ]] || fail '当前容器已变化'
echo "如需排查请保留 $bak"
trap 'docker compose -f docker-compose.yml start app || true' EXIT
docker compose -f docker-compose.yml stop -t 90 app
tar -czf "$bak/data.tar.gz" data
tar -tzf "$bak/data.tar.gz" >/dev/null
printf '%s\n' "$bak" > backups/cinema-attempt
trap - EXIT
trap 'echo "更新未通过健康检查。保留数据库，按需回退应用可执行 bash $bak/rollback.sh" >&2' ERR
"${compose[@]}" up -d --no-build --force-recreate app cinema-bridge
"${compose[@]}" ps
curl -fsS --max-time 5 --retry 24 --retry-delay 3 --retry-connrefused http://127.0.0.1:3001/api/health
echo
"${compose[@]}" exec -T app node --input-type=module -e '
  if(process.env.PREDICTION_ENABLED!=="1") throw Error("PREDICTION_ENABLED");
  const r=await fetch("http://127.0.0.1:3000/api/predictions/health");
  if(r.status!==401) throw Error("Expected authenticated route, got "+r.status);
  console.log("AI screening enabled, unauthenticated request rejected (401)");
'
printf '%s\n' "$bak" > backups/cinema-current
cat > "$linkdir/verify.sh" <<'CHECK'
#!/usr/bin/env bash
set -eu
docker exec -i shot-video node --import tsx --input-type=module - <<'NODE'
import {checkModel} from './server/services/prediction.ts';
if(process.env.PREDICTION_ENABLED!=='1') throw Error('AI screening disabled');
const {id}=await checkModel();
console.log('AI screening ready:',id);
NODE
CHECK
trap - ERR
echo "AI 试映已开启。请连接模型后再上传视频。"
echo "本次发布目录 $bak"
