#!/usr/bin/env bash
# 发布 + 源码归档：一条命令走完，全程只需输一次服务器密码。
#
#   ./deploy/publish.sh                # 上传部署包 + 完整源码，然后 detached 构建部署
#   ./deploy/publish.sh --code-only    # 只把完整源码（含 app/mobile）传到服务器 /root，不部署
#   ./deploy/publish.sh --no-deploy    # 只上传两个包并校验，部署留给自己执行
#   ./deploy/publish.sh --repack       # 先跑测试/构建重新打部署包，再走完整流程
#   ./deploy/publish.sh --dry-run      # 只打印将执行的命令，不碰服务器
#
# 分工：
#   /tmp/aihub-deploy.tar.gz        -> 服务器 /tmp/，交给 deploy/deploy.sh deploy 覆盖 /opt/aihub
#   /tmp/aihub-full-src-*.tar.gz    -> 服务器 /root/aihub-src/<时间戳>/，只做源码归档，永不参与构建
#
# 安全边界：本脚本不生成 APP_SECRET、不改 /opt/aihub/.env、不动 data/，也不含任何凭据。
# 远程构建用 setsid nohup 脱离 SSH，构建期间断线不会让部署作废。

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
HOST="${HOST:-root@123.57.62.152}"
APP_DIR="${APP_DIR:-/opt/aihub}"
TARBALL="${TARBALL:-/tmp/aihub-deploy.tar.gz}"
CODE_DIR_REMOTE="${CODE_DIR_REMOTE:-/root/aihub-src}"
SOCK="/tmp/pp$$.sock"  # macOS 的 TMPDIR 太长，Unix socket 路径上限 104 字节

DRY=0
DEPLOY=1
REPACK=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --code-only) DEPLOY=0; SKIP_DEPLOY_UPLOAD=1 ;;
    --no-deploy) DEPLOY=0 ;;
    --repack) REPACK=1 ;;
    -h | --help)
      sed -n '2,15p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      printf '[fail] 未知参数：%s（支持 --code-only / --no-deploy / --repack / --dry-run）\n' "$arg" >&2
      exit 2
      ;;
  esac
done

say() { printf '\n==> %s\n' "$*"; }
ok() { printf '[ok] %s\n' "$*"; }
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

sha() { shasum -a 256 "$1" | awk '{print $1}'; }

# ---------- 0. 本地包就绪 ----------
if [ "$REPACK" = "1" ]; then
  say "重新打部署包（含后端测试与前端构建）"
  export PATH="/Applications/DevEco-Studio.app/Contents/tools/node/bin:$PATH"
  run bash "$SRC_DIR/deploy/deploy.sh" pack
fi

if [ "$DRY" = "0" ]; then
  if [ "${SKIP_DEPLOY_UPLOAD:-0}" != "1" ] && [ ! -f "$TARBALL" ]; then
    fail "本地没有 ${TARBALL}，先执行：./deploy/deploy.sh pack 或 $0 --repack"
    exit 1
  fi
  [ -f "$TARBALL" ] || SKIP_DEPLOY_UPLOAD=1
fi

TS="$(date +%Y%m%d-%H%M%S)"
CODE_TARBALL="$(ls -t /tmp/aihub-full-src-*.tar.gz 2>/dev/null | head -1 || true)"
if [ -z "$CODE_TARBALL" ]; then
  say "打包完整源码（含 app/mobile，排除 node_modules/.env/data/work/outputs/dist/.build）"
  CODE_TARBALL="/tmp/aihub-full-src-$TS.tar.gz"
  if [ "$DRY" = "1" ]; then
    printf '    [dry] 生成 %s\n' "$CODE_TARBALL"
  else
    COPYFILE_DISABLE=1 tar czf "$CODE_TARBALL" \
      --exclude='./data' --exclude='./work' --exclude='./outputs' --exclude='./.git' \
      --exclude='./.env' --exclude='*/node_modules' --exclude='*/dist' --exclude='*/.build' \
      --exclude='*/build' --exclude='*/DerivedData' --exclude='.DS_Store' --exclude='._*' \
      --exclude='*.tar.gz' -C "$SRC_DIR" .
  fi
fi

if [ "$DRY" = "0" ]; then
  say "安装包体检"
  FILES="$CODE_TARBALL"
  if [ "${SKIP_DEPLOY_UPLOAD:-0}" != "1" ]; then
    FILES="$TARBALL $CODE_TARBALL"
  fi
  for f in $FILES; do
    bad="$(tar tzf "$f" | grep -E '(^\./\.env$|/\.env$|^\./data/|node_modules|^\./work/|^\./outputs/|/\.build/)' || true)"
    if [ -n "$bad" ]; then
      printf '%s\n' "$bad" | head -5 >&2
      fail "${f} 混进了密钥或数据，已中止"
      exit 1
    fi
    printf '[ok] %s（%s，%s 个条目，无 .env / data / node_modules）\n' \
      "$(basename "$f")" "$(du -h "$f" | cut -f1)" "$(tar tzf "$f" | wc -l | tr -d ' ')"
  done
  DEPLOY_SHA=""
  if [ "${SKIP_DEPLOY_UPLOAD:-0}" != "1" ]; then
    DEPLOY_SHA="$(sha "$TARBALL")"
  fi
  CODE_SHA="$(sha "$CODE_TARBALL")"
  printf '   deploy sha256 %s\n   code   sha256 %s\n' "${DEPLOY_SHA:-本次不传}" "$CODE_SHA"
fi

# ---------- 1. 一条主连接（这里只会要一次密码） ----------
say "连接 ${HOST}（需要输入一次密码）"
[ "$DRY" = "1" ] || rm -f "$SOCK"
run ssh -o ControlMaster=yes -o ControlPath="$SOCK" -o ControlPersist=600 -o ConnectTimeout=20 \
  -fN "$HOST"

ssh_run() {
  if [ "$DRY" = "1" ]; then
    printf '    [dry] ssh %s "%s"\n' "$HOST" "$1"
    return 0
  fi
  ssh -o ControlPath="$SOCK" "$HOST" "$1"
}

# ---------- 2. 服务器前置检查：目录、密钥文件、有没有残留构建 ----------
say "服务器前置检查"
if [ "$DRY" = "1" ]; then
  printf '    [dry] ssh %s "test -d %s -a -f %s/.env -a -f %s/docker-compose.yml"\n' "$HOST" "$APP_DIR" "$APP_DIR" "$APP_DIR"
  printf '    [dry] ssh %s "pgrep -f [c]ompose.build"\n' "$HOST"
else
  pre="$(ssh -o ControlPath="$SOCK" "$HOST" \
    "test -d '$APP_DIR' && test -f '$APP_DIR/.env' && test -f '$APP_DIR/docker-compose.yml' && echo PRECHECK_OK || echo PRECHECK_FAIL")"
  if [ "$pre" != "PRECHECK_OK" ]; then
    fail "$APP_DIR 缺少目录、.env 或 docker-compose.yml，先人工确认再发布（不要新建 .env / APP_SECRET）"
    exit 1
  fi
  busy="$(ssh -o ControlPath="$SOCK" "$HOST" "pgrep -f '[c]ompose build' || true")"
  if [ -n "$busy" ]; then
    fail "服务器上还有正在跑的 compose build（pid：$busy），先确认 /tmp/deploy-run.log，避免两轮构建并发写同一日志"
    exit 1
  fi
  ok "$APP_DIR 就绪，无残留构建进程"
fi

# ---------- 3. 上传部署包 ----------
if [ "${SKIP_DEPLOY_UPLOAD:-0}" != "1" ]; then
  say "上传部署包 -> $HOST:/tmp/"
  run scp -o ControlPath="$SOCK" "$TARBALL" "$HOST:/tmp/"
  if [ "$DRY" = "0" ]; then
    remote="$(ssh -o ControlPath="$SOCK" "$HOST" "sha256sum '$TARBALL' | cut -d' ' -f1")"
    [ "$remote" = "$DEPLOY_SHA" ] || { fail "部署包 sha256 不一致：$remote"; exit 1; }
    ok "部署包已完整落在 $TARBALL"
  fi
fi

# ---------- 4. 上传完整源码并归档到 /root（不参与构建，deploy 覆盖不到） ----------
say "上传完整源码 -> $HOST:/tmp/ 并解压到 $CODE_DIR_REMOTE/$TS/"
run scp -o ControlPath="$SOCK" "$CODE_TARBALL" "$HOST:/tmp/"
if [ "$DRY" = "1" ]; then
  printf '    [dry] ssh %s "校验 sha256 后解压归档"\n' "$HOST"
else
  remote_code="$(ssh -o ControlPath="$SOCK" "$HOST" "sha256sum '$CODE_TARBALL' | cut -d' ' -f1")"
  if [ "$remote_code" != "$CODE_SHA" ]; then
    fail "源码包 sha256 不一致：local $CODE_SHA / server $remote_code"
    exit 1
  fi
  ssh -o ControlPath="$SOCK" "$HOST" \
    "mkdir -p '$CODE_DIR_REMOTE/$TS' && tar xzf '$CODE_TARBALL' -C '$CODE_DIR_REMOTE/$TS' && rm -f '$CODE_TARBALL' && du -sh '$CODE_DIR_REMOTE/$TS' && ls '$CODE_DIR_REMOTE/$TS'"
  ok "源码已归档并解压：$CODE_DIR_REMOTE/$TS"
fi

if [ "$DEPLOY" != "1" ]; then
  say "只上传模式：未部署"
  printf '   继续部署：%s "cd %s && setsid nohup bash deploy/deploy.sh deploy >/tmp/deploy-run.log 2>&1 </dev/null & echo started"\n' \
    "ssh $HOST" "$APP_DIR"
  exit 0
fi

# ---------- 5. detached 部署（构建期间断线不影响） ----------
say "启动部署（后台脱离 SSH，日志 /tmp/deploy-run.log）"
ssh_run "cd '$APP_DIR' && setsid nohup bash deploy/deploy.sh deploy >/tmp/deploy-run.log 2>&1 </dev/null & echo STARTED"

say "完成。接下来看进度"
cat <<EOF
   实时日志：ssh $HOST "tail -f /tmp/deploy-run.log"
   健康状态：ssh $HOST "cd $APP_DIR && bash deploy/deploy.sh status"
   回滚备份：ssh $HOST "cd $APP_DIR && bash deploy/deploy.sh backups"
   源码归档：$HOST:$CODE_DIR_REMOTE/$TS（deploy 不会覆盖这里）
EOF
printf '   部署成功后我会自己用 HTTP 核对 uptime 归零与前端资源哈希变化。\n'
