import { useState } from 'react';

export function readPreference(key: string, fallback: string) {
  try { return localStorage.getItem(`aihub:${key}`) || fallback; } catch { return fallback; }
}
export function applyPreferences() {
  document.documentElement.dataset.theme = readPreference('theme', 'dark');
  document.documentElement.dataset.textSize = readPreference('text-size', 'normal');
}
export default function Preferences() {
  const [theme, setTheme] = useState(() => readPreference('theme', 'dark'));
  const [textSize, setTextSize] = useState(() => readPreference('text-size', 'normal'));
  const [sendKey, setSendKey] = useState(() => readPreference('send-key', 'enter'));
  const save = (key: string, value: string, setter: (value: string) => void) => {
    setter(value);
    try { localStorage.setItem(`aihub:${key}`, value); } catch { /* private mode */ }
    applyPreferences();
  };
  return <section className="panel" id="preferences">
    <header className="panel-head"><div><h2>阅读与输入</h2><span className="muted">即时生效，仅保存在当前浏览器。</span></div></header>
    <div className="preference-grid">
      <label className="field"><span>界面主题</span><select value={theme} onChange={e => save('theme', e.target.value, setTheme)}><option value="dark">深色</option><option value="light">浅色</option></select></label>
      <label className="field"><span>阅读字号</span><select value={textSize} onChange={e => save('text-size', e.target.value, setTextSize)}><option value="normal">标准</option><option value="large">大字</option></select></label>
      <label className="field"><span>发送快捷键</span><select value={sendKey} onChange={e => save('send-key', e.target.value, setSendKey)}><option value="enter">Enter 发送 / Shift + Enter 换行</option><option value="modifier">Ctrl / ⌘ + Enter 发送</option></select></label>
    </div>
  </section>;
}
