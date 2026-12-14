import QuickStart from '../components/QuickStart';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  api,
  ApiError,
  type LlmSettings,
  type Mistake,
  type MistakeStats,
  type ModelConversation,
  type ProviderSummary,
  type SeriesPoint,
  type StatsModelUsage,
  type StatsOverview,
} from '../api';
import { Icon, type IconName } from '../components/Icon';
import { cx, formatNumber, formatTime } from '../utils';

type RangeKey = 'today' | 'yesterday' | 'day2' | 'week' | 'month' | 'quarter' | 'year';

const RANGES: { key: RangeKey; label: string }[] = [
  { key: 'today', label: '今日' },
  { key: 'yesterday', label: '昨天' },
  { key: 'day2', label: '前天' },
  { key: 'week', label: '近一周' },
  { key: 'month', label: '近一月' },
  { key: 'quarter', label: '近三月' },
  { key: 'year', label: '近一年' },
];

const CHART_W = 760;
const CHART_H = 260;
const PAD = { top: 16, right: 14, bottom: 30, left: 54 };

function formatCost(value: number, currency: 'CNY' | 'USD') {
  const symbol = currency === 'USD' ? '$' : '¥';
  if (!value) return `${symbol}0`;
  if (value < 0.01) return `${symbol}${value.toFixed(4)}`;
  return `${symbol}${value.toFixed(2)}`;
}

function TokenChart({
  points,
  currency,
  granularity = 'day',
}: {
  points: SeriesPoint[];
  currency: 'CNY' | 'USD';
  granularity?: 'hour' | 'day';
}) {
  if (points.length === 0) {
    return <div className="empty-hint">该区间还没有 Token 消耗记录。</div>;
  }

  const innerW = CHART_W - PAD.left - PAD.right;
  const innerH = CHART_H - PAD.top - PAD.bottom;
  const max = Math.max(1, ...points.map((p) => p.tokens));
  const xOf = (i: number) =>
    points.length > 1
      ? PAD.left + (i * innerW) / (points.length - 1)
      : PAD.left + innerW / 2;
  const yOf = (value: number) => PAD.top + innerH - (value / max) * innerH;

  const coords = points.map((p, i) => [xOf(i), yOf(p.tokens)] as const);
  const linePath = coords
    .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`)
    .join(' ');
  const baseline = PAD.top + innerH;
  const areaPath = `${linePath} L${xOf(points.length - 1).toFixed(1)} ${baseline} L${xOf(0).toFixed(1)} ${baseline} Z`;

  // 单天区间按小时展示，横轴用时间刻度；长区间（一年）用「月-日」逐日标识
  const hourly = granularity === 'hour';
  const longRange = !hourly && points.length > 120;
  const labelIndexes: number[] = [];
  if (hourly) {
    for (let i = 0; i < points.length; i += 4) labelIndexes.push(i);
    if (labelIndexes[labelIndexes.length - 1] !== points.length - 1) {
      labelIndexes.push(points.length - 1);
    }
  } else if (longRange) {
    const step = Math.max(1, Math.ceil((points.length - 1) / 6));
    for (let i = 0; i < points.length; i += step) labelIndexes.push(i);
    if (labelIndexes[labelIndexes.length - 1] !== points.length - 1) {
      labelIndexes.push(points.length - 1);
    }
  } else if (points.length <= 8) {
    points.forEach((_, i) => labelIndexes.push(i));
  } else {
    const step = Math.max(1, Math.floor((points.length - 1) / 5));
    for (let i = 0; i < points.length; i += step) labelIndexes.push(i);
    if (labelIndexes[labelIndexes.length - 1] !== points.length - 1) {
      labelIndexes.push(points.length - 1);
    }
  }

  const band = points.length > 1 ? innerW / (points.length - 1) : innerW;
  const showDots = points.length <= 62;

  return (
    <div className="token-chart">
      <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} role="img" aria-label="每天 Token 消耗曲线">
        <defs>
          <linearGradient id="token-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#6d8bff" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#6d8bff" stopOpacity="0.02" />
          </linearGradient>
          <linearGradient id="token-line" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#6d8bff" />
            <stop offset="100%" stopColor="#2fd3c0" />
          </linearGradient>
        </defs>
        {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
          const y = PAD.top + innerH * (1 - ratio);
          return (
            <g key={ratio}>
              <line className="grid-line" x1={PAD.left} x2={CHART_W - PAD.right} y1={y} y2={y} />
              <text className="axis-label" x={PAD.left - 10} y={y + 4} textAnchor="end">
                {formatNumber(Math.round(max * ratio))}
              </text>
            </g>
          );
        })}
        <path d={areaPath} fill="url(#token-area)" />
        <path
          d={linePath}
          fill="none"
          stroke="url(#token-line)"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {showDots &&
          points.map((p, i) => (
            <circle key={p.date} cx={xOf(i)} cy={yOf(p.tokens)} r={2.4} fill="#9fb4ff" />
          ))}
        {points.map((p, i) => (
          <rect
            key={`hit-${p.date}`}
            x={Math.max(PAD.left, xOf(i) - band / 2)}
            y={PAD.top}
            width={Math.min(band, innerW)}
            height={innerH}
            fill="transparent"
          >
            <title>{`${p.date} · ${p.tokens} tokens · ${formatCost(p.cost, currency)}`}</title>
          </rect>
        ))}
        {labelIndexes.map((i) => (
          <text
            key={`x-${points[i].date}`}
            className="axis-label"
            x={xOf(i)}
            y={CHART_H - 8}
            textAnchor={
              i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'
            }
          >
            {hourly ? points[i].date.slice(11, 16) : points[i].date.slice(5)}
          </text>
        ))}
      </svg>
    </div>
  );
}

function Heatmap({
  points,
  compact = false,
}: {
  points: { date: string; tokens: number }[];
  compact?: boolean;
}) {
  if (points.length === 0 || points.every((p) => p.tokens === 0)) {
    return <div className="empty-hint">近 365 天还没有 Token 消耗记录。</div>;
  }

  const max = Math.max(1, ...points.map((p) => p.tokens));
  const firstDate = new Date(`${points[0].date}T00:00:00`);
  const leading = (firstDate.getDay() + 6) % 7;
  const cells: ({ date: string; tokens: number } | null)[] = [
    ...Array.from({ length: leading }, () => null),
    ...points,
  ];
  const trailing = (7 - (cells.length % 7)) % 7;
  for (let i = 0; i < trailing; i++) cells.push(null);
  const weeks = cells.length / 7;

  const levelOf = (tokens: number) =>
    tokens <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil((tokens / max) * 4)));

  const monthLabels: { col: number; label: string }[] = [];
  let lastMonth = '';
  for (let col = 0; col < weeks; col++) {
    const first = cells[col * 7];
    if (!first) continue;
    const month = first.date.slice(0, 7);
    if (month !== lastMonth) {
      monthLabels.push({ col, label: `${Number(first.date.slice(5, 7))}月` });
      lastMonth = month;
    }
  }

  return (
    <div className={`heatmap-scroll${compact ? ' heatmap-compact' : ''}`}>
      <div className="heatmap-inner">
        <div
          className="heatmap-months"
          style={{ gridTemplateColumns: `repeat(${weeks}, ${compact ? 8 : 12}px)` }}
        >
          {monthLabels.map((m) => (
            <span key={m.col} style={{ gridColumnStart: m.col + 1 }}>
              {m.label}
            </span>
          ))}
        </div>
        <div
          className="heatmap-grid"
          style={{ gridTemplateColumns: `repeat(${weeks}, ${compact ? 8 : 12}px)` }}
        >
          {cells.map((cell, i) =>
            cell ? (
              <div
                key={cell.date}
                className={`heat-cell l${levelOf(cell.tokens)}`}
                title={`${cell.date} · ${formatNumber(cell.tokens)} tokens`}
              />
            ) : (
              <div key={`blank-${i}`} className="heat-cell blank" />
            ),
          )}
        </div>
      </div>
      <div className="heatmap-legend">
        <span>少</span>
        {[0, 1, 2, 3, 4].map((level) => (
          <i key={level} className={`heat-cell l${level}`} />
        ))}
        <span>多</span>
      </div>
    </div>
  );
}

export default function Dashboard() {
  const [stats, setStats] = useState<StatsOverview | null>(null);
  const [llm, setLlm] = useState<LlmSettings | null>(null);
  const [range, setRange] = useState<RangeKey>('month');
  const [modelFilter, setModelFilter] = useState('');
  const [providerFilter, setProviderFilter] = useState('');
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [providerModels, setProviderModels] = useState<Record<string, string[]>>({});
  const [modelUsage, setModelUsage] = useState<StatsModelUsage[]>([]);
  const [modelConvs, setModelConvs] = useState<ModelConversation[]>([]);
  const [convSort, setConvSort] = useState<'tokens' | 'active'>('tokens');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [study, setStudy] = useState<{ items: Mistake[]; stats: MistakeStats } | null>(null);
  const navigate = useNavigate();

  // 今日复习队列：概览页只做提醒，明细留给「学习看板」
  useEffect(() => {
    api
      .get<{ items: Mistake[]; stats: MistakeStats }>('/learning/review?limit=3')
      .then(setStudy)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    const qs = new URLSearchParams({ range });
    if (modelFilter) qs.set('model', modelFilter);
    if (providerFilter) qs.set('providerId', providerFilter);
    api
      .get<StatsOverview>(`/stats/overview?${qs.toString()}`)
      .then((data) => {
        if (alive) setStats(data);
      })
      .catch((err) => {
        if (alive) setError(err instanceof ApiError ? err.message : '加载概览失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [range, modelFilter, providerFilter]);

  useEffect(() => {
    api
      .get<{ llm: LlmSettings; providers?: ProviderSummary[] }>('/settings')
      .then((data) => {
        setLlm(data.llm);
        if (data.providers) setProviders(data.providers);
      })
      .catch(() => undefined);
    api
      .get<{ items: StatsModelUsage[] }>('/stats/models')
      .then((data) => setModelUsage(data.items))
      .catch(() => undefined);
  }, []);

  // 选中模型服务后拉取该服务支持的全部模型
  useEffect(() => {
    if (!providerFilter || providerModels[providerFilter]) return;
    let alive = true;
    api
      .get<{ models: string[] }>(`/settings/providers/${providerFilter}/models`)
      .then((data) => {
        if (alive) {
          setProviderModels((prev) => ({ ...prev, [providerFilter]: data.models }));
        }
      })
      .catch(() => {
        if (alive) setProviderModels((prev) => ({ ...prev, [providerFilter]: [] }));
      });
    return () => {
      alive = false;
    };
  }, [providerFilter, providerModels]);

  // 使用当前所选模型/服务的会话列表
  useEffect(() => {
    let alive = true;
    const qs = new URLSearchParams({ sort: convSort, limit: '20' });
    if (modelFilter) qs.set('model', modelFilter);
    else if (providerFilter) qs.set('providerId', providerFilter);
    api
      .get<{ items: ModelConversation[] }>(`/stats/model-conversations?${qs.toString()}`)
      .then((data) => {
        if (alive) setModelConvs(data.items);
      })
      .catch(() => {
        if (alive) setModelConvs([]);
      });
    return () => {
      alive = false;
    };
  }, [modelFilter, providerFilter, convSort]);

  const currency = stats?.pricing.currency ?? 'CNY';
  const daily = stats?.daily ?? [];
  const series = stats?.series ?? [];
  const maxMessages = Math.max(1, ...daily.map((d) => d.messages));
  const rangeLabel =
    RANGES.find((r) => r.key === range)?.label ?? stats?.range?.label ?? '所选区间';
  const rangeTokens = stats?.range?.tokens ?? stats?.today.tokens ?? 0;
  const rangeCalls = stats?.range?.calls ?? stats?.today.calls ?? 0;
  const rangeCost = stats?.range?.cost ?? stats?.today.cost ?? 0;

  // 选中服务时：该服务接口返回的全部模型 + 该服务已有用量的模型
  const usageOfModel = new Map(modelUsage.map((m) => [m.model, m]));
  const scopedUsage = providerFilter
    ? modelUsage.filter((m) => m.providerId === providerFilter)
    : modelUsage;
  const modelChoices = Array.from(
    new Set([
      ...(providerFilter ? providerModels[providerFilter] ?? [] : []),
      ...scopedUsage.map((m) => m.model),
    ]),
  ).sort();
  const providerName =
    providers.find((p) => p.id === providerFilter)?.name ?? '';
  // 热力图标题：选了模型时显示该模型所属服务 + 模型，否则显示服务 + 全部模型
  const selectedModelProvider = modelFilter
    ? usageOfModel.get(modelFilter)?.provider ?? providerName
    : '';
  const heatmapScope = modelFilter
    ? `${selectedModelProvider ? `${selectedModelProvider} · ` : ''}${modelFilter}`
    : `${providerName || '全部服务'} · 全部模型`;

  const cards: {
    label: string;
    value: number;
    icon: IconName;
    to: string;
  }[] = [
    {
      label: '会话总数',
      value: stats?.counts.conversations ?? 0,
      icon: 'chat',
      to: '/stats/conversations',
    },
    {
      label: '消息条数',
      value: stats?.counts.messages ?? 0,
      icon: 'spark',
      to: '/stats/messages',
    },
    { label: '知识库', value: stats?.counts.knowledge_bases ?? 0, icon: 'book', to: '/knowledge' },
    {
      label: '知识片段',
      value: stats?.counts.chunks ?? 0,
      icon: 'database',
      to: '/stats/chunks',
    },
  ];

  return (
    <div className="page">
      <QuickStart />
      <section className="hero">
        <div>
          <div className="eyebrow">WORKSPACE</div>
          <h1>俊豪私人工作室</h1>
          <p>把资料沉淀成知识库，让对话基于你的内容作答，所有记录保存在自己的服务器上。</p>
          <div className="hero-actions">
            <button className="btn primary" onClick={() => navigate('/chat')}>
              <Icon name="spark" size={16} /> 开始对话
            </button>
            <button className="btn ghost" onClick={() => navigate('/knowledge')}>
              <Icon name="upload" size={16} /> 上传资料
            </button>
          </div>
        </div>
        <div className="hero-panel">
          <div className="hero-panel-label">今日 Token</div>
          <div className="hero-panel-value">{formatNumber(stats?.today.tokens ?? 0)}</div>
          <div className="hero-panel-sub">
            {stats?.today.calls ?? 0} 次调用 · 今日 {formatCost(stats?.today.cost ?? 0, currency)}
          </div>
        </div>
      </section>

      {error && (
        <div className="banner error">
          <Icon name="alert" size={18} />
          <span>{error}</span>
        </div>
      )}

      {llm && !llm.hasApiKey && (
        <div className="banner warn">
          <Icon name="alert" size={18} />
          <div>
            还没有配置模型服务，聊天与向量检索无法使用。
            <Link to="/settings/advanced"> 去设置 API Key →</Link>
          </div>
        </div>
      )}

      <div className="range-bar">
        <span className="range-label">时间范围</span>
        <div className="segmented">
          {RANGES.map((item) => (
            <button
              key={item.key}
              className={range === item.key ? 'active' : ''}
              onClick={() => setRange(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="model-filter">
          <span className="range-label">模型服务</span>
          <select
            className="model-filter-select"
            value={providerFilter}
            onChange={(e) => {
              setProviderFilter(e.target.value);
              setModelFilter('');
            }}
            title="按模型服务筛选 Token 统计"
          >
            <option value="">全部服务</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.enabled ? '' : '（已停用）'}
              </option>
            ))}
          </select>
        </div>
        <div className="model-filter">
          <span className="range-label">模型</span>
          <select
            className="model-filter-select"
            value={modelFilter}
            onChange={(e) => setModelFilter(e.target.value)}
            title="按模型筛选 Token 统计"
          >
            <option value="">全部模型</option>
            {modelChoices.map((name) => {
              const usage = usageOfModel.get(name);
              const prefix =
                !providerFilter && usage?.provider ? `${usage.provider} · ` : '';
              return (
                <option key={name} value={name}>
                  {prefix}
                  {name}
                  {usage ? `（${formatNumber(usage.tokens)} tokens）` : ''}
                </option>
              );
            })}
          </select>
        </div>
        {loading && <span className="muted">加载中…</span>}
      </div>

      <div className="stat-grid">
        {cards.map((card) => (
          <button
            key={card.label}
            className="stat-card stat-card-btn"
            onClick={() => navigate(card.to)}
            title={`查看${card.label}明细`}
          >
            <span className="stat-arrow">
              <Icon name="arrow-up-right" size={14} />
            </span>
            <div className="stat-icon">
              <Icon name={card.icon} size={18} />
            </div>
            <div>
              <div className="stat-value">{formatNumber(card.value)}</div>
              <div className="stat-label">{card.label}</div>
            </div>
          </button>
        ))}
      </div>

      <section className="study-strip">
        <div className="study-strip-main">
          <span className="stat-icon">
            <Icon name="target" size={17} />
          </span>
          <div>
            <div className="study-strip-title">
              今日复习：{study?.stats.due ? `${study.stats.due} 道错题到期` : '没有到期错题'}
            </div>
            <div className="muted">
              错题本 {study?.stats.total ?? 0} 道 · 已掌握 {study?.stats.mastered ?? 0} 道 · 掌握率 {study?.stats.masteryRate ?? 0}%
            </div>
          </div>
          {study?.items.length ? (
            <div className="study-strip-items">
              {study.items.map((item) => (
                <button key={item.id} className="tag-item" onClick={() => navigate('/mistakes?status=due')}>
                  {(item.topic || item.subject || item.question).slice(0, 18)}
                  <em>错 {item.wrongCount} 次</em>
                </button>
              ))}
            </div>
          ) : (
            <span className="muted">可以先出一套针对性练习</span>
          )}
        </div>
        <div className="study-strip-actions">
          <button className="btn primary small" onClick={() => navigate('/study')}>
            <Icon name="dashboard" size={13} /> 学习看板
          </button>
          <button className="btn ghost small" onClick={() => navigate('/mistakes')}>
            记错题
          </button>
          <button className="btn ghost small" onClick={() => navigate('/practice')}>
            出题
          </button>
          <button className="btn ghost small" onClick={() => navigate('/videos')}>
            <Icon name="film" size={13} /> 动画讲解
          </button>
        </div>
      </section>

      <div className="dashboard-charts">
        <section className="panel chart-panel">
        <header className="panel-head">
          <h2>Token 消耗曲线 </h2>
          <span className="muted">{rangeLabel} · 悬停曲线查看该节点明细</span>
        </header>
        <div className="usage-summary">
          <span>
            {rangeLabel} <b>{formatNumber(rangeTokens)}</b> tokens
          </span>
          <span>
            调用 <b>{formatNumber(rangeCalls)}</b> 次
          </span>
          <span>
            费用 <b>{formatCost(rangeCost, currency)}</b>
          </span>
          <span title="向量模型（Embedding）消耗，按输入单价估算费用">
            向量化 <b>{formatNumber(stats?.embedding?.tokens ?? 0)}</b> tokens ·{' '}
            {formatCost(stats?.embedding?.cost ?? 0, currency)}
            {stats?.embedding?.models?.length
              ? `（${stats.embedding.models.join('、')}）`
              : ''}
          </span>
          <span>
            累计 <b>{formatNumber(stats?.total.tokens ?? 0)}</b> tokens ·{' '}
            {formatCost(stats?.total.cost ?? 0, currency)}
          </span>
          <a className="link" href="/api/stats/usage.csv?days=30">
            导出近 30 天明细 CSV
          </a>
        </div>
        <TokenChart
          points={series}
          currency={currency}
          granularity={stats?.granularity ?? 'day'}
        />
        {!stats?.pricing.inputPerMillion && (
          <p className="muted small">
            费用按 0 显示：去 <Link to="/settings/advanced">设置 → 用量单价</Link>{' '}
            填写模型的输入/输出单价即可自动估算。
          </p>
        )}
      </section>

      <div className="dashboard-side">
        <section className="panel heatmap-panel">
          <header className="panel-head">
            <h2>模型使用热力图 · {heatmapScope}</h2>
            <span className="muted">最近 365 天 · 每日 Token</span>
          </header>
          <Heatmap points={stats?.heatmap ?? []} compact />
        </section>

        <section className="panel model-conv-panel">
        <header className="panel-head">
          <h2>使用该模型的会话 · {heatmapScope}</h2>
          <div className="seg">
            <button
              className={cx('seg-item', convSort === 'tokens' && 'active')}
              onClick={() => setConvSort('tokens')}
            >
              按 Token
            </button>
            <button
              className={cx('seg-item', convSort === 'active' && 'active')}
              onClick={() => setConvSort('active')}
            >
              按活跃时间
            </button>
          </div>
        </header>
        <div className="model-conv-list">
          {modelConvs.length ? (
            modelConvs.map((c, i) => (
              <button
                key={c.id}
                className={cx('model-conv-item', c.id === '__deleted__' && 'is-static')}
                onClick={() => {
                  if (c.id !== '__deleted__') navigate(`/chat/${c.id}`);
                }}
              >
                <span className="rank-index">{i + 1}</span>
                <span className="model-conv-main">
                  <span className="model-conv-title">{c.title}</span>
                  <span className="model-conv-sub">
                    {c.id === '__deleted__' && c.conversationCount > 1
                      ? `${c.conversationCount} 个会话 · `
                      : ''}
                    {c.models || c.conversationModel || '—'} · {c.calls} 次调用
                  </span>
                </span>
                <span className="model-conv-metrics">
                  <span className="model-conv-tokens">
                    {formatNumber(c.tokens)} tokens · {formatCost(c.cost, currency)}
                  </span>
                  <span className="model-conv-time">活跃于 {formatTime(c.lastUsedAt)}</span>
                </span>
              </button>
            ))
          ) : (
            <div className="empty-hint">当前筛选范围内还没有会话使用该模型。</div>
          )}
        </div>
        </section>
      </div>
      </div>

      <section className="panel">
        <header className="panel-head">
          <h2>消息活跃度 · 每日消息条数（近 30 天）</h2>
          <span className="muted">悬停柱子查看当日新增消息条数</span>
        </header>
        <div className="chart dense">
          {daily.map((d, i) => (
            <div className="chart-col" key={d.date}>
              <div className="chart-bar-wrap">
                <div
                  className="chart-bar"
                  style={{ height: `${Math.max(3, (d.messages / maxMessages) * 100)}%` }}
                  title={`${d.date} · 当日新增消息条数 ${d.messages} 条`}
                />
              </div>
              <div className="chart-label">{i % 5 === 4 ? d.date.slice(5) : ''}</div>
            </div>
          ))}
        </div>
        {daily.length === 0 && <div className="empty-hint">还没有消息记录。</div>}
      </section>

      <div className="two-col">
        <section className="panel">
          <header className="panel-head">
            <h2>会话排行</h2>
            <span className="muted">近 30 天 Token 消耗</span>
          </header>
          <div className="rank-list">
            {stats?.topConversations.length ? (
              stats.topConversations.map((c, i) => (
                <button
                  key={c.id}
                  className={cx('rank-item', c.id === '__deleted__' && 'is-static')}
                  onClick={() => {
                    if (c.id !== '__deleted__') navigate(`/chat/${c.id}`);
                  }}
                >
                  <span className="rank-index">{i + 1}</span>
                  <span className="rank-title">
                    {c.title}
                    {c.id === '__deleted__' && c.conversationCount > 1
                      ? `（${c.conversationCount} 个）`
                      : ''}
                  </span>
                  <span className="rank-meta">
                    {formatNumber(c.tokens)} tokens · {formatCost(c.cost, currency)}
                  </span>
                </button>
              ))
            ) : (
              <div className="empty-hint">近 30 天还没有对话用量。</div>
            )}
          </div>
        </section>

        <section className="panel">
          <header className="panel-head">
            <h2>最近会话</h2>
            <Link to="/chat" className="link">
              全部 →
            </Link>
          </header>
          <div className="recent-list">
            {stats?.recent.length ? (
              stats.recent.map((c) => (
                <button
                  key={c.id}
                  className="recent-item"
                  onClick={() => navigate(`/chat/${c.id}`)}
                >
                  <span className="recent-dot" />
                  <span className="recent-title">{c.title}</span>
                  <span className="recent-time">{formatTime(c.updated_at)}</span>
                </button>
              ))
            ) : (
              <div className="empty-hint">还没有会话，点击「开始对话」试试。</div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
