import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError, type ResumeSummary } from '../api';
import { Icon } from '../components/Icon';
import { cx, formatTime, resumeStatusLabel } from '../utils';

const ACCEPT = '.pdf,.docx,.txt,.md';
const ALLOWED = ['.pdf', '.docx', '.txt', '.md'];

export default function ResumeList() {
  const [items, setItems] = useState<ResumeSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  const load = async () => {
    const data = await api.get<{ items: ResumeSummary[] }>('/resumes');
    setItems(data.items);
  };

  useEffect(() => {
    load()
      .catch((err) => setError(err instanceof ApiError ? err.message : '加载简历失败'))
      .finally(() => setLoading(false));
  }, []);

  const upload = async (file: File) => {
    if (!ALLOWED.some((ext) => file.name.toLowerCase().endsWith(ext))) {
      setError('仅支持 pdf / docx / txt / md 格式的简历文件');
      return;
    }
    setUploading(true);
    setError('');
    try {
      const form = new FormData();
      form.append('file', file);
      const data = await api.post<{ resume: { id: string } }>('/resumes/upload', form);
      navigate(`/resume/${data.resume.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '上传失败，请重试');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const remove = async (item: ResumeSummary) => {
    if (!window.confirm(`删除简历「${item.title}」及其分析结果？此操作不可恢复。`)) return;
    setDeletingId(item.id);
    setError('');
    try {
      await api.del(`/resumes/${item.id}`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除失败');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>简历分析</h1>
          <p>上传简历，获得 AI 评分、优化建议与岗位匹配度分析。</p>
        </div>
        <div className="page-head-actions">
          <button className="btn ghost" onClick={() => setPasteOpen(true)}>
            <Icon name="edit" size={15} /> 手动粘贴
          </button>
          <button
            className="btn primary"
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
          >
            <Icon name="upload" size={15} /> {uploading ? '上传中…' : '上传简历'}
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
          const file = e.dataTransfer.files[0];
          if (file) void upload(file);
        }}
        onClick={() => !uploading && fileRef.current?.click()}
      >
        <Icon name="briefcase" size={22} />
        <div className="dropzone-title">
          {uploading ? '正在上传并解析简历…' : '拖拽简历到这里，或点击选择文件'}
        </div>
        <div className="dropzone-sub">支持 pdf / docx / txt / md，单文件上传</div>
        <input
          ref={fileRef}
          type="file"
          hidden
          accept={ACCEPT}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
          }}
        />
      </div>

      {loading ? (
        <div className="empty-hint">加载中…</div>
      ) : items.length === 0 ? (
        <div className="empty-hint">还没有简历，先上传一份吧。</div>
      ) : (
        <div className="resume-grid">
          {items.map((item) => (
            <article className="resume-card" key={item.id}>
              <button
                className="resume-card-main"
                onClick={() => navigate(`/resume/${item.id}`)}
              >
                <div className="resume-card-top">
                  <span className="resume-card-title">{item.title}</span>
                  <span className={cx('badge', item.status)}>
                    {resumeStatusLabel(item.status)}
                  </span>
                </div>
                <div className="resume-card-meta">
                  <span>{item.fileName || '手动粘贴'}</span>
                  <span>更新于 {formatTime(item.updatedAt)}</span>
                </div>
                <div className="resume-card-tags">
                  {typeof item.score === 'number' && (
                    <span className="resume-score">
                      评分 <b>{Math.round(item.score)}</b>
                    </span>
                  )}
                  {item.hasImproved && <span className="tag-item">已优化</span>}
                  {item.hasMatch && <span className="tag-item">已匹配</span>}
                  {!item.hasImproved && !item.hasMatch && (
                    <span className="tag-item muted-tag">待分析</span>
                  )}
                </div>
              </button>
              <button
                className="icon-btn tiny resume-card-del"
                title="删除简历"
                disabled={deletingId === item.id}
                onClick={() => void remove(item)}
              >
                <Icon name="trash" size={14} />
              </button>
            </article>
          ))}
        </div>
      )}

      {pasteOpen && (
        <PasteResumeModal
          onClose={() => setPasteOpen(false)}
          onSaved={(id) => {
            setPasteOpen(false);
            navigate(`/resume/${id}`);
          }}
        />
      )}
    </div>
  );
}

function PasteResumeModal({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (id: string) => void;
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
      const data = await api.post<{ resume: { id: string } }>('/resumes', { title, content });
      onSaved(data.resume.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal wide" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>手动粘贴简历</h2>
        <label className="field">
          <span>标题</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：前端工程师简历 2026"
            required
            autoFocus
          />
        </label>
        <label className="field">
          <span>正文</span>
          <textarea
            rows={12}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="粘贴简历全文，建议保留工作经历、项目经历与技能等段落…"
            required
          />
        </label>
        {error && <div className="form-error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={saving}>
            {saving ? '保存中…' : '保存简历'}
          </button>
        </div>
      </form>
    </div>
  );
}
