import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { kidsApi, type PracticeData, type PracticeQuestion, type QuestionType } from './api';
import { mathSpeechText } from './mathSpeech';
import { readPracticePrefs, writePracticePref } from './prefs';
import { KidsHead, Toast, useKidsBody } from './ui';

/** 与后端 KID_TYPE_LABEL 保持一致，孩子看到的是人话不是 choice/multi */
const TYPE_LABEL: Record<QuestionType, string> = {
  choice: '单选题',
  multi: '多选题',
  fill: '填空题',
  judge: '判断题',
  short: '简答题',
  match: '连线题',
};

const TYPE_HINT: Record<QuestionType, string> = {
  choice: '点一个答案，点完马上知道对不对。',
  multi: '可以选多个，选好了点「选好了」。',
  fill: '把空里缺的内容写下来，每个空填一个。',
  judge: '说法对不对，点一边就行。',
  short: '说说你的想法，写完交给家长看一看。',
  match: '先点左边的一项，再点右边对得上的；连错了再点一下就能拆开。',
};

interface Feedback {
  correct: boolean;
  answer: string;
  explain: string;
  pending: boolean;
  skipped?: boolean;
}

const JUDGE_TRUE = ['正确', '对', '是', '√'];
const JUDGE_FALSE = ['错误', '错', '否', '×'];
const LETTER_ONLY = /^[A-Ha-h\s.．、)）(（]*$/;

const STAR_PATH = 'M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.4l-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9L12 2.6z';

const PRAISE = ['答对啦，你真棒！', '太棒了，答对啦！', '答对啦，真厉害！'];
const COMFORT = ['啊哦，再想一想', '啊哦，这次差一点点，再想一想'];

function StarIcon({ className = '' }: { className?: string }) {
  return (
    <svg className={`kd-star-svg ${className}`} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d={STAR_PATH} />
    </svg>
  );
}

function judgeOptionIsTrue(value: string) {
  const key = (value || '').trim();
  if (!key) return false;
  if (JUDGE_FALSE.some((item) => key === item)) return false;
  return JUDGE_TRUE.some((item) => key === item || key.startsWith(item));
}

/** 比大小题：选项就是 >、<、=，用三枚符号按钮作答，不套 A/B/C 字母 */
function isCompareSymbolQuestion(question: PracticeQuestion) {
  if (question.type !== 'choice' && question.type !== 'multi') return false;
  const options = question.options.map((option) => (option || '').trim());
  return (
    options.length >= 2 &&
    options.length <= 3 &&
    options.every((option) => ['>', '<', '=', '＞', '＜', '＝'].includes(option))
  );
}

/** 答案键可能是字母「B」或「ABD」，展示时补成选项原文 */
function displayAnswer(question: PracticeQuestion, raw: string) {
  const base = (raw || '').trim();
  if (!base) return '略';
  if ((question.type === 'choice' || question.type === 'multi') && question.options.length) {
    const letters = base.toUpperCase().match(/[A-H]/g) || [];
    if (letters.length && LETTER_ONLY.test(base)) {
      const hit = letters.map((letter) => question.options[letter.charCodeAt(0) - 65]).filter(Boolean);
      if (hit.length) return `${base}（${hit.join('；')}）`;
    }
  }
  return base;
}

/** 孩子提交的是选项原文还是字母都算命中，与后端 indexesOfResponse 同思路 */
function isOptionPicked(option: string, response: string) {
  if (!response) return false;
  const body = (option || '').trim();
  const tokens = response.split(/[，,、;；｜|\n]+/).map((item) => item.trim()).filter(Boolean);
  if (body && (response.trim() === body || tokens.includes(body))) return true;
  if (!tokens.every((token) => LETTER_ONLY.test(token))) return false;
  const letters = response.toUpperCase().match(/[A-H]/g) || [];
  return letters.some((letter) => startsWithLetter(body, letter));
}

function startsWithLetter(option: string, letter: string) {
  return option.startsWith(`${letter}.`) || option.startsWith(`${letter}、`) || option.startsWith(`${letter}）`) || option.startsWith(`${letter} `);
}

/** 「左—右」配对串 → 映射，和后端 pairListOf 用同一套分隔符 */
function pairMapOf(raw: string): Record<string, string> {
  const map: Record<string, string> = {};
  (raw || '')
    .split(/[，,、;；\n]+/)
    .map((item) => item.trim())
    .filter(Boolean)
    .forEach((token) => {
      const dash = token.split(/[—–→=]+/);
      let left = '';
      let right = '';
      if (dash.length >= 2) {
        left = dash[0];
        right = dash.slice(1).join('—');
      } else {
        const hyphen = token.split(/\s*-\s*/);
        if (hyphen.length >= 2) {
          left = hyphen[0];
          right = hyphen.slice(1).join('-');
        }
      }
      left = left.trim();
      right = right.trim();
      if (left && right) map[left] = right;
    });
  return map;
}

/** 输入框里按内容变键盘：答案有数字就给数字键盘，带 123 角标 */
function blankModeOf(alts: string[]): 'numeric' | 'text' {
  const list = alts.filter(Boolean);
  return list.some((alt) => /^[\d０-９.．+\-×÷=/%]+$/.test(alt)) ? 'numeric' : 'text';
}

function normBlank(value: string) {
  return (value || '')
    .replace(/[\s\u3000]/g, '')
    .replace(/[。．.，,；;：:！!？?、（）()【】\[\]"'“”‘’'']/g, '')
    .toLowerCase();
}

/* ---------------- 声音：答对/答错的提示音与语音 ---------------- */

let audioCtx: AudioContext | null = null;
let voicePrimed = false;

/** 在点按手势里先把音频与语音解锁，iOS 上异步回来再出声才不被拦 */
function primeVoice() {
  try {
    const Ctx = window.AudioContext;
    if (Ctx && !audioCtx) audioCtx = new Ctx();
    if (audioCtx && audioCtx.state === 'suspended') void audioCtx.resume();
  } catch {
    // 没有音频引擎就跳过提示音
  }
  if (voicePrimed) return;
  voicePrimed = true;
  try {
    if (!('speechSynthesis' in window)) return;
    const utter = new SpeechSynthesisUtterance(' ');
    utter.volume = 0;
    window.speechSynthesis.speak(utter);
  } catch {
    // ignore
  }
}

function chime(mode: 'good' | 'bad' | 'wait') {
  try {
    const Ctx = window.AudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    const ctx = audioCtx;
    const tone = (freq: number, when: number, dur: number, type: OscillatorType = 'sine', gain = 0.055) => {
      const osc = ctx.createOscillator();
      const volume = ctx.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      volume.gain.setValueAtTime(0.0001, ctx.currentTime + when);
      volume.gain.exponentialRampToValueAtTime(gain, ctx.currentTime + when + 0.015);
      volume.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + when + dur);
      osc.connect(volume);
      volume.connect(ctx.destination);
      osc.start(ctx.currentTime + when);
      osc.stop(ctx.currentTime + when + dur + 0.02);
    };
    if (mode === 'good') {
      tone(523.25, 0, 0.16);
      tone(659.25, 0.12, 0.18);
      tone(783.99, 0.25, 0.26);
    } else if (mode === 'bad') {
      tone(392, 0, 0.18, 'triangle', 0.04);
      tone(311, 0.14, 0.24, 'triangle', 0.038);
    } else {
      tone(587.33, 0, 0.16, 'sine', 0.045);
      tone(523.25, 0.15, 0.2, 'sine', 0.04);
    }
  } catch {
    // 静音环境里失败不打断做题
  }
}

function speak(text: string, opts: { rate?: number; pitch?: number } = {}) {
  try {
    if (!text || !('speechSynthesis' in window)) return;
    const synth = window.speechSynthesis;
    synth.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'zh-CN';
    utter.rate = opts.rate || 1.02;
    utter.pitch = opts.pitch || 1.08;
    const voices = synth.getVoices();
    const chinese = voices.find((voice) => /zh[-_]CN|Chinese|Mandarin/i.test(`${voice.lang} ${voice.name}`));
    if (chinese) utter.voice = chinese;
    synth.speak(utter);
  } catch {
    // 没有语音引擎就安静失败
  }
}

function stopSpeaking() {
  try {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  } catch {
    // ignore
  }
}

/** 反馈卡里的表情：答对是笑脸，答错是吐舌头的小脸 */
function CoachFace({ good }: { good: boolean }) {
  return good ? (
    <svg className="kd-fb-face" viewBox="0 0 64 64" fill="none" aria-hidden>
      <circle cx="32" cy="32" r="27" fill="#FFE9A8" />
      <circle cx="23" cy="27" r="3.2" fill="#6B4B12" />
      <circle cx="41" cy="27" r="3.2" fill="#6B4B12" />
      <path d="M20 37c3.5 6 20.5 6 24 0" stroke="#6B4B12" strokeWidth="3.2" strokeLinecap="round" />
      <circle cx="14" cy="37" r="4" fill="#FFB6A3" opacity=".65" />
      <circle cx="50" cy="37" r="4" fill="#FFB6A3" opacity=".65" />
    </svg>
  ) : (
    <svg className="kd-fb-face" viewBox="0 0 64 64" fill="none" aria-hidden>
      <circle cx="32" cy="32" r="27" fill="#FFD9D3" />
      <circle cx="23" cy="28" r="3.2" fill="#7A3B33" />
      <circle cx="41" cy="28" r="3.2" fill="#7A3B33" />
      <path d="M22 41c3-3.5 17-3.5 20 0" stroke="#7A3B33" strokeWidth="3.2" strokeLinecap="round" />
      <path d="M18 16l3-3M46 16l-3-3" stroke="#C98A82" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx="14" cy="38" r="4" fill="#FFB6A3" opacity=".55" />
      <circle cx="50" cy="38" r="4" fill="#FFB6A3" opacity=".55" />
    </svg>
  );
}

function PairChips({ raw }: { raw: string }) {
  const pairs = Object.entries(pairMapOf(raw));
  if (!pairs.length) return <span className="kd-pair-chips">{raw}</span>;
  return (
    <span className="kd-pair-chips">
      {pairs.map(([left, right]) => (
        <span key={left} className="kd-pair-chip">
          <span className="l">{left}</span>
          <i aria-hidden>→</i>
          <span className="r">{right}</span>
        </span>
      ))}
    </span>
  );
}

export default function Practice() {
  useKidsBody();
  const { childId = '', practiceId = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  /** 按页出题时后端可能跳过了识别不清的页：提示从练习中心带过来，开练前先说清楚 */
  const pagesNote = ((location.state as { pagesNote?: string } | null)?.pagesNote || '').trim();
  const [data, setData] = useState<PracticeData | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [index, setIndex] = useState(0);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [picked, setPicked] = useState('');
  const [multiPicked, setMultiPicked] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [blankValues, setBlankValues] = useState<string[]>([]);
  const [pairs, setPairs] = useState<Record<string, string>>({});
  const [pairPick, setPairPick] = useState<string | null>(null);
  const [linePaths, setLinePaths] = useState<{ d: string; cls: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState(false);
  const [soundOn, setSoundOn] = useState(() => readPracticePrefs().sound);
  // 弹窗作答：进页时按这份练习的出题配置打开；⇄ 可以随时切回页面作答
  const [popupOpen, setPopupOpen] = useState(false);

  const soundRef = useRef(soundOn);
  const autoNextRef = useRef(readPracticePrefs().autoNext);
  const matchRef = useRef<HTMLDivElement | null>(null);
  const advanceRef = useRef<number | null>(null);
  const dataRef = useRef<PracticeData | null>(null);
  const indexRef = useRef(0);
  const starsRef = useRef<HTMLDivElement | null>(null);
  const blankRefs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    soundRef.current = soundOn;
  }, [soundOn]);
  useEffect(() => {
    dataRef.current = data;
  }, [data]);
  useEffect(() => {
    indexRef.current = index;
  }, [index]);

  /** 星标是一条横向滑动条：换题后把当前这颗滚到正中间 */
  useEffect(() => {
    const strip = starsRef.current;
    if (!strip) return;
    const now = strip.querySelector<HTMLElement>('.kd-star.now');
    if (!now) return;
    const stripBox = strip.getBoundingClientRect();
    const starBox = now.getBoundingClientRect();
    const target = strip.scrollLeft + (starBox.left - stripBox.left) - (strip.clientWidth - starBox.width) / 2;
    strip.scrollTo({ left: Math.max(0, target), behavior: 'smooth' });
  }, [index, data, popupOpen]);

  const flash = (value: string) => {
    setToast(value);
    window.setTimeout(() => setToast(''), 2200);
  };

  const clearAdvance = () => {
    if (advanceRef.current !== null) {
      window.clearTimeout(advanceRef.current);
      advanceRef.current = null;
    }
  };

  /** 切题时把输入区复位；已作答的题还原成当时的答案 */
  const resetInput = (item?: PracticeQuestion) => {
    const answered = item && item.status !== 'skipped' && item.userAnswer ? item.userAnswer : '';
    setPicked(answered);
    setMultiPicked(item && item.status !== 'skipped' && answered ? item.options.filter((option) => isOptionPicked(option, answered)) : []);
    setText(item && (item.type === 'fill' || item.type === 'short') ? answered : '');
    setPairPick(null);
    setLinePaths([]);
    if (item && item.type === 'fill' && (item.blanks?.length || 0) >= 1) {
      const parts = answered.split(/[，,、;；]/).map((part) => part.trim());
      setBlankValues(Array.from({ length: item.blanks?.length || 0 }, (_, i) => parts[i] || ''));
    } else {
      setBlankValues([]);
    }
    if (item && item.type === 'match') {
      // 没作答的连线题不能把正确配对先画出来，只还原孩子自己的连线
      setPairs(answered && item.status !== 'skipped' ? pairMapOf(answered) : {});
    } else {
      setPairs({});
    }
  };

  const place = (practice: PracticeData) => {
    clearAdvance();
    const target = practice.questions.findIndex((item) => !item.status);
    setFeedback(null);
    if (target >= 0) {
      setIndex(target);
      resetInput(practice.questions[target]);
      setSummary(false);
    } else {
      const last = Math.max(practice.questions.length - 1, 0);
      setIndex(last);
      resetInput(practice.questions[last]);
      setSummary(practice.finished || practice.questions.length === 0);
    }
  };

  const load = async () => {
    try {
      const practice = await kidsApi.practice(childId, practiceId);
      setData(practice);
      place(practice);
      setPopupOpen(Boolean(practice.popup) && !practice.finished);
    } catch (err) {
      setError(err instanceof Error ? err.message : '这份练习打不开');
    }
  };

  useEffect(() => {
    if (!practiceId) {
      navigate(`/child/${childId}/practice-center`, { replace: true });
      return;
    }
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [childId, practiceId]);

  useEffect(
    () => () => {
      clearAdvance();
      stopSpeaking();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const question = data?.questions[index];
  const waitingGrade = Boolean(question && question.type === 'short' && !question.status && question.userAnswer);
  const hasPending = Boolean(data?.questions.some((item) => !item.status));
  const fillBlanks = question && question.type === 'fill' ? question.blanks || [] : [];
  const multiBlank = fillBlanks.length >= 2;
  const matchLeft = question?.left || [];
  const matchRight = question?.right || [];
  const connected = matchLeft.filter((key) => pairs[key]).length;

  const patchProgress = (progress?: { answered: number; total: number; correct: number; skipped: number; finished: boolean }) => {
    if (!progress) return;
    setData((prev) =>
      prev ? { ...prev, answered: progress.answered, total: progress.total, correct: progress.correct, skipped: progress.skipped } : prev,
    );
  };

  const markQuestion = (status: PracticeQuestion['status'], userAnswer: string) => {
    setData((prev) =>
      prev
        ? { ...prev, questions: prev.questions.map((item, i) => (i === index ? { ...item, status, userAnswer } : item)) }
        : prev,
    );
  };

  const jump = (target: number) => {
    const practice = dataRef.current;
    if (!practice) return;
    const item = practice.questions[target];
    if (!item) return;
    clearAdvance();
    setIndex(target);
    setFeedback(null);
    resetInput(item);
  };

  const goNext = () => {
    const practice = dataRef.current;
    if (!practice) return;
    const from = indexRef.current;
    const after = practice.questions.findIndex((item, i) => i > from && !item.status);
    if (after >= 0) {
      jump(after);
      return;
    }
    const first = practice.questions.findIndex((item) => !item.status);
    if (first >= 0) {
      jump(first);
      flash('后面还有没做的题，先看这一题');
      return;
    }
    setSummary(true);
  };

  /** 答对后 1.9 秒自动去下一道没做的题；最后一题留给孩子自己点「看看结果」 */
  const scheduleAdvance = () => {
    clearAdvance();
    if (!autoNextRef.current) return;
    const practice = dataRef.current;
    if (!practice) return;
    const from = indexRef.current;
    if (!practice.questions.some((item, i) => i > from && !item.status)) return;
    advanceRef.current = window.setTimeout(() => {
      advanceRef.current = null;
      goNext();
    }, 1900);
  };

  const praise = () => {
    if (!soundRef.current) return;
    chime('good');
    speak(PRAISE[Math.floor(Math.random() * PRAISE.length)], { rate: 1.05, pitch: 1.15 });
  };
  const comfort = () => {
    if (!soundRef.current) return;
    chime('bad');
    speak(COMFORT[Math.floor(Math.random() * COMFORT.length)], { rate: 1.02, pitch: 1.04 });
  };

  const submit = async (value: string) => {
    if (!data || !question || question.status || busy) return;
    if (!value.trim()) {
      flash(question.type === 'fill' ? '每个空都要填上才能交' : TYPE_HINT[question.type]);
      return;
    }
    primeVoice();
    setBusy(true);
    setError('');
    try {
      const result = await kidsApi.answerPractice(childId, data.id, index, value);
      const isShort = (result.type || question.type) === 'short';
      setFeedback({ correct: result.correct, answer: result.answer, explain: result.explain, pending: isShort });
      markQuestion(isShort ? '' : result.correct ? 'right' : 'wrong', value);
      patchProgress(result.progress);
      if (isShort) {
        if (soundRef.current) {
          chime('wait');
          speak('好，交给家长看看。');
        }
        flash('写好了，交给家长点一下「做对了」');
      } else if (result.correct) {
        praise();
        scheduleAdvance();
      } else {
        comfort();
        flash('已加入错题本，下次再练');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '判分失败');
    } finally {
      setBusy(false);
    }
  };

  const submitBlanks = () => {
    if (!question) return;
    if (fillBlanks.length) {
      const missing = fillBlanks.findIndex((_, i) => !(blankValues[i] || '').trim());
      if (missing >= 0) {
        flash(fillBlanks.length > 1 ? `第 ${missing + 1} 个空还没写` : '先把空填上再交');
        return;
      }
      void submit(fillBlanks.map((_, i) => (blankValues[i] || '').trim()).join('，'));
      return;
    }
    void submit(text);
  };

  const submitMatch = () => {
    if (!question || !matchLeft.length) return;
    if (connected < matchLeft.length) return;
    void submit(matchLeft.map((key) => `${key}—${pairs[key]}`).join('，'));
  };

  const pickMatch = (side: 'left' | 'right', key: string) => {
    if (!question || question.status || busy) return;
    if (side === 'left') {
      if (pairs[key]) {
        setPairs((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
        setPairPick(null);
        return;
      }
      setPairPick((prev) => (prev === key ? null : key));
      return;
    }
    const owner = Object.keys(pairs).find((leftKey) => pairs[leftKey] === key);
    if (owner) {
      setPairs((prev) => {
        const next = { ...prev };
        delete next[owner];
        return next;
      });
      setPairPick(null);
      return;
    }
    if (!pairPick) return;
    setPairs((prev) => ({ ...prev, [pairPick]: key }));
    setPairPick(null);
  };

  const skip = async () => {
    if (!data || !question || question.status || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await kidsApi.skipPractice(childId, data.id, index);
      setFeedback({ correct: false, answer: result.answer, explain: result.explain, pending: false, skipped: true });
      markQuestion('skipped', question.userAnswer || '');
      patchProgress(result.progress);
      flash('先跳过，这道题不算错题');
    } catch (err) {
      setError(err instanceof Error ? err.message : '跳过失败');
    } finally {
      setBusy(false);
    }
  };

  /** 简答题家长判分：判对判错都记进单元掌握度，判错才进错题本 */
  const grade = async (correct: boolean) => {
    if (!data || !question || busy) return;
    primeVoice();
    setBusy(true);
    setError('');
    try {
      const result = await kidsApi.gradeShortAnswer(childId, data.id, index, correct);
      setFeedback({ correct, answer: result.answer, explain: result.explain, pending: false });
      markQuestion(correct ? 'right' : 'wrong', question.userAnswer || '');
      patchProgress(result.progress);
      flash(correct ? '真棒，思路讲清楚了' : '已加入错题本，等下再讲一遍思路');
      if (correct) {
        praise();
        scheduleAdvance();
      } else {
        comfort();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '判分失败');
    } finally {
      setBusy(false);
    }
  };

  /** 提前交卷：还没判的简答题按跳过记账，单元掌握度当场结算 */
  const finish = async () => {
    if (!data || busy) return;
    setBusy(true);
    setError('');
    try {
      const practice = await kidsApi.finishPractice(childId, data.id);
      clearAdvance();
      setData(practice);
      setSummary(true);
      if (soundRef.current) {
        speak(`做完啦，你答对了 ${practice.correct} 题${practice.pending ? '，还有简答题等家长看看。' : '，真棒！'}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '交卷失败');
    } finally {
      setBusy(false);
    }
  };

  const again = async () => {
    if (!data) return;
    setBusy(true);
    setError('');
    try {
      const types = Object.keys(data.typeSummary || {}) as QuestionType[];
      const practice = await kidsApi.generatePractice(childId, {
        subject: data.subject,
        knowledge: data.knowledge,
        scope: data.scope,
        bankTopicId: data.bankTopicId,
        types: types.length ? types : undefined,
        // 保留上一组的题量，不再截到 10（后端按 1~60 夹取）
        count: data.total || 5,
        popup: data.popup ?? false,
      });
      navigate(`/child/${childId}/practice/${practice.id}${practice.scope === 'bank-exam' ? '/paper' : ''}`, {
        replace: true,
        state: practice.pagesNote ? { pagesNote: practice.pagesNote } : undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '再出一组没有成功，请稍后再试');
    } finally {
      setBusy(false);
    }
  };

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    writePracticePref('sound', next);
    if (!next) stopSpeaking();
  };

  const readQuestion = () => {
    if (!question) return;
    primeVoice();
    const stem = mathSpeechText(question.q);
    const options =
      question.type === 'choice' || question.type === 'multi' || question.type === 'judge'
        ? `。选项：${question.options.join('；')}`
        : '';
    speak(`${question.type === 'match' ? '连线题。' : ''}${stem}${options}`, { rate: 0.95 });
  };

  const listenFeedback = () => {
    if (!question || !feedback) return;
    primeVoice();
    if (feedback.correct || feedback.pending) {
      speak(mathSpeechText(feedback.explain || '答对啦'));
    } else {
      speak(mathSpeechText(`正确答案是 ${displayAnswer(question, feedback.answer)}。${feedback.explain}`));
    }
  };

  /** 连线题：按当前配对画贝塞尔线；判过分后对的是绿色、错的是红色 */
  useEffect(() => {
    if (!question || question.type !== 'match' || summary) {
      setLinePaths([]);
      return;
    }
    const draw = () => {
      const board = matchRef.current;
      if (!board) return;
      const box = board.getBoundingClientRect();
      const rightEls = Array.from(board.querySelectorAll<HTMLElement>('.kd-match-item[data-side="right"]'));
      const rightMap = new Map(rightEls.map((el) => [el.dataset.key || '', el]));
      const truth = question.status ? pairMapOf(question.answer) : {};
      const paths: { d: string; cls: string }[] = [];
      board.querySelectorAll<HTMLElement>('.kd-match-item[data-side="left"]').forEach((el) => {
        const key = el.dataset.key || '';
        const target = pairs[key];
        const targetEl = target ? rightMap.get(target) : null;
        if (!target || !targetEl) return;
        const a = el.getBoundingClientRect();
        const b = targetEl.getBoundingClientRect();
        const x1 = a.right - box.left;
        const y1 = a.top + a.height / 2 - box.top;
        const x2 = b.left - box.left;
        const y2 = b.top + b.height / 2 - box.top;
        const mid = (x1 + x2) / 2;
        const cls = !question.status ? 'pick' : question.status === 'skipped' ? 'skip' : truth[key] === target ? 'ok' : 'bad';
        paths.push({ d: `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`, cls });
      });
      setLinePaths(paths);
    };
    const raf = window.requestAnimationFrame(draw);
    window.addEventListener('resize', draw);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', draw);
    };
  }, [question, pairs, index, summary]);

  const backTo = data && data.scope === 'mistake' ? `/child/${childId}/mistakes` : `/child/${childId}/practice-center`;
  const typeSummaryText = useMemo(() => {
    if (!data) return '';
    return (Object.entries(data.typeSummary || {}) as [QuestionType, number][])
      .map(([type, count]) => `${TYPE_LABEL[type] || type} ${count}`)
      .join(' · ');
  }, [data]);

  const optionState = (item: PracticeQuestion, option: string) => {
    if (item.status === 'skipped') return '';
    if (item.status) {
      if (isOptionPicked(option, item.answer)) return 'right';
      return isOptionPicked(option, item.userAnswer) ? 'wrong' : '';
    }
    const current = item.type === 'multi' ? multiPicked : [picked];
    return current.includes(option) ? 'picked' : '';
  };

  const blankState = (i: number) => {
    if (!question || !question.status || question.status === 'skipped') return '';
    if (question.status === 'right') return 'right';
    const alts = question.blanks?.[i] || [];
    const mine = (question.userAnswer || '').split(/[，,、;；]/)[i] || '';
    if (!alts.length) return '';
    return alts.some((alt) => normBlank(alt) === normBlank(mine)) ? 'right' : 'wrong';
  };

  const blankInput = (i: number) => {
    const alts = question?.blanks?.[i] || [];
    const mode = blankModeOf(alts);
    const state = blankState(i);
    return (
      <span key={`blank-${i}`} className={`kd-blank-box ${state}`}>
        <input
          ref={(el) => { blankRefs.current[i] = el; }}
          value={blankValues[i] || ''}
          disabled={Boolean(question?.status) || busy}
          inputMode={mode === 'numeric' ? 'numeric' : 'text'}
          pattern={mode === 'numeric' ? '[0-9]*' : undefined}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => setBlankValues((prev) => prev.map((value, at) => (at === i ? e.target.value : value)))}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || question?.status) return;
            e.preventDefault();
            // 还有下一个空就跳过去接着写，写到最后一个空回车才交答案
            if (i < fillBlanks.length - 1) {
              blankRefs.current[i + 1]?.focus();
              return;
            }
            submitBlanks();
          }}
        />
        {!question?.status && <span className="kd-kb-mark">{mode === 'numeric' ? '123' : 'abc'}</span>}
      </span>
    );
  };

  /** 题干里的空位和输入框一一对上时直接嵌进句子里，像纸质练习 */
  const inlineBlanks = (stem: string, count: number): ReactNode[] | null => {
    const marker = /_{2,}|＿{2,}|（\s*）|\(\s*\)/g;
    const found: { start: number; end: number }[] = [];
    let hit: RegExpExecArray | null;
    while ((hit = marker.exec(stem))) found.push({ start: hit.index, end: hit.index + hit[0].length });
    if (found.length !== count) return null;
    const nodes: ReactNode[] = [];
    let last = 0;
    found.forEach((spot, i) => {
      nodes.push(stem.slice(last, spot.start));
      nodes.push(blankInput(i));
      last = spot.end;
    });
    nodes.push(stem.slice(last));
    return nodes;
  };

  /** 单空、多空都先尝试嵌进题干；嵌不上再退回网格/单框 */
  const fillInline = question && question.type === 'fill' && fillBlanks.length > 0
    ? inlineBlanks(question.q, fillBlanks.length)
    : null;

  const matchTruth = question && question.status ? pairMapOf(question.answer) : {};
  const ownerOf = (rightKey: string) => Object.keys(pairs).find((leftKey) => pairs[leftKey] === rightKey);

  const autoActive =
    Boolean(feedback && feedback.correct && !feedback.pending && !feedback.skipped) &&
    autoNextRef.current &&
    Boolean(data?.questions.some((item, i) => i > index && !item.status));

  return (
    <div className="kd-root">
      <div className="kd-phone-wrap">
        <div className="kd-phone">
          <div className="kd-phone-body">
            <KidsHead
              title={data?.title || '今日练习'}
              onBack={() => navigate(backTo)}
              right={
                data ? (
                  <>
                    {!summary && (
                      <button
                        className="kd-sound-btn"
                        onClick={() => setPopupOpen((prev) => !prev)}
                        aria-label={popupOpen ? '切回页面作答' : '切到弹窗作答'}
                        aria-pressed={popupOpen}
                        title={popupOpen ? '切回页面作答' : '切到弹窗作答'}
                      >
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                          <path d="M4 9h14" />
                          <path d="M14 5l4 4-4 4" />
                          <path d="M20 15H6" />
                          <path d="M10 11l-4 4 4 4" />
                        </svg>
                      </button>
                    )}
                    <button
                      className={`kd-sound-btn${soundOn ? '' : ' off'}`}
                      onClick={toggleSound}
                      aria-label={soundOn ? '关闭声音' : '打开声音'}
                      aria-pressed={soundOn}
                      title={soundOn ? '声音开' : '声音关'}
                    >
                      {soundOn ? (
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                          <path d="M11 5L6 9H3v6h3l5 4V5z" />
                          <path d="M15.5 8.5a5 5 0 010 7" />
                          <path d="M18.5 6a9 9 0 010 12" />
                        </svg>
                      ) : (
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                          <path d="M11 5L6 9H3v6h3l5 4V5z" />
                          <path d="M16 9l5 6M21 9l-5 6" />
                        </svg>
                      )}
                    </button>
                    <span className="kd-chip">
                      {data.answered} / {data.total}
                    </span>
                  </>
                ) : undefined
              }
            />

            {error && <div className="kd-error">{error}</div>}

            {!data ? (
              <div className="kd-loading">正在打开练习…</div>
            ) : summary ? (
              <div className="kd-dict-card kd-summary" style={{ marginTop: 10 }}>
                <svg className="kd-trophy" viewBox="0 0 120 120" fill="none" aria-hidden>
                  <circle cx="60" cy="60" r="52" fill="#FFF3D6" />
                  <path d="M39 32h42v14a21 21 0 01-42 0V32z" fill="#FFC94A" />
                  <path d="M39 38H29a10 10 0 0010 12M81 38h10a10 10 0 01-10 12" stroke="#E5A72E" strokeWidth="5" strokeLinecap="round" />
                  <path d="M60 68v12" stroke="#E5A72E" strokeWidth="5" strokeLinecap="round" />
                  <rect x="45" y="84" width="30" height="8" rx="4" fill="#E5A72E" />
                  <path d="M51 42l6 6 12-13" stroke="#fff" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <div className="kd-dict-title">
                  {data.correct === data.total && data.total > 0 ? '全对，太厉害啦！' : data.finished ? '做完啦，真棒！' : '这一组做完了'}
                </div>
                <div className="kd-summary-stars">
                  {data.questions.map((item, i) => (
                    <StarIcon
                      key={i}
                      className={
                        item.status === 'right'
                          ? 'on'
                          : !item.status && item.type === 'short' && item.userAnswer
                            ? 'wait'
                            : item.status === 'skipped'
                              ? 'skip'
                              : ''
                      }
                    />
                  ))}
                </div>
                <div className="kd-score-row">
                  <div>
                    <b style={{ color: 'var(--mint)' }}>{data.correct}</b>
                    <span>答对</span>
                  </div>
                  <div>
                    <b style={{ color: 'var(--danger)' }}>
                      {Math.max(data.total - data.correct - data.skipped - (data.pending || 0), 0)}
                    </b>
                    <span>答错 / 跳过</span>
                  </div>
                  {data.pending > 0 && (
                    <div>
                      <b style={{ color: 'var(--sky)' }}>{data.pending}</b>
                      <span>待家长判</span>
                    </div>
                  )}
                </div>
                {typeSummaryText && <p className="kd-pz-types">{typeSummaryText}</p>}
                {data.units.length > 0 && (
                  <div className="kd-unit-chips">
                    {data.units.map((unit) => (
                      <span
                        key={unit.id}
                        className={`kd-st-tag ${unit.state === 'ok' ? 'ok' : unit.state === 'weak' ? 'weak' : unit.state === 'now' ? 'now' : 'todo'}`}
                      >
                        {unit.name} {unit.mastery}%
                      </span>
                    ))}
                  </div>
                )}
                <p style={{ fontSize: 13, color: 'var(--sub)', marginTop: 10 }}>
                  {data.total > 0 && data.correct === data.total
                    ? '全对！这些知识点已经很稳了。'
                    : data.pending
                      ? '简答题等家长判一判，判错才会进错题本。'
                      : data.skipped
                        ? '跳过的题没算进错题本，想补就回练习中心再来一组。'
                        : '答错的题已经回到错题本，过两天再练一次。'}
                </p>
                <button className="kd-btn sun block" style={{ marginTop: 16 }} disabled={busy} onClick={() => void again()}>
                  {busy ? '正在出题…' : '再练一组'}
                </button>
                <button className="kd-btn ghost block" style={{ marginTop: 8 }} onClick={() => navigate(backTo)}>
                  改出题设置
                </button>
                <button className="kd-btn ghost block" style={{ marginTop: 8 }} onClick={() => navigate(`/child/${childId}/mistakes`)}>
                  回错题本
                </button>
              </div>
            ) : (
              <>
                {pagesNote && <div className="kd-notice kd-page-note">{pagesNote}</div>}
                <div className="kd-practice-cite">
                  <b>
                    {data.scopeLabel}
                    {data.knowledge ? ` · ${data.knowledge}` : ''}
                  </b>
                  <span>
                    {data.subject || '练习'} · 难度 {data.difficultyLabel || '进阶'} · 共 {data.total} 题
                    {typeSummaryText ? ` · ${typeSummaryText}` : ''}
                  </span>
                  <small>答案与解析不会进入出题材料</small>
                </div>
                <div className="kd-progress">
                  <i style={{ width: `${Math.round((data.answered / Math.max(data.total, 1)) * 100)}%` }} />
                </div>

                {question && (
                  <div className={popupOpen ? 'kd-qpop' : undefined}>
                    {popupOpen && (
                      <div className="kd-modal-head">
                        <span className="kd-modal-tag">弹窗作答</span>
                        <span className="kd-modal-pos">
                          第 {index + 1} / {data.total} 题
                        </span>
                        <button className="kd-modal-switch" onClick={() => setPopupOpen(false)}>
                          ⇄ 页面作答
                        </button>
                        <button
                          className="kd-modal-close"
                          onClick={() => setPopupOpen(false)}
                          aria-label="收起弹窗，切回页面作答"
                        >
                          ×
                        </button>
                      </div>
                    )}
                    <>
                      <div className="kd-q-num kd-q-meta">
                      <span className="kd-q-type">{isCompareSymbolQuestion(question) ? '比大小' : TYPE_LABEL[question.type] || '练习'}</span>
                      {question.unitName && <span className="kd-q-unit">{question.unitName}</span>}
                      <span className="kd-q-pos">
                        第 {index + 1} / {data.total} 题
                      </span>
                      <button className="kd-q-read" onClick={readQuestion}>
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
                          <path d="M11 5L6 9H3v6h3l5 4V5z" />
                          <path d="M15.5 8.5a5 5 0 010 7" />
                        </svg>
                        听题
                      </button>
                    </div>

                    <div className="kd-stars" ref={starsRef} aria-label="这一组题目">
                      {data.questions.map((item, i) => {
                        const state =
                          item.status === 'right'
                            ? 'on'
                            : item.status === 'wrong'
                              ? 'bad'
                              : item.status === 'skipped'
                                ? 'skip'
                                : !item.status && item.type === 'short' && item.userAnswer
                                  ? 'wait'
                                  : '';
                        return (
                          <button
                            key={i}
                            className={`kd-star ${state}${i === index ? ' now' : ''}`}
                            aria-label={`第 ${i + 1} 题`}
                            onClick={() => jump(i)}
                          >
                            <StarIcon />
                          </button>
                        );
                      })}
                    </div>

                    {fillInline ? (
                      <div className="kd-qcard with-blanks">{fillInline}</div>
                    ) : (
                      <div className="kd-qcard">{question.q}</div>
                    )}
                    {question.type === 'fill' &&
                      fillBlanks.length > 0 &&
                      !fillInline &&
                      (multiBlank ? (
                        <div className="kd-fill-grid">
                          {fillBlanks.map((_, i) => (
                            <span key={i} className="kd-fill-slot">
                              <small>第 {i + 1} 空</small>
                              {blankInput(i)}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <div className="kd-fill-wrap kd-fill-single">{blankInput(0)}</div>
                      ))}

                    {isCompareSymbolQuestion(question) ? (
                      <div className="kd-tf-row kd-compare-row">
                        {question.options.map((option) => {
                          const state = optionState(question, option);
                          return (
                            <button
                              key={option}
                              className={`kd-btn big kd-compare-btn ${
                                state === 'wrong' ? 'soft-bad' : state === 'right' ? 'sun' : 'ghost'
                              }`}
                              disabled={Boolean(question.status) || busy}
                              onClick={() => {
                                setPicked(option);
                                void submit(option);
                              }}
                            >
                              {option}
                            </button>
                          );
                        })}
                      </div>
                    ) : question.type === 'judge' ? (
                      <div className="kd-tf-row">
                        {(question.options.length === 2 ? question.options : ['正确', '错误']).map((option) => {
                          const state = optionState(question, option);
                          const truthy = judgeOptionIsTrue(option);
                          return (
                            <button
                              key={option}
                              className={`kd-btn big ${state === 'wrong' ? 'soft-bad' : state === 'right' || (question.status === 'right' && truthy) ? 'sun' : 'ghost'}`}
                              disabled={Boolean(question.status) || busy}
                              onClick={() => {
                                setPicked(option);
                                void submit(option);
                              }}
                            >
                              {truthy ? `○ ${option}` : `× ${option}`}
                            </button>
                          );
                        })}
                      </div>
                    ) : question.type === 'fill' ? (
                      fillBlanks.length > 0 ? null : (
                        <div className="kd-fill-wrap">
                          <input
                            className="kd-fill-in"
                            value={text}
                            inputMode={blankModeOf(question.answer.split(/[｜|;；]/))}
                            disabled={Boolean(question.status) || busy}
                            placeholder="把空里缺的写在这里"
                            onChange={(e) => setText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !question.status) submitBlanks();
                            }}
                          />
                        </div>
                      )
                    ) : question.type === 'short' ? (
                      <div className="kd-fill-wrap">
                        <textarea
                          className="kd-textarea"
                          rows={4}
                          value={text}
                          disabled={question.status === 'right' || question.status === 'wrong' || waitingGrade || busy}
                          placeholder="用自己的话说说思路，说清为什么就行"
                          onChange={(e) => setText(e.target.value)}
                        />
                      </div>
                    ) : question.type === 'match' ? (
                      <div className="kd-match-area" ref={matchRef}>
                        <div className="kd-match-col">
                          {matchLeft.map((key) => {
                            let cls = 'kd-match-item';
                            if (question.status === 'right' || question.status === 'wrong') {
                              cls += matchTruth[key] === pairs[key] ? ' right-ok' : ' right-bad';
                            } else if (question.status === 'skipped') {
                              cls += pairs[key] ? ' linked' : '';
                            } else if (pairPick === key) {
                              cls += ' picked';
                            } else if (pairs[key]) {
                              cls += ' linked';
                            }
                            return (
                              <button
                                key={key}
                                className={cls}
                                data-side="left"
                                data-key={key}
                                disabled={Boolean(question.status) || busy}
                                onClick={() => pickMatch('left', key)}
                              >
                                {key}
                              </button>
                            );
                          })}
                        </div>
                        <svg className="kd-match-lines" aria-hidden>
                          {linePaths.map((path, i) => (
                            <path key={i} d={path.d} className={path.cls} />
                          ))}
                        </svg>
                        <div className="kd-match-col">
                          {matchRight.map((key) => {
                            const owner = ownerOf(key);
                            let cls = 'kd-match-item';
                            if (question.status === 'right' || question.status === 'wrong') {
                              cls += owner && matchTruth[owner] === key ? ' right-ok' : ' right-bad';
                            } else if (question.status === 'skipped') {
                              cls += owner ? ' linked' : '';
                            } else if (owner) {
                              cls += ' linked';
                            }
                            return (
                              <button
                                key={key}
                                className={cls}
                                data-side="right"
                                data-key={key}
                                disabled={Boolean(question.status) || busy}
                                onClick={() => pickMatch('right', key)}
                              >
                                {key}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className={`kd-options${question.type === 'multi' ? ' multi' : ''}`}>
                        {question.options.map((option, optionIndex) => (
                          <button
                            key={option}
                            className={`kd-option ${optionState(question, option)}`}
                            disabled={Boolean(question.status) || busy}
                            onClick={() => {
                              if (question.type === 'multi') {
                                setMultiPicked((prev) =>
                                  prev.includes(option) ? prev.filter((item) => item !== option) : [...prev, option],
                                );
                                return;
                              }
                              setPicked(option);
                              void submit(option);
                            }}
                          >
                            {question.type === 'multi' ? (
                              <span className={`box${multiPicked.includes(option) ? ' on' : ''}`}>
                                {multiPicked.includes(option) ? '✓' : ''}
                              </span>
                            ) : (
                              <span className="letter">{'ABCDEFGH'[optionIndex]}</span>
                            )}
                            {option}
                          </button>
                        ))}
                        {!question.options.length && (
                          <div className="kd-error">这道题的选项没带出来，点「先跳过」换下一题。</div>
                        )}
                      </div>
                    )}

                    {feedback && (
                      <div className={`kd-feedback ${feedback.skipped ? 'skip' : feedback.pending ? 'wait' : feedback.correct ? 'ok' : 'bad'}`}>
                        <div className="kd-fb-top">
                          <CoachFace good={Boolean(feedback.correct || feedback.pending)} />
                          <div>
                            <b className="kd-fb-title">
                              {feedback.skipped
                                ? '先放着，这道题不算错题'
                                : feedback.pending
                                  ? '等家长判一判'
                                  : feedback.correct
                                    ? '答对了！'
                                    : '啊哦～'}
                            </b>
                            <div className="kd-fb-sub">
                              {feedback.skipped
                                ? '想补就回练习中心再来一组'
                                : feedback.pending
                                  ? '简答题不自动判对错，也不会进错题本'
                                  : feedback.correct
                                    ? `${data.questions.filter((item) => item.status === 'right').length} 颗星星亮起来了`
                                    : '差一点点，看看正确答案和解析'}
                            </div>
                          </div>
                        </div>

                        {!feedback.correct && !feedback.pending && !feedback.skipped && (
                          <div className="kd-fb-answer">
                            正确答案是{' '}
                            {question.type === 'match' ? <PairChips raw={feedback.answer} /> : <b>{displayAnswer(question, feedback.answer)}</b>}
                          </div>
                        )}
                        {feedback.pending && (
                          <div className="kd-fb-answer">
                            参考答案 {question.type === 'match' ? <PairChips raw={feedback.answer} /> : <b>{displayAnswer(question, feedback.answer)}</b>}
                          </div>
                        )}
                        {feedback.skipped && question.type === 'match' && (
                          <div className="kd-fb-answer">
                            正确连法 <PairChips raw={feedback.answer} />
                          </div>
                        )}
                        {feedback.explain && <p className="kd-fb-explain">{feedback.explain}</p>}
                        {(feedback.explain || !feedback.correct) && !feedback.skipped && (
                          <button className="kd-listen" onClick={listenFeedback}>
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
                              <path d="M11 5L6 9H3v6h3l5 4V5z" />
                              <path d="M15.5 8.5a5 5 0 010 7" />
                            </svg>
                            {feedback.correct ? '再听一遍讲解' : '听老师讲一遍'}
                          </button>
                        )}
                        {feedback.correct && !feedback.pending && !feedback.skipped && <small>这道题已经记进单元掌握度</small>}
                        {!feedback.correct && !feedback.pending && !feedback.skipped && <small>这道题已经加入错题本</small>}
                        {autoActive && (
                          <>
                            <div className="kd-auto-bar" key={`auto-${index}`}>
                              <i />
                            </div>
                            <p className="kd-hint-line">马上自动到下一题，也可以直接点</p>
                          </>
                        )}
                      </div>
                    )}

                    <div className="kd-q-foot">
                      {question.type === 'multi' && !question.status && (
                        <button
                          className="kd-btn primary grow"
                          disabled={busy || multiPicked.length < 2}
                          onClick={() => void submit(multiPicked.join('，'))}
                        >
                          {multiPicked.length < 2 ? '至少选两个' : `选好了（${multiPicked.length} 个）`}
                        </button>
                      )}
                      {question.type === 'fill' && !question.status && (
                        <button className="kd-btn primary grow" disabled={busy} onClick={submitBlanks}>
                          {multiBlank ? '写好了' : '提交答案'}
                        </button>
                      )}
                      {question.type === 'short' && !question.status && !waitingGrade && (
                        <button className="kd-btn primary grow" disabled={busy || !text.trim()} onClick={() => void submit(text)}>
                          交给家长看看
                        </button>
                      )}
                      {question.type === 'match' && !question.status && (
                        <button
                          className="kd-btn primary grow"
                          disabled={busy || connected < matchLeft.length}
                          onClick={submitMatch}
                        >
                          {connected < matchLeft.length ? `还剩 ${matchLeft.length - connected} 个没连` : '连好了'}
                        </button>
                      )}
                      {waitingGrade && (
                        <>
                          <button className="kd-btn soft-ok grow" disabled={busy} onClick={() => void grade(true)}>
                            做对了
                          </button>
                          <button className="kd-btn ghost" disabled={busy} onClick={() => void grade(false)}>
                            再想想
                          </button>
                        </>
                      )}
                      {question.status && (
                        <button className="kd-btn primary grow" onClick={goNext}>
                          {index + 1 >= data.total && !hasPending ? '看看结果' : '下一题'}
                        </button>
                      )}
                      {!question.status && !waitingGrade && (
                        <button className="kd-btn ghost" disabled={busy} onClick={() => void skip()}>
                          先跳过
                        </button>
                      )}
                    </div>

                    {!question.status && !feedback && <p className="kd-hint">{TYPE_HINT[question.type]}</p>}

                    {hasPending && (
                      <button className="kd-link-btn center" disabled={busy} onClick={() => void finish()}>
                        还没做完，提前交卷
                      </button>
                    )}
                    </>
                  </div>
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
