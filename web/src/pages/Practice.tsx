import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  api,
  ApiError,
  type GradeResult,
  type Mistake,
  type PracticeQuestion,
  type PracticeSet,
  type PracticeStats,
  type QuestionType,
} from '../api';
import { Icon } from '../components/Icon';
import { cx, formatTime } from '../utils';
import {
  Difficulty,
  ExplainVideoButton,
  KbChips,
  LinkedNotes,
  Sheet,
  useKnowledgeBases,
} from '../components/learning';

const TYPES: { key: QuestionType; label: string }[] = [
  { key: 'choice', label: '单选题' },
  { key: 'multi', label: '多选题' },
  { key: 'fill', label: '填空题' },
  { key: 'judge', label: '判断题' },
  { key: 'short', label: '简答题' },
];

const STAGES = ['学前', '小学', '初中', '高中', '成人'];

const LETTERS = 'ABCDEFGH';

/** 选项原文可能自带「A. 」前缀，展示时统一去掉，由我们自己补序号 */
function optionBody(option: string): string {
  return (option || '').replace(/^\s*[（(]?\s*[A-Ha-h]\s*[)）.．、:：\s　]/, '').trim();
}

function optionLabel(option: string, index: number): string {
  return `${LETTERS[index] || index + 1}. ${optionBody(option)}`;
}

/** 参考答案：选择题把字母键补成「B. 迫不及待」，便于对照 */
function answerText(question: PracticeQuestion): string {
  const base = (question.answer || '').trim();
  if (!base) return '略';
  if ((question.type === 'choice' || question.type === 'multi') && question.options.length) {
    const indexes = base
      .split(/[，,、;；\s]+/)
      .map((token) => token.trim())
      .filter(Boolean)
      .reduce<number[]>((acc, token) => {
        const body = optionBody(token).replace(/\s+/g, '');
        const byText = body ? question.options.findIndex((option) => optionBody(option).replace(/\s+/g, '') === body) : -1;
        if (byText >= 0) return acc.includes(byText) ? acc : [...acc, byText];
        const letters = token.toUpperCase().match(/^[A-H]+$/)?.[0] || '';
        for (const ch of letters) {
          const index = ch.charCodeAt(0) - 65;
          if (index < question.options.length && !acc.includes(index)) acc.push(index);
        }
        return acc;
      }, [])
      .sort((a, b) => a - b);
    if (indexes.length) return `${base}（${indexes.map((index) => optionLabel(question.options[index], index)).join('；')}）`;
  }
  return base;
}

export default function Practice() {
  const bases = useKnowledgeBases();
  const [params, setParams] = useSearchParams();
  const openId = params.get('id') || '';
  const [sets, setSets] = useState<PracticeSet[]>([]);
  const [stats, setStats] = useState<PracticeStats | null>(null);
  const [current, setCurrent] = useState<PracticeSet | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [manual, setManual] = useState<Record<string, boolean>>({});
  const [addToMistakes, setAddToMistakes] = useState(true);
  const [result, setResult] = useState<GradeResult | null>(null);

  const [form, setForm] = useState({
    kbIds: [] as string[],
    stage: '小学',
    focus: '',
    count: 8,
    difficulty: 3,
    types: [] as QuestionType[],
    useMistakes: true,
    title: '',
    extraText: '',
  });
  const [weak, setWeak] = useState<Mistake[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.get<{ items: PracticeSet[]; stats: PracticeStats }>('/practice/sets?limit=40');
      setSets(data.items);
      setStats(data.stats);
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '加载练习失败' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 看板的薄弱知识点 / 知识库直接链到出题页：一次性的预填，之后交给表单
  useEffect(() => {
    const focus = params.get('focus') || '';
    const kb = params.get('kbId') || '';
    if (!focus && !kb) return;
    setForm((prev) => ({
      ...prev,
      focus: focus || prev.focus,
      kbIds: kb && !prev.kbIds.includes(kb) ? [kb, ...prev.kbIds].slice(0, 6) : prev.kbIds,
    }));
    setShowForm(true);
    setParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const ids = form.kbIds.join(',');
    if (!ids) {
      setWeak([]);
      return;
    }
    api
      .get<{ items: Mistake[] }>(`/mistakes/weak?kbIds=${encodeURIComponent(ids)}&limit=8`)
      .then((data) => setWeak(data.items))
      .catch(() => setWeak([]));
  }, [form.kbIds]);

  const openSet = useCallback((id: string) => {
    api
      .get<{ set: PracticeSet }>(`/practice/sets/${id}`)
      .then((data) => {
        setCurrent(data.set);
        setAnswers({});
        setManual({});
        setResult(null);
        setParams(data.set.id ? { id: data.set.id } : {}, { replace: true });
      })
      .catch((err) => setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '打开失败' }));
  }, [setParams]);

  useEffect(() => {
    if (openId && current?.id !== openId) openSet(openId);
    if (!openId) setCurrent(null);
  }, [openId, current?.id, openSet]);

  // 判分后只刷新题目本身的作答状态，保留答卷与判分结果，简答题的勾选才不会被冲掉
  const refreshSet = useCallback((id: string) => {
    api
      .get<{ set: PracticeSet }>(`/practice/sets/${id}`)
      .then((data) => setCurrent(data.set))
      .catch(() => undefined);
  }, []);

  const act = async (key: string, run: () => Promise<void>) => {
    setBusy(key);
    try {
      await run();
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '操作失败' });
    } finally {
      setBusy(null);
    }
  };

  const generate = () =>
    act('generate', async () => {
      if (!form.kbIds.length && !form.extraText.trim()) {
        setMessage({ kind: 'error', text: '选择知识库，或粘贴一段要出题的资料' });
        return;
      }
      const data = await api.post<{ set: PracticeSet }>('/practice/sets', {
        kbIds: form.kbIds,
        stage: form.stage,
        focus: form.focus,
        count: form.count,
        difficulty: form.difficulty,
        types: form.types.length ? form.types : undefined,
        useMistakes: form.useMistakes,
        title: form.title,
        extraText: form.extraText || undefined,
      });
      setMessage({ kind: 'ok', text: `已生成 ${data.set.questionCount} 道题` });
      setShowForm(false);
      void load();
      openSet(data.set.id);
    });

  const fromMistakes = () =>
    act('from-mistakes', async () => {
      const data = await api.post<{ set: PracticeSet }>('/practice/sets/from-mistakes', {
        kbId: form.kbIds[0] || undefined,
        limit: Math.min(20, Math.max(5, form.count)),
      });
      setMessage({ kind: 'ok', text: `已把 ${data.set.questionCount} 道错题组成重练卷` });
      void load();
      openSet(data.set.id);
    });

  const grade = () =>
    act('grade', async () => {
      if (!current) return;
      const data = await api.post<GradeResult>(`/practice/sets/${current.id}/grade`, {
        answers: Object.entries(answers).map(([questionId, answer]) => ({ questionId, answer })),
        manual: Object.entries(manual).map(([questionId, correct]) => ({ questionId, correct })),
        addToMistakes,
      });
      setResult(data);
      setMessage({
        kind: 'ok',
        text: `得分 ${data.score} 分，答对 ${data.correct}/${data.total}${data.addedMistakes ? `，${data.addedMistakes} 道错题已回到错题本` : ''}`,
      });
      refreshSet(current.id);
      void load();
    });

  const downloadPdf = () =>
    act('pdf', async () => {
      if (!current) return;
      const data = await api.post<{ url: string }>(`/practice/sets/${current.id}/pdf`, { withAnswers: false });
      // 服务端只回导出 id，文件在 /api/exports/<id>，name 决定下载文件名
      window.open(
        `/api/exports/${data.url}?name=${encodeURIComponent(`${current.title || '练习卷'}.pdf`)}`,
        '_blank',
      );
    });

  const copyMarkdown = async (withAnswers: boolean) => {
    if (!current) return;
    try {
      const res = await fetch(`/api/practice/sets/${current.id}/markdown${withAnswers ? '?answers=1' : ''}`, {
        credentials: 'same-origin',
      });
      if (!res.ok) throw new ApiError(res.status, '导出失败');
      const text = await res.text();
      await navigator.clipboard.writeText(text);
      setMessage({ kind: 'ok', text: `${withAnswers ? '答案卷' : '练习卷'} Markdown 已复制，可直接粘到对话或笔记里` });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '导出失败' });
    }
  };

  const removeSet = (item: PracticeSet) =>
    act(`${item.id}:del`, async () => {
      if (!window.confirm(`删除练习「${item.title}」？题目一并删除。`)) return;
      await api.del(`/practice/sets/${item.id}`);
      setSets((prev) => prev.filter((row) => row.id !== item.id));
      if (current?.id === item.id) {
        setCurrent(null);
        setParams({}, { replace: true });
      }
    });

  const toMistake = (question: PracticeQuestion) =>
    act(`${question.id}:mistake`, async () => {
      await api.post(`/practice/questions/${question.id}/to-mistake`);
      setMessage({ kind: 'ok', text: '已把这道题加入错题本，可在「错题本」里安排复习' });
    });

  const progress = useMemo(() => {
    if (!current?.questions.length) return 0;
    const done = current.questions.filter((q) => (answers[q.id] || q.answered)).length;
    return Math.round((done / current.questions.length) * 100);
  }, [current, answers]);

  if (current) {
    return (
      <div className="page study-page">
        <header className="page-head">
          <div>
            <button className="link-btn" onClick={() => { setParams({}, { replace: true }); setCurrent(null); }}>
              ← 返回练习列表
            </button>
            <h1>{current.title}</h1>
            <p>
              {current.stage && `${current.stage} · `}
              {current.focus ? `主题：${current.focus}` : '综合练习'} · 共 {current.questions.length} 题 · 已答 {progress}%
            </p>
          </div>
          <div className="page-head-actions">
            <button className="btn ghost small" onClick={() => void copyMarkdown(false)}>
              <Icon name="copy" size={13} /> 复制练习卷
            </button>
            <button className="btn ghost small" onClick={() => void copyMarkdown(true)}>
              <Icon name="copy" size={13} /> 复制答案卷
            </button>
            <button className="btn ghost small" onClick={() => void downloadPdf()} disabled={busy === 'pdf'}>
              <Icon name="download" size={13} /> {busy === 'pdf' ? '生成中…' : '导出 PDF'}
            </button>
            <button className="btn danger-ghost small" onClick={() => void removeSet(current)} disabled={busy === `${current.id}:del`}>
              删除
            </button>
          </div>
        </header>

        {message && (
          <div className={cx('banner', message.kind === 'error' ? 'error' : 'success')}>
            <Icon name={message.kind === 'error' ? 'alert' : 'check'} size={16} />
            <span>{message.text}</span>
          </div>
        )}

        {current.summary && <div className="panel practice-summary">{current.summary}</div>}

        {result && (
          <div className="panel grade-result">
            <div className="grade-score">
              <strong>{result.score}</strong>
              <span>分 · 答对 {result.correct}/{result.total}</span>
            </div>
            {result.pending.length > 0 && (
              <div className="muted">有 {result.pending.length} 道简答题需要你确认是否答对（见下方勾选）。</div>
            )}
            {result.wrong.length > 0 && (
              <div className="muted">
                错题：{result.wrong.map((q) => `第 ${q.idx || 1} 题`).join('、')}
                {result.addedMistakes ? ` · 已自动写回错题本 ${result.addedMistakes} 道` : ''}
              </div>
            )}
          </div>
        )}

        <div className="practice-questions">
          {current.questions.map((question, index) => (
            <QuestionCard
              key={question.id}
              index={index}
              question={question}
              value={answers[question.id] ?? question.answered}
              manual={manual[question.id]}
              busy={busy === `${question.id}:mistake`}
              onChange={(v) => setAnswers((prev) => ({ ...prev, [question.id]: v }))}
              onManual={(v) => setManual((prev) => ({ ...prev, [question.id]: v }))}
              onToMistake={() => void toMistake(question)}
              onNotice={(kind, text) => setMessage({ kind, text })}
            />
          ))}
        </div>

        <div className="panel">
          <header className="panel-head">
            <div>
              <h2>交卷判分</h2>
              <span className="muted">客观题自动判；简答题按你勾选的结果计分。判错的题默认写回错题本。</span>
            </div>
          </header>
          <label className="check-row">
            <input type="checkbox" checked={addToMistakes} onChange={(e) => setAddToMistakes(e.target.checked)} />
            <span>错题自动加入错题本</span>
          </label>
          <div className="form-actions">
            <button className="btn primary" onClick={() => void grade()} disabled={busy === 'grade' || progress === 0}>
              {busy === 'grade' ? '判分中…' : '交卷判分'}
            </button>
            {current.questions.some((q) => q.answer) && (
              <button
                className="btn ghost small"
                onClick={() => {
                  setAnswers({});
                  setManual({});
                  setResult(null);
                  openSet(current.id);
                }}
              >
                清空重来
              </button>
            )}
          </div>
        </div>

        <div className="panel">
          <LinkedNotes
            targetType="practice"
            targetId={current.id}
            defaultTitle={current.title || '练习笔记'}
            defaultCategory="练习笔记"
          />
        </div>
      </div>
    );
  }

  return (
    <div className="page study-page">
      <header className="page-head">
        <div>
          <h1>针对性练习</h1>
          <p>按知识库、学段和薄弱点出题，做完自动判分并把错题写回错题本。</p>
        </div>
        <div className="page-head-actions">
          <button className="btn ghost small" onClick={fromMistakes} disabled={busy === 'from-mistakes'}>
            <Icon name="refresh" size={13} /> {busy === 'from-mistakes' ? '组卷中…' : '错题一键重练'}
          </button>
          <button className="btn primary small" onClick={() => setShowForm(true)}>
            <Icon name="plus" size={14} /> 生成练习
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

      <div className="stat-grid">
        <div className="stat-card">
          <span className="stat-icon"><Icon name="file" size={16} /></span>
          <div>
            <div className="stat-value">{stats?.sets ?? 0}</div>
            <div className="stat-label">练习套数</div>
          </div>
        </div>
        <div className="stat-card">
          <span className="stat-icon"><Icon name="edit" size={16} /></span>
          <div>
            <div className="stat-value">{stats?.questions ?? 0}</div>
            <div className="stat-label">累计题目</div>
          </div>
        </div>
        <div className="stat-card">
          <span className="stat-icon"><Icon name="target" size={16} /></span>
          <div>
            <div className="stat-value">{stats && stats.avgScore >= 0 ? `${stats.avgScore}` : '—'}</div>
            <div className="stat-label">平均得分</div>
          </div>
        </div>
        <div className="stat-card">
          <span className="stat-icon"><Icon name="alert" size={16} /></span>
          <div>
            <div className="stat-value">{stats?.weakKnowledge.length ?? 0}</div>
            <div className="stat-label">薄弱知识点</div>
          </div>
        </div>
      </div>

      {stats?.weakKnowledge.length ? (
        <div className="panel">
          <header className="panel-head">
            <div>
              <h2>练出来的薄弱点</h2>
              <span className="muted">按答错次数排序，点一下填进出题主题</span>
            </div>
          </header>
          <div className="chip-row">
            {stats.weakKnowledge.map((row) => (
              <button
                key={row.knowledge}
                className="chip-btn"
                onClick={() => {
                  setForm((prev) => ({ ...prev, focus: row.knowledge }));
                  setShowForm(true);
                }}
              >
                {row.knowledge}
                <span className="count">错 {row.wrong}/{row.n}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <section className="panel">
        <header className="panel-head">
          <div>
            <h2>我的练习</h2>
            <span className="muted">点开即可继续作答，完成后交卷判分</span>
          </div>
        </header>
        {loading ? (
          <div className="empty-hint pad">正在加载…</div>
        ) : sets.length === 0 ? (
          <div className="empty-hint pad">还没有练习。点右上角「生成练习」，或先用「错题一键重练」把错题本变成一张卷子。</div>
        ) : (
          <div className="skill-grid">
            {sets.map((item) => (
              <article key={item.id} className="skill-card">
                <header className="skill-card-head">
                  <span className="skill-card-icon">
                    <Icon name={item.source === 'mistakes' ? 'refresh' : 'spark'} size={18} />
                  </span>
                  <div className="skill-card-title">
                    <h3 title={item.title}>{item.title}</h3>
                    <div className="skill-card-badges">
                      <span className="skill-badge cat">{item.source === 'mistakes' ? '错题重练' : 'AI 命题'}</span>
                      {item.stage && <span className="skill-badge">{item.stage}</span>}
                      <span className="skill-badge tools">{item.questionCount} 题</span>
                      {item.score >= 0 && <span className="skill-badge pdf">{item.score} 分</span>}
                    </div>
                  </div>
                </header>
                <p className="skill-card-desc" title={item.focus}>
                  {item.focus || item.summary || '综合练习'}
                </p>
                <div className="mistake-meta">
                  <span className="muted">{formatTime(item.updatedAt)}</span>
                  {item.answeredCount > 0 && <span className="muted">已答 {item.answeredCount}/{item.questionCount}</span>}
                  {item.status === 'failed' && <span className="skill-off">生成失败</span>}
                </div>
                <footer className="skill-card-actions">
                  <button className="btn primary small" onClick={() => openSet(item.id)}>
                    {item.answeredCount > 0 ? '继续作答' : '开始练习'}
                  </button>
                  <button className="btn ghost small" onClick={() => void removeSet(item)} disabled={busy === `${item.id}:del`}>
                    删除
                  </button>
                </footer>
              </article>
            ))}
          </div>
        )}
      </section>

      {showForm && (
        <Sheet
          title={
            <>
              <h2 style={{ margin: 0 }}>生成针对性练习</h2>
              <span className="muted">模型会读知识库里的资料、参考错题本薄弱点，按你选的题型出题</span>
            </>
          }
          onClose={() => setShowForm(false)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setShowForm(false)}>
                取消
              </button>
              <button className="btn primary" onClick={() => void generate()} disabled={busy === 'generate'}>
                {busy === 'generate' ? '正在命题（约 20~60 秒）…' : '生成练习'}
              </button>
            </>
          }
        >
          <div className="form-grid">
            <label className="field span-2">
              <span>参考资料的知识库（最多 6 个）</span>
              <KbChips bases={bases} value={form.kbIds} onChange={(kbIds) => setForm({ ...form, kbIds })} />
            </label>
            <label className="field">
              <span>学段</span>
              <select value={form.stage} onChange={(e) => setForm({ ...form, stage: e.target.value })}>
                {STAGES.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>题量（{form.count}）</span>
              <input type="range" min={1} max={30} value={form.count} onChange={(e) => setForm({ ...form, count: Number(e.target.value) })} />
            </label>
            <label className="field span-2">
              <span>考察主题</span>
              <input
                value={form.focus}
                maxLength={300}
                placeholder="例如：两位数乘一位数的进位、比喻句辨析"
                onChange={(e) => setForm({ ...form, focus: e.target.value })}
              />
            </label>
            <label className="field">
              <span>难度（{form.difficulty}）</span>
              <input type="range" min={1} max={5} value={form.difficulty} onChange={(e) => setForm({ ...form, difficulty: Number(e.target.value) })} />
            </label>
            <label className="field">
              <span>标题（可选）</span>
              <input value={form.title} maxLength={80} placeholder="留空自动取主题" onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </label>
            <label className="field span-2">
              <span>题型（不选=混合）</span>
              <div className="chip-row">
                {TYPES.map((item) => {
                  const on = form.types.includes(item.key);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className={cx('chip-btn', on && 'active')}
                      onClick={() =>
                        setForm({
                          ...form,
                          types: on ? form.types.filter((t) => t !== item.key) : [...form.types, item.key],
                        })
                      }
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </label>
            <label className="check-row span-2">
              <input type="checkbox" checked={form.useMistakes} onChange={(e) => setForm({ ...form, useMistakes: e.target.checked })} />
              <span>参考错题本的薄弱点出题（推荐）</span>
            </label>
            {weak.length > 0 && (
              <div className="field span-2">
                <span>错题本给出的薄弱点</span>
                <div className="chip-row">
                  {weak.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="chip-btn"
                      onClick={() => setForm({ ...form, focus: item.topic || item.subject })}
                    >
                      {item.topic || item.subject || item.question.slice(0, 12)}
                      <span className="count">错 {item.wrongCount}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <label className="field span-2">
              <span>额外资料（可选，直接粘课文/讲义，与知识库一起出题）</span>
              <textarea rows={5} value={form.extraText} maxLength={20000} onChange={(e) => setForm({ ...form, extraText: e.target.value })} />
            </label>
          </div>
        </Sheet>
      )}
    </div>
  );
}

function QuestionCard({
  index,
  question,
  value,
  manual,
  busy,
  onChange,
  onManual,
  onToMistake,
  onNotice,
}: {
  index: number;
  question: PracticeQuestion;
  value: string;
  manual?: boolean;
  busy: boolean;
  onChange: (value: string) => void;
  onManual: (correct: boolean) => void;
  onToMistake: () => void;
  onNotice: (kind: 'ok' | 'error', text: string) => void;
}) {
  const graded = question.isCorrect >= 0;
  const picked = value.split(/[，,、\s]+/).filter(Boolean);
  return (
    <article className={cx('panel question-card', graded && (question.isCorrect === 1 ? 'right' : 'wrong'))}>
      <header className="question-head">
        <span className="question-index">{index + 1}</span>
        <span className="skill-badge tools">{TYPES.find((t) => t.key === question.type)?.label || question.type}</span>
        {question.knowledge && <span className="skill-badge cat">{question.knowledge}</span>}
        <Difficulty value={question.difficulty} />
        {graded && (
          <span className={cx('badge', question.isCorrect === 1 ? 'provider-active' : 'fail')}>
            {question.isCorrect === 1 ? '答对' : '答错'}
          </span>
        )}
      </header>

      <p className="pre-wrap question-stem">{question.stem}</p>

      {(question.type === 'choice' || question.type === 'multi') && question.options.length > 0 ? (
        <div className="option-grid">
          {question.options.map((option, i) => {
            const on = question.type === 'multi' ? picked.includes(option) : value === option;
            return (
              <button
                key={`${option}-${i}`}
                type="button"
                className={cx('option-btn', on && 'active')}
                onClick={() => {
                  if (question.type === 'multi') {
                    const next = on ? picked.filter((item) => item !== option) : [...picked, option];
                    onChange(next.join('、'));
                  } else {
                    onChange(on ? '' : option);
                  }
                }}
              >
                {optionLabel(option, i)}
              </button>
            );
          })}
        </div>
      ) : question.type === 'judge' ? (
        <div className="option-grid">
          {['正确', '错误'].map((option) => (
            <button
              key={option}
              type="button"
              className={cx('option-btn', value === option && 'active')}
              onClick={() => onChange(value === option ? '' : option)}
            >
              {option}
            </button>
          ))}
        </div>
      ) : (
        <textarea
          rows={question.type === 'short' ? 4 : 2}
          value={value}
          placeholder={question.type === 'short' ? '写下你的解题过程和答案' : '填空作答'}
          onChange={(e) => onChange(e.target.value)}
        />
      )}

      {question.type === 'short' && (
        <div className="manual-judge">
          <span className="muted">简答题请自评：</span>
          <button className={cx('chip-btn', manual === true && 'active')} onClick={() => onManual(true)}>
            答对了
          </button>
          <button className={cx('chip-btn', manual === false && 'active')} onClick={() => onManual(false)}>
            没答对
          </button>
        </div>
      )}

      {(graded || question.answer) && (
        <div className="question-answer">
          <div>
            <b>参考答案</b>
            <span className="pre-wrap">{answerText(question)}</span>
          </div>
          {question.analysis && (
            <div>
              <b>解析</b>
              <span className="pre-wrap">{question.analysis}</span>
            </div>
          )}
        </div>
      )}

      <footer className="skill-card-actions">
        <button className="btn ghost small" onClick={onToMistake} disabled={busy}>
          <Icon name="alert" size={13} /> {busy ? '处理中…' : '加入错题本'}
        </button>
        <ExplainVideoButton
          params={{ questionId: question.id }}
          label="生成讲解动画"
          stay
          onMessage={onNotice}
        />
      </footer>
    </article>
  );
}
