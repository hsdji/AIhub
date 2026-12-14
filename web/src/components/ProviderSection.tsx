import { useEffect, useMemo, useState } from 'react';
import {
  api,
  ApiError,
  type LlmSettings,
  type ProviderInput,
  type ProviderSummary,
} from '../api';
import { Icon, type IconName } from './Icon';
import { cx, formatTime } from '../utils';

type Capability = 'all' | 'chat' | 'embed' | 'off';

const CAP_LABEL: Record<Capability, string> = {
  all: '全部',
  chat: '可对话',
  embed: '可向量',
  off: '已停用',
};

const CAP_ICON: Record<string, IconName> = {
  国内: 'globe',
  海外: 'globe',
  本地: 'database',
  向量: 'database',
  语音: 'mic',
};

/** 没打分类时按服务名/地址猜一个图标，避免卡片全是同一个星号 */
function providerIcon(item: ProviderSummary): IconName {
  const hint = `${item.category || ''}${item.name}`;
  for (const key of Object.keys(CAP_ICON)) if (hint.includes(key)) return CAP_ICON[key];
  if (item.canEmbed && !item.canChat) return 'database';
  return 'spark';
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * 模型服务面板：与技能中心同一套卡片交互（搜索 + 能力/分类 chip 筛选 + 卡片网格 + 表单弹窗），
 * 保持「一个服务 = 一张卡」的心智一致。
 */
export default function ProviderSection({
  providers,
  categories,
  defaults,
  onProviders,
  onCategories,
  onMessage,
}: {
  providers: ProviderSummary[];
  categories: string[];
  defaults: LlmSettings | null;
  onProviders: (items: ProviderSummary[]) => void;
  onCategories: (items: string[]) => void;
  onMessage: (kind: 'ok' | 'error', text: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [capFilter, setCapFilter] = useState<Capability>('all');
  const [catFilter, setCatFilter] = useState('all');
  const [form, setForm] = useState<null | { mode: 'create' } | { mode: 'edit'; provider: ProviderSummary }>(null);
  const [detail, setDetail] = useState<ProviderSummary | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [models, setModels] = useState<string[]>([]);

  const mergedCategories = useMemo(
    () => Array.from(new Set([...categories, ...providers.map((item) => item.category || '').filter(Boolean)])),
    [categories, providers],
  );

  const counts = useMemo(() => {
    const stat = {
      all: providers.length,
      chat: providers.filter((item) => item.canChat).length,
      embed: providers.filter((item) => item.canEmbed).length,
      off: providers.filter((item) => !item.enabled).length,
    } as Record<Capability, number>;
    const cat: Record<string, number> = {};
    providers.forEach((item) => {
      const key = item.category || '';
      if (key) cat[key] = (cat[key] || 0) + 1;
    });
    return { stat, cat, uncategorized: providers.filter((item) => !item.category).length };
  }, [providers]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return providers.filter((item) => {
      if (capFilter === 'chat' && !item.canChat) return false;
      if (capFilter === 'embed' && !item.canEmbed) return false;
      if (capFilter === 'off' && item.enabled) return false;
      if (catFilter !== 'all' && (item.category || '') !== catFilter) return false;
      if (!q) return true;
      const hay = `${item.name}${item.baseUrl}${item.chatModel}${item.embeddingModel}${item.category || ''}${item.description || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [providers, query, capFilter, catFilter]);

  /** 拉模型列表：不传 id 时测默认服务，传 id 时只刷该服务，弹窗里也能单独拉 */
  const loadModels = async (providerId?: string) => {
    setBusy(providerId || 'models');
    try {
      const data = await api.get<{ models: string[] }>(
        providerId ? `/settings/providers/${providerId}/models` : '/settings/models',
      );
      setModels(data.models);
      onMessage('ok', `已获取 ${data.models.length} 个模型，可直接在模型输入框里选`);
    } catch (err) {
      onMessage('error', err instanceof ApiError ? err.message : '获取模型列表失败');
    } finally {
      setBusy(null);
    }
  };

  const act = async (key: string, run: () => Promise<void>) => {
    setBusy(key);
    try {
      await run();
    } catch (err) {
      onMessage('error', err instanceof ApiError ? err.message : '操作失败');
    } finally {
      setBusy(null);
    }
  };

  const toggleEnabled = (item: ProviderSummary) =>
    act(item.id, async () => {
      const data = await api.post<{ items: ProviderSummary[] }>(`/settings/providers/${item.id}/enabled`, {
        enabled: !item.enabled,
      });
      onProviders(data.items);
      onMessage('ok', item.enabled ? `已停用「${item.name}」` : `已启用「${item.name}」，会话里即可选择`);
    });

  const markDefault = (item: ProviderSummary) =>
    act(item.id, async () => {
      const data = await api.post<{ items: ProviderSummary[] }>(`/settings/providers/${item.id}/default`);
      onProviders(data.items);
      onMessage('ok', `已把「${item.name}」设为默认服务（向量化与兜底使用）`);
    });

  const runTest = (item: ProviderSummary, kind: 'test' | 'test-embedding') =>
    act(`${item.id}:${kind}`, async () => {
      const result = await api.post<{ message: string; ms: number }>(`/settings/providers/${item.id}/${kind}`);
      onMessage('ok', `${kind === 'test' ? '对话' : '向量化'}连通正常（${result.ms}ms）：${result.message}`);
      // 测速结果落在服务上，重新拉一次让卡片的「最近测试」行刷新
      const data = await api.get<{ items: ProviderSummary[] }>('/settings/providers');
      onProviders(data.items);
    });

  const remove = (item: ProviderSummary) =>
    act(item.id, async () => {
      if (!window.confirm(`删除模型服务「${item.name}」？已绑定它的会话会退回默认服务。`)) return;
      const data = await api.del<{ items: ProviderSummary[] }>(`/settings/providers/${item.id}`);
      onProviders(data.items);
      setDetail(null);
      onMessage('ok', `已删除模型服务「${item.name}」`);
    });

  const addCategory = async () => {
    const name = window.prompt('新分类名称（如：国内 / 本地 / 向量专用）')?.trim();
    if (!name) return;
    await act('cat', async () => {
      const data = await api.post<{ categories: string[] }>('/settings/providers/categories', { name });
      onCategories(data.categories);
      setCatFilter(name);
      onMessage('ok', `已新建分类「${name}」`);
    });
  };

  const removeCategory = async (name: string) => {
    if (!window.confirm(`删除分类「${name}」？服务会保留，只是取消这个标签。`)) return;
    await act('cat', async () => {
      const data = await api.del<{ categories: string[] }>(
        `/settings/providers/categories/${encodeURIComponent(name)}`,
      );
      onCategories(data.categories);
      if (catFilter === name) setCatFilter('all');
      onMessage('ok', `已删除分类「${name}」`);
    });
  };

  /** 默认服务的模型清单：给表单当候选，卡片详情里可按单个服务重新拉取（没填 Key 时不请求，避免无谓的报错） */
  const defaultReady = providers.some((item) => item.isDefault && item.hasApiKey);
  useEffect(() => {
    if (!defaultReady) {
      setModels([]);
      return;
    }
    api
      .get<{ models: string[] }>('/settings/models')
      .then((data) => setModels(data.models))
      .catch(() => setModels([]));
  }, [defaultReady]);

  return (
    <section className="panel" id="providers">
      <header className="panel-head">
        <div>
          <h2>模型服务</h2>
          <span className="muted">
            孩子学习的六条链路（讲题、出题、拍照认题、向量化、朗读、家长侧）只读上面「模型配置」那张用途表，不看这里。
            这一栏服务的是通用对话、简历、视频与移动端：启用的服务可在会话里选择，向量化与兜底使用「默认」服务
          </span>
        </div>
        <button className="btn primary small" onClick={() => setForm({ mode: 'create' })}>
          <Icon name="plus" size={14} /> 新增服务
        </button>
      </header>

      <div className="skill-toolbar">
        <label className="skill-search">
          <Icon name="search" size={15} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索名称、地址或模型"
          />
          {query && (
            <button className="link-btn" onClick={() => setQuery('')}>
              清空
            </button>
          )}
        </label>
        <div className="skill-filters">
          {(['all', 'chat', 'embed', 'off'] as Capability[]).map((cap) => (
            <button
              key={cap}
              className={capFilter === cap ? 'chip-btn active' : 'chip-btn'}
              onClick={() => setCapFilter(cap)}
            >
              {CAP_LABEL[cap]}
              <span className="count">{counts.stat[cap]}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="skill-cats">
        <span className="skill-cats-label">
          <Icon name="briefcase" size={13} />
          分类
        </span>
        <button
          className={catFilter === 'all' ? 'chip-btn active' : 'chip-btn'}
          onClick={() => setCatFilter('all')}
        >
          全部<span className="count">{providers.length}</span>
        </button>
        {mergedCategories.map((name) => (
          <span key={name} className="cat-chip">
            <button
              className={catFilter === name ? 'chip-btn active' : 'chip-btn'}
              onClick={() => setCatFilter(name)}
              title={`筛选分类「${name}」`}
            >
              {name}
              <span className="count">{counts.cat[name] || 0}</span>
            </button>
            <button
              className="cat-del"
              title={`删除分类「${name}」（服务会保留）`}
              onClick={() => void removeCategory(name)}
            >
              <Icon name="close" size={11} />
            </button>
          </span>
        ))}
        <button className="chip-btn cat-add" onClick={() => void addCategory()}>
          <Icon name="plus" size={13} />
          新建分类
        </button>
      </div>

      {providers.length === 0 ? (
        <div className="empty-hint">还没有模型服务，点右上角「新增服务」添加一个。</div>
      ) : filtered.length === 0 ? (
        <div className="empty-hint">没有匹配的服务，试试其他关键词或切换筛选。</div>
      ) : (
        <div className="skill-grid">
          {filtered.map((item) => {
            const test = item.lastTest;
            const running = busy !== null && busy.startsWith(item.id);
            return (
              <article key={item.id} className={item.enabled ? 'skill-card' : 'skill-card off'}>
                <header className="skill-card-head">
                  <span className="skill-card-icon">
                    <Icon name={providerIcon(item)} size={18} />
                  </span>
                  <div className="skill-card-title">
                    <h3 title={item.name}>{item.name}</h3>
                    <div className="skill-card-badges">
                      {item.isDefault && <span className="skill-badge pdf">默认</span>}
                      {item.category && <span className="skill-badge cat">{item.category}</span>}
                      {item.canChat && <span className="skill-badge tools">对话</span>}
                      {item.canEmbed && <span className="skill-badge tools">向量</span>}
                      {!item.hasApiKey && <span className="skill-badge fail">未填 Key</span>}
                      {!item.enabled && <span className="skill-off">已停用</span>}
                    </div>
                  </div>
                  <button
                    className="icon-btn"
                    title="查看详情"
                    onClick={() => {
                      setDetail(item);
                      setModels([]);
                    }}
                  >
                    <Icon name="eye" size={15} />
                  </button>
                </header>

                <p className="skill-card-desc">
                  {item.description || hostOf(item.baseUrl)}
                </p>

                <ul className="skill-card-examples">
                  <li title={item.chatModel}>对话模型：{item.chatModel || '未配置'}</li>
                  <li title={item.embeddingModel}>
                    向量模型：{item.embeddingModel || '未配置（退化为关键词检索）'}
                  </li>
                </ul>

                <div className={cx('skill-test', test ? (test.ok ? 'ok' : 'fail') : '')} style={test ? undefined : { display: 'none' }}>
                  {test && (
                    <>
                      <Icon name={test.ok ? 'check' : 'alert'} size={13} />
                      <span title={test.error || ''}>
                        {test.ok ? `${test.ms}ms · ${formatTime(test.at)}` : `${test.error || '失败'} · ${formatTime(test.at)}`}
                      </span>
                    </>
                  )}
                </div>

                <footer className="skill-card-actions">
                  <button
                    className="btn ghost small"
                    onClick={() => void runTest(item, 'test')}
                    disabled={running || !item.hasApiKey}
                  >
                    {busy === `${item.id}:test` ? '测试中…' : '测对话'}
                  </button>
                  <button
                    className="btn ghost small"
                    onClick={() => void runTest(item, 'test-embedding')}
                    disabled={running || !item.hasApiKey || !item.embeddingModel}
                  >
                    {busy === `${item.id}:test-embedding` ? '测试中…' : '测向量'}
                  </button>
                  {item.enabled && !item.isDefault && (
                    <button
                      className="btn primary small"
                      onClick={() => void markDefault(item)}
                      disabled={running}
                    >
                      设为默认
                    </button>
                  )}
                  <button className="btn ghost small" onClick={() => setForm({ mode: 'edit', provider: item })}>
                    编辑
                  </button>
                  <button className="btn ghost small" onClick={() => void toggleEnabled(item)} disabled={running}>
                    {busy === item.id ? '处理中…' : item.enabled ? '停用' : '启用'}
                  </button>
                  <button className="btn danger-ghost small" onClick={() => void remove(item)} disabled={running}>
                    删除
                  </button>
                </footer>
              </article>
            );
          })}
          <button className="skill-card skill-card-add" onClick={() => setForm({ mode: 'create' })}>
            <Icon name="plus" size={22} />
            <span>新增服务</span>
          </button>
        </div>
      )}

      {form && (
        <ProviderModal
          mode={form.mode}
          provider={form.mode === 'edit' ? form.provider : undefined}
          defaults={defaults}
          models={models}
          categories={mergedCategories}
          onClose={() => setForm(null)}
          onSaved={(items, saved) => {
            onProviders(items);
            setForm(null);
            onMessage('ok', `模型服务「${saved.name}」已保存`);
          }}
        />
      )}

      {detail && (
        <ProviderDetailModal
          key={detail.id}
          provider={providers.find((item) => item.id === detail.id) || detail}
          models={models}
          busy={busy}
          onClose={() => setDetail(null)}
          onEdit={() => {
            setForm({ mode: 'edit', provider: detail });
            setDetail(null);
          }}
          onTest={(kind) => void runTest(detail, kind)}
          onToggle={() => void toggleEnabled(detail)}
          onModels={() => void loadModels(detail.id)}
        />
      )}
    </section>
  );
}

function ProviderDetailModal({
  provider,
  models,
  busy,
  onClose,
  onEdit,
  onTest,
  onToggle,
  onModels,
}: {
  provider: ProviderSummary;
  models: string[];
  busy: string | null;
  onClose: () => void;
  onEdit: () => void;
  onTest: (kind: 'test' | 'test-embedding') => void;
  onToggle: () => void;
  onModels: () => void;
}) {
  const rows: [string, string][] = [
    ['Base URL', provider.baseUrl],
    ['对话模型', provider.chatModel || '未配置'],
    ['向量模型', provider.embeddingModel || '未配置'],
    ['向量地址', provider.embedBaseUrl || '复用对话服务的 Base URL'],
    ['API Key', provider.hasApiKey ? provider.apiKeyMasked : '未配置'],
    ['向量 Key', provider.hasEmbedApiKey ? provider.embedApiKeyMasked : provider.hasApiKey ? '复用对话 Key' : '未配置'],
    ['温度 / 上限', `${provider.temperature} · ${provider.maxTokens} tokens`],
    ['历史条数', `${provider.contextMessages} 条`],
    ['分类', provider.category || '未分类'],
  ];
  const usable = models.filter((m) => m.toLowerCase().includes('embed') || m.toLowerCase().includes('bge'));
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide skill-modal" onClick={(e) => e.stopPropagation()}>
        <header className="skill-card-head">
          <span className="skill-card-icon">
            <Icon name={providerIcon(provider)} size={18} />
          </span>
          <div className="skill-card-title">
            <h2 style={{ margin: 0 }}>{provider.name}</h2>
            <div className="skill-card-badges">
              {provider.isDefault && <span className="skill-badge pdf">默认服务</span>}
              {provider.category && <span className="skill-badge cat">{provider.category}</span>}
              {!provider.enabled && <span className="skill-off">已停用</span>}
            </div>
          </div>
          <button className="icon-btn" title="关闭" onClick={onClose}>
            <Icon name="close" size={15} />
          </button>
        </header>

        {provider.description && <p className="skill-card-desc">{provider.description}</p>}

        <div className="skill-detail-rows">
          {rows.map(([label, value]) => (
            <div key={label}>
              <span>{label}</span>
              <em>{value}</em>
            </div>
          ))}
        </div>

        <div className="skill-detail-block">
          <header>
            <h3>系统提示词</h3>
          </header>
          <p>{provider.systemPrompt || '（未设置，使用全局默认）'}</p>
        </div>

        {usable.length > 0 && (
          <div className="skill-detail-block">
            <header>
              <h3>该服务可用的向量模型</h3>
              <button className="btn ghost small" onClick={onModels} disabled={busy === provider.id}>
                {busy === provider.id ? '拉取中…' : '重新拉取'}
              </button>
            </header>
            <div className="skill-tool-list">
              {usable.slice(0, 12).map((model) => (
                <div key={model} className="skill-tool">
                  <strong>{model}</strong>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="modal-actions">
          <button className="btn ghost small" onClick={() => onTest('test')} disabled={!provider.hasApiKey}>
            测试对话
          </button>
          <button className="btn ghost small" onClick={() => onTest('test-embedding')} disabled={!provider.embeddingModel}>
            测试向量
          </button>
          <button className="btn ghost small" onClick={onToggle}>
            {provider.enabled ? '停用' : '启用'}
          </button>
          <button className="btn primary small" onClick={onEdit}>
            <Icon name="edit" size={13} /> 编辑
          </button>
        </div>
      </div>
    </div>
  );
}

const EMBEDDING_PRESETS = [
  { label: '硅基流动 bge-m3', baseUrl: 'https://api.siliconflow.cn/v1', model: 'BAAI/bge-m3' },
  {
    label: '阿里云 text-embedding-v3',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'text-embedding-v3',
  },
  {
    label: '智谱 embedding-3',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'embedding-3',
  },
  {
    label: 'OpenAI text-embedding-3-small',
    baseUrl: 'https://api.openai.com/v1',
    model: 'text-embedding-3-small',
  },
];

function ProviderModal({
  mode,
  provider,
  defaults,
  models,
  categories,
  onClose,
  onSaved,
}: {
  mode: 'create' | 'edit';
  provider?: ProviderSummary;
  defaults: LlmSettings | null;
  models: string[];
  categories: string[];
  onClose: () => void;
  onSaved: (items: ProviderSummary[], provider: ProviderSummary) => void;
}) {
  const [name, setName] = useState(provider?.name ?? '');
  const [category, setCategory] = useState(provider?.category ?? '');
  const [description, setDescription] = useState(provider?.description ?? '');
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? 'https://api.openai.com/v1');
  const [apiKey, setApiKey] = useState('');
  const [chatModel, setChatModel] = useState(provider?.chatModel ?? '');
  const [embeddingModel, setEmbeddingModel] = useState(provider?.embeddingModel ?? '');
  const [embedBaseUrl, setEmbedBaseUrl] = useState(provider?.embedBaseUrl ?? '');
  const [embedApiKey, setEmbedApiKey] = useState('');
  const [temperature, setTemperature] = useState(provider?.temperature ?? 0.7);
  const [maxTokens, setMaxTokens] = useState(provider?.maxTokens ?? 2048);
  const [contextMessages, setContextMessages] = useState(provider?.contextMessages ?? 12);
  const [systemPrompt, setSystemPrompt] = useState(
    provider?.systemPrompt ?? defaults?.systemPrompt ?? '',
  );
  const [clearingApiKey, setClearingApiKey] = useState(false);
  const [clearingEmbedKey, setClearingEmbedKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    if (!name.trim() || !baseUrl.trim() || !chatModel.trim()) {
      setError('请填写服务名称、Base URL 与对话模型');
      return;
    }
    setSaving(true);
    setError('');
    const payload: ProviderInput = {
      name: name.trim(),
      baseUrl: baseUrl.trim(),
      chatModel: chatModel.trim(),
      embeddingModel: embeddingModel.trim(),
      embedBaseUrl: embedBaseUrl.trim(),
      temperature,
      maxTokens,
      contextMessages,
      systemPrompt,
      category: category.trim(),
      description: description.trim(),
    };
    if (apiKey.trim()) payload.apiKey = apiKey.trim();
    if (embedApiKey.trim()) payload.embedApiKey = embedApiKey.trim();
    if (mode === 'create') payload.enabled = true;

    try {
      const data =
        mode === 'create'
          ? await api.post<{ provider: ProviderSummary; items: ProviderSummary[] }>('/settings/providers', payload)
          : await api.put<{ provider: ProviderSummary; items: ProviderSummary[] }>(
              `/settings/providers/${provider?.id}`,
              payload,
            );
      onSaved(data.items, data.provider);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal wide provider-modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2>{mode === 'create' ? '新增模型服务' : '编辑模型服务'}</h2>
        <div className="form-grid provider-form">
          <label className="field">
            <span>名称</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：DeepSeek / 本地 Ollama"
              maxLength={40}
              required
              autoFocus
            />
          </label>
          <label className="field">
            <span>分类（可选）</span>
            <input
              list="provider-category-options"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="如：国内 / 本地 / 向量专用"
              maxLength={20}
            />
            <datalist id="provider-category-options">
              {categories.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
          </label>

          <label className="field span-2">
            <span>用途说明（可选）</span>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="卡片上显示一行，例如「出题和总结都用它，向量走硅基流动」"
              maxLength={300}
            />
          </label>

          <label className="field span-2">
            <span>Base URL</span>
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.openai.com/v1"
              required
            />
            <em>需包含版本路径，通常以 /v1 结尾；不要带 /chat/completions。</em>
          </label>

          <label className="field span-2">
            <span>
              API Key
              {provider?.hasApiKey && <i className="tag-ok">已配置 {provider.apiKeyMasked}</i>}
            </span>
            <div className="input-row">
              <input
                type="password"
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  setClearingApiKey(false);
                }}
                placeholder={mode === 'edit' ? '留空保持不变' : 'sk-...'}
                autoComplete="off"
              />
              {mode === 'edit' && provider?.hasApiKey && !clearingApiKey && (
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => {
                    setApiKey('__clear__');
                    setClearingApiKey(true);
                  }}
                >
                  清除
                </button>
              )}
            </div>
            {clearingApiKey ? <em>保存后将清除已配置的 Key。</em> : <em>密钥加密存储，页面只显示掩码。</em>}
          </label>

          <label className="field">
            <span>对话模型</span>
            <input
              list="provider-model-options"
              value={chatModel}
              onChange={(e) => setChatModel(e.target.value)}
              placeholder="gpt-4o-mini"
              required
            />
          </label>
          <label className="field">
            <span>Embedding 模型</span>
            <input
              list="provider-model-options"
              value={embeddingModel}
              onChange={(e) => setEmbeddingModel(e.target.value)}
              placeholder="text-embedding-3-small"
            />
            <em>留空则退化为关键词检索。</em>
          </label>
          <datalist id="provider-model-options">
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>

          <label className="field span-2">
            <span>常用向量服务</span>
            <div className="embed-presets">
              {EMBEDDING_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="chip-btn"
                  onClick={() => {
                    setEmbedBaseUrl(preset.baseUrl);
                    setEmbeddingModel(preset.model);
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <em>点击后自动填入下方地址与模型，API Key 仍需在下方单独填写。</em>
          </label>

          <label className="field span-2">
            <span>Embedding Base URL（可选）</span>
            <input
              value={embedBaseUrl}
              onChange={(e) => setEmbedBaseUrl(e.target.value)}
              placeholder="留空则复用上方的 Base URL"
            />
            <em>对话和向量服务不是同一家时填写，需支持 /embeddings 接口。</em>
          </label>

          <label className="field span-2">
            <span>
              Embedding API Key（可选）
              {provider?.hasEmbedApiKey && <i className="tag-ok">已配置 {provider.embedApiKeyMasked}</i>}
            </span>
            <div className="input-row">
              <input
                type="password"
                value={embedApiKey}
                onChange={(e) => {
                  setEmbedApiKey(e.target.value);
                  setClearingEmbedKey(false);
                }}
                placeholder={mode === 'edit' ? '留空保持不变' : '留空则复用上方的 API Key'}
                autoComplete="off"
              />
              {mode === 'edit' && provider?.hasEmbedApiKey && !clearingEmbedKey && (
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => {
                    setEmbedApiKey('__clear__');
                    setClearingEmbedKey(true);
                  }}
                >
                  清除
                </button>
              )}
            </div>
            {clearingEmbedKey ? <em>保存后将清除已配置的 Embedding Key。</em> : <em>留空则复用上方的 API Key。</em>}
          </label>

          <label className="field">
            <span>温度（{temperature.toFixed(1)}）</span>
            <input
              type="range"
              min={0}
              max={2}
              step={0.1}
              value={temperature}
              onChange={(e) => setTemperature(Number(e.target.value))}
            />
          </label>
          <label className="field">
            <span>最大输出 Tokens</span>
            <input
              type="number"
              min={64}
              max={32000}
              value={maxTokens}
              onChange={(e) => setMaxTokens(Number(e.target.value))}
            />
          </label>
          <label className="field">
            <span>携带历史消息条数</span>
            <input
              type="number"
              min={2}
              max={100}
              value={contextMessages}
              onChange={(e) => setContextMessages(Number(e.target.value))}
            />
          </label>

          <label className="field span-2">
            <span>系统提示词</span>
            <textarea
              rows={4}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder="你是一个严谨、友善的中文 AI 助手…"
            />
          </label>
        </div>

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
