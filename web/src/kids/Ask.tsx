import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ANIM_LABEL,
  askTutor,
  kidsApi,
  type AnimSpec,
  type ChildSummary,
  type TutorSessionSummary,
  type PhotoClassification,
  type TutorSource,
} from './api';
import AskAnim from './AskAnim';
import { playMathSpeech } from './mathSpeech';
import { KidsHead, Sheet, Toast, useKidsBody } from './ui';

function ExplanationSpeech({ text }: { text: string }) {
  const stop = useRef<(() => void) | null>(null);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => () => stop.current?.(), [text]);

  return (
    <div className="kd-explanation-audio">
      <button type="button" className="kd-btn small soft" onClick={() => {
        if (playing) { stop.current?.(); return; }
        setError(false);
        setPlaying(true);
        stop.current = playMathSpeech(text, () => setPlaying(false), () => {
          setPlaying(false);
          setError(true);
        });
      }}>{playing ? '停止朗读' : '听讲解'}</button>
      {error && <small role="status">当前设备无法朗读，请检查系统语音设置。</small>}
    </div>
  );
}

type ChatItem =
  | { kind: 'user'; id: string; text: string; ocrText?: string; imageId?: string }
  | {
      kind: 'assistant';
      id: string;
      text: string;
      sources: TutorSource[];
      streaming?: boolean;
      /** 这一条讲解对应的动画（后端识别），没有就不显示按钮 */
      anim?: AnimSpec | null;
      /** 服务器上的消息 id，看动画时回传记观看 */
      serverId?: string;
    }
  | { kind: 'notice'; id: string; text: string };

const QUICK_ASKS = ['是加法', '是减法', '我不确定', '再讲详细一点'];

function useSpeechInput(onText: (text: string) => void) {
  const [supported] = useState(() => {
    if (typeof window === 'undefined') return false;
    const w = window as unknown as Record<string, unknown>;
    return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
  });
  const [listening, setListening] = useState(false);
  const recRef = useRef<{ stop: () => void } | null>(null);

  const start = () => {
    const w = window as unknown as Record<string, unknown>;
    const Ctor = (w.SpeechRecognition || w.webkitSpeechRecognition) as
      | (new () => {
          lang: string;
          interimResults: boolean;
          maxAlternatives: number;
          onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
          onend: () => void;
          onerror: () => void;
          start: () => void;
          stop: () => void;
        })
      | undefined;
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = 'zh-CN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      const text = Array.from(event.results)
        .map((result) => result[0]?.transcript || '')
        .join('');
      if (text.trim()) onText(text.trim());
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  };

  const stop = () => {
    recRef.current?.stop();
    setListening(false);
  };

  return { supported, listening, start, stop };
}

function citeText(sources: TutorSource[]): string {
  const seen = new Set<string>();
  const titles: string[] = [];
  sources.forEach((source) => {
    if (!source.docTitle || seen.has(source.docTitle)) return;
    seen.add(source.docTitle);
    titles.push(`《${source.docTitle}》`);
  });
  return titles.slice(0, 3).join('、');
}

export default function Ask() {
  useKidsBody();
  const { childId = '' } = useParams();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const photoMode = params.get('mode') === 'photo';
  const initialSubject = params.get('subject') || '';

  const [child, setChild] = useState<ChildSummary | null>(null);
  const [subjects, setSubjects] = useState<string[]>([]);
  const [subject, setSubject] = useState('');
  const [subjectOpen, setSubjectOpen] = useState(false);

  const [items, setItems] = useState<ChatItem[]>([]);
  const [sessionId, setSessionId] = useState('');

  const [ocrText, setOcrText] = useState('');
  const [imageId, setImageId] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrWarning, setOcrWarning] = useState('');
  const [question, setQuestion] = useState('');
  const [compose, setCompose] = useState('');

  const [sending, setSending] = useState(false);
  const [waitingForTeacher, setWaitingForTeacher] = useState(false);
  const [photoFeedback, setPhotoFeedback] = useState('');
  const [askFeedback, setAskFeedback] = useState('');
  const [animOpen, setAnimOpen] = useState<{ spec: AnimSpec; messageId?: string } | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [sessions, setSessions] = useState<TutorSessionSummary[] | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [classification, setClassification] = useState<PhotoClassification | null>(null);
  const [bankSubject, setBankSubject] = useState('');
  const [newSubject, setNewSubject] = useState('');
  const [creatingBank, setCreatingBank] = useState(false);
  const [bankText, setBankText] = useState('');
  const [bankSaving, setBankSaving] = useState(false);
  const [historySwipe, setHistorySwipe] = useState<string | null>(null);
  const historyTouch = useRef<{ x: number; y: number } | null>(null);
  const [markOpen, setMarkOpen] = useState(false);
  const [markForm, setMarkForm] = useState({ question: '', knowledge: '', reason: '' });
  const [markSaving, setMarkSaving] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const galleryRef = useRef<HTMLInputElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const flash = (text: string) => {
    setToast(text);
    window.setTimeout(() => setToast(''), 2200);
  };

  useEffect(() => {
    kidsApi
      .children()
      .then((data) => {
        const found = data.items.find((item) => item.id === childId) || null;
        if (!found) {
          navigate('/', { replace: true });
          return;
        }
        setChild(found);
        if (!subject && (found.subjectCount === 1 || initialSubject)) {
          // 只有一个学科时直接选中，少一次点击
          kidsApi
            .library(childId)
            .then((lib) => {
              setSubjects(lib.subjects.map((item) => item.subject));
              if (lib.subjects.some((item) => item.subject === initialSubject)) setSubject(initialSubject);
              else if (lib.subjects.length === 1) setSubject(lib.subjects[0].subject);
            })
            .catch(() => undefined);
        } else {
          kidsApi
            .library(childId)
            .then((lib) => setSubjects(lib.subjects.map((item) => item.subject)))
            .catch(() => undefined);
        }
      })
      .catch(() => navigate('/', { replace: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [childId]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [items]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const speech = useSpeechInput((text) =>
    setQuestion((prev) => (prev ? `${prev} ${text}` : text)),
  );

  const openHistory = async () => {
    setHistoryOpen(true);
    setHistorySwipe(null);
    setSessions(null);
    try {
      const data = await kidsApi.sessions(childId, photoMode);
      setSessions(data.items);
    } catch (err) {
      setSessions([]);
      flash(err instanceof Error ? err.message : '加载讲题记录失败');
    }
  };

  const loadSession = async (id: string) => {
    try {
      const data = await kidsApi.session(childId, id);
      setAnimOpen(null);
      setSessionId(id);
      setSubject(data.session.subject);
      setClassification(data.messages.some((message) => message.imageId) ? data.session.photoClassification ?? null : null);
      setBankSubject('');
      setNewSubject('');
      setCreatingBank(false);
      setBankText('');
      setItems(
        data.messages.map((message) =>
          message.role === 'user'
            ? { kind: 'user', id: message.id, text: message.content, ocrText: message.ocrText, imageId: message.imageId }
            : {
                kind: 'assistant',
                id: message.id,
                text: message.content,
                sources: message.sources,
                anim: message.anim ?? null,
                serverId: message.id,
              },
        ),
      );
      setHistoryOpen(false);
    } catch (err) {
      flash(err instanceof Error ? err.message : '打开讲题记录失败');
    }
  };

  const removeSession = async (id: string) => {
    try {
      await kidsApi.deleteSession(childId, id);
      setHistorySwipe(null);
      setSessions((prev) => (prev ? prev.filter((item) => item.id !== id) : prev));
      if (id === sessionId) {
        setSessionId('');
        setItems([]);
      }
    } catch (err) {
      flash(err instanceof Error ? err.message : '删除失败');
    }
  };

  const pickPhoto = async (file: File) => {
    if (!file) return;
    setOcrBusy(true);
    setOcrWarning('');
    setPhotoFeedback('');
    setImageId('');
    setImageUrl('');
    try {
      const form = new FormData();
      form.append('file', file);
      const data = await kidsApi.ocr(form, childId);
      if (!data.image?.id) throw new Error('服务未返回照片记录，请重新上传');
      setImageId(data.image.id);
      setImageUrl(data.image?.url || '');
      setOcrText(data.text || '');
      if (data.warning) setOcrWarning(data.warning);
      setPhotoFeedback('照片上传成功，可以问 AI 老师了');
    } catch (err) {
      setOcrWarning(`照片上传失败：${err instanceof Error ? err.message : '请重新上传'}`);
    } finally {
      setOcrBusy(false);
    }
  };

  const runAsk = async (text: string, extra?: { ocrText?: string; imageId?: string }) => {
    if (sending) return;
    const asked = text.trim();
    if (!asked) return;
    setError('');
    setAskFeedback('');
    const photoAsk = Boolean(extra?.imageId);
    if (photoAsk) {
      setWaitingForTeacher(true);
      setClassification(null);
      setBankSubject('');
      setNewSubject('');
      setCreatingBank(false);
      setBankText('');
    }
    const userItem: ChatItem = {
      kind: 'user',
      id: `u-${Date.now()}`,
      text: asked,
      ocrText: extra?.ocrText,
      imageId: extra?.imageId,
    };
    const aiId = `a-${Date.now()}`;
    setItems((prev) => [
      ...prev,
      userItem,
      { kind: 'assistant', id: aiId, text: '', sources: [], streaming: true },
    ]);
    setSending(true);
    const controller = new AbortController();
    abortRef.current = controller;
    const patch = (updater: (item: Extract<ChatItem, { kind: 'assistant' }>) => Extract<ChatItem, { kind: 'assistant' }>) =>
      setItems((prev) =>
        prev.map((item) => (item.kind === 'assistant' && item.id === aiId ? updater(item) : item)),
      );
    let hasAnswer = false;
    let finished = false;
    let reportedError = false;
    try {
      for await (const evt of askTutor(
        childId,
        {
          sessionId: sessionId || undefined,
          subject: extra?.imageId ? undefined : subject || undefined,
          question: asked,
          ocrText: extra?.ocrText,
          imageId: extra?.imageId,
          photoBank: photoMode && Boolean(extra?.imageId),
        },
        controller.signal,
      )) {
        if (evt.type === 'meta') {
          setSessionId(evt.sessionId);
          if (evt.photoBankQueued) setItems((prev) => [...prev, { kind: 'notice', id: `photo-${evt.userMessageId}`, text: `已开始为${subject}题库生成 10 道同类题` }]);
          patch((item) => ({ ...item, serverId: evt.assistantId, anim: evt.anim ?? null }));
        } else if (evt.type === 'sources') {
          patch((item) => ({ ...item, sources: evt.sources }));
        } else if (evt.type === 'delta') {
          if (evt.content.trim()) {
            hasAnswer = true;
            if (photoAsk) setWaitingForTeacher(false);
          }
          patch((item) => ({ ...item, text: item.text + evt.content }));
        } else if (evt.type === 'notice') {
          setItems((prev) => [...prev, { kind: 'notice', id: `n-${Date.now()}`, text: evt.message }]);
        } else if (evt.type === 'photo_classification') {
          setClassification(evt);
        } else if (evt.type === 'error') {
          reportedError = true;
          setWaitingForTeacher(false);
          setError(photoAsk ? `讲题失败：${evt.message}` : evt.message);
        } else if (evt.type === 'done') {
          finished = !evt.aborted;
          setSessionId(evt.sessionId);
          patch((item) => ({
            ...item,
            serverId: item.serverId || evt.assistantId,
            streaming: false,
            ...(item.text.trim() || item.sources.length ? {} : { text: '这次没有讲出内容，再问一次试试。' }),
          }));
        }
      }
      if (photoAsk && !reportedError && !controller.signal.aborted) {
        if (hasAnswer && finished) setAskFeedback('讲题完成');
        else setError('讲题失败：AI 老师暂未返回完整讲解，可重新提问');
      }
    } catch (err) {
      if (!controller.signal.aborted && !reportedError) {
        const detail = err instanceof Error ? err.message : '请稍后再试';
        setError(photoAsk ? `讲题失败：${detail}` : detail);
      }
      patch((item) => ({ ...item, streaming: false }));
    } finally {
      abortRef.current = null;
      setWaitingForTeacher(false);
      if (photoAsk && controller.signal.aborted) setAskFeedback('已停止等待，可重新提问');
      setSending(false);
      setItems((prev) =>
        prev.map((item) =>
          item.kind === 'assistant' && item.streaming ? { ...item, streaming: false } : item,
        ),
      );
    }
  };

  const retryAnim = () => {
    if (!animOpen || !sessionId) return;
    const messageId = animOpen.messageId;
    void kidsApi
      .session(childId, sessionId)
      .then((data) => {
        const found = messageId ? data.messages.find((m) => m.id === messageId) : undefined;
        if (found?.anim) setAnimOpen({ spec: found.anim, messageId: found.id });
        else setAnimOpen(null);
      })
      .catch(() => undefined);
  };

  const sendFromIntro = () => {
    if (photoMode && !imageId) {
      flash('请先拍照或选择题目照片');
      return;
    }
    const asked = question.trim() || (imageId ? '请讲解这道题并给出最终答案' : '');
    if (!asked) {
      flash('先拍一张题，或者说说哪里不会');
      return;
    }
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    void runAsk(asked, { imageId: imageId || undefined });
    setQuestion('');
    setOcrText('');
    setImageId('');
    setImageUrl('');
    setOcrWarning('');
  };

  async function savePhotoBank() {
    const name = (creatingBank ? newSubject : bankSubject).trim();
    if (!sessionId || !name || bankSaving || (classification && !classification.hasTranscript && !bankText.trim())) return;
    setBankSaving(true);
    try {
      const result = await kidsApi.addPhotoToBank(childId, sessionId, { subject: name, create: creatingBank, text: bankText.trim() || undefined });
      setClassification(result);
      if (creatingBank) setSubjects((current) => current.includes(result.bankSubject) ? current : [...current, result.bankSubject]);
    } catch (failure) {
      flash(failure instanceof Error ? failure.message : '加入题库失败');
    } finally {
      setBankSaving(false);
    }
  }

  const sendCompose = () => {
    const text = compose.trim();
    if (!text) return;
    setCompose('');
    void runAsk(text);
  };

  const stop = () => {
    abortRef.current?.abort();
  };

  const openMark = (item: Extract<ChatItem, { kind: 'user' }>) => {
    setMarkForm({ question: (item.ocrText || item.text).trim(), knowledge: '', reason: '' });
    setMarkOpen(true);
  };

  const saveMark = async () => {
    if (!markForm.question.trim()) return;
    setMarkSaving(true);
    try {
      await kidsApi.addMistake(childId, {
        subject,
        question: markForm.question.trim(),
        knowledge: markForm.knowledge.trim(),
        reason: markForm.reason.trim(),
        source: 'tutor',
      });
      setMarkOpen(false);
      flash('已记入错题本');
    } catch (err) {
      flash(err instanceof Error ? err.message : '记入错题本失败');
    } finally {
      setMarkSaving(false);
    }
  };

  const startNew = () => {
    if (sending) abortRef.current?.abort();
    setAnimOpen(null);
    setItems([]);
    setSessionId('');
    setAskFeedback('');
    setPhotoFeedback('');
    setOcrWarning('');
    setError('');
    setOcrText('');
    setImageId('');
    setImageUrl('');
    setQuestion('');
  };

  const chatMode = items.length > 0;
  const subjectLabel = subject || '全部学科';

  if (!child) {
    return (
      <div className="kd-root">
        <div className="kd-loading">正在打开…</div>
      </div>
    );
  }

  return (
    <div className="kd-root">
      <div className="kd-phone-wrap">
        <div className="kd-phone" onClick={(event) => {
          const target = event.target;
          const focused = document.activeElement;
          if (target instanceof HTMLElement && !target.closest('input, textarea, select, button, a, label, [contenteditable], [role="button"]')
              && (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement)) focused.blur();
        }}>
          <KidsHead
            title={photoMode ? '拍照问问题' : '问作业'}
            onBack={() => (chatMode ? startNew() : navigate(`/child/${child.id}`))}
            right={
              <button className="kd-chip" onClick={() => setSubjectOpen(true)}>
                {child.grade || '小学'} · {subjectLabel}
              </button>
            }
          />
          <div className="kd-phone-body" ref={scrollRef}>
            {!chatMode && (
              <>
                <div className="kd-ask-intro">
                  <button className="kd-photo-drop" onClick={() => fileRef.current?.click()} disabled={ocrBusy}>
                    <span style={{ fontSize: 30 }}>📷</span>
                    {ocrBusy ? '正在上传照片…' : '把不会的题拍给我'}
                    <span>{photoMode ? '直接看图讲解，自动识别学科' : '对准题目，拍清楚就好'}</span>
                  </button>
                  {photoMode && <>
                    <button className="kd-btn soft" disabled={ocrBusy} onClick={() => galleryRef.current?.click()}>从相册选照片</button>
                    <input ref={galleryRef} type="file" accept="image/*" hidden onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      if (file) void pickPhoto(file);
                    }} />
                  </>}
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    hidden
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void pickPhoto(file);
                    }}
                  />

                  {(imageUrl || ocrText) && (
                    <div className="kd-photo-preview">
                      {imageUrl && <img src={imageUrl} alt="上传的题目" />}
                      <button
                        onClick={() => {
                          setImageId('');
                          setImageUrl('');
                          setOcrText('');
                          setOcrWarning('');
                          setPhotoFeedback('');
                        }}
                      >
                        重新拍
                      </button>
                    </div>
                  )}
                  {photoFeedback && <div className="kd-notice" role="status">{photoFeedback}</div>}
                  {ocrWarning && <div className="kd-error" role="alert">{ocrWarning}</div>}

                  <div className="kd-voice-row">
                    <button
                      className={`kd-mic ${speech.listening ? 'listening' : ''}`}
                      onClick={() => (speech.listening ? speech.stop() : speech.start())}
                      disabled={!speech.supported || ocrBusy}
                      title={speech.supported ? '点一下开始说话，再点一下结束' : '当前浏览器不支持语音输入，可以直接打字'}
                    >
                      🎙️
                    </button>
                    <div>
                      <b>{speech.listening ? '正在听…' : '按一下说话'}</b>
                      <small>
                        {speech.supported ? '也可以直接说：这道题我不会' : '当前浏览器不支持语音，可以直接打字'}
                      </small>
                    </div>
                  </div>

                  <div className="kd-ask-input">
                    <textarea
                      className="kd-textarea"
                      value={question}
                      placeholder="哪里不会？比如：为什么要进位？"
                      onChange={(e) => setQuestion(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) sendFromIntro();
                      }}
                    />
                    <div className="kd-ask-send">
                      <button className="kd-btn sun" disabled={ocrBusy} onClick={sendFromIntro}>
                        问 AI 老师
                      </button>
                    </div>
                  </div>
                </div>

                <button className="kd-session-item" style={{ marginTop: 14 }} onClick={() => void openHistory()}>
                  <span style={{ fontSize: 18 }}>🗂️</span>
                  <span className="body">
                    <b>讲题记录</b>
                    <small>看看之前讲过的题</small>
                  </span>
                  <span style={{ color: '#b9a88c' }}>›</span>
                </button>
              </>
            )}

            {chatMode && (
              <div className="kd-chat" style={{ paddingTop: 4 }}>
                {askFeedback && <div className="kd-notice" role="status">{askFeedback}</div>}
                {photoMode && classification && (
                  <section className="kd-notice" aria-label="拍照题库">
                    {classification.bankSubject ? <p>已提交到「{classification.bankSubject}」题库生成同类题。</p> : (
                      <>
                        <p>{classification.detectedSubject ? `识别学科：${classification.detectedSubject}。可选择题库保存。` : '未识别出学科，可手动选择题库。'}</p>
                        {creatingBank ? (
                          <input aria-label="新学科名称" className="kd-input" value={newSubject} maxLength={20}
                            onChange={(event) => setNewSubject(event.target.value)} placeholder="新学科名称" />
                        ) : (
                          <select aria-label="选择题库" className="kd-select" value={bankSubject} onChange={(event) => setBankSubject(event.target.value)}>
                            <option value="">选择题库</option>
                            {subjects.map((name) => <option key={name} value={name}>{name}</option>)}
                          </select>
                        )}
                        <button className="kd-btn soft" type="button" onClick={() => {
                          if (!creatingBank && classification.detectedSubject) setNewSubject(classification.detectedSubject);
                          setCreatingBank(!creatingBank);
                        }}>{creatingBank ? '选择已有学科' : '新建学科'}</button>
                        {!classification.hasTranscript && <textarea aria-label="原题文字" className="kd-textarea" value={bankText}
                          onChange={(event) => setBankText(event.target.value)} maxLength={4000} placeholder="补充原题文字后加入题库" />}
                        <button type="button" className="kd-btn sun" disabled={bankSaving || !(creatingBank ? newSubject : bankSubject).trim()
                          || (!classification.hasTranscript && !bankText.trim())} onClick={() => void savePhotoBank()}>
                          {bankSaving ? '正在加入…' : '加入题库'}
                        </button>
                      </>
                    )}
                  </section>
                )}
                {items.map((item) => {
                  if (item.kind === 'notice') {
                    return (
                      <div className="kd-notice" key={item.id}>
                        {item.text}
                      </div>
                    );
                  }
                  if (item.kind === 'user') {
                    return (
                      <div className="kd-bubble kid" key={item.id}>
                        {item.text}
                        {item.imageId && (
                          <a className="kd-btn small soft" href={`/api/chat/images/${encodeURIComponent(item.imageId)}`} target="_blank" rel="noopener noreferrer">
                            查看原题照片
                          </a>
                        )}
                        {item.ocrText && (
                          <details className="kd-ocr">
                            <summary>查看识别到的题目</summary>
                            {item.ocrText}
                          </details>
                        )}
                        <button className="kd-bubble-tool" onClick={() => openMark(item)}>
                          ＋ 记入错题本
                        </button>
                      </div>
                    );
                  }
                  const anim = item.anim;
                  return (
                    <div key={item.id} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div className="kd-bubble ai">
                        {item.text ? (
                          <div className="kd-explanation-scroll" tabIndex={0} role="region" aria-label="讲解内容">{item.text}</div>
                        ) : (
                          <span className="kd-thinking">
                            <i />
                            <i />
                            <i />
                          </span>
                        )}
                      </div>
                      {!item.streaming && item.text.trim() && <ExplanationSpeech text={item.text} />}
                      {item.sources.length > 0 && (
                        <div className="kd-cite">
                          <b>参考：</b>
                          {citeText(item.sources)}
                          <br />
                          <span style={{ opacity: 0.75 }}>只使用了家长允许引用的资料</span>
                        </div>
                      )}
                      {anim && !item.streaming && item.text.trim() && (
                        <button
                          className="kd-anim-open"
                          onClick={() => setAnimOpen({ spec: anim, messageId: item.serverId })}
                        >
                          <span className="play">▶</span>
                          看动画讲解 · {ANIM_LABEL[anim.tpl]}
                        </button>
                      )}
                    </div>
                  );
                })}

                {error && <div className="kd-error" role="alert">{error}</div>}

                {!sending && items.some((item) => item.kind === 'assistant') && (
                  <div className="kd-chips">
                    {QUICK_ASKS.map((text) => (
                      <button key={text} onClick={() => void runAsk(text)}>
                        {text}
                      </button>
                    ))}
                    <button onClick={startNew}>换一题</button>
                  </div>
                )}

                <div className="kd-chat-compose">
                  <textarea
                    value={compose}
                    placeholder="还有哪里不懂？"
                    onChange={(e) => setCompose(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        sendCompose();
                      }
                    }}
                  />
                  <button
                    className="kd-icon-btn"
                    title="语音输入"
                    disabled={!speech.supported || sending}
                    onClick={() => (speech.listening ? speech.stop() : speech.start())}
                  >
                    🎙️
                  </button>
                  {sending ? (
                    <button className="kd-stop-btn" onClick={stop} title="停止">
                      ■
                    </button>
                  ) : (
                    <button className="kd-send-btn" onClick={sendCompose} disabled={!compose.trim()} title="发送">
                      ↑
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
          {waitingForTeacher && (
            <div className="kd-ask-wait" role="dialog" aria-modal="true" aria-label="正在等待 AI 老师">
              <div className="kd-ask-wait-card">
                <span className="kd-ask-spinner" aria-hidden="true" />
                <strong role="status">正在等待 AI 老师讲题…</strong>
                <button type="button" className="kd-btn soft" onClick={stop}>停止等待</button>
              </div>
            </div>
          )}
          {animOpen && (
            <AskAnim
              childId={childId}
              spec={animOpen.spec}
              sessionId={sessionId || undefined}
              messageId={animOpen.messageId}
              onClose={() => setAnimOpen(null)}
              onRetry={retryAnim}
            />
          )}
        </div>
      </div>

      <Sheet open={subjectOpen} title="选学科" onClose={() => setSubjectOpen(false)}>
        <div className="kd-chips" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          {['', ...subjects].map((value) => (
            <button
              key={value || 'all'}
              className="kd-btn"
              style={{
                justifyContent: 'flex-start',
                border: '1.5px solid ' + (subject === value ? '#243043' : '#ede6da'),
                background: subject === value ? '#f4efe6' : '#fff',
              }}
              onClick={() => {
                setSubject(value);
                setSubjectOpen(false);
              }}
            >
              {value || '全部学科'}
              {value === '' && (
                <small style={{ color: '#6c7a8c', fontWeight: 400 }}>语文、数学、英语一起找</small>
              )}
            </button>
          ))}
        </div>
        {subjects.length === 0 && (
          <p className="kd-hint" style={{ textAlign: 'left' }}>
            还没有学科资料库，去「资料库」添加教材或练习后，讲解就能引用里面的内容。
          </p>
        )}
      </Sheet>

      <Sheet open={historyOpen} title={photoMode ? "拍照历史 · 左滑删除" : "讲题记录"} onClose={() => setHistoryOpen(false)}>
        {sessions === null ? (
          <div className="kd-loading" style={{ padding: '30px 0' }}>
            正在加载…
          </div>
        ) : sessions.length === 0 ? (
          <div className="kd-empty">还没有讲题记录，问一道题就会留在这里。</div>
        ) : (
          <div className="kd-session-list">
            {sessions.map((item) => (
              <div key={item.id} className={`kd-session-item${photoMode ? ' kd-photo-history-row' : ''}`}
                style={{ cursor: 'default' }}
                onTouchStart={(event) => {
                  if (photoMode) historyTouch.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
                }}
                onTouchCancel={() => { historyTouch.current = null; }}
                onTouchEnd={(event) => {
                  const start = historyTouch.current;
                  historyTouch.current = null;
                  const end = event.changedTouches[0];
                  if (!photoMode || !start || !end || Math.abs(end.clientY - start.y) > 28) return;
                  if (start.x - end.clientX > 38) setHistorySwipe(item.id);
                  if (end.clientX - start.x > 38) setHistorySwipe(null);
                }}>
                <span style={{ fontSize: 18 }}>📝</span>
                <button
                  className="body"
                  style={{ textAlign: 'left' }}
                  onClick={() => void loadSession(item.id)}
                >
                  <b>{item.title || '讲题记录'}</b>
                  <small>
                    {item.subject || '全部学科'} · {new Date(item.updatedAt.replace(' ', 'T') + 'Z').toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                  </small>
                </button>
                <button className="del" hidden={photoMode && historySwipe !== item.id}
                  onClick={() => { if (!photoMode || window.confirm('删除这条拍照记录？')) void removeSession(item.id); }}>
                  删除
                </button>
              </div>
            ))}
          </div>
        )}
      </Sheet>

      <Sheet
        open={markOpen}
        title="记入错题本"
        onClose={() => setMarkOpen(false)}
        footer={
          <>
            <button className="kd-btn ghost" onClick={() => setMarkOpen(false)}>
              取消
            </button>
            <button
              className="kd-btn primary"
              disabled={!markForm.question.trim() || markSaving}
              onClick={() => void saveMark()}
            >
              {markSaving ? '保存中…' : '记下来'}
            </button>
          </>
        }
      >
        <div className="kd-field">
          <label>题目</label>
          <textarea
            className="kd-textarea"
            rows={3}
            value={markForm.question}
            onChange={(e) => setMarkForm((prev) => ({ ...prev, question: e.target.value }))}
          />
        </div>
        <div className="kd-field">
          <label>知识点（可选）</label>
          <input
            className="kd-input"
            value={markForm.knowledge}
            placeholder="比如：20 以内进位加法"
            onChange={(e) => setMarkForm((prev) => ({ ...prev, knowledge: e.target.value }))}
          />
        </div>
        <div className="kd-field">
          <label>错在哪里（可选）</label>
          <input
            className="kd-input"
            value={markForm.reason}
            placeholder="比如：忘记进位"
            onChange={(e) => setMarkForm((prev) => ({ ...prev, reason: e.target.value }))}
          />
        </div>
        <p className="kd-hint" style={{ textAlign: 'left' }}>
          会收进 {child?.name || '孩子'} 的错题本{subject ? `（${subject}）` : ''}，之后可以针对这些错题出练习。
        </p>
      </Sheet>

      <Toast text={toast} />
    </div>
  );
}
