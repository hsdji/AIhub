import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ANIM_LABEL, kidsApi, type AnimSpec } from './api';

const DURATION = 12;
const SOUND_KEY = 'kd.anim.sound';
const CN = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

function cn(n: number): string {
  if (n < 10) return CN[n];
  if (n < 20) return `十${n % 10 ? CN[n % 10] : ''}`;
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return `${CN[tens]}十${ones ? CN[ones] : ''}`;
}

function canSpeak(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

function speak(text: string): void {
  if (!canSpeak()) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = 'zh-CN';
  utter.rate = 0.95;
  window.speechSynthesis.speak(utter);
}

function stopSpeak(): void {
  if (canSpeak()) window.speechSynthesis.cancel();
}

function readSound(): boolean {
  try {
    return window.localStorage.getItem(SOUND_KEY) !== 'off';
  } catch {
    return true;
  }
}

function writeSound(on: boolean): void {
  try {
    window.localStorage.setItem(SOUND_KEY, on ? 'on' : 'off');
  } catch {
    // 本地存储不可用时只在本次生效
  }
}

function vars(value: Record<string, string | number>): CSSProperties {
  return value as CSSProperties;
}

function fmt(clock: number): string {
  const sec = Math.min(DURATION, Math.round(clock));
  return `0:${String(sec).padStart(2, '0')}`;
}

function mulPhrase(a: number, b: number): string {
  const low = Math.min(a, b);
  const high = Math.max(a, b);
  const product = a * b;
  return `${CN[low]}${CN[high]}${product < 10 ? '得' : ''}${cn(product)}`;
}

interface Caption {
  text: string;
  say: string;
}

function captionsFor(spec: AnimSpec): Caption[] {
  if (spec.tpl === 'make10') {
    const need = 10 - spec.a;
    const left = spec.b - need;
    const sum = spec.a + spec.b;
    return [
      { text: `先看 ${spec.a} 颗：还差 ${need} 颗就凑成 10。`, say: `先看${cn(spec.a)}颗，还差${cn(need)}颗就凑成十。` },
      {
        text: `从 ${spec.b} 颗里拿出 ${need} 颗，把十格补满。`,
        say: `从${cn(spec.b)}颗里拿出${cn(need)}颗，把十格补满。`,
      },
      { text: `十格满了，外面还剩 ${left} 颗。`, say: `十格满了，外面还剩${cn(left)}颗。` },
      {
        text: `${spec.a} + ${spec.b} = ${sum}。凑十法：先凑满 10，再加剩下的。`,
        say: `${cn(spec.a)}加${cn(spec.b)}等于${cn(sum)}。先凑满十，再加剩下的。`,
      },
    ];
  }
  if (spec.tpl === 'break10') {
    const ones = spec.total - 10;
    const left = 10 - spec.minus;
    const result = spec.total - spec.minus;
    return [
      {
        text: `${spec.total} 减 ${spec.minus}，个位 ${ones} 不够减，先把 ${spec.total} 分成 10 和 ${ones}。`,
        say: `${cn(spec.total)}减${cn(spec.minus)}，个位${cn(ones)}不够减，先把${cn(spec.total)}分成十和${cn(ones)}。`,
      },
      {
        text: `从 10 里减去 ${spec.minus}：10 − ${spec.minus} = ${left}。`,
        say: `从十里减去${cn(spec.minus)}，等于${cn(left)}。`,
      },
      {
        text: `剩下的 ${left} 加回原来的 ${ones}：${left} + ${ones} = ${result}。`,
        say: `${cn(left)}加${cn(ones)}等于${cn(result)}。`,
      },
      {
        text: `所以 ${spec.total} − ${spec.minus} = ${result}。破十法：先拆十，再合起来。`,
        say: `所以${cn(spec.total)}减${cn(spec.minus)}等于${cn(result)}。破十法，先拆十，再合起来。`,
      },
    ];
  }
  if (spec.tpl === 'mul') {
    const product = spec.a * spec.b;
    const phrase = mulPhrase(spec.a, spec.b);
    return [
      {
        text: `每行 ${spec.a} 个，一共 ${spec.b} 行，也就是 ${spec.b} 个 ${spec.a}。`,
        say: `每行${cn(spec.a)}个，一共${cn(spec.b)}行，也就是${cn(spec.b)}个${cn(spec.a)}。`,
      },
      {
        text: `${spec.b} 个 ${spec.a} 加起来，就是 ${product} 个。`,
        say: `${cn(spec.b)}个${cn(spec.a)}加起来，就是${cn(product)}个。`,
      },
      { text: `用口诀更快：${phrase}。`, say: `用口诀更快，${phrase}。` },
      {
        text: `所以 ${spec.a} × ${spec.b} = ${product}。`,
        say: `所以${cn(spec.a)}乘${cn(spec.b)}等于${cn(product)}。`,
      },
    ];
  }
  const [top, left, right] = spec.nodes;
  const pairSum = spec.pairs.topLeft + spec.pairs.topRight + spec.pairs.bottom;
  const label = `${top.label}+${left.label}+${right.label}`;
  return [
    { text: '三个式子两两相加，先把三条边合起来看。', say: '三个式子两两相加，先把三条边合起来看。' },
    {
      text: `三条边相加：${spec.pairs.topLeft} + ${spec.pairs.bottom} + ${spec.pairs.topRight} = ${pairSum}。每个数都数了两遍。`,
      say: `三条边相加，${cn(spec.pairs.topLeft)}加${cn(spec.pairs.bottom)}加${cn(spec.pairs.topRight)}等于${cn(pairSum)}。每个数都数了两遍。`,
    },
    {
      text: `2 份 ${label} = ${pairSum}，一份就是 ${spec.total}。`,
      say: `两份${left.label}加${top.label}加${right.label}等于${cn(pairSum)}，一份就是${cn(spec.total)}。`,
    },
    {
      text: `用 ${spec.total} 减去两两的和：${top.label} = ${top.value}，${left.label} = ${left.value}，${right.label} = ${right.value}。`,
      say: `用${cn(spec.total)}减去两两的和，${top.label}是${cn(top.value)}，${left.label}是${cn(left.value)}，${right.label}是${cn(right.value)}。`,
    },
  ];
}

function exprOf(spec: AnimSpec): string {
  if (spec.tpl === 'make10') return `${spec.a} + ${spec.b} = ?`;
  if (spec.tpl === 'break10') return `${spec.total} − ${spec.minus} = ?`;
  if (spec.tpl === 'mul') return `${spec.a} × ${spec.b} = ?`;
  const [top, left, right] = spec.nodes;
  return `${top.label}+${left.label}=${spec.pairs.topLeft} · ${left.label}+${right.label}=${spec.pairs.bottom} · ${top.label}+${right.label}=${spec.pairs.topRight}`;
}

function specOk(spec: AnimSpec | null | undefined): spec is AnimSpec {
  if (!spec) return false;
  if (spec.tpl === 'make10') {
    return spec.a >= 1 && spec.a <= 9 && spec.b >= 1 && spec.b <= 9 && spec.a + spec.b > 10;
  }
  if (spec.tpl === 'break10') {
    return (
      spec.total >= 11 &&
      spec.total <= 18 &&
      spec.minus >= 1 &&
      spec.minus <= 9 &&
      spec.total % 10 < spec.minus
    );
  }
  if (spec.tpl === 'mul') return spec.a >= 2 && spec.a <= 9 && spec.b >= 2 && spec.b <= 9;
  return (
    spec.nodes.length === 3 &&
    spec.nodes.every((node) => node.value > 0) &&
    spec.pairs.topLeft > 0 &&
    spec.pairs.topRight > 0 &&
    spec.pairs.bottom > 0
  );
}

/** 数字加粗，题面里的 10、3 这些小数字一眼能看见 */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\d+)/g).map((part, index) =>
        /^\d+$/.test(part) ? <b key={index}>{part}</b> : <span key={index}>{part}</span>,
      )}
    </>
  );
}

/* ------------------------------- 十个格子与糖果 ------------------------------ */

function Make10Board({ spec }: { spec: Extract<AnimSpec, { tpl: 'make10' }> }) {
  const { a, b } = spec;
  const sum = a + b;
  const need = 10 - a;
  const left = b - need;
  const step = Math.min(0.26, 1.5 / Math.max(1, need));
  const gridX = 19;
  const pileY = 104;
  const pileW = b * 20 + Math.max(0, b - 1) * 8;
  const pileX = (272 - pileW) / 2;
  const cellCenter = (index: number) => ({
    x: gridX + (index % 5) * 48 + 21,
    y: (index >= 5 ? 48 : 0) + 21,
  });
  const flights = Array.from({ length: need }, (_, k) => {
    const fromIndex = b - need + k;
    const sx = pileX + fromIndex * 28 + 10;
    const sy = pileY + 10;
    const target = cellCenter(a + k);
    return { sx, sy, dx: target.x - sx, dy: target.y - sy, delay: k * step };
  });
  const confetti = Array.from({ length: 12 }, (_, index) => index);

  return (
    <>
      <div className="kd-m10-q">
        <b>{a}</b> + <b>{b}</b> = <i>?</i>
      </div>
      <div className="kd-m10-layer">
        <div className="kd-m10-grid">
          {Array.from({ length: 10 }, (_, index) => {
            const filled = index < a;
            const will = index >= a;
            return (
              <span key={index} className={`kd-m10-cell ${filled ? 'filled' : ''} ${will ? 'will' : ''}`}>
                {filled && <i className="kd-m10-candy" />}
                {will && (
                  <i
                    className="kd-m10-candy drop"
                    style={vars({ '--ad': `${0.55 + (index - a) * step}s` })}
                  />
                )}
              </span>
            );
          })}
        </div>
        <div className="kd-m10-pile" style={{ left: pileX, top: pileY }}>
          {Array.from({ length: b }, (_, index) => (
            <i key={index} className={`kd-m10-candy ${index >= b - need ? 'sent' : ''}`} />
          ))}
        </div>
        {flights.map((flight, index) => (
          <i
            key={index}
            className="kd-m10-fly"
            style={vars({
              left: `${flight.sx - 10}px`,
              top: `${flight.sy - 10}px`,
              '--dx': `${flight.dx}px`,
              '--dy': `${flight.dy}px`,
              '--fd': `${flight.delay}s`,
            })}
          />
        ))}
        <div className="kd-m10-stamp">✓ 凑成 10</div>
      </div>
      <div className="kd-m10-stage">
        <div className="kd-m10-rest">
          十格满了，外面还剩 <b>{left}</b> 颗
        </div>
        <div className="kd-m10-ans">
          <span>
            {a} + {b} =
          </span>
          <b>{sum}</b>
        </div>
      </div>
      <div className="kd-anim-fx">
        {confetti.map((index) => (
          <i key={index} className={`c${index % 4}`} />
        ))}
      </div>
    </>
  );
}

function Break10Board({ spec }: { spec: Extract<AnimSpec, { tpl: 'break10' }> }) {
  const { total, minus } = spec;
  const ones = total - 10;
  const left = 10 - minus;
  const result = total - minus;
  const confetti = Array.from({ length: 10 }, (_, index) => index);

  return (
    <>
      <div className="kd-m10-q">
        <b>{total}</b> − <b>{minus}</b> = <i>?</i>
      </div>
      <div className="kd-m10-layer kd-b10-layer">
        <div className="kd-m10-grid">
          {Array.from({ length: 10 }, (_, index) => (
            <span key={index} className={`kd-m10-cell filled ${index >= 10 - minus ? 'gone' : ''}`}>
              <i className="kd-m10-candy" />
            </span>
          ))}
        </div>
        <div className="kd-b10-ones">
          <em>{ones} 个一</em>
          <span>
            {Array.from({ length: ones }, (_, index) => (
              <i key={index} className="kd-m10-candy" />
            ))}
          </span>
        </div>
        <div className="kd-b10-mark">
          <span>10</span>
          <i>拆</i>
          <span>{ones}</span>
        </div>
      </div>
      <div className="kd-b10-stage">
        <div className="kd-b10-row r1">
          <span>{total} = 10 + {ones}</span>
        </div>
        <div className="kd-b10-row r2">
          <span>
            10 − {minus} = <b>{left}</b>
          </span>
        </div>
        <div className="kd-b10-row r3">
          <span>
            {left} + {ones} = <b>{result}</b>
          </span>
        </div>
        <div className="kd-b10-badge">✓ {total} − {minus} = {result}</div>
      </div>
      <div className="kd-anim-fx">
        {confetti.map((index) => (
          <i key={index} className={`c${index % 4}`} />
        ))}
      </div>
    </>
  );
}

function MulBoard({ spec }: { spec: Extract<AnimSpec, { tpl: 'mul' }> }) {
  const { a, b } = spec;
  const product = a * b;
  const phrase = mulPhrase(a, b);
  const confetti = Array.from({ length: 12 }, (_, index) => index);

  return (
    <>
      <div className="kd-m10-q">
        <b>{a}</b> × <b>{b}</b> = <i>?</i>
      </div>
      <div className="kd-mul-layer">
        <div className="kd-mul-grid" style={vars({ '--cols': a })}>
          {Array.from({ length: b }, (_, row) => (
            <div className="kd-mul-row" key={row} style={vars({ '--rd': `${row * 0.16}s` })}>
              {Array.from({ length: a }, (_, col) => (
                <i key={col} />
              ))}
            </div>
          ))}
        </div>
        <div className="kd-mul-tag">
          每行 <b>{a}</b> 个 · 共 <b>{b}</b> 行
        </div>
      </div>
      <div className="kd-mul-stage">
        <div className="kd-mul-say">
          {b} 个 {a} 相加 = <b>{product}</b>
        </div>
        <div className="kd-mul-phrase">{phrase}</div>
        <div className="kd-mul-ans">
          {a} × {b} = <b>{product}</b>
        </div>
      </div>
      <div className="kd-anim-fx">
        {confetti.map((index) => (
          <i key={index} className={`c${index % 4}`} />
        ))}
      </div>
    </>
  );
}

function PairSumBoard({ spec }: { spec: Extract<AnimSpec, { tpl: 'pairsum' }> }) {
  const [top, left, right] = spec.nodes;
  const { topLeft, topRight, bottom } = spec.pairs;
  const pairSum = topLeft + topRight + bottom;
  const label = `${top.label}+${left.label}+${right.label}`;
  const confetti = Array.from({ length: 10 }, (_, index) => index);

  return (
    <>
      <div className="kd-pair-q">
        {top.label}+{left.label}={topLeft} · {left.label}+{right.label}={bottom} · {top.label}+
        {right.label}={topRight}
      </div>
      <div className="kd-pair-wrap">
        <svg className="kd-pair-lines" width="272" height="206" viewBox="0 0 272 206" fill="none">
          <polygon
            points="136,29 43,177 229,177"
            stroke="#E9D8B8"
            strokeWidth="2"
            strokeDasharray="5 7"
            strokeLinejoin="round"
          />
        </svg>
        <div className="kd-pair-node n0">
          <b>{top.label}</b>
          <i>?</i>
          <em>= {top.value}</em>
        </div>
        <div className="kd-pair-node n1">
          <b>{left.label}</b>
          <i>?</i>
          <em>= {left.value}</em>
        </div>
        <div className="kd-pair-node n2">
          <b>{right.label}</b>
          <i>?</i>
          <em>= {right.value}</em>
        </div>
        <div className="kd-pair-edge e0">
          <em>
            {top.label}+{left.label}
          </em>
          {topLeft}
        </div>
        <div className="kd-pair-edge e1">
          <em>
            {top.label}+{right.label}
          </em>
          {topRight}
        </div>
        <div className="kd-pair-edge e2">
          <em>
            {left.label}+{right.label}
          </em>
          {bottom}
        </div>
      </div>
      <div className="kd-pair-stage">
        <div className="kd-pair-sum">
          <span>{topLeft}</span>
          <i>+</i>
          <span>{bottom}</span>
          <i>+</i>
          <span>{topRight}</span>
          <i>=</i>
          <b>{pairSum}</b>
        </div>
        <div className="kd-pair-note">
          每个数都数了两遍 → <b>2 份 {label} = {pairSum}</b>
        </div>
        <div className="kd-pair-half">
          <span>{pairSum} ÷ 2 =</span>
          <b>{spec.total}</b>
          <em>{label}</em>
        </div>
        <div className="kd-pair-subs">
          <span className="s0">
            <em>
              {spec.total}−{bottom}={top.value}
            </em>
            <b>{top.label}</b>
          </span>
          <span className="s1">
            <em>
              {spec.total}−{topRight}={left.value}
            </em>
            <b>{left.label}</b>
          </span>
          <span className="s2">
            <em>
              {spec.total}−{topLeft}={right.value}
            </em>
            <b>{right.label}</b>
          </span>
        </div>
        <div className="kd-pair-badge">
          ✓ {top.label}={top.value} · {left.label}={left.value} · {right.label}={right.value}
        </div>
      </div>
      <div className="kd-anim-fx">
        {confetti.map((index) => (
          <i key={index} className={`c${index % 4}`} />
        ))}
      </div>
    </>
  );
}

/* ----------------------------------- 播放器 ---------------------------------- */

export default function AskAnim({
  childId,
  spec,
  sessionId,
  messageId,
  onClose,
  onRetry,
}: {
  childId: string;
  spec: AnimSpec;
  sessionId?: string;
  messageId?: string;
  onClose: () => void;
  onRetry?: () => void;
}) {
  const [clock, setClock] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [sound, setSound] = useState(readSound);
  const [speechOk] = useState(canSpeak);
  const [runId, setRunId] = useState(0);
  const soundRef = useRef(sound);
  const loggedRef = useRef(false);
  soundRef.current = sound;

  const caps = useMemo(() => captionsFor(spec), [spec]);
  const scene = Math.min(3, Math.floor(clock / 3));
  const atEnd = clock >= DURATION;

  useEffect(() => {
    if (!playing || atEnd) return;
    const timer = window.setInterval(() => {
      setClock((value) => Math.min(DURATION, Math.round((value + 0.1) * 10) / 10));
    }, 100);
    return () => window.clearInterval(timer);
  }, [playing, atEnd]);

  useEffect(() => {
    if (atEnd) {
      setPlaying(false);
      stopSpeak();
    }
  }, [atEnd]);

  useEffect(() => {
    if (!playing) return;
    if (soundRef.current) speak(caps[scene].say);
    // 只在换段时朗读，暂停/恢复由按钮单独处理
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, runId]);

  useEffect(() => () => stopSpeak(), []);

  useEffect(() => {
    if (scene < 3 || loggedRef.current) return;
    loggedRef.current = true;
    kidsApi.animView(childId, { sessionId, messageId, tpl: spec.tpl }).catch(() => undefined);
  }, [scene, childId, sessionId, messageId, spec.tpl]);

  const close = () => {
    stopSpeak();
    onClose();
  };

  const togglePlay = () => {
    if (atEnd) {
      replay();
      return;
    }
    if (playing) {
      setPlaying(false);
      stopSpeak();
    } else {
      setPlaying(true);
      if (sound) speak(caps[scene].say);
    }
  };

  const replay = () => {
    stopSpeak();
    setRunId((value) => value + 1);
    setClock(0);
    setPlaying(true);
  };

  const toggleSound = () => {
    const next = !sound;
    setSound(next);
    writeSound(next);
    if (!next) stopSpeak();
    else if (playing) speak(caps[scene].say);
  };

  if (!specOk(spec)) {
    return (
      <div className="kd-anim">
        <div className="kd-anim-head">
          <button className="kd-anim-round" onClick={close} aria-label="关闭">
            ✕
          </button>
          <div className="kd-anim-title">
            <b>动画讲解</b>
            <small>这道题的动画暂时放不出来</small>
          </div>
          <span style={{ width: 38 }} />
        </div>
        <div className="kd-anim-fail">
          <b>没关系，文字讲解还在</b>
          <p>这段动画的数据不完整，先看文字里的步骤，也一样能讲明白。</p>
          {onRetry && (
            <button className="kd-btn sun" onClick={onRetry}>
              重试一次
            </button>
          )}
          <button className={onRetry ? 'kd-btn ghost' : 'kd-btn sun'} onClick={close}>
            回到文字讲解
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`kd-anim ${playing ? '' : 'paused'}`}>
      <div className="kd-anim-head">
        <button className="kd-anim-round" onClick={close} aria-label="关闭">
          ✕
        </button>
        <div className="kd-anim-title">
          <b>动画讲解</b>
          <small>
            {ANIM_LABEL[spec.tpl]} · {exprOf(spec)}
          </small>
        </div>
        <button
          className={`kd-anim-snd ${sound && speechOk ? 'on' : ''}`}
          onClick={toggleSound}
          disabled={!speechOk}
          title={speechOk ? (sound ? '关闭声音' : '打开声音') : '这个浏览器不能朗读，字幕会一直显示'}
          aria-label={sound ? '关闭声音' : '打开声音'}
        >
          {sound && speechOk ? '🔊' : '🔇'}
        </button>
      </div>

      <div className="kd-anim-board" key={`${runId}-${spec.tpl}`}>
        <div className={`kd-anim-inner scene-${scene + 1} tpl-${spec.tpl}`}>
          {spec.tpl === 'make10' && <Make10Board spec={spec} />}
          {spec.tpl === 'break10' && <Break10Board spec={spec} />}
          {spec.tpl === 'mul' && <MulBoard spec={spec} />}
          {spec.tpl === 'pairsum' && <PairSumBoard spec={spec} />}
        </div>
      </div>

      <div className="kd-anim-cap">
        <Rich text={caps[scene].text} />
      </div>

      <div className="kd-anim-ctrl">
        <button className="kd-anim-round" onClick={togglePlay} aria-label={playing ? '暂停' : '播放'}>
          {playing ? '❚❚' : '▶'}
        </button>
        <div className="kd-anim-bar">
          <i style={{ width: `${Math.min(100, (clock / DURATION) * 100)}%` }} />
        </div>
        <span className="kd-anim-time">
          {fmt(clock)} / 0:12
        </span>
        <button className="kd-anim-round" onClick={replay} aria-label="重播">
          ↻
        </button>
      </div>

      <button className="kd-anim-done" onClick={close}>
        看懂了
      </button>
    </div>
  );
}