#!/bin/sh
# 自建中继冒烟:临时 compose 项目名、临时端口、随机口令与独立数据卷;
# 不碰仓库里的 relay/.env,也不碰本机已跑的中继项目。
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
COMPOSE_FILE="$ROOT/relay/compose.yaml"

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "未找到 docker compose:自建中继冒烟需要 Docker" >&2
  exit 1
fi

PORT=$(node -e 'const net=require("node:net");const s=net.createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});')
PROJECT="aw-relay-smoke-$$"
SMOKE_DIR=$(mktemp -d "${TMPDIR:-/tmp}/aw-relay-smoke.XXXXXX")
ENV_FILE="$SMOKE_DIR/relay.env"
PASSWORD=$(node -e 'console.log(require("node:crypto").randomBytes(18).toString("base64url"))')

compose() {
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" -p "$PROJECT" "$@"
}

cleanup() {
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$SMOKE_DIR"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# 所有用到的变量都显式写入临时 env,避免本机 relay/.env 透传进隔离开关
umask 077
cat > "$ENV_FILE" <<EOF
DSH_SERVER_ACCOUNT=owner@example.invalid
DSH_SERVER_PASSWORD=$PASSWORD
DSH_SERVER_PUBLIC_URL=http://127.0.0.1:$PORT
RELAY_BIND_HOST=127.0.0.1
RELAY_PORT=$PORT
DSH_SERVER_LOG_LEVEL=info
DSH_SERVER_DEVICE_PAIRING_ENABLED=1
DSH_SERVER_P2P_ENABLED=0
DSH_SERVER_TRUSTED_PROXY_IPS=
DSH_SERVER_STUN_URLS=
DSH_SERVER_TURN_URLS=
DSH_SERVER_TURN_SECRET=
DSH_SERVER_TURN_USERNAME=
DSH_SERVER_TURN_PASSWORD=
EOF

compose up -d --quiet-pull

cd "$ROOT"
# 凭据只经环境变量传给子进程,不进命令行参数与日志
if ! env \
  RELAY_SMOKE_URL="http://127.0.0.1:$PORT" \
  RELAY_SMOKE_ACCOUNT="owner@example.invalid" \
  RELAY_SMOKE_PASSWORD="$PASSWORD" \
  pnpm exec tsx scripts/relay-smoke.ts
then
  echo "---- 中继日志(尾部) ----" >&2
  compose logs --tail=100 server >&2 || true
  exit 1
fi
