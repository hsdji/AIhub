import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type ChatImageRef, type KnowledgeBase } from '../api';
import { Icon } from '../components/Icon';

export default function Ocr() {
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState('');
  const [title, setTitle] = useState('照片识别');
  const [busy,setBusy]=useState(false);
  const [zoom,setZoom]=useState(false);
  const [opening,setOpening]=useState(false);
  const request=useRef<AbortController|null>(null);
  const cancel=()=>{++epoch.current;request.current?.abort();request.current=null;setBusy(false);setMessage('已停止识别，可重新识别或填写文字');};
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [kbs, setKbs] = useState<KnowledgeBase[]>([]);
  const [kbId, setKbId] = useState('');
  const epoch = useRef(0);
  useEffect(() => { api.get<{ items: KnowledgeBase[] }>('/knowledge-bases').then(data => { setKbs(data.items); setKbId(data.items[0]?.id || ''); }).catch(e => setError(e.message)); return () => {epoch.current++;request.current?.abort();}; }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const recognize = async (photo: File | null) => {
    if (!photo) return;
    if (photo.size > 12 * 1024 * 1024) { setError('照片最大 12MB，请压缩后上传'); return; }
    request.current?.abort();const controller=new AbortController();request.current=controller;
    const run = ++epoch.current;
    setFile(photo); setPreview(URL.createObjectURL(photo)); setTitle(photo.name.replace(/\.[^.]+$/, '') || '照片识别');
    setText(''); setBusy(true); setError(''); setMessage('');
    const form = new FormData(); form.append('file', photo);
    try {
      const response=await fetch('/api/ocr',{method:'POST',body:form,credentials:'include',signal:controller.signal});
      const result=await response.json() as {status:string;text:string;warning:string;image:ChatImageRef;error?:string};
      if(!response.ok)throw new Error(result.error||'识别失败，请重试');
      if (run !== epoch.current) return;
      setText(result.text);
      if (result.status !== 'ready') setError(result.warning); else setMessage('识别完成，请检查并修正文字后使用。');
    } catch (e) { if (run === epoch.current) setError(e instanceof Error ? e.message : '识别失败，请重试'); }
    finally { if (run === epoch.current) setBusy(false); }
  };
  const sendToAI=async()=>{
    if(opening||!text.trim()||busy)return;if(text.length>32000){setError('文字超过32000字，请缩短后发送');return;}
    setOpening(true);setError('');
    try{const r=await api.post<{id:string}>('/conversations',{title:title.trim().slice(0,80)||'照片识别对话'});navigate('/chat/'+r.id,{state:{autoSend:text,launchId:crypto.randomUUID()}});}
    catch(e){setError(e instanceof Error?e.message:'创建对话失败，请重试');setOpening(false);}
  };
  const save = async () => {
    setSaving(true); setError('');
    try { await api.post(`/knowledge-bases/${kbId}/documents`, { title: title.trim() || '照片识别', content: text, sourceName: file?.name || '照片 OCR' }); setMessage('已保存到知识库，正在建立索引。'); }
    catch (e) { setError(e instanceof Error ? e.message : '保存失败'); }
    finally { setSaving(false); }
  };
  return <div className="page ocr-page" onClick={e=>{const target=e.target as HTMLElement;if(!target.closest('input,textarea,button,select,a'))(document.activeElement as HTMLElement|null)?.blur();}}>
    <header className="page-head"><div><h1>照片识别</h1><p>拍照或选择图片，识别后可编辑文字、用于对话或保存到知识库。</p></div></header>
    <section className="panel ocr-upload"><div className="form-actions">
      <button className="btn primary" disabled={busy} onClick={() => cameraRef.current?.click()}><Icon name="image" />拍照识别</button>
      <button className="btn" disabled={busy} onClick={() => fileRef.current?.click()}>选择照片</button>
      {file && <button className="btn ghost" disabled={busy} onClick={() => void recognize(file)}>重新识别</button>}
    {busy&&<button className="btn" onClick={cancel}>停止识别</button>}</div><p className="muted">支持 JPG / PNG / WebP / GIF / BMP / TIFF，最大 12MB。照片请正向拍摄并保持文字清晰；HEIC 请先转为 JPG。</p>
    <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/bmp,image/tiff" hidden onChange={e => { void recognize(e.target.files?.[0] || null); e.target.value = ''; }} />
    <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={e => { void recognize(e.target.files?.[0] || null); e.target.value = ''; }} />
    </section>
    {error && <div className="banner error" role="alert">{error}</div>}
    {message && <div className="banner success" role="status">{message}</div>}
    <div className="ocr-grid"><section className="panel ocr-preview" aria-label="原始照片">{preview ? <button type="button" className="photo-preview-button" aria-label="查看原始照片" onClick={()=>{(document.activeElement as HTMLElement|null)?.blur();setZoom(true);}}><img src={preview} alt="待识别的原始照片" /></button> : <p className="muted">选择照片后在这里预览</p>}</section>
    <section className="panel ocr-result" aria-busy={busy}><label className="field"><span>标题</span><input value={title} onChange={e => setTitle(e.target.value)} maxLength={200} /></label>
    <label className="field"><span>{busy ? '正在识别，请稍候…' : '识别文字（可编辑）'}</span><textarea value={text} onChange={e => setText(e.target.value)} rows={15} disabled={busy} placeholder="识别结果会显示在这里；也可以手动填写或修正文字。" /></label>
    <div className="form-actions"><button className="btn" disabled={!text.trim() || busy} onClick={() => { void navigator.clipboard.writeText(text).then(() => setMessage('已复制')).catch(() => setError('浏览器不支持自动复制，请手动选择文字复制')); }}>复制文字</button>
    <button className="btn" disabled={!text.trim()||busy||opening} onClick={()=>void sendToAI()}>{opening?'正在创建对话…':'发给AI · 新对话'}</button></div>
    {kbs.length ? <div className="form-actions"><label className="field"><span>目标知识库</span><select value={kbId} onChange={e => setKbId(e.target.value)}>{kbs.map(kb => <option key={kb.id} value={kb.id}>{kb.name}</option>)}</select></label><button className="btn primary" onClick={() => void save()} disabled={!text.trim() || !kbId || busy || saving}>{saving ? '保存中…' : '保存到知识库'}</button></div> : <p><Link to="/knowledge">先创建一个知识库</Link>，即可保存识别结果。</p>}
    </section></div>
    {zoom&&<div className="photo-lightbox" role="dialog" aria-modal="true" aria-label="原始照片" onClick={()=>setZoom(false)}><button type="button" onClick={()=>setZoom(false)}>关闭照片</button><img src={preview} alt="原始照片" onClick={e=>e.stopPropagation()}/></div>}
  </div>;
}
