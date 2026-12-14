import { z } from 'zod';
import { HttpError } from '../http';
import { getSetting, saveSetting } from '../db';
import { decryptSecret } from '../crypto';
import { getProviderRow } from './providers';

/**
 * 视频模块设置与语音合成。
 * 语音走「已配置的模型服务」里的 OpenAI 兼容 /audio/speech 接口：
 * 只要该服务提供 TTS 模型（如 doubao-tts、cosyvoice、tts-1 等），填上模型名与音色即可用；
 * 未配置或调用失败时，视频降级为静音轨 + 字幕，不阻塞成片。
 */

export const VIDEO_STYLES = ['anime', 'cartoon', 'picture-book', 'minimal'];
export const VIDEO_ASPECTS = ['9:16', '1:1', '16:9'];

export const videoSettingsSchema = z.object({
  ttsProviderId: z.string().default(''),
  ttsModel: z.string().default(''),
  ttsVoice: z.string().default('alloy'),
  ttsSpeed: z.number().min(0.5).max(2).default(1),
  bgmEnabled: z.boolean().default(true),
  bgmVolume: z.number().min(0).max(0.6).default(0.14),
  aspect: z.enum(['9:16', '1:1', '16:9']).default('9:16'),
  sceneCount: z.number().min(2).max(12).default(6),
  sceneSeconds: z.number().min(2).max(12).default(4),
  burnCaptions: z.boolean().default(true),
  maxMinutes: z.number().min(1).max(30).default(5),
});

export type VideoSettings = z.infer<typeof videoSettingsSchema>;

export function getVideoSettings(): VideoSettings {
  return videoSettingsSchema.parse(getSetting<Partial<VideoSettings>>('video', {}));
}

export function saveVideoSettings(patch: Partial<VideoSettings>): VideoSettings {
  const next = videoSettingsSchema.parse({ ...getVideoSettings(), ...patch });
  saveSetting('video', next);
  return next;
}

/** 尺寸映射：竖屏短视频为主，square / 横屏可选 */
export function aspectSize(aspect: string): { width: number; height: number } {
  if (aspect === '1:1') return { width: 720, height: 720 };
  if (aspect === '16:9') return { width: 1280, height: 720 };
  return { width: 720, height: 1280 };
}

export interface TtsStatus {
  configured: boolean;
  reason: string;
  providerName: string;
  model: string;
  voice: string;
}

export function ttsStatus(settings: VideoSettings = getVideoSettings()): TtsStatus {
  if (!settings.ttsProviderId || !settings.ttsModel) {
    return { configured: false, reason: '未配置语音合成服务（在「视频设置」里选择模型服务并填写 TTS 模型名）', providerName: '', model: '', voice: settings.ttsVoice };
  }
  const row = getProviderRow(settings.ttsProviderId);
  if (!row) return { configured: false, reason: '语音合成指向的模型服务已不存在', providerName: '', model: settings.ttsModel, voice: settings.ttsVoice };
  const apiKey = decryptSecret(row.api_key_enc || '');
  if (!apiKey) return { configured: false, reason: `模型服务「${row.name}」没有 API Key`, providerName: row.name, model: settings.ttsModel, voice: settings.ttsVoice };
  return { configured: true, reason: '', providerName: row.name, model: settings.ttsModel, voice: settings.ttsVoice };
}

/**
 * 孩子侧「朗读发音」：直接按用途表那一行调用（地址 + Key + 模型 + 音色）。
 * 与视频模块的 TTS 分开——视频那条走「视频设置」，学习模块只认 model_roles.tts，
 * 缺配时调用方会退回浏览器语音，所以这里失败要抛错，让界面能说清是哪种情况。
 */
export async function synthesizeWithRole(
  target: { baseUrl: string; apiKey: string; model: string; voice: string },
  text: string,
  speed = 1,
): Promise<Buffer> {
  const content = (text || '').trim();
  if (!content) throw new HttpError(400, '要朗读的内容是空的');
  const baseUrl = (target.baseUrl || '').replace(/\/+$/, '');
  const res = await fetch(`${baseUrl}/audio/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${target.apiKey}` },
    body: JSON.stringify({
      model: target.model,
      voice: target.voice || 'alloy',
      input: content.slice(0, 1200),
      speed: Math.min(Math.max(speed, 0.5), 2),
      response_format: 'mp3',
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 160);
    throw new HttpError(502, `朗读接口没有返回音频（${res.status}）：${detail || '请检查模型名与音色'}`);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length < 200 || buffer.subarray(0, 1).toString() === '{') {
    throw new HttpError(502, '朗读接口返回的不是音频，请确认这个模型支持 /audio/speech');
  }
  return buffer;
}

/**
 * 合成一段语音，返回 mp3 缓冲；未配置或失败返回 null（调用方补静音轨）。
 * 只使用 OpenAI 兼容的 /audio/speech 形态，兼容字节、阿里、OpenAI、本地部署的 TTS 网关。
 */
export async function synthesizeSpeech(
  text: string,
  settings: VideoSettings = getVideoSettings(),
): Promise<Buffer | null> {
  const status = ttsStatus(settings);
  const content = (text || '').trim();
  if (!status.configured || !content) return null;
  const row = getProviderRow(settings.ttsProviderId);
  if (!row) return null;
  const apiKey = decryptSecret(row.api_key_enc || '');
  const baseUrl = (row.base_url || '').replace(/\/+$/, '');
  try {
    const res = await fetch(`${baseUrl}/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: settings.ttsModel,
        voice: settings.ttsVoice || 'alloy',
        input: content.slice(0, 2000),
        speed: settings.ttsSpeed,
        response_format: 'mp3',
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      console.warn('[tts] 合成失败', res.status, detail);
      return null;
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    // 网关偶尔会返回 JSON 错误体但状态 200，这里按体积与魔数兜底判断
    if (buffer.length < 200 || buffer.subarray(0, 1).toString() === '{') return null;
    return buffer;
  } catch (err) {
    console.warn('[tts]', err instanceof Error ? err.message : err);
    return null;
  }
}
