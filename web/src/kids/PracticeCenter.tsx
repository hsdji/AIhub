import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  kidsApi,
  type PracticeCenter as PracticeCenterData,
  type PracticeCenterSubject,
  type PracticeScope,
  type QuestionType,
  type UnitState,
} from './api';
import { KidsHead, Toast, useKidsBody } from './ui';
import { ApiError } from '../api';
import { readPracticePrefs, writePracticePref, readPopupPref, writePopupPref } from './prefs';

/** 每种范围给孩子/家长一句人话，别只写「now / weak」 */
const SCOPE_HINT: Record<PracticeScope, string> = {
  pages: '只从标了「学到哪儿」的页出题',
  now: '只练标记为「在学」的单元',
  weak: '根据掌握度和待订正错题补弱',
  mix: '已学完的单元出复习题，正在学的出新题',
  mistake: '用待订正错题的考点出同类变式',
  special: '多选单元，或填写指定知识点',
};

/** 单元小色块：一眼看出这一科学到哪儿、哪儿还虚 */
const DOT_CLASS: Record<UnitState, string> = {
  now: 'now',
  ok: 'on',
  weak: 'weak',
  doing: 'doing',
  todo: '',
};

/** 教材进度：家长标了「已学完」的 + 练到掌握的，两边都算学过 */
function learnedCount(subject: PracticeCenterSubject): number {
  return subject.units.filter((unit) => unit.done || unit.state === 'ok').length;
}

/** 手动题量统一夹到后端允许的范围里 */
function clampTo(range: { min: number; max: number }, value: number): number {
  return Math.min(range.max, Math.max(range.min, Math.round(value)));
}

export default function PracticeCenter() {
  useKidsBody();
  const { childId = '' } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const fromApp = searchParams.get('entry') === 'app';
  const [data, setData] = useState<PracticeCenterData | null>(null);
  const [subject, setSubject] = useState('');
  const selectedSubject = useRef('');
  const loadVersion = useRef(0);
  const [scope, setScope] = useState<PracticeScope>('now');
  const [sourceDocumentId, setSourceDocumentId] = useState('');
  const [partial, setPartial] = useState<{ id: string; total: number }>();
  const [sources, setSources] = useState<{ documentId: string; page?: number; unitId?: string }[]>([]);
  const sourceOption = (documentId: string, label: string, page?: number, unitId?: string) => {
    const matches = (entry: { documentId: string; page?: number; unitId?: string }) => entry.documentId === documentId && entry.page === page && entry.unitId === unitId;
    const selected = sources.some(matches);
    return <label key={unitId ?? page ?? documentId}>
      <input type="checkbox" checked={selected} onChange={() => {
        if (selected) setSources(sources.filter((entry) => !matches(entry)));
        else if (sources.length < 12) setSources([...sources, { documentId, page, unitId }]);
        else flash('最多选择 12 项资料');
      }} /> {label}
    </label>;
  };
  const [unitIds, setUnitIds] = useState<string[]>([]);
  const [focus, setFocus] = useState('');
  const [types, setTypes] = useState<QuestionType[]>([]);
  const [count, setCount] = useState(5);
  // 预设题量之外，家长也可以自己填：1~60 题
  const [customCount, setCustomCount] = useState(false);
  const [customText, setCustomText] = useState('');
  // 出题难度：1 基础 / 2 进阶 / 3 挑战，等级越高越难
  const [difficulty, setDifficulty] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [genError, setGenError] = useState('');
  const [savedNotice, setSavedNotice] = useState('');
  const [toast, setToast] = useState('');
  const prefs = readPracticePrefs();
  const [soundOn, setSoundOn] = useState(prefs.sound);
  const [autoNextOn, setAutoNextOn] = useState(prefs.autoNext);
  // 弹窗作答：数学、英语默认开，其他学科默认关；按学科记住上次的选择
  const [popupOn, setPopupOn] = useState(true);

  const flash = (text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(''), 2400);
  };

  const load = async (selectDefaultScope = true) => {
    const version = ++loadVersion.current;
    try {
      const next = await kidsApi.practiceCenter(childId);
      if (version !== loadVersion.current) return;
      setData(next);
      setSubject((prev) => (prev && next.subjects.some((item) => item.name === prev) ? prev : next.subjects[0]?.name || ''));
      // 标过「学到哪儿」的学科默认就按页出题，家长不用每次再选一遍
      if (selectDefaultScope) setScope((prev) => (!fromApp && prev === 'now' && (next.subjects[0]?.pages?.marked || 0) > 0 ? 'pages' : prev));
      // 题型默认跟后端保持一致：家长没动过就用「能自动判分的那三种」
      setTypes((prev) => (prev.length ? prev : next.options.types.filter((item) => item.default).map((item) => item.value)));
      setCount((prev) => (next.options.counts.some((item) => item.value === prev) ? prev : next.options.counts[0]?.value || 5));
      setDifficulty((prev) =>
        next.options.difficulties?.some((item) => item.value === prev) ? prev : next.options.difficultyDefault ?? 2,
      );
    } catch (err) {
      if (version === loadVersion.current) setError(err instanceof Error ? err.message : '练习中心打不开');
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [childId]);

  useEffect(() => {
    if (!data?.generationPending) return;
    const timer = window.setTimeout(() => void load(false), 2000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, childId]);

  // 换学科就切回这一科的弹窗偏好（数学/英语默认开，其余默认关）
  useEffect(() => {
    if (!subject) return;
    selectedSubject.current = subject;
    setPopupOn(readPopupPref(subject));
  }, [subject]);

  const current = useMemo(
    () => data?.subjects.find((item) => item.name === subject) || null,
    [data, subject],
  );

  const toggleType = (value: QuestionType) => {
    setTypes((prev) => (prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value]));
  };

  const generate = async () => {
    if (!current) {
      flash('先添加一个学科');
      return;
    }
    if (!types.length) {
      flash('至少选一种题型');
      return;
    }
    if (scope === 'pages' && current.pages.marked === 0) {
      flash('这一科还没标过「学到哪儿」，先去资料库翻源资料把学过的页标上');
      return;
    }
    const selected = current.units.filter((unit) => unitIds.includes(unit.id)).map((unit) => unit.id);
    if (scope === 'special' && !selected.length && !sources.length && !focus.trim()) {
      flash('请至少选一个单元，或填写要练的知识点');
      return;
    }
    const range = data?.options.custom || { min: 1, max: 60, default: 5 };
    let wanted = count;
    if (customCount) {
      const parsed = Number(customText.trim());
      if (!customText.trim() || !Number.isFinite(parsed)) {
        flash(`先填一下要做几题（${range.min}~${range.max}）`);
        return;
      }
      wanted = clampTo(range, parsed);
      setCount(wanted);
      setCustomText(String(wanted));
    }
    setBusy(true);
    setError('');
    setGenError('');
    setSavedNotice('');
    setPartial(undefined);
    try {
      const practice = await kidsApi.generatePractice(childId, {
        subject: current.name,
        scope,
        types,
        count: wanted,
        difficulty,
        popup: popupOn,
        ...(scope === 'special' ? { unitIds: selected, sources, knowledge: focus.trim() } : {}),
      });
      if (selectedSubject.current !== current.name) {
        await load(false);
        return;
      }
      if (practice.requestedTotal && practice.total < practice.requestedTotal) {
        setPartial(practice);
        setSavedNotice(`本次只出好了 ${practice.total}/${practice.requestedTotal} 道题，已保存到待完成练习。`);
        await load(false);
        return;
      }
      // 按页出题若跳过了识别不清的页，把这句提示带到练习页顶上，做完前都看得到
      navigate(`/child/${childId}/practice/${practice.id}`, {
        state: practice.pagesNote ? { pagesNote: practice.pagesNote } : undefined,
      });
    } catch (err) {
      if (selectedSubject.current !== current.name) {
        await load(false);
      } else if (err instanceof ApiError && err.status === 409 && err.message.includes('正在后台生成')) {
        await load(false);
      } else {
        setGenError(err instanceof Error ? err.message : '出题没成功，请再试一次');
      }
    } finally {
      setBusy(false);
    }
  };

  const togglePref = (key: 'sound' | 'autoNext') => {
    if (key === 'sound') {
      const next = !soundOn;
      setSoundOn(next);
      writePracticePref('sound', next);
    } else {
      const next = !autoNextOn;
      setAutoNextOn(next);
      writePracticePref('autoNext', next);
    }
  };

  if (error && !data) {
    return (
      <div className="kd-root">
        <div className="kd-phone-wrap">
          <div className="kd-phone">
            <div className="kd-phone-body">
              <KidsHead title="今日练习" onBack={() => navigate(`/child/${childId}`)} />
              <div className="kd-error">{error}</div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="kd-root">
        <div className="kd-loading">正在打开练习中心…</div>
      </div>
    );
  }

  const sourceDocument = current?.libraries?.flatMap((library) => library.documents)
    .find((doc) => doc.id === sourceDocumentId);
  if (sourceDocument) {
    return (
      <main className="kd-page">
        <button className="kd-btn" onClick={() => setSourceDocumentId('')}>完成并返回</button>
        <h2>{sourceDocument.title}</h2>
        {!!sourceDocument.units?.length && <h3>单元</h3>}
        <div className="kd-field">
          {sourceDocument.units?.map((unit) => sourceOption(sourceDocument.id, unit.name, undefined, unit.id))}
        </div>
        {!!sourceDocument.pages.length && <h3>已标注页面</h3>}
        <div className="kd-field">
          {sourceDocument.pages.map((page) => sourceOption(sourceDocument.id, `第 ${page} 页`, page))}
        </div>
        {toast && <div role="status">{toast}</div>}
      </main>
    );
  }

  const unfinished = (data.unfinishedPractices || []).filter((item) => item.subject === current?.name);
  const unfinishedIds = new Set(unfinished.map((item) => item.id));
  const recent = current?.recentPractices.filter((item) => !unfinishedIds.has(item.id)) || [];
  const practiceReady = data.capabilities.practiceReady;
  const customRange = data.options.custom || { min: 1, max: 60, default: 5 };
  const difficultyOptions = data.options.difficulties ?? [];
  const difficultyHint = difficultyOptions.find((item) => item.value === difficulty)?.hint || '';
  // 手动题量按每题约 1.6 分钟估个大概，和预设的写法对齐
  const minutes = customCount
    ? `约 ${Math.max(2, Math.round(count * 1.6))} 分钟`
    : data.options.counts.find((item) => item.value === count)?.minutes || '';

  return (
    <div className="kd-root">
      <div className="kd-phone-wrap">
        <div className="kd-phone">
          <div className="kd-phone-body">
            <KidsHead
              title="今日练习"
              onBack={() => navigate(`/child/${childId}`)}
              right={<span className="kd-chip">{`${data.child.name} · ${data.child.grade || '未填年级'}`}</span>}
            />

            {data.generationPending && data.generationSubject === subject ? (
              <div className="kd-notice" role="status">题目仍在生成，通过校验后会自动出现在待完成练习。</div>
            ) : savedNotice && <div className="kd-notice" role="status">{savedNotice}</div>}
            {!practiceReady && (
              <div className="kd-notice">
                出题要用「设置 · 模型配置」里的<b>出题与解析</b>这一行，现在还没配好，所以只能看进度、暂时不能出题。
                <Link to="/settings" style={{ marginLeft: 6 }}>
                  去配置
                </Link>
              </div>
            )}

            {error && <div className="kd-error">{error}</div>}

            <div className="kd-sec-title">练哪一科？</div>
            {data.subjects.length === 0 ? (
              <div className="kd-empty">
                还没有学科。到资料库里新建一个（名字随便写，「数学」「口算」都行），上传教材或直接出题都可以。
              </div>
            ) : (
              <div className="kd-subj-pick">
                {data.subjects.map((item) => (
                  <button
                    key={item.name}
                    className={`sp ${item.name === subject ? 'on' : ''}`}
                    onClick={() => {
                      if (item.name === subject) return;
                      selectedSubject.current = item.name;
                      setSubject(item.name);
                      setUnitIds([]);
                      setSources([]);
                      setPartial(undefined);
                      setFocus('');
                      setGenError('');
                      setSavedNotice('');
                      setScope(!fromApp && item.pages.marked > 0 ? 'pages' : 'now');
                      void load(false);
                    }}
                  >
                    <b>{item.name}</b>
                    <small>
                      {item.current ? `在学：${item.current.name}` : item.unitCount ? '还没标在学单元' : '还没有单元进度'}
                      {item.pages.marked > 0 ? ` · 已标 ${item.pages.marked} 页` : ''}
                      {item.unresolvedMistakes > 0 ? ` · ${item.unresolvedMistakes} 道待订正` : ''}
                    </small>
                    <span className="dots">
                      {(item.units.length ? item.units : []).slice(0, 12).map((unit) => (
                        <i key={unit.id} className={unit.done ? 'on' : DOT_CLASS[unit.state]} />
                      ))}
                    </span>
                  </button>
                ))}
                {subject && <Link className="sp add" to={`/child/${childId}/ask?mode=photo&subject=${encodeURIComponent(subject)}`}>拍照问问题</Link>}
                <Link className="sp add" to={`/child/${childId}/library`}>
                  <b>＋ 学科</b>
                  <small>在资料库里新建、改名或删除</small>
                </Link>
              </div>
            )}

            {current && (
              <>
                {unfinished.length > 0 && (
                  <section aria-labelledby="kd-unfinished-title">
                    <div className="kd-sec-title" id="kd-unfinished-title">待完成练习</div>
                    <div className="kd-unfinished-strip" key={current.name}>
                      {unfinished.map((item) => (
                        <button key={item.id} className="kd-pz-item" onClick={() => navigate(`/child/${childId}/practice/${item.id}`)}>
                          <b>{item.title}</b>
                          <small>还剩 {item.remaining} 道</small>
                          <em>继续做 →</em>
                        </button>
                      ))}
                    </div>
                  </section>
                )}
                <div className="kd-qcard left">
                  <div className="kd-q-num">当前在学</div>
                  <div className="kd-now-unit">{current.current ? current.current.name : '还没标出在学单元'}</div>
                  <div className="kd-bar">
                    <i style={{ width: `${current.unitCount ? Math.round((learnedCount(current) / current.unitCount) * 100) : 0}%` }} />
                  </div>
                  <div className="kd-now-meta">
                    {current.unitCount
                      ? `教材进度 ${learnedCount(current)} / ${current.unitCount} 课 · 已学完 ${current.doneCount} 课 · 平均掌握度 ${current.avgMastery}%`
                      : '这个学科还没有单元'}
                    {current.practiceCount > 0 ? ` · 一共练过 ${current.practiceCount} 组` : ''}
                    {current.pages.marked > 0
                      ? ` · 已标 ${current.pages.marked} 页（学完 ${current.pages.done} / 学习中 ${current.pages.now}）`
                      : ''}
                    {current.unresolvedMistakes > 0 ? ` · ${current.unresolvedMistakes} 道错题待订正` : ''}
                  </div>
                  <div className="kd-now-from">
                    进度来源：{current.sourceLabel || '还没识别过教材目录'}
                    {current.confirmed ? ' · 家长已确认' : ' · 未确认'}
                    <Link to={`/child/${childId}/units?subject=${encodeURIComponent(current.name)}`}>改单元</Link>
                  </div>
                </div>

                <Link className="kd-btn soft" to={`/child/${childId}/question-bank?subject=${encodeURIComponent(current.name)}`}>进入学科题库</Link>

                <div className="kd-sec-title">
                  出题范围 <span>选一种</span>
                </div>
                <div className="kd-range-pick">
                  {data.options.scopes.filter((item) => !fromApp || item.value !== 'pages').map((item) => {
                    const blocked =
                      (item.value === 'mistake' && current.unresolvedMistakes === 0) ||
                      (item.value === 'pages' && current.pages.marked === 0);
                    const hint =
                      item.value === 'pages'
                        ? current.pages.marked > 0
                          ? `已标 ${current.pages.done} 页学完 + ${current.pages.now} 页学习中${current.pages.low ? ` · ${current.pages.low} 页识别不清` : ''}`
                          : '还没标过，先到资料库「翻源资料」标页'
                        : SCOPE_HINT[item.value];
                    return (
                      <button
                        key={item.value}
                        className={`${scope === item.value ? 'on' : ''} ${blocked ? 'dim' : ''}`}
                        onClick={() =>
                          blocked
                            ? flash(
                                item.value === 'pages'
                                  ? '这一科还没标过「学到哪儿」：去资料库点材料卡片上的「翻源资料」，把学过的页标上'
                                  : `${item.label}：这个学科还没有待订正的错题`,
                              )
                            : setScope(item.value)
                        }
                      >
                        <b>{item.label}</b>
                        <small>{hint}</small>
                      </button>
                    );
                  })}
                </div>

                {scope === 'special' && (
                  <div className="kd-field">
                    <div className="kd-sec-title">专项练习 · {current.name}</div>
                    <div className="kd-sec-title">练习范围</div>
                    <div className="kd-chips">
                      {current.libraries ? current.libraries.map((library) => (
                        <section key={library.id}>
                          <strong>{library.name}</strong>
                          {!library.documents.length && <p>暂无可出题的资料</p>}
                          {library.documents.map((doc) => (
                            <div key={doc.id}>
                              {doc.pages.length || doc.units?.length ? (
                                <>
                                  <button type="button" onClick={() => setSourceDocumentId(doc.id)}>
                                    {doc.title} ›
                                  </button>
                                  {sources.some((entry) => entry.documentId === doc.id) && (
                                    <p>
                                      {[...(doc.units ?? []).filter((unit) => sources.some((entry) =>
                                        entry.documentId === doc.id && entry.unitId === unit.id)).map((unit) => unit.name),
                                      ...doc.pages.filter((page) => sources.some((entry) =>
                                        entry.documentId === doc.id && entry.page === page)).map((page) => `第 ${page} 页`)].join('、')}
                                    </p>
                                  )}
                                </>
                              ) : sourceOption(doc.id, doc.title)}
                            </div>
                          ))}
                        </section>
                      )) : current.units.map((unit) => (
                        <button
                          key={unit.id}
                          className={unitIds.includes(unit.id) ? 'on' : ''}
                          aria-pressed={unitIds.includes(unit.id)}
                          onClick={() => {
                            if (unitIds.includes(unit.id)) setUnitIds(unitIds.filter((id) => id !== unit.id));
                            else if (unitIds.length < 12) setUnitIds([...unitIds, unit.id]);
                            else flash('最多选 12 个单元');
                          }}
                        >
                          {unit.name}
                        </button>
                      ))}
                    </div>
                    <input
                      className="kd-input"
                      aria-label="指定知识点"
                      placeholder="补充知识点（可选）"
                      maxLength={30}
                      value={focus}
                      onChange={(event) => setFocus(event.target.value)}
                    />
                  </div>
                )}

                {scope === 'pages' && current.pages.marked > 0 && (
                  <div className="kd-page-scope">
                    <div>
                      <b>按页出题</b>：只从标了「学习中 / 已学完」的页里出，未学习的页不参与；单元名对得上时，答题结果照常回写掌握度。
                    </div>
                    {current.pages.low > 0 && (
                      <div className="warn">{current.pages.low} 页识别出的字太少，出题时会跳过（可以在源资料预览里确认）。</div>
                    )}
                    <Link to={`/child/${childId}/library${current.name ? `?subject=${encodeURIComponent(current.name)}` : ''}`}>
                      去资料库「翻源资料」调整页进度
                    </Link>
                  </div>
                )}

                <div className="kd-sec-title">
                  题型 <span>可多选，按勾选的种类分配</span>
                </div>
                <div className="kd-chips">
                  {data.options.types.map((item) => (
                    <button key={item.value} className={types.includes(item.value) ? 'on' : ''} onClick={() => toggleType(item.value)}>
                      {item.label}
                    </button>
                  ))}
                </div>

                {difficultyOptions.length > 0 && (
                  <>
                    <div className="kd-sec-title">
                      难度 <span>等级越高，难度越大</span>
                    </div>
                    <div className="kd-chips">
                      {difficultyOptions.map((item) => (
                        <button
                          key={item.value}
                          className={difficulty === item.value ? 'on' : ''}
                          onClick={() => setDifficulty(item.value)}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                    {difficultyHint && (
                      <p className="kd-hint" style={{ marginTop: 0 }}>
                        {difficultyHint}
                      </p>
                    )}
                  </>
                )}

                <div className="kd-sec-title">
                  题量 <span>也可以自己填</span>
                </div>
                <div className="kd-seg">
                  {data.options.counts.map((item) => (
                    <button
                      key={item.value}
                      className={!customCount && count === item.value ? 'on' : ''}
                      onClick={() => {
                        setCustomCount(false);
                        setCount(item.value);
                      }}
                    >
                      {item.value} 题
                      <small>{item.minutes}</small>
                    </button>
                  ))}
                  <button
                    className={customCount ? 'on' : ''}
                    onClick={() => {
                      setCustomCount(true);
                      if (!customText) setCustomText(String(count));
                    }}
                  >
                    自定义
                    <small>
                      {customRange.min}~{customRange.max} 题
                    </small>
                  </button>
                </div>
                {customCount && (
                  <div className="kd-custom-count">
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      aria-label="自定义题量"
                      placeholder={`${customRange.min}~${customRange.max}`}
                      value={customText}
                      onChange={(event) => {
                        const digits = event.target.value.replace(/[^\d]/g, '').slice(0, 2);
                        setCustomText(digits);
                        if (digits) setCount(clampTo(customRange, Number(digits)));
                      }}
                      onBlur={() => {
                        if (!customText) return;
                        const fixed = clampTo(customRange, Number(customText));
                        setCustomText(String(fixed));
                        setCount(fixed);
                      }}
                    />
                    <span>题</span>
                    <em>{minutes}</em>
                  </div>
                )}

                <div className="kd-switch-rows">
                  <div className="kd-switch-row">
                    <span>
                      <b>弹窗作答</b>
                      <small>题目和作答区放进弹窗；做题时也能随时切回页面</small>
                    </span>
                    <button
                      className={`kd-switch${popupOn ? ' on' : ''}`}
                      aria-label="弹窗作答开关"
                      onClick={() => {
                        const next = !popupOn;
                        setPopupOn(next);
                        writePopupPref(current?.name || subject, next);
                      }}
                    >
                      <i />
                    </button>
                  </div>
                  <div className="kd-switch-row">
                    <span>
                      <b>声音反馈</b>
                      <small>答对、答错都有提示音和语音</small>
                    </span>
                    <button
                      className={`kd-switch${soundOn ? ' on' : ''}`}
                      aria-label="声音反馈开关"
                      onClick={() => togglePref('sound')}
                    >
                      <i />
                    </button>
                  </div>
                  <div className="kd-switch-row">
                    <span>
                      <b>答对自动下一题</b>
                      <small>答对后约 2 秒自动跳到下一题</small>
                    </span>
                    <button
                      className={`kd-switch${autoNextOn ? ' on' : ''}`}
                      aria-label="答对自动下一题开关"
                      onClick={() => togglePref('autoNext')}
                    >
                      <i />
                    </button>
                  </div>
                </div>

                {scope === 'special' && (
                  <p className="kd-hint">
                    已选 {new Set(sources.map((source) => source.documentId)).size} 份资料 · {sources.length + unitIds.length} 个范围
                  </p>
                )}
                {partial && (
                  <button className="kd-btn" disabled={busy}
                    onClick={() => navigate(`/child/${childId}/practice/${partial.id}`)}>
                    先做这 {partial.total} 题
                  </button>
                )}
                <button className="kd-btn sun block" style={{ marginTop: 18 }} disabled={busy || !practiceReady} onClick={() => void generate()}>
                  {busy ? '正在出题…' : scope === 'special' ? '开始出题' : scope === 'pages' ? '按页进度出题' : '按进度出题'}
                </button>
                {minutes && <p className="kd-hint" style={{ marginTop: 8 }}>{minutes}就能做完</p>}
                {genError && (
                  <div className="kd-fail-card">
                    <b>出题没成功</b>
                    <p>{genError}</p>
                    <p>刚才的设置都还在，点一下再试。</p>
                    <button disabled={busy} onClick={() => void generate()}>
                      {busy ? '正在重新出题…' : '再试一次'}
                    </button>
                  </div>
                )}

                <div className="kd-kid-hint">
                  进度由两件事决定：<b>教材单元</b>（上传教材后认目录，你可以改；没有教材就按这个年级的常见学习顺序）+
                  <b>答题记录</b>（练习、听写、错题订正都记到对应单元）。
                  <br />
                  <b>一道错题都没有，也照样能出题。</b>
                  <br />
                  答错的题会进错题本，并把那一单元的掌握度拖低；简答要说思路，得家长判分。
                </div>

                {recent.length > 0 && (
                  <>
                    <div className="kd-sec-title">这一科最近练的</div>
                    <div className="kd-pz-list">
                      {recent.map((item) => (
                        <button key={item.id} className="kd-pz-item" onClick={() => navigate(`/child/${childId}/practice/${item.id}${item.scope === 'bank-exam' ? '/paper' : ''}`)}>
                          <span>
                            <b>{item.title || `${item.subject}练习`}</b>
                            <small>
                              {item.scopeLabel}
                              {item.difficultyLabel ? ` · ${item.difficultyLabel}` : ''} · {item.total} 题 · 对 {item.correct}
                              {item.skipped ? ` · 跳过 ${item.skipped}` : ''}
                              {item.finished ? '' : ' · 没做完'}
                            </small>
                          </span>
                          <em>{item.createdAt.slice(5, 10).replace('-', '/')}</em>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      <Toast text={toast} />
    </div>
  );
}
