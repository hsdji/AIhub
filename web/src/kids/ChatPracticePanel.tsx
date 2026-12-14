import { useCallback, useEffect, useRef, useState } from 'react';
import {
  kidsApi,
  type AnswerResult,
  type PracticeData,
  type PracticeQuestion,
  type QuestionType,
} from './api';
import type { ChatPracticeCard } from './chatPractice';
import { readPracticePrefs, writePracticePref } from './prefs';

/**
 * 聊天里的内联练习：点选项直接判分，答对按开关自动下一题（默认开），答错停留看解析。
 * 状态放在 useChatPractice 里，面板收起再展开、切题都不丢进度。
 */

const JUDGE_TRUE = ['正确', '对', '是', '√'];
const JUDGE_FALSE = ['错误', '错', '否', '×'];
const LETTER_ONLY = /^[A-Ha-h\s.．、)）(（]*$/;

const TYPE_LABEL: Record<QuestionType, string> = {
  choice: '单选题',
  multi: '多选题',
  fill: '填空题',
  judge: '判断题',
  short: '简答题',
  match: '连线题',
};

const STAR_PATH =
  'M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.4l-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9L12 2.6z';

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

function startsWithLetter(option: string, letter: string) {
  return (
    option.startsWith(`${letter}.`) ||
    option.startsWith(`${letter}、`) ||
    option.startsWith(`${letter}）`) ||
    option.startsWith(`${letter} `)
  );
}

function isOptionPicked(option: string, response: string) {
  if (!response) return false;
  const body = (option || '').trim();
  const tokens = response.split(/[，,、;；｜|\n]+/).map((item) => item.trim()).filter(Boolean);
  if (body && (response.trim() === body || tokens.includes(body))) return true;
  if (!tokens.every((token) => LETTER_ONLY.test(token))) return false;
  const letters = response.toUpperCase().match(/[A-H]/g) || [];
  return letters.some((letter) => startsWithLetter(body, letter));
}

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

/* ---------------- 声音：答对/答错的提示音与语音（和练习页共用一份偏好） ---------------- */

let audioCtx: AudioContext | null = null;
let voicePrimed = false;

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

function chime(mode: 'good' | 'bad') {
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
    } else {
      tone(392, 0, 0.18, 'triangle', 0.04);
      tone(311, 0.14, 0.24, 'triangle', 0.038);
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

/* ---------------- 状态与操作 ---------------- */

export interface ChatPracticeFeedback {
  correct: boolean;
  answer: string;
  explain: string;
  pending: boolean;
  skipped?: boolean;
}

export interface ChatPracticeSession {
  card: ChatPracticeCard;
  messageId: string;
  data: PracticeData | null;
  index: number;
  picked: string;
  blanks: string[];
  feedback: ChatPracticeFeedback | null;
  busy: boolean;
  generating: boolean;
  error: string;
  summary: boolean;
  open: boolean;
  discarded: boolean;
  autoGoing: boolean;
}

export interface ChatPracticeLaunch {
  messageId: string;
  busy: boolean;
  error: string;
}

export interface ChatPracticeApi {
  session: ChatPracticeSession | null;
  launching: ChatPracticeLaunch | null;
  autoNext: boolean;
  setAutoNext: (on: boolean) => void;
  start: (card: ChatPracticeCard, messageId: string) => Promise<void>;
  again: () => Promise<void>;
  submit: (value: string) => Promise<void>;
  submitBlanks: () => Promise<void>;
  skip: () => Promise<void>;
  goNext: () => void;
  jump: (target: number) => void;
  setOpen: (open: boolean) => void;
  setBlank: (order: number, value: string) => void;
  collapse: () => void;
  discard: () => Promise<void>;
  reset: () => void;
}

/** 切题时把输入区复位；已作答的题还原成当时的答案 */
function resetInputFor(item?: PracticeQuestion): { picked: string; blanks: string[] } {
  const answered = item && item.status !== 'skipped' ? item.userAnswer || '' : '';
  const picked = item && (item.type === 'choice' || item.type === 'judge') ? answered : '';
  let blanks: string[] = [];
  if (item && item.type === 'fill') {
    const count = Math.max(item.blanks?.length || 0, 1);
    const parts = answered.split(/[，,、;；]/).map((part) => part.trim());
    blanks = Array.from({ length: count }, (_, i) => parts[i] || '');
  }
  return { picked, blanks };
}

function placeIndex(practice: PracticeData) {
  const target = practice.questions.findIndex((item) => !item.status);
  return target >= 0 ? target : Math.max(practice.questions.length - 1, 0);
}

export function useChatPractice(childId: string): ChatPracticeApi {
  const [session, setSession] = useState<ChatPracticeSession | null>(null);
  const [launching, setLaunching] = useState<ChatPracticeLaunch | null>(null);
  const [autoNext, setAutoNextState] = useState(() => readPracticePrefs().autoNext);
  const sessionRef = useRef<ChatPracticeSession | null>(null);
  const childRef = useRef(childId);
  const advanceRef = useRef<number | null>(null);
  const autoNextRef = useRef(autoNext);

  useEffect(() => {
    childRef.current = childId;
  }, [childId]);
  useEffect(
    () => () => {
      if (advanceRef.current !== null) window.clearTimeout(advanceRef.current);
      stopSpeaking();
    },
    [],
  );

  const commit = useCallback((updater: (s: ChatPracticeSession) => ChatPracticeSession) => {
    const current = sessionRef.current;
    if (!current) return;
    const next = updater(current);
    sessionRef.current = next;
    setSession(next);
  }, []);

  const clearAdvance = useCallback(() => {
    if (advanceRef.current !== null) {
      window.clearTimeout(advanceRef.current);
      advanceRef.current = null;
    }
  }, []);

  const setAutoNext = useCallback((on: boolean) => {
    autoNextRef.current = on;
    setAutoNextState(on);
    writePracticePref('autoNext', on);
  }, []);

  const placeSession = useCallback(
    (next: ChatPracticeSession) => {
      sessionRef.current = next;
      setSession(next);
    },
    [],
  );

  const start = useCallback(
    async (card: ChatPracticeCard, messageId: string) => {
      const id = childRef.current;
      if (!id) return;
      clearAdvance();
      setLaunching({ messageId, busy: true, error: '' });
      try {
        const data = await kidsApi.generatePractice(id, {
          count: Math.min(10, Math.max(3, card.count)),
          // 聊天内联只出能立即判分的题型，简答题仍回练习中心做
          types: ['choice', 'fill', 'judge'],
          difficulty: 2,
          scope: 'now',
          popup: false,
          ...(card.subject ? { subject: card.subject } : {}),
          ...(card.unit ? { knowledge: card.unit.slice(0, 30) } : {}),
        });
        const index = placeIndex(data);
        const input = resetInputFor(data.questions[index]);
        placeSession({
          card,
          messageId,
          data,
          index,
          picked: input.picked,
          blanks: input.blanks,
          feedback: null,
          busy: false,
          generating: false,
          error: '',
          summary: data.questions.every((item) => item.status) && Boolean(data.finished),
          open: true,
          discarded: false,
          autoGoing: false,
        });
        setLaunching({ messageId, busy: false, error: '' });
      } catch (err) {
        setLaunching({
          messageId,
          busy: false,
          error: err instanceof Error ? err.message : '出题没有成功，请稍后再试',
        });
      }
    },
    [clearAdvance, placeSession],
  );

  const again = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    clearAdvance();
    commit((s) => ({
      ...s,
      summary: false,
      data: null,
      index: 0,
      picked: '',
      blanks: [],
      feedback: null,
      generating: true,
      error: '',
      discarded: false,
      autoGoing: false,
    }));
    await start(current.card, current.messageId);
    // 出题失败：session 没被换掉，把「正在出题」收掉并保留错误
    if (sessionRef.current && !sessionRef.current.data) {
      commit((s) => ({
        ...s,
        generating: false,
        error: s.error || '出题没有成功，再试一次吧',
      }));
    }
  }, [clearAdvance, commit, start]);

  const scheduleAdvance = useCallback(() => {
    clearAdvance();
    if (!autoNextRef.current) return;
    const current = sessionRef.current;
    if (!current?.data) return;
    if (!current.data.questions.some((item, i) => i > current.index && !item.status)) return;
    commit((s) => ({ ...s, autoGoing: true }));
    advanceRef.current = window.setTimeout(() => {
      advanceRef.current = null;
      const s = sessionRef.current;
      if (!s?.data) return;
      const after = s.data.questions.findIndex((item, i) => i > s.index && !item.status);
      const target = after >= 0 ? after : s.data.questions.findIndex((item) => !item.status);
      if (target < 0) return;
      const input = resetInputFor(s.data.questions[target]);
      commit((prev) => ({
        ...prev,
        index: target,
        picked: input.picked,
        blanks: input.blanks,
        feedback: null,
        summary: false,
        autoGoing: false,
      }));
    }, 1200);
  }, [clearAdvance, commit]);

  const applyResult = useCallback(
    (result: AnswerResult, submitted: string) => {
      commit((s) => {
        if (!s.data) return s;
        return {
          ...s,
          feedback: {
            correct: result.correct,
            answer: result.answer,
            explain: result.explain,
            pending: false,
          },
          data: {
            ...s.data,
            questions: s.data.questions.map((item, i) =>
              i === s.index
                ? { ...item, status: result.correct ? 'right' : 'wrong', userAnswer: submitted }
                : item,
            ),
            answered: result.progress.answered,
            correct: result.progress.correct,
            skipped: result.progress.skipped,
            finished: result.progress.finished || s.data.finished,
          },
          busy: false,
        };
      });
      if (readPracticePrefs().sound) {
        if (result.correct) {
          chime('good');
          speak('答对啦');
        } else {
          chime('bad');
          speak('啊哦，再想一想');
        }
      }
      if (result.correct) scheduleAdvance();
    },
    [commit, scheduleAdvance],
  );

  const submit = useCallback(
    async (value: string) => {
      const id = childRef.current;
      const current = sessionRef.current;
      if (!id || !current?.data) return;
      const question = current.data.questions[current.index];
      if (!question || question.status || current.busy) return;
      const text = value.trim();
      if (!text) return;
      primeVoice();
      commit((s) => ({ ...s, picked: text, busy: true, error: '', autoGoing: false }));
      try {
        const result = await kidsApi.answerPractice(id, current.data.id, current.index, text);
        applyResult(result, text);
      } catch (err) {
        commit((s) => ({
          ...s,
          busy: false,
          error: err instanceof Error ? err.message : '判分失败，请重试',
        }));
      }
    },
    [applyResult, commit],
  );

  const submitBlanks = useCallback(async () => {
    const current = sessionRef.current;
    if (!current) return;
    const values = current.blanks.map((value) => value.trim());
    if (values.some((value) => !value)) {
      commit((s) => ({ ...s, error: '每个空都要填上才能交' }));
      return;
    }
    await submit(values.join('，'));
  }, [commit, submit]);

  const skip = useCallback(async () => {
    const id = childRef.current;
    const current = sessionRef.current;
    if (!id || !current?.data) return;
    const question = current.data.questions[current.index];
    if (!question || question.status || current.busy) return;
    clearAdvance();
    commit((s) => ({ ...s, busy: true, error: '', autoGoing: false }));
    try {
      const result = await kidsApi.skipPractice(id, current.data.id, current.index);
      commit((s) => {
        if (!s.data) return s;
        return {
          ...s,
          feedback: {
            correct: false,
            answer: result.answer,
            explain: result.explain,
            pending: false,
            skipped: true,
          },
          data: {
            ...s.data,
            questions: s.data.questions.map((item, i) =>
              i === s.index ? { ...item, status: 'skipped', userAnswer: item.userAnswer || '' } : item,
            ),
            answered: result.progress.answered,
            correct: result.progress.correct,
            skipped: result.progress.skipped,
            finished: result.progress.finished || s.data.finished,
          },
          busy: false,
        };
      });
    } catch (err) {
      commit((s) => ({
        ...s,
        busy: false,
        error: err instanceof Error ? err.message : '跳过失败，请重试',
      }));
    }
  }, [clearAdvance, commit]);

  const refresh = useCallback(async (snapshot: ChatPracticeSession) => {
    const id = childRef.current;
    if (!id || !snapshot.data) return;
    try {
      const fresh = await kidsApi.practice(id, snapshot.data.id);
      commit((s) => (s.data && s.data.id === fresh.id ? { ...s, data: fresh } : s));
    } catch {
      // 结算页先用本地计数，拉不到不影响收尾
    }
  }, [commit]);

  const goNext = useCallback(() => {
    clearAdvance();
    commit((s) => {
      if (!s.data) return s;
      const after = s.data.questions.findIndex((item, i) => i > s.index && !item.status);
      if (after >= 0) {
        const input = resetInputFor(s.data.questions[after]);
        return { ...s, index: after, feedback: null, picked: input.picked, blanks: input.blanks, summary: false, autoGoing: false };
      }
      const first = s.data.questions.findIndex((item) => !item.status);
      if (first >= 0) {
        const input = resetInputFor(s.data.questions[first]);
        return { ...s, index: first, feedback: null, picked: input.picked, blanks: input.blanks, summary: false, autoGoing: false };
      }
      return { ...s, summary: true, autoGoing: false };
    });
    const latest = sessionRef.current;
    if (latest?.summary) void refresh(latest);
  }, [clearAdvance, commit, refresh]);

  const jump = useCallback(
    (target: number) => {
      clearAdvance();
      commit((s) => {
        if (!s.data || !s.data.questions[target]) return s;
        const input = resetInputFor(s.data.questions[target]);
        return {
          ...s,
          index: target,
          feedback: null,
          picked: input.picked,
          blanks: input.blanks,
          summary: false,
          autoGoing: false,
        };
      });
    },
    [clearAdvance, commit],
  );

  const setOpen = useCallback(
    (open: boolean) => {
      clearAdvance();
      commit((s) => ({ ...s, open, autoGoing: false }));
    },
    [clearAdvance, commit],
  );

  const setBlank = useCallback(
    (order: number, value: string) => {
      commit((s) => ({
        ...s,
        blanks: s.blanks.map((item, i) => (i === order ? value : item)),
      }));
    },
    [commit],
  );

  const collapse = useCallback(() => {
    clearAdvance();
    commit((s) => ({ ...s, open: false, autoGoing: false }));
  }, [clearAdvance, commit]);

  /** 放弃本次：删掉这组练习（成绩不保留，已经答错写进错题本的会留着），面板收起 */
  const discard = useCallback(async () => {
    const id = childRef.current;
    const current = sessionRef.current;
    clearAdvance();
    if (id && current?.data) {
      commit((s) => ({ ...s, busy: true, open: false, autoGoing: false }));
      try {
        await kidsApi.deletePractice(id, current.data.id);
      } catch {
        // 删不掉也不影响本次作废
      }
    }
    commit((s) => ({
      ...s,
      data: null,
      discarded: true,
      open: false,
      busy: false,
      feedback: null,
      summary: false,
    }));
  }, [clearAdvance, commit]);

  const reset = useCallback(() => {
    clearAdvance();
    stopSpeaking();
    sessionRef.current = null;
    setSession(null);
    setLaunching(null);
  }, [clearAdvance]);

  return {
    session,
    launching,
    autoNext,
    setAutoNext,
    start,
    again,
    submit,
    submitBlanks,
    skip,
    goNext,
    jump,
    setOpen,
    setBlank,
    collapse,
    discard,
    reset,
  };
}

/* ---------------- 卡片 / 芯片 / 面板 ---------------- */

/** AI 气泡下的一张「来一组练习」卡片 */
export function ChatPracticeCardView({
  card,
  session,
  launching,
  launchError,
  onStart,
  onOpen,
  onAgain,
}: {
  card: ChatPracticeCard;
  session: ChatPracticeSession | null;
  launching: boolean;
  launchError: string;
  onStart: () => void;
  onOpen: () => void;
  onAgain: () => void;
}) {
  const total = session?.data?.total ?? card.count;
  let title = '开始练习';
  let busy = false;
  let action = onStart;
  let note = '';
  if (session) {
    if (session.discarded) {
      title = '开始练习';
      note = '已放弃本次练习，没有记成绩';
      action = onStart;
    } else if (session.generating) {
      title = '正在出题…';
      busy = true;
    } else if (session.summary) {
      title = '再来一组';
      action = onAgain;
    } else {
      title = `继续练习 · 第 ${Math.min(session.index + 1, total)}/${total} 题`;
      action = onOpen;
    }
  } else if (launching) {
    title = '正在出题…';
    busy = true;
  }
  const error = launchError || (session && !session.data && !session.generating && !session.discarded ? session.error : '');
  return (
    <div className="kd-cp-card">
      <div className="kd-cp-card-top">
        <span className="kd-cp-badge">{card.unit ? `${card.subject} · ${card.unit}` : `${card.subject}练习`}</span>
        <span className="kd-cp-time">约 1 分钟</span>
        <span className="kd-cp-star">
          <StarIcon /> 答对得星
        </span>
      </div>
      <div className="kd-cp-title">{card.unit ? `${card.unit} · 来一组练习` : `${card.subject} · 来一组练习`}</div>
      <div className="kd-cp-meta">{card.count} 题 · 单选题 / 填空题 / 判断题</div>
      <button className={`kd-cp-start${busy ? ' loading' : ''}`} onClick={action} disabled={busy}>
        {busy && <span className="kd-cp-spin" />}
        {title}
      </button>
      {error && <div className="kd-cp-card-error">{error}</div>}
      {note && <div className="kd-cp-card-note">{note}</div>}
    </div>
  );
}

/** 收起后浮在输入框上方的「继续练习」芯片 */
export function ChatPracticeDock({ practice }: { practice: ChatPracticeApi }) {
  const session = practice.session;
  if (!session || !session.data || session.open || session.summary || session.discarded) return null;
  const total = session.data.total;
  return (
    <div className="kd-cp-dock-wrap">
      <button className="kd-cp-dock" onClick={() => practice.setOpen(true)}>
        ▶ 继续练习 · 第 {session.index + 1}/{total} 题
      </button>
    </div>
  );
}

function dotsOf(session: ChatPracticeSession) {
  const total = session.data?.total ?? Math.max(session.card.count, 1);
  const questions = session.data?.questions ?? [];
  return Array.from({ length: Math.max(total, 1) }, (_, order) => {
    if (order === session.index) return 'now';
    const item = questions[order];
    if (!item) return '';
    if (item.status === 'right') return 'done';
    if (item.status === 'wrong') return 'bad';
    if (item.status === 'skipped') return 'skip';
    return '';
  });
}

function blankStates(question: PracticeQuestion): string[] {
  if (!question.status || question.status === 'skipped') return [];
  const blanks = question.blanks || [];
  if (question.status === 'right') return blanks.map(() => 'right');
  const mine = (question.userAnswer || '').split(/[，,、;；]/);
  return blanks.map((alts, order) => {
    if (!alts.length || !(mine[order] || '').trim()) return '';
    return alts.some((alt) => normBlank(alt) === normBlank(mine[order])) ? 'right' : 'wrong';
  });
}

/** 聊天里的答题面板：点选项直接判分，答对按开关自动下一题，答错停留看解析 */
export function ChatPracticePanel({
  practice,
  onNeedsScroll,
}: {
  practice: ChatPracticeApi;
  onNeedsScroll?: () => void;
}) {
  const session = practice.session;
  const [askClose, setAskClose] = useState(false);
  const question = session?.data?.questions[session.index] ?? null;
  const scrollKey = `${session?.open}-${session?.index}-${session?.summary}-${session?.feedback ? '1' : '0'}-${session?.autoGoing}`;

  useEffect(() => {
    if (session?.open) onNeedsScroll?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollKey]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.body.classList.toggle('kd-cp-modal-open', askClose);
    return () => document.body.classList.remove('kd-cp-modal-open');
  }, [askClose]);

  if (!session?.open) return null;

  const total = session.data?.total ?? session.card.count;
  const choose = (value: string) => {
    if (!question || question.status || session.busy) return;
    void practice.submit(value);
  };

  const summaryView = () => {
    const practiceData = session.data;
    const done = practiceData?.correct ?? 0;
    const totalCount = practiceData?.total ?? session.card.count;
    const skipped = practiceData?.skipped ?? 0;
    const stars = practiceData?.questions.filter((item) => item.status === 'right').length ?? done;
    return (
      <div className="kd-cp-panel kd-cp-done">
        <div className="kd-cp-trophy" aria-hidden>
          🏆
        </div>
        <h3>{done === totalCount && totalCount > 0 ? '全对，太厉害啦！' : '太棒了，做完啦！'}</h3>
        {practiceData && (
          <div className="kd-cp-stars">
            {practiceData.questions.map((item, i) => (
              <span
                key={i}
                className={`kd-cp-star-dot ${
                  item.status === 'right' ? 'on' : item.status === 'wrong' ? 'bad' : ''
                }`}
              >
                <StarIcon />
              </span>
            ))}
          </div>
        )}
        <div className="kd-cp-done-main">
          答对 <b>{done}/{totalCount}</b> 题 · 星星 <b>+{stars}</b> 已进账
        </div>
        <div className="kd-cp-done-sub">
          {done === totalCount && totalCount > 0
            ? '全对！这些知识点已经很稳了。'
            : skipped > 0
              ? '跳过的题没算进错题本，想补就再来一组。'
              : '答错的题已经回到错题本，过两天再练一次。'}
        </div>
        <div className="kd-cp-done-actions">
          <button className="back" onClick={practice.collapse}>
            回到聊天
          </button>
          <button className="again" disabled={session.generating} onClick={() => void practice.again()}>
            {session.generating ? '正在出题…' : '再来一组'}
          </button>
        </div>
      </div>
    );
  };

  const loadingView = () => (
    <div className="kd-cp-panel kd-cp-loading">
      <span className="kd-cp-spin" />
      <span>
        正在按{session.card.subject} · {session.card.unit || '当前进度'}出 {session.card.count} 道题…
      </span>
    </div>
  );

  const errorView = () => (
    <div className="kd-cp-panel kd-cp-fail">
      <b>出题没成功，再试一次吧</b>
      {session.error && <span>{session.error}</span>}
      <div className="kd-cp-fail-actions">
        <button className="retry" onClick={() => void practice.again()}>
          再试一次
        </button>
        <button className="back" onClick={practice.collapse}>
          回到聊天
        </button>
      </div>
    </div>
  );

  const exerciseView = () => {
    if (!question) return null;
    const compare = isCompareSymbolQuestion(question);
    const locked = Boolean(question.status) || session.busy;
    const fillAlts = question.type === 'fill' ? question.blanks || [] : [];
    const multiBlank = fillAlts.length >= 2;
    const states = blankStates(question);
    const fillLocked = locked;
    const blankInput = (order: number) => {
      const alts = fillAlts[order] || [];
      const mode = blankModeOf(alts);
      const state = states[order] || '';
      return (
        <span key={`blank-${order}`} className={`kd-cp-blank ${state}`}>
          <input
            value={session.blanks[order] || ''}
            disabled={fillLocked}
            inputMode={mode === 'numeric' ? 'numeric' : 'text'}
            pattern={mode === 'numeric' ? '[0-9]*' : undefined}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder={fillAlts.length > 1 ? `第 ${order + 1} 空` : '填答案'}
            onChange={(e) => practice.setBlank(order, e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || fillLocked) return;
              e.preventDefault();
              void practice.submitBlanks();
            }}
          />
          {!fillLocked && <span className="kd-cp-kb">{mode === 'numeric' ? '123' : 'abc'}</span>}
        </span>
      );
    };

    return (
      <div className="kd-cp-panel">
        <div className="kd-cp-head">
          <span className="kd-cp-pill">{session.card.subject}练习</span>
          <span className="kd-cp-pos">
            第 <b>{Math.min(session.index + 1, total)}</b>/{total} 题
          </span>
          <button className="kd-cp-close" aria-label="收起练习" onClick={() => setAskClose(true)}>
            ✕
          </button>
        </div>
        <div className="kd-cp-mid">
          <div className="kd-cp-dots" aria-label="这一组题目">
            {dotsOf(session).map((state, order) => (
              <button
                key={order}
                className={`kd-cp-dot ${state}`}
                aria-label={`第 ${order + 1} 题`}
                disabled={!session.data}
                onClick={() => practice.jump(order)}
              />
            ))}
          </div>
          <label className="kd-cp-auto">
            <input
              type="checkbox"
              checked={practice.autoNext}
              onChange={(e) => practice.setAutoNext(e.target.checked)}
            />
            <span className="track" />
            答对自动下一题
          </label>
        </div>

        <div className="kd-cp-qcard">
          <span className="kd-cp-qlabel">{compare ? '比大小' : TYPE_LABEL[question.type] || '练习'}</span>
          <div className="kd-cp-qtext">{question.q}</div>
        </div>

        {compare ? (
          <div className="kd-cp-compare">
            {question.options.map((option) => {
              const state = optionState(question, option, session.picked);
              return (
                <button
                  key={option}
                  className={`kd-cp-symbol ${state}`}
                  disabled={locked && !state}
                  onClick={() => choose(option)}
                >
                  {option}
                </button>
              );
            })}
          </div>
        ) : question.type === 'judge' ? (
          <div className="kd-cp-judge">
            {(question.options.length === 2 ? question.options : ['正确', '错误']).map((option) => {
              const state = optionState(question, option, session.picked);
              const truthy = judgeOptionIsTrue(option);
              return (
                <button
                  key={option}
                  className={`kd-cp-judge-btn ${state}`}
                  disabled={locked && !state}
                  onClick={() => choose(option)}
                >
                  <span className="mark">{truthy ? '✓' : '✕'}</span>
                  <span>{option}</span>
                </button>
              );
            })}
          </div>
        ) : question.type === 'fill' ? (
          fillAlts.length > 0 ? (
            <>
              <div className={`kd-cp-fill ${multiBlank ? 'multi' : ''}`}>
                {fillAlts.map((_, order) => (
                  <span key={order} className="kd-cp-fill-slot">
                    {multiBlank && <small>第 {order + 1} 空</small>}
                    {blankInput(order)}
                  </span>
                ))}
              </div>
              {!fillLocked && (
                <button
                  className="kd-cp-fill-submit"
                  disabled={session.busy}
                  onClick={() => void practice.submitBlanks()}
                >
                  {session.busy ? '正在看…' : multiBlank ? '填好了，提交答案' : '确定'}
                </button>
              )}
            </>
          ) : (
            <>
              <div className="kd-cp-fill single">
                <span className="kd-cp-fill-slot">{blankInput(0)}</span>
              </div>
              {!fillLocked && (
                <button
                  className="kd-cp-fill-submit"
                  disabled={session.busy}
                  onClick={() => void practice.submitBlanks()}
                >
                  {session.busy ? '正在看…' : '确定'}
                </button>
              )}
            </>
          )
        ) : (
          <div className="kd-cp-options">
            {question.options.map((option, optionIndex) => {
              const state = optionState(question, option, session.picked);
              return (
                <button
                  key={option}
                  className={`kd-cp-option ${state}`}
                  disabled={locked && !state}
                  onClick={() => choose(option)}
                >
                  <span className="letter">{'ABCDEFGH'[optionIndex]}</span>
                  <span className="text">{option}</span>
                  <span className="box">{state === 'right' ? '✓' : state === 'wrong' ? '✕' : ''}</span>
                </button>
              );
            })}
            {!question.options.length && (
              <div className="kd-cp-error">这道题的选项没带出来，点「先跳过」换下一题。</div>
            )}
          </div>
        )}

        {session.feedback && (
          <div
            className={`kd-cp-feedback ${
              session.feedback.skipped ? 'skip' : session.feedback.correct ? 'ok' : 'bad'
            }`}
          >
            <div className="kd-cp-fb-title">
              {session.feedback.skipped ? '🙂 先放着，这道题不算错题' : session.feedback.correct ? '🎉 答对啦！' : '💡 这次没答对'}
            </div>
            {!session.feedback.correct && !session.feedback.skipped && (
              <div className="kd-cp-fb-answer">正确答案：{displayAnswer(question, session.feedback.answer)}</div>
            )}
            {session.feedback.explain && <div className="kd-cp-fb-explain">{session.feedback.explain}</div>}
            {session.autoGoing && (
              <>
                <div className="kd-cp-autobar" key={`auto-${session.index}`}>
                  <i />
                </div>
                <div className="kd-cp-fb-hint">马上自动到下一题，也可以直接点</div>
              </>
            )}
          </div>
        )}
        {!session.feedback && session.error && <div className="kd-cp-error">{session.error}</div>}
        {session.feedback && session.error && <div className="kd-cp-error">{session.error}</div>}

        <div className="kd-cp-foot">
          {!question.status ? (
            <button className="kd-cp-ghost" disabled={session.busy} onClick={() => void practice.skip()}>
              先跳过
            </button>
          ) : (
            <button className="kd-cp-next" onClick={practice.goNext}>
              {session.index + 1 >= total ? '看结果' : '下一题'}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      {session.summary ? summaryView() : question ? exerciseView() : session.generating ? loadingView() : errorView()}
      {askClose && (
        <div className="kd-cp-mask" onClick={() => setAskClose(false)}>
          <div className="kd-cp-sheet" onClick={(e) => e.stopPropagation()}>
            <h3>练习还做到一半</h3>
            <p>收起后进度会保留，聊天里点「继续练习」就能接着做。放弃后这次练习作废、不记成绩；已经答错的题会留在错题本。</p>
            <button
              className="hold"
              onClick={() => {
                setAskClose(false);
                practice.collapse();
              }}
            >
              先收起，等会儿继续
            </button>
            <button
              className="quit"
              onClick={() => {
                setAskClose(false);
                void practice.discard();
              }}
            >
              放弃本次练习
            </button>
            <button className="plain" onClick={() => setAskClose(false)}>
              继续答题
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function optionState(question: PracticeQuestion, option: string, picked: string) {
  if (!question.status) return picked === option ? 'picked' : '';
  if (question.status === 'skipped') return '';
  if (isOptionPicked(option, question.answer)) return 'right';
  if (isOptionPicked(option, question.userAnswer)) return 'wrong';
  return '';
}
