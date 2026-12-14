#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
OUT="$PWD/work/mobile/ios/AIHub.app"
mkdir -p outputs/mobile
xcodebuild -project app/mobile/ios/AIHub.xcodeproj -scheme AIHub -sdk iphonesimulator \
  -configuration Debug -derivedDataPath work/mobile/ios-build CODE_SIGNING_ALLOWED=NO \
  ARCHS=arm64 build
rm -rf "$OUT"
ditto work/mobile/ios-build/Build/Products/Debug-iphonesimulator/AIHub.app "$OUT"
/usr/libexec/PlistBuddy -c 'Set CFBundleIdentifier com.noetix.aihub' "$OUT/Info.plist"
widget="$OUT/PlugIns/PracticeWidget.appex"
/usr/libexec/PlistBuddy -c 'Set CFBundleIdentifier com.noetix.aihub.PracticeWidget' "$widget/Info.plist"
codesign --force --sign - "$widget"
codesign --force --sign - "$OUT"
rm -f outputs/mobile/AIHub-ios-simulator.zip
(cd "$(dirname "$OUT")" && zip -qr "$OLDPWD/outputs/mobile/AIHub-ios-simulator.zip" AIHub.app)
