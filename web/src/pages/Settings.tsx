import { useEffect, useState } from 'react';
import {
  api,
  ApiError,
  type LlmSettings,
  type PricingSettings,
  type PromptItem,
  type ProviderSummary,
  type RagSettings,
} from '../api';
import { Icon } from '../components/Icon';
import { downloadBlob } from '../utils';
import Preferences from '../components/Preferences';
import ChatPolicy from '../components/ChatPolicy';
import RegistrationSettings from '../components/RegistrationSettings';
import ProviderSection from '../components/ProviderSection';

export default function Settings() {
  useEffect(() => { if (window.location.hash) document.getElementById(window.location.hash.slice(1))?.scrollIntoView(); }, []);
  const [llm, setLlm] = useState<LlmSettings | null>(null);
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [providerCategories, setProviderCategories] = useState<string[]>([]);
  const [backingUp, setBackingUp] = useState(false);
  const [rag, setRag] = useState<RagSettings | null>(null);
  const [siteName, setSiteName] = useState('俊豪私人工作室');
  const [savingRag, setSavingRag] = useState(false);
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [pricing, setPricing] = useState<PricingSettings>({
    inputPerMillion: 0,
    outputPerMillion: 0,
    currency: 'CNY',
  });
  const [prompts, setPrompts] = useState<PromptItem[]>([]);
  const [savingPricing, setSavingPricing] = useState(false);
  const [savingPrompts, setSavingPrompts] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testingEmbed, setTestingEmbed] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwdMsg, setPwdMsg] = useState('');

  useEffect(() => {
    api
      .get<{
        llm: LlmSettings;
        providers?: ProviderSummary[];
        providerCategories?: string[];
        rag: RagSettings;
        general: { siteName: string };
        pricing: PricingSettings;
        prompts: PromptItem[];
      }>('/settings')
      .then((data) => {
        setLlm(data.llm);
        setProviders(data.providers ?? []);
        setProviderCategories(data.providerCategories ?? []);
        setRag(data.rag);
        setSiteName(data.general.siteName);
        setPricing(data.pricing);
        setPrompts(data.prompts);
      })
      .catch((err) => setMessage({ kind: 'error', text: err.message }));
  }, []);

  const loadModels = async () => {
    setMessage(null);
    try {
      const data = await api.get<{ models: string[] }>('/settings/models');
      setMessage({
        kind: 'ok',
        text: data.models.length
          ? `已获取 ${data.models.length} 个模型：${data.models.slice(0, 6).join('、')}${data.models.length > 6 ? ' …' : ''}`
          : '该服务没有返回 /models 列表，模型名需手动填写',
      });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '获取失败' });
    }
  };

  const applyProviders = (items: ProviderSummary[]) => {
    setProviders(items);
    const active = items.find((item) => item.isDefault);
    if (!active) return;
    setLlm({
      baseUrl: active.baseUrl,
      chatModel: active.chatModel,
      embeddingModel: active.embeddingModel,
      embedBaseUrl: active.embedBaseUrl,
      temperature: active.temperature,
      maxTokens: active.maxTokens,
      contextMessages: active.contextMessages,
      systemPrompt: active.systemPrompt,
      hasApiKey: active.hasApiKey,
      apiKeyMasked: active.apiKeyMasked,
      hasEmbedApiKey: active.hasEmbedApiKey,
      embedApiKeyMasked: active.embedApiKeyMasked,
    });
  };

  const downloadBackup = async () => {
    if(navigator.userAgent.includes("AIHubNative")){window.location.assign("/api/settings/backup");return;}
    setBackingUp(true);
    setMessage(null);
    try {
      const res = await fetch('/api/settings/backup', { credentials: 'same-origin' });
      if (!res.ok) throw new Error('备份失败');
      downloadBlob(
        await res.blob(),
        `aihub-backup-${new Date().toISOString().slice(0, 10)}.db`,
      );
      setMessage({ kind: 'ok', text: '备份已下载（管理员主工作区快照，不含成员独立数据库与原始文件）' });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '备份失败' });
    } finally {
      setBackingUp(false);
    }
  };

  const testConnection = async () => {
    setTesting(true);
    setMessage(null);
    try {
      const data = await api.post<{ message: string }>('/settings/test');
      setMessage({ kind: 'ok', text: data.message });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '连接失败' });
    } finally {
      setTesting(false);
    }
  };

  const testEmbedding = async () => {
    setTestingEmbed(true);
    setMessage(null);
    try {
      const data = await api.post<{ message: string }>('/settings/test-embedding');
      setMessage({ kind: 'ok', text: data.message });
    } catch (err) {
      setMessage({
        kind: 'error',
        text: err instanceof ApiError ? err.message : '向量化失败',
      });
    } finally {
      setTestingEmbed(false);
    }
  };

  const saveRag = async () => {
    if (!rag) return;
    setSavingRag(true);
    setMessage(null);
    try {
      const data = await api.put<{ rag: RagSettings }>('/settings/rag', rag);
      setRag(data.rag);
      setMessage({ kind: 'ok', text: '检索设置已保存（新上传的文档使用新的分块参数）' });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '保存失败' });
    } finally {
      setSavingRag(false);
    }
  };

  const saveGeneral = async () => {
    setSavingGeneral(true);
    try {
      await api.put('/settings/general', { siteName });
      document.title = siteName;
      window.dispatchEvent(new Event('aihub:general'));
      setMessage({ kind: 'ok', text: '站点信息已保存' });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '保存失败' });
    } finally {
      setSavingGeneral(false);
    }
  };

  const savePricing = async () => {
    setSavingPricing(true);
    try {
      const data = await api.put<{ pricing: PricingSettings }>('/settings/pricing', pricing);
      setPricing(data.pricing);
      setMessage({ kind: 'ok', text: '单价已保存，统计页费用会自动更新' });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '保存失败' });
    } finally {
      setSavingPricing(false);
    }
  };

  const savePrompts = async () => {
    setSavingPrompts(true);
    try {
      const data = await api.put<{ prompts: PromptItem[] }>('/settings/prompts', {
        items: prompts,
      });
      setPrompts(data.prompts);
      setMessage({ kind: 'ok', text: '提示词模板已保存' });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : '保存失败' });
    } finally {
      setSavingPrompts(false);
    }
  };

  const addPrompt = () => {
    setPrompts((prev) => [
      ...prev,
      { id: `tpl-${Date.now()}`, title: '', content: '' },
    ]);
  };

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdMsg('');
    try {
      await api.post('/auth/password', { oldPassword, newPassword });
      setOldPassword('');
      setNewPassword('');
      setPwdMsg('密码已更新，其他设备需要重新登录');
    } catch (err) {
      setPwdMsg(err instanceof ApiError ? err.message : '修改失败');
    }
  };

  const defaultProvider = providers.find((item) => item.isDefault) ?? null;

  return (
    <div className="page settings-page">
      <div className="page-head">
        <div>
          <h1>进阶设置</h1>
          <p>通用工作台的模型服务、检索策略与站点安全。孩子学习用的模型在「设置 · 模型配置」那张按用途的表里配，这里不影响它。</p>
        </div>
      </div>

      <nav className="settings-nav" aria-label="设置分区">
        <a href="#providers">模型服务</a><a href="#chat-policy">对话策略</a><a href="#preferences">阅读与输入</a><a href="#retrieval">知识检索</a><a href="#templates">提示词模板</a><a href="#security">站点与安全</a><a href="#registration">用户注册</a>
      </nav>
      <RegistrationSettings />
      <Preferences />
      <ChatPolicy />
      {message && (
        <div className={`banner ${message.kind === 'ok' ? 'success' : 'error'}`}>
          <Icon name={message.kind === 'ok' ? 'check' : 'alert'} size={16} />
          <span>{message.text}</span>
          <button className="icon-btn tiny" onClick={() => setMessage(null)}>
            <Icon name="close" size={13} />
          </button>
        </div>
      )}

      <ProviderSection
        providers={providers}
        categories={providerCategories}
        defaults={llm}
        onProviders={applyProviders}
        onCategories={setProviderCategories}
        onMessage={(kind, text) => setMessage({ kind, text })}
      />

      <section className="panel">
        <div className="provider-debug">
          <div className="provider-debug-head">
            <h3>数据备份</h3>
            <span className="muted">下载管理员主工作区数据库；完整备份请同时保存整个 data 目录（含成员工作区）和原密钥</span>
          </div>
          <div className="form-actions">
            <button className="btn ghost" onClick={() => void downloadBackup()} disabled={backingUp}>
              <Icon name="download" size={14} /> {backingUp ? '正在生成备份…' : '下载数据库备份'}
            </button>
          </div>
        </div>

        <div className="provider-debug">
          <div className="provider-debug-head">
            <h3>服务调试</h3>
            <span className="muted">
              以下测试针对默认服务：
              {defaultProvider ? defaultProvider.name : '暂无默认服务'}；单个服务的连通性请在卡片上点「测对话 / 测向量」
            </span>
          </div>
          <div className="form-actions">
            <button className="btn ghost" onClick={loadModels}>
              <Icon name="search" size={14} /> 拉取默认服务的模型列表
            </button>
            <button className="btn ghost" onClick={testConnection} disabled={testing}>
              {testing ? '测试中…' : '测试对话连接'}
            </button>
            <button className="btn ghost" onClick={testEmbedding} disabled={testingEmbed}>
              {testingEmbed ? '测试中…' : '测试向量化'}
            </button>
          </div>
        </div>
      </section>

      <section className="panel" id="retrieval">
        <header className="panel-head">
          <div>
            <h2>知识库检索</h2>
            <span className="muted">调整分块大小与召回数量，修改后建议对旧文档重新索引</span>
          </div>
        </header>

        {rag && (
          <div className="form-grid">
            <label className="field">
              <span>检索模式</span>
              <select
                value={rag.mode}
                onChange={(e) => setRag({ ...rag, mode: e.target.value as RagSettings['mode'] })}
              >
                <option value="hybrid">混合检索（向量 + 关键词）</option>
                <option value="vector">仅向量检索</option>
                <option value="keyword">仅关键词检索</option>
              </select>
            </label>
            <label className="field">
              <span>召回条数 TopK</span>
              <input
                type="number"
                min={1}
                max={20}
                value={rag.topK}
                onChange={(e) => setRag({ ...rag, topK: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>分块大小（字符）</span>
              <input
                type="number"
                min={200}
                max={4000}
                step={100}
                value={rag.chunkSize}
                onChange={(e) => setRag({ ...rag, chunkSize: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>分块重叠（字符）</span>
              <input
                type="number"
                min={0}
                max={1000}
                step={20}
                value={rag.chunkOverlap}
                onChange={(e) => setRag({ ...rag, chunkOverlap: Number(e.target.value) })}
              />
            </label>
            <label className="field">
              <span>向量最低相似度（{rag.minScore.toFixed(2)}）</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={rag.minScore}
                onChange={(e) => setRag({ ...rag, minScore: Number(e.target.value) })}
              />
            </label>
            <div className="form-actions">
              <button className="btn primary" onClick={saveRag} disabled={savingRag}>
                {savingRag ? '保存中…' : '保存检索设置'}
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="panel">
        <header className="panel-head">
          <div>
            <h2>用量单价</h2>
            <span className="muted">
              用于估算费用，单位：每百万 token。填 0 表示不估算（常见价格可查服务商计费页）
            </span>
          </div>
        </header>
        <div className="form-grid">
          <label className="field">
            <span>输入单价（每百万 token）</span>
            <input
              type="number"
              min={0}
              step={0.01}
              value={pricing.inputPerMillion}
              onChange={(e) =>
                setPricing({ ...pricing, inputPerMillion: Number(e.target.value) })
              }
            />
          </label>
          <label className="field">
            <span>输出单价（每百万 token）</span>
            <input
              type="number"
              min={0}
              step={0.01}
              value={pricing.outputPerMillion}
              onChange={(e) =>
                setPricing({ ...pricing, outputPerMillion: Number(e.target.value) })
              }
            />
          </label>
          <label className="field">
            <span>币种</span>
            <select
              value={pricing.currency}
              onChange={(e) =>
                setPricing({ ...pricing, currency: e.target.value as PricingSettings['currency'] })
              }
            >
              <option value="CNY">人民币 CNY</option>
              <option value="USD">美元 USD</option>
            </select>
          </label>
          <div className="form-actions">
            <button className="btn primary" onClick={savePricing} disabled={savingPricing}>
              {savingPricing ? '保存中…' : '保存单价'}
            </button>
          </div>
        </div>
      </section>

      <section className="panel" id="templates">
        <header className="panel-head">
          <div>
            <h2>提示词模板</h2>
            <span className="muted">在聊天输入框的「模板」菜单里一键插入，最多 30 条</span>
          </div>
          <button className="btn ghost small" onClick={addPrompt}>
            <Icon name="plus" size={14} /> 新增模板
          </button>
        </header>
        {prompts.length === 0 && <div className="empty-hint">还没有模板，点右上角新增一条。</div>}
        {prompts.map((p, i) => (
          <div className="prompt-row" key={p.id}>
            <input
              className="prompt-title"
              placeholder="模板名称，例如：总结要点"
              value={p.title}
              maxLength={40}
              onChange={(e) =>
                setPrompts((prev) =>
                  prev.map((x, idx) => (idx === i ? { ...x, title: e.target.value } : x)),
                )
              }
            />
            <textarea
              rows={2}
              placeholder="模板内容，插入后可直接补充正文"
              value={p.content}
              maxLength={4000}
              onChange={(e) =>
                setPrompts((prev) =>
                  prev.map((x, idx) => (idx === i ? { ...x, content: e.target.value } : x)),
                )
              }
            />
            <button
              className="icon-btn"
              title="删除模板"
              onClick={() => setPrompts((prev) => prev.filter((_, idx) => idx !== i))}
            >
              <Icon name="trash" size={15} />
            </button>
          </div>
        ))}
        {prompts.length > 0 && (
          <div className="form-actions">
            <button className="btn primary" onClick={savePrompts} disabled={savingPrompts}>
              {savingPrompts ? '保存中…' : '保存模板'}
            </button>
          </div>
        )}
      </section>

      <section className="panel" id="security">
        <header className="panel-head">
          <h2>站点与安全</h2>
        </header>
        <div className="form-grid">
          <label className="field">
            <span>站点名称</span>
            <input value={siteName} onChange={(e) => setSiteName(e.target.value)} />
          </label>
          <div className="form-actions">
            <button className="btn ghost" onClick={saveGeneral} disabled={savingGeneral}>
              {savingGeneral ? '保存中…' : '保存站点名称'}
            </button>
          </div>
        </div>

        <form className="form-grid pwd-form" onSubmit={changePassword}>
          <label className="field">
            <span>原密码</span>
            <input
              type="password"
              value={oldPassword}
              onChange={(e) => setOldPassword(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span>新密码</span>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              minLength={6}
              required
            />
          </label>
          <div className="form-actions">
            <button className="btn primary" disabled={!oldPassword || newPassword.length < 6}>
              更新密码
            </button>
            {pwdMsg && <span className="muted">{pwdMsg}</span>}
          </div>
        </form>
      </section>
    </div>
  );
}
