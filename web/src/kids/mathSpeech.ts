function readPlaceholder(source: string, offset: number, length: number): string {
  const left = source.slice(Math.max(0, offset - 24), offset).split(/[。！？!?；;，,\n]/).pop()?.trimEnd() ?? '';
  const right = source.slice(offset + length, offset + length + 24).split(/[。！？!?；;，,\n]/)[0].trimStart();
  if (/[\d第+×÷*\/=<>≤≥−-]$/.test(left) || /^(?:[+×÷*\/=<>≤≥−-]|[个只条本张支朵颗道件次人岁秒天页元角分]|分钟|小时|厘米|千米|公斤|平方米)/.test(right)) return '几';
  return /(?:谁|哪位|送给|交给|告诉了|采访了|遇到了|帮助了|由)$/.test(left) || /^(?:一起|一同|说[：:“"]|回答|帮助|负责|(?:和|跟|与).{1,8}(?:一起|一同)|是.{0,8}(?:同桌|同学|老师|朋友|队长|作者|主角))/.test(right) ? '谁' : '几';
}

/** Normalize the spoken form only, keeping the displayed question unchanged. */
export function mathSpeechText(text: string): string {
  let spoken = text.replace(/²/g, '的平方').replace(/³/g, '的立方').normalize('NFKC')
    .replace(/\\(?:\(|\)|\[|\])/g, '')
    .replace(/^\s{0,3}(?:#{1,6}|[-*])\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\([\s_]*\)|_{2,}|[□▢▭]/g, (match, offset: number, source: string) => readPlaceholder(source, offset, match.length))
    .replace(/([\d)])\s*[○◯]\s*(?=[\d(])/g, '$1 空格 ')
    .replace(/\\frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, '$2分之$1')
    .replace(/(\d+)\s*⁄\s*(\d+)/g, '$2分之$1')
    .replace(/(\d+(?:\.\d+)?)\s*%/g, '百分之$1')
    .replace(/(\d)\.(?=\d)/g, '$1点')
    .replace(/(^|[=+×÷(：:，,；;<>≤≥])\s*[-−]\s*(?=\d)/gm, '$1负')
    .replace(/([\d)格几])\s*[-−]\s*(?=[\d(空几])/g, '$1 减 ')
    .replace(/([\d)格几])\s*[xX*]\s*(?=[\d(空几])/g, '$1 乘 ')
    .replace(/([\d)格几])\s*\/\s*(?=[\d(空几])/g, '$1 除以 ')
    .replace(/\^2\b/g, '的平方').replace(/\^3\b/g, '的立方')
    .replace(/\((?=\s*(?:[\d(]|负))/g, '左括号 ')
    .replace(/([\d格几])\s*\)/g, '$1 右括号 ');
  for (const [pattern, reading] of [
    [/\\(?:leq|le)\b|<=|≤/g, '小于等于'], [/\\(?:geq|ge)\b|>=|≥/g, '大于等于'],
    [/\\(?:neq|ne)\b|!=|≠/g, '不等于'], [/\\times\b|×|⋅/g, '乘'],
    [/\\div\b|÷/g, '除以'], [/\\approx\b|≈/g, '约等于'],
    [/\\sqrt\b|√/g, '根号'], [/±/g, '正负'], [/\+/g, '加'],
    [/={1,2}/g, '等于'], [/>/g, '大于'], [/</g, '小于'],
  ] as const) {
    spoken = spoken.replace(pattern, ` ${reading} `);
  }
  return spoken.replace(/[ \t]+/g, ' ').trim();
}

let cancelActive: (() => void) | undefined;

export function playMathSpeech(text: string, finished: () => void, failed: () => void): () => void {
  const spoken = mathSpeechText(text);
  if (!spoken || !('speechSynthesis' in window)) {
    failed();
    return () => {};
  }
  cancelActive?.();
  const synth = window.speechSynthesis;
  const chunks = (spoken.match(/[^。！？；\n]+[。！？；]?/g) || [spoken])
    .flatMap((sentence) => sentence.match(/.{1,120}/gu) || []);
  let index = 0;
  let stopped = false;
  const finish = (error = false) => {
    if (stopped) return;
    stopped = true;
    if (cancelActive === cancel) cancelActive = undefined;
    if (error) failed();
    else finished();
  };
  const cancel = () => {
    if (stopped) return;
    finish();
    synth.cancel();
  };
  const next = () => {
    if (stopped) return;
    if (index >= chunks.length) {
      finish();
      return;
    }
    const utterance = new SpeechSynthesisUtterance(chunks[index++]);
    utterance.lang = 'zh-CN';
    utterance.rate = 0.95;
    const chinese = synth.getVoices().find((voice) => /^zh[-_](?:CN|Hans)/i.test(voice.lang));
    if (chinese) utterance.voice = chinese;
    utterance.onend = next;
    utterance.onerror = () => finish(true);
    try { synth.speak(utterance); } catch { finish(true); }
  };
  cancelActive = cancel;
  next();
  return cancel;
}
