import { useState } from 'react';
import { api } from '../api';
import Preferences from './Preferences';
export default function AccountSettings() {
  const [oldPassword, setOld] = useState(''); const [newPassword, setNew] = useState('');
  const [message, setMessage] = useState(''); const [busy, setBusy] = useState(false);
  return <div className="page settings-page"><header className="page-head"><div><h1>个人设置</h1><p>你的会话、资料和照片保存在独立工作区，模型服务由管理员配置。</p></div></header><Preferences /><section className="panel account-settings"><h2>账号安全</h2>
    <form onSubmit={async e => { e.preventDefault(); setBusy(true); try { await api.post('/auth/password', { oldPassword, newPassword }); setOld(''); setNew(''); setMessage('密码已更新，其他登录已失效'); } catch(e) { setMessage(e instanceof Error ? e.message : '修改失败'); } finally { setBusy(false); } }}>
      <label className="field"><span>原密码</span><input type="password" autoComplete="current-password" value={oldPassword} onChange={e => setOld(e.target.value)} required /></label>
      <label className="field"><span>新密码</span><input type="password" autoComplete="new-password" minLength={8} value={newPassword} onChange={e => setNew(e.target.value)} required /></label>
      <button className="btn primary" disabled={busy}>更新密码</button>{message && <p role="status">{message}</p>}
    </form></section></div>;
}
