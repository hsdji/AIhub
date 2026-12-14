import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams, Link } from 'react-router-dom';
import { kidsApi, type BankMode, type BankQuestionBrief, type PracticeData, type QuestionBankSummary } from './api';

import { readPopupPref } from './prefs';
import { KidsHead, useKidsBody } from './ui';

export function QuestionBankPage() {
  useKidsBody();
  const navigate = useNavigate();
  const { childId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const [subjects, setSubjects] = useState<string[]>();
  const [error, setError] = useState('');
  const selected = params.get('subject');
  const subject = subjects?.find((item) => item === selected) || subjects?.[0] || '';

  useEffect(() => {
    let active = true;
    setSubjects(undefined);
    setError('');
    void kidsApi.library(childId).then((data) => {
      if (active) setSubjects(data.subjects.map((item) => item.subject));
    }).catch((failure) => {
      if (active) setError(failure instanceof Error ? failure.message : '学科暂时无法加载');
    });
    return () => { active = false; };
  }, [childId]);

  return (
    <div className="kd-root">
      <div className="kd-phone-wrap">
        <div className="kd-phone">
          <div className="kd-phone-body">
            <KidsHead title="学科题库" onBack={() => navigate(`/child/${childId}`)} />
            {subjects && subjects.length > 0 && (
              <div className="kd-report-subjects" role="group" aria-label="题库学科">
                {subjects.map((item) => (
                  <button key={item} type="button" aria-pressed={subject === item}
                    onClick={() => setParams({ subject: item }, { replace: true })}>
                    {item}
                  </button>
                ))}
              </div>
            )}
            {error ? <p className="kd-error" role="alert">{error}</p>
              : !subjects ? <div className="kd-loading">正在加载学科…</div>
              : !subject ? <Link to={`/child/${childId}/library`}>在资料库添加学科</Link>
              : <QuestionBank key={`${childId}/${subject}`} childId={childId} subject={subject} popup={readPopupPref(subject)} />}
          </div>
        </div>
      </div>
    </div>
  );
}

function BankQuestionSelection({ childId, subject, popup }: { childId: string; subject: string; popup: boolean }) {
  const navigate = useNavigate();
  const [items, setItems] = useState<BankQuestionBrief[]>([]);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);

  async function load(before?: number) {
    setLoading(true);
    setError('');
    try {
      const page = await kidsApi.bankQuestions(childId, subject, before);
      if (!mounted.current) return;
      setItems((previous) => before ? [...previous, ...page.items] : page.items);
      setNextBefore(page.nextBefore);
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : '题目列表加载失败');
    } finally {
      if (mounted.current) setLoading(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; };
    // The parent keys the list by child and subject.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function start() {
    if (!selected.length || starting) return;
    setStarting(true);
    setError('');
    try {
      const practice = await kidsApi.drawSelectedBankQuestions(childId, subject, selected, popup);
      if (mounted.current) navigate(`/child/${childId}/practice/${practice.id}`);
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : '无法开始练习');
    } finally {
      if (mounted.current) setStarting(false);
    }
  }

  return (
    <section className="kd-bank-selection" aria-label={`${subject}选题练习`}>
      <div className="kd-title-row">
        <h3>选题练习</h3>
        <button type="button" className="kd-btn sun" onClick={() => void start()} disabled={!selected.length || starting}>
          {starting ? '正在开始…' : `练习已选题目（${selected.length}）`}
        </button>
      </div>
      {error && <p className="kd-error" role="alert">{error}</p>}
      {!items.length && !loading && !error && <p className="kd-hint">当前学科暂无可选题。</p>}
      {items.map((item) => {
        const checked = selected.includes(item.id);
        return (
          <label key={item.id} className="kd-bank-question">
            <input type="checkbox" checked={checked} disabled={starting || (!checked && selected.length >= 60)}
              onChange={() => setSelected((ids) => checked ? ids.filter((id) => id !== item.id) : [...ids, item.id])} />
            <span>
              <b>{item.q}</b>
              {!!(item.left?.length || item.options?.length) && <small>{(item.left?.length ? item.left : item.options)?.join(' · ')}</small>}
              <small>{[item.knowledge, item.unitName].filter(Boolean).join(' · ')}</small>
            </span>
          </label>
        );
      })}
      <div className="kd-btn-row">
        {loading ? <span role="status">正在加载题目…</span> : nextBefore !== null && (
          <button type="button" className="kd-btn soft" onClick={() => void load(nextBefore)}>加载更多</button>
        )}
        {error && !loading && <button type="button" className="kd-btn soft" onClick={() => { setSelected([]); void load(); }}>刷新题目</button>}
      </div>
    </section>
  );
}

function QuestionBank({ childId, subject, popup }: { childId: string; subject: string; popup: boolean }) {
  const navigate = useNavigate();
  const [bank, setBank] = useState<QuestionBankSummary>();
  const [topic, setTopic] = useState('');
  const [count, setCount] = useState(5);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    const poll = async () => {
      try {
        const next = await kidsApi.questionBank(childId, subject);
        if (!active) return;
        setBank(next);
      } catch (failure) {
        if (active) setError(failure instanceof Error ? failure.message : '题库暂时无法加载');
      }
    };
    setBank(undefined);
    setTopic('');
    setError('');
    void poll();
    return () => { active = false; mounted.current = false; };
  }, [childId, subject]);

  useEffect(() => {
    if (!bank?.updating || bank.subject !== subject) return;
    const timer = window.setInterval(() => {
      void kidsApi.questionBank(childId, subject).then((next) => {
        setBank((current) => current?.subject === subject ? next : current);
      }).catch(() => {});
    }, 3000);
    return () => window.clearInterval(timer);
  }, [bank?.updating, bank?.subject, childId, subject]);

  const run = async (mode: BankMode | 'expand') => {
    if (!bank || busy) return;
    setBusy(true);
    setError('');
    try {
      if (mode === 'expand') {
        const next = await kidsApi.expandQuestionBank(childId, subject);
        if (mounted.current) setBank(next);
      } else {
        const paper = await kidsApi.drawFromQuestionBank(childId, subject, {
          mode, count, topicId: mode === 'practice' ? topic || undefined : undefined, popup,
        });
        if (mounted.current) navigate(`/child/${childId}/practice/${paper.id}${mode === 'exam' ? '/paper' : ''}`);
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  if (!bank || bank.subject !== subject) return error ? <p className="kd-error">{error}</p> : <div className="kd-loading">正在加载题库…</div>;
  const available = topic ? bank.topics.find((item) => item.id === topic)?.active || 0 : bank.active;
  return (
    <section className="kd-qcard left">
      <h3>{bank.active} 道可练 · {bank.due} 道到期待复习</h3>
      <p className="kd-hint">
        每科可练题低于 {bank.minimum ?? 30} 道时自动补到 {bank.refillTarget ?? 60} 道。每周一 04:00 仍定时增量。
      </p>
      <p className="kd-hint">
        抽题比例为新学 30%、一错再错 40%、未练 20%、其他 10%。一类不足时由其他类补位。
        答对后移入待复习。答错则留在可练题库，记入错题本，抽中权重加 1。
      </p>
      {bank.categories && (
        <p className="kd-hint">
          新学 {bank.categories.new} · 一错再错 {bank.categories.repeated} · 未练 {bank.categories.untried} · 其他 {bank.categories.other}
        </p>
      )}
      <div className="kd-hint">
        {bank.expansion?.status === 'running' ? `正在扩充 ${bank.expansion.requested} 道题…` : bank.fillingMinimum ? `正在补齐到 ${bank.refillTarget ?? 60} 道…` : bank.updating ? '正在补充题库…' : `本周已更新 ${bank.updatedUnits}/${bank.unitCount} 个单元`}
        {bank.failedUnits > 0 && ` · ${bank.failedUnits} 个单元待重试`}
      </div>
      {error && <p className="kd-error" role="alert">{error}</p>}
      <div className="kd-btn-row">
        <button className="kd-btn sun" onClick={() => void run('expand')} disabled={busy || bank.updating || !bank.canExpand}>扩充题库 · {bank.expansionSize ?? 20} 道</button>
      </div>
      {bank.expansion && bank.expansion.status !== 'running' && (
        <p className="kd-hint" role="status">本次新增 {bank.expansion.added}/{bank.expansion.requested} 道
          {bank.expansion.status === 'partial' ? '，当前可用来源未能凑足新题。' : '，已加入可练题库。'}
        </p>
      )}
      {!bank.canExpand && <p className="kd-hint">先标记已学完或在学的单元，或上传学科资料。</p>}
      <BankQuestionSelection key={`${childId}/${subject}`}
        childId={childId} subject={subject} popup={popup} />
      <div className="kd-field">
        <label htmlFor="bank-topic">随机练习的知识点</label>
        <select id="bank-topic" className="kd-select" value={topic} onChange={(event) => setTopic(event.target.value)}>
          <option value="">全部知识点</option>
          {bank.topics.filter((item) => item.active > 0).map((item) => (
            <option key={item.id} value={item.id}>{item.name} · {item.unitName}（{item.active} 道）</option>
          ))}
        </select>
        <label htmlFor="bank-count">题量</label>
        <input id="bank-count" className="kd-input" type="number" min={1} max={60} value={count}
          onChange={(event) => setCount(Math.max(1, Math.min(60, Math.trunc(Number(event.target.value)) || 1)))} />
      </div>
      <div className="kd-btn-row">
        <button className="kd-btn sun" onClick={() => void run('practice')} disabled={busy || available < count}>随机练习</button>
        <button className="kd-btn soft" onClick={() => void run('exam')} disabled={busy || bank.active < count}>组一套试卷</button>
        <button className="kd-btn soft" onClick={() => void run('review')} disabled={busy || bank.due < count}>练到期题</button>
      </div>
      {!!bank.uploads?.length && (
        <details open={bank.uploads.some((item) => item.status === 'queued' || item.status === 'running') || undefined}>
          <summary>资料与拍照出题</summary>
          <ul>
            {bank.uploads.map((item) => (
              <li key={item.id}><b>{item.title}</b> · {item.added}/{item.target} 道
                {item.status === 'done' ? ' · 已完成' : item.error ? ` · ${item.error}` : ' · 正在生成'}</li>
            ))}
          </ul>
        </details>
      )}
      {bank.papers.length > 0 && (
        <details>
          <summary>已组试卷</summary>
          <ul>
            {bank.papers.map((paper) => (
              <li key={paper.id}><Link to={`/child/${childId}/practice/${paper.id}/paper`}>{paper.title}</Link></li>
            ))}
          </ul>
        </details>
      )}
      {bank.review.length > 0 && (
        <details>
          <summary>待复习列表 · {bank.review.length} 道</summary>
          <ul>
            {bank.review.map((item) => (
              <li key={item.id}>
                <b>{item.question}</b> · {item.knowledge} · {new Date(item.dueAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })} 复习
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

const PAPER_TYPES = { choice: '单选题', multi: '多选题', fill: '填空题', judge: '判断题', match: '连线题', short: '简答题' };

export function BankPaper() {
  const { childId = '', practiceId = '' } = useParams();
  const [paper, setPaper] = useState<PracticeData>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void kidsApi.practice(childId, practiceId).then((next) => {
      if (active) setPaper(next);
    }).catch((failure: Error) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [childId, practiceId]);
  const practicePath = `/child/${childId}/practice/${practiceId}`;
  if (error) return <p role="alert">{error}</p>;
  if (!paper) return <p>试卷加载中…</p>;
  if (paper.scope !== 'bank-exam') return <Link to={practicePath}>打开练习</Link>;
  return (
    <main className="kid-bank-paper">
      <style>{`
        .kid-bank-paper { max-width: 800px; margin: 32px auto; padding: 24px; background: #fff; color: #20242b; }
        .kid-bank-paper li { margin: 0 0 18px; break-inside: avoid; }
        .kid-bank-paper ul { margin: 4px 0; }
        .kid-bank-paper ul li { margin: 0; }
        .kid-paper-options { display: flex; gap: 20px; flex-wrap: wrap; margin: 8px 0; }
        @media print {
          body:has(.kid-bank-paper) { background: white !important; }
          .kid-bank-paper { margin: 0; padding: 0; }
          .kid-bank-paper nav { display: none; }
        }
      `}</style>
      <nav><Link to={practicePath}>在线作答</Link> <button onClick={() => window.print()}>打印 / 保存 PDF</button></nav>
      <h1>{paper.title}</h1>
      <p>姓名 __________　日期 __________　共 {paper.total} 题</p>
      <ol>
        {paper.questions.map((item, index) => (
          <li key={index}>
            <strong>{PAPER_TYPES[item.type]}</strong>　{item.q}
            {item.type === 'match' ? (
              <div className="kid-paper-options">
                <ul>{item.left?.map((value) => <li key={value}>{value}</li>)}</ul>
                <ul>{item.right?.map((value) => <li key={value}>{value}</li>)}</ul>
              </div>
            ) : item.options.length > 0 ? (
              <div className="kid-paper-options">{item.options.map((value, i) => <span key={value}>{String.fromCharCode(65 + i)}. {value.replace(/^[A-H][.、)）:：]\s*/i, '')}</span>)}</div>
            ) : <p>________________________________</p>}
          </li>
        ))}
      </ol>
    </main>
  );
}
