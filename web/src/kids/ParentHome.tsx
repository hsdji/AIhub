import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { kidsApi, type ChildSummary } from './api';
import ChildForm, { type ChildFormTarget } from './ChildForm';
import { Avatar, Toast, useKidsBody } from './ui';

export default function ParentHome({ onLogout }: { onLogout: () => void }) {
  useKidsBody(true);
  const navigate = useNavigate();
  const [children, setChildren] = useState<ChildSummary[] | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [formTarget, setFormTarget] = useState<ChildFormTarget | null>(null);

  const load = () => {
    kidsApi
      .children()
      .then((data) => setChildren(data.items))
      .catch((err) => {
        setChildren([]);
        setError(err instanceof Error ? err.message : '加载孩子档案失败');
      });
  };
  useEffect(load, []);

  const flash = (text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(''), 2200);
  };

  const openAdd = () => {
    setFormTarget(null);
    setFormOpen(true);
  };

  const openEdit = (child: ChildSummary) => {
    setFormTarget({
      id: child.id,
      name: child.name,
      grade: child.grade,
      avatar: child.avatar,
      color: child.color,
    });
    setFormOpen(true);
  };

  const onSaved = (message: string) => {
    flash(message);
    load();
    window.dispatchEvent(new Event('aihub:children'));
  };

  const logout = async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      // 忽略退出失败，仍然回到登录页
    }
    onLogout();
  };

  return (
    <div className="kd-root">
      <div className="kd-page">
        <header className="kd-topbar">
          <span className="kd-logo">AI</span>
          <div className="kd-topbar-title">
            AIHub 儿童学习
            <small>陪孩子把今天的作业弄懂</small>
          </div>
          <div className="kd-topbar-right">
            <Link className="kd-link" to="/chat">
              AI 对话
            </Link>
            <Link className="kd-link" to="/settings">
              设置
            </Link>
            <button className="kd-link" onClick={logout}>
              退出
            </button>
          </div>
        </header>

        <div className="kd-title-row">
          <h2>今天陪谁一起学？</h2>
          <p>每位孩子有自己独立的资料库和讲题记录</p>
        </div>

        {error && <div className="kd-error">{error}</div>}

        {children === null ? (
          <div className="kd-loading">正在加载孩子档案…</div>
        ) : (
          <div className="kd-grid-2">
            {children.map((child) => (
              <article className="kd-child-card" key={child.id}>
                <div className="kd-child-top">
                  <Avatar name={child.name} avatar={child.avatar} color={child.color} size={54} />
                  <div>
                    <h3>{child.name}</h3>
                    <div className="meta">
                      {child.grade || '未填年级'}
                      {child.hasPin ? ' · 已设家长 PIN' : ''}
                    </div>
                    <div className="kd-stats">
                      <span>
                        <b>{child.materialCount}</b>份材料
                      </span>
                      <span>
                        错题 <b>{child.unresolvedMistakes}</b>
                      </span>
                      <span>
                        星星 <b>{child.stars}</b>
                      </span>
                    </div>
                    <div className="kd-stats" style={{ marginTop: 4 }}>
                      <span>
                        已就绪 <b>{child.readyCount}</b>
                      </span>
                      <span>
                        <b>{child.subjectCount}</b>个学科
                      </span>
                      {child.dictLists > 0 && (
                        <span>
                          词表 <b>{child.dictLists}</b>
                        </span>
                      )}
                      {child.pendingRewards > 0 && (
                        <span style={{ color: '#b07d12' }}>
                          奖励 <b>{child.pendingRewards}</b> 待兑现
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="kd-card-actions">
                  <button className="kd-btn sun" onClick={() => navigate(`/child/${child.id}`)}>
                    进入孩子模式
                  </button>
                  <Link className="kd-btn ghost" to={`/child/${child.id}/library`}>
                    资料库
                  </Link>
                  <Link className="kd-btn ghost" to={`/child/${child.id}/ask`}>
                    去问作业
                  </Link>
                  <Link className="kd-btn ghost" to={`/child/${child.id}/report`}>
                    学习报告
                  </Link>
                  <Link className="kd-btn ghost" to={`/chat?child=${child.id}`}>
                    AI 专属对话
                  </Link>
                  <button className="kd-btn soft" onClick={() => openEdit(child)}>
                    编辑资料
                  </button>
                </div>
              </article>
            ))}
            <button className="kd-add-child" onClick={openAdd}>
              ＋ 添加一位孩子
            </button>
          </div>
        )}

        <p className="kd-hint" style={{ textAlign: 'left', marginTop: 18 }}>
          小提示：第一次使用，先到「资料库」把教材、练习传进来；答案类材料默认不会被引用。
        </p>
      </div>

      <ChildForm open={formOpen} target={formTarget} onClose={() => setFormOpen(false)} onSaved={onSaved} />
      <Toast text={toast} />
    </div>
  );
}
