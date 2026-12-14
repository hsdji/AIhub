import { StudySpeech } from './StudySpeech';
import { http } from '@kit.NetworkKit';
import { HubApi, StudyPractice, StudyQuestion, StudySubject, BankQuestion, PracticeDocument, PracticeLibrary, PracticeUnit } from './HubApi';
import { PhotoTutor } from './PhotoTutor';

interface ReportKpis {
  practices?: number;
  practiceAnswered?: number;
  practiceAccuracy?: number;
  mistakesOpen?: number;
  mistakesResolved?: number;
}
interface ReportSubject {
  subject: string;
  mastered?: number;
  total?: number;
  avgMastery?: number;
}
interface StudyReport {
  kpis?: ReportKpis;
  units?: ReportSubject[];
  advice?: string[];
  hasData?: boolean;
}
interface StudyMistake {
  id: string;
  subject?: string;
  question: string;
  wrongCount?: number;
  correctionCorrect?: number;
  correctionTarget?: number;
  resolved?: boolean;
}
interface StudyMistakes { items: StudyMistake[] }
interface PracticeBrief {
  id: string;
  title?: string;
  subject?: string;
  finished?: boolean;
}
interface PracticeList { items: PracticeBrief[] }
interface BankPage { items: BankQuestion[]; nextBefore?: number }
interface Center { subjects: StudySubject[]; options: CenterOptions }
interface CenterOptions { scopes: ScopeOption[]; types: TypeOption[] }
interface ScopeOption { value: string; label: string }
interface TypeOption { value: string; label: string; default: boolean }
interface PracticeSource { documentId: string; page?: number; unitId?: string }
interface GenerateRequest {
  sources?: PracticeSource[];
  subject: string;
  scope: string;
  count: number;
  types: string[];
  knowledge?: string;
}
interface AnswerRequest { index: number; answer: string }
interface QuestionIndex { index: number }
interface GradeRequest { index: number; correct: boolean }
interface SelectionRequest { questionIds: string[] }
interface DrawRequest { mode: string; count: number }
interface Result { correct?: boolean; answer?: string; explain?: string; pending?: boolean }

@Component
export struct StudyWorkspace {
  api: HubApi = new HubApi();
  childId: string = '';
  @State private panel: string = '今日练习';
  @State private subject: string = '';
  @State private reportSubject: string = '';
  @State private report: StudyReport | undefined = undefined;
  @State private subjects: StudySubject[] = [];
  @State private scopes: ScopeOption[] = [];
  @State private choices: TypeOption[] = [];
  @State private types: string[] = [];
  @State private scope: string = 'now';
  @State private count: string = '20';
  @State private sources: PracticeSource[] = [];
  @State private openDocument: PracticeDocument | undefined = undefined;
  @State private focus: string = '';
  @State private history: PracticeBrief[] = [];
  @State private bank: BankQuestion[] = [];
  @State private cursor: number = 0;
  @State private mistakes: StudyMistake[] = [];
  @State private picked: string[] = [];
  @State private partialPractice: StudyPractice | undefined = undefined;
  @State private customCount: boolean = false;
  @State private practice: StudyPractice | undefined = undefined;
  @State private index: number = 0;
  @State private response: string = '';
  @State private multi: string[] = [];
  @State private pairs: string[] = [];
  @State private leftIndex: number = 0;
  @State private feedback: Result | undefined = undefined;
  @State private skipped: boolean = false;
  @State private explained: boolean = false;
  @State private busy: boolean = false;
  @State private notice: string = '';
  @State private error: string = '';

  private speech = new StudySpeech();

  aboutToDisappear(): void {
    this.speech.close();
  }

  aboutToAppear(): void {
    this.act(async () => {
      const center = await this.api.request<Center>(this.path() + '/practice-center');
      this.subjects = center.subjects;
      this.subject = this.subjects[0]?.name ?? '';
      this.scopes = center.options.scopes ?? [];
      this.choices = center.options.types ?? [];
      this.types = this.choices.filter(type => type.default).map(type => type.value);
      await this.loadHistory();
    });
  }

  private path(): string {
    return '/api/children/' + encodeURIComponent(this.childId);
  }

  private bankPath(): string {
    return this.path() + '/question-bank/' + encodeURIComponent(this.subject);
  }

  private practicePath(): string {
    return this.path() + '/practices/' + encodeURIComponent(this.practice?.id ?? '');
  }

  private async act(action: () => Promise<void>): Promise<void> {
    if (this.busy) { return; }
    this.busy = true;
    this.error = '';
    try {
      await action();
    } catch (error) {
      this.error = (error as Error).message;
    } finally {
      this.busy = false;
    }
  }

  private async loadHistory(): Promise<void> {
    this.history = this.subject ? (await this.api.request<PracticeList>(
      this.path() + '/practices?subject=' + encodeURIComponent(this.subject))).items : [];
  }

  private async loadBank(append: boolean): Promise<void> {
    const query = append && this.cursor ? '?before=' + this.cursor : '';
    const page = await this.api.request<BankPage>(this.bankPath() + '/questions' + query);
    this.bank = append ? [...this.bank, ...page.items] : page.items;
    this.cursor = page.nextBefore ?? 0;
  }

  private changeSubject(subject: string): void {
    this.act(async () => {
      this.subject = subject;
      this.sources = [];
      this.partialPractice = undefined;
      this.openDocument = undefined;
      this.history = [];
      this.bank = [];
      this.picked = [];
      this.notice = '';
      this.cursor = 0;
      if (this.panel === '题库') {
        await this.loadBank(false);
      } else if (this.panel === '错题本') {
        await this.loadMistakes();
      } else {
        await this.loadHistory();
      }
    });
  }

  private resetAnswer(): void {
    this.speech.stop();
    this.response = '';
    this.multi = [];
    this.pairs = [];
    this.leftIndex = 0;
    this.feedback = undefined;
    this.skipped = false;
    this.explained = false;
  }

  private openPractice(practice: StudyPractice): void {
    this.practice = practice;
    const next = practice.questions.findIndex(question => !question.status &&
      question.type === 'short' && !!question.userAnswer);
    const unanswered = practice.questions.findIndex(question => (!question.status || question.status === 'unanswered') && !question.userAnswer);
    this.index = unanswered >= 0 ? unanswered : (next >= 0 ? next : practice.questions.length);
    this.resetAnswer();
    if (next >= 0 && this.index === next) {
      const question = practice.questions[next];
      this.response = question.userAnswer ?? '';
      this.feedback = { pending: true, answer: question.answer, explain: question.explain };
    }
  }

  private generate(): void {
    this.getUIContext().getFocusController().clearFocus();
    this.act(async () => {
      this.partialPractice = undefined;
      this.notice = '';
      if (this.scope === 'special' && !this.sources.length && !this.focus.trim()) {
        throw new Error('请选择资料或补充要练习的知识点');
      }
      const count = Number(this.count);
      if (!Number.isInteger(count) || count < 1 || count > 60) {
        throw new Error('题量请输入 1 至 60 的整数');
      }
      const request: GenerateRequest = {
        subject: this.subject, scope: this.scope, count: count, types: this.types,
        sources: this.scope === 'special' ? this.sources : undefined,
        knowledge: this.scope === 'special' ? this.focus.trim() : undefined
      };
      try {
        const result = await this.api.request<StudyPractice>(this.path() + '/practices/generate',
          http.RequestMethod.POST, request);
        const requested = result.requestedTotal ?? count;
        if (result.total < requested) {
          this.partialPractice = result;
          this.notice = '已生成 ' + result.total + ' / ' + requested + ' 题，已保存到待完成练习';
          await this.loadHistory().catch(() => {});
        } else {
          this.openPractice(result);
        }
      } catch (error) {
        await this.loadHistory().catch(() => {});
        throw new Error((error as Error).message);
      }
    });
  }

  private draw(mode: string): void {
    this.act(async () => {
      if (mode === 'selected') {
        const request: SelectionRequest = { questionIds: this.picked };
        this.openPractice(await this.api.request<StudyPractice>(this.bankPath() + '/draw-selected',
          http.RequestMethod.POST, request));
      } else {
        const request: DrawRequest = { mode: mode, count: Math.min(60, Math.max(1, Number(this.count) || 20)) };
        this.openPractice(await this.api.request<StudyPractice>(this.bankPath() + '/draw',
          http.RequestMethod.POST, request));
      }
    });
  }

  private submit(question: StudyQuestion, skip: boolean): void {
    this.getUIContext().getFocusController().clearFocus();
    this.act(async () => {
      if (skip) {
        const body: QuestionIndex = { index: this.index };
        this.feedback = await this.api.request<Result>(this.practicePath() + '/skip', http.RequestMethod.POST, body);
        this.skipped = true;
        return;
      }
      let text = this.response.trim();
      if (question.type === 'multi') {
        text = this.multi.join('，');
      } else if (question.type === 'match') {
        text = (question.left ?? []).map((label, index) => label + '—' + this.pairs[index]).join('，');
      }
      const body: AnswerRequest = { index: this.index, answer: text };
      this.feedback = await this.api.request<Result>(this.practicePath() + '/answer', http.RequestMethod.POST, body);
    });
  }

  private grade(correct: boolean): void {
    this.act(async () => {
      const body: GradeRequest = { index: this.index, correct: correct };
      this.feedback = await this.api.request<Result>(this.practicePath() + '/grade', http.RequestMethod.POST, body);
    });
  }

  private finish(): void {
    this.act(async () => {
      await this.api.request(this.practicePath() + '/finish', http.RequestMethod.POST);
      this.practice = await this.api.request<StudyPractice>(this.practicePath());
      this.index = this.practice.questions.length;
      this.resetAnswer();
    });
  }

  private selectPair(label: string): void {
    const pairs = [...this.pairs];
    const used = pairs.indexOf(label);
    if (used >= 0) { pairs[used] = ''; }
    pairs[this.leftIndex] = label;
    this.pairs = pairs;
    const next = pairs.findIndex(value => !value);
    this.leftIndex = next >= 0 ? next : Math.min(this.leftIndex + 1,
      (this.practice?.questions[this.index]?.left?.length ?? 1) - 1);
  }

  private canSubmit(question: StudyQuestion): boolean {
    if (question.type === 'match') {
      return (question.left ?? []).every((_label, index) => !!this.pairs[index]) && !!question.left?.length;
    }
    return question.type === 'multi' ? this.multi.length > 0 : !!this.response.trim();
  }

  @Builder
  answerCard(question: StudyQuestion) {
    Column({ space: 12 }) {
      Text(question.q).fontSize(23).width('100%')
      Button('听题').onClick(() => {
        this.speech.speak(question.q, message => { this.error = message; });
      })
      if (question.type === 'match') {
        Row({ space: 12 }) {
          Column({ space: 8 }) {
            ForEach(question.left ?? [], (label: string, index: number) => {
              Button(label + (this.pairs[index] ? ' → ' + this.pairs[index] : ''))
                .backgroundColor(index === this.leftIndex ? '#345BD2' : '#556582')
                .enabled(!this.feedback && !this.busy).onClick(() => this.leftIndex = index)
            }, (label: string, index: number) => index + ':' + label)
          }.layoutWeight(1)
          Column({ space: 8 }) {
            ForEach(question.right ?? [], (label: string) => {
              Button(label).enabled(!this.feedback && !this.busy).onClick(() => this.selectPair(label))
            })
          }.layoutWeight(1)
        }
      } else if (question.type === 'judge' || question.options?.length) {
        ForEach(question.type === 'judge' ? ['正确', '错误'] : (question.options ?? []),
          (option: string) => {
            Button(option).width('100%')
              .backgroundColor((this.response === option || this.multi.includes(option)) ? '#345BD2' : '#556582')
              .enabled(!this.feedback && !this.busy).onClick(() => {
                if (question.type === 'multi') {
                  this.multi = this.multi.includes(option) ? this.multi.filter(value => value !== option)
                    : [...this.multi, option];
                } else {
                  this.response = option;
                }
              })
          })
      } else {
        TextInput({ text: this.response, placeholder: '输入答案' }).maxLength(300)
          .enabled(!this.feedback && !this.busy).onChange(value => this.response = value)
      }
      if (this.feedback) {
        Text(this.skipped ? '已跳过' : (this.feedback.pending ? '等待家长判分'
          : (this.feedback.correct ? '答对了' : '再想一想')))
        Button(this.explained ? '收起 AI 讲解' : '展开 AI 讲解').onClick(() => this.explained = !this.explained)
        Text(this.explained ? ('答案：' + (this.feedback.answer ?? '') + '\n' +
          (this.feedback.explain ?? '')) : '答案：略').width('100%')
        if (this.explained && this.feedback.explain) {
        Button('听讲解').onClick(() => {
          this.speech.speak(this.feedback?.explain ?? '', message => { this.error = message; });
        })
      }
      if (this.feedback.pending) {
          Row({ space: 10 }) {
            Button('判为正确').enabled(!this.busy).onClick(() => this.grade(true))
            Button('判为错误').enabled(!this.busy).onClick(() => this.grade(false))
          }
        } else {
          Button('下一题').enabled(!this.busy).onClick(() => {
            if (this.index + 1 >= (this.practice?.questions.length ?? 0)) {
              this.finish();
            } else {
              this.index += 1;
              this.resetAnswer();
            }
          })
        }
      } else {
        Row({ space: 10 }) {
          Button('提交答案').enabled(!this.busy && this.canSubmit(question)).onClick(() => this.submit(question, false))
          Button('先跳过').enabled(!this.busy).onClick(() => this.submit(question, true))
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(16).backgroundColor('#FFFFFF').borderRadius(14)
  }

  @Builder
  exercise() {
    Column({ space: 10 }) {
      Text(this.practice?.title || this.subject).fontSize(20).fontWeight(FontWeight.Bold)
      if (this.practice?.questions[this.index] && !this.practice?.finished) {
        Text('第 ' + (this.index + 1) + ' / ' + this.practice.questions.length + ' 题')
        this.answerCard(this.practice.questions[this.index])
      } else {
        Text('答对 ' + (this.practice?.correct ?? 0) + ' / ' + (this.practice?.total ?? 0))
      }
      Row({ space: 8 }) {
        Button('返回练习').enabled(!this.busy).onClick(() => {
          this.practice = undefined;
          this.act(async () => {
            if (this.panel === '错题本') { await this.loadMistakes(); }
            else { await this.loadHistory(); }
          });
        })
        if (!this.practice?.finished) {
          Button('交卷').enabled(!this.busy).onClick(() => this.finish())
        }
      }
    }.width('100%')
  }

  private sourceSelected(id: string, page?: number, unitId?: string): boolean {
    return this.sources.some(entry => entry.documentId === id && entry.page === page && entry.unitId === unitId);
  }

  @Builder
  sourceOption(id: string, label: string, page?: number, unitId?: string) {
    Button(label).backgroundColor(this.sourceSelected(id, page, unitId) ? '#345BD2' : '#556582')
      .onClick(() => {
        if (this.sourceSelected(id, page, unitId)) {
          this.sources = this.sources.filter(entry => entry.documentId !== id || entry.page !== page || entry.unitId !== unitId);
        } else if (this.sources.length < 12) {
          const entry: PracticeSource = { documentId: id, page: page, unitId: unitId };
          this.sources = [...this.sources, entry];
        } else {
          this.error = '最多选择 12 项资料';
        }
      })
  }

  @Builder
  settings() {
    Column({ space: 10 }) {
      Scroll() {
        Row({ space: 8 }) {
          ForEach(this.scopes, (option: ScopeOption) => {
            Button(option.label).backgroundColor(this.scope === option.value ? '#345BD2' : '#556582')
              .onClick(() => this.scope = option.value)
          }, (option: ScopeOption) => option.value)
        }
      }.scrollable(ScrollDirection.Horizontal).width('100%').scrollBar(BarState.Off)
      if (this.scope === 'special') {
        Text('专项练习 · ' + this.subject).fontSize(20).fontWeight(FontWeight.Bold)
        Text('练习范围').fontWeight(FontWeight.Bold)
        ForEach(this.subjects.find(entry => entry.name === this.subject)?.libraries ?? [],
          (library: PracticeLibrary) => {
            Column({ space: 8 }) {
              Text(library.name).fontWeight(FontWeight.Bold)
              if (!library.documents.length) { Text('暂无可出题的资料') }
              ForEach(library.documents, (doc: PracticeDocument) => {
                if (doc.pages.length || doc.units?.length) {
                  Button(doc.title + ' ›').onClick(() => this.openDocument = doc)
                  if (this.selectedSourceLabels(doc)) {
                    Text(this.selectedSourceLabels(doc)).fontColor('#475569')
                  }
                } else {
                  this.sourceOption(doc.id, doc.title)
                }
              }, (doc: PracticeDocument) => doc.id)
            }.width('100%').alignItems(HorizontalAlign.Start)
          }, (library: PracticeLibrary) => library.id)
        TextInput({ text: this.focus, placeholder: '补充知识点（可选）' }).onChange(value => this.focus = value)
      }
      Scroll() {
        Row({ space: 8 }) {
          ForEach(this.choices, (type: TypeOption) => {
            Button(type.label).backgroundColor(this.types.includes(type.value) ? '#345BD2' : '#556582')
              .onClick(() => {
                this.types = this.types.includes(type.value) ? this.types.filter(value => value !== type.value)
                  : [...this.types, type.value];
              })
          }, (type: TypeOption) => type.value)
        }
      }.scrollable(ScrollDirection.Horizontal).width('100%').scrollBar(BarState.Off)
      if (this.scope === 'special') {
        Row({ space: 6 }) {
          ForEach(['5', '10', '20'], (count: string) => {
            Button(count + ' 题').backgroundColor(!this.customCount && this.count === count ? '#345BD2' : '#556582')
              .onClick(() => { this.count = count; this.customCount = false; })
          })
          Button('自定义').onClick(() => this.customCount = true)
        }
        Text('已选 ' + new Set(this.sources.map(source => source.documentId)).size +
          ' 份资料 · ' + this.sources.length + ' 个范围').fontColor('#475569')
      }
      if (this.scope !== 'special' || this.customCount) {
        TextInput({ text: this.count, placeholder: '题量' }).type(InputType.Number)
          .maxLength(2).onChange(value => this.count = value)
      }
      if (this.partialPractice) {
        Button('先做这 ' + this.partialPractice.total + ' 题').enabled(!this.busy)
          .onClick(() => {
            if (this.partialPractice) { this.openPractice(this.partialPractice); }
          })
      }
      Button(this.busy ? '正在出题…' : (this.scope === 'special' ? '开始出题' : '出题'))
        .enabled(!this.busy && !!this.subject && !!this.types.length)
        .onClick(() => this.generate())
    }.width('100%')
    if (this.history.some(item => item.finished !== true)) {
      Text('待完成练习').fontWeight(FontWeight.Bold).width('100%')
      Scroll() {
        Row({ space: 10 }) {
          ForEach(this.history.filter(item => item.finished !== true), (item: PracticeBrief) => {
            Button(item.title || this.subject).enabled(!this.busy).onClick(() => {
              this.act(async () => {
                this.openPractice(await this.api.request<StudyPractice>(
                  this.path() + '/practices/' + encodeURIComponent(item.id)));
              });
            })
          }, (item: PracticeBrief) => item.id)
        }
      }.scrollable(ScrollDirection.Horizontal).width('100%').scrollBar(BarState.Off)
    }
  }

  private async loadMistakes(): Promise<void> {
    this.mistakes = [];
    const result = await this.api.request<StudyMistakes>(this.path() + '/mistakes');
    this.mistakes = result.items.filter(item => item.subject === this.subject);
  }

  @Builder
  mistakesContent() {
    Button('开始订正').enabled(!this.busy && this.mistakes.some(item => item.resolved !== true))
      .onClick(() => {
        this.scope = 'mistake';
        this.generate();
      })
    if (!this.mistakes.length && !this.busy) {
      Text('当前学科暂无错题')
    }
    ForEach(this.mistakes, (item: StudyMistake) => {
      Column({ space: 6 }) {
        Text(item.question).width('100%')
        Text(item.resolved ? '已订正' : '订正 ' + (item.correctionCorrect ?? 0) + '/' + (item.correctionTarget ?? 2))
        Text('答错 ' + (item.wrongCount ?? 0) + ' 次').fontColor('#475569')
      }.alignItems(HorizontalAlign.Start).width('100%').padding(12).backgroundColor('#FFFFFF')
    }, (item: StudyMistake) => item.id)
  }

  private loadReport(subject: string): void {
    this.act(async () => {
      this.reportSubject = subject;
      this.report = undefined;
      const filter = subject ? '&subject=' + encodeURIComponent(subject) : '';
      this.report = await this.api.request<StudyReport>(this.path() + '/report?days=7' + filter);
    });
  }

  @Builder
  reportContent() {
    Scroll() {
      Row({ space: 8 }) {
        Button('整体').enabled(!this.busy).backgroundColor(this.reportSubject ? '#556582' : '#345BD2')
          .onClick(() => this.loadReport(''))
        ForEach(this.subjects, (subject: StudySubject) => {
          Button(subject.name).enabled(!this.busy)
            .backgroundColor(this.reportSubject === subject.name ? '#345BD2' : '#556582')
            .onClick(() => this.loadReport(subject.name))
        }, (subject: StudySubject) => subject.name)
      }
    }.scrollable(ScrollDirection.Horizontal).width('100%').scrollBar(BarState.Off)
    if (this.report?.kpis) {
      Column({ space: 10 }) {
        Text('最近 7 天').fontSize(19).fontWeight(FontWeight.Bold)
        Text('完成练习 ' + (this.report.kpis.practices ?? 0) + ' 组')
        Text('已答 ' + (this.report.kpis.practiceAnswered ?? 0) + ' 题')
        Text('正确率 ' + (this.report.kpis.practiceAccuracy ?? 0) + '%')
        Text('待订正 ' + (this.report.kpis.mistakesOpen ?? 0) + ' 题 · 已订正 ' +
          (this.report.kpis.mistakesResolved ?? 0) + ' 题')
        ForEach(this.report.units ?? [], (entry: ReportSubject) => {
          Text(entry.subject + ' · 已掌握 ' + (entry.mastered ?? 0) + ' / ' + (entry.total ?? 0))
        }, (entry: ReportSubject) => entry.subject)
        ForEach(this.report.advice ?? [], (entry: string) => { Text(entry) })
      }.width('100%').padding(16).alignItems(HorizontalAlign.Start).backgroundColor('#FFFFFF')
    } else if (!this.busy) {
      Text('暂无学习记录')
    }
  }

  @Builder
  bankContent() {
    Column({ space: 10 }) {
      Scroll() {
        Row({ space: 8 }) {
          Button('扩充题库').enabled(!this.busy && !!this.subject).onClick(() => {
            this.act(async () => {
              await this.api.request(this.bankPath() + '/expand', http.RequestMethod.POST);
              this.notice = '已提交题库扩充';
              await this.loadBank(false);
            });
          })
          Button('抽题练习').enabled(!this.busy && !!this.subject).onClick(() => this.draw('practice'))
          Button('生成试卷').enabled(!this.busy && !!this.subject).onClick(() => this.draw('exam'))
          Button('待复习').enabled(!this.busy && !!this.subject).onClick(() => this.draw('review'))
        }
      }.scrollable(ScrollDirection.Horizontal).width('100%').scrollBar(BarState.Off)
      Button('练习所选（' + this.picked.length + '）')
        .enabled(!this.busy && this.picked.length > 0).onClick(() => this.draw('selected'))
      ForEach(this.bank, (question: BankQuestion) => {
        Row({ space: 10 }) {
          Checkbox().select(this.picked.includes(question.id)).enabled(!this.busy)
            .onChange(checked => {
              this.picked = checked ? [...this.picked, question.id] : this.picked.filter(id => id !== question.id);
            })
          Column({ space: 4 }) {
            Text(question.q).width('100%')
            if (question.knowledge) { Text(question.knowledge).fontColor('#475569') }
          }.alignItems(HorizontalAlign.Start).layoutWeight(1)
        }.width('100%').padding(10).backgroundColor('#FFFFFF')
      }, (question: BankQuestion) => question.id)
      if (this.cursor) {
        Button('加载更多').enabled(!this.busy).onClick(() => {
          this.act(async () => { await this.loadBank(true); });
        })
      }
    }
  }

  private selectedSourceLabels(doc: PracticeDocument): string {
    const units = (doc.units ?? []).filter(unit => this.sourceSelected(doc.id, undefined, unit.id))
      .map(unit => unit.name);
    const pages = doc.pages.filter(page => this.sourceSelected(doc.id, page))
      .map(page => '第 ' + page + ' 页');
    return [...units, ...pages].join('、');
  }

  @Builder
  sourcePage() {
    Button('完成并返回').onClick(() => this.openDocument = undefined)
    Scroll() {
      Column({ space: 12 }) {
        Text(this.openDocument?.title ?? '').fontSize(20).fontWeight(FontWeight.Bold)
        if (this.openDocument?.units?.length) {
          Text('单元').fontWeight(FontWeight.Bold)
          ForEach(this.openDocument.units, (unit: PracticeUnit) => {
            this.sourceOption(this.openDocument?.id ?? '', unit.name, undefined, unit.id)
          }, (unit: PracticeUnit) => unit.id)
        }
        if (this.openDocument?.pages.length) {
          Text('已标注页面').fontWeight(FontWeight.Bold)
          ForEach(this.openDocument.pages, (page: number) => {
            this.sourceOption(this.openDocument?.id ?? '', '第 ' + page + ' 页', page)
          })
        }
        if (this.error) { Text(this.error).fontColor('#A22636') }
      }.width('100%').alignItems(HorizontalAlign.Start)
    }.width('100%').layoutWeight(1).align(Alignment.Top)
  }

  build() {
    Column({ space: 12 }) {
      if (this.openDocument) {
        this.sourcePage()
      } else {
      if (!this.practice) {
        Scroll() {
        Row({ space: 6 }) {
          Button('今日练习').enabled(!this.busy).onClick(() => {
            this.panel = '今日练习';
            this.act(async () => { await this.loadHistory(); });
          })
          Button('题库').enabled(!this.busy).onClick(() => {
            this.panel = '题库';
            if (this.subject) { this.act(async () => { await this.loadBank(false); }); }
          })
          Button('错题本').enabled(!this.busy).onClick(() => {
            this.panel = '错题本';
            this.act(async () => { await this.loadMistakes(); });
          })
          Button('学习看板').enabled(!this.busy).onClick(() => {
            this.panel = '学习看板';
            this.loadReport('');
          })
          Button('拍照问问题').enabled(!this.busy).onClick(() => this.panel = '拍照问问题')
        }
        }.scrollable(ScrollDirection.Horizontal).width('100%').scrollBar(BarState.Off)
        if (this.panel === '今日练习' || this.panel === '题库' || this.panel === '错题本') {
          Scroll() {
            Row({ space: 8 }) {
              ForEach(this.subjects, (entry: StudySubject) => {
                Button(entry.name).enabled(!this.busy).backgroundColor(this.subject === entry.name
                  ? '#345BD2' : '#556582').onClick(() => this.changeSubject(entry.name))
              }, (entry: StudySubject) => entry.name)
            }
          }.scrollable(ScrollDirection.Horizontal).width('100%').scrollBar(BarState.Off)
        }
      }
      if (this.panel === '拍照问问题' && !this.practice) {
        Column() { PhotoTutor({ api: this.api, childId: this.childId }) }.layoutWeight(1).width('100%')
      } else {
        Scroll() {
          Column({ space: 12 }) {
            if (this.practice) {
              this.exercise()
            } else if (this.panel === '题库') {
              this.bankContent()
            } else if (this.panel === '错题本') {
              this.mistakesContent()
            } else if (this.panel === '学习看板') {
              this.reportContent()
            } else if (this.subject) {
              this.settings()
            } else if (!this.busy) {
              Text('暂无学科')
            }
            if (this.error || this.notice) {
              Text(this.error || this.notice).fontColor(this.error ? '#A22636' : '#475569')
            }
          }.width('100%')
        }.width('100%').layoutWeight(1).align(Alignment.Top)
      }
      }
    }.height('100%').width('100%')
  }
}
