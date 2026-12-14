import { useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { api, ApiError, type AuthUser } from './api';
import Layout from './components/Layout';
import Login from './pages/Login';
import Settings from './pages/Settings';
import Chat from './pages/Chat';
import AccountSettings from './components/AccountSettings';
import ParentHome from './kids/ParentHome';
import ChildHome from './kids/ChildHome';
import Ask from './kids/Ask';
import Library from './kids/Library';
import SourcePages from './kids/SourcePages';
import Mistakes from './kids/Mistakes';
import Practice from './kids/Practice';
import PracticeCenter from './kids/PracticeCenter';
import { BankPaper, QuestionBankPage } from './kids/QuestionBank';
import Units from './kids/Units';
import Dictation from './kids/Dictation';
import Stars from './kids/Stars';
import Report from './kids/Report';
import KidsSettings from './kids/Settings';
import KidsModelRoles from './kids/ModelRoles';
import { applyPreferences } from './components/Preferences';
applyPreferences();

export default function App() {
  const [user, setUser] = useState<AuthUser | null | undefined>(undefined);

  const acceptUser = (next: AuthUser | null) => {
    try {
      const previous = sessionStorage.getItem('aihub:user-id');
      if (previous !== next?.id) for (const key of Object.keys(sessionStorage)) if (key.startsWith('aihub:draft:')) sessionStorage.removeItem(key);
      if (next) sessionStorage.setItem('aihub:user-id', next.id); else sessionStorage.removeItem('aihub:user-id');
    } catch { /* private mode */ }
    setUser(next);
  };

  useEffect(() => {
    api
      .get<{ user: AuthUser }>('/auth/me')
      .then((data) => acceptUser(data.user))
      .catch(error => { if (error instanceof ApiError && error.status === 401) acceptUser(null); else setUser(null); });
  }, []);

  useEffect(() => {
    const handler = () => acceptUser(null);
    window.addEventListener('aihub:unauthorized', handler);
    return () => window.removeEventListener('aihub:unauthorized', handler);
  }, []);

  if (user === undefined) {
    return (
      <div className="splash">
        <div className="splash-logo">
          <span className="logo-mark">AI</span>
        </div>
        <div className="splash-text">正在加载…</div>
      </div>
    );
  }

  if (!user) {
    return <Login onLogin={acceptUser} />;
  }

  return (
    <Routes>
      <Route path="/" element={<ParentHome onLogout={() => acceptUser(null)} />} />
      <Route path="/child/:childId" element={<ChildHome />} />
      <Route path="/child/:childId/ask" element={<Ask />} />
      <Route path="/child/:childId/library" element={<Library />} />
      <Route path="/child/:childId/library/:docId/pages" element={<SourcePages />} />
      <Route path="/child/:childId/mistakes" element={<Mistakes />} />
      <Route path="/child/:childId/question-bank" element={<QuestionBankPage />} />
      <Route path="/child/:childId/practice-center" element={<PracticeCenter />} />
      <Route path="/child/:childId/units" element={<Units />} />
      <Route path="/child/:childId/practice/:practiceId" element={<Practice />} />
      <Route path="/child/:childId/practice/:practiceId/paper" element={<BankPaper />} />
      <Route path="/child/:childId/dictation" element={<Dictation />} />
      <Route path="/child/:childId/stars" element={<Stars />} />
      <Route path="/child/:childId/report" element={<Report />} />
      {/* AI 对话：普通对话与孩子专属对话（可读孩子资料、自动压缩上下文） */}
      <Route path="/chat" element={<Chat />} />
      <Route path="/chat/:conversationId" element={<Chat />} />
      {/* 家长设置走儿童版两屏；通用工作台那套收在 /settings/advanced 里 */}
      <Route path="/settings" element={<KidsSettings />} />
      <Route path="/settings/models" element={<KidsModelRoles />} />
      <Route element={<Layout user={user} onLogout={() => acceptUser(null)} />}>
        <Route path="/settings/advanced" element={user.isAdmin ? <Settings /> : <AccountSettings />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
