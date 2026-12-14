import { useEffect, useState } from 'react';
import { api, ApiError, type AuthUser } from '../api';

export default function Login({ onLogin }: { onLogin: (user: AuthUser) => void }) {
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [registering, setRegistering] = useState(false);
  const [registrationEnabled, setRegistrationEnabled] = useState(false);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api
      .get<{ needsSetup: boolean; registrationEnabled: boolean }>('/auth/status')
      .then((data) => { setNeedsSetup(data.needsSetup); setRegistrationEnabled(data.registrationEnabled); })
      .catch(() => setError('无法连接服务，请检查网络后刷新页面重试'));
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if ((needsSetup || registering) && password !== confirm) {
      setError('两次输入的密码不一致');
      return;
    }
    setLoading(true);
    try {
      const path = needsSetup ? '/auth/setup' : registering ? '/auth/register' : '/auth/login';
      const data = await api.post<{ user: AuthUser }>(path, { username, password });
      onLogin(data.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '操作失败，请稍后重试');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-glow" />
      <div className="auth-card">
        <div className="auth-brand">
          <span className="logo-mark large">AI</span>
          <h1>俊豪私人工作室</h1>
          <p>{needsSetup ? '首次使用，请创建管理员账号' : registering ? '注册账号，创建自己的工作区' : '登录你的私人 AI 知识工作台'}</p>
        </div>

        <form onSubmit={submit} className="auth-form">
          <label className="field">
            <span>用户名</span>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              minLength={2}
              required
            />
          </label>
          <label className="field">
            <span>密码</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={needsSetup || registering ? 'new-password' : 'current-password'}
              minLength={registering ? 8 : 6}
              placeholder={registering ? "至少 8 位" : "至少 6 位"}
              required
            />
          </label>
          {(needsSetup || registering) && (
            <label className="field">
              <span>确认密码</span>
              <input
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                minLength={6}
                required
              />
            </label>
          )}

          {error && <div className="form-error">{error}</div>}

          <button className="btn primary block" disabled={loading || needsSetup === null}>
            {loading ? '请稍候…' : needsSetup ? '创建并进入' : registering ? '注册并进入' : '登录'}
          </button>
        </form>

        {!needsSetup && registrationEnabled && <button className="link auth-mode" type="button" onClick={() => { setRegistering(!registering); setPassword(''); setConfirm(''); setError(''); setUsername(''); }}>{registering ? '已有账号？返回登录' : '没有账号？注册'}</button>}
        <div className="auth-note">
          数据仅保存在你的服务器上，API Key 使用 AES-256-GCM 加密存储。
        </div>
      </div>
    </div>
  );
}
