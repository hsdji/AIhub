import { HttpError } from '../http';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** 视频搜索结果：带上平台、时长、上传人，APP 与网页都能直接展示 */
export interface VideoSearchResult extends WebSearchResult {
  platform: string;
  duration: string;
  durationMs: number;
  uploader: string;
  views: string;
  published: string;
  thumb: string;
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/gi, ' ');
}

function stripTags(value: string): string {
  return decodeEntities(value.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}

/**
 * 整句问句直接丢给搜索引擎会命中虚词（实测"根据最新的网页信息，简单介绍一下什么是 RAG"
 * 命中的是词条"根据"）。改写调用失败时用这个兜底：剥掉指令词/疑问词/标点后取关键词片段。
 */
export function keywordQuery(raw: string, maxChars = 40): string {
  const cleaned = raw
    .replace(/^\s*(请问|请|麻烦|帮我|帮忙|能否|能不能|可以)+\s*[，。；、：:]?/gi, '')
    .replace(/根据[^，。；]{0,30}[，。；]/gi, '')
    .replace(
      /(最新的|最新|网页|互联网|网上|搜索一下|搜索|介绍一下|介绍|说明一下|说明|解释一下|解释|简述|详述|讲讲|说说|聊聊|谈谈|告诉我|了解一下|了解|简单|怎么样|怎么办|怎样|怎么|查一下|查查|查询|一下|一些|什么是|是什么|有什么|有哪些|如何|为什么|为何|是否|能不能|可以吗|请问|相关|资料|信息|内容|概况|简介|原理|机制|方法|用途|用法|教程|应用|案例|例子|意思|概念|的|了|吗|呢|吧|啊|呀)+/gi,
      ' ',
    )
    .replace(/[（）()【】\[\]《》“”‘’"'、,。;；:：!！?？~～·—]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 2) return raw.replace(/\s+/g, ' ').trim().slice(0, maxChars);
  return cleaned.slice(0, maxChars);
}

/** 必应中国网页搜索（HTML 抓取）。返回前 limit 条结果的标题/链接/摘要。 */
export async function searchWeb(query: string, limit = 6): Promise<WebSearchResult[]> {
  const url = `https://cn.bing.com/search?q=${encodeURIComponent(query)}&count=10&mkt=zh-CN&form=QBLH`;
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' },
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new HttpError(502, `搜索服务返回 HTTP ${res.status}`);
  const html = await res.text();
  const results: WebSearchResult[] = [];
  const blockRe =
    /<li class="b_algo"[\s\S]*?<h2><a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a><\/h2>([\s\S]*?)(?=<li class="b_algo"|<\/ol|$)/g;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(html)) && results.length < limit) {
    const link = match[1];
    const title = stripTags(match[2]);
    const snippetMatch = match[3].match(/<p[^>]*>([\s\S]*?)<\/p>/);
    const snippet = snippetMatch ? stripTags(snippetMatch[1]) : '';
    if (!title || !link.startsWith('http')) continue;
    results.push({ title, url: link, snippet: snippet.slice(0, 300) });
  }
  if (!results.length) {
    throw new HttpError(502, '搜索没有返回可用结果（搜索引擎可能临时限流），请稍后重试');
  }
  return results;
}

/** 时长文案转毫秒：支持「50 分钟19 秒」「1 小时2 分」「03:21」 */
function durationToMs(value: string): number {
  if (!value) return 0;
  const h = Number((value.match(/(\d+)\s*(?:小时|h)/i) || [])[1] || 0);
  const m = Number((value.match(/(\d+)\s*(?:分钟|分|m)/i) || [])[1] || 0);
  const s = Number((value.match(/(\d+)\s*(?:秒|s)/i) || [])[1] || 0);
  if (h || m || s) return (h * 3600 + m * 60 + s) * 1000;
  const colon = value.match(/^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/);
  if (colon) {
    const [, a, b, c] = colon;
    return c
      ? (Number(a) * 3600 + Number(b) * 60 + Number(c)) * 1000
      : (Number(a) * 60 + Number(b)) * 1000;
  }
  return 0;
}

/** 必应跳转链接（/ck/a?u=a1<base64>）还原成真实地址，顺手剥掉 uid 等跟踪参数 */
function realVideoUrl(value: string): string {
  const raw = decodeEntities(value || '').trim();
  if (!raw) return '';
  if (/bing\.com\/ck\/a/i.test(raw)) {
    const token = raw.match(/[?&]u=a1([^&]+)/)?.[1] || '';
    if (!token) return '';
    try {
      return Buffer.from(token, 'base64').toString('utf8');
    } catch {
      return '';
    }
  }
  return raw.replace(/([?&])uid=[^&]*&?/i, '$1').replace(/[?&]$/, '');
}

/**
 * 必应视频搜索（HTML 抓取）：直接拿真实视频地址、平台、时长和上传人。
 * 讲解题视频如果走网页搜索容易命中百科/文档页，这里按视频结果页解析。
 */
export async function searchVideoResults(query: string, limit = 8): Promise<VideoSearchResult[]> {
  const count = Math.min(30, Math.max(1, limit) * 3);
  const url = `https://www.bing.com/videos/search?q=${encodeURIComponent(query)}&count=${count}&mkt=zh-CN&setlang=zh-CN&form=VBRE01`;
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' },
    redirect: 'follow',
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new HttpError(502, `视频搜索返回 HTTP ${res.status}`);
  const html = await res.text();
  const results: VideoSearchResult[] = [];
  const seen = new Set<string>();
  for (const chunk of html.split('class="mc_vtvc ').slice(1)) {
    if (results.length >= limit) break;
    const block = chunk.slice(0, 8000);
    const metaRaw = block.match(/mmeta="([^"]*)"/)?.[1];
    if (!metaRaw) continue;
    let meta: { murl?: string; pgurl?: string; turl?: string };
    try {
      meta = JSON.parse(decodeEntities(metaRaw));
    } catch {
      continue;
    }
    const link = realVideoUrl(
      block.match(/class="mc_vtvc_link[^"]*"[^>]*?href="([^"]+)"/)?.[1] || meta.pgurl || meta.murl || '',
    );
    if (!/^https?:\/\//.test(link) || seen.has(link)) continue;
    const label = decodeEntities(block.match(/aria-label="([^"]*)"/)?.[1] || '');
    const field = (key: string) => (label.match(new RegExp(`${key}:\\s*([^·]+?)\\s*·`)) || [])[1]?.trim() || '';
    const title = (label.split('来源:')[0].trim() || stripTags(block.match(/class="mc_vtvc_t"[^>]*>([\s\S]*?)<\/div>/)?.[1] || '') || '')
      .slice(0, 120);
    if (!title) continue;
    const duration = field('时长');
    seen.add(link);
    results.push({
      title,
      url: link,
      snippet: [field('来源'), duration && `时长 ${duration}`, field('上传时间'), field('已浏览') && `播放 ${field('已浏览')}`]
        .filter(Boolean)
        .join(' · ')
        .slice(0, 300),
      platform: field('来源'),
      duration,
      durationMs: durationToMs(duration),
      uploader: field('上传人'),
      views: field('已浏览'),
      published: field('上传时间'),
      thumb: realVideoUrl(meta.turl || ''),
    });
  }
  if (!results.length) {
    throw new HttpError(502, '视频搜索没有返回可用结果（搜索引擎可能临时限流），请稍后重试或换关键词');
  }
  return results;
}
