import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api';
import { Icon } from '../components/Icon';
import { cx, formatTime } from '../utils';
import type { ModelRole, RoleView } from './api';
import { useKidsBody } from './ui';

/**
 * 设置 · 模型配置（儿童版，照 docs/design/kids-prototype.html 的 s-models 屏）。
 * 一个用途一行，各自填地址、密钥、模型；孩子学习的六条链路只认这张表，
 * 缺哪一行就按那一行写明的退路走，不再有「默认服务」这种全局开关。
 */

const ROLE_ICON: Record<ModelRole, 'chat' | 'target' | 'image' | 'database' | 'mic' | 'user'> = {
  tutor: 'chat',
  practice: 'target',
  ocr: 'image',
  embed: 'database',
  tts: 'mic',
  parent: 'user',
};

const KIND_LABEL: Record<RoleView['kind'], string> = {
  chat: '对话模型',
  vision: '必须支持图片输入',
  embed: '向量模型 · 没有温度与最大输出',
  tts: '语音合成 · 要填音色',
};

interface Draft {
  baseUrl: string;
  apiKey: string;
  clearKey: boolean;
  model: string;
  voice: string;
  temperature: string;
  maxTokens: string;
}

function draftOf(item: RoleView): Draft {
  return {
    baseUrl: item.baseUrl,
    apiKey: '',
    clearKey: false,
    model: item.model,
    voice: item.voice,
    temperature: String(item.temperature ?? 0.7),
    maxTokens: String(item.maxTokens ?? 2048),
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/** 折叠行上的一句话现状：模型名 · 地址 · 参数 · 上次试跑 */
function summaryOf(item: RoleView): string {
  if (!item.baseUrl && !item.model) return `还没填地址与模型 · ${item.degrade || '配好就能用'}`;
  const bits: string[] = [];
  if (item.model) bits.push(item.model);
  if (item.baseUrl) bits.push(hostOf(item.baseUrl) || item.baseUrl);
  if (item.kind === 'tts' && item.voice) bits.push(`音色 ${item.voice}`);
  if (item.kind !== 'embed') bits.push(`温度 ${item.temperature} · 最多 ${item.maxTokens} 字`);
  if (item.state === 'saved') bits.push('改过配置 · 待试跑');
  else if (item.lastTest?.at) bits.push(`${formatTime(item.lastTest.at)}试跑${item.lastTest.ms ? ` · ${item.lastTest.ms} ms` : ''}`);
  else bits.push('未试跑');
  return bits.join(' · ');
}

export default function KidsModelRoles() {
  useKidsBody(true);
  const navigate = useNavigate();
  const [roles, setRoles] = useState<RoleView[]>([]);
  const [pendingReindex, setPendingReindex] = useState(0);
  const [open, setOpen] = useState<ModelRole | ''>('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState<'' | 'save' | 'test' | 'pull' | 'copy'>('');
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [loadError, setLoadError] = useState('');

  const load = () =>
    api
      .get<{ items: RoleView[]; pendingReindex?: number }>('/settings/roles')
      .then((data) => {
        setRoles(data.items || []);
        setPendingReindex(data.pendingReindex ?? 0);
        setLoadError('');
      })
      .catch((err) => setLoadError(err instanceof ApiError ? err.message : '模型用途读取失败（只有管理员能进这一屏）'));

  useEffect(() => {
    void load();
  }, []);

  const configuredCount = useMemo(() => roles.filter((item) => item.configured).length, [roles]);
  /** 与后端 roleCapabilities().missing 同口径：有退路的用途没配不算「不能用」 */
  const hardMissing = useMemo(
    () => roles.filter((item) => !item.configured && !item.degrade).map((item) => item.name),
    [roles],
  );
  const softMissing = useMemo(
    () => roles.filter((item) => !item.configured && item.degrade).map((item) => item.name),
    [roles],
  );
  const active = open ? roles.find((item) => item.role === open) : undefined;

  const dirty = useMemo(() => {
    if (!active || !draft) return false;
    const numOk = active.kind !== 'embed';
    return (
      draft.baseUrl.trim() !== active.baseUrl ||
      draft.model.trim() !== active.model ||
      draft.voice.trim() !== active.voice ||
      (numOk && (Number(draft.temperature) !== active.temperature || Number(draft.maxTokens) !== active.maxTokens)) ||
      Boolean(draft.apiKey.trim()) ||
      draft.clearKey
    );
  }, [active, draft]);

  const toggle = (item: RoleView) => {
    if (open === item.role) {
      setOpen('');
      setDraft(null);
      setModels([]);
      setNote(null);
      return;
    }
    setOpen(item.role);
    setDraft(draftOf(item));
    setModels([]);
    setNote(null);
  };

  const applyMany = (data: { items?: RoleView[]; pendingReindex?: number }) => {
    if (data.items) setRoles(data.items);
    if (typeof data.pendingReindex === 'number') setPendingReindex(data.pendingReindex);
  };

  const save = async () => {
    if (!active || !draft) return;
    const body: Record<string, string | number> = {};
    if (draft.baseUrl.trim() !== active.baseUrl) body.baseUrl = draft.baseUrl.trim();
    if (draft.model.trim() !== active.model) body.model = draft.model.trim();
    if (draft.voice.trim() !== active.voice) body.voice = draft.voice.trim();
    if (active.kind !== 'embed') {
      const temperature = Number(draft.temperature);
      const maxTokens = Number(draft.maxTokens);
      if (Number.isFinite(temperature) && temperature !== active.temperature) body.temperature = Math.min(2, Math.max(0, temperature));
      if (Number.isFinite(maxTokens) && maxTokens !== active.maxTokens) body.maxTokens = Math.min(32000, Math.max(64, Math.round(maxTokens)));
    }
    if (draft.clearKey) body.apiKey = '__clear__';
    else if (draft.apiKey.trim()) body.apiKey = draft.apiKey.trim();
    if (!Object.keys(body).length) {
      setNote({ kind: 'error', text: '这一行没有改动，填了再保存' });
      return;
    }
    setBusy('save');
    setNote(null);
    try {
      const data = await api.put<{ item: RoleView; items: RoleView[]; pendingReindex?: number }>(
        `/settings/roles/${active.role}`,
        body,
      );
      applyMany(data);
      setDraft(draftOf(data.item));
      setNote({
        kind: 'ok',
        text:
          active.kind === 'embed' && data.pendingReindex
            ? `已保存「${data.item.name}」：旧向量 ${data.pendingReindex} 段与新模型不可比，去「资料库」重建；重建前讲解退回关键词检索`
            : `已保存「${data.item.name}」，状态回到「已保存 · 未试跑」，点「试跑这一项」才算真的能用`,
      });
    } catch (err) {
      setNote({ kind: 'error', text: err instanceof ApiError ? err.message : '保存失败' });
    } finally {
      setBusy('');
    }
  };

  const test = async () => {
    if (!active) return;
    if (dirty) {
      setNote({ kind: 'error', text: '先保存这一行再试跑：试跑测的是已保存的地址、密钥与模型' });
      return;
    }
    if (!active.configured) {
      setNote({ kind: 'error', text: '地址、模型名、API Key 三项齐备才能试跑' });
      return;
    }
    setBusy('test');
    setNote(null);
    try {
      const data = await api.post<{
        ok: boolean;
        message: string;
        ms: number;
        error: string;
        item: RoleView;
        items: RoleView[];
      }>(`/settings/roles/${active.role}/test`, {});
      applyMany(data);
      setNote({
        kind: data.ok ? 'ok' : 'error',
        text: data.ok ? `${data.message}（${data.ms} ms）` : data.error || '试跑失败，错误已记在这一行上',
      });
    } catch (err) {
      setNote({ kind: 'error', text: err instanceof ApiError ? err.message : '试跑失败' });
    } finally {
      setBusy('');
    }
  };

  const pull = async () => {
    if (!active) return;
    setBusy('pull');
    setNote(null);
    try {
      const data = await api.get<{ models: string[] }>(`/settings/roles/${active.role}/models`);
      setModels(data.models || []);
      setNote({
        kind: 'ok',
        text: data.models?.length
          ? `这个地址返回 ${data.models.length} 个模型，点一个填进模型名`
          : '这个地址没有返回模型列表（或没有开放 /models），模型名要手动填',
      });
    } catch (err) {
      setNote({ kind: 'error', text: err instanceof ApiError ? err.message : '拉取模型列表失败' });
    } finally {
      setBusy('');
    }
  };

  const copyFrom = async (from: ModelRole) => {
    if (!active) return;
    setBusy('copy');
    setNote(null);
    try {
      const data = await api.post<{ item: RoleView; items: RoleView[] }>('/settings/roles/copy', {
        from,
        to: active.role,
      });
      applyMany(data);
      setDraft(draftOf(data.item));
      setNote({ kind: 'ok', text: `已复制地址${data.item.model ? '与模型名' : ''}，API Key 需要你重新输一次` });
    } catch (err) {
      setNote({ kind: 'error', text: err instanceof ApiError ? err.message : '复制失败' });
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="kd-root">
      <div className="kd-page">
        <header className="kd-topbar">
          <button className="kd-icon-btn" onClick={() => navigate('/settings')} aria-label="返回设置">
            ‹
          </button>
          <div className="kd-topbar-title">
            模型配置
            <small>一个用途一行，各自填地址、密钥、模型</small>
          </div>
          <div className="kd-topbar-right">
            <span
              className={cx('kd-role-count', roles.length && configuredCount === roles.length ? 'full' : '')}
            >
              {roles.length ? `${configuredCount} / ${roles.length} 个用途已配好` : '正在读取用途…'}
            </span>
            <button className="kd-btn ghost small" onClick={() => navigate('/settings')}>
              返回设置
            </button>
          </div>
        </header>

        {loadError && <div className="kd-error">{loadError}</div>}

        {!!hardMissing.length && !loadError && (
          <div className="kd-role-banner">
            没配好就用不了：<b>{hardMissing.join('、')}</b>。这几条没有可靠的退路，缺一项对应入口会直接灰掉；
            {softMissing.length ? `${softMissing.join('、')} 没配只是降级，展开那一行看退路。` : '其余用途缺了也只是降级。'}
          </div>
        )}

        {!!pendingReindex && (
          <div className="kd-role-banner warn">
            向量待重建 {pendingReindex} 段：换了向量模型后旧向量不可比，去「资料库」点重建向量，重建前讲解自动退回关键词检索。
          </div>
        )}

        <div className="kd-role-list">
          {roles.length
            ? roles.map((item) => {
                const isOpen = open === item.role;
                return (
                  <div className={cx('kd-role', isOpen && 'open')} key={item.role}>
                    <button className="kd-role-main" onClick={() => toggle(item)} aria-expanded={isOpen}>
                      <span className={cx('kd-role-ic', `r-${item.role}`)}>
                        <Icon name={ROLE_ICON[item.role]} size={17} />
                      </span>
                      <span className="kd-role-txt">
                        <b>{item.name}</b>
                        <small title={summaryOf(item)}>{summaryOf(item)}</small>
                      </span>
                      <span className={cx('kd-role-st', item.state)}>{item.stateLabel}</span>
                      <span className="kd-role-caret">›</span>
                    </button>

                    {isOpen && draft && (
                      <div className="kd-role-form">
                        <p className="kd-role-desc">{item.desc}</p>
                        <span className="kd-role-kind">{KIND_LABEL[item.kind]}</span>

                        <div className="kd-field">
                          <label>接口地址 Base URL</label>
                          <input
                            className="kd-input"
                            value={draft.baseUrl}
                            placeholder="https://…/v1"
                            onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                          />
                        </div>

                        <div className="kd-field">
                          <label>
                            API Key
                            {item.hasApiKey ? `（已存 ${item.apiKeyMasked}，留空不改）` : '（必填，只存服务端密文）'}
                          </label>
                          <input
                            className="kd-input"
                            type="password"
                            value={draft.apiKey}
                            placeholder={item.hasApiKey ? '不改动就留空' : 'sk-…'}
                            onChange={(e) => setDraft({ ...draft, apiKey: e.target.value, clearKey: false })}
                          />
                          {item.hasApiKey && (
                            <button
                              className="kd-role-link"
                              onClick={() => setDraft({ ...draft, apiKey: '', clearKey: !draft.clearKey })}
                            >
                              {draft.clearKey ? '取消清除' : '清除已存密钥'}
                            </button>
                          )}
                        </div>

                        <div className="kd-field">
                          <label>模型名{item.role === 'ocr' ? '（必须是支持图片输入的那个）' : ''}</label>
                          <div className="kd-role-inline">
                            <input
                              className="kd-input"
                              value={draft.model}
                              placeholder={item.placeholder}
                              onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                            />
                            <button className="kd-btn ghost" onClick={() => void pull()} disabled={busy === 'pull'}>
                              {busy === 'pull' ? '拉取中…' : '拉模型列表'}
                            </button>
                          </div>
                          {!!models.length && (
                            <div className="kd-role-models">
                              {models.slice(0, 24).map((name) => (
                                <button key={name} onClick={() => setDraft({ ...draft, model: name })}>
                                  {name}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {item.kind === 'tts' && (
                          <div className="kd-field">
                            <label>音色 Voice（可选）</label>
                            <input
                              className="kd-input"
                              value={draft.voice}
                              placeholder="alloy / longxiaochun"
                              onChange={(e) => setDraft({ ...draft, voice: e.target.value })}
                            />
                          </div>
                        )}

                        {item.kind === 'embed' ? (
                          <p className="kd-role-tip">向量用途没有温度、最大输出这些参数，所以这里不显示。</p>
                        ) : (
                          <div className="kd-role-row2">
                            <div className="kd-field">
                              <label>温度（越低越稳）</label>
                              <input
                                className="kd-input"
                                type="number"
                                step="0.1"
                                min="0"
                                max="2"
                                value={draft.temperature}
                                onChange={(e) => setDraft({ ...draft, temperature: e.target.value })}
                              />
                            </div>
                            <div className="kd-field">
                              <label>最大输出（字）</label>
                              <input
                                className="kd-input"
                                type="number"
                                step="128"
                                min="64"
                                max="32000"
                                value={draft.maxTokens}
                                onChange={(e) => setDraft({ ...draft, maxTokens: e.target.value })}
                              />
                            </div>
                          </div>
                        )}

                        <div className="kd-role-quick">
                          <span>从其他用途复制地址与模型：</span>
                          {roles
                            .filter((other) => other.role !== item.role)
                            .map((other) => (
                              <button key={other.role} disabled={busy === 'copy'} onClick={() => void copyFrom(other.role)}>
                                {other.name}
                              </button>
                            ))}
                        </div>
                        <p className="kd-role-tip">
                          同类型才连模型名一起复制（对话 / 视觉 / 向量 / 语音互不通用）；密钥一律不复制，需要你重新输一次。
                        </p>

                        {item.state === 'err' && item.lastTest?.error && (
                          <div className="kd-role-err">
                            <b>上次试跑报错：</b>
                            {item.lastTest.error}
                          </div>
                        )}
                        {item.kind === 'embed' && item.pendingReindex > 0 && (
                          <div className="kd-role-err warn">
                            <b>注意：</b>
                            当前有 {item.pendingReindex} 段文档向量与这一行的模型不可比。保存后去「资料库」点重建向量；重建前讲解退回关键词检索，
                            不会坏，只是找得不准。
                          </div>
                        )}
                        {!item.configured && item.degrade && (
                          <div className="kd-role-err soft">
                            <b>这一行没配的退路：</b>
                            {item.degrade}
                          </div>
                        )}

                        <p className="kd-role-why">{item.why}</p>

                        {note && <div className={cx('kd-role-note', note.kind)}>{note.text}</div>}

                        <div className="kd-role-acts">
                          <button className="kd-btn ghost" onClick={() => void test()} disabled={busy === 'test'}>
                            {busy === 'test' ? '试跑中（真调用一次）…' : '试跑这一项'}
                          </button>
                          <button className="kd-btn sun" onClick={() => void save()} disabled={busy === 'save' || !dirty}>
                            {busy === 'save' ? '保存中…' : '保存'}
                          </button>
                          <span className="kd-role-log">
                            {dirty ? '有改动未保存' : `上次保存 ${formatTime(item.updatedAt) || '—'}`}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            : !loadError && <div className="kd-loading">正在读取模型用途…</div>}
        </div>

        <div className="kd-role-notes">
          <h4>改动会怎样 · 必读</h4>
          <p>
            · <b>密钥不会重新生成</b>：API Key 是 AES-256-GCM 密文，靠 <code>APP_SECRET</code> 解密。这张表只新增行、把旧密文原样搬过来，
            <b>不重新生成密钥、不动 .env</b>；万一要退回旧版，旧「模型服务」表里的数据仍在。
          </p>
          <p>
            · <b>没配的用途不是报错，是降级</b>：拍照认题没配就走内置 OCR，向量化没配就走关键词检索，朗读没配就用浏览器语音；
            讲题与出题没配则直接不可用，因为这两条没有可靠的退路。
          </p>
          <p>
            · <b>测一次 = 真调用一次</b>，会消耗一点额度；而且只证明这一行能用——服务能对话不代表能吃图片输入，这正是旧版最容易骗人的地方。
          </p>
          <p>· 保存后配置立即生效，不需要重启容器；换了「资料向量化」那一行记得去资料库重建向量。</p>
        </div>
      </div>
    </div>
  );
}
