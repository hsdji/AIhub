import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
export default function QuickStart() {
  const [status, setStatus] = useState<{ chatReady: boolean; providers: number; documents: number } | null>(null);
  useEffect(() => { api.get<NonNullable<typeof status>>('/settings/readiness').then(setStatus).catch(() => undefined); }, []);
  if (!status || (status.chatReady && status.documents)) return null;
  return <aside className="quick-start" aria-label="开始使用">
    <div><strong>{status.chatReady ? '模型已就绪，可以开始对话' : '先连接一个模型，开启你的工作台'}</strong><p>{status.chatReady ? '添加自己的资料，回答就能引用原文；也可以直接提问。' : '填写模型服务地址、密钥和模型名，保存后测试连接。'}</p></div>
    <div className="quick-start-links"><Link className="btn primary small" to={status.chatReady ? '/chat' : '/settings/models'}>{status.chatReady ? '直接对话' : '配置模型服务'}</Link><Link className="btn small" to="/">{status.chatReady ? '回到首页' : '先整理资料'}</Link></div>
  </aside>;
}
