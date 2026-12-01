#!/bin/zsh
set -eu
cd -- "${0:A:h}"

if ! command -v node >/dev/null || ! command -v npm >/dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'; then
  print -u2 '请先安装 Node.js 24 或更高版本，以及 npm。'
  exit 1
fi

port="${PORT:-3001}"
bind="${HOST:-0.0.0.0}"
case "$bind" in
  '0.0.0.0'|'::'|'127.0.0.1'|'localhost') browser_host='localhost' ;;
  *:*) browser_host="[$bind]" ;;
  *) browser_host="$bind" ;;
esac
url="http://${browser_host}:${port}"

ready() {
  curl --noproxy '*' --max-time 2 -fsS "$url/api/health" 2>/dev/null |
    node -e 'let s=""; process.stdin.on("data",c=>s+=c).on("end",()=>{try{const x=JSON.parse(s);process.exit(x.status==="ok"&&x.sqlite==="ok"?0:1)}catch{process.exit(1)}})'
}
open_tavern() {
  print "AI 酒馆已就绪  $url"
  if [[ "$(uname -s)" == Darwin ]]; then open "$url"; fi
}

if ready; then
  open_tavern
  exit 0
fi
if [[ ! -x node_modules/.bin/tsc ]]; then npm ci; fi
if [[ ! -f apps/web/dist/index.html || ! -f apps/server/dist/index.js || ! -f packages/shared/dist/index.js ]]; then
  npm run build
fi

(
  for attempt in {1..45}; do
    if ready; then open_tavern; exit 0; fi
    sleep 1
  done
  print -u2 "酒馆服务未能通过健康检查  $url/api/health"
) &
watcher=$!
trap 'kill "$watcher" 2>/dev/null || true' EXIT
npm run start
