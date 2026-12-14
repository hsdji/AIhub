import { common } from '@kit.AbilityKit';
import { SelectedFile, selectFile, readSelectedFile } from '../FileSelection';
import { StudyWorkspace } from '../StudyWorkspace';
import { http } from '@kit.NetworkKit';
import { HubApi, HubItem, ChatEvent, ResumeRecord, ResumeSuggestion } from '../HubApi';

interface ChatLine {
  role: string;
  text: string;
  reasoning: string;
}

interface Credentials {
  username: string;
  password: string;
}

interface ChatAttachment {
  name: string;
  text: string;
}

interface ChatRequest {
  message: string;
  conversationId?: string;
  thinking: boolean;
  skillIds: string[];
  kbIds: string[];
  useKnowledge: boolean;
  attachments?: ChatAttachment[];
}

interface ResumeAnalysisRequest {
  market: string;
}

interface PinRequest { pin: string }
interface PinResult { ok: boolean }

interface StopRequest {
  messageId: string;
}

@Entry
@Component
struct Index {
  @State private user: string = '';
  @State private password: string = '';
  @State private account: string = '';
  @State private busy: boolean = false;
  @State private running: boolean = false;
  @State private registration: boolean = false;
  @State private skills: string[] = [];
  @State private bases: string[] = [];
  @State private error: string = '';
  @State private panel: string = '对话';
  @State private resume: ResumeRecord | undefined = undefined;
  @State private market: string = '';
  @State private childId: string = '';
  @State private lockedChild: HubItem | undefined = undefined;
  @State private pin: string = '';
  @State private attachment: SelectedFile | undefined = undefined;
  @State private attachmentText: string = '';
  @State private attachmentStatus: string = '';
  @State private showAttachment: boolean = false;
  @State private kbUploadId: string = '';
  @State private notice: string = '';
  @State private ocrFile: SelectedFile | undefined = undefined;
  @State private ocrText: string = '';
  @State private ocrPreview: boolean = false;
  private ocrGeneration: number = 0;
  @State private draft: string = '';
  @State private items: HubItem[] = [];
  @State private lines: ChatLine[] = [];
  @State private reasoning: boolean = false;
  @State private expanded: boolean = false;
  private api: HubApi = new HubApi();
  private conversation: string = '';
  private assistant: string = '';
  private stopping: boolean = false;

  aboutToAppear(): void {
    this.api.request('/api/auth/status').then(result => {
      this.registration = result.registrationEnabled === true;
    }).catch(() => {});
  }

  private async login(register: boolean = false): Promise<void> {
    this.busy = true;
    this.error = '';
    try {
      const credentials: Credentials = { username: this.user.trim(), password: this.password };
      const result = await this.api.request(register ? '/api/auth/register' : '/api/auth/login', http.RequestMethod.POST,
        credentials);
      this.account = result.user?.username || this.user.trim();
      this.password = '';
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async logout(): Promise<void> {
    this.busy = true;
    try {
      await this.api.request('/api/auth/logout', http.RequestMethod.POST);
    } finally {
      this.api.clear();
      this.account = '';
      this.lines = [];
      this.items = [];
      this.draft = '';
      this.kbUploadId = '';
      this.ocrText = '';
      this.ocrFile = undefined;
      this.notice = '';
      this.clearAttachment();
      this.childId = '';
      this.skills = [];
      this.bases = [];
      this.conversation = '';
      this.panel = '对话';
      this.busy = false;
    }
  }

  private async load(panel: string, path: string): Promise<void> {
    this.panel = panel;
    this.notice = '';
    this.kbUploadId = '';
    this.items = [];
    this.busy = true;
    this.error = '';
    try {
      const items = (await this.api.request(path)).items ?? [];
      this.items = panel === '技能' ? items.filter(item => item.enabled === true) : items;
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async unlock(): Promise<void> {
    const child = this.lockedChild;
    if (!child) { return; }
    this.busy = true;
    this.error = '';
    try {
      const body: PinRequest = { pin: this.pin };
      const result = await this.api.request<PinResult>('/api/children/' + encodeURIComponent(child.id) +
        '/verify-pin', http.RequestMethod.POST, body);
      if (!result.ok) {
        throw new Error('PIN 不正确');
      }
      this.childId = child.id;
      this.lockedChild = undefined;
      this.panel = '学习空间';
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.pin = '';
      this.busy = false;
    }
  }

  private async open(id: string): Promise<void> {
    this.busy = true;
    this.error = '';
    try {
      const details = await this.api.request('/api/conversations/' + encodeURIComponent(id));
      this.lines = (details.messages ?? []).map((message): ChatLine => {
        return { role: message.role, text: message.content, reasoning: message.meta?.reasoning ?? '' };
      });
      this.conversation = id;
      this.panel = '对话';
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async openResume(id: string, analyze: boolean = false): Promise<void> {
    this.busy = true;
    this.error = '';
    const path = '/api/resumes/' + encodeURIComponent(id);
    try {
      if (analyze) {
        const options: ResumeAnalysisRequest = { market: this.market.trim() };
        await this.api.request(path + '/analyze', http.RequestMethod.POST, options);
      } else {
        this.market = '';
      }
      const result = await this.api.request(path);
      if (!result.resume) {
        throw new Error('服务器未返回简历');
      }
      this.resume = result.resume;
      this.panel = '简历分析';
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private clearAttachment(): void {
    this.attachment = undefined;
    this.attachmentText = '';
    this.attachmentStatus = '';
    this.showAttachment = false;
  }

  private async uploadKnowledge(source: string): Promise<void> {
    this.busy = true;
    this.error = '';
    this.notice = '';
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const file = await selectFile(context, source);
      if (!file) { return; }
      const bytes = await readSelectedFile(file.uri, 50 * 1024 * 1024);
      await this.api.upload('/api/knowledge-bases/' + encodeURIComponent(this.kbUploadId) + '/documents', file.name, bytes);
      this.notice = '已上传 ' + file.name + '，服务器正在处理';
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async recognize(source: string): Promise<void> {
    this.busy = true;
    this.notice = '';
    this.error = '';
    const generation = ++this.ocrGeneration;
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const file = await selectFile(context, source);
      if (!file || generation !== this.ocrGeneration) { return; }
      this.ocrFile = file;
      this.ocrText = '';
      const bytes = await readSelectedFile(file.uri, 12 * 1024 * 1024);
      if (generation !== this.ocrGeneration) { return; }
      const result = await this.api.upload('/api/ocr', file.name, bytes);
      if (generation === this.ocrGeneration) {
        this.ocrText = result.text ?? '';
        this.notice = result.warning || (this.ocrText ? '识别完成' : '未识别到文字');
      }
    } catch (error) {
      if (generation === this.ocrGeneration) { this.error = (error as Error).message; }
    } finally {
      if (generation === this.ocrGeneration) { this.busy = false; }
    }
  }

  @Builder
  ocrPanel() {
    Scroll() {
      Column({ space: 12 }) {
        Row({ space: 8 }) {
          Button('拍照').enabled(!this.busy).onClick(() => { this.recognize('camera'); })
          Button('相册').enabled(!this.busy).onClick(() => { this.recognize('photo'); })
          if (this.busy) {
            Button('停止识别').onClick(() => {
              this.ocrGeneration += 1;
              this.busy = false;
              this.notice = '识别已停止';
            })
          }
        }.width('100%')
        if (this.ocrFile) {
          Image(this.ocrFile.uri).width('100%').height(this.ocrPreview ? 420 : 130)
            .objectFit(ImageFit.Contain).onClick(() => this.ocrPreview = !this.ocrPreview)
        }
        TextArea({ text: this.ocrText, placeholder: '识别结果，可手动编辑' }).height(220)
          .onChange(value => this.ocrText = value)
        Button('发给 AI').enabled(!this.busy && !!this.ocrText.trim()).onClick(() => {
          this.conversation = '';
          this.lines = [];
          this.clearAttachment();
          this.draft = this.ocrText;
          this.notice = '';
          this.panel = '对话';
          this.send();
        })
      }.width('100%')
    }.layoutWeight(1).width('100%').align(Alignment.Top)
  }

  private async attach(source: string): Promise<void> {
    if (this.busy || this.running) {
      return;
    }
    this.busy = true;
    this.error = '';
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const chosen = source === 'retry' ? this.attachment : await selectFile(context, source);
      if (!chosen) {
        return;
      }
      this.attachment = chosen;
      this.attachmentText = '';
      this.attachmentStatus = '正在上传并解析…';
      const bytes = await readSelectedFile(chosen.uri, 12 * 1024 * 1024);
      const result = await this.api.upload('/api/chat/attachments', chosen.name, bytes);
      const parsed = result.text?.trim() ?? '';
      if (!parsed) {
        throw new Error('未识别到文字，请换一个附件');
      }
      this.attachmentText = parsed;
      this.attachmentStatus = '已就绪';
    } catch (error) {
      this.attachmentStatus = this.attachment ? '添加失败' : '';
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async send(): Promise<void> {
    const message = this.draft.trim();
    if ((!message && !this.attachmentText) || this.running || this.busy ||
        (this.attachment && !this.attachmentText)) {
      return;
    }
    this.getUIContext().getFocusController().clearFocus();
    const attachment = this.attachment;
    const attachmentText = this.attachmentText;
    this.clearAttachment();
    this.draft = '';
    this.error = '';
    this.assistant = '';
    this.expanded = false;
    this.running = true;
    const question: ChatLine = { role: 'user', text: message + (attachment ? '\n附件：' + attachment.name : ''), reasoning: '' };
    const history = [...this.lines, question];
    const answer: ChatLine = { role: 'assistant', text: '', reasoning: '' };
    this.lines = [...history, answer];
    try {
      const prompt = attachment ? message + '\n\n【用户附件：' + attachment.name + '】\n' + attachmentText
        : message;
      const request: ChatRequest = { message: prompt, conversationId: this.conversation || undefined,
        thinking: this.reasoning, skillIds: this.skills, kbIds: this.bases,
        useKnowledge: this.bases.length > 0,
        attachments: attachment ? [{ name: attachment.name, text: '' }] : undefined };
      await this.api.stream(request, (event: ChatEvent) => {
        if (event.type === 'meta') {
          this.conversation = event.conversationId ?? this.conversation;
          this.assistant = event.assistantId ?? '';
        } else if (event.type === 'delta') {
          answer.text += event.content ?? '';
        } else if (event.type === 'reasoning') {
          answer.reasoning += event.content ?? '';
        } else if (event.type === 'error') {
          this.error = event.message ?? '生成遇到问题';
        }
        this.lines = [...history, { role: answer.role, text: answer.text, reasoning: answer.reasoning }];
      });
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.running = false;
    }
  }

  private async stop(): Promise<void> {
    this.stopping = true;
    try {
      const request: StopRequest = { messageId: this.assistant };
      await this.api.request('/api/chat/stop', http.RequestMethod.POST, request);
      this.api.cancelStream();
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.stopping = false;
    }
  }

  @Builder
  loginForm() {
    Column({ space: 16 }) {
      Text('AIHub').fontSize(36).fontWeight(FontWeight.Bold)
      TextInput({ text: this.user, placeholder: '账号' }).onChange(value => this.user = value)
      TextInput({ text: this.password, placeholder: '密码' }).type(InputType.Password)
        .onChange(value => this.password = value)
      Button(this.busy ? '正在登录…' : '登录')
        .width('100%').enabled(!this.busy && !!this.user.trim() && !!this.password)
        .onClick(() => { this.login(); })
      if (this.registration) {
        Button('注册').enabled(!this.busy && !!this.user.trim() && this.password.length >= 8)
          .onClick(() => { this.login(true); })
      }
    }.width('100%').constraintSize({ maxWidth: 480 }).padding(24)
  }

  @Builder
  chat() {
    Row({ space: 10 }) {
      Button('新对话').enabled(!this.running && !this.busy).onClick(() => {
        this.conversation = '';
        this.lines = [];
        this.clearAttachment();
        this.error = '';
      })
      Button(this.reasoning ? '思考已开启' : '开启思考').enabled(!this.running)
        .onClick(() => this.reasoning = !this.reasoning)
    }.width('100%')
    Scroll() {
      Column({ space: 14 }) {
        ForEach(this.lines, (line: ChatLine, index: number) => {
          Column({ space: 8 }) {
            Text(line.role === 'user' ? '你' : 'AIHub').fontWeight(FontWeight.Medium)
            if (line.reasoning) {
              Button(this.expanded ? '收起思考' : '展开思考', { type: ButtonType.Normal })
                .onClick(() => this.expanded = !this.expanded)
              if (this.expanded) {
                Text(line.reasoning).fontColor('#475569')
              }
            }
            Text(line.text || (this.running && index === this.lines.length - 1 ? '正在回答…' : ''))
              .copyOption(CopyOptions.LocalDevice).fontSize(16)
          }.alignItems(HorizontalAlign.Start).width('100%').padding(14)
            .borderRadius(14).backgroundColor(line.role === 'user' ? '#E5ECFF' : '#FFFFFF')
        }, (line: ChatLine, index: number) => index + ':' + line.text + ':' + line.reasoning)
      }.width('100%')
    }.layoutWeight(1).width('100%').align(Alignment.Top)
    if (this.attachment) {
      Column({ space: 6 }) {
        Text(this.attachment.name + ' · ' + this.attachmentStatus).width('100%')
        if (this.showAttachment) {
          Scroll() {
            Column() {
              if (this.attachment.photo) {
                Image(this.attachment.uri).height(120).width('100%').objectFit(ImageFit.Contain)
              }
              Text(this.attachmentText).copyOption(CopyOptions.LocalDevice)
            }
          }.height(150).width('100%')
        }
        Row({ space: 8 }) {
          if (this.attachmentText || this.attachment.photo) {
            Button(this.showAttachment ? '收起预览' : '预览').onClick(() => {
              this.showAttachment = !this.showAttachment;
            })
          }
          if (this.attachmentStatus === '添加失败') {
            Button('重试').enabled(!this.busy).onClick(() => { this.attach('retry'); })
          }
          Button('移除').enabled(!this.busy).onClick(() => this.clearAttachment())
        }
      }.width('100%')
    }
    if (!this.running) {
      Row({ space: 8 }) {
        Button('照片').enabled(!this.busy).onClick(() => { this.attach('photo'); })
        Button('文件').enabled(!this.busy).onClick(() => { this.attach('file'); })
      }.width('100%')
    }
    Row({ space: 10 }) {
      TextArea({ text: this.draft, placeholder: '输入消息' }).layoutWeight(1).height(70)
        .onChange(value => this.draft = value)
      if (this.running) {
        Button('停止').enabled(!!this.assistant && !this.stopping).onClick(() => { this.stop(); })
      } else {
        Button('发送').enabled(!this.busy && (!!this.draft.trim() || !!this.attachmentText) &&
          (!this.attachment || !!this.attachmentText)).onClick(() => { this.send(); })
      }
    }.width('100%')
  }

  @Builder
  resumeDetail() {
    Scroll() {
      Column({ space: 14 }) {
        Text(this.resume?.title ?? '').fontSize(20).fontWeight(FontWeight.Bold)
        TextArea({ text: this.market, placeholder: '目标市场（可选）' }).height(76)
          .maxLength(2000).onChange(value => this.market = value)
        Button(this.busy ? '正在分析…' : '开始分析').enabled(!this.busy)
          .onClick(() => { if (this.resume) { this.openResume(this.resume.id, true); } })
        if (this.resume?.analysis) {
          if (this.resume?.analysis.score !== undefined) {
            Text('评分 ' + this.resume?.analysis.score).fontWeight(FontWeight.Bold)
          }
          Text(this.resume?.analysis.summary).copyOption(CopyOptions.LocalDevice)
          if (this.resume?.analysis.strengths?.length) {
            Text('优势').fontWeight(FontWeight.Bold)
            Text(this.resume?.analysis.strengths.join('\n'))
          }
          if (this.resume?.analysis.weaknesses?.length) {
            Text('改进方向').fontWeight(FontWeight.Bold)
            Text(this.resume?.analysis.weaknesses.join('\n'))
          }
          ForEach(this.resume?.analysis.suggestions ?? [], (suggestion: ResumeSuggestion) => {
            Column({ space: 6 }) {
              Text(suggestion.title).fontWeight(FontWeight.Bold)
              Text(suggestion.detail ?? '')
              if (suggestion.example) { Text(suggestion.example) }
            }.width('100%').alignItems(HorizontalAlign.Start)
          }, (suggestion: ResumeSuggestion) => suggestion.id)
        }
        if (this.resume?.rawText) {
          Text('简历原文').fontWeight(FontWeight.Bold)
          Text(this.resume?.rawText).copyOption(CopyOptions.LocalDevice)
        }
      }.alignItems(HorizontalAlign.Start).padding(16).width('100%')
        .backgroundColor('#FFFFFF').borderRadius(14)
    }.width('100%').layoutWeight(1).align(Alignment.Top)
  }

  @Builder
  navigation() {
    Scroll() {
      Row({ space: 8 }) {
        Button('对话').onClick(() => this.panel = '对话')
        Button('历史').onClick(() => { this.load('历史', '/api/conversations'); })
        Button('照片识别').onClick(() => {
          this.error = '';
          this.notice = '';
          this.panel = '照片识别';
        })
        Button('技能').onClick(() => { this.load('技能', '/api/skills'); })
        Button('知识库').onClick(() => { this.load('知识库', '/api/knowledge-bases'); })
        Button('学习档案').onClick(() => { this.load('学习档案', '/api/children'); })
        Button('简历').onClick(() => { this.load('简历', '/api/resumes'); })
        Button('退出').onClick(() => { this.logout().catch(() => {}); })
      }.enabled(!this.running && !this.busy)
    }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).width('100%')
  }

  build() {
    Column({ space: 12 }) {
      if (!this.account) {
        Blank()
        this.loginForm()
        Blank()
      } else {
        Text(this.panel).fontSize(24).fontWeight(FontWeight.Bold).width('100%')
        this.navigation()
        if (this.panel === '对话') {
          this.chat()
        } else if (this.panel === '照片识别') {
          this.ocrPanel()
        } else if (this.panel === '解锁学习档案') {
          Text('请输入 ' + (this.lockedChild?.name ?? '') + ' 的 PIN')
          TextInput({ text: this.pin, placeholder: 'PIN' }).type(InputType.NUMBER_PASSWORD)
            .maxLength(12).onChange(value => this.pin = value)
          Button('解锁').enabled(!this.busy && !!this.pin).onClick(() => { this.unlock(); })
          Blank()
        } else if (this.panel === '学习空间') {
          Column() {
            StudyWorkspace({ api: this.api, childId: this.childId })
          }.layoutWeight(1).width('100%')
        } else if (this.panel === '简历分析' && this.resume) {
          this.resumeDetail()
        } else if (this.busy) {
          LoadingProgress().width(48).height(48)
          Blank()
        } else {
          if (this.panel === '知识库' && this.kbUploadId) {
            Row({ space: 8 }) {
              Button('上传文件').onClick(() => { this.uploadKnowledge('file'); })
              Button('上传图片').onClick(() => { this.uploadKnowledge('photo'); })
            }.width('100%')
          }
          List({ space: 10 }) {
            if (!this.items.length) {
              ListItem() { Text('暂无数据').padding(16) }
            }
            ForEach(this.items, (item: HubItem) => {
              ListItem() {
                Column({ space: 6 }) {
                  Text(item.title || item.name || '未命名').fontWeight(FontWeight.Medium)
                  if (this.panel === '技能' || this.panel === '知识库') {
                    Text((this.panel === '技能' ? this.skills : this.bases).includes(item.id)
                      ? '已选入对话' : '点按加入对话').fontColor('#425EA5')
                  }
                  if (item.last_message) {
                    Text(item.last_message).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
                  }
                }.alignItems(HorizontalAlign.Start).width('100%').padding(16)
                  .backgroundColor('#FFFFFF').borderRadius(12)
              }.onClick(() => {
                if (this.panel === '历史') {
                  this.open(item.id);
                } else if (this.panel === '简历') {
                  this.openResume(item.id);
                } else if (this.panel === '学习档案') {
                  if (item.hasPin) {
                    this.lockedChild = item;
                    this.pin = '';
                    this.panel = '解锁学习档案';
                  } else {
                    this.childId = item.id;
                    this.panel = '学习空间';
                  }
                } else if (this.panel === '技能') {
                  this.skills = this.skills.includes(item.id) ? this.skills.filter(id => id !== item.id)
                    : [...this.skills, item.id];
                } else if (this.panel === '知识库') {
                  this.kbUploadId = item.id;
                  this.bases = this.bases.includes(item.id) ? this.bases.filter(id => id !== item.id)
                    : [...this.bases, item.id];
                }
              })
            }, (item: HubItem) => item.id)
          }.width('100%').layoutWeight(1)
        }
      }
      if (this.error || this.notice) {
        Text(this.error || this.notice).fontColor('#A22636').width('100%').padding(8)
      }
    }.width('100%').height('100%').padding(16).backgroundColor('#F5F7FC')
  }
}
