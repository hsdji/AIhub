import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError, type ExtensionItem } from '../api';
import { Icon } from '../components/Icon';
import Markdown from '../components/Markdown';
import { cx, formatTime } from '../utils';
import {
  Difficulty,
  ExplainVideoButton,
  KbChips,
  LinkedNotes,
  Sheet,
  useKnowledgeBases,
} from '../components/learning';

export default function Extensions() {
  const bases = useKnowledgeBases();
  const [items, setItems] = useState<ExtensionItem[]>([]);
  const [modules, setModules] = useState<{ name: string; count: number }[]>([]);
  const [stages, setStages] = useState<string[]>(['学前', '小学', '初中', '高中', '成人']);
  const fromUrl = () => new URLSearchParams(window.location.search);
  const [module, setModule] = useState(fromUrl().get('module') || '');
  const [stage, setStage] = useState(fromUrl().get('stage') || '');
  const [kbId, setKbId] = useState(fromUrl().get('kbId') || '');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [form, setForm] = useState<{ kbId: string; module: string; stage: string; topic: string; count: number; createNotes: boolean; offline: boolean } | null>(null);
  const [detail, setDetail] = useState<ExtensionItem | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const search = new URLSearchParams({ limit: '60' });
      if (module && module !== 'all') search.set('module', module);
      if (stage) search.set('stage', stage);
      if (kbId) search.set('kbId', kbId);
      if (query.trim()) search.set('q', query.trim().slice(0, 60));
      const data = await api.get<{
        items: ExtensionItem[];
        modules: { name: string; count: number }[];
        stages: string[];
      }>(`/extensions?${search}`);
      setItems(data.items);
      setModules(data.modules);
      if (data.stages?.length) setStages(data.stages);
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '加载拓展内容失败' });
    } finally {
      setLoading(false);
    }
  }, [module, stage, kbId, query]);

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

  const generate = () =>
    act('generate', async () => {
      if (!form) return;
      const data = await api.post<{ items: ExtensionItem[]; searched: { title: string }[]; title: string }>(
        '/extensions/generate',
        {
          kbId: form.kbId || undefined,
          module: form.module,
          stage: form.stage,
          topic: form.topic || undefined,
          count: form.count,
          createNotes: form.createNotes,
          offline: form.offline || undefined,
        },
      );
      setMessage({
        kind: 'ok',
        text: `已生成 ${data.items.length} 条「${form.module}」拓展（联网参考 ${data.searched.length} 个来源${form.createNotes ? '，并落成笔记' : ''}）`,
      });
      setForm(null);
      setModule(form.module);
      void load();
    });

  const remove = (item: ExtensionItem) =>
    act(`${item.id}:del`, async () => {
      if (!window.confirm(`删除拓展条目「${item.title}」？关联笔记一并删除。`)) return;
      await api.del(`/extensions/${item.id}`);
      setItems((prev) => prev.filter((row) => row.id !== item.id));
      setDetail(null);
      void load();
    });

  const total = useMemo(() => modules.reduce((sum, item) => sum + item.count, 0), [modules]);

  return (
    <div className="page study-page">
      <header className="page-head">
        <div>
          <h1>知识拓展</h1>
          <p>
            以知识库为锚点，按学段联网搜集竞赛 / 拓展资料（奥数、思维、实验、阅读…），整理成可复习的条目并自动落成笔记。
            {total ? ` 目前共 ${total} 条。` : ''}
          </p>
        </div>
        <div className="page-head-actions">
          <button
            className="btn primary small"
            onClick={() =>
              setForm({
                kbId: kbId || bases[0]?.id || '',
                module: module && module !== 'all' ? module : '奥数',
                stage: stage || '小学',
                topic: '',
                count: 3,
                createNotes: true,
                offline: false,
              })
            }
          >
            <Icon name="spark" size={14} /> 生成拓展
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

      <section className="panel">
        <div className="skill-toolbar">
          <label className="skill-search">
            <Icon name="search" size={15} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索标题、简介或正文" />
            {query && (
              <button className="link-btn" onClick={() => setQuery('')}>
                清空
              </button>
            )}
          </label>
          <div className="skill-filters">
            {modules.map((item) => (
              <button
                key={item.name}
                className={cx('chip-btn', (module || 'all') === item.name && 'active')}
                onClick={() => setModule(module === item.name ? '' : item.name)}
              >
                {item.name}
                <span className="count">{item.count}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="skill-cats">
          <span className="skill-cats-label">
            <Icon name="book" size={13} />
            学段
          </span>
          <button className={cx('chip-btn', !stage && 'active')} onClick={() => setStage('')}>
            全部
          </button>
          {stages.map((item) => (
            <button key={item} className={cx('chip-btn', stage === item && 'active')} onClick={() => setStage(stage === item ? '' : item)}>
              {item}
            </button>
          ))}
          {bases.length > 0 && (
            <>
              <span className="skill-cats-label">
                <Icon name="database" size={13} />
                知识库
              </span>
              <button className={cx('chip-btn', !kbId && 'active')} onClick={() => setKbId('')}>
                全部
              </button>
              {bases.map((kb) => (
                <button key={kb.id} className={cx('chip-btn', kbId === kb.id && 'active')} onClick={() => setKbId(kbId === kb.id ? '' : kb.id)}>
                  {kb.name}
                </button>
              ))}
            </>
          )}
        </div>

        {loading ? (
          <div className="empty-hint pad">正在加载拓展内容…</div>
        ) : items.length === 0 ? (
          <div className="empty-hint pad">
            还没有拓展条目。点右上角「生成拓展」，选一个知识库和模块（例如奥数），系统会联网找该学段的竞赛题型，再结合你的资料整理成条目。
          </div>
        ) : (
          <div className="skill-grid">
            {items.map((item) => (
              <article key={item.id} className="skill-card">
                <header className="skill-card-head">
                  <span className="skill-card-icon">
                    <Icon name="globe" size={18} />
                  </span>
                  <div className="skill-card-title">
                    <h3 title={item.title} onClick={() => setDetail(item)}>
                      {item.title}
                    </h3>
                    <div className="skill-card-badges">
                      <span className="skill-badge cat">{item.module}</span>
                      {item.stage && <span className="skill-badge">{item.stage}</span>}
                      {item.kbName && <span className="skill-badge">{item.kbName}</span>}
                      {item.sources.length > 0 && <span className="skill-badge tools">{item.sources.length} 个来源</span>}
                      {item.noteId && <span className="skill-badge pdf">已落笔记</span>}
                    </div>
                  </div>
                  <Difficulty value={item.difficulty} />
                </header>
                <p className="skill-card-desc" title={item.summary}>
                  {item.summary}
                </p>
                <ul className="skill-card-examples">
                  {item.tags.slice(0, 2).map((tag) => (
                    <li key={tag}>#{tag}</li>
                  ))}
                  {item.tags.length === 0 && <li className="more">{formatTime(item.createdAt)} 生成</li>}
                </ul>
                <footer className="skill-card-actions">
                  <button className="btn primary small" onClick={() => setDetail(item)}>
                    查看
                  </button>
                  <ExplainVideoButton params={{ extensionId: item.id }} label="做成动画" onMessage={(kind, text) => setMessage({ kind, text })} />
                  <button className="btn danger-ghost small" onClick={() => void remove(item)} disabled={busy === `${item.id}:del`}>
                    删除
                  </button>
                </footer>
              </article>
            ))}
          </div>
        )}
      </section>

      {form && (
        <Sheet
          title={
            <>
              <h2 style={{ margin: 0 }}>生成知识拓展</h2>
              <span className="muted">先联网搜该学段该模块的竞赛 / 拓展资料，再结合知识库内容整理成条目</span>
            </>
          }
          onClose={() => setForm(null)}
          footer={
            <>
              <button className="btn ghost" onClick={() => setForm(null)}>
                取消
              </button>
              <button className="btn primary" onClick={() => void generate()} disabled={busy === 'generate'}>
                {busy === 'generate' ? '搜索并整理中（约 30~90 秒）…' : '开始生成'}
              </button>
            </>
          }
        >
          <div className="form-grid">
            <label className="field span-2">
              <span>锚定的知识库（可留空，仅按主题搜索）</span>
              <KbChips single bases={bases} value={form.kbId ? [form.kbId] : []} onChange={(ids) => setForm({ ...form, kbId: ids[0] || '' })} />
            </label>
            <label className="field span-2">
              <span>模块</span>
              <div className="chip-row">
                {modules.map((item) => (
                  <button
                    key={item.name}
                    type="button"
                    className={cx('chip-btn', form.module === item.name && 'active')}
                    onClick={() => setForm({ ...form, module: item.name })}
                  >
                    {item.name}
                  </button>
                ))}
              </div>
            </label>
            <label className="field">
              <span>学段</span>
              <select value={form.stage} onChange={(e) => setForm({ ...form, stage: e.target.value })}>
                {stages.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>条数（{form.count}）</span>
              <input type="range" min={1} max={6} value={form.count} onChange={(e) => setForm({ ...form, count: Number(e.target.value) })} />
            </label>
            <label className="field span-2">
              <span>主题（可选）</span>
              <input value={form.topic} maxLength={100} placeholder="例如：鸡兔同笼、行程问题、古诗文鉴赏" onChange={(e) => setForm({ ...form, topic: e.target.value })} />
            </label>
            <label className="check-row">
              <input type="checkbox" checked={form.createNotes} onChange={(e) => setForm({ ...form, createNotes: e.target.checked })} />
              <span>同时生成笔记（在「笔记」页可见）</span>
            </label>
            <label className="check-row">
              <input type="checkbox" checked={form.offline} onChange={(e) => setForm({ ...form, offline: e.target.checked })} />
              <span>不联网，只用知识库内容整理</span>
            </label>
          </div>
        </Sheet>
      )}

      {detail && (
        <Sheet
          title={
            <>
              <h2 style={{ margin: 0 }}>{detail.title}</h2>
              <div className="skill-card-badges">
                <span className="skill-badge cat">{detail.module}</span>
                {detail.stage && <span className="skill-badge">{detail.stage}</span>}
                <Difficulty value={detail.difficulty} />
              </div>
            </>
          }
          onClose={() => setDetail(null)}
          footer={
            <>
              <ExplainVideoButton params={{ extensionId: detail.id }} label="做成讲解动画" onMessage={(kind, text) => setMessage({ kind, text })} />
              <button className="btn danger-ghost small" onClick={() => void remove(detail)}>
                删除
              </button>
            </>
          }
        >
          <div className="note-detail">
            <p className="lead">{detail.summary}</p>
            <div className="markdown-panel">
              <Markdown content={detail.content} />
            </div>
            {detail.sources.length > 0 && (
              <div className="skill-detail-block">
                <h3>联网来源</h3>
                <div className="skill-tool-list">
                  {detail.sources.map((source) => (
                    <div key={source.url} className="skill-tool">
                      <strong>
                        <a href={source.url} target="_blank" rel="noreferrer">
                          {source.title || source.url}
                        </a>
                      </strong>
                      <span>{source.snippet}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="skill-detail-rows">
              <div><span>知识库</span><em>{detail.kbName || '未绑定'}</em></div>
              <div><span>标签</span><em>{detail.tags.join('、') || '无'}</em></div>
              <div><span>生成时间</span><em>{new Date(`${detail.createdAt}Z`).toLocaleString('zh-CN')}</em></div>
            </div>
            <LinkedNotes targetType="extension" targetId={detail.id} defaultTitle={detail.title} defaultCategory="竞赛拓展" />
          </div>
        </Sheet>
      )}
    </div>
  );
}
