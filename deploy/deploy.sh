#!/usr/bin/env bash
# AI Hub 打包 / 部署 / 回滚脚本
#
# 本机：
#   ./deploy/deploy.sh pack           # 自检 + 构建 + 打包到 /tmp/aihub-deploy.tar.gz
#   ./deploy/deploy.sh upload         # 上传到服务器 /tmp/
#   ./deploy/deploy.sh pack-upload    # 打包并上传
#
# 服务器（root，先完成上传）：
#   ./deploy/deploy.sh deploy         # 备份旧源码 -> 解压 -> 构建 -> 重启 -> 健康检查
#   ./deploy/deploy.sh status         # 查看容器、健康接口、前端资源
#   ./deploy/deploy.sh backups        # 列出源码备份
#   ./deploy/deploy.sh rollback [TS]  # 回滚到指定备份（默认最近一次）
#
# 可用环境变量：
#   HOST=root@123.57.62.152   APP_DIR=/opt/aihub        TARBALL=/tmp/aihub-deploy.tar.gz
#   COMPOSE_FILE=docker-compose.yml                    PORT=3001
#   HEALTH_URL=http://127.0.0.1:3001/api/health        SKIP_CHECKS=1（跳过测试与构建）
#   KEEP_TARBALL=1（部署成功后保留服务器上的安装包）

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="${SRC_DIR:-$(cd "$SCRIPT_DIR/.." && pwd)}"
HOST="${HOST:-root@123.57.62.152}"
APP_DIR="${APP_DIR:-/opt/aihub}"
TARBALL="${TARBALL:-/tmp/aihub-deploy.tar.gz}"
BACKUP_DIR="${BACKUP_DIR:-/root}"
COMPOSE_FILE="${COMPOSE_FILE:-docker-compose.yml}"
PORT="${PORT:-3001}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:${PORT}/api/health}"
CONTAINER="aihub"

say() { printf '\n==> %s\n' "$*"; }
ok() { printf '[ok] %s\n' "$*"; }
warn() { printf '[warn] %s\n' "$*" >&2; }
die() { printf '[fail] %s\n' "$*" >&2; exit 1; }

compose() {
  if docker compose version >/dev/null 2>&1; then
    docker compose -f "$COMPOSE_FILE" "$@"
  elif command -v docker-compose >/dev/null 2>&1; then
    docker-compose -f "$COMPOSE_FILE" "$@"
  else
    die "未找到 docker compose"
  fi
}

usage() {
  sed -n '2,19p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit "${1:-0}"
}

# ---------- 本机打包 ----------

check_no_sensitive() {
  local bad
  bad="$(tar tzf "$1" | grep -E '(^\./data/|/node_modules/|^\./node_modules/|/dist/|^\./\.env$|^\./work/|^\./outputs/|\.DS_Store$|/\._|^\./\._|\.git/)' || true)"
  if [ -n "$bad" ]; then
    printf '%s\n' "$bad" | head -20 >&2
    die "包内包含数据、密钥或构建产物，已中止（见上方清单）"
  fi
}

pack() {
  command -v npm >/dev/null 2>&1 || die "未找到 npm，请先安装 Node.js"
  [ -f "$SRC_DIR/package.json" ] || die "项目根目录不正确：$SRC_DIR"
  cd "$SRC_DIR"

  if [ "${SKIP_CHECKS:-0}" != "1" ]; then
    say "运行测试：npm test"
    npm test
    say "构建：npm run build"
    npm run build
  else
    warn "SKIP_CHECKS=1，跳过测试和构建"
  fi

  say "打包源码 -> $TARBALL"
  rm -f "$TARBALL"
  COPYFILE_DISABLE=1 tar czf "$TARBALL" \
    --exclude='./data' \
    --exclude='./work' \
    --exclude='./outputs' \
    --exclude='./app' \
    --exclude='./.git' \
    --exclude='./.env' \
    --exclude='*/node_modules' \
    --exclude='*/dist' \
    --exclude='.DS_Store' \
    --exclude='._*' \
    .
  check_no_sensitive "$TARBALL"

  local size count
  size="$(du -h "$TARBALL" | cut -f1 | tr -d ' ')"
  count="$(tar tzf "$TARBALL" | wc -l | tr -d ' ')"
  ok "打包完成：${TARBALL}（${size}，${count} 个条目）"
}

upload() {
  [ -f "$TARBALL" ] || die "本地没有 ${TARBALL}，请先执行：$0 pack"
  say "上传到 $HOST:/tmp/"
  scp "$TARBALL" "$HOST:/tmp/"
  ok "上传完成"
}

# ---------- 服务器部署 ----------

wait_health() {
  say "等待健康检查：$HEALTH_URL"
  local i body
  for i in $(seq 1 30); do
    if body="$(curl -fsS "$HEALTH_URL" 2>/dev/null)"; then
      ok "健康检查通过：$body"
      return 0
    fi
    sleep 2
  done
  return 1
}

show_state() {
  say "容器状态"
  docker ps -a --format '{{.Names}}\t{{.Status}}' | grep -E "^${CONTAINER}([[:space:]]|$)" || true
  say "健康接口"
  curl -s "$HEALTH_URL" || true
  printf '\n'
  say "前端资源"
  curl -s "http://127.0.0.1:${PORT}/" | grep assets || warn "未读到页面资源，可能前端未就绪"
  say "最近日志"
  docker logs --tail=30 "$CONTAINER" 2>&1 | tail -30 || true
}

deploy() {
  [ "$(id -u)" = "0" ] || die "部署需要在服务器上以 root 执行"
  cd "$APP_DIR" 2>/dev/null || die "目录不存在：$APP_DIR"
  [ -f "$COMPOSE_FILE" ] || die "缺少 $APP_DIR/$COMPOSE_FILE"
  [ -f "$APP_DIR/.env" ] || die "缺少 $APP_DIR/.env，请保留原部署密钥，不要重新生成"
  [ -f "$TARBALL" ] || die "未找到安装包 ${TARBALL}，请先在本机 upload"
  tar tzf "$TARBALL" >/dev/null 2>&1 || die "安装包损坏：$TARBALL"

  local ts backup
  ts="$(date +%Y%m%d-%H%M%S)"
  backup="$BACKUP_DIR/aihub-src-backup-$ts.tar.gz"
  mkdir -p "$BACKUP_DIR"

  say "备份现有源码 -> $backup"
  tar czf "$backup" \
    --exclude=./data \
    --exclude='./.bak-*' \
    --exclude=./.env \
    --exclude=./deploy.log \
    .
  printf '%s' "$ts" > "$BACKUP_DIR/last-backup-ts.txt"
  ok "备份完成"

  say "解压新代码（.env 与 data/ 不受影响）"
  tar xzf "$TARBALL" -C "$APP_DIR"

  say "构建镜像（可能需要几分钟，失败时旧容器仍在运行）"
  compose build

  say "启动容器"
  compose up -d

  if ! wait_health; then
    show_state >&2 || true
    die "健康检查失败。回滚命令：$0 rollback $ts"
  fi

  show_state

  if [ "${KEEP_TARBALL:-0}" != "1" ]; then
    rm -f "$TARBALL"
    ok "已清理服务器安装包（KEEP_TARBALL=1 可保留）"
  fi

  ok "部署完成，本次备份：$backup"
}

rollback() {
  [ "$(id -u)" = "0" ] || die "回滚需要在服务器上以 root 执行"
  cd "$APP_DIR" 2>/dev/null || die "目录不存在：$APP_DIR"

  local ts backup
  ts="${1:-}"
  if [ -z "$ts" ]; then
    [ -f "$BACKUP_DIR/last-backup-ts.txt" ] || die "没有回滚记录，请指定时间戳：$0 rollback <TS>"
    ts="$(cat "$BACKUP_DIR/last-backup-ts.txt")"
  fi
  backup="$BACKUP_DIR/aihub-src-backup-$ts.tar.gz"
  [ -f "$backup" ] || die "备份不存在：$backup"

  say "回滚到 ${ts}：${backup}"
  tar xzf "$backup" -C "$APP_DIR"

  say "重新构建并启动"
  compose build
  compose up -d

  if ! wait_health; then
    show_state >&2 || true
    die "回滚后健康检查仍失败，请查看日志"
  fi
  show_state
  ok "回滚完成"
}

status() {
  cd "$APP_DIR" 2>/dev/null || die "目录不存在：$APP_DIR"
  show_state
}

backups() {
  ls -lh "$BACKUP_DIR"/aihub-src-backup-*.tar.gz 2>/dev/null || die "没有找到备份"
  printf '\n最近一次：%s\n' "$(cat "$BACKUP_DIR/last-backup-ts.txt" 2>/dev/null || echo '未知')"
}

case "${1:-}" in
  pack) pack ;;
  upload) upload ;;
  pack-upload) pack; upload ;;
  deploy) deploy ;;
  rollback) shift; rollback "${1:-}" ;;
  status) status ;;
  backups) backups ;;
  -h|--help|help|'') usage 0 ;;
  *) usage 1 ;;
esac
