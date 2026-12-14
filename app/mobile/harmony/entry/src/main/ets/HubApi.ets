import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';

export interface HubItem {
  id: string;
  name?: string;
  title?: string;
  last_message?: string;
  enabled?: boolean;
  hasPin?: boolean;
}

export interface HubMessage {
  id: string;
  role: string;
  content: string;
  meta?: MessageMetadata;
  imageId?: string;
}

interface MessageMetadata {
  reasoning?: string;
}

interface HubUser {
  username: string;
}

export interface ResumeSuggestion {
  id: string;
  title: string;
  detail?: string;
  example?: string;
}

interface ResumeAnalysis {
  summary: string;
  score?: number;
  strengths?: string[];
  weaknesses?: string[];
  suggestions?: ResumeSuggestion[];
}

export interface ResumeRecord {
  id: string;
  title: string;
  rawText?: string;
  analysis?: ResumeAnalysis;
}

interface StoredImage {
  id: string;
}

export interface PracticeUnit {
  id: string;
  name: string;
}
export interface PracticeDocument {
  id: string;
  title: string;
  units?: PracticeUnit[];
  pages: number[];
}
export interface PracticeLibrary {
  id: string;
  name: string;
  documents: PracticeDocument[];
}
export interface StudySubject {
  libraries?: PracticeLibrary[];
  name: string;
  mastered?: number;
  avgMastery?: number;
  unresolvedMistakes?: number;
}
export interface StudyQuestion {
  q: string;
  type: string;
  options?: string[];
  userAnswer?: string;
  answer?: string;
  explain?: string;
  status?: string;
  left?: string[];
  right?: string[];
}
export interface StudyPractice {
  id: string;
  title?: string;
  subject?: string;
  questions: StudyQuestion[];
  requestedTotal?: number;
  finished?: boolean;
  total: number;
  correct: number;
}
export interface BankQuestion {
  id: string;
  q: string;
  knowledge?: string;
}

export interface HubResponse {
  user?: HubUser;
  items?: HubItem[];
  resume?: ResumeRecord;
  messages?: HubMessage[];
  error?: string;
  registrationEnabled?: boolean;
  text?: string;
  warning?: string;
  image?: StoredImage;
  subjects?: StudySubject[];
  questions?: StudyQuestion[];
  finished?: boolean;
  correct?: boolean;
  answer?: string;
  explain?: string;
  pending?: boolean;
}

export interface ChatEvent {
  type: string;
  content?: string;
  message?: string;
  conversationId?: string;
  assistantId?: string;
  sessionId?: string;
  photoBankQueued?: boolean;
  detectedSubject?: string;
  bankSubject?: string;
  status?: string;
}

export class HubApi {
  private readonly server: string = 'http://123.57.62.152:3001';
  private cookie: string = '';
  private cancelLive: (() => void) | undefined;

  private options(method: http.RequestMethod, body?: Object): http.HttpRequestOptions {
    const headers: Record<string, string> = {};
    if (this.cookie) {
      headers['Cookie'] = this.cookie;
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    return {
      method: method,
      header: headers,
      extraData: body === undefined ? undefined : JSON.stringify(body),
      expectDataType: http.HttpDataType.STRING,
      connectTimeout: 12000,
      readTimeout: 90000
    };
  }

  async request<T = HubResponse>(path: string, method: http.RequestMethod = http.RequestMethod.GET,
    body?: Object): Promise<T> {
    const client = http.createHttp();
    try {
      const response = await client.request(this.server + path, this.options(method, body));
      if (response.responseCode === 401 && path !== '/api/auth/login') {
        this.cookie = '';
        throw new Error('登录已过期，请重新登录');
      }
      const result = (response.result ? JSON.parse(response.result as string) : {}) as HubResponse;
      if (response.responseCode < 200 || response.responseCode >= 300) {
        throw new Error(result.error || '请求失败（' + response.responseCode + '）');
      }
      if (path === '/api/auth/login' || path === '/api/auth/register') {
        const headers = response.header as Record<string, string | string[]>;
        const cookieHeader = headers['set-cookie'] ?? headers['Set-Cookie'] ?? '';
        const cookies = (response.cookies ?? '') + ';' +
          (typeof cookieHeader === 'string' ? cookieHeader : cookieHeader.join(';'));
        const session = cookies.match(/(?:^|[;,\s])(aihub_session=[^;\s,]+)/);
        if (!session) {
          throw new Error('服务器未返回登录会话');
        }
        this.cookie = session[1];
      }
      return result as T;
    } finally {
      client.destroy();
    }
  }

  async upload(path: string, fileName: string, bytes: ArrayBuffer): Promise<HubResponse> {
    const client = http.createHttp();
    try {
      const options = this.options(http.RequestMethod.POST);
      options.multiFormDataList = [{
        name: 'file', contentType: 'application/octet-stream', remoteFileName: fileName, data: bytes
      }];
      const response = await client.request(this.server + path, options);
      const result = JSON.parse(response.result as string) as HubResponse;
      if (response.responseCode < 200 || response.responseCode >= 300) {
        throw new Error(result.error || '上传失败（' + response.responseCode + '）');
      }
      return result;
    } finally {
      client.destroy();
    }
  }

  async photoBytes(id: string): Promise<ArrayBuffer> {
    const client = http.createHttp();
    try {
      const options = this.options(http.RequestMethod.GET);
      options.expectDataType = http.HttpDataType.ARRAY_BUFFER;
      const response = await client.request(this.server + '/api/chat/images/' + encodeURIComponent(id), options);
      if (response.responseCode !== 200) {
        throw new Error('无法查看原题照片（' + response.responseCode + '）');
      }
      return response.result as ArrayBuffer;
    } finally {
      client.destroy();
    }
  }

  clear(): void {
    this.cookie = '';
  }

  cancelStream(): void {
    this.cancelLive?.();
  }

  async stream(body: Object, receive: (event: ChatEvent) => void,
    path: string = '/api/chat/stream'): Promise<void> {
    const client = http.createHttp();

    const decoder = util.TextDecoder.create('utf-8');
    let pending = '';
    let done = false;
    try {
      await new Promise<void>((resolve, reject) => {
        this.cancelLive = resolve;
        client.on('dataReceive', (buffer: ArrayBuffer) => {
          pending += decoder.decodeToString(new Uint8Array(buffer), { stream: true });
          const lines = pending.split('\n');
          pending = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.startsWith('data:')) {
              continue;
            }
            const data = line.slice(5).trim();
            if (!data || data === '[DONE]') {
              continue;
            }
            try {
              const event = JSON.parse(data) as ChatEvent;
              done = done || event.type === 'done';
              receive(event);
            } catch (error) {
              reject(new Error('无法读取服务器的对话响应'));
            }
          }
        });
        client.on('dataEnd', () => {
          if (done) {
            resolve();
          } else {
            reject(new Error('回答中断，请到历史会话查看已保存的内容'));
          }
        });
        client.requestInStream(this.server + path, this.options(http.RequestMethod.POST, body))
          .then((status: number) => {
            if (status !== 200) {
              reject(new Error('对话请求失败（' + status + '）'));
            }
          }).catch(reject);
      });
    } finally {
      this.cancelLive = undefined;
      client.destroy();
    }
  }
}
