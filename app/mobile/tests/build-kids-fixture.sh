#!/bin/bash
# Builds a fixture copy of the full iOS app that talks to the local kids demo
# server (app/mobile/tests/kids_fixture.py on 127.0.0.1:3197) and skips login.
# The delivered build (app/mobile/ios/build.sh) keeps the production server.
set -euo pipefail
cd "$(dirname "$0")/../../.."
BASE="$PWD/work/mobile/kids-fixture"
OUT="$BASE/AIHubKids.app"
rm -rf "$BASE"
mkdir -p "$BASE/src" "$OUT"
cp app/mobile/ios/*.swift "$BASE/src/"
cp app/mobile/tests/KidsDemo.swift "$BASE/src/"
python3 - "$BASE" <<'PY'
import plistlib, sys
from pathlib import Path
base = Path(sys.argv[1])
native = base / 'src' / 'NativeAPI.swift'
text = native.read_text()
text = text.replace('http://123.57.62.152:3001', 'http://127.0.0.1:3197')
text = text.replace('url.host == "123.57.62.152", url.port == 3001',
                    'url.host == "127.0.0.1", url.port == 3197')
text = text.replace('private var value: String = ""',
                    'private var value: String = "aihub_session=fixture-token-0123456789abcdef"')
native.write_text(text)
app = base / 'src' / 'AIHubApp.swift'
text = app.read_text()
old = 'WindowGroup { HubRoot().environmentObject(model).preferredColorScheme(.dark).tint(violet) }'
new = '''WindowGroup {
      if let demo = KidsDemoRoot.requested() {
        demo.environmentObject(model)
      } else {
        HubRoot().environmentObject(model).preferredColorScheme(.dark).tint(violet)
      }
    }'''
assert old in text, 'AIHubApp WindowGroup 未找到'
app.write_text(text.replace(old, new))
practice = base / 'src' / 'KidsPractice.swift'
text = practice.read_text()
for needle in ('@State private var count = 5',
               '@State private var useCustom = false',
               '@State private var customText = ""'):
    assert needle in text, needle
text = text.replace('@State private var count = 5',
                    '@State private var count = KidsDemoArgs.customCount ?? 5')
text = text.replace('@State private var useCustom = false',
                    '@State private var useCustom = KidsDemoArgs.customCount != nil')
text = text.replace('@State private var customText = ""',
                    '@State private var customText = KidsDemoArgs.customCount.map { String($0) } ?? ""')
practice.write_text(text)
kids = base / 'src' / 'KidsModule.swift'
text = kids.read_text()
needle = '@State private var reportSubject = ""'
assert needle in text, '学习看板学科状态未找到'
text = text.replace(needle, '@State private var reportSubject = KidsDemoArgs.value("-kidsReportSubject") ?? ""')
head, photo = text.split('struct KidsPhotoAskPage: View {', 1)
needle = '.task { await load() }'
assert needle in photo, '拍照问问题加载入口未找到'
photo = photo.replace(needle, '''.task {
      await load()
      if KidsDemoArgs.present("-kidsShowOriginal"), !history.isEmpty {
        showSavedImage("fixture-photo")
      } else if KidsDemoArgs.present("-kidsOpenPhotoHistory"), let item = history.first {
        openHistory(item.id)
      } else if KidsDemoArgs.present("-kidsAskTeacher") {
        imageId = "fixture-photo"
        question = KidsDemoArgs.value("-kidsAskTeacher") ?? ""
        submit()
      } else if KidsDemoArgs.present("-kidsUploadPhoto") {
        let image = UIGraphicsImageRenderer(size: CGSize(width: 120, height: 120)).image { context in
          UIColor.white.setFill()
          context.fill(CGRect(x: 0, y: 0, width: 120, height: 120))
        }
        recognize(image)
      }
    }''', 1)
photo = photo.replace('@State private var expanded = false', '@State private var expanded = KidsDemoArgs.present("-kidsShowFullExplanation")', 1)
kids.write_text(head + 'struct KidsPhotoAskPage: View {' + photo)
info = plistlib.load(open('app/mobile/ios/Info.plist', 'rb'))
info.update(CFBundleIdentifier='com.noetix.aihub.kidsfixture', CFBundleExecutable='AIHubKids',
            CFBundleName='AIHub 演示', CFBundleDisplayName='AIHub 演示',
            MinimumOSVersion='15.0', UIDeviceFamily=[1, 2])
(base / 'Info.plist').write_bytes(plistlib.dumps(info))
(base / 'simulator.entitlements').write_bytes(plistlib.dumps({
    'application-identifier': 'AIHUBTEST1.com.noetix.aihub.kidsfixture',
    'get-task-allow': True,
    'keychain-access-groups': ['AIHUBTEST1.com.noetix.aihub.kidsfixture'],
}))
PY
SDK=$(xcrun --sdk iphonesimulator --show-sdk-path)
xcrun swiftc -sdk "$SDK" -target arm64-apple-ios15.0-simulator \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __entitlements -Xlinker "$BASE/simulator.entitlements" \
  -parse-as-library "$BASE/src/AIHubApp.swift" "$BASE/src/NativeAPI.swift" "$BASE/src/ResumeModule.swift" \
  "$BASE/src/LearningModule.swift" "$BASE/src/VideoModule.swift" "$BASE/src/Workbench.swift" \
  "$BASE/src/KidsModule.swift" "$BASE/src/KidsPractice.swift" "$BASE/src/KidsDemo.swift" \
  "$BASE/src/PracticeReminder.swift" "$BASE/src/PracticeActivityAttributes.swift" \
  -o "$OUT/AIHubKids"
cp "$BASE/Info.plist" "$OUT/Info.plist"
cp app/mobile/ios/Icons/*.png "$OUT/"
codesign --force --sign - "$OUT"
echo "fixture app -> $OUT"
