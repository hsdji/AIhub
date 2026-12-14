import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError, type KnowledgeBase, type Note, type NoteTargetType } from '../api';
import { Icon } from './Icon';
import { cx } from '../utils';

/** 知识库清单：错题、练习、拓展、视频四个模块都要选知识库，统一在这里取 */
export function useKnowledgeBases(): KnowledgeBase[] {
  const [bases, setBases] = useState<KnowledgeBase[]>([]);
  useEffect(() => {
    api
      .get<{ items: KnowledgeBase[] }>('/knowledge-bases')
      .then((data) => setBases(data.items))
      .catch(() => setBases([]));
  }, []);
  return bases;
}

export function kbNames(bases: KnowledgeBase[], ids: string[]): string[] {
  if (!ids.length) return [];
  const map = new Map(bases.map((item) => [item.id, item.name]));
  return ids.map((id) => map.get(id) || id.slice(0, 6));
}

/** 知识库多选（chip 形式）：视频/练习最多 4~6 个，超限即停 */
export function KbChips({
  bases,
  value,
  onChange,
  max = 6,
  single = false,
}: {
  bases: KnowledgeBase[];
  value: string[];
  onChange: (ids: string[]) => void;
  max?: number;
  single?: boolean;
}) {
  if (!bases.length) {
    return <div className="empty-hint">还没有知识库，先在「知识库」里建一个再回来选题。</div>;
  }
  return (
    <div className="chip-row">
      {bases.map((kb) => {
        const on = value.includes(kb.id);
        return (
          <button
            key={kb.id}
            type="button"
            className={cx('chip-btn', on && 'active')}
            disabled={!on && value.length >= max}
            title={`${kb.doc_count} 篇资料 · ${kb.chunk_count} 段`}
            onClick={() => {
              if (single) {
                onChange(on ? [] : [kb.id]);
                return;
              }
              onChange(on ? value.filter((item) => item !== kb.id) : [...value, kb.id].slice(0, max));
            }}
          >
            {kb.name}
            <span className="count">{kb.doc_count}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 标签输入：一个输入框，回车/逗号切分 */
export function TagInput({
  value,
  onChange,
  placeholder,
  max = 12,
}: {
  value: string[];
  onChange: (tags: string[]) => void;
  placeholder?: string;
  max?: number;
}) {
  const [draft, setDraft] = useState('');
  const commit = () => {
    const parts = draft
      .split(/[,，\s]+/)
      .map((item) => item.trim().slice(0, 20))
      .filter(Boolean);
    if (parts.length) onChange(Array.from(new Set([...value, ...parts])).slice(0, max));
    setDraft('');
  };
  return (
    <div className="tag-input">
      <div className="tag-list">
        {value.map((tag) => (
          <button key={tag} type="button" className="tag-item" onClick={() => onChange(value.filter((item) => item !== tag))}>
            {tag}
            <Icon name="close" size={11} />
          </button>
        ))}
      </div>
      <input
        className="text-input"
        value={draft}
        placeholder={placeholder || '输入标签后回车，最多 ' + max + ' 个'}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            commit();
          }
        }}
        onBlur={() => draft.trim() && commit()}
      />
    </div>
  );
}

/** 通用弹层：与技能中心/设置里的 modal 一致，Esc 关闭 */
export function Sheet({
  title,
  children,
  onClose,
  footer,
  wide = true,
}: {
  title: ReactNode;
  children: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className={cx('modal', wide && 'wide', 'study-modal')} onClick={(e) => e.stopPropagation()}>
        <header className="study-modal-head">
          <div className="skill-card-title">{title}</div>
          <button className="icon-btn" title="关闭" onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </header>
        <div className="study-modal-body">{children}</div>
        {footer && <div className="modal-actions">{footer}</div>}
      </div>
    </div>
  );
}

/**
 * 关联笔记面板：错题 / 练习 / 拓展 / 视频共用一份。
 * 笔记始终落库到 notes 表并带 link，因此在「笔记」页能看到同样的条目。
 */
export function LinkedNotes({
  targetType,
  targetId,
  defaultTitle,
  defaultCategory,
  onCount,
}: {
  targetType: NoteTargetType;
  targetId: string;
  defaultTitle: string;
  defaultCategory?: string;
  onCount?: (n: number) => void;
}) {
  const navigate = useNavigate();
  const [notes, setNotes] = useState<Note[]>([]);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api
      .get<{ items: Note[] }>(`/notes/for/${targetType}/${targetId}`)
      .then((data) => {
        setNotes(data.items);
        onCount?.(data.items.length);
      })
      .catch(() => setNotes([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetType, targetId]);

  useEffect(load, [load]);

  const save = async () => {
    const content = draft.trim();
    if (!content) return;
    setSaving(true);
    setError('');
    try {
      await api.post<{ note: Note }>('/notes', {
        title: (defaultTitle || '学习笔记').slice(0, 120),
        content: content.slice(0, 20000),
        category: defaultCategory || '随堂笔记',
        source: targetType,
        links: [{ targetType, targetId, label: defaultTitle.slice(0, 120) }],
      });
      setDraft('');
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm('删除这条笔记？')) return;
    try {
      await api.del(`/notes/${id}`);
      setNotes((prev) => prev.filter((item) => item.id !== id));
      onCount?.(notes.length - 1);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除失败');
    }
  };

  return (
    <div className="skill-detail-block">
      <header>
        <h3>
          <Icon name="note" size={14} /> 关联笔记{notes.length ? `（${notes.length}）` : ''}
        </h3>
        <button className="link-btn" onClick={() => navigate(`/notes?target=${targetType}:${targetId}`)}>
          去笔记页
        </button>
      </header>
      {notes.length > 0 && (
        <div className="linked-note-list">
          {notes.map((note) => (
            <div key={note.id} className="linked-note">
              <div className="linked-note-head">
                <strong>{note.category || '未分类'}</strong>
                <span className="muted">{new Date(`${note.updatedAt}Z`).toLocaleString('zh-CN')}</span>
                <button className="icon-btn tiny" title="删除笔记" onClick={() => void remove(note.id)}>
                  <Icon name="trash" size={12} />
                </button>
              </div>
              <p>{note.content || note.title}</p>
            </div>
          ))}
        </div>
      )}
      <textarea
        rows={3}
        value={draft}
        placeholder="记下这道题的错因、下次怎么想…（自动关联到本条与笔记模块）"
        onChange={(e) => setDraft(e.target.value)}
      />
      <div className="form-actions">
        <button className="btn primary small" onClick={() => void save()} disabled={saving || !draft.trim()}>
          {saving ? '保存中…' : '添加笔记'}
        </button>
        {error && <span className="muted">{error}</span>}
      </div>
    </div>
  );
}

/** 一键把当前对象生成讲解动画，成功后提示可去视频页看 */
export function ExplainVideoButton({
  params,
  label = '生成讲解视频',
  stay = false,
  onMessage,
}: {
  params: { mistakeId?: string; questionId?: string; extensionId?: string };
  label?: string;
  /** 在作答页等不该跳走的场景用 true，只提示不打断当前操作 */
  stay?: boolean;
  onMessage: (kind: 'ok' | 'error', text: string) => void;
}) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  return (
    <button
      className="btn ghost small"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        api
          .post<{ video: { id: string } }>('/videos/explain', params)
          .then(() => {
            onMessage('ok', stay ? '讲解动画已排队，稍后可在「视频」页查看' : '动画任务已提交，可在「视频」页查看进度');
            if (!stay) navigate('/videos');
          })
          .catch((err) => onMessage('error', err instanceof ApiError ? err.message : '生成失败'))
          .finally(() => setBusy(false));
      }}
    >
      <Icon name="film" size={13} /> {busy ? '提交中…' : label}
    </button>
  );
}

export function Difficulty({ value }: { value: number }) {
  return (
    <span className="diff-dots" title={`难度 ${value}/5`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <i key={i} className={i <= value ? 'on' : ''} />
      ))}
    </span>
  );
}

export function MasteryBar({ value, status }: { value: number; status?: string }) {
  const tone = status === 'mastered' ? 'ok' : value >= 60 ? 'mid' : 'low';
  return (
    <span className={cx('mastery-bar', tone)} title={`掌握度 ${value}%`}>
      <i style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </span>
  );
}

export const STATUS_LABEL: Record<string, string> = {
  open: '待攻克',
  reviewing: '复习中',
  mastered: '已掌握',
  queued: '排队中',
  scripting: '写脚本',
  illustrating: '画分镜',
  voicing: '配音',
  compositing: '合成',
  ready: '可播放',
  failed: '失败',
  generating: '生成中',
};
