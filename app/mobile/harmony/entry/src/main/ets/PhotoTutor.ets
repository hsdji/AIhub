import { StudySpeech } from './StudySpeech';
import { common } from '@kit.AbilityKit';
import { image } from '@kit.ImageKit';
import { http } from '@kit.NetworkKit';
import { HubApi, HubItem, HubMessage, ChatEvent } from './HubApi';
import { selectFile, readSelectedFile } from './FileSelection';

interface PhotoQuestion {
  question: string;
  imageId: string;
  photoBank: boolean;
  sessionId?: string;
  retryPhoto?: boolean;
}

interface BankRequest {
  subject: string;
  create: boolean;
  text?: string;
}

@Component
export struct PhotoTutor {
  api: HubApi = new HubApi();
  childId: string = '';
  @State private question: string = '';
  @State private imageId: string = '';
  @State private photoUri: string = '';
  @State private sessionId: string = '';
  @State private answer: string = '';
  @State private status: string = '';
  @State private error: string = '';
  @State private busy: boolean = false;
  @State private history: HubItem[] = [];
  @State private messages: HubMessage[] = [];
  @State private preview: image.PixelMap | undefined = undefined;
  @State private showLocal: boolean = false;
  @State private pendingDelete: string = '';
  @State private bank: string = '';
  @State private transcript: string = '';
  @State private selectedHistory: string = '';

  private speech = new StudySpeech();

  aboutToDisappear(): void {
    this.speech.close();
  }

  aboutToAppear(): void {
    this.refresh();
  }

  private path(): string {
    return '/api/children/' + encodeURIComponent(this.childId);
  }

  private async refresh(): Promise<void> {
    try {
      const result = await this.api.request(this.path() + '/sessions?photos=1');
      this.history = result.items ?? [];
    } catch (error) {
      this.error = (error as Error).message;
    }
  }

  private async choose(source: string): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = true;
    this.error = '';
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const file = await selectFile(context, source);
      if (!file) {
        return;
      }
      this.status = '正在上传照片…';
      this.imageId = '';
      this.sessionId = '';
      this.answer = '';
      this.photoUri = file.uri;
      const bytes = await readSelectedFile(file.uri, 12 * 1024 * 1024);
      const result = await this.api.upload(this.path() + '/photo-ocr?mode=store', file.name, bytes);
      this.imageId = result.image?.id ?? '';
      if (!this.imageId) {
        throw new Error('服务器未返回照片编号');
      }
      this.status = '照片已保存，可以问 AI 老师';
    } catch (error) {
      this.status = '';
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async ask(): Promise<void> {
    this.getUIContext().getFocusController().clearFocus();
    this.busy = true;
    this.error = '';
    this.answer = '';
    this.status = 'AI 老师正在解题…';
    const request: PhotoQuestion = {
      question: this.question.trim(), imageId: this.imageId, photoBank: true,
      sessionId: this.sessionId || undefined, retryPhoto: !!this.sessionId
    };
    try {
      await this.api.stream(request, (event: ChatEvent) => {
        if (event.type === 'meta') {
          this.sessionId = event.sessionId ?? '';
          if (event.photoBankQueued) {
            this.status = '已保存原题，正在生成 10 道同类题';
          }
        } else if (event.type === 'delta') {
          this.answer += event.content ?? '';
        } else if (event.type === 'notice') {
          this.status = event.message ?? this.status;
        } else if (event.type === 'photo_classification') {
          this.status = event.bankSubject ? '题库：' + event.bankSubject
            : (event.detectedSubject ? '识别学科：' + event.detectedSubject : '请选择要加入的学科题库');
        } else if (event.type === 'error') {
          this.error = event.message ?? '讲题失败';
        }
      }, this.path() + '/ask');
      if (!this.answer.trim() && !this.error) {
        this.error = 'AI 老师没有返回答案，请重试';
      }
      if (this.status === 'AI 老师正在解题…') {
        this.status = this.error ? '' : '讲解已完成';
      }
      await this.refresh();
    } catch (error) {
      this.status = '';
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async open(id: string): Promise<void> {
    this.busy = true;
    this.error = '';
    try {
      const result = await this.api.request(this.path() + '/sessions/' + encodeURIComponent(id));
      this.messages = result.messages ?? [];
      this.selectedHistory = id;
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async showPhoto(id: string): Promise<void> {
    this.busy = true;
    this.error = '';
    try {
      const source = image.createImageSource(await this.api.photoBytes(id));
      try {
        this.preview = await source.createPixelMap();
      } finally {
        await source.release();
      }
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async deleteSession(id: string): Promise<void> {
    this.busy = true;
    this.error = '';
    try {
      await this.api.request(this.path() + '/sessions/' + encodeURIComponent(id), http.RequestMethod.DELETE);
      this.history = this.history.filter(item => item.id !== id);
      if (this.sessionId === id) {
        this.sessionId = '';
        this.answer = '';
      }
      this.pendingDelete = '';
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async addToBank(create: boolean): Promise<void> {
    const id = this.selectedHistory || this.sessionId;
    this.busy = true;
    this.error = '';
    try {
      const request: BankRequest = { subject: this.bank.trim(), create: create,
        text: this.transcript.trim() || undefined };
      await this.api.request(this.path() + '/sessions/' + encodeURIComponent(id) + '/photo-bank',
        http.RequestMethod.POST, request);
      this.status = '已提交同类题生成，学科：' + this.bank.trim();
      this.bank = '';
      this.transcript = '';
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  @Builder
  speechControls(text: string) {
    Row({ space: 8 }) {
      Button('听讲解').enabled(!!text.trim()).onClick(() => {
        this.speech.speak(text, message => { this.error = message; });
      })
      Button('停止朗读').onClick(() => this.speech.stop())
    }
  }

  @Builder
  historyActions(item: HubItem) {
    Button(this.pendingDelete === item.id ? '确认删除' : '删除')
      .enabled(!this.busy).onClick(() => {
        if (this.pendingDelete === item.id) {
          this.deleteSession(item.id);
        } else {
          this.pendingDelete = item.id;
        }
      })
  }

  build() {
    Stack() {
      List({ space: 12 }) {
        if (this.selectedHistory) {
          ListItem() {
            Button('返回拍照问问题').enabled(!this.busy).onClick(() => {
              this.selectedHistory = '';
              this.messages = [];
              this.error = '';
            })
          }
          ForEach(this.messages, (entry: HubMessage) => {
            ListItem() {
              Column({ space: 8 }) {
                if (entry.imageId) {
                  Button('查看原题照片').enabled(!this.busy).onClick(() => {
                    this.showPhoto(entry.imageId ?? '');
                  })
                }
                Text(entry.content).copyOption(CopyOptions.LocalDevice).width('100%')
                if (entry.role === 'assistant') { this.speechControls(entry.content) }
              }.width('100%').alignItems(HorizontalAlign.Start)
            }
          }, (entry: HubMessage) => entry.id)
        } else {
          ListItem() {
            Column({ space: 10 }) {
              Row({ space: 8 }) {
                Button('拍照').enabled(!this.busy).onClick(() => { this.choose('camera'); })
                Button('从相册选择').enabled(!this.busy).onClick(() => { this.choose('photo'); })
              }
              if (this.photoUri) {
                Image(this.photoUri).height(140).width('100%').objectFit(ImageFit.Contain)
                  .onClick(() => this.showLocal = true)
              }
              TextArea({ text: this.question, placeholder: '补充题目要求（可选）' })
                .height(76).maxLength(2000).onChange(value => this.question = value)
              Button(this.busy ? '处理中…' : (this.sessionId ? '重新讲解' : '问 AI 老师'))
                .enabled(!this.busy && !!this.imageId).onClick(() => { this.ask(); })
              if (this.answer) {
                Text(this.answer).copyOption(CopyOptions.LocalDevice).width('100%')
                this.speechControls(this.answer)
              }
            }.alignItems(HorizontalAlign.Start).width('100%')
          }
        }
        if (this.sessionId || this.selectedHistory) {
          ListItem() {
            Column({ space: 8 }) {
              TextInput({ text: this.bank, placeholder: '学科题库名称' })
                .maxLength(20).onChange(value => this.bank = value)
              TextInput({ text: this.transcript, placeholder: '补充原题文字（可选）' })
                .onChange(value => this.transcript = value)
              Row({ space: 8 }) {
                Button('加入题库').enabled(!this.busy && !!this.bank.trim())
                  .onClick(() => { this.addToBank(false); })
                Button('新建并加入').enabled(!this.busy && !!this.bank.trim())
                  .onClick(() => { this.addToBank(true); })
              }
            }.width('100%')
          }
        }
        if (this.status || this.error) {
          ListItem() {
            Text(this.error || this.status).width('100%').fontColor(this.error ? '#A22636' : '#475569')
          }
        }
        if (!this.selectedHistory) {
          ListItem() { Text('拍照历史').fontSize(19).fontWeight(FontWeight.Bold) }
          ForEach(this.history, (item: HubItem) => {
            ListItem() {
              Text(item.title || '原题与讲解').width('100%').padding(16).backgroundColor('#FFFFFF')
                .onClick(() => { if (!this.busy) { this.open(item.id); } })
            }.swipeAction({ end: () => this.historyActions(item) })
          }, (item: HubItem) => item.id)
        }
      }.height('100%').width('100%')
      if (this.busy && !this.answer) {
        Column({ space: 12 }) {
          LoadingProgress().width(44).height(44)
          Text(this.status || '处理中…')
        }.padding(20).backgroundColor('#FFFFFF').borderRadius(16)
      }
      if (this.preview || this.showLocal) {
        Column({ space: 12 }) {
          Button('关闭照片').onClick(() => {
            this.preview?.release();
            this.preview = undefined;
            this.showLocal = false;
          })
          Image(this.preview ?? this.photoUri).objectFit(ImageFit.Contain).layoutWeight(1).width('100%')
        }.height('100%').width('100%').padding(12).backgroundColor('#FFFFFF')
      }
    }.height('100%').width('100%')
  }
}
