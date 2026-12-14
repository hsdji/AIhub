import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError, type LearningOverview, type Mistake } from '../api';
import { Icon } from '../components/Icon';
import { cx, formatTime } from '../utils';
import { Difficulty, ExplainVideoButton, MasteryBar, useKnowledgeBases } from '../components/learning';

const RANGES = [7, 30, 90];

/** 学习看板：把错题、练习、笔记、拓展、视频五条线汇成「今天该做什么」的一页 */
export default function Study() {
  const navigate = useNavigate();
  const bases = useKnowledgeBases();
  const [days, setDays] = useState(30);
  const [data, setData] = useState<LearningOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [reviewed, setReviewed] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await api.get<LearningOverview>(`/learning/overview?days=${days}`));
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '加载学习看板失败' });
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    void load();
  }, [load]);

  const review = async (item: Mistake, ok: boolean) => {
    setBusyId(item.id);
    try {
      const result = await api.post<{ mistake: Mistake }>(`/mistakes/${item.id}/review`, { ok });
      setData((prev) =>
        prev
          ? {
              ...prev,
              due: { count: Math.max(0, prev.due.count - 1), items: prev.due.items.filter((x) => x.id !== item.id) },
              mistakes: { ...prev.mistakes, due: Math.max(0, prev.mistakes.due - 1) },
            }
          : prev,
      );
      setReviewed((n) => n + 1);
      setMessage({
        kind: 'ok',
        text: ok
          ? `「${item.subject || '这道题'}」掌握度升到 ${result.mistake.mastery}%，下次复习 ${(result.mistake.nextReviewAt || '').slice(0, 10) || '待安排'}`
          : '已按错题重排，明天再来一遍',
      });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '打卡失败' });
    } finally {
      setBusyId('');
    }
  };

  const kbRows = useMemo(() => {
    if (!data) return [];
    const entries = Object.entries(data.countsByKb || {});
    const map = new Map(bases.map((kb) => [kb.id, kb.name]));
    const max = Math.max(1, ...entries.map(([, n]) => n));
    return entries
      .map(([id, n]) => ({ id, name: map.get(id) || '未命名知识库', n, pct: Math.round((n / max) * 100) }))
      .sort((a, b) => b.n - a.n)
      .slice(0, 8);
  }, [data, bases]);

  const chart = useMemo(() => {
    if (!data) return { bars: [] as { day: string; new: number; review: number }[], max: 1 };
    const byDay = new Map<string, { new: number; review: number }>();
    for (let i = data.rangeDays - 1; i >= 0; i -= 1) {
      const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
      byDay.set(d, { new: 0, review: 0 });
    }
    for (const row of data.activity) {
      const slot = byDay.get(row.day);
      if (slot) slot.new += row.n;
    }
    for (const row of data.reviews) {
      const slot = byDay.get(row.day);
      if (slot) slot.review += row.n;
    }
    const bars = [...byDay.entries()].map(([day, v]) => ({ day, ...v }));
    const max = Math.max(1, ...bars.map((b) => Math.max(b.new, b.review)));
    return { bars: bars.slice(-Math.min(bars.length, 45)), max };
  }, [data]);

  const videoReady = data?.videos.recent.length ?? 0;
  const extensionTotal = useMemo(
    () => (data?.extensions.modules ?? []).reduce((sum, m) => sum + m.count, 0),
    [data],
  );

  return (
    <div className="page study-page">
      <header className="page-head">
        <div>
          <h1>学习看板</h1>
          <p>错题、练习、笔记、知识扩展、动画视频五条线合在一起：今天复习什么、哪块最弱、学到哪了。</p>
        </div>
        <div className="page-head-actions">
          <div className="segmented" role="group" aria-label="统计区间">
            {RANGES.map((d) => (
              <button
                key={d}
                className={cx('seg-item', days === d && 'active')}
                onClick={() => setDays(d)}
              >
                近 {d} 天
              </button>
            ))}
          </div>
          <button className="btn ghost small" onClick={() => void load()} disabled={loading}>
            <Icon name="refresh" size={13} /> {loading ? '刷新中…' : '刷新'}
          </button>
        </div>
      </header>

      {message && (
        <div className={cx('banner', message.kind === 'error' ? 'error' : 'success')}>
          <Icon name={message.kind === 'error' ? 'alert' : 'check'} size={16} />
          <span>{message.text}</span>
          <button className="icon-btn tiny" onClick={() => setMessage(null)}>
            <Icon name="close" size={13} />
          </button>
        </div>
      )}

      {data && (
        <div className="stat-grid">
          <button className="stat-card stat-card-btn" onClick={() => navigate('/mistakes?status=due')}>
            <span className="stat-icon"><Icon name="alert" size={16} /></span>
            <div>
              <div className="stat-value">{data.mistakes.due}</div>
              <div className="stat-label">今日待复习</div>
            </div>
          </button>
          <button className="stat-card stat-card-btn" onClick={() => navigate('/mistakes')}>
            <span className="stat-icon"><Icon name="book" size={16} /></span>
            <div>
              <div className="stat-value">{data.mistakes.total}</div>
              <div className="stat-label">错题本 · 掌握 {data.mistakes.masteryRate}%</div>
            </div>
          </button>
          <button className="stat-card stat-card-btn" onClick={() => navigate('/practice')}>
            <span className="stat-icon"><Icon name="edit" size={16} /></span>
            <div>
              <div className="stat-value">
                {data.practice.sets} <small>套</small> {data.practice.avgScore >= 0 ? `· ${data.practice.avgScore}分` : ''}
              </div>
              <div className="stat-label">练习 {data.practice.questions} 题</div>
            </div>
          </button>
          <button className="stat-card stat-card-btn" onClick={() => navigate('/notes')}>
            <span className="stat-icon"><Icon name="note" size={16} /></span>
            <div>
              <div className="stat-value">{data.notes.total}</div>
              <div className="stat-label">学习笔记</div>
            </div>
          </button>
          <button className="stat-card stat-card-btn" onClick={() => navigate('/extensions')}>
            <span className="stat-icon"><Icon name="spark" size={16} /></span>
            <div>
              <div className="stat-value">{extensionTotal}</div>
              <div className="stat-label">知识拓展 · {data.extensions.modules.length} 个模块</div>
            </div>
          </button>
          <button className="stat-card stat-card-btn" onClick={() => navigate('/videos')}>
            <span className="stat-icon"><Icon name="film" size={16} /></span>
            <div>
              <div className="stat-value">{videoReady}</div>
              <div className="stat-label">可播放动画（共 {data.videos.categories.length} 类）</div>
            </div>
          </button>
        </div>
      )}

      <div className="study-columns">
        <section className="panel study-review">
          <header className="panel-head">
            <div>
              <h2>今日复习</h2>
              <span className="muted">
                {data
                  ? data.due.count
                    ? `还剩 ${data.due.count} 道到期错题${reviewed ? `，本轮已打卡 ${reviewed} 道` : ''}`
                    : reviewed
                      ? `本轮复习完 ${reviewed} 道，安排下一个知识点吧`
                      : '没有到期的错题，可以先去生成一套练习'
                  : '加载中…'}
              </span>
            </div>
            <button className="btn ghost small" onClick={() => navigate('/mistakes?status=due')}>
              全部错题
            </button>
          </header>

          {loading && !data ? (
            <p className="empty-hint pad">正在汇总学习数据…</p>
          ) : !data?.due.items.length ? (
            <div className="empty-hint pad">
              <p>复习队列是空的。可以从「针对性练习」生成一套新题，或在错题本里录入新错题。</p>
              <div className="form-actions">
                <button className="btn primary small" onClick={() => navigate('/practice')}>
                  <Icon name="target" size={13} /> 去出题
                </button>
                <button className="btn ghost small" onClick={() => navigate('/mistakes')}>
                  录入错题
                </button>
              </div>
            </div>
          ) : (
            <div className="review-list">
              {data.due.items.map((item) => (
                <article className="review-item" key={item.id}>
                  <div className="review-head">
                    <span className="skill-badge cat">{item.subject || '未分学科'}</span>
                    {item.topic && <span className="skill-badge tools">{item.topic}</span>}
                    <Difficulty value={item.difficulty} />
                    <span className="muted">已错 {item.wrongCount} 次</span>
                    <span className="review-spacer" />
                    <span className="muted">{item.kbName}</span>
                  </div>
                  <p className="question-text">{item.question}</p>
                  <div className="review-foot">
                    <MasteryBar value={item.mastery} status={item.status} />
                    <div className="review-actions">
                      <button
                        className="btn primary small"
                        disabled={busyId === item.id}
                        onClick={() => void review(item, true)}
                      >
                        <Icon name="check" size={13} /> 会了
                      </button>
                      <button
                        className="btn ghost small"
                        disabled={busyId === item.id}
                        onClick={() => void review(item, false)}
                      >
                        还不会
                      </button>
                      <ExplainVideoButton
                        params={{ mistakeId: item.id }}
                        label="讲成动画"
                        stay
                        onMessage={(kind, text) => setMessage({ kind, text })}
                      />
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        <div className="study-side">
          <section className="panel">
            <header className="panel-head">
              <div>
                <h2>薄弱学科</h2>
                <span className="muted">按错题数排序，点开直接筛</span>
              </div>
            </header>
            {data?.weakSubjects.length ? (
              <div className="chip-row">
                {data.weakSubjects.map((row) => (
                  <button
                    key={row.subject || 'unknown'}
                    className="chip-btn"
                    onClick={() => navigate(`/mistakes?subject=${encodeURIComponent(row.subject)}`)}
                  >
                    {row.subject || '未标学科'}
                    <span className="count">{row.n}</span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="empty-hint pad">还没有错题统计，先去错题本录几道。</p>
            )}
          </section>

          <section className="panel">
            <header className="panel-head">
              <div>
                <h2>练出来的薄弱知识点</h2>
                <span className="muted">点开带进出题主题，只针对它出题</span>
              </div>
            </header>
            {data?.weakKnowledge.length ? (
              <div className="chip-row">
                {data.weakKnowledge.map((row) => (
                  <button
                    key={row.knowledge}
                    className="chip-btn"
                    title={`错 ${row.wrong}/${row.n} 题`}
                    onClick={() => navigate(`/practice?focus=${encodeURIComponent(row.knowledge)}`)}
                  >
                    {row.knowledge}
                    <span className="count">{row.wrong}</span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="empty-hint pad">做过练习卷并判分后，这里会列出错得最多的知识点。</p>
            )}
          </section>

          <section className="panel">
            <header className="panel-head">
              <div>
                <h2>知识库分布</h2>
                <span className="muted">错题集中在哪个知识库</span>
              </div>
            </header>
            {kbRows.length ? (
              <div className="kb-filter">
                {kbRows.map((row) => (
                  <div className="kb-row" key={row.id}>
                    <button className="kb-name" onClick={() => navigate(`/mistakes?kbId=${row.id}`)} title="看该库错题">
                      {row.name}
                    </button>
                    <span className="kb-bar">
                      <i style={{ width: `${row.pct}%` }} />
                    </span>
                    <b>{row.n}</b>
                    <button className="link-btn" onClick={() => navigate(`/practice?kbId=${row.id}`)}>
                      出练习
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="empty-hint pad">错题关联知识库后这里才有分布。</p>
            )}
          </section>

          <section className="panel">
            <header className="panel-head">
              <div>
                <h2>近 {data?.rangeDays ?? days} 天节奏</h2>
                <span className="muted">新增错题 / 复习打卡</span>
              </div>
            </header>
            <div className="study-chart" role="img" aria-label="每天新增错题与复习次数的柱状图">
              {chart.bars.map((bar) => (
                <div className="chart-col" key={bar.day} title={`${bar.day} 新增 ${bar.new} · 复习 ${bar.review}`}>
                  <span className="chart-bars">
                    <i className="new" style={{ height: `${(bar.new / chart.max) * 100}%` }} />
                    <i className="review" style={{ height: `${(bar.review / chart.max) * 100}%` }} />
                  </span>
                </div>
              ))}
            </div>
            <div className="chart-legend">
              <span><i className="new" /> 新增错题</span>
              <span><i className="review" /> 复习打卡</span>
            </div>
          </section>
        </div>
      </div>

      <div className="study-columns three">
        <section className="panel">
          <header className="panel-head">
            <div>
              <h2>最近笔记</h2>
              <span className="muted">错题、练习、视频上的笔记都汇在这里</span>
            </div>
            <button className="link-btn" onClick={() => navigate('/notes')}>
              全部笔记
            </button>
          </header>
          {data?.notes.recent.length ? (
            <div className="plain-list">
              {data.notes.recent.map((note) => (
                <button className="data-row" key={note.id} onClick={() => navigate(`/notes?category=${encodeURIComponent(note.category || '未分类')}`)}>
                  <span className="data-title">{note.title || '未命名笔记'}</span>
                  <span className="muted">
                    {note.category || '未分类'} · {formatTime(note.updatedAt)}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="empty-hint pad">还没有笔记。在错题详情或视频页写下第一条。</p>
          )}
        </section>

        <section className="panel">
          <header className="panel-head">
            <div>
              <h2>知识拓展</h2>
              <span className="muted">竞赛 / 奥数等模块，联网来源已落库</span>
            </div>
            <button className="link-btn" onClick={() => navigate('/extensions')}>
              全部拓展
            </button>
          </header>
          {data?.extensions.recent.length ? (
            <div className="plain-list">
              {data.extensions.recent.map((item) => (
                <button className="data-row" key={item.id} onClick={() => navigate(`/extensions?module=${encodeURIComponent(item.module)}`)}>
                  <span className="data-title">
                    <span className="skill-badge cat">{item.module}</span> {item.title}
                  </span>
                  <span className="muted">
                    {item.stage || '不限学段'} · {item.sources.length} 个来源 · {formatTime(item.createdAt)}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="empty-hint pad">还没有拓展内容，去「知识拓展」生成一个竞赛模块。</p>
          )}
        </section>

        <section className="panel">
          <header className="panel-head">
            <div>
              <h2>动画讲解</h2>
              <span className="muted">按推荐流排好的可播片段</span>
            </div>
            <button className="link-btn" onClick={() => navigate('/videos')}>
              打开视频
            </button>
          </header>
          {data?.videos.recent.length ? (
            <div className="plain-list">
              {data.videos.recent.map((video) => (
                <button className="data-row" key={video.id} onClick={() => navigate(`/videos?category=${encodeURIComponent(video.category)}`)}>
                  <span className="data-title">
                    <Icon name="play" size={12} /> {video.title || '未命名动画'}
                  </span>
                  <span className="muted">
                    {video.category} · {Math.round(video.durationMs / 1000)}s · 播 {video.viewCount}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="empty-hint pad">还没有生成好的动画，可在错题或练习里点「生成讲解视频」。</p>
          )}
        </section>
      </div>

      <section className="panel study-next">
        <header className="panel-head">
          <div>
            <h2>下一步</h2>
            <span className="muted">看板给出的建议动作，点了就走</span>
          </div>
        </header>
        <div className="chip-row">
          <button className="chip-btn" onClick={() => navigate('/mistakes')}>
            <Icon name="alert" size={13} /> 录入今天作业里的错题
          </button>
          <button className="chip-btn" onClick={() => navigate('/practice')}>
            <Icon name="target" size={13} /> 按薄弱点出一套练习
          </button>
          <button className="chip-btn" onClick={() => navigate('/extensions')}>
            <Icon name="spark" size={13} /> 生成竞赛 / 奥数拓展
          </button>
          <button className="chip-btn" onClick={() => navigate('/videos')}>
            <Icon name="film" size={13} /> 看动画讲解推荐流
          </button>
          <button className="chip-btn" onClick={() => navigate('/notes')}>
            <Icon name="note" size={13} /> 整理本周笔记
          </button>
          <button className="chip-btn" onClick={() => navigate('/knowledge')}>
            <Icon name="book" size={13} /> 补充知识库资料
          </button>
        </div>
      </section>
    </div>
  );
}
