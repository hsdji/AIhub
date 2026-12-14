import { textToSpeech } from '@kit.CoreSpeechKit';

export function spokenStudyText(text: string): string {
  const placeholder = /[（(]\s*[）)]|[_＿]{2,}|[□▢]/g;
  return text.replace(placeholder, '几')
    .replace(/[＋+]/g, '加')
    .replace(/[－−-]/g, '减')
    .replace(/[×＊*]/g, '乘')
    .replace(/[÷]/g, '除以')
    .replace(/[＝=]/g, '等于')
    .replace(/[＞>]/g, '大于')
    .replace(/[＜<]/g, '小于')
    .replace(/[（(]/g, '左括号').replace(/[）)]/g, '右括号')
    .replace(/[#`]/g, '');
}

export class StudySpeech {
  private engine: textToSpeech.TextToSpeechEngine | undefined;
  private sequence: number = 0;

  async speak(text: string, report: (message: string) => void): Promise<void> {
    const request = ++this.sequence;
    try {
      if (!this.engine) {
        const engine = await textToSpeech.createEngine({ language: 'zh-CN', person: 0, online: 1 });
        if (request !== this.sequence) {
          engine.shutdown();
          return;
        }
        this.engine = engine;
        engine.setListener({
          onStart: () => {},
          onComplete: () => {},
          onStop: () => {},
          onError: (requestId: string, _code: number, message: string) => {
            if (requestId === 'study-' + this.sequence) {
              report(message || '语音播报失败');
            }
          }
        });
      } else {
        this.engine.stop();
      }
      this.engine.speak(spokenStudyText(text), { requestId: 'study-' + request });
    } catch (error) {
      if (request === this.sequence) {
        report((error as Error).message || '当前设备无法播放语音');
      }
    }
  }

  stop(): void {
    this.sequence += 1;
    this.engine?.stop();
  }

  close(): void {
    this.sequence += 1;
    this.engine?.shutdown();
    this.engine = undefined;
  }
}
