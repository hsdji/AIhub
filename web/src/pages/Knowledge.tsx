import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type DocumentItem, type KnowledgeBase } from '../api';
import { Icon } from '../components/Icon';
import { cx, formatNumber, statusLabel } from '../utils';

interface SearchResult {
  kbName: string;
  docTitle: string;
  chunkIdx: number;
  score: number;
  content: string;
}

type ModalState = null | { mode: 'create' } | { mode: 'edit'; kb: KnowledgeBase };

export default function Knowledge() {
  const [kbs, setKbs] = useState<KnowledgeBase[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [docs, setDocs] = useState<DocumentItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState('');
  const [modal, setModal] = useState<ModalState>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [terms, setTerms] = useState<string[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [chunkDoc, setChunkDoc] = useState<DocumentItem | null>(null);
  const [chunkItems, setChunkItems] = useState<{ idx: number; chars: number; content: string }[]>([]);
  const [chunkLoading, setChunkLoading] = useState(false);
  const [urlDraft, setUrlDraft] = useState('');
  const [urlBusy, setUrlBusy] = useState(false);
  const [embedStatus, setEmbedStatus] = useState<{ vectorized: number; stale: number } | null>(null);

  const fileRef = useRef<HTMLInputElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const [review, setReview] = useState<{ id: string; title: string; text: string } | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const openReview = async (doc: DocumentItem) => {
    setError('');
    try { const data = await api.get<{ content: string }>(`/documents/${doc.id}/content`); setReview({ id: doc.id, title: doc.title, text: data.content }); }
    catch(e) { setError(e instanceof Error ? e.message : '读取识别结果失败'); }
  };
  const saveReview = async () => {
    if (!review) return; setReviewBusy(true);
    try { await api.patch(`/documents/${review.id}/content`, { content: review.text }); setReview(null); if (selectedId) await loadDocs(selectedId); }
    catch(e) { setError(e instanceof Error ? e.message : '保存失败'); } finally { setReviewBusy(false); }
  };

  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const selected = kbs.find((k) => k.id === selectedId) || null;

  const loadKbs = async (preferId?: string) => {
    const data = await api.get<{ items: KnowledgeBase[] }>('/knowledge-bases');
    setKbs(data.items);
    setSelectedId((prev) => {
      const next = preferId || prev;
      if (next && data.items.some((k) => k.id === next)) return next;
      return data.items[0]?.id ?? null;
    });
  };

  const loadDocs = async (kbId: string) => {
    const data = await api.get<{ items: DocumentItem[] }>(`/knowledge-bases/${kbId}/documents`);
    if (selectedRef.current === kbId) setDocs(data.items);
  };

  const loadEmbedStatus = async (kbId: string) => {
    try {
      const data = await api.get<{ vectorized: number; stale: number }>(
        `/knowledge-bases/${kbId}/embed-status`,
      );
      if (selectedRef.current === kbId) setEmbedStatus(data);
    } catch {
      if (selectedRef.current === kbId) setEmbedStatus(null);
    }
  };

  useEffect(() => {
    loadKbs().catch((err) => setError(err instanceof Error ? err.message : '加载失败'));
  }, []);

  useEffect(() => {
    if (!selectedId) {
      setDocs([]);
      setEmbedStatus(null);
      return;
    }
    setDocs([]);
    loadDocs(selectedId).catch(err => setError(err instanceof Error ? err.message : '文档加载失败')); 
    loadEmbedStatus(selectedId);
    setResults(null);
    setQuery('');
  }, [selectedId]);

  useEffect(() => {
    const processing = docs.some((d) => d.status === 'pending' || d.status === 'indexing');
    if (!processing || !selectedId) return;
    const timer = setInterval(() => {
      void loadDocs(selectedId).catch(err => setError(err instanceof Error ? err.message : '索引进度获取失败')); 
      void loadKbs().catch(() => undefined);
      void loadEmbedStatus(selectedId);
    }, 2500);
    return () => clearInterval(timer);
  }, [docs, selectedId]);

  const uploadFiles = async (files: FileList | File[]) => {
    if (!selectedId || !files.length) return;
    const list = Array.from(files);
    setUploading(true);
    setError('');
    setProgress({ done: 0, total: list.length });
    try {
      for (let i = 0; i < list.length; i += 1) {
        const form = new FormData();
        form.append('file', list[i]);
        await api.post(`/knowledge-bases/${selectedId}/documents`, form);
        setProgress({ done: i + 1, total: list.length });
      }
      await loadDocs(selectedId);
      await loadKbs(selectedId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '上传失败');
    } finally {
      setUploading(false);
      setProgress(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const openChunks = async (doc: DocumentItem) => {
    setChunkDoc(doc);
    setChunkItems([]);
    setChunkLoading(true);
    try {
      const data = await api.get<{
        items: { idx: number; chars: number; content: string }[];
      }>(`/documents/${doc.id}/chunks`);
      setChunkItems(data.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加载分块失败');
    } finally {
      setChunkLoading(false);
    }
  };

  const removeDoc = async (doc: DocumentItem) => {
    if (!selectedId || !window.confirm(`删除文档「${doc.title}」及其索引？`)) return;
    await api.del(`/documents/${doc.id}`);
    await loadDocs(selectedId);
    await loadKbs(selectedId);
  };

  const reindex = async (doc: DocumentItem) => {
    if (!selectedId) return;
    await api.post(`/documents/${doc.id}/reindex`);
    await loadDocs(selectedId);
  };

  /** 配置 Embedding 后整库重建，给已有文档补向量 */
  const reindexAll = async () => {
    if (!selected) return;
    if (
      !window.confirm(
        `重新索引「${selected.name}」的全部 ${selected.doc_count} 个文档？\n配置了 Embedding 模型时会同时补齐向量。`,
      )
    ) {
      return;
    }
    await api.post(`/knowledge-bases/${selected.id}/reindex`);
    await loadDocs(selected.id);
    await loadKbs(selected.id);
    void loadEmbedStatus(selected.id);
  };

  const importUrl = async () => {
    const url = urlDraft.trim();
    if (!selectedId || !url || urlBusy) return;
    setUrlBusy(true);
    setError('');
    try {
      await api.post(`/knowledge-bases/${selectedId}/url`, { url });
      setUrlDraft('');
      await loadDocs(selectedId);
      await loadKbs(selectedId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '网页导入失败');
    } finally {
      setUrlBusy(false);
    }
  };
  const removeKb = async () => {
    if (!selected) return;
    if (!window.confirm(`删除知识库「${selected.name}」及其全部文档？此操作不可恢复。`)) return;
    await api.del(`/knowledge-bases/${selected.id}`);
    setSelectedId(null);
    await loadKbs();
  };

  const search = async () => {
    if (!selectedId || !query.trim()) return;
    setSearching(true);
    setError('');
    try {
      const data = await api.post<{ items: SearchResult[]; elapsedMs: number; terms: string[] }>(
        '/knowledge/search',
        {
          kbIds: [selectedId],
          query,
        },
      );
      setResults(data.items);
      setElapsedMs(data.elapsedMs);
      setTerms(data.terms);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '检索失败');
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="kb-page">
      {review && <div className="modal-backdrop"><section className="modal wide" role="dialog" aria-modal="true" aria-labelledby="review-title"><h2 id="review-title">编辑文字 · {review.title}</h2><p className="muted">修正识别错误后保存，系统会重新建立索引。</p><label className="field"><span>文档文字</span><textarea rows={16} disabled={reviewBusy} value={review.text} onChange={e => setReview({ ...review, text: e.target.value })} /></label>{error && <p role="alert">{error}</p>}<div className="modal-actions"><button className="btn" disabled={reviewBusy} onClick={() => setReview(null)}>取消</button><button className="btn primary" disabled={reviewBusy || !review.text.trim()} onClick={() => void saveReview()}>{reviewBusy ? '保存中…' : '保存并重新索引'}</button></div></section></div>}
      <aside className="kb-panel">
        <div className="kb-panel-head">
          <h2>知识库</h2>
          <button className="btn small primary" onClick={() => setModal({ mode: 'create' })}>
            <Icon name="plus" size={14} /> 新建
          </button>
        </div>
        <div className="kb-list">
          {kbs.length === 0 && <div className="empty-hint">还没有知识库</div>}
          {kbs.map((kb) => (
            <button
              key={kb.id}
              className={cx('kb-item', kb.id === selectedId && 'active')}
              onClick={() => setSelectedId(kb.id)}
            >
              <div className="kb-icon">
                <Icon name="book" size={16} />
              </div>
              <div className="kb-item-body">
                <div className="kb-item-name">{kb.name}</div>
                <div className="kb-item-meta">
                  {kb.doc_count} 文档 · {formatNumber(kb.chunk_count)} 片段
                  {kb.processing > 0 && <span className="badge processing">索引中</span>}
                </div>
              </div>
            </button>
          ))}
        </div>
      </aside>

      <section className="kb-main">
        {!selected ? (
          <div className="empty-state">
            <Icon name="book" size={40} />
            <h2>创建你的第一个知识库</h2>
            <p>上传文档后，AI 对话会自动检索相关内容并标注引用来源。</p>
            <button className="btn primary" onClick={() => setModal({ mode: 'create' })}>
              新建知识库
            </button>
          </div>
        ) : (
          <>
            <header className="kb-head">
              <div>
                <h1>{selected.name}</h1>
                <p>{selected.description || '暂无描述'}</p>
              </div>
              <div className="kb-head-actions">
                <button className="btn small ghost" onClick={() => void reindexAll()}>
                  <Icon name="refresh" size={14} /> 重建索引
                </button>
                <button className="btn small ghost" onClick={() => setModal({ mode: 'edit', kb: selected })}>
                  编辑
                </button>
                <button className="btn small danger-ghost" onClick={removeKb}>
                  <Icon name="trash" size={14} /> 删除
                </button>
              </div>
            </header>

            {error && (
              <div className="banner error">
                <Icon name="alert" size={16} />
                <span>{error}</span>
              </div>
            )}

            <div
              className={cx('dropzone', dragOver && 'over')}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                void uploadFiles(e.dataTransfer.files);
              }}
              onClick={() => fileRef.current?.click()}
            >
              <Icon name="upload" size={22} />
              <div className="dropzone-title">
                {progress
                  ? `正在上传 ${progress.done}/${progress.total}…`
                  : uploading
                    ? '正在上传并解析…'
                    : '拖拽文件到这里，或点击选择文件'}
              </div>
              <div className="dropzone-sub">支持文档和 JPG / PNG / WebP / GIF / BMP / TIFF 图片；图片最大 12MB，文档最大 150MB</div>
              <input
                ref={fileRef}
                type="file"
                multiple
                hidden
                accept=".txt,.md,.markdown,.pdf,.docx,.csv,.json,.html,.htm,.log,.yml,.yaml,.xml,.jpg,.jpeg,.png,.webp,.gif,.bmp,.tif,.tiff"
                onChange={(e) => e.target.files && void uploadFiles(e.target.files)}
              />
            </div>

            <div className="form-actions kb-photo-actions"><button className="btn" disabled={uploading} onClick={() => photoRef.current?.click()}>拍照上传到知识库</button><input ref={photoRef} type="file" accept="image/*" capture="environment" hidden onChange={e => { if (e.target.files) void uploadFiles(e.target.files); e.target.value = ''; }} /><span className="muted">图片会自动识别，完成后可在文档右侧编辑文字。</span></div>
            <div className="kb-toolbar">
              <h3>文档（{docs.length}）</h3>
              <div className="url-import">
                <input
                  className="text-input"
                  placeholder="粘贴网页链接，抓取正文入库（https://…）"
                  value={urlDraft}
                  onChange={(e) => setUrlDraft(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void importUrl()}
                />
                <button
                  className="btn small ghost"
                  onClick={() => void importUrl()}
                  disabled={urlBusy || !urlDraft.trim()}
                >
                  <Icon name="globe" size={14} /> {urlBusy ? '抓取中…' : '导入网页'}
                </button>
                <button className="btn small ghost" onClick={() => setPasteOpen(true)}>
                  <Icon name="plus" size={14} /> 手动录入
                </button>
              </div>
            </div>

            {embedStatus && embedStatus.stale > 0 && (
              <div className="warn-banner">
                <Icon name="alert" size={15} />
                <span>
                  Embedding 配置已变更：{embedStatus.stale}/{embedStatus.vectorized} 个文档的向量由旧模型生成，向量检索结果不可靠（关键词检索不受影响）。
                </span>
                <button className="btn small primary" onClick={() => void reindexAll()}>
                  重建向量
                </button>
              </div>
            )}

            <div className="doc-table">
              <div className="doc-row doc-head-row">
                <span>标题</span>
                <span>来源</span>
                <span>字符 / 片段</span>
                <span>状态</span>
                <span />
              </div>
              {docs.length === 0 && <div className="empty-hint pad">暂无文档，先上传一些资料吧。</div>}
              {docs.map((doc) => (
                <div className="doc-row" key={doc.id}>
                  <span className="doc-title" title={doc.title}>
                    <button className="doc-open" onClick={() => void openChunks(doc)}>
                      <Icon name="file" size={14} /> {doc.title}
                    </button>
                    {doc.error && <em className="doc-warn" title={doc.error}>!</em>}
                  </span>
                  <span className="muted doc-source" title={doc.source_name}>
                    {doc.source_name || '手动录入'}
                  </span>
                  <span className="muted">
                    {formatNumber(doc.char_count)} / {doc.chunk_count}
                  </span>
                  <span>
                    <span className={cx('badge', doc.status)}>{statusLabel(doc.status)}</span>
                  </span>
                  <span className="doc-actions">
                    <button className="icon-btn tiny" title="编辑识别文字" disabled={doc.status === 'pending' || doc.status === 'indexing'} onClick={() => void openReview(doc)}><Icon name="edit" size={14} /></button>
                    <button className="icon-btn tiny" title="重新索引" onClick={() => void reindex(doc)}>
                      <Icon name="refresh" size={14} />
                    </button>
                    <button className="icon-btn tiny danger" title="删除" onClick={() => void removeDoc(doc)}>
                      <Icon name="trash" size={14} />
                    </button>
                  </span>
                </div>
              ))}
            </div>

            <section className="panel search-panel">
              <header className="panel-head">
                <h2>检索测试</h2>
                <span className="muted">验证知识库能否召回预期内容</span>
              </header>
              <div className="search-row">
                <input
                  className="text-input"
                  placeholder="输入一个问题或关键词，例如：部署端口是多少？"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void search()}
                />
                <button className="btn primary" onClick={() => void search()} disabled={searching}>
                  {searching ? '检索中…' : '检索'}
                </button>
              </div>
              {results && (
                <div className="search-results">
                  <div className="search-meta">
                    召回 {results.length} 段
                    {elapsedMs !== null && ` · 耗时 ${elapsedMs} ms`}
                    {terms.length > 0 && ` · 命中词 ${terms.slice(0, 6).join(' / ')}`}
                  </div>
                  {results.length === 0 && <div className="empty-hint">没有召回内容，可尝试更换关键词。</div>}
                  {results.map((r, i) => (
                    <div className="search-item" key={`${r.docTitle}-${r.chunkIdx}-${i}`}>
                      <div className="search-item-head">
                        <span>{r.docTitle}</span>
                        <span className="source-score">{(r.score * 100).toFixed(0)}% 匹配</span>
                      </div>
                      <p>{highlightTerms(r.content, terms)}</p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </section>

      {modal && (
        <KbModal
          mode={modal.mode}
          kb={modal.mode === 'edit' ? modal.kb : undefined}
          onClose={() => setModal(null)}
          onSaved={async (id) => {
            setModal(null);
            await loadKbs(id);
          }}
        />
      )}

      {pasteOpen && selected && (
        <PasteModal
          kbId={selected.id}
          onClose={() => setPasteOpen(false)}
          onSaved={async () => {
            setPasteOpen(false);
            await loadDocs(selected.id);
            await loadKbs(selected.id);
          }}
        />
      )}

      {chunkDoc && (
        <div className="modal-backdrop" onClick={() => setChunkDoc(null)}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <h2>{chunkDoc.title}</h2>
            <p className="muted">
              {formatNumber(chunkDoc.char_count)} 字符 · {chunkDoc.chunk_count} 个片段
            </p>
            <div className="chunk-list">
              {chunkLoading && <div className="empty-hint">加载中…</div>}
              {!chunkLoading && chunkItems.length === 0 && (
                <div className="empty-hint">还没有分块，文档可能仍在处理或索引失败。</div>
              )}
              {chunkItems.map((c) => (
                <div className="chunk-item" key={c.idx}>
                  <div className="chunk-head">
                    <span>第 {c.idx + 1} 段</span>
                    <span className="muted">{c.chars} 字</span>
                  </div>
                  <div className="chunk-body">{c.content}</div>
                </div>
              ))}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn ghost" onClick={() => setChunkDoc(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function highlightTerms(text: string, terms: string[]) {
  const valid = terms.filter((t) => t.length >= 2);
  if (!valid.length) return text;
  const set = new Set(valid.map((t) => t.toLowerCase()));
  const pattern = new RegExp(
    `(${[...valid].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')})`,
    'gi',
  );
  return text.split(pattern).map((part, i) =>
    set.has(part.toLowerCase()) ? <mark key={i}>{part}</mark> : part,
  );
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function KbModal({
  mode,
  kb,
  onClose,
  onSaved,
}: {
  mode: 'create' | 'edit';
  kb?: KnowledgeBase;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [name, setName] = useState(kb?.name || '');
  const [description, setDescription] = useState(kb?.description || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      if (mode === 'create') {
        const data = await api.post<{ id: string }>('/knowledge-bases', { name, description });
        onSaved(data.id);
      } else if (kb) {
        await api.patch(`/knowledge-bases/${kb.id}`, { name, description });
        onSaved(kb.id);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>{mode === 'create' ? '新建知识库' : '编辑知识库'}</h2>
        <label className="field">
          <span>名称</span>
          <input value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
        </label>
        <label className="field">
          <span>描述（可选）</span>
          <textarea
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="这个知识库用来存放什么资料？"
          />
        </label>
        {error && <div className="form-error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={saving}>
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </form>
    </div>
  );
}

function PasteModal({
  kbId,
  onClose,
  onSaved,
}: {
  kbId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await api.post(`/knowledge-bases/${kbId}/documents`, { title, content });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal wide" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>手动录入文本</h2>
        <label className="field">
          <span>标题</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} required autoFocus />
        </label>
        <label className="field">
          <span>内容</span>
          <textarea
            rows={10}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="粘贴笔记、会议记录或网页正文…"
            required
          />
        </label>
        {error && <div className="form-error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={saving}>
            {saving ? '保存中…' : '保存并索引'}
          </button>
        </div>
      </form>
    </div>
  );
}
