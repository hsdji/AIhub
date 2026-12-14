import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { Icon } from '../components/Icon';
import { kidsApi, type Capabilities, type ChildSummary } from './api';
import ChildForm, { type ChildFormTarget } from './ChildForm';
import { Avatar, Toast, useKidsBody } from './ui';

/**
 * 家长设置中枢（儿童版，照 docs/design/kids-prototype.html 的 s-settings 屏）。
 * 只放这里真做得到的事：孩子档案、模型配置入口、学习数据去哪看、进阶设置。
 * 通用工作台那套（模型服务、知识检索、提示词、站点与安全）走 /settings/advanced。
 */
export default function KidsSettings() {
  useKidsBody(true);
  const navigate = useNavigate();
  const [children, setChildren] = useState<ChildSummary[] | null>(null);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [admin, setAdmin] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [formTarget, setFormTarget] = useState<ChildFormTarget | null>(null);

  const flash = (text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(''), 2200);
  };

  const load = async () => {
    try {
      const [childData, capData, me] = await Promise.all([
        kidsApi.children(),
        kidsApi.capabilities().catch(() => null),
        api.get<{ user: { isAdmin?: boolean } }>('/auth/me').catch(() => null),
      ]);
      setChildren(childData.items);
      if (capData) setCaps(capData.capabilities);
      if (me) setAdmin(Boolean(me.user?.isAdmin));
      setError('');
    } catch (err) {
      setChildren([]);
      setAdmin(false);
      setError(err instanceof Error ? err.message : '设置读取失败');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const readyCount = caps
    ? [caps.tutor, caps.practice, caps.visionOcr, caps.embed, caps.tts, caps.parent].filter(Boolean).length
    : 0;

  return (
    <div className="kd-root">
      <div className="kd-page">
        <header className="kd-topbar">
          <button className="kd-icon-btn" onClick={() => navigate('/')} aria-label="返回家长首页">
            ‹
          </button>
          <div className="kd-topbar-title">
            设置
            <small>孩子档案、模型配置、学习数据都在这里</small>
          </div>
          <div className="kd-topbar-right">
            <button className="kd-btn ghost small" onClick={() => navigate('/')}>
              回家长首页
            </button>
          </div>
        </header>

        {error && <div className="kd-error">{error}</div>}

        <h3 className="kd-sec-title">
          孩子档案<span>一个家长管多个孩子，档案与资料库在一起</span>
        </h3>
        <div className="kd-set-card">
          {children === null ? (
            <div className="kd-set-row">
              <div className="kd-set-grow">
                <b>正在读取孩子档案…</b>
              </div>
            </div>
          ) : (
            children.map((child) => (
              <div className="kd-set-row" key={child.id}>
                <Avatar name={child.name} avatar={child.avatar} color={child.color} size={38} />
                <div className="kd-set-grow">
                  <b>
                    {child.name}
                    {child.hasPin ? <span className="kd-tag run" style={{ marginLeft: 6 }}>有 PIN</span> : null}
                  </b>
                  <small>
                    {child.grade || '未填年级'} · 资料库 {child.materialCount} 份（就绪 {child.readyCount}）· {child.subjectCount} 个学科
                    {child.unresolvedMistakes ? ` · ${child.unresolvedMistakes} 道待订正` : ''}
                    {child.dictLists ? ` · ${child.dictLists} 张词表` : ''}
                  </small>
                </div>
                <button
                  className="kd-ghost-link"
                  onClick={() => {
                    setFormTarget({
                      id: child.id,
                      name: child.name,
                      grade: child.grade,
                      avatar: child.avatar,
                      color: child.color,
                    });
                    setFormOpen(true);
                  }}
                >
                  编辑
                </button>
                <button className="kd-ghost-link" onClick={() => navigate(`/child/${child.id}/library`)}>
                  资料库
                </button>
                <button className="kd-ghost-link" onClick={() => navigate(`/child/${child.id}/report`)}>
                  报告
                </button>
              </div>
            ))
          )}
          <button
            className="kd-set-row"
            onClick={() => {
              setFormTarget(null);
              setFormOpen(true);
            }}
          >
            <span className="kd-set-ic mint">
              <Icon name="plus" size={17} />
            </span>
            <div className="kd-set-grow">
              <b>添加孩子</b>
              <small>姓名、年级、头像字；默认先建语文 / 数学 / 英语，学科在资料库里可增可删</small>
            </div>
            <span className="kd-ghost-link">新建</span>
          </button>
        </div>

        <h3 className="kd-sec-title">
          模型配置<span>已推翻重做：按用途配，不再是「模型服务」卡片</span>
        </h3>
        <div className="kd-set-card">
          {admin === false ? (
            <div className="kd-set-row">
              <span className="kd-set-ic plain">
              <Icon name="user" size={17} />
            </span>
              <div className="kd-set-grow">
                <b>模型配置只有管理员能改</b>
                <small>
                  {caps
                    ? `现在的状态：讲题${caps.askReady ? '可用' : '没配'}、出题${caps.practiceReady ? '可用' : '没配'}、向量化${
                        caps.embedReady ? '可用' : '没配（退回关键词检索）'
                      }、朗读${caps.ttsReady ? '可用' : '没配（用浏览器语音）'}`
                    : '暂时读不到模型状态'}
                </small>
              </div>
            </div>
          ) : (
            <button className="kd-set-row" onClick={() => navigate('/settings/models')}>
              <span className="kd-set-ic sky">
              <Icon name="spark" size={17} />
            </span>
              <div className="kd-set-grow">
                <b>{caps ? `6 个用途，${readyCount} 个已配好` : '模型配置'}</b>
                <small>讲题、出题、拍照认题、资料向量化、课文朗读、家长侧问答——谁用谁配，缺哪行走哪条的退路</small>
              </div>
              {caps?.missing?.length ? <span className="kd-role-st err">{caps.missing.length} 项待配</span> : null}
              <span className="kd-ghost-link">去配置</span>
            </button>
          )}
          <div className="kd-set-row">
            <span className="kd-set-ic pink">
              <Icon name="database" size={17} />
            </span>
            <div className="kd-set-grow">
              <b>资料向量化与重建</b>
              <small>
                {caps?.embedReady
                  ? '向量已配好。换了向量模型或地址后，旧向量与新模型不可比，要去孩子资料库点「重建向量」。'
                  : '向量模型没配也能讲题：自动退回关键词检索，只是找得不准。配好后去资料库重建向量。'}
              </small>
            </div>
            {children?.length ? (
              <button className="kd-ghost-link" onClick={() => navigate(`/child/${children[0].id}/library`)}>
                去资料库
              </button>
            ) : null}
          </div>
        </div>

        <h3 className="kd-sec-title">
          数据与账号<span>这一屏只放孩子学习相关的入口</span>
        </h3>
        <div className="kd-set-card">
          <div className="kd-set-row">
            <span className="kd-set-ic">
              <Icon name="note" size={17} />
            </span>
            <div className="kd-set-grow">
              <b>错题与练习记录</b>
              <small>按孩子分开记；错题订正完会自动加一颗星，练习可提前交卷。</small>
            </div>
            {children?.length ? (
              <button className="kd-ghost-link" onClick={() => navigate(`/child/${children[0].id}/mistakes`)}>
                看错题
              </button>
            ) : null}
          </div>
          <div className="kd-set-row">
            <span className="kd-set-ic mint">
              <Icon name="eye" size={17} />
            </span>
            <div className="kd-set-grow">
              <b>答案类材料默认不引用</b>
              <small>上传时能设「可引用 / 只留档」；讲题只引用允许引用的材料，避免直接把答案念给孩子。</small>
            </div>
            {children?.length ? (
              <button className="kd-ghost-link" onClick={() => navigate(`/child/${children[0].id}/library`)}>
                去调整
              </button>
            ) : null}
          </div>
          <button className="kd-set-row" onClick={() => navigate('/settings/advanced')}>
            <span className="kd-set-ic plain">
              <Icon name="settings" size={17} />
            </span>
            <div className="kd-set-grow">
              <b>进阶设置</b>
              <small>模型服务（通用对话 / 简历 / 视频 / 移动端用）、对话策略、知识检索、提示词模板、站点与安全、备份、改密码。</small>
            </div>
            <span className="kd-ghost-link">打开</span>
          </button>
        </div>

        <p className="kd-hint" style={{ textAlign: 'left', marginTop: 18 }}>
          孩子学习用到的模型只读上面那张「按用途」的表；进阶设置里的模型服务不会给孩子链路用，两边不会互相覆盖。
        </p>
      </div>

      <ChildForm
        open={formOpen}
        target={formTarget}
        onClose={() => setFormOpen(false)}
        onSaved={(message) => {
          flash(message);
          void load();
          window.dispatchEvent(new Event('aihub:children'));
        }}
      />
      <Toast text={toast} />
    </div>
  );
}
