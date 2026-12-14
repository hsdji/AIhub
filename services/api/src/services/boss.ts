import { getSetting, saveSetting } from '../db';
import { HttpError } from '../http';
import { decryptSecret, encryptSecret } from '../crypto';

const BASE = 'https://www.zhipin.com';
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

interface BossSettings {
  cookieEnc: string;
  updatedAt: string;
  account: string;
}

export interface BossJob {
  securityId: string;
  title: string;
  company: string;
  salary: string;
  city: string;
  location: string;
  experience: string;
  degree: string;
  scale: string;
  stage: string;
  industry: string;
  hrName: string;
  hrActive: string;
  tags: string[];
  url: string;
}

function readSettings(): BossSettings {
  return getSetting<BossSettings>('boss', { cookieEnc: '', updatedAt: '', account: '' });
}

export function getBossState() {
  const settings = readSettings();
  const cookie = decryptSecret(settings.cookieEnc);
  return {
    hasCookie: Boolean(cookie),
    updatedAt: settings.updatedAt || '',
    account: settings.account || '',
  };
}

/** 兼容「Cookie: xxx」前缀、多行、以及直接粘贴的 document.cookie */
export function normalizeCookie(raw: string): string {
  return raw
    .replace(/^\s*cookie\s*:\s*/i, '')
    .replace(/[\r\n]+/g, '; ')
    .replace(/;\s*;/g, ';')
    .trim()
    .replace(/;+$/, '');
}

async function bossFetch(
  path: string,
  params: Record<string, string | number | undefined>,
  referer: string,
): Promise<Record<string, unknown>> {
  const cookie = decryptSecret(readSettings().cookieEnc);
  if (!cookie) throw new HttpError(400, '请先粘贴并保存 BOSS 直聘 Cookie');

  const url = new URL(path, BASE);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  }

  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        cookie,
        'user-agent': UA,
        referer: `${BASE}${referer}`,
        accept: 'application/json, text/plain, */*',
        'accept-language': 'zh-CN,zh;q=0.9',
        'x-requested-with': 'XMLHttpRequest',
      },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new HttpError(502, `请求 BOSS 直聘失败：${err instanceof Error ? err.message : '网络错误'}`);
  }

  if (res.status === 401 || res.status === 403) {
    throw new HttpError(401, 'BOSS Cookie 已失效，请重新登录后复制');
  }

  const text = await res.text();
  let data: { code?: number; message?: string; zpData?: Record<string, unknown> };
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(502, 'BOSS 返回了非 JSON 内容，可能触发了风控验证，请重新复制 Cookie');
  }

  if (data.code !== 0) {
    const message = data.message || `错误码 ${data.code}`;
    if (/登录|验证|安全/.test(message) || data.code === 37) {
      throw new HttpError(401, `BOSS 需要重新验证：${message}`);
    }
    throw new HttpError(502, `BOSS 接口返回：${message}`);
  }

  return data.zpData ?? {};
}

function pickString(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  return typeof value === 'string' ? value : '';
}

function pickArray(source: Record<string, unknown>, key: string): string[] {
  const value = source[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** 保存 Cookie 前先验证一次，避免存了无效凭证 */
export async function saveBossCookie(raw: string): Promise<{ account: string }> {
  const cookie = normalizeCookie(raw);
  if (!cookie) throw new HttpError(400, 'Cookie 不能为空');
  if (!/zp_at|__zp_stoken__|wt2|bst/.test(cookie)) {
    throw new HttpError(400, '这段内容里没有找到 BOSS 登录凭证，请复制包含 zp_at / __zp_stoken__ 的完整 Cookie');
  }

  const previous = readSettings();
  saveSetting('boss', { ...previous, cookieEnc: encryptSecret(cookie), updatedAt: new Date().toISOString() });

  try {
    const data = await bossFetch(
      '/wapi/zpgeek/search/joblist.json',
      { scene: 1, query: 'iOS', city: '101010100', page: 1, pageSize: 10 },
      '/web/geek/jobs?query=iOS&city=101010100',
    );
    const jobs = Array.isArray(data.jobList) ? data.jobList : [];
    if (!jobs.length) {
      throw new HttpError(400, 'Cookie 可以访问，但返回的岗位为空，请确认账号状态');
    }
    return { account: '' };
  } catch (err) {
    // 验证失败则回滚，避免留下坏 Cookie
    saveSetting('boss', previous);
    throw err;
  }
}

export async function searchBossJobs(opts: {
  keyword: string;
  city: string;
  salary?: string;
  experience?: string;
  page: number;
  pageSize?: number;
}): Promise<BossJob[]> {
  const referer = `/web/geek/jobs?query=${encodeURIComponent(opts.keyword)}&city=${opts.city}`;
  const data = await bossFetch(
    '/wapi/zpgeek/search/joblist.json',
    {
      scene: 1,
      query: opts.keyword,
      city: opts.city,
      salary: opts.salary,
      experience: opts.experience,
      page: opts.page,
      pageSize: opts.pageSize ?? 30,
    },
    referer,
  );

  const list = Array.isArray(data.jobList) ? (data.jobList as Record<string, unknown>[]) : [];
  return list.map((item) => {
    const tags = [
      ...pickArray(item, 'jobLabels'),
      ...pickArray(item, 'skills'),
      ...pickArray(item, 'welfareList'),
    ];
    const securityId = pickString(item, 'securityId');
    return {
      securityId,
      title: pickString(item, 'jobName'),
      company: pickString(item, 'brandName'),
      salary: pickString(item, 'salaryDesc'),
      city: pickString(item, 'cityName'),
      location: [pickString(item, 'areaDistrict'), pickString(item, 'businessDistrict')]
        .filter(Boolean)
        .join(' '),
      experience: pickString(item, 'jobExperience'),
      degree: pickString(item, 'jobDegree'),
      scale: pickString(item, 'brandScaleName'),
      stage: pickString(item, 'brandStageName'),
      industry: pickString(item, 'brandIndustry'),
      hrName: pickString(item, 'bossName'),
      hrActive: pickString(item, 'bossActiveTimeDesc') || (item.bossOnline ? '在线' : ''),
      tags: Array.from(new Set(tags)).slice(0, 12),
      url: securityId ? `${BASE}/job_detail/${securityId}.html` : '',
    };
  });
}

/** 岗位详情：拿职位描述与 HR 活跃时间，失败时返回空描述不影响主流程 */
export async function fetchJobDetail(securityId: string): Promise<{ description: string; hrActive: string }> {
  if (!securityId) return { description: '', hrActive: '' };
  try {
    const data = await bossFetch(
      '/wapi/zpgeek/job/detail.json',
      { securityId },
      `/job_detail/${securityId}.html`,
    );
    const info = (data.jobInfo ?? {}) as Record<string, unknown>;
    const description = pickString(info, 'postDescription')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return {
      description: description.slice(0, 4000),
      hrActive: pickString(info, 'bossActiveTimeDesc'),
    };
  } catch {
    return { description: '', hrActive: '' };
  }
}

export function bossCookieHint(): string {
  return '登录 zhipin.com 后按 F12 → Network → 任意 zhipin.com 请求 → 复制 Request Headers 里的 Cookie 整行粘贴';
}

/** 常见城市编码，供前端下拉使用 */
export const BOSS_CITIES: { label: string; code: string }[] = [
  { label: '北京', code: '101010100' },
  { label: '上海', code: '101020100' },
  { label: '广州', code: '101280100' },
  { label: '深圳', code: '101280600' },
  { label: '杭州', code: '101210100' },
  { label: '成都', code: '101270100' },
  { label: '南京', code: '101190100' },
  { label: '武汉', code: '101200100' },
  { label: '西安', code: '101110100' },
  { label: '苏州', code: '101190400' },
];
