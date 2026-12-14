import { useEffect, useState } from 'react';
import { api } from '../api';
interface Policy { historyChars: number; maxToolRounds: number; runTimeoutSeconds: number; deepPlanning: boolean; toolsEnabled: boolean }
export default function ChatPolicy() {
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get<Policy>('/settings/chat-policy').then(setPolicy).catch(e => setMessage(e.message)); }, []);
  const save = async () => {
    if (!policy) return;
    setBusy(true); setMessage('');
    try { setPolicy(await api.put<Policy>('/settings/chat-policy', policy)); setMessage('对话策略已保存，下次生成生效'); }
    catch (e) { setMessage(e instanceof Error ? e.message : '保存失败'); }
    finally { setBusy(false); }
  };
  return <section className="panel" id="chat-policy">
    <header className="panel-head"><div><h2>AI 对话策略</h2><span className="muted">控制历史、工具调用和等待时间；模型服务中的提示词与输出上限仍然生效。</span></div></header>
    {policy && <form onSubmit={e => { e.preventDefault(); void save(); }}>
      <div className="preference-grid">
        <label className="field"><span>历史上下文字符预算</span><input type="number" min={8000} max={200000} required value={policy.historyChars} onChange={e => setPolicy({ ...policy, historyChars: Number(e.target.value) })} /><small>优先保留最近完整消息；按字符估算，不等同于模型 Token 上限。</small></label>
        <label className="field"><span>工具调用轮数（1–12）</span><input type="number" min={1} max={12} required value={policy.maxToolRounds} onChange={e => setPolicy({ ...policy, maxToolRounds: Number(e.target.value) })} /><small>达到上限后使用已有结果生成最终回答。</small></label>
        <label className="field"><span>单次生成最长等待（秒）</span><input type="number" min={30} max={900} required value={policy.runTimeoutSeconds} onChange={e => setPolicy({ ...policy, runTimeoutSeconds: Number(e.target.value) })} /><small>超时会结束模型请求，已生成内容保留。</small></label>
      </div>
      <label className="policy-toggle"><input type="checkbox" checked={policy.deepPlanning} onChange={e => setPolicy({ ...policy, deepPlanning: e.target.checked })} />复杂知识库问题先规划并自检（可能增加等待与用量）</label>
      <label className="policy-toggle"><input type="checkbox" checked={policy.toolsEnabled} onChange={e => setPolicy({ ...policy, toolsEnabled: e.target.checked })} />允许自动调用会话挂载的 MCP 工具（终端命令仍需手动确认执行）</label>
      <button className="btn primary" disabled={busy}>{busy ? '保存中…' : '保存对话策略'}</button>
    </form>}
    {message && <p role="status">{message}</p>}
  </section>;
}
