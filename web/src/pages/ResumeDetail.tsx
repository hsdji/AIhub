import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  api,
  ApiError,
  type BossStatus,
  type JobRecommendation,
  type ResumeAnalysis,
  type ResumeDetail as ResumeDetailData,
  type ResumeMatch,
  type SuggestionState,
} from '../api';
import { Icon } from '../components/Icon';
import Markdown from '../components/Markdown';
import { cx, formatTime, resumeStatusLabel } from '../utils';

type TabKey = 'raw' | 'analysis' | 'improved' | 'match';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'raw', label: '原文' },
  { key: 'analysis', label: '分析建议' },
  { key: 'improved', label: '优化简历' },
  { key: 'match', label: '岗位匹配' },
];

export default function ResumeDetail() {
  const { id } = useParams();
  const [resume, setResume] = useState<ResumeDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [savingDraft,setSavingDraft]=useState(false);
  const [syncMessage,setSyncMessage]=useState('');
  const [tab, setTab] = useState<TabKey>('analysis');
  const [rawOpen, setRawOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [targetRole, setTargetRole] = useState('');
  const [marketText, setMarketText] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [improving, setImproving] = useState(false);
  const [matching, setMatching] = useState(false);
  const [copied, setCopied] = useState(false);
  const [jobTitle, setJobTitle] = useState('');
  const [jobDescription, setJobDescription] = useState('');
  const [states, setStates] = useState<Record<string, SuggestionState>>({});
  const [feedbackDraft, setFeedbackDraft] = useState<Record<string, string>>({});
  const [refining, setRefining] = useState<Record<string, boolean>>({});
  const [historyOpen, setHistoryOpen] = useState<Record<string, boolean>>({});
  const [pdfLoading, setPdfLoading] = useState(false);
  const [bossStatus, setBossStatus] = useState<BossStatus | null>(null);
  const [cookieDraft, setCookieDraft] = useState('');
  const [cookieEdit, setCookieEdit] = useState(false);
  const [savingCookie, setSavingCookie] = useState(false);
  const [jobKeyword, setJobKeyword] = useState('');
  const [jobCity, setJobCity] = useState('101010100');
  const [jobSalary, setJobSalary] = useState('');
  const [jobExperience, setJobExperience] = useState('');
  const [jobPages, setJobPages] = useState(2);
  const [jobRunning, setJobRunning] = useState(false);
  const [jobs, setJobs] = useState<JobRecommendation[]>([]);
  const jobLock = useRef(false);
  /** 防止连点重复发起分析 */
  const analyzeLock = useRef(false);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    setLoading(true);
    setError('');
    api
      .get<{ resume: ResumeDetailData }>(`/resumes/${id}`)
      .then((data) => {
        if (!alive) return;
        setResume(data.resume);
        setSelectedIds(data.resume.preferences?.suggestionIds ?? data.resume.adopted ?? []);
        setMarketText(data.resume.preferences?.market ?? data.resume.market ?? '');
        setTargetRole(data.resume.preferences?.targetRole??'');
        setJobDescription(data.resume.preferences?.jobDescription??data.resume.match?.jobDescription??'');
        setJobTitle(data.resume.preferences?.jobTitle??data.resume.match?.jobTitle ?? '');
        setStates(data.resume.suggestionStates ?? {});
      })
      .catch((err) => {
        if (alive) setError(err instanceof ApiError ? err.message : '加载简历失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [id]);

  useEffect(() => {
    if (!id) return;
    api
      .get<BossStatus>('/jobs/boss/status')
      .then((data) => setBossStatus(data))
      .catch(() => undefined);
    api
      .get<{ items: JobRecommendation[] }>(`/jobs?resumeId=${encodeURIComponent(id)}`)
      .then((data) => setJobs(data.items))
      .catch(() => undefined);
  }, [id]);

  const saveBossCookie = async () => {
    if (savingCookie || !cookieDraft.trim()) return;
    setSavingCookie(true);
    setError('');
    try {
      const data = await api.post<BossStatus>('/jobs/boss/cookie', { cookie: cookieDraft.trim() });
      setBossStatus(data);
      setCookieDraft('');
      setCookieEdit(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Cookie 保存失败');
    } finally {
      setSavingCookie(false);
    }
  };

  const runJobSearch = async () => {
    if (!resume || jobRunning || jobLock.current) return;
    if (!jobKeyword.trim()) {
      setError('请填写搜索关键词，例如 iOS 开发');
      return;
    }
    jobLock.current = true;
    setJobRunning(true);
    setError('');
    try {
      const data = await api.post<{ items: JobRecommendation[]; fetched: number }>('/jobs/search', {
        resumeId: resume.id,
        keyword: jobKeyword.trim(),
        city: jobCity,
        salary: jobSalary || undefined,
        experience: jobExperience || undefined,
        pages: jobPages,
      });
      setJobs(data.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '抓取岗位失败');
    } finally {
      jobLock.current = false;
      setJobRunning(false);
    }
  };

  const removeJob = async (jobId: string) => {
    try {
      await api.del(`/jobs/${jobId}`);
      setJobs((prev) => prev.filter((item) => item.id !== jobId));
    } catch {
      setError('删除失败');
    }
  };

  const analyze = async () => {
    if (!resume || analyzing || analyzeLock.current) return;
    analyzeLock.current = true;
    setAnalyzing(true);
    setError('');
    try {
      const data = await api.post<{
        analysis: ResumeAnalysis;
        status: ResumeDetailData['status'];
      }>(`/resumes/${resume.id}/analyze`, { market: marketText.trim() || undefined });
      setResume((prev) =>
        prev
          ? {
              ...prev,
              analysis: data.analysis,
              status: data.status,
              market: marketText.trim() || prev.market,
            }
          : prev,
      );
      const validIds = new Set(data.analysis.suggestions.map((item) => item.id));
      setSelectedIds((prev) => prev.filter((item) => validIds.has(item)));
      setStates({});
      await syncResume();
      setTab('analysis');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '分析失败，请稍后重试');
    } finally {
      setAnalyzing(false);
      analyzeLock.current = false;
    }
  };

  /** 对某条建议提交评价，让 AI 重写这一条 */
  const refine = async (suggestionId: string) => {
    if (!resume || refining[suggestionId]) return;
    const feedback = (feedbackDraft[suggestionId] ?? '').trim();
    if (feedback.length < 2) {
      setError('请先填写对这条建议的评价');
      return;
    }
    setRefining((prev) => ({ ...prev, [suggestionId]: true }));
    setError('');
    try {
      const data = await api.post<{ state: SuggestionState }>(
        `/resumes/${resume.id}/suggestions/${suggestionId}/refine`,
        { feedback },
      );
      setStates((prev) => ({ ...prev, [suggestionId]: data.state }));
      setFeedbackDraft((prev) => ({ ...prev, [suggestionId]: '' }));
      await syncResume();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '重新生成建议失败，请稍后重试');
    } finally {
      setRefining((prev) => ({ ...prev, [suggestionId]: false }));
    }
  };

  /** 下载服务端生成的 PDF */
  const downloadPdf = async () => {
    if (!resume || pdfLoading) return;
    if(navigator.userAgent.includes("AIHubNative")){window.location.assign(`/api/resumes/${resume.id}/export.pdf`);return;}
    setPdfLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/resumes/${resume.id}/export.pdf`, {
        credentials: 'include',
      });
      if (!res.ok) {
        const detail = await res
          .json()
          .then((body) => (body as { error?: string }).error)
          .catch(() => undefined);
        throw new Error(detail || 'PDF 生成失败');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${resume.title}.pdf`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF 生成失败，请稍后重试');
    } finally {
      setPdfLoading(false);
    }
  };

  const improve = async () => {
    if (!resume || improving) return;
    if (selectedIds.length === 0) {
      setError('请先勾选至少一条优化建议');
      return;
    }
    setImproving(true);
    setError('');
    try {
      const data = await api.post<{ improvedText: string }>(`/resumes/${resume.id}/improve`, {
        suggestionIds: selectedIds,
        targetRole: targetRole.trim() || undefined,
      });
      setResume((prev) =>
        prev
          ? {
              ...prev,
              improvedText: data.improvedText,
              adopted: Array.from(new Set([...(prev.adopted ?? []), ...selectedIds])),
            }
          : prev,
      );
      await syncResume();
      setTab('improved');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '生成优化简历失败，请稍后重试');
    } finally {
      setImproving(false);
    }
  };

  const runMatch = async () => {
    if (!resume || matching) return;
    if (!jobTitle.trim() || !jobDescription.trim()) {
      setError('请填写职位名称和招聘 JD');
      return;
    }
    setMatching(true);
    setError('');
    try {
      const data = await api.post<{ match: ResumeMatch }>(`/resumes/${resume.id}/match`, {
        jobTitle: jobTitle.trim(),
        jobDescription: jobDescription.trim(),
      });
      setResume((prev) => (prev ? { ...prev, match: data.match } : prev));
      await syncResume();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '匹配失败，请稍后重试');
    } finally {
      setMatching(false);
    }
  };

  const copyImproved = async () => {
    if (!resume?.improvedText) return;
    try {
      await navigator.clipboard.writeText(resume.improvedText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setError('复制失败，请手动选择文本');
    }
  };

  const syncResume = async (restore=false) => {
    if(!id)return;
    const {resume:next}=await api.get<{resume:ResumeDetailData}>(`/resumes/${id}`);
    setResume(next);setStates(next.suggestionStates??{});
    if(restore){setSelectedIds(next.preferences?.suggestionIds??next.adopted??[]);setMarketText(next.preferences?.market??next.market??'');setTargetRole(next.preferences?.targetRole??'');setJobTitle(next.preferences?.jobTitle??next.match?.jobTitle??'');setJobDescription(next.preferences?.jobDescription??next.match?.jobDescription??'');}
  };
  const saveDraft = async () => {
    if(!resume||savingDraft)return;setSavingDraft(true);setError('');setSyncMessage('');
    try{await api.post(`/resumes/${resume.id}/preferences`,{revision:resume.preferences?.revision??0,suggestionIds:selectedIds,market:marketText,targetRole,jobTitle,jobDescription});await syncResume(true);setSyncMessage('草稿与勾选项已保存，可在 App 刷新查看');}
    catch(err){setError(err instanceof Error?err.message:'保存失败，请重试');}finally{setSavingDraft(false);}
  };
  const toggleSuggestion = (suggestionId: string) => {
    setSelectedIds((prev) =>
      prev.includes(suggestionId)
        ? prev.filter((item) => item !== suggestionId)
        : [...prev, suggestionId],
    );
  };

  if (loading) {
    return (
      <div className="page">
        <div className="empty-hint">正在加载简历…</div>
      </div>
    );
  }

  if (!resume) {
    return (
      <div className="page">
        <Link to="/resume" className="back-link">
          ← 返回简历列表
        </Link>
        <div className="banner error">
          <Icon name="alert" size={16} />
          <span>{error || '简历不存在或已被删除'}</span>
        </div>
      </div>
    );
  }

  const analysis = resume.analysis;
  const suggestions = analysis?.suggestions ?? [];
  const allSelected =
    suggestions.length > 0 && suggestions.every((item) => selectedIds.includes(item.id));

  return (
    <div className="page resume-detail-page">
      <Link to="/resume" className="back-link">
        ← 返回简历列表
      </Link>

      <div className="page-head-actions"><button className="btn" disabled={savingDraft||analyzing||improving||matching} onClick={()=>void saveDraft()}>{savingDraft?'保存中…':'保存草稿与勾选'}</button><button className="btn ghost" disabled={savingDraft||analyzing||improving||matching} onClick={()=>void syncResume(true).catch(e=>setError(e.message))}>刷新服务器数据</button></div>
      {syncMessage&&<p role="status">{syncMessage}</p>}
      <header className="resume-detail-head">
        <div className="resume-detail-title">
          <h1>{resume.title}</h1>
          <div className="resume-detail-meta">
            <span className={cx('badge', resume.status)}>{resumeStatusLabel(resume.status)}</span>
            <span>{resume.fileName || '手动粘贴'}</span>
            <span>更新于 {formatTime(resume.updatedAt)}</span>
            {resume.market && <span>目标市场：{resume.market}</span>}
          </div>
        </div>
        {analysis && (
          <div className="head-score">
            综合评分 <b>{Math.round(analysis.score)}</b>
          </div>
        )}
      </header>

      {error && (
        <div className="banner error">
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </div>
      )}

      {resume.error && (
        <div className="banner warn">
          <Icon name="alert" size={16} />
          <span>解析提示：{resume.error}</span>
        </div>
      )}

      <div className="tabs" role="tablist">
        {TABS.map((item) => (
          <button
            key={item.key}
            role="tab"
            aria-selected={tab === item.key}
            className={cx('tab-btn', tab === item.key && 'active')}
            onClick={() => setTab(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'raw' && (
        <div className="tab-panel">
          <div className="resume-meta-line">
            <span>
              <Icon name="file" size={14} /> {resume.fileName || '手动粘贴'}
            </span>
            <span>{resume.sourceType === 'file' ? '文件上传' : '手动录入'}</span>
            <span>{resume.rawText.length} 字</span>
          </div>
          {resume.rawText ? (
            <>
              <div className={cx('raw-wrap', resume.rawText.length > 600 && !rawOpen && 'collapsed')}>
                <pre className="raw-text">{resume.rawText}</pre>
              </div>
              {resume.rawText.length > 600 && (
                <div>
                  <button className="btn small ghost" onClick={() => setRawOpen((v) => !v)}>
                    <Icon name="chevron" size={14} />
                    {rawOpen ? '收起原文' : '展开全文'}
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="empty-hint">暂无原文。</div>
          )}
        </div>
      )}

      {tab === 'analysis' && (
        <div className="tab-panel">
          {analysis ? (
            <>
              <div className="analysis-top">
                <ScoreRing score={analysis.score} />
                <div className="analysis-summary">
                  <div className="analysis-kicker">AI 综合评估</div>
                  <p>{analysis.summary}</p>
                  {analysis.keywords.length > 0 && (
                    <div className="tag-list">
                      {analysis.keywords.map((keyword) => (
                        <span className="tag-item" key={keyword}>
                          {keyword}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {analysis.marketInsights.length > 0 && (
                <section className="sub-panel">
                  <h4>当前市场需求</h4>
                  <ul className="plain-list">
                    {analysis.marketInsights.map((insight, i) => (
                      <li key={i}>{insight}</li>
                    ))}
                  </ul>
                </section>
              )}

              <div className="analysis-cols">
                <section className="sub-panel">
                  <h4>优势</h4>
                  {analysis.strengths.length ? (
                    <ul className="plain-list pos-list">
                      {analysis.strengths.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  ) : (
                    <div className="empty-hint">暂无</div>
                  )}
                </section>
                <section className="sub-panel">
                  <h4>不足</h4>
                  {analysis.weaknesses.length ? (
                    <ul className="plain-list neg-list">
                      {analysis.weaknesses.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  ) : (
                    <div className="empty-hint">暂无</div>
                  )}
                </section>
              </div>

              <section className="sub-panel">
                <div className="sub-panel-head">
                  <h4>
                    优化建议 · 已选 {selectedIds.length}/{suggestions.length}
                  </h4>
                  {suggestions.length > 0 && (
                    <button
                      className="link"
                      onClick={() =>
                        setSelectedIds(allSelected ? [] : suggestions.map((item) => item.id))
                      }
                    >
                      {allSelected ? '取消全选' : '全选'}
                    </button>
                  )}
                </div>
                <div className="suggestion-list">
                  {suggestions.map((item) => {
                    const state = states[item.id];
                    const current = state?.current ?? item;
                    const history = state?.history ?? [];
                    const open = Boolean(historyOpen[item.id]);
                    return (
                      <div
                        key={item.id}
                        className={cx(
                          'suggestion-card',
                          selectedIds.includes(item.id) && 'checked',
                        )}
                      >
                        <label className="suggestion-check">
                          <input
                            type="checkbox"
                            className="checkbox"
                            checked={selectedIds.includes(item.id)}
                            onChange={() => toggleSuggestion(item.id)}
                          />
                          <span className="suggestion-cat">{current.category}</span>
                        </label>
                        <div className="suggestion-main">
                          <div className="suggestion-head">
                            <span className="suggestion-title">{current.title}</span>
                            {selectedIds.includes(item.id) && (
                              <span className="suggestion-accepted">已采纳</span>
                            )}
                          </div>
                          <p className="suggestion-detail">{current.detail}</p>
                          {current.example && (
                            <pre className="suggestion-example">{current.example}</pre>
                          )}

                          {state && (
                            <div className="suggestion-feedback">
                              <span>你的评价：{state.feedback}</span>
                              {history.length > 0 && (
                                <button
                                  className="link"
                                  onClick={() =>
                                    setHistoryOpen((prev) => ({
                                      ...prev,
                                      [item.id]: !open,
                                    }))
                                  }
                                >
                                  {open ? '收起历史版本' : `历史版本 ${history.length}`}
                                </button>
                              )}
                            </div>
                          )}

                          {open && (
                            <div className="suggestion-history">
                              {history.map((entry, index) => (
                                <div className="history-item" key={`${entry.at}-${index}`}>
                                  <div className="history-meta">
                                    第 {index + 1} 版 · {formatTime(entry.at)}
                                  </div>
                                  <div className="history-body">
                                    {entry.suggestion.title}：{entry.suggestion.detail}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}

                          <div className="suggestion-refine">
                            <input
                              className="text-input"
                              placeholder="不满意？写下你的评价，AI 会针对这条再给一版"
                              value={feedbackDraft[item.id] ?? ''}
                              onChange={(e) =>
                                setFeedbackDraft((prev) => ({
                                  ...prev,
                                  [item.id]: e.target.value,
                                }))
                              }
                            />
                            <button
                              className="btn small ghost"
                              onClick={() => void refine(item.id)}
                              disabled={Boolean(refining[item.id])}
                            >
                              <Icon name="spark" size={14} />
                              {refining[item.id] ? '生成中…' : '评价并重新生成'}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  {suggestions.length === 0 && (
                    <div className="empty-hint">本次分析没有返回优化建议。</div>
                  )}
                </div>

                <div className="improve-bar">
                  <input
                    className="text-input"
                    placeholder="目标岗位（可选），例如：高级前端工程师"
                    value={targetRole}
                    onChange={(e) => setTargetRole(e.target.value)}
                  />
                  <button
                    className="btn primary"
                    onClick={() => void improve()}
                    disabled={improving}
                  >
                    <Icon name="spark" size={15} />
                    {improving ? '生成中…' : '采纳并生成优化简历'}
                  </button>
                </div>
              </section>
            </>
          ) : (
            <div className="empty-hint">
              还没有分析结果，填写目标市场后点击下面「重新分析」生成评分与建议。
            </div>
          )}

          <section className="sub-panel reanalyze-box">
            <div className="sub-panel-head">
              <h4>重新分析</h4>
              <span className="muted">可填写目标市场或岗位，帮助 AI 校准建议</span>
            </div>
            <textarea
              rows={3}
              className="reanalyze-input"
              placeholder="例如：国内一线城市 高级前端工程师，关注 React 与 AI 工程化"
              value={marketText}
              onChange={(e) => setMarketText(e.target.value)}
            />
            <div className="form-actions">
              <button className="btn primary" onClick={() => void analyze()} disabled={analyzing}>
                <Icon name="refresh" size={15} />
                {analyzing ? '分析中…' : '重新分析'}
              </button>
              {analyzing && <span className="muted">通常需要 10-60 秒，请勿重复点击。</span>}
            </div>
          </section>
        </div>
      )}

      {tab === 'improved' && (
        <div className="tab-panel">
          {resume.improvedText ? (
            <>
              <div className="improve-bar">
                <span className="muted">已采纳 {resume.adopted?.length ?? 0} 条建议</span>
                <div className="btn-row">
                  <button
                    className="btn small primary"
                    onClick={() => void downloadPdf()}
                    disabled={pdfLoading}
                  >
                    <Icon name="download" size={14} />
                    {pdfLoading ? '生成中…' : '下载 PDF'}
                  </button>
                  <button className="btn small ghost" onClick={() => void copyImproved()}>
                    <Icon name={copied ? 'check' : 'copy'} size={14} />
                    {copied ? '已复制' : '复制 Markdown'}
                  </button>
                  <a
                    className="btn small ghost"
                    href={`/api/resumes/${resume.id}/export`}
                    download={`${resume.title}.md`}
                  >
                    <Icon name="download" size={14} /> 下载 .md
                  </a>
                </div>
              </div>
              <div className="resume-preview-head">
                <h4>简历预览</h4>
                <span className="muted">A4 排版，下载 PDF 与预览一致</span>
              </div>
              <div className="resume-paper">
                <Markdown content={resume.improvedText} />
              </div>
            </>
          ) : (
            <div className="empty-hint">
              还没有优化后的简历，去「分析建议」勾选建议并生成。
            </div>
          )}
        </div>
      )}

      {tab === 'match' && (
        <div className="tab-panel">
          <section className="sub-panel">
            <div className="sub-panel-head">
              <h4>BOSS 直聘岗位推荐</h4>
              <span className="muted">抓取在招岗位，按你的简历逐条打分排序</span>
            </div>

            {!bossStatus?.hasCookie || cookieEdit ? (
              <div className="boss-cookie-box">
                <label className="field">
                  <span>BOSS 直聘 Cookie</span>
                  <textarea
                    rows={4}
                    value={cookieDraft}
                    onChange={(e) => setCookieDraft(e.target.value)}
                    placeholder="粘贴请求头里的 Cookie 整行（含 zp_at、__zp_stoken__ 等）…"
                  />
                </label>
                <div className="form-actions">
                  <button
                    className="btn primary"
                    onClick={() => void saveBossCookie()}
                    disabled={savingCookie || !cookieDraft.trim()}
                  >
                    {savingCookie ? '验证中…' : '保存并验证'}
                  </button>
                  {bossStatus?.hasCookie && (
                    <button className="btn ghost" onClick={() => setCookieEdit(false)}>
                      取消
                    </button>
                  )}
                </div>
                <p className="boss-hint">
                  获取方式：浏览器登录 zhipin.com → F12 → Network → 点开任意 zhipin.com 请求 → 复制 Request
                  Headers 里的 Cookie 整行。Cookie 一般 1 天左右失效，失效后重新粘贴即可。
                </p>
              </div>
            ) : (
              <div className="boss-cookie-bar">
                <span className="tag-item tag-ok">Cookie 已保存</span>
                <span className="muted">更新于 {formatTime(bossStatus.updatedAt)}</span>
                <button className="btn ghost small" onClick={() => { setCookieDraft(''); setCookieEdit(true); }}>
                  更换 Cookie
                </button>
              </div>
            )}

            <div className="job-search-form">
              <label className="field">
                <span>搜索关键词</span>
                <input
                  value={jobKeyword}
                  onChange={(e) => setJobKeyword(e.target.value)}
                  placeholder="例如：iOS 开发 / 前端工程师"
                />
              </label>
              <label className="field">
                <span>城市</span>
                <select value={jobCity} onChange={(e) => setJobCity(e.target.value)}>
                  {(bossStatus?.cities ?? [{ label: '北京', code: '101010100' }]).map((city) => (
                    <option key={city.code} value={city.code}>
                      {city.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>薪资</span>
                <select value={jobSalary} onChange={(e) => setJobSalary(e.target.value)}>
                  <option value="">不限</option>
                  <option value="10-20K">10-20K</option>
                  <option value="20-30K">20-30K</option>
                  <option value="30-50K">30-50K</option>
                  <option value="50K以上">50K 以上</option>
                </select>
              </label>
              <label className="field">
                <span>经验</span>
                <select value={jobExperience} onChange={(e) => setJobExperience(e.target.value)}>
                  <option value="">不限</option>
                  <option value="1-3年">1-3 年</option>
                  <option value="3-5年">3-5 年</option>
                  <option value="5-10年">5-10 年</option>
                </select>
              </label>
              <label className="field">
                <span>抓取页数</span>
                <select value={jobPages} onChange={(e) => setJobPages(Number(e.target.value))}>
                  <option value={1}>1 页（约 30 个）</option>
                  <option value={2}>2 页（约 60 个，取前 40）</option>
                  <option value={3}>3 页（约 90 个，取前 40）</option>
                </select>
              </label>
            </div>

            <div className="form-actions">
              <button
                className="btn primary"
                onClick={() => void runJobSearch()}
                disabled={jobRunning || !bossStatus?.hasCookie}
              >
                <Icon name="spark" size={15} />
                {jobRunning ? '抓取并匹配中…' : '抓取并匹配'}
              </button>
              {jobRunning && <span className="muted">正在抓取岗位并逐条评分，约需 1 分钟，请勿重复点击。</span>}
              {!bossStatus?.hasCookie && <span className="muted">请先保存 Cookie</span>}
            </div>
          </section>

          {jobs.length > 0 ? (
            <section className="sub-panel">
              <div className="sub-panel-head">
                <h4>推荐结果</h4>
                <span className="muted">
                  共 {jobs.length} 个岗位 · 按匹配度从高到低 · 关键词「{jobs[0].keyword}」
                </span>
              </div>
              <div className="job-cards">
                {jobs.map((job) => (
                  <JobCard key={job.id} job={job} onRemove={() => void removeJob(job.id)} />
                ))}
              </div>
            </section>
          ) : (
            <div className="empty-hint">
              保存 Cookie 后点击「抓取并匹配」，系统会从 BOSS 直聘抓取岗位，结合岗位描述与你的简历逐条打分排序。
            </div>
          )}

          <details className="manual-jd">
            <summary>手动粘贴单个 JD 做精细匹配</summary>
            <section className="sub-panel">
              <div className="match-form">
                <label className="field">
                  <span>职位名称</span>
                  <input
                    value={jobTitle}
                    onChange={(e) => setJobTitle(e.target.value)}
                    placeholder="例如：高级前端工程师"
                  />
                </label>
                <label className="field">
                  <span>招聘 JD</span>
                  <textarea
                    rows={8}
                    value={jobDescription}
                    onChange={(e) => setJobDescription(e.target.value)}
                    placeholder="粘贴岗位职责与任职要求…"
                  />
                </label>
              </div>
              <div className="form-actions">
                <button className="btn primary" onClick={() => void runMatch()} disabled={matching}>
                  <Icon name="spark" size={15} />
                  {matching ? '匹配中…' : '开始匹配'}
                </button>
                {matching && <span className="muted">正在分析岗位要求，请勿重复点击。</span>}
              </div>
            </section>
            {resume.match && <MatchResult match={resume.match} />}
          </details>
        </div>
      )}
    </div>
  );
}

function ScoreRing({ score }: { score: number }) {
  const size = 104;
  const stroke = 8;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const value = Math.max(0, Math.min(100, Math.round(score)));
  const color =
    value >= 80 ? 'var(--green)' : value >= 60 ? 'var(--accent)' : value >= 40 ? 'var(--amber)' : 'var(--red)';

  return (
    <div className="score-ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="rgba(148, 163, 184, 0.16)"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${(circumference * value) / 100} ${circumference}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <div className="score-ring-value">
        {value}
        <span>分</span>
      </div>
    </div>
  );
}

function JobCard({ job, onRemove }: { job: JobRecommendation; onRemove: () => void }) {
  const score = Math.max(0, Math.min(100, Math.round(job.score)));
  const color = score >= 80 ? 'var(--green)' : score >= 60 ? 'var(--accent)' : score >= 40 ? 'var(--amber)' : 'var(--red)';
  const meta = [job.companyIndustry, job.companyScale, job.companyStage].filter(Boolean).join(' · ');

  return (
    <article className="job-card">
      <div className="job-card-top">
        <div className="job-card-main">
          <div className="job-card-title">
            <strong>{job.title}</strong>
            <span className="job-salary">{job.salary || '面议'}</span>
          </div>
          <div className="job-card-company">{job.company}</div>
          <div className="job-card-meta">
            {job.location && <span>{job.location}</span>}
            {job.experience && <span>{job.experience}</span>}
            {job.degree && <span>{job.degree}</span>}
            {meta && <span>{meta}</span>}
            {job.hrActive && <span className="job-hr">HR {job.hrActive}</span>}
          </div>
        </div>
        <div className="job-score" style={{ color }}>
          {score}
          <span>分</span>
        </div>
      </div>

      <div className="job-score-bar">
        <span style={{ width: `${score}%`, background: color }} />
      </div>

      {job.reason && <p className="job-reason">{job.reason}</p>}

      {job.tags.length > 0 && (
        <div className="tag-list">
          {job.tags.map((tag) => (
            <span className="tag-item" key={tag}>
              {tag}
            </span>
          ))}
        </div>
      )}

      {(job.strengths.length > 0 || job.gaps.length > 0) && (
        <div className="job-diff">
          {job.strengths.length > 0 && (
            <div>
              <h5>匹配点</h5>
              <ul className="plain-list pos-list">
                {job.strengths.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          {job.gaps.length > 0 && (
            <div>
              <h5>缺口</h5>
              <ul className="plain-list gap-list">
                {job.gaps.map((item, i) => (
                  <li key={i}>{item}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <div className="job-card-actions">
        {job.url && (
          <a className="btn ghost small" href={job.url} target="_blank" rel="noreferrer">
            查看岗位详情
          </a>
        )}
        <button className="btn ghost small" onClick={onRemove}>
          移除
        </button>
      </div>
    </article>
  );
}

function MatchResult({ match }: { match: ResumeMatch }) {
  const score = Math.max(0, Math.min(100, Math.round(match.score)));
  const color =
    score >= 75 ? 'var(--green)' : score >= 50 ? 'var(--amber)' : 'var(--red)';

  return (
    <section className="sub-panel match-result">
      <div className="sub-panel-head">
        <h4>匹配结果</h4>
        <span className="muted">职位：{match.jobTitle}</span>
      </div>

      <div className="match-score-row">
        <div className="match-percent" style={{ color }}>
          {score}
          <span>%</span>
        </div>
        <div className="match-bar">
          <span style={{ width: `${score}%`, background: color }} />
        </div>
      </div>

      {match.verdict && <p className="match-verdict">{match.verdict}</p>}

      {match.keywords.length > 0 && (
        <div className="tag-list">
          {match.keywords.map((keyword) => (
            <span className="tag-item" key={keyword}>
              {keyword}
            </span>
          ))}
        </div>
      )}

      <div className="analysis-cols">
        <div>
          <h5>符合点</h5>
          {match.matched.length ? (
            <ul className="plain-list pos-list">
              {match.matched.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          ) : (
            <div className="empty-hint">暂无</div>
          )}
        </div>
        <div>
          <h5>差距</h5>
          {match.gaps.length ? (
            <ul className="plain-list neg-list">
              {match.gaps.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          ) : (
            <div className="empty-hint">暂无</div>
          )}
        </div>
      </div>

      {match.advice.length > 0 && (
        <div>
          <h5>建议</h5>
          <ol className="plain-list">
            {match.advice.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
