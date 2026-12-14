#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
BASE="$PWD/work/mobile/fixture"
SDK="${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}"
BT="$SDK/build-tools/35.0.0"
mkdir -p "$BASE/android/src" "$BASE/android/res/xml" "$BASE/android/classes" "$BASE/ios/AIHubSmoke.app"
python3 - "$BASE" <<'PY'
from pathlib import Path
import sys,plistlib
b=Path(sys.argv[1])
s=Path('app/mobile/android/src/com/noetix/aihub/NativeApi.java').read_text().replace('http://123.57.62.152:3001','http://10.0.2.2:3197')
(b/'android/src/NativeApi.java').write_text(s)
(b/'android/src/AndroidSmoke.java').write_text(Path('app/mobile/tests/AndroidSmoke.java').read_text())
manifest='''<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.noetix.aihub.smoke"><uses-sdk android:minSdkVersion="26" android:targetSdkVersion="35"/><uses-permission android:name="android.permission.INTERNET"/><application android:label="AI Hub protocol tests" android:usesCleartextTraffic="true"/><instrumentation android:name="com.noetix.aihub.AndroidSmoke" android:targetPackage="com.noetix.aihub.smoke"/></manifest>'''
(b/'android/AndroidManifest.xml').write_text(manifest.replace('<application android:label="AI Hub protocol tests" android:usesCleartextTraffic="true"/>','<application android:label="AI Hub protocol tests" android:theme="@android:style/Theme.Material.Light.NoActionBar" android:usesCleartextTraffic="true"><activity android:name="com.noetix.aihub.MainActivity" android:exported="true"/></application>'))
(b/'android/src/Workbench.java').write_text(Path('app/mobile/android/src/com/noetix/aihub/Workbench.java').read_text())
(b/'android/src/ResumeModule.java').write_text(Path('app/mobile/android/src/com/noetix/aihub/ResumeModule.java').read_text())
(b/'android/src/ShareProvider.java').write_text(Path('app/mobile/android/src/com/noetix/aihub/ShareProvider.java').read_text())
(b/'android/src/MainActivity.java').write_text(Path('app/mobile/android/src/com/noetix/aihub/MainActivity.java').read_text())
s=Path('app/mobile/ios/NativeAPI.swift').read_text().replace('http://123.57.62.152:3001','http://127.0.0.1:3197').replace('url.host == "123.57.62.152", url.port == 3001','url.host == "127.0.0.1", url.port == 3197')
(b/'ios/NativeAPI.swift').write_text(s)
(b/'ios/Model.swift').write_text(Path('app/mobile/ios/AIHubApp.swift').read_text().replace('@main struct AIHubApp', 'struct AIHubApp'))
p=plistlib.load(open('app/mobile/ios/Info.plist','rb'));p.update(CFBundleIdentifier='com.noetix.aihub.smoke',CFBundleExecutable='AIHubSmoke',MinimumOSVersion='15.0')
(b/'ios/AIHubSmoke.app/Info.plist').write_bytes(plistlib.dumps(p))
(b/'ios/simulator.entitlements').write_bytes(plistlib.dumps({'application-identifier':'AIHUBTEST1.com.noetix.aihub.smoke','keychain-access-groups':['AIHUBTEST1.com.noetix.aihub.smoke'],'get-task-allow':True}))
PY
"$BT/aapt" package -f -M "$BASE/android/AndroidManifest.xml" -I "$SDK/platforms/android-35/android.jar" -F "$BASE/android/app.apk"
javac -source 8 -target 8 -encoding UTF-8 -classpath "$SDK/platforms/android-35/android.jar" -d "$BASE/android/classes" "$BASE/android/src/"*.java
"$BT/d8" --lib "$SDK/platforms/android-35/android.jar" --output "$BASE/android" "$BASE/android/classes/com/noetix/aihub/"*.class
(cd "$BASE/android" && zip -q app.apk classes.dex)
"$BT/zipalign" -f 4 "$BASE/android/app.apk" "$BASE/android/aligned.apk"
"$BT/apksigner" sign --ks work/mobile/android/test.keystore --ks-key-alias aihub-test --ks-pass pass:android --out "$BASE/android/smoke.apk" "$BASE/android/aligned.apk"
xcrun swiftc -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" -target arm64-apple-ios15.0-simulator -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __entitlements -Xlinker "$BASE/ios/simulator.entitlements" -parse-as-library app/mobile/tests/IOSSmoke.swift "$BASE/ios/NativeAPI.swift" "$BASE/ios/Model.swift" app/mobile/ios/ResumeModule.swift app/mobile/ios/Workbench.swift -o "$BASE/ios/AIHubSmoke.app/AIHubSmoke"
codesign --force --sign - "$BASE/ios/AIHubSmoke.app"
