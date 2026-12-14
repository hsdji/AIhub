#!/usr/bin/env bash
# 一条命令走完：打包自检 -> 上传 -> 服务器部署 -> 状态 -> 公网健康检查
#
#   ./deploy/release.sh              # 复用现有 /tmp/aihub-deploy.tar.gz，直接上传并部署
#   ./deploy/release.sh --pack       # 先跑测试与构建重新打包，再上传部署
#   ./deploy/release.sh --upload-only # 只上传并校验 sha256，不在服务器上部署
#   ./deploy/release.sh --dry-run    # 只打印将要执行的命令，不碰服务器
#
# 服务器只接受密码登录时，这里靠 SSH ControlMaster 复用一条连接：整个过程只输一次密码，
# 脚本里不保存、不读取、不回显任何凭据。想要彻底的免密，请改用 ssh-copy-id 安装公钥。
#
# 安全边界：deploy.sh 的 deploy 分支负责备份源码（排除 data/ 与 .env）后再覆盖代码，
# 本脚本不生成新的 APP_SECRET、不动 data/、不启动第二份共用数据库的容器。

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
HOST="${HOST:-root@123.57.62.152}"
APP_DIR="${APP_DIR:-/opt/aihub}"
TARBALL="${TARBALL:-/tmp/aihub-deploy.tar.gz}"
PUBLIC_HEALTH="${PUBLIC_HEALTH:-http://${HOST#*@}:3001/api/health}"
SOCK="/tmp/ah$$.sock"  # macOS 的 TMPDIR 太长，Unix socket 路径上限 104 字节

PACK=0
DRY=0
UPLOAD_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --pack) PACK=1 ;;
    --upload-only) UPLOAD_ONLY=1 ;;
    --dry-run) DRY=1 ;;
    -h | --help)
      sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      printf '[fail] 未知参数：%s（支持 --pack / --upload-only / --dry-run）\n' "$arg" >&2
      exit 2
      ;;
  esac
done

say() { printf '\n==> %s\n' "$*"; }
fail() { printf '[fail] %s\n' "$*" >&2; }

run() {
  if [ "$DRY" = "1" ]; then
    printf '    [dry] %s\n' "$*"
    return 0
  fi
  "$@"
}

cleanup() {
  [ "$DRY" = "1" ] && return 0
  ssh -o ControlPath="$SOCK" -O exit "$HOST" 2>/dev/null || true
  rm -f "$SOCK"
}
trap cleanup EXIT

# ---------- 0. 本机自检与打包 ----------
if [ "$PACK" = "1" ]; then
  say "重新打包（含后端测试与前端构建）"
  run bash "$SRC_DIR/deploy/deploy.sh" pack
elif [ ! -f "$TARBALL" ] && [ "$DRY" = "0" ]; then
  fail "本地没有 ${TARBALL}，先执行：$0 --pack"
  exit 1
fi

if [ -f "$TARBALL" ] && [ "$DRY" = "0" ]; then
  say "安装包体检：条目数与敏感文件"
  count="$(tar tzf "$TARBALL" | wc -l | tr -d ' ')"
  size="$(du -h "$TARBALL" | cut -f1 | tr -d ' ')"
  bad="$(tar tzf "$TARBALL" | grep -E '(^\./data/|^\./\.env$|/node_modules/|^\./outputs/|^\./work/)' || true)"
  if [ -n "$bad" ]; then
    printf '%s\n' "$bad" | head -10 >&2
    fail "安装包混进了数据或密钥，已中止"
    exit 1
  fi
  printf '[ok] %s（%s，%s 个条目，无 .env / data / node_modules）\n' "$TARBALL" "$size" "$count"
fi

# ---------- 1. 打开一条可复用的 SSH 主连接（这里只会要一次密码） ----------
say "连接 ${HOST}（需要输入一次密码）"
[ "$DRY" = "1" ] || rm -f "$SOCK"
run ssh -o ControlMaster=yes -o ControlPath="$SOCK" -o ControlPersist=300 -o ConnectTimeout=20 \
  -fN "$HOST"

# ---------- 2. 复用主连接上传安装包 ----------
say "上传 -> $HOST:/tmp/"
run scp -o ControlPath="$SOCK" "$TARBALL" "$HOST:/tmp/"

if [ "$DRY" = "0" ]; then
  say "校验服务器上的安装包"
  local_hash="$(shasum -a 256 "$TARBALL" | awk '{print $1}')"
  remote_hash="$(ssh -o ControlPath="$SOCK" "$HOST" \
    "sha256sum '$TARBALL' 2>/dev/null | cut -d' ' -f1 || shasum -a 256 '$TARBALL' | cut -d' ' -f1" || true)"
  printf '   local  %s\n   server %s\n' "${local_hash:-未算出}" "${remote_hash:-未取到}"
  if [ -z "$remote_hash" ] || [ "$local_hash" != "$remote_hash" ]; then
    fail "sha256 不一致：上传未成功，请查看上面的 scp 报错"
    exit 1
  fi
  printf '[ok] 安装包已完整落在服务器 %s\n' "$TARBALL"
fi

if [ "$UPLOAD_ONLY" = "1" ]; then
  say "只上传模式：未部署"
  printf '   继续部署：ssh %s "cd %s && bash deploy/deploy.sh deploy && bash deploy/deploy.sh status"\n' \
    "$HOST" "$APP_DIR"
  exit 0
fi

# ---------- 3. 服务器上部署（备份旧源码由 deploy.sh 负责） ----------
say "部署：$APP_DIR/deploy/deploy.sh deploy"
if [ "$DRY" = "1" ]; then
  printf '    [dry] ssh %s "cd %s && bash deploy/deploy.sh deploy && bash deploy/deploy.sh status"\n' \
    "$HOST" "$APP_DIR"
else
  ssh -o ControlPath="$SOCK" "$HOST" \
    "cd '$APP_DIR' && bash deploy/deploy.sh deploy && bash deploy/deploy.sh status"
fi

# ---------- 4. 公网健康检查 ----------
if [ "$DRY" = "1" ]; then
  printf '    [dry] curl -s %s\n' "$PUBLIC_HEALTH"
else
  say "公网健康检查：$PUBLIC_HEALTH"
  body="$(curl -s -m 15 "$PUBLIC_HEALTH" || true)"
  printf '%s\n' "${body:-未取到响应}"
  case "$body" in
    *'"ok":true'*) printf '[ok] 线上已响应，可继续做功能抽验\n' ;;
    *)
      fail "健康检查异常。回滚：ssh $HOST \"cd $APP_DIR && bash deploy/deploy.sh backups\""
      exit 1
      ;;
  esac
fi

say "完成"
printf '   部署记录：%s 的 deploy.log\n' "$APP_DIR"
printf '   回滚：ssh %s "cd %s && bash deploy/deploy.sh rollback <时间戳>"\n' "$HOST" "$APP_DIR"
