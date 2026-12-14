import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  api,
  type McpToolDetail,
  type McpToolDoc,
  type McpToolDocItem,
  type SkillSummary,
} from '../api';
import { Icon } from '../components/Icon';

type SkillType = 'terminal' | 'pdf' | 'mcp' | 'other';
type Transport = 'http' | 'sse' | 'stdio';

const TYPE_LABEL: Record<SkillType, string> = {
  terminal: 'SSH',
  pdf: 'PDF 生成',
  mcp: 'MCP服务',
  other: '其他',
};

const TYPE_ICON: Record<SkillType, 'database' | 'file' | 'briefcase' | 'spark'> = {
  terminal: 'database',
  pdf: 'file',
  mcp: 'briefcase',
  other: 'spark',
};

const TYPE_HINT: Record<SkillType, string> = {
  terminal: 'SSH 连接服务器：绑定后，模型请求执行的命令会先展示给你确认。',
  pdf: '绑定后，在对话中要求生成 PDF / 试卷 / 文档时会自动输出下载卡片。',
  mcp: '保存后先点「测试」确认能发现工具；绑定到会话后模型会按需调用其中的工具。',
  other: '纯提示词技能：把用法写进「技能正文」，挂载到会话后模型按说明行事。',
};

/** 非 MCP 技能的内置使用说明：详情页里和 MCP 的工具清单对齐展示 */
const TYPE_USAGE: Record<SkillType, string[]> = {
  terminal: [
    '挂载到会话后直接说需求，例如「看下磁盘占用」「重启前先检查容器状态」。',
    '模型会给出一条具体命令，并说明这条命令做什么、有什么风险。',
    '你点击「执行」后，命令通过 SSH 在服务器上运行，输出自动带回对话，模型基于结果继续总结或给出下一步。',
  ],
  pdf: [
    '挂载到会话后需要文件时直接说，例如「把这份周报导出成 A4 PDF」「生成一份试卷 PDF」。',
    '回答会自动排版成 A4 PDF 并出现下载卡片，标题、列表、表格都会还原。',
    '普通问答不受影响；只有明确需要文件时才会触发生成。',
  ],
  mcp: [],
  other: [
    '没有连接配置，核心是「技能正文」：管理员写好的提示词/工作说明。',
    '挂载到会话后，正文会自动注入对话，模型按里面的说明行事（如固定格式、行文规范、专用流程）。',
    '适合沉淀常用规则：周报模板、翻译规范、代码风格、答题格式等。',
  ],
};

interface FormState {
  id?: string;
  type: SkillType;
  name: string;
  category: string;
  description: string;
  promptText: string;
  examplesText: string;
  host: string;
  port: string;
  username: string;
  password: string;
  transport: Transport;
  url: string;
  command: string;
  argsText: string;
  token: string;
  envText: string;
}

const BLANK_FORM: FormState = {
  type: 'terminal',
  name: '',
  category: '',
  description: '',
  promptText: '',
  examplesText: '',
  host: '',
  port: '22',
  username: 'root',
  password: '',
  transport: 'http',
  url: '',
  command: 'npx',
  argsText: '',
  token: '',
  envText: '',
};

interface TestResult {
  ok: boolean;
  text: string;
  tools?: McpToolDetail[];
}

export default function Skills() {
  const navigate = useNavigate();
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | SkillType>('all');
  const [catFilter, setCatFilter] = useState<string>('all');
  const [form, setForm] = useState<FormState | null>(null);
  const [detail, setDetail] = useState<SkillSummary | null>(null);
  const [tests, setTests] = useState<Record<string, TestResult>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const loadSkills = async () => {
    try {
      const data = await api.get<{ items: SkillSummary[]; categories?: string[] }>('/skills');
      setSkills(data.items);
      setCategories(data.categories || []);
    } catch {
      setSkills([]);
    }
  };

  const addCategory = async (): Promise<string> => {
    const name = window.prompt('新分类名称（最多 20 个字符）')?.trim().slice(0, 20);
    if (!name) return '';
    try {
      const data = await api.post<{ categories: string[] }>('/skills/categories', { name });
      setCategories(data.categories);
      return name;
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : '添加分类失败' });
      return '';
    }
  };

  const removeCategory = async (name: string) => {
    if (!window.confirm(`删除分类「${name}」？\n只删除这个标签，技能会保留（变为未分类）。`)) return;
    setCatFilter('all');
    try {
      const data = await api.del<{ categories: string[] }>(
        `/skills/categories/${encodeURIComponent(name)}`,
      );
      setCategories(data.categories);
      setMessage({ kind: 'ok', text: `分类「${name}」已删除，技能已保留` });
      void loadSkills();
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : '删除分类失败' });
    }
  };

  useEffect(() => {
    api
      .get<{ user: { isAdmin?: boolean } }>('/auth/me')
      .then((data) => {
        const admin = Boolean(data.user?.isAdmin);
        setIsAdmin(admin);
        if (admin) void loadSkills();
      })
      .catch(() => setIsAdmin(false));
  }, []);

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: skills.length, terminal: 0, pdf: 0, mcp: 0, other: 0 };
    skills.forEach((skill) => {
      // 「其他」筛选涵盖纯提示词技能和 PDF 生成（新建入口已合并为「其他」）
      if (skill.type === 'other' || skill.type === 'pdf') map.other += 1;
      else if (map[skill.type] !== undefined) map[skill.type] += 1;
    });
    return map;
  }, [skills]);

  const catCounts = useMemo(() => {
    const map: Record<string, number> = {};
    skills.forEach((skill) => {
      if (skill.category) map[skill.category] = (map[skill.category] || 0) + 1;
    });
    return map;
  }, [skills]);

  const filtered = useMemo(() => {
    const kw = query.trim().toLowerCase();
    return skills.filter((skill) => {
      if (typeFilter === 'other') {
        if (skill.type !== 'other' && skill.type !== 'pdf') return false;
      } else if (typeFilter !== 'all' && skill.type !== typeFilter) {
        return false;
      }
      if (catFilter !== 'all' && (skill.category || '') !== catFilter) return false;
      if (!kw) return true;
      const haystack = [
        skill.name,
        TYPE_LABEL[skill.type as SkillType] || skill.type,
        skill.category || '',
        skill.description || '',
        skill.prompt || '',
        skillTarget(skill),
        (skill.examples || []).join(' '),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(kw);
    });
  }, [skills, query, typeFilter, catFilter]);

  const replaceSkill = (next: SkillSummary) =>
    setSkills((prev) => {
      const exists = prev.some((item) => item.id === next.id);
      return exists ? prev.map((item) => (item.id === next.id ? next : item)) : [...prev, next];
    });

  const saveSkill = async () => {
    if (!form || saving) return;
    const name = form.name.trim();
    if (!name) {
      setMessage({ kind: 'error', text: '请填写技能名称' });
      return;
    }
    if (form.type === 'terminal' && !form.id) {
      if (!form.host.trim() || !form.username.trim() || !form.password) {
        setMessage({ kind: 'error', text: '请填写服务器地址、用户名和 SSH 密码' });
        return;
      }
    }
    if (form.type === 'mcp') {
      if (form.transport === 'stdio' && !form.command.trim()) {
        setMessage({ kind: 'error', text: '本地 MCP 需要填写启动命令，例如 npx' });
        return;
      }
      if (form.transport !== 'stdio' && !form.url.trim()) {
        setMessage({ kind: 'error', text: '远程 MCP 需要填写服务地址' });
        return;
      }
    }

    let payload: Record<string, unknown>;
    const category = form.category.trim().slice(0, 20);
    const promptText = form.promptText.slice(0, 3000);
    if (form.type === 'terminal') {
      payload = {
        type: 'terminal',
        name,
        category,
        promptText,
        examplesText: form.examplesText,
        host: form.host.trim(),
        port: Number(form.port) || 22,
        username: form.username.trim(),
      };
      if (form.password) payload.password = form.password;
    } else if (form.type === 'pdf') {
      payload = {
        type: 'pdf',
        name,
        category,
        description: form.description.trim(),
        promptText,
        examplesText: form.examplesText,
      };
    } else if (form.type === 'other') {
      payload = {
        type: 'other',
        name,
        category,
        description: form.description.trim(),
        promptText,
        examplesText: form.examplesText,
      };
    } else {
      payload = {
        type: 'mcp',
        name,
        category,
        description: form.description.trim(),
        promptText,
        examplesText: form.examplesText,
        transport: form.transport,
        url: form.transport === 'stdio' ? '' : form.url.trim(),
        command: form.transport === 'stdio' ? form.command.trim() : '',
        argsText: form.transport === 'stdio' ? form.argsText.trim() : '',
      };
      if (form.transport === 'stdio' && form.envText.trim()) payload.envText = form.envText;
      if (form.transport !== 'stdio' && form.token.trim()) payload.token = form.token;
    }

    setSaving(true);
    try {
      const editingId = form.id;
      const data = editingId
        ? await api.patch<{ skill: SkillSummary }>(`/skills/${editingId}`, payload)
        : await api.post<{ skill: SkillSummary }>('/skills', payload);
      replaceSkill(data.skill);
      setDetail((prev) => (prev && prev.id === data.skill.id ? data.skill : prev));
      setForm(null);
      setMessage({ kind: 'ok', text: editingId ? '技能已更新' : '技能已添加，可在对话中绑定使用' });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : '保存失败' });
    } finally {
      setSaving(false);
    }
  };

  const toggleSkill = async (skill: SkillSummary) => {
    setBusy(skill.id);
    try {
      const data = await api.patch<{ skill: SkillSummary }>(`/skills/${skill.id}`, {
        enabled: !skill.enabled,
      });
      replaceSkill(data.skill);
      setDetail((prev) => (prev && prev.id === data.skill.id ? data.skill : prev));
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : '操作失败' });
    } finally {
      setBusy(null);
    }
  };

  const testSkill = async (skill: SkillSummary) => {
    setBusy(skill.id);
    try {
      if (skill.type === 'mcp') {
        const data = await api.post<{ ok: boolean; tools: McpToolDetail[] }>(
          `/skills/${skill.id}/test`,
        );
        const tools = data.tools || [];
        setTests((prev) => ({
          ...prev,
          [skill.id]: { ok: true, text: `连接成功，发现 ${tools.length} 个工具`, tools },
        }));
        replaceSkill({ ...skill, tools });
      } else {
        const data = await api.post<{ ok: boolean; durationMs: number }>(`/skills/${skill.id}/test`);
        setTests((prev) => ({
          ...prev,
          [skill.id]: { ok: true, text: `连接成功，耗时 ${(data.durationMs / 1000).toFixed(2)}s` },
        }));
      }
    } catch (err) {
      setTests((prev) => ({
        ...prev,
        [skill.id]: { ok: false, text: err instanceof Error ? err.message : '连接失败' },
      }));
    } finally {
      setBusy(null);
    }
  };

  const removeSkill = async (skill: SkillSummary) => {
    if (!window.confirm(`确定删除技能「${skill.name}」吗？`)) return;
    setBusy(skill.id);
    try {
      await api.del(`/skills/${skill.id}`);
      setSkills((prev) => prev.filter((item) => item.id !== skill.id));
      setDetail((prev) => (prev && prev.id === skill.id ? null : prev));
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : '删除失败' });
    } finally {
      setBusy(null);
    }
  };

  const useSkill = async (skill: SkillSummary, draft?: string) => {
    setBusy(skill.id);
    try {
      const data = await api.post<{ id: string }>('/conversations', {
        title: `${skill.name} · 技能会话`,
        skillIds: [skill.id],
      });
      navigate(`/chat/${data.id}`, draft ? { state: { draft } } : undefined);
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : '创建技能会话失败' });
    } finally {
      setBusy(null);
    }
  };

  if (isAdmin === false) {
    return (
      <div className="page">
        <header className="page-head">
          <div>
            <h1>技能中心</h1>
            <p>集中管理可在对话中调用的技能。</p>
          </div>
        </header>
        <section className="panel">
          <div className="empty-hint">技能中心仅对管理员开放。</div>
        </section>
      </div>
    );
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>技能中心</h1>
          <p>
            管理 MCP 工具、服务器控制、PDF 生成等技能，给每个技能写下用法示例；绑定到对话后模型会按需调用。
          </p>
        </div>
        <button
          className="btn primary"
          onClick={() => {
            setMessage(null);
            setForm({ ...BLANK_FORM });
          }}
        >
          <Icon name="plus" size={15} />
          添加技能
        </button>
      </header>

      {message && (
        <div className={message.kind === 'error' ? 'banner error' : 'banner success'}>
          <Icon name={message.kind === 'error' ? 'alert' : 'check'} size={16} />
          {message.text}
        </div>
      )}

      <section className="panel">
        <div className="skill-toolbar">
          <label className="skill-search">
            <Icon name="search" size={15} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索名称、说明、地址或示例"
            />
            {query && (
              <button className="link-btn" onClick={() => setQuery('')}>
                清空
              </button>
            )}
          </label>
          <div className="skill-filters">
            <button
              className={typeFilter === 'all' ? 'chip-btn active' : 'chip-btn'}
              onClick={() => setTypeFilter('all')}
            >
              全部<span className="count">{counts.all}</span>
            </button>
            {(['mcp', 'terminal', 'other'] as SkillType[]).map((type) => (
              <button
                key={type}
                className={typeFilter === type ? 'chip-btn active' : 'chip-btn'}
                onClick={() => setTypeFilter(type)}
              >
                {TYPE_LABEL[type]}
                <span className="count">{counts[type]}</span>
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
            全部<span className="count">{counts.all}</span>
          </button>
          {categories.map((name) => (
            <span key={name} className="cat-chip">
              <button
                className={catFilter === name ? 'chip-btn active' : 'chip-btn'}
                onClick={() => setCatFilter(name)}
                title={`筛选分类「${name}」`}
              >
                {name}
                <span className="count">{catCounts[name] || 0}</span>
              </button>
              <button
                className="cat-del"
                title={`删除分类「${name}」（技能会保留）`}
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

        {skills.length === 0 ? (
          <div className="empty-hint pad">
            还没有技能。点击右上角「添加技能」创建一个，添加后在对话输入区的技能菜单里绑定即可使用。
          </div>
        ) : filtered.length === 0 ? (
          <div className="empty-hint pad">没有匹配的技能，试试其他关键词或切换类型。</div>
        ) : (
          <div className="skill-grid">
            {filtered.map((skill) => {
              const test = tests[skill.id];
              const running = busy === skill.id;
              const examples = skill.examples || [];
              return (
                <article key={skill.id} className={skill.enabled ? 'skill-card' : 'skill-card off'}>
                  <header className="skill-card-head">
                    <span className="skill-card-icon">
                      <Icon name={TYPE_ICON[skill.type as SkillType] || 'spark'} size={18} />
                    </span>
                    <div className="skill-card-title">
                      <h3 title={skill.name}>{skill.name}</h3>
                      <div className="skill-card-badges">
                        <span className={cxType(skill.type)}>
                          {TYPE_LABEL[skill.type as SkillType] || skill.type}
                        </span>
                        {skill.category && <span className="skill-badge cat">{skill.category}</span>}
                        {skill.type === 'mcp' && !!skill.tools?.length && (
                          <span className="skill-badge tools">{skill.tools.length} 个工具</span>
                        )}
                        {!skill.enabled && <span className="skill-off">已停用</span>}
                      </div>
                    </div>
                    <button
                      className="icon-btn"
                      title="查看详情"
                      onClick={() => {
                        setDetail(skill);
                        setMessage(null);
                      }}
                    >
                      <Icon name="eye" size={15} />
                    </button>
                  </header>

                  <div className="skill-target" title={skillTarget(skill)}>
                    {skillTarget(skill)}
                  </div>
                  {skill.description && <p className="skill-card-desc">{skill.description}</p>}

                  {examples.length > 0 ? (
                    <ul className="skill-card-examples">
                      {examples.slice(0, 2).map((example) => (
                        <li key={example} title={example}>
                          {example}
                        </li>
                      ))}
                      {examples.length > 2 && (
                        <li className="more">还有 {examples.length - 2} 条示例</li>
                      )}
                    </ul>
                  ) : (
                    <p className="skill-card-empty">
                      未写示例
                      <button className="link-btn" onClick={() => setForm(formFromSkill(skill))}>
                        去补充
                      </button>
                    </p>
                  )}

                  {test && (
                    <div className={test.ok ? 'skill-test ok' : 'skill-test fail'}>
                      <Icon name={test.ok ? 'check' : 'alert'} size={13} />
                      <span title={test.tools?.map((tool) => tool.name).join('、') || test.text}>
                        {test.text}
                      </span>
                    </div>
                  )}

                  <footer className="skill-card-actions">
                    <button
                      className="btn primary small"
                      onClick={() => void useSkill(skill)}
                      disabled={running || !skill.enabled}
                    >
                      使用
                    </button>
                    {skill.type !== 'pdf' && skill.type !== 'other' && (
                      <button
                        className="btn ghost small"
                        onClick={() => void testSkill(skill)}
                        disabled={running}
                      >
                        {running ? '测试中…' : '测试'}
                      </button>
                    )}
                    <button
                      className="btn ghost small"
                      onClick={() => {
                        setMessage(null);
                        setForm(formFromSkill(skill));
                      }}
                    >
                      编辑
                    </button>
                    <button
                      className="btn ghost small"
                      onClick={() => void toggleSkill(skill)}
                      disabled={running}
                    >
                      {skill.enabled ? '停用' : '启用'}
                    </button>
                    <button
                      className="btn danger-ghost small"
                      onClick={() => void removeSkill(skill)}
                      disabled={running}
                    >
                      删除
                    </button>
                  </footer>
                </article>
              );
            })}
            <button
              className="skill-card skill-card-add"
              onClick={() => {
                setMessage(null);
                setForm({ ...BLANK_FORM });
              }}
            >
              <Icon name="plus" size={22} />
              <span>添加技能</span>
            </button>
          </div>
        )}
      </section>

      {form && (
        <SkillFormModal
          form={form}
          saving={saving}
          categories={categories}
          onAddCategory={addCategory}
          onChange={setForm}
          onClose={() => setForm(null)}
          onSubmit={() => void saveSkill()}
        />
      )}

      {detail && (
        <SkillDetailModal
          key={detail.id}
          skill={detail}
          test={tests[detail.id]}
          busy={busy === detail.id}
          onClose={() => setDetail(null)}
          onEdit={() => {
            setForm(formFromSkill(detail));
            setDetail(null);
          }}
          onTest={() => void testSkill(detail)}
          onToggle={() => void toggleSkill(detail)}
          onUse={(draft) => void useSkill(detail, draft)}
          onTools={(id, tools) =>
            setSkills((prev) =>
              prev.map((item) => (item.id === id ? { ...item, tools } : item)),
            )
          }
          onToolsDoc={(id, doc) =>
            setSkills((prev) =>
              prev.map((item) => (item.id === id ? { ...item, toolsDoc: doc } : item)),
            )
          }
        />
      )}
    </div>
  );
}

function SkillFormModal(props: {
  form: FormState;
  saving: boolean;
  categories: string[];
  onAddCategory: () => Promise<string>;
  onChange: (next: FormState) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  const { form, saving, categories, onAddCategory, onChange, onClose, onSubmit } = props;
  const patch = (part: Partial<FormState>) => onChange({ ...form, ...part });
  const isEdit = Boolean(form.id);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide skill-modal" onClick={(e) => e.stopPropagation()}>
        <h2>{isEdit ? `编辑技能 · ${form.name}` : '添加技能'}</h2>

        <div className="skill-type-tabs">
          {(form.type === 'pdf'
            ? (['mcp', 'terminal', 'other', 'pdf'] as SkillType[])
            : (['mcp', 'terminal', 'other'] as SkillType[])
          ).map((type) => (
            <button
              key={type}
              className={form.type === type ? 'chip-btn active' : 'chip-btn'}
              disabled={isEdit}
              onClick={() => patch({ type })}
            >
              {TYPE_LABEL[type]}
            </button>
          ))}
        </div>

        <div className="form-grid">
          <label className="field">
            <span>技能名称</span>
            <input
              value={form.name}
              maxLength={40}
              onChange={(e) => patch({ name: e.target.value })}
              placeholder={
                form.type === 'pdf'
                  ? '例如：试卷 PDF'
                  : form.type === 'mcp'
                    ? '例如：文件系统工具'
                    : form.type === 'other'
                      ? '例如：周报写作规范'
                      : '例如：生产服务器'
              }
            />
          </label>

          <label className="field">
            <span>分类（可选）</span>
            <span className="cat-field">
              <select
                value={form.category}
                onChange={(e) => patch({ category: e.target.value })}
              >
                <option value="">不分类</option>
                {categories.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn ghost small"
                onClick={async () => {
                  const name = await onAddCategory();
                  if (name) patch({ category: name });
                }}
              >
                新建
              </button>
            </span>
          </label>

          {form.type === 'terminal' && (
            <>
              <label className="field">
                <span>服务器地址</span>
                <input
                  value={form.host}
                  maxLength={3000}
                  onChange={(e) => patch({ host: e.target.value })}
                  placeholder="IP 或域名"
                />
              </label>
              <label className="field">
                <span>SSH 端口</span>
                <input
                  value={form.port}
                  onChange={(e) => patch({ port: e.target.value })}
                  placeholder="22"
                />
              </label>
              <label className="field">
                <span>用户名</span>
                <input
                  value={form.username}
                  maxLength={64}
                  onChange={(e) => patch({ username: e.target.value })}
                  placeholder="root"
                />
              </label>
              <label className="field">
                <span>SSH 密码</span>
                <input
                  type="password"
                  value={form.password}
                  maxLength={3000}
                  onChange={(e) => patch({ password: e.target.value })}
                  placeholder={isEdit ? '留空保持不变' : '仅加密存储，不回显'}
                />
              </label>
            </>
          )}

          {form.type === 'pdf' && (
            <label className="field field-wide">
              <span>技能说明（可选）</span>
              <input
                value={form.description}
                maxLength={3000}
                onChange={(e) => patch({ description: e.target.value })}
                placeholder="例如：把试卷/报告排版为 A4 PDF"
              />
            </label>
          )}

          {form.type === 'other' && (
            <label className="field field-wide">
              <span>技能说明（可选）</span>
              <input
                value={form.description}
                maxLength={3000}
                onChange={(e) => patch({ description: e.target.value })}
                placeholder="例如：周报写作规范、翻译风格约束"
              />
            </label>
          )}

          {form.type === 'mcp' && (
            <>
              <label className="field">
                <span>传输方式</span>
                <select
                  value={form.transport}
                  onChange={(e) => patch({ transport: e.target.value as Transport })}
                >
                  <option value="http">远程 · Streamable HTTP</option>
                  <option value="sse">远程 · SSE</option>
                  <option value="stdio">本地 · stdio 进程</option>
                </select>
              </label>
              {form.transport === 'stdio' ? (
                <>
                  <label className="field">
                    <span>启动命令</span>
                    <input
                      value={form.command}
                      maxLength={3000}
                      onChange={(e) => patch({ command: e.target.value })}
                      placeholder="例如：npx 或 python"
                    />
                  </label>
                  <label className="field">
                    <span>命令参数（空格分隔）</span>
                    <input
                      value={form.argsText}
                      maxLength={3000}
                      onChange={(e) => patch({ argsText: e.target.value })}
                      placeholder="-y @modelcontextprotocol/server-filesystem /data"
                    />
                  </label>
                  <label className="field field-wide">
                    <span>环境变量（可选，每行 KEY=VALUE）</span>
                    <textarea
                      rows={3}
                      maxLength={3000}
                      value={form.envText}
                      onChange={(e) => patch({ envText: e.target.value })}
                      placeholder={isEdit ? '留空保持不变，填写则整体替换' : 'API_KEY=xxx'}
                    />
                  </label>
                </>
              ) : (
                <>
                  <label className="field field-wide">
                    <span>服务地址</span>
                    <input
                      value={form.url}
                      maxLength={3000}
                      onChange={(e) => patch({ url: e.target.value })}
                      placeholder="https://example.com/mcp"
                    />
                  </label>
                  <label className="field field-wide">
                    <span>访问令牌（可选）</span>
                    <input
                      type="password"
                      value={form.token}
                      maxLength={3000}
                      onChange={(e) => patch({ token: e.target.value })}
                      placeholder={isEdit ? '留空保持不变' : '以 Bearer 方式携带，仅加密存储'}
                    />
                  </label>
                </>
              )}
              <label className="field field-wide">
                <span>技能说明（可选）</span>
                <input
                  value={form.description}
                  onChange={(e) => patch({ description: e.target.value })}
                  placeholder="例如：提供文件读写、网页抓取等工具"
                />
              </label>
            </>
          )}

          <label className="field field-wide">
            <span>技能正文 / 提示词（可选，挂载后注入对话，最多 3000 字）</span>
            <textarea
              rows={6}
              maxLength={3000}
              value={form.promptText}
              onChange={(e) => patch({ promptText: e.target.value })}
              placeholder={
                form.type === 'other'
                  ? '这个技能的完整用法说明，模型会严格按这里的说明行事。例如输出格式、固定流程、风格要求…'
                  : '这个技能的使用要点，挂载后随对话注入模型。例如常用命令约定、输出要求…'
              }
            />
          </label>

          <label className="field field-wide">
            <span>用法示例（一行一条，最多 20 条）</span>
            <textarea
              rows={4}
              maxLength={3000}
              value={form.examplesText}
              onChange={(e) => patch({ examplesText: e.target.value })}
              placeholder={'把这份期中试卷导出成 A4 PDF\n列出 /data/exports 里的文件'}
            />
          </label>
        </div>

        <div className="modal-hint">{TYPE_HINT[form.type]}</div>

        <div className="modal-actions">
          <button className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={onSubmit} disabled={saving}>
            {saving ? '保存中…' : isEdit ? '保存修改' : '添加技能'}
          </button>
        </div>
      </div>
    </div>
  );
}

function SkillDetailModal(props: {
  skill: SkillSummary;
  test?: TestResult;
  busy: boolean;
  onClose: () => void;
  onEdit: () => void;
  onTest: () => void;
  onToggle: () => void;
  onUse: (draft?: string) => void;
  onTools: (skillId: string, tools: McpToolDetail[]) => void;
  onToolsDoc: (skillId: string, doc: McpToolDoc) => void;
}) {
  const { skill, test, busy, onClose, onEdit, onTest, onToggle, onUse, onTools, onToolsDoc } =
    props;
  const examples = skill.examples || [];
  const [tools, setTools] = useState<McpToolDetail[]>(skill.tools || []);
  const [toolsBusy, setToolsBusy] = useState(false);
  const [toolsError, setToolsError] = useState('');
  const [docBusy, setDocBusy] = useState(false);
  const [docError, setDocError] = useState('');
  const docTriedRef = useRef(false);

  const refreshTools = async () => {
    setToolsBusy(true);
    setToolsError('');
    try {
      const data = await api.get<{ tools: McpToolDetail[] }>(`/skills/${skill.id}/tools`);
      setTools(data.tools || []);
      onTools(skill.id, data.tools || []);
    } catch (err) {
      setToolsError(err instanceof Error ? err.message : '获取工具列表失败');
    } finally {
      setToolsBusy(false);
    }
  };

  const doc =
    skill.toolsDoc &&
    skill.toolsDoc.hash === toolFingerprint(tools.map((t) => ({ name: t.name, description: t.description })))
      ? skill.toolsDoc
      : null;

  const generateDoc = async () => {
    setDocBusy(true);
    setDocError('');
    try {
      const data = await api.post<{ doc: McpToolDoc }>(`/skills/${skill.id}/tools-doc`);
      onToolsDoc(skill.id, data.doc);
    } catch (err) {
      setDocError(err instanceof Error ? err.message : '生成中文说明失败');
    } finally {
      setDocBusy(false);
    }
  };

  // 点开详情还没有中文说明时自动生成一次（生成结果缓存，之后秒开）
  useEffect(() => {
    if (skill.type !== 'mcp' || !tools.length || skill.toolsDoc || docTriedRef.current) return;
    docTriedRef.current = true;
    void generateDoc();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skill.type, tools.length]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide skill-modal" onClick={(e) => e.stopPropagation()}>
        <h2>{skill.name}</h2>

        <div className="skill-detail-rows">
          <div>
            <span>类型</span>
            <em>{TYPE_LABEL[skill.type as SkillType] || skill.type}</em>
          </div>
          <div>
            <span>状态</span>
            <em>{skill.enabled ? '已启用' : '已停用'}</em>
          </div>
          <div>
            <span>连接</span>
            <em>{skillTarget(skill)}</em>
          </div>
          {skill.description && (
            <div>
              <span>说明</span>
              <em>{skill.description}</em>
            </div>
          )}
          <div>
            <span>更新时间</span>
            <em>{(skill.updatedAt || '').replace('T', ' ').slice(0, 19) || '—'}</em>
          </div>
        </div>

        {skill.type !== 'pdf' && skill.type !== 'other' && (
          <div className="skill-detail-block">
            <header>
              <h3>连通性测试</h3>
              <button className="btn ghost small" onClick={onTest} disabled={busy}>
                {busy ? '测试中…' : '立即测试'}
              </button>
            </header>
            {test ? (
              <div className={test.ok ? 'skill-test ok' : 'skill-test fail'}>
                <Icon name={test.ok ? 'check' : 'alert'} size={13} />
                <span>{test.text}</span>
              </div>
            ) : (
              <p className="muted">尚未测试。</p>
            )}
          </div>
        )}

        {!!skill.prompt?.trim() && (
          <div className="skill-detail-block">
            <header>
              <h3>技能正文</h3>
              <button className="link-btn" onClick={onEdit}>
                编辑
              </button>
            </header>
            <pre className="skill-prompt">{skill.prompt}</pre>
          </div>
        )}

        <div className="skill-detail-block">
          <header>
            <h3>
              {skill.type === 'mcp'
                ? `工具与使用说明${tools.length ? `（${tools.length} 个）` : ''}`
                : '使用说明'}
            </h3>
            {skill.type === 'mcp' && (
              <span className="skill-block-actions">
                <button
                  className="btn ghost small"
                  onClick={() => void refreshTools()}
                  disabled={toolsBusy}
                  title="连接 MCP 服务，重新拉取工具清单"
                >
                  {toolsBusy ? '获取中…' : '刷新工具列表'}
                </button>
                {tools.length > 0 && (
                  <button
                    className="btn ghost small"
                    onClick={() => void generateDoc()}
                    disabled={docBusy}
                    title="用模型把每个工具的用法翻译成中文说明和提问示例"
                  >
                    {docBusy ? '生成中…' : doc ? '重新生成中文说明' : '生成中文说明'}
                  </button>
                )}
              </span>
            )}
          </header>
          {skill.type === 'mcp' ? (
            tools.length === 0 && !toolsError ? (
              <p className="muted">
                还没有工具清单。点「刷新工具列表」连接该 MCP 服务拉取全部工具；清单会缓存下来，之后打开详情无需重新连接即可查看。
              </p>
            ) : (
              <>
                {toolsError && (
                  <div className="skill-test fail">
                    <Icon name="alert" size={13} />
                    <span>{toolsError}</span>
                  </div>
                )}
                {docError && (
                  <div className="skill-test fail">
                    <Icon name="alert" size={13} />
                    <span>中文说明生成失败：{docError}</span>
                    <button className="link-btn" onClick={() => void generateDoc()}>
                      重试
                    </button>
                  </div>
                )}
                {docBusy && !doc && (
                  <p className="muted">正在根据工具定义生成中文使用说明（约需十几秒），完成后自动展示…</p>
                )}
                <div className="skill-tool-list">
                  {tools.map((tool) => {
                    const docItem = doc?.items.find((item) => item.name === tool.name);
                    return (
                      <div key={tool.name} className="skill-tool">
                        <strong>{tool.name}</strong>
                        {docItem?.usage ? (
                          <p className="skill-tool-usage">{docItem.usage}</p>
                        ) : tool.description ? (
                          <span>{tool.description}</span>
                        ) : null}
                        <ToolParams tool={tool} docItem={docItem} />
                        {docItem?.question && (
                          <div className="skill-tool-ask">
                            <span title={docItem.question}>
                              提问示例：{docItem.question}
                            </span>
                            <button
                              className="link-btn"
                              onClick={() => onUse(docItem.question)}
                              disabled={busy || !skill.enabled}
                            >
                              在对话中试用
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )
          ) : (
            <ul className="skill-usage-list">
              {(TYPE_USAGE[skill.type as SkillType] || []).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
        </div>

        <div className="skill-detail-block">
          <header>
            <h3>用法示例</h3>
            <button className="link-btn" onClick={onEdit}>
              编辑示例
            </button>
          </header>
          {examples.length === 0 ? (
            <p className="muted">
              还没有示例。写下常见的提问方式，绑定该技能的会话会把示例一并提示给模型。
            </p>
          ) : (
            <ul className="skill-detail-examples">
              {examples.map((example) => (
                <li key={example}>
                  <span>{example}</span>
                  <button
                    className="link-btn"
                    onClick={() => onUse(example)}
                    disabled={busy || !skill.enabled}
                  >
                    在对话中试用
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="modal-actions">
          <button className="btn danger-ghost" onClick={onToggle} disabled={busy}>
            {skill.enabled ? '停用技能' : '启用技能'}
          </button>
          <button className="btn ghost" onClick={onEdit}>
            编辑
          </button>
          <button className="btn primary" onClick={() => onUse()} disabled={busy || !skill.enabled}>
            在对话中使用
          </button>
        </div>
      </div>
    </div>
  );
}

/** 工具清单指纹，与后端一致：用于判断缓存的中文说明是否仍对应这份工具 */
function toolFingerprint(tools: { name: string; description: string }[]): string {
  let hash = 5381;
  const text = tools.map((tool) => `${tool.name}|${tool.description}`).join('\n');
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16);
}

/** 一个工具的参数表：中文说明优先（来自生成的使用文档），回退到 schema 原文 */
function ToolParams({ tool, docItem }: { tool: McpToolDetail; docItem?: McpToolDocItem }) {
  const schema = (tool.inputSchema || {}) as {
    properties?: Record<string, { type?: string; description?: string } | undefined>;
    required?: unknown;
  };
  const entries = Object.entries(schema.properties || {});
  const required = Array.isArray(schema.required)
    ? (schema.required as unknown[]).filter((item): item is string => typeof item === 'string')
    : [];
  if (!entries.length) return null;
  const descFor = (name: string, fallback: string) =>
    docItem?.params.find((p) => p.name === name)?.desc || fallback || '—';
  return (
    <table className="skill-tool-params">
      <thead>
        <tr>
          <th>参数</th>
          <th>类型</th>
          <th>必填</th>
          <th>说明</th>
        </tr>
      </thead>
      <tbody>
        {entries.map(([name, p]) => (
          <tr key={name}>
            <td>{name}</td>
            <td>{p?.type || '—'}</td>
            <td>{required.includes(name) ? '是' : '否'}</td>
            <td>{descFor(name, p?.description || '')}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function cxType(type: string): string {
  return `skill-badge ${type}`;
}

function formFromSkill(skill: SkillSummary): FormState {
  return {
    id: skill.id,
    type: skill.type as SkillType,
    name: skill.name,
    category: skill.category || '',
    description: skill.description || '',
    promptText: skill.prompt || '',
    examplesText: (skill.examples || []).join('\n'),
    host: skill.host || '',
    port: String(skill.port || 22),
    username: skill.username || 'root',
    password: '',
    transport: (skill.transport || 'http') as Transport,
    url: skill.url || '',
    command: skill.command || '',
    argsText: (skill.args || []).join(' '),
    token: '',
    envText: '',
  };
}

function skillTarget(skill: SkillSummary): string {
  if (skill.type === 'pdf') return '对话内容自动排版为可下载的 PDF';
  if (skill.type === 'other') {
    return skill.prompt?.trim() ? '提示词技能 · 挂载后按技能正文行事' : '提示词技能 · 还没写技能正文';
  }
  if (skill.type === 'mcp') {
    if (skill.transport === 'stdio') {
      return `${skill.command || '未设置命令'} ${(skill.args || []).join(' ')}`.trim();
    }
    return `${skill.transport === 'sse' ? 'SSE' : 'HTTP'} · ${skill.url || '未设置地址'}`;
  }
  return `${skill.username}@${skill.host}:${skill.port}`;
}
