#!/bin/bash
# Offline development signing using an existing profile and matching local identity.
set -euo pipefail
cd "$(dirname "$0")/../../.."
xcodebuild -project app/mobile/ios/AIHub.xcodeproj -scheme AIHub -sdk iphoneos -configuration Release -derivedDataPath work/mobile/device CODE_SIGNING_ALLOWED=NO build > work/mobile/ios-device-build.log 2>&1
python3 - <<'PY'
from pathlib import Path
import subprocess,plistlib,hashlib,datetime,re,shutil,json,os
built=Path('work/mobile/device/Build/Products/Release-iphoneos/AIHub.app')
bundle=plistlib.loads((built/'Info.plist').read_bytes())['CFBundleIdentifier']
valid=subprocess.check_output(['security','find-identity','-v','-p','codesigning'],text=True)
identities={m.group(1) for line in valid.splitlines() if 'CSSMERR' not in line for m in [re.search(r'\b([A-F0-9]{40})\b',line)] if m}
folders=[Path.home()/'Library/Developer/Xcode/UserData/Provisioning Profiles',Path.home()/'Library/MobileDevice/Provisioning Profiles']
profiles=[Path(os.environ['IOS_PROFILE'])] if os.environ.get('IOS_PROFILE') else [p for folder in folders for p in folder.glob('*.mobileprovision')]
selected=None
for path in profiles:
 try:
  d=plistlib.loads(subprocess.check_output(['security','cms','-D','-i',str(path)],stderr=subprocess.DEVNULL))
  if d['ExpirationDate']<datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None):continue
  if not d.get('ProvisionedDevices'):continue
  appid=d['Entitlements']['application-identifier'];prefix=d['ApplicationIdentifierPrefix'][0]+'.';full=prefix+bundle
  if not (appid==full or appid.endswith('*') and full.startswith(appid[:-1])):continue
  certs=[hashlib.sha1(c).hexdigest().upper() for c in d['DeveloperCertificates']]
  identity=next((v for v in certs if v in identities and (not os.environ.get('IOS_SIGN_IDENTITY') or os.environ['IOS_SIGN_IDENTITY']==v)),None)
  if identity:selected=(path,d,identity,full);break
 except Exception:continue
if not selected:raise SystemExit('未找到适用的本地签名。请在 Xcode 中选择开发团队并准备设备授权；模拟器包仍可使用。')
profile,data,identity,full=selected
out=Path('work/mobile/signed-ipa');app=out/'Payload/AIHub.app'
if app.exists():shutil.rmtree(app)
app.parent.mkdir(parents=True,exist_ok=True)
shutil.copytree(built,app)
widget=app/'PlugIns/PracticeWidget.appex'
widget_bundle=bundle+'.PracticeWidget'
widget_full=data['ApplicationIdentifierPrefix'][0]+'.'+widget_bundle
widget_profiles=([Path(os.environ['IOS_WIDGET_PROFILE'])] if os.environ.get('IOS_WIDGET_PROFILE') else
 [profile]+[p for folder in folders for p in folder.glob('*.mobileprovision')])
widget_signing=None
for candidate in widget_profiles:
 try:
  decoded=plistlib.loads(subprocess.check_output(['security','cms','-D','-i',str(candidate)],stderr=subprocess.DEVNULL))
  if decoded['ExpirationDate']<datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None):continue
  if not set(data['ProvisionedDevices']).issubset(decoded.get('ProvisionedDevices',[])):continue
  if decoded.get('TeamIdentifier')!=data.get('TeamIdentifier'):continue
  pattern=decoded['Entitlements']['application-identifier']
  if not (pattern==widget_full or pattern.endswith('*') and widget_full.startswith(pattern[:-1])):continue
  if identity not in {hashlib.sha1(cert).hexdigest().upper() for cert in decoded['DeveloperCertificates']}:continue
  widget_signing=(candidate,decoded['Entitlements'].copy())
  break
 except Exception:continue
if not widget_signing:raise SystemExit('缺少灵动岛扩展的设备描述文件，请设置 IOS_WIDGET_PROFILE。')
widget_profile,widget_entitlements=widget_signing
widget_entitlements['application-identifier']=widget_full
if 'keychain-access-groups' in widget_entitlements:
 widget_entitlements['keychain-access-groups']=[widget_full]
shutil.copy2(widget_profile,widget/'embedded.mobileprovision')
(out/'widget-entitlements.plist').write_bytes(plistlib.dumps(widget_entitlements))
subprocess.run(['codesign','--force','--sign',identity,'--entitlements',str(out/'widget-entitlements.plist'),
 '--generate-entitlement-der',str(widget)],check=True)
shutil.copy2(profile,app/'embedded.mobileprovision')
ent=data['Entitlements'].copy();ent['application-identifier']=full;ent['keychain-access-groups']=[full]
plistlib.dump(ent,open(out/'entitlements.plist','wb'))
subprocess.run(['codesign','--force','--sign',identity,'--entitlements',str(out/'entitlements.plist'),'--generate-entitlement-der',str(app)],check=True)
subprocess.run(['codesign','--verify','--deep','--strict',str(app)],check=True)
Path('outputs/mobile').mkdir(parents=True,exist_ok=True)
# Profile and signature are part of the signed IPA; private keys never leave Keychain.
subprocess.run(['ditto','-c','-k','--sequesterRsrc','--keepParent',str(out/'Payload'),'outputs/mobile/AIHub-ios-development.ipa'],check=True)
(out/'signing-summary.json').write_text(json.dumps({'bundle':bundle,'deviceCount':len(data['ProvisionedDevices']),'expires':data['ExpirationDate'].isoformat(),'profile':data['Name']},ensure_ascii=False,indent=2))
print('已生成开发测试 IPA，仅支持授权描述文件中登记的设备。')
PY
