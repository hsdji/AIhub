import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, ApiError, type Note, type NoteInput, type NoteTargetType } from '../api';
import { Icon } from '../components/Icon';
import { cx, formatTime } from '../utils';
import Markdown from '../components/Markdown';
import { KbChips, Sheet, useKnowledgeBases } from '../components/learning';

const TARGET_LABEL: Record<NoteTargetType, string> = {
  knowledge: '知识库',
  document: '文档',
  mistake: '错题',
  practice: '练习',
  question: '题目',
  video: '视频',
  extension: '知识拓展',
};

const TARGET_ROUTE: Partial<Record<NoteTargetType, string>> = {
  mistake: '/mistakes',
  practice: '/practice',
  extension: '/extensions',
  video: '/videos',
  knowledge: '/knowledge',
  document: '/knowledge',
};

const SOURCE_LABEL: Record<string, string> = {
  manual: '手写',
  ...(TARGET_LABEL as Record<string, string>),
};

const DEFAULT_CATEGORIES = ['错题笔记', '练习笔记', '竞赛拓展', '课堂随记', '复盘'];

export default function Notes() {
  const navigate = useNavigate();
  const bases = useKnowledgeBases();
  const [params, setParams] = useSearchParams();
  const target = params.get('target') || '';
  const [items, setItems] = useState<Note[]>([]);
  const [total, setTotal] = useState(0);
  const [categories, setCategories] = useState<{ name: string; count: number }[]>([]);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState(params.get('category') || 'all');
  const [kbId, setKbId] = useState('');
  const [starred, setStarred] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [editing, setEditing] = useState<{ id?: string; data: NoteInput } | null>(null);
  const [detail, setDetail] = useState<Note | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const search = new URLSearchParams({ limit: '80', category });
      if (query.trim()) search.set('q', query.trim().slice(0, 60));
      if (kbId) search.set('kbId', kbId);
      if (starred) search.set('starred', '1');
      if (target) {
        const [type, id] = target.split(':');
        if (type && id) {
          search.set('targetType', type);
          search.set('targetId', id);
        }
      }
      const data = await api.get<{ items: Note[]; total: number; categories: { name: string; count: number }[] }>(
        `/notes?${search}`,
      );
      setItems(data.items);
      setTotal(data.total);
      setCategories(data.categories);
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '加载笔记失败' });
    } finally {
      setLoading(false);
    }
  }, [query, category, kbId, starred, target]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (key: string, run: () => Promise<void>) => {
    setBusy(key);
    try {
      await run();
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '操作失败' });
    } finally {
      setBusy(null);
    }
  };

  const save = () =>
    act('save', async () => {
      if (!editing) return;
      if (!editing.data.title.trim()) {
        setMessage({ kind: 'error', text: '笔记标题不能为空' });
        return;
      }
      if (editing.id) {
        const data = await api.patch<{ note: Note }>(`/notes/${editing.id}`, editing.data);
        setItems((prev) => prev.map((row) => (row.id === data.note.id ? data.note : row)));
        setDetail((prev) => (prev && prev.id === data.note.id ? data.note : prev));
        setMessage({ kind: 'ok', text: '笔记已更新' });
      } else {
        const data = await api.post<{ note: Note }>('/notes', editing.data);
        setItems((prev) => [data.note, ...prev]);
        setMessage({ kind: 'ok', text: '笔记已保存' });
      }
      setEditing(null);
      void load();
    });

  const remove = (note: Note) =>
    act(`${note.id}:del`, async () => {
      if (!window.confirm(`删除笔记「${note.title}」？`)) return;
      await api.del(`/notes/${note.id}`);
      setItems((prev) => prev.filter((row) => row.id !== note.id));
      setDetail(null);
      setMessage({ kind: 'ok', text: '已删除' });
      void load();
    });

  const toggleStar = (note: Note) =>
    act(`${note.id}:star`, async () => {
      const data = await api.patch<{ note: Note }>(`/notes/${note.id}`, { starred: !note.starred });
      setItems((prev) => prev.map((row) => (row.id === data.note.id ? data.note : row)));
      setDetail((prev) => (prev && prev.id === data.note.id ? data.note : prev));
    });

  const unlink = (note: Note, targetType: NoteTargetType, targetId: string) =>
    act(`${note.id}:${targetType}`, async () => {
      const data = await api.del<{ note: Note }>(
        `/notes/${note.id}/links?targetType=${targetType}&targetId=${encodeURIComponent(targetId)}`,
      );
      setDetail(data.note);
      setItems((prev) => prev.map((row) => (row.id === data.note.id ? data.note : row)));
    });

  const addCategory = async () => {
    const name = window.prompt('新分类名称')?.trim().slice(0, 20);
    if (!name) return;
    const next = Array.from(new Set([...categories.map((item) => item.name), name]));
    await act('cat', async () => {
      const data = await api.put<{ items: string[] }>('/notes/categories', { items: next });
      setCategories(data.items.map((item) => ({ name: item, count: categories.find((c) => c.name === item)?.count || 0 })));
      setMessage({ kind: 'ok', text: `已新建分类「${name}」` });
      void load();
    });
  };

  const removeCategory = (name: string) =>
    act(`cat:${name}`, async () => {
      if (!window.confirm(`删除分类「${name}」？该分类下的笔记不会被删除，只是回到未分类。`)) return;
      try {
        await api.del(`/notes/categories/${encodeURIComponent(name)}`);
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          // 仍有笔记在用：先批量改掉分类再删标签
          const list = await api.get<{ items: Note[] }>(`/notes?category=${encodeURIComponent(name)}&limit=200`);
          const ok = window.confirm(`还有 ${list.items.length} 条笔记使用这个分类，把它们改成「未分类」并删除该标签吗？`);
          if (!ok) return;
          await Promise.all(list.items.map((note) => api.patch(`/notes/${note.id}`, { category: '' })));
          await api.del(`/notes/categories/${encodeURIComponent(name)}`);
        } else {
          throw err;
        }
      }
      if (category === name) setCategory('all');
      setMessage({ kind: 'ok', text: `已删除分类「${name}」` });
      void load();
    });

  const shownCategories = useMemo(() => {
    const map = new Map(categories.map((item) => [item.name, item.count]));
    DEFAULT_CATEGORIES.forEach((name) => {
      if (!map.has(name)) map.set(name, 0);
    });
    return Array.from(map.entries()).map(([name, count]) => ({ name, count }));
  }, [categories]);

  return (
    <div className="page study-page">
      <header className="page-head">
        <div>
          <h1>笔记</h1>
          <p>错题、练习、拓展、视频上写的笔记都在这里，可自建分类与互相关联。</p>
        </div>
        <div className="page-head-actions">
          <button
            className="btn primary small"
            onClick={() => {
              const [type, id] = target.split(':');
              setEditing({
                data: {
                  title: '',
                  content: '',
                  category: '课堂随记',
                  tags: [],
                  kbId,
                  links: type && id ? [{ targetType: type as NoteTargetType, targetId: id, label: '' }] : [],
                },
              });
            }}
          >
            <Icon name="plus" size={14} /> 新建笔记
          </button>
        </div>
      </header>

      {message && (
        <div className={cx('banner', message.kind === 'error' ? 'error' : 'success')}>
          <Icon name={message.kind === 'error' ? 'alert' : 'check'} size={16} />
          <span>{message.text}</span>
          <button className="icon-btn tiny" onClick={() => setMessage(null)}>
            <Icon name="close" size={13} />
          </button>
        </div>
      )}

      {target && (
        <div className="banner warn">
          <Icon name="pin" size={15} />
          <span>
            正在查看某条内容关联的笔记（{TARGET_LABEL[target.split(':')[0] as NoteTargetType] || target}）
          </span>
          <button className="link-btn" onClick={() => setParams({}, { replace: true })}>
            看全部笔记
          </button>
        </div>
      )}

      <section className="panel">
        <div className="skill-toolbar">
          <label className="skill-search">
            <Icon name="search" size={15} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索标题、正文或标签" />
            {query && (
              <button className="link-btn" onClick={() => setQuery('')}>
                清空
              </button>
            )}
          </label>
          <div className="skill-filters">
            <button className={cx('chip-btn', category === 'all' && 'active')} onClick={() => setCategory('all')}>
              全部<span className="count">{total}</span>
            </button>
            {shownCategories.map((item) => (
              <span key={item.name} className="cat-chip">
                <button
                  className={cx('chip-btn', category === item.name && 'active')}
                  onClick={() => setCategory(category === item.name ? 'all' : item.name)}
                >
                  {item.name}
                  <span className="count">{item.count}</span>
                </button>
                {item.count === 0 && (
                  <button className="cat-del" title={`删除分类「${item.name}」`} onClick={() => void removeCategory(item.name)}>
                    <Icon name="close" size={11} />
                  </button>
                )}
              </span>
            ))}
            <button className="chip-btn cat-add" onClick={() => void addCategory()}>
              <Icon name="plus" size={13} /> 新建分类
            </button>
            <button className={cx('chip-btn', starred && 'active')} onClick={() => setStarred((prev) => !prev)}>
              <Icon name="star" size={12} /> 只看收藏
            </button>
          </div>
        </div>

        {bases.length > 0 && (
          <div className="chip-row kb-filter">
            <button className={cx('chip-btn', !kbId && 'active')} onClick={() => setKbId('')}>
              所有知识库
            </button>
            {bases.map((kb) => (
              <button key={kb.id} className={cx('chip-btn', kbId === kb.id && 'active')} onClick={() => setKbId(kbId === kb.id ? '' : kb.id)}>
                {kb.name}
              </button>
            ))}
          </div>
        )}

        {loading ? (
          <div className="empty-hint pad">正在加载笔记…</div>
        ) : items.length === 0 ? (
          <div className="empty-hint pad">
            还没有笔记。可以在这里新建，也可以在错题、练习、拓展、视频里点「添加笔记」，笔记会自动关联并落库。
          </div>
        ) : (
          <div className="skill-grid note-grid">
            {items.map((note) => (
              <article key={note.id} className="skill-card">
                <header className="skill-card-head">
                  <span className="skill-card-icon">
                    <Icon name="note" size={18} />
                  </span>
                  <div className="skill-card-title">
                    <h3 title={note.title} onClick={() => setDetail(note)}>
                      {note.title}
                    </h3>
                    <div className="skill-card-badges">
                      <span className="skill-badge cat">{note.category || '未分类'}</span>
                      {note.kbName && <span className="skill-badge">{note.kbName}</span>}
                      {note.links.length > 0 && <span className="skill-badge tools">{note.links.length} 个关联</span>}
                    </div>
                  </div>
                  <button className={cx('icon-btn', note.starred && 'starred')} title={note.starred ? '取消收藏' : '收藏'} onClick={() => void toggleStar(note)}>
                    <Icon name="star" size={15} />
                  </button>
                </header>
                <p className="skill-card-desc note-excerpt" onClick={() => setDetail(note)}>
                  {(note.content || '（空笔记）').slice(0, 120)}
                </p>
                {note.tags.length > 0 && (
                  <div className="chip-row">
                    {note.tags.slice(0, 4).map((tag) => (
                      <span key={tag} className="tag-item">
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
                <div className="mistake-meta">
                  <span className="muted">{formatTime(note.updatedAt)}</span>
                  {note.source && <span className="muted">来自 {SOURCE_LABEL[note.source] || note.source}</span>}
                </div>
                <footer className="skill-card-actions">
                  <button className="btn primary small" onClick={() => setDetail(note)}>
                    查看
                  </button>
                  <button
                    className="btn ghost small"
                    onClick={() =>
                      setEditing({
                        id: note.id,
                        data: {
                          title: note.title,
                          content: note.content,
                          category: note.category,
                          tags: note.tags,
                          kbId: note.kbId,
                          starred: note.starred,
                          links: note.links,
                        },
                      })
                    }
                  >
                    编辑
                  </button>
                  <button className="btn danger-ghost small" onClick={() => void remove(note)} disabled={busy === `${note.id}:del`}>
                    删除
                  </button>
                </footer>
              </article>
            ))}
          </div>
        )}
      </section>

      {editing && (
        <Sheet
          title={
            <>
              <h2 style={{ margin: 0 }}>{editing.id ? '编辑笔记' : '新建笔记'}</h2>
              <span className="muted">支持 Markdown；分类和标签决定它出现在哪个筛选下</span>
            </>
          }
          onClose={() => setEditing(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setEditing(null)}>
                取消
              </button>
              <button className="btn primary" onClick={() => void save()} disabled={busy === 'save'}>
                {busy === 'save' ? '保存中…' : '保存笔记'}
              </button>
            </>
          }
        >
          <NoteForm value={editing.data} bases={bases} shownCategories={shownCategories.map((item) => item.name)} onChange={(data) => setEditing({ ...editing, data })} />
        </Sheet>
      )}

      {detail && (
        <Sheet
          title={
            <>
              <h2 style={{ margin: 0 }}>{detail.title}</h2>
              <div className="skill-card-badges">
                <span className="skill-badge cat">{detail.category || '未分类'}</span>
                {detail.kbName && <span className="skill-badge">{detail.kbName}</span>}
                {detail.starred && <span className="skill-badge pdf">已收藏</span>}
              </div>
            </>
          }
          onClose={() => setDetail(null)}
          footer={
            <>
              <button className="btn ghost small" onClick={() => void toggleStar(detail)}>
                <Icon name="star" size={13} /> {detail.starred ? '取消收藏' : '收藏'}
              </button>
              <button
                className="btn ghost small"
                onClick={() => {
                  setEditing({
                    id: detail.id,
                    data: {
                      title: detail.title,
                      content: detail.content,
                      category: detail.category,
                      tags: detail.tags,
                      kbId: detail.kbId,
                      starred: detail.starred,
                      links: detail.links,
                    },
                  });
                  setDetail(null);
                }}
              >
                编辑
              </button>
              <button
                className="btn ghost small"
                onClick={() => {
                  void navigator.clipboard?.writeText(`# ${detail.title}\n\n${detail.content}`);
                  setMessage({ kind: 'ok', text: '笔记内容已复制' });
                }}
              >
                <Icon name="copy" size={13} /> 复制
              </button>
              <button className="btn danger-ghost small" onClick={() => void remove(detail)}>
                删除
              </button>
            </>
          }
        >
          <div className="note-detail">
            {detail.content ? (
              <div className="markdown-panel">
                <Markdown content={detail.content} />
              </div>
            ) : (
              <div className="empty-hint">这条笔记还没有正文。</div>
            )}
            {detail.tags.length > 0 && (
              <div className="chip-row">
                {detail.tags.map((tag) => (
                  <span key={tag} className="tag-item">
                    {tag}
                  </span>
                ))}
              </div>
            )}
            {detail.links.length > 0 && (
              <div className="skill-detail-block">
                <h3>关联内容</h3>
                <div className="skill-tool-list">
                  {detail.links.map((link) => (
                    <div key={`${link.targetType}:${link.targetId}`} className="skill-tool">
                      <strong>
                        {TARGET_LABEL[link.targetType] || link.targetType}
                        {link.label ? ` · ${link.label}` : ''}
                      </strong>
                      <span>
                        <button
                          className="link-btn"
                          onClick={() => {
                            const route = TARGET_ROUTE[link.targetType];
                            if (!route) return;
                            navigate(
                              link.targetType === 'practice'
                                ? `${route}?id=${link.targetId}`
                                : link.targetType === 'video'
                                  ? `${route}?id=${link.targetId}`
                                  : route,
                            );
                            setDetail(null);
                          }}
                        >
                          打开
                        </button>
                        <button className="link-btn" onClick={() => void unlink(detail, link.targetType, link.targetId)}>
                          取消关联
                        </button>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="skill-detail-rows">
              <div><span>来源</span><em>{TARGET_LABEL[detail.source as NoteTargetType] || detail.source || '手动创建'}</em></div>
              <div><span>创建</span><em>{new Date(`${detail.createdAt}Z`).toLocaleString('zh-CN')}</em></div>
              <div><span>更新</span><em>{new Date(`${detail.updatedAt}Z`).toLocaleString('zh-CN')}</em></div>
            </div>
          </div>
        </Sheet>
      )}
    </div>
  );
}

function NoteForm({
  value,
  bases,
  shownCategories,
  onChange,
}: {
  value: NoteInput;
  bases: { id: string; name: string }[];
  shownCategories: string[];
  onChange: (value: NoteInput) => void;
}) {
  const [linkType, setLinkType] = useState<NoteTargetType>('mistake');
  const [linkId, setLinkId] = useState('');
  const links = value.links || [];
  return (
    <div className="form-grid">
      <label className="field span-2">
        <span>标题 *</span>
        <input value={value.title} maxLength={120} autoFocus onChange={(e) => onChange({ ...value, title: e.target.value })} />
      </label>
      <label className="field">
        <span>分类</span>
        <input
          list="note-category-options"
          value={value.category || ''}
          maxLength={20}
          onChange={(e) => onChange({ ...value, category: e.target.value })}
        />
        <datalist id="note-category-options">
          {shownCategories.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </label>
      <label className="field">
        <span>关联知识库</span>
        <KbChips single bases={bases as never} value={value.kbId ? [value.kbId] : []} onChange={(ids) => onChange({ ...value, kbId: ids[0] || '' })} />
      </label>
      <label className="field span-2">
        <span>正文（支持 Markdown）</span>
        <textarea rows={10} value={value.content || ''} maxLength={20000} onChange={(e) => onChange({ ...value, content: e.target.value })} />
      </label>
      <label className="field span-2">
        <span>关联内容</span>
        <div className="chip-row">
          {links.map((link) => (
            <span key={`${link.targetType}:${link.targetId}`} className="tag-item">
              {TARGET_LABEL[link.targetType] || link.targetType} · {(link.label || link.targetId).slice(0, 12)}
              <button
                type="button"
                onClick={() => onChange({ ...value, links: links.filter((item) => item.targetId !== link.targetId || item.targetType !== link.targetType) })}
              >
                <Icon name="close" size={11} />
              </button>
            </span>
          ))}
        </div>
        <div className="input-row">
          <select className="text-input mini" value={linkType} onChange={(e) => setLinkType(e.target.value as NoteTargetType)}>
            {(Object.keys(TARGET_LABEL) as NoteTargetType[]).map((key) => (
              <option key={key} value={key}>
                {TARGET_LABEL[key]}
              </option>
            ))}
          </select>
          <input className="text-input" value={linkId} placeholder="填入对象 ID（在详情页地址栏可见）" onChange={(e) => setLinkId(e.target.value)} />
          <button
            type="button"
            className="btn ghost small"
            disabled={!linkId.trim()}
            onClick={() => {
              onChange({
                ...value,
                links: [...links, { targetType: linkType, targetId: linkId.trim(), label: '' }],
              });
              setLinkId('');
            }}
          >
            添加
          </button>
        </div>
        <em>从错题 / 练习 / 拓展 / 视频里点「添加笔记」会自动带好关联，这里用于手动补充。</em>
      </label>
      <label className="check-row span-2">
        <input type="checkbox" checked={Boolean(value.starred)} onChange={(e) => onChange({ ...value, starred: e.target.checked })} />
        <span>收藏（在筛选条「只看收藏」里出现）</span>
      </label>
    </div>
  );
}
