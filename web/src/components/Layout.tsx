import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { api, type AuthUser } from '../api';
import { Icon, type IconName } from './Icon';
import { cx } from '../utils';

const navItems: { to: string; label: string; icon: IconName }[] = [
  { to: '/', label: '学习首页', icon: 'dashboard' },
  { to: '/settings/advanced', label: '进阶设置', icon: 'settings' },
];

export default function Layout({
  user,
  onLogout,
}: {
  user: AuthUser;
  onLogout: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [sessionError, setSessionError] = useState('');
  const [healthy, setHealthy] = useState<boolean | null>(null);
  useEffect(() => {
    let disposed = false;
    const check = () => fetch('/api/health', { signal: AbortSignal.timeout(5000) })
      .then(res => { if (!disposed) setHealthy(res.ok); })
      .catch(() => { if (!disposed) setHealthy(false); });
    void check(); const timer = setInterval(check, 30000);
    return () => { disposed = true; clearInterval(timer); };
  }, []);
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('sidebar-collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [siteName, setSiteName] = useState('俊豪私人工作室');
  const location = useLocation();

  useEffect(() => {
    try {
      localStorage.setItem('sidebar-collapsed', collapsed ? '1' : '0');
    } catch {
      // ignore storage failure
    }
  }, [collapsed]);

  useEffect(() => {
    const load = () => {
      api
        .get<{ general: { siteName: string } }>('/settings')
        .then((data) => {
          setSiteName(data.general.siteName);
          document.title = data.general.siteName;
        })
        .catch(() => undefined);
    };
    load();
    window.addEventListener('aihub:general', load);
    return () => window.removeEventListener('aihub:general', load);
  }, []);

  useEffect(() => {
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', close); return () => window.removeEventListener('keydown', close);
  }, []);

  const logout = async () => {
    try {
      await api.post('/auth/logout');
      onLogout();
    } catch { setSessionError('退出登录失败，请恢复网络后重试。'); }
  };

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">跳到主要内容</a>
      <aside className={cx('sidebar', open && 'open', collapsed && 'collapsed')}>
        <div className="brand">
          <span className="logo-mark">AI</span>
          <div className="brand-text">
            <div className="brand-name">{siteName}</div>
            <div className="brand-sub">儿童学习版 · 家长设置</div>
          </div>
        </div>

        <nav className="nav" aria-label="主菜单">
          {navItems
            .filter((item) => item.to !== '/skills' || user.isAdmin)
            .map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                title={collapsed ? item.label : undefined}
                className={({ isActive }) => cx('nav-item', isActive && 'active')}
                onClick={() => setOpen(false)}
              >
                <Icon name={item.icon} />
                <span>{item.label}</span>
              </NavLink>
            ))}
        </nav>

        <div className="sidebar-foot">
          <button
            className="collapse-btn"
            onClick={() => setCollapsed((prev) => !prev)}
            title={collapsed ? '展开菜单' : '收起菜单'}
          >
            <Icon
              name="chevron"
              size={16}
              style={{ transform: collapsed ? 'rotate(-90deg)' : 'rotate(90deg)' }}
            />
            <span>{collapsed ? '展开菜单' : '收起菜单'}</span>
          </button>
          <div className="user-chip">
            <span className="avatar">{user.username.slice(0, 1).toUpperCase()}</span>
            <div className="user-meta">
              <div className="user-name">{user.username}</div>
              <div className="user-role">{user.isAdmin ? '管理员' : '成员'}</div>
            </div>
            <button className="icon-btn" title="退出登录" onClick={logout}>
              <Icon name="logout" size={16} />
            </button>
          </div>
        </div>
      </aside>

      {open && <div className="nav-backdrop" onClick={() => setOpen(false)} />}

      <div className="main-area">
        <header className="topbar">
          <button className="icon-btn mobile-only" aria-label="打开菜单" aria-expanded={open} onClick={() => setOpen(true)}>
            <Icon name="menu" />
          </button>
          <div className="topbar-title">
            {location.pathname.startsWith('/stats')
              ? '概览'
              : navItems.find((n) =>
                  n.to === '/' ? location.pathname === '/' : location.pathname.startsWith(n.to),
                )?.label || '俊豪私人工作室'}
          </div>
          <div className="topbar-right">
            <span className={cx('status-dot', healthy === false && 'offline')} /> {healthy === null ? '检查连接中' : healthy ? '服务已连接' : '连接中断'}
          </div>
        </header>
        {sessionError && <div className="banner error" role="alert">{sessionError}<button className="btn small" onClick={() => void logout()}>重试退出</button></div>}
        <main className="content" id="main-content" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
