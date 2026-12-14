#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
studio="${DEVECO_STUDIO_CONTENTS:-/Applications/DevEco-Studio.app/Contents}"
export DEVECO_SDK_HOME="${DEVECO_SDK_HOME:-$studio/sdk}"
export PATH="$studio/tools/node/bin:$PATH"
"$studio/tools/hvigor/bin/hvigorw" --no-daemon -p product=default -p module=entry@default -p buildMode=debug assembleHap
