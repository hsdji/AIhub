import { useEffect, useState } from 'react';
import { api } from '../api';
export default function RegistrationSettings() {
  const [enabled, setEnabled] = useState(false); const [busy, setBusy] = useState(false); const [message, setMessage] = useState('');
  useEffect(() => { api.get<{ registrationEnabled: boolean }>('/settings/accounts').then(s => setEnabled(s.registrationEnabled)).catch(e => setMessage(e.message)); }, []);
  return <section className="panel account-settings" id="registration"><h2>用户注册</h2><p className="muted">新用户为普通成员，使用独立工作区；模型服务由管理员统一提供。升级后默认关闭注册。</p><label className="policy-toggle"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />允许新用户注册</label>
    <button className="btn primary" disabled={busy} onClick={async () => { setBusy(true); try { await api.put('/settings/accounts', { registrationEnabled: enabled }); setMessage('注册设置已保存'); } catch(e) { setMessage(e instanceof Error ? e.message : '保存失败'); } finally { setBusy(false); } }}>保存注册设置</button>{message && <p role="status">{message}</p>}</section>;
}
