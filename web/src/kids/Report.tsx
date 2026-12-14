import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { kidsApi, type LearningReport, type StarData } from './api';
import { Avatar, Toast, useKidsBody } from './ui';

const SUBJECT_COLORS: Record<string, string> = {
  语文: '#FF8FA8',
  数学: '#4FC3A1',
  英语: '#6FA8FF',
};

function barColor(index: number) {
  return ['#FFC94A', '#4FC3A1', '#FF8FA8', '#6FA8FF', '#9D8CFF'][index % 5];
}

export default function Report() {
  useKidsBody(true);
  const { childId = '' } = useParams();
  const navigate = useNavigate();
  const [subject, setSubject] = useState('');
  const [subjects, setSubjects] = useState<string[]>([]);
  const [days, setDays] = useState(7);
  const [data, setData] = useState<LearningReport | null>(null);
  const [error, setError] = useState('');
  const [star, setStar] = useState<StarData | null>(null);
  const [settling, setSettling] = useState('');
  const [toast, setToast] = useState('');

  useEffect(() => {
    let active = true;
    setError('');
    setData(null);
    kidsApi.report(childId, days, subject).then((next) => {
      if (!active) return;
      setData(next);
      setSubjects(next.availableSubjects || []);
    }).catch((err) => {
      if (active) setError(err instanceof Error ? err.message : '加载学习报告失败');
    });
    return () => { active = false; };
  }, [childId, days, subject]);

  useEffect(() => {
    kidsApi
      .stars(childId)
      .then(setStar)
      .catch(() => setStar(null));
  }, [childId]);

  const flash = (text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(''), 2400);
  };

  const settle = async (redemptionId: string, action: 'done' | 'reject') => {
    if (settling) return;
    setSettling(`${redemptionId}-${action}`);
    try {
      const next = await kidsApi.settleRedemption(childId, redemptionId, action);
      setStar(next);
      flash(action === 'done' ? '已兑现，孩子会看到' : '已退回，星星已经还给孩子');
    } catch (err) {
      flash(err instanceof Error ? err.message : '处理失败，再试一次');
    } finally {
      setSettling('');
    }
  };

  const pendingRewards = star?.redemptions.filter((item) => item.status === 'pending') || [];
  const settledRewards = star?.redemptions.filter((item) => item.status !== 'pending') || [];

  return (
    <div className="kd-root">
      <div className="kd-page">
        <header className="kd-topbar">
          <span className="kd-logo">AI</span>
          <div className="kd-topbar-title">
            AIHub 儿童学习
            <small>家长可见 · 学习报告</small>
          </div>
          <div className="kd-topbar-right">
            <Link className="kd-link" to="/">
              返回家长首页
            </Link>
          </div>
        </header>

        {error && <div className="kd-error">{error}</div>}

        <div className="kd-report-subjects" role="group" aria-label="学习看板学科">
          {['', ...subjects].map((name) => (
            <button key={name} type="button" aria-pressed={name === subject} onClick={() => setSubject(name)}>
              {name || '整体'}
            </button>
          ))}
        </div>

        {!data || data.selectedSubject !== subject ? (
          <div className="kd-loading">正在汇总学习记录…</div>
        ) : (
          <>
            <div className="kd-title-row">
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <Avatar name={data.child.name} size={52} />
                <div>
                  <h2>{data.child.name} · 学习报告</h2>
                  <p>
                    {data.child.grade || '未填年级'} · 最近 {data.range.days} 天 · 数据来自讲题、练习、听写和错题记录
                  </p>
                </div>
              </div>
              <div className="kd-period-tabs">
                <button className={days === 7 ? 'on' : ''} onClick={() => setDays(7)}>
                  本周
                </button>
                <button className={days === 30 ? 'on' : ''} onClick={() => setDays(30)}>
                  近 30 天
                </button>
              </div>
            </div>

            {!data.hasData ? (
              <div className="kd-empty" style={{ marginTop: 18 }}>
                <b>这段时间还没有学习记录</b>
                <p>去问一道作业题，或者做一组错题练习，报告就会有内容。</p>
                <div className="kd-card-actions" style={{ marginTop: 12 }}>
                  <Link className="kd-btn sun" to={`/child/${childId}/ask`}>
                    去问作业
                  </Link>
                  <Link className="kd-btn ghost" to={`/child/${childId}/library`}>
                    资料库
                  </Link>
                </div>
              </div>
            ) : (
              <>
                <div className="kd-kpi-grid">
                  <div className="kd-kpi">
                    <span>讲题</span>
                    <b>{data.kpis.tutorSessions} 次</b>
                    <small>一共问了 {data.kpis.tutorQuestions} 个问题</small>
                  </div>
                  <div className="kd-kpi">
                    <span>错题</span>
                    <b>{data.kpis.mistakesOpen} 道待复习</b>
                    <small>
                      新增 {data.kpis.mistakesAdded} · 复习了 {data.kpis.mistakesResolved}
                    </small>
                  </div>
                  <div className="kd-kpi">
                    <span>针对性练习</span>
                    <b>{data.kpis.practices} 组</b>
                    <small>
                      {data.kpis.practiceAnswered
                        ? `做了 ${data.kpis.practiceAnswered} 题 · 正确率 ${data.kpis.practiceAccuracy}%`
                        : '还没有开始做题'}
                    </small>
                  </div>
                  <div className="kd-kpi">
                    <span>听写</span>
                    <b>{data.kpis.dictations} 次</b>
                    <small>
                      {data.kpis.dictationWords
                        ? `听写 ${data.kpis.dictationWords} 个词 · 正确率 ${data.kpis.dictationAccuracy}%`
                        : '还没有听写记录'}
                    </small>
                  </div>
                </div>

                <div className="kd-anim-stat">
                  <div className="head">
                    <span className="dot">▶</span>
                    <b>动画讲解</b>
                    <span className="meta">
                      {data.anim.count > 0
                        ? `看过 ${data.anim.count} 次${
                            data.anim.lastAt
                              ? ` · 最近 ${new Date(data.anim.lastAt.replace(' ', 'T') + 'Z').toLocaleString(
                                  'zh-CN',
                                  { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' },
                                )}`
                              : ''
                          }`
                        : '还没有看过动画讲解，讲完题后可以点「看动画讲解」'}
                    </span>
                  </div>
                  {data.anim.templates.length > 0 && (
                    <div className="tpls">
                      {data.anim.templates.map((item) => (
                        <span key={item.tpl}>
                          {item.label}
                          <b>{item.count}</b>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {!subject && <div className="kd-report-section">
                  <div className="kd-section-title">
                    星星奖励 <span>孩子在星星小铺兑换后，来这里兑现</span>
                  </div>
                  {star ? (
                    <>
                      <div className="kd-star-brief">
                        <span>
                          可用 <b>{star.available}</b> 颗
                        </span>
                        <span>
                          累计 <b>{star.total}</b> 颗
                        </span>
                        <span>
                          等兑现 <b>{star.pendingCount}</b> 个
                        </span>
                      </div>
                      {pendingRewards.length ? (
                        pendingRewards.map((item) => (
                          <div className="kd-redeem-admin" key={item.id}>
                            <div className="body">
                              <b>
                                {item.title} <i>−{item.cost} 颗</i>
                              </b>
                              <small>
                                {item.note ? `心愿/留言：${item.note} · ` : ''}
                                {item.createdAt.slice(5, 16).replace('-', '/')} 提交
                              </small>
                            </div>
                            <div className="actions">
                              <button
                                className="kd-btn sun"
                                disabled={Boolean(settling)}
                                onClick={() => settle(item.id, 'done')}
                              >
                                {settling === `${item.id}-done` ? '处理中…' : '兑现'}
                              </button>
                              <button
                                className="kd-btn ghost"
                                disabled={Boolean(settling)}
                                onClick={() => settle(item.id, 'reject')}
                              >
                                {settling === `${item.id}-reject` ? '处理中…' : '退回'}
                              </button>
                            </div>
                          </div>
                        ))
                      ) : (
                        <p className="kd-hint">
                          暂时没有待兑现的奖励。孩子可以在「我的星星 → 星星小铺」用星星换睡前故事券、心愿卡或亲子游戏券，兑换后会出现在这里。
                        </p>
                      )}
                      {settledRewards.length > 0 && (
                        <p className="kd-hint">
                          最近处理：
                          {settledRewards
                            .slice(0, 4)
                            .map((item) => `${item.title}（${item.status === 'done' ? '已兑现' : '已退回'}）`)
                            .join('、')}
                        </p>
                      )}
                    </>
                  ) : (
                    <p className="kd-hint">星星奖励暂时加载不出来，刷新页面试试。</p>
                  )}
                </div>}

                <div className="kd-report-section">
                  <div className="kd-section-title">
                    {subject ? '本科学习投入' : '各科投入'} <span>按学习次数统计</span>
                  </div>
                  {data.subjects.length ? (
                    <div className="kd-bars">
                      {data.subjects.map((item) => (
                        <div className="kd-bar-row" key={item.subject}>
                          <span className="name">{item.subject}</span>
                          <div className="bar">
                            <i
                              style={{
                                width: `${Math.max(item.share, 3)}%`,
                                background: SUBJECT_COLORS[item.subject] || '#FFC94A',
                              }}
                            />
                          </div>
                          <b>{item.share}%</b>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="kd-hint">还没有可以分学科统计的记录。</p>
                  )}
                </div>

                <div className="kd-report-section">
                  <div className="kd-section-title">
                    知识点掌握度 <span>取自错题与练习</span>
                  </div>
                  {data.knowledge.length ? (
                    <div className="kd-bars">
                      {data.knowledge.map((item, index) => (
                        <div className="kd-bar-row" key={item.name}>
                          <span className="name">{item.name}</span>
                          <div className="bar">
                            <i style={{ width: `${Math.max(item.mastery, 3)}%`, background: barColor(index) }} />
                          </div>
                          <b>{item.mastery}%</b>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="kd-hint">做过练习或记过错题之后，这里会显示掌握度。</p>
                  )}
                </div>

                <div className="kd-report-section">
                  <div className="kd-section-title">给家长的建议</div>
                  <ul className="kd-advice">
                    {data.advice.map((item, index) => (
                      <li key={index}>{item}</li>
                    ))}
                  </ul>
                </div>

                <div className="kd-report-foot">
                  <button className="kd-btn primary" onClick={() => navigate(`/child/${childId}`)}>
                    进入孩子模式
                  </button>
                  <Link className="kd-btn ghost" to={`/child/${childId}/mistakes`}>
                    打开错题本
                  </Link>
                  <span className="kd-hint">报告只汇总真实学习记录，不估算学习时长。</span>
                </div>
              </>
            )}
          </>
        )}
      </div>
      <Toast text={toast} />
    </div>
  );
}
