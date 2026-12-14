import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  api,
  ApiError,
  type Mistake,
  type MistakeInput,
  type MistakeStats,
  type MistakeStatus,
} from '../api';
import { Icon } from '../components/Icon';
import { cx, formatTime } from '../utils';
import {
  Difficulty,
  ExplainVideoButton,
  KbChips,
  LinkedNotes,
  MasteryBar,
  Sheet,
  STATUS_LABEL,
  TagInput,
  useKnowledgeBases,
} from '../components/learning';

const STATUS_FILTERS: { key: 'all' | MistakeStatus | 'due'; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'due', label: '今日到期' },
  { key: 'open', label: '待攻克' },
  { key: 'reviewing', label: '复习中' },
  { key: 'mastered', label: '已掌握' },
];

const SORTS: { key: string; label: string }[] = [
  { key: 'recent', label: '最近录入' },
  { key: 'due', label: '按到期' },
  { key: 'mastery', label: '最不熟' },
  { key: 'wrong', label: '错得最多' },
];

const EMPTY_FORM: MistakeInput = { question: '', options: [], tags: [], difficulty: 3, subject: '', topic: '' };

export default function Mistakes() {
  const navigate = useNavigate();
  const bases = useKnowledgeBases();
  const [params, setParams] = useSearchParams();
  const [items, setItems] = useState<Mistake[]>([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<MistakeStats | null>(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'all' | MistakeStatus | 'due'>(params.get('status') === 'due' ? 'due' : 'all');
  const [subject, setSubject] = useState(params.get('subject') || '');
  const [kbId, setKbId] = useState(params.get('kbId') || '');
  const [sort, setSort] = useState('recent');
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [form, setForm] = useState<{ mode: 'create' | 'edit'; id?: string; data: MistakeInput } | null>(null);
  const [detail, setDetail] = useState<Mistake | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [mode, setMode] = useState<'none' | 'manual' | 'paste' | 'photo'>('none');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const search = new URLSearchParams({ limit: '60', sort });
      if (status === 'due') search.set('due', '1');
      else if (status !== 'all') search.set('status', status);
      if (subject) search.set('subject', subject);
      if (kbId) search.set('kbId', kbId);
      if (query.trim()) search.set('q', query.trim().slice(0, 60));
      const data = await api.get<{ items: Mistake[]; total: number; stats: MistakeStats }>(`/mistakes?${search}`);
      setItems(data.items);
      setTotal(data.total);
      setStats(data.stats);
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '加载错题失败' });
    } finally {
      setLoading(false);
    }
  }, [status, subject, kbId, query, sort]);

  useEffect(() => {
    void load();
  }, [load]);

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

  const review = (item: Mistake, ok: boolean) =>
    act(`${item.id}:review`, async () => {
      const data = await api.post<{ mistake: Mistake }>(`/mistakes/${item.id}/review`, { ok });
      setItems((prev) => prev.map((row) => (row.id === data.mistake.id ? data.mistake : row)));
      setDetail((prev) => (prev && prev.id === data.mistake.id ? data.mistake : prev));
      setMessage({
        kind: 'ok',
        text: ok
          ? `已记下「做对了」，下次复习推到 ${data.mistake.nextReviewAt.slice(0, 10)}（掌握度 ${data.mistake.mastery}%）`
          : '标记为还没掌握，明天再来一次',
      });
      void api.get<MistakeStats>('/mistakes/stats').then(setStats);
    });

  const remove = (item: Mistake) =>
    act(`${item.id}:del`, async () => {
      if (!window.confirm('删除这道错题？关联笔记也会一并删除。')) return;
      await api.del(`/mistakes/${item.id}`);
      setItems((prev) => prev.filter((row) => row.id !== item.id));
      setDetail(null);
      setMessage({ kind: 'ok', text: '已删除' });
    });

  const openEdit = (item: Mistake) => {
    setForm({
      mode: 'edit',
      id: item.id,
      data: {
        kbId: item.kbId,
        subject: item.subject,
        topic: item.topic,
        question: item.question,
        options: item.options,
        studentAnswer: item.studentAnswer,
        answer: item.answer,
        analysis: item.analysis,
        difficulty: item.difficulty,
        tags: item.tags,
      },
    });
    setMode('manual');
  };

  const saveManual = async () => {
    if (!form?.data.question?.trim()) {
      setMessage({ kind: 'error', text: '题干不能为空' });
      return;
    }
    await act('save', async () => {
      if (form?.mode === 'edit' && form.id) {
        const data = await api.patch<{ mistake: Mistake }>(`/mistakes/${form.id}`, form.data);
        setItems((prev) => prev.map((row) => (row.id === data.mistake.id ? data.mistake : row)));
        setMessage({ kind: 'ok', text: '错题已更新' });
      } else {
        const data = await api.post<{ mistake: Mistake; merged: boolean }>('/mistakes', form.data);
        setMessage({
          kind: 'ok',
          text: data.merged
            ? `这道题本里已有，已记为「再错一次」（累计 ${data.mistake.wrongCount} 次）`
            : '已加入错题本',
        });
        setItems((prev) => [data.mistake, ...prev]);
      }
      setForm(null);
      setMode('none');
      void api.get<MistakeStats>('/mistakes/stats').then(setStats);
    });
  };

  const counts = useMemo(() => {
    const map: Record<string, number> = {
      all: stats?.total || 0,
      due: stats?.due || 0,
      mastered: stats?.mastered || 0,
    };
    (stats?.statuses || []).forEach((row) => {
      map[row.status] = row.count;
    });
    return map;
  }, [stats]);

  const setKbFilter = (id: string) => {
    setKbId(id);
    const next = new URLSearchParams(params);
    if (id) next.set('kbId', id);
    else next.delete('kbId');
    setParams(next, { replace: true });
  };

  return (
    <div className="page study-page">
      <header className="page-head">
        <div>
          <h1>错题本</h1>
          <p>把作业、试卷里做错的题记下来，按遗忘曲线复习；一键转练习或讲解动画。</p>
        </div>
        <div className="page-head-actions">
          <button className="btn ghost small" onClick={() => { setForm({ mode: 'create', data: { ...EMPTY_FORM } }); setMode('paste'); }}>
            <Icon name="file" size={14} /> 粘贴识别
          </button>
          <button className="btn ghost small" onClick={() => { setForm({ mode: 'create', data: { ...EMPTY_FORM } }); setMode('photo'); }}>
            <Icon name="image" size={14} /> 拍照录题
          </button>
          <button className="btn primary small" onClick={() => { setForm({ mode: 'create', data: { ...EMPTY_FORM } }); setMode('manual'); }}>
            <Icon name="plus" size={14} /> 手动录入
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
        <button className="stat-card stat-card-btn" onClick={() => setStatus('due')}>
          <span className="stat-icon"><Icon name="alert" size={16} /></span>
          <div>
            <div className="stat-value">{stats?.due ?? 0}</div>
            <div className="stat-label">今日待复习</div>
          </div>
        </button>
        <button className="stat-card stat-card-btn" onClick={() => setStatus('all')}>
          <span className="stat-icon"><Icon name="book" size={16} /></span>
          <div>
            <div className="stat-value">{stats?.total ?? 0}</div>
            <div className="stat-label">错题总数</div>
          </div>
        </button>
        <button className="stat-card stat-card-btn" onClick={() => setStatus('mastered')}>
          <span className="stat-icon"><Icon name="check" size={16} /></span>
          <div>
            <div className="stat-value">{stats?.mastered ?? 0}</div>
            <div className="stat-label">已掌握</div>
          </div>
        </button>
        <div className="stat-card">
          <span className="stat-icon"><Icon name="target" size={16} /></span>
          <div>
            <div className="stat-value">{stats?.masteryRate ?? 0}%</div>
            <div className="stat-label">掌握率</div>
          </div>
        </div>
      </div>

      <section className="panel">
        <div className="skill-toolbar">
          <label className="skill-search">
            <Icon name="search" size={15} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索题干、知识点或标签" />
            {query && (
              <button className="link-btn" onClick={() => setQuery('')}>
                清空
              </button>
            )}
          </label>
          <div className="skill-filters">
            {STATUS_FILTERS.map((item) => (
              <button
                key={item.key}
                className={cx('chip-btn', status === item.key && 'active')}
                onClick={() => setStatus(item.key)}
              >
                {item.label}
                <span className="count">{counts[item.key] || 0}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="skill-cats">
          <span className="skill-cats-label">
            <Icon name="briefcase" size={13} />
            学科
          </span>
          <button className={cx('chip-btn', !subject && 'active')} onClick={() => setSubject('')}>
            全部
          </button>
          {(stats?.subjectOptions || []).map((name) => (
            <button
              key={name}
              className={cx('chip-btn', subject === name && 'active')}
              onClick={() => setSubject(subject === name ? '' : name)}
            >
              {name}
              <span className="count">{stats?.subjects.find((row) => row.subject === name)?.n || 0}</span>
            </button>
          ))}
          <select className="text-input mini" value={sort} onChange={(e) => setSort(e.target.value)}>
            {SORTS.map((item) => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </select>
        </div>

        {bases.length > 0 && (
          <div className="chip-row kb-filter">
            <button className={cx('chip-btn', !kbId && 'active')} onClick={() => setKbFilter('')}>
              所有知识库
            </button>
            {bases.map((kb) => (
              <button
                key={kb.id}
                className={cx('chip-btn', kbId === kb.id && 'active')}
                onClick={() => setKbFilter(kbId === kb.id ? '' : kb.id)}
              >
                {kb.name}
              </button>
            ))}
          </div>
        )}

        {loading ? (
          <div className="empty-hint pad">正在读取错题…</div>
        ) : items.length === 0 ? (
          <div className="empty-hint pad">
            {total ? '当前筛选下没有错题，换个条件试试。' : '还没有错题。右上角可以手动录入、粘贴一段作业文字让模型拆题，或直接拍照识别。'}
          </div>
        ) : (
          <div className="skill-grid">
            {items.map((item) => (
              <article key={item.id} className={cx('skill-card', item.status === 'mastered' && 'off')}>
                <header className="skill-card-head">
                  <span className="skill-card-icon">
                    <Icon name={item.status === 'mastered' ? 'check' : 'alert'} size={18} />
                  </span>
                  <div className="skill-card-title">
                    <h3 title={item.topic || item.subject} onClick={() => setDetail(item)}>
                      {item.topic || item.subject || '未命名错题'}
                    </h3>
                    <div className="skill-card-badges">
                      {item.subject && <span className="skill-badge cat">{item.subject}</span>}
                      <span className="skill-badge tools">错 {item.wrongCount} 次</span>
                      {item.kbName && <span className="skill-badge">{item.kbName}</span>}
                      <span className="skill-badge">{STATUS_LABEL[item.status]}</span>
                    </div>
                  </div>
                  <MasteryBar value={item.mastery} status={item.status} />
                </header>

                <p className="skill-card-desc question-text" title={item.question} onClick={() => setDetail(item)}>
                  {item.question}
                </p>

                <ul className="skill-card-examples">
                  {item.answer && <li title={item.answer}>答案：{item.answer}</li>}
                  {item.analysis && <li title={item.analysis}>解析：{item.analysis}</li>}
                  {!item.answer && !item.analysis && <li className="more">还没有答案与解析，点开补充</li>}
                </ul>

                <div className="mistake-meta">
                  <Difficulty value={item.difficulty} />
                  <span className="muted">{item.due ? `今日待复习` : item.nextReviewAt ? `下次 ${item.nextReviewAt.slice(5, 10)}` : '未排期'}</span>
                  <span className="muted">{formatTime(item.updatedAt)}</span>
                </div>

                <footer className="skill-card-actions">
                  <button className="btn primary small" onClick={() => void review(item, true)} disabled={busy === `${item.id}:review`}>
                    做对了
                  </button>
                  <button className="btn ghost small" onClick={() => void review(item, false)} disabled={busy === `${item.id}:review`}>
                    还不会
                  </button>
                  <button className="btn ghost small" onClick={() => setDetail(item)}>
                    详情
                  </button>
                  <button className="btn ghost small" onClick={() => openEdit(item)}>
                    编辑
                  </button>
                  <button className="btn danger-ghost small" onClick={() => void remove(item)} disabled={busy === `${item.id}:del`}>
                    删除
                  </button>
                </footer>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="panel">
        <header className="panel-head">
          <div>
            <h2>拿去练</h2>
            <span className="muted">错题不必手抄：直接把薄弱点组成一套练习，或生成讲解动画</span>
          </div>
        </header>
        <div className="form-actions">
          <button
            className="btn ghost small"
            onClick={() =>
              void act('from-mistakes', async () => {
                const data = await api.post<{ set: { id: string } }>('/practice/sets/from-mistakes', {
                  kbId: kbId || undefined,
                  limit: 10,
                });
                navigate(`/practice?id=${data.set.id}`);
              })
            }
            disabled={busy === 'from-mistakes'}
          >
            <Icon name="edit" size={13} /> {busy === 'from-mistakes' ? '组卷中…' : '用错题组一套重练卷'}
          </button>
          <button className="btn ghost small" onClick={() => navigate('/practice')}>
            <Icon name="spark" size={13} /> 按知识库生成针对性练习
          </button>
          <button className="btn ghost small" onClick={() => navigate('/study')}>
            <Icon name="dashboard" size={13} /> 学习看板
          </button>
        </div>
      </section>

      {form && (
        <Sheet
          title={
            <>
              <h2 style={{ margin: 0 }}>
                {mode === 'paste' ? '粘贴文字识别错题' : mode === 'photo' ? '拍照录题' : form.mode === 'edit' ? '编辑错题' : '手动录入错题'}
              </h2>
              <span className="muted">
                {mode === 'paste'
                  ? '把作业或试卷上的题目整段粘进来，模型会拆成多道错题（含答案与解析）'
                  : mode === 'photo'
                    ? '选一张清晰的题目照片，先 OCR 再拆题'
                    : '只填题干也能入库，答案和解析可以之后再补'}
              </span>
            </>
          }
          onClose={() => {
            setForm(null);
            setMode('none');
          }}
          footer={
            mode === 'manual' ? (
              <>
                <button type="button" className="btn ghost" onClick={() => { setForm(null); setMode('none'); }}>
                  取消
                </button>
                <button className="btn primary" onClick={() => void saveManual()} disabled={busy === 'save'}>
                  {busy === 'save' ? '保存中…' : '保存错题'}
                </button>
              </>
            ) : null
          }
        >
          {mode === 'paste' ? (
            <PasteExtract kbId={kbId} onDone={() => { setForm(null); setMode('none'); void load(); }} setMessage={setMessage} />
          ) : mode === 'photo' ? (
            <PhotoExtract kbId={kbId} onDone={() => { setForm(null); setMode('none'); void load(); }} setMessage={setMessage} />
          ) : (
            <MistakeForm value={form.data} bases={bases} onChange={(data) => setForm({ ...form, data })} />
          )}
        </Sheet>
      )}

      {detail && (
        <Sheet
          title={
            <>
              <h2 style={{ margin: 0 }}>{detail.topic || detail.subject || '错题详情'}</h2>
              <div className="skill-card-badges">
                {detail.subject && <span className="skill-badge cat">{detail.subject}</span>}
                <span className="skill-badge tools">错 {detail.wrongCount} 次</span>
                <span className="skill-badge">{STATUS_LABEL[detail.status]}</span>
                <MasteryBar value={detail.mastery} status={detail.status} />
              </div>
            </>
          }
          onClose={() => setDetail(null)}
          footer={
            <>
              <button className="btn primary small" onClick={() => void review(detail, true)} disabled={busy === `${detail.id}:review`}>
                做对了
              </button>
              <button className="btn ghost small" onClick={() => void review(detail, false)} disabled={busy === `${detail.id}:review`}>
                还不会
              </button>
              <button className="btn ghost small" onClick={() => { openEdit(detail); setDetail(null); }}>
                编辑
              </button>
              <ExplainVideoButton params={{ mistakeId: detail.id }} onMessage={(kind, text) => setMessage({ kind, text })} />
            </>
          }
        >
          <div className="mistake-detail-body">
            <div className="mistake-question">
              <h3>题干</h3>
              <p className="pre-wrap">{detail.question}</p>
              {detail.options.length > 0 && (
                <ul className="option-list">
                  {detail.options.map((option, i) => (
                    <li key={`${option}-${i}`}>{option}</li>
                  ))}
                </ul>
              )}
            </div>
            {detail.hasImage && (
              <img className="mistake-image" src={`/api/mistakes/${detail.id}/image`} alt="错题配图" />
            )}
            <div className="skill-detail-rows">
              <div><span>知识库</span><em>{detail.kbName || '未绑定'}</em></div>
              <div><span>学生作答</span><em>{detail.studentAnswer || '未记录'}</em></div>
              <div><span>正确答案</span><em>{detail.answer || '未记录'}</em></div>
              <div><span>难度</span><em>{detail.difficulty}/5</em></div>
              <div><span>复习次数</span><em>{detail.reviewCount} 次 · 掌握度 {detail.mastery}%</em></div>
              <div><span>下次复习</span><em>{detail.nextReviewAt ? detail.nextReviewAt.slice(0, 10) : '未排期'}</em></div>
              {detail.tags.length > 0 && <div><span>标签</span><em>{detail.tags.join('、')}</em></div>}
              {detail.source && <div><span>来源</span><em>{detail.source}{detail.sourceRef ? ` · ${detail.sourceRef.slice(0, 8)}` : ''}</em></div>}
            </div>
            {detail.analysis && (
              <div className="mistake-question">
                <h3>解析</h3>
                <p className="pre-wrap">{detail.analysis}</p>
              </div>
            )}
            <MistakeImageUpload id={detail.id} onUploaded={(mistake) => setDetail(mistake)} setMessage={setMessage} />
            <LinkedNotes targetType="mistake" targetId={detail.id} defaultTitle={detail.topic || detail.question.slice(0, 24)} defaultCategory={detail.subject || '错题笔记'} />
          </div>
        </Sheet>
      )}
    </div>
  );
}

function MistakeForm({
  value,
  bases,
  onChange,
}: {
  value: MistakeInput;
  bases: { id: string; name: string }[];
  onChange: (value: MistakeInput) => void;
}) {
  return (
    <div className="form-grid">
      <label className="field span-2">
        <span>题干 *</span>
        <textarea
          rows={5}
          value={value.question || ''}
          maxLength={6000}
          placeholder="例如：把 3/4 化成小数是多少？（含选项也一起贴进来）"
          onChange={(e) => onChange({ ...value, question: e.target.value })}
        />
      </label>
      <label className="field">
        <span>学科</span>
        <input value={value.subject || ''} maxLength={40} placeholder="数学 / 语文 / 英语" onChange={(e) => onChange({ ...value, subject: e.target.value })} />
      </label>
      <label className="field">
        <span>知识点</span>
        <input value={value.topic || ''} maxLength={80} placeholder="分数与小数互化" onChange={(e) => onChange({ ...value, topic: e.target.value })} />
      </label>
      <label className="field span-2">
        <span>选项（每行一个，可留空）</span>
        <textarea
          rows={4}
          value={(value.options || []).join('\n')}
          placeholder={'A. 0.34\nB. 0.75'}
          onChange={(e) => onChange({ ...value, options: e.target.value.split('\n').filter((line) => line.trim()) })}
        />
      </label>
      <label className="field">
        <span>学生作答</span>
        <input value={value.studentAnswer || ''} maxLength={2000} onChange={(e) => onChange({ ...value, studentAnswer: e.target.value })} />
      </label>
      <label className="field">
        <span>正确答案</span>
        <input value={value.answer || ''} maxLength={2000} onChange={(e) => onChange({ ...value, answer: e.target.value })} />
      </label>
      <label className="field span-2">
        <span>错因 / 解析</span>
        <textarea
          rows={3}
          value={value.analysis || ''}
          maxLength={4000}
          placeholder="错在哪一步、正确的思路是什么"
          onChange={(e) => onChange({ ...value, analysis: e.target.value })}
        />
      </label>
      <label className="field">
        <span>难度（{value.difficulty || 3}）</span>
        <input type="range" min={1} max={5} value={value.difficulty || 3} onChange={(e) => onChange({ ...value, difficulty: Number(e.target.value) })} />
      </label>
      <label className="field">
        <span>关联知识库</span>
        <KbChips single bases={bases as never} value={value.kbId ? [value.kbId] : []} onChange={(ids) => onChange({ ...value, kbId: ids[0] || '' })} />
      </label>
      <label className="field span-2">
        <span>标签</span>
        <TagInput value={value.tags || []} onChange={(tags) => onChange({ ...value, tags })} />
      </label>
    </div>
  );
}

function PasteExtract({
  kbId,
  onDone,
  setMessage,
}: {
  kbId: string;
  onDone: () => void;
  setMessage: (m: { kind: 'ok' | 'error'; text: string } | null) => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ added: number; merged: number; skipped: number } | null>(null);
  const submit = async () => {
    setBusy(true);
    try {
      const data = await api.post<{ items: Mistake[]; merged: number; skipped: number }>('/mistakes/extract', {
        text,
        kbId: kbId || undefined,
      });
      setResult({ added: data.items.length, merged: data.merged, skipped: data.skipped });
      setMessage({ kind: 'ok', text: `识别出 ${data.items.length} 道错题${data.merged ? `，其中 ${data.merged} 道并入已有` : ''}` });
      setText('');
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '识别失败' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="extract-box">
      <textarea
        rows={12}
        value={text}
        maxLength={20000}
        placeholder='把题目整段粘进来，例如：
1. 计算 24 ÷ 6 × 2 =（学生写 2，正解 8，错在先算了乘法）
2. 下列词语中没有错别字的一项是…'
        onChange={(e) => setText(e.target.value)}
      />
      <div className="form-actions">
        <button className="btn primary" onClick={() => void submit()} disabled={busy || text.trim().length < 4}>
          {busy ? '正在拆题…' : '识别并入库'}
        </button>
        {result && (
          <span className="muted">
            新增 {result.added - result.merged} 道，并入 {result.merged} 道
            {result.skipped ? `，跳过 ${result.skipped} 段非题目文字` : ''}
          </span>
        )}
        {result && (
          <button className="btn ghost small" onClick={onDone}>
            完成，关闭
          </button>
        )}
      </div>
    </div>
  );
}

function PhotoExtract({
  kbId,
  onDone,
  setMessage,
}: {
  kbId: string;
  onDone: () => void;
  setMessage: (m: { kind: 'ok' | 'error'; text: string } | null) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState('');
  const [ocrText, setOcrText] = useState('');
  const [warning, setWarning] = useState('');

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const submit = async () => {
    if (!file) return;
    setBusy(true);
    setWarning('');
    try {
      const form = new FormData();
      form.append('file', file);
      if (kbId) form.append('kbId', kbId);
      const data = await api.post<{ items: Mistake[]; merged: number; skipped: number; ocrText?: string; warning?: string }>(
        '/mistakes/scan',
        form,
      );
      setOcrText(data.ocrText || '');
      setWarning(data.warning || '');
      setMessage({
        kind: data.warning ? 'error' : 'ok',
        text: data.warning || `识别出 ${data.items.length} 道错题${data.merged ? `，${data.merged} 道并入已有` : ''}`,
      });
      if (!data.warning) {
        setFile(null);
        setPreview('');
        onDone();
      }
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '识别失败' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="extract-box">
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(e) => setFile(e.target.files?.[0] || null)}
      />
      {preview ? (
        <img className="photo-preview" src={preview} alt="待识别的错题照片" />
      ) : (
        <button className="dropzone" onClick={() => inputRef.current?.click()}>
          <Icon name="image" size={22} />
          <div className="dropzone-title">选择或拍摄一张题目照片</div>
          <div className="dropzone-sub">拍得近一些、字朝正，识别率更高</div>
        </button>
      )}
      <div className="form-actions">
        <button className="btn ghost" onClick={() => inputRef.current?.click()}>
          {file ? '换一张' : '选照片'}
        </button>
        <button className="btn primary" onClick={() => void submit()} disabled={!file || busy}>
          {busy ? '识别中…' : '识别并入库'}
        </button>
      </div>
      {warning && <div className="banner error">{warning}</div>}
      {ocrText && (
        <div className="skill-detail-block">
          <h3>OCR 识别到的文字</h3>
          <p className="pre-wrap">{ocrText}</p>
        </div>
      )}
    </div>
  );
}

function MistakeImageUpload({
  id,
  onUploaded,
  setMessage,
}: {
  id: string;
  onUploaded: (mistake: Mistake) => void;
  setMessage: (m: { kind: 'ok' | 'error'; text: string } | null) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="form-actions">
      <input
        ref={ref}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          setBusy(true);
          const form = new FormData();
          form.append('file', file);
          api
            .post<{ mistake: Mistake }>(`/mistakes/${id}/image`, form)
            .then((data) => {
              onUploaded(data.mistake);
              setMessage({ kind: 'ok', text: '配图已保存' });
            })
            .catch((err) => setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '上传失败' }))
            .finally(() => setBusy(false));
          e.target.value = '';
        }}
      />
      <button className="btn ghost small" onClick={() => ref.current?.click()} disabled={busy}>
        <Icon name="upload" size={13} /> {busy ? '上传中…' : '上传题目配图'}
      </button>
    </div>
  );
}
