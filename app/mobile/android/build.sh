#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
SDK="${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}"
BT="$SDK/build-tools/35.0.0"
OUT="$PWD/work/mobile/android"
rm -rf "$OUT/classes"
mkdir -p "$OUT/classes" outputs/mobile
"$BT/aapt" package -f -M app/mobile/android/AndroidManifest.xml -S app/mobile/android/res -I "$SDK/platforms/android-35/android.jar" -F "$OUT/base.apk"
javac -encoding UTF-8 -source 8 -target 8 -classpath "$SDK/platforms/android-35/android.jar" -d "$OUT/classes" app/mobile/android/src/com/noetix/aihub/*.java
"$BT/d8" --lib "$SDK/platforms/android-35/android.jar" --output "$OUT" "$OUT"/classes/com/noetix/aihub/*.class
cp "$OUT/base.apk" "$OUT/app.apk"
(cd "$OUT" && zip -q app.apk classes.dex)
"$BT/zipalign" -f 4 "$OUT/app.apk" "$OUT/aligned.apk"
if [ ! -f "$OUT/test.keystore" ]; then
 keytool -genkeypair -keystore "$OUT/test.keystore" -storepass android -keypass android -alias aihub-test -dname 'CN=AI Hub Test' -keyalg RSA -validity 3650
fi
"$BT/apksigner" sign --ks "$OUT/test.keystore" --ks-key-alias aihub-test --ks-pass pass:android --out outputs/mobile/AIHub-android-test.apk "$OUT/aligned.apk"
"$BT/apksigner" verify outputs/mobile/AIHub-android-test.apk
