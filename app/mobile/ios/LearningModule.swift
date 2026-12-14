import SwiftUI
import UIKit

// MARK: - 宽松取值：服务端字段增减时原生页只降级，不崩溃

func hfStr(_ row: [String: Any], _ key: String) -> String {
  if let v = row[key] as? String { return v }
  if let v = row[key] as? NSNumber { return v.stringValue }
  return ""
}

func hfNum(_ row: [String: Any], _ key: String) -> Double {
  if let v = row[key] as? NSNumber { return v.doubleValue }
  if let v = row[key] as? String { return Double(v) ?? 0 }
  return 0
}

func hfInt(_ row: [String: Any], _ key: String) -> Int { Int(hfNum(row, key)) }

func hfBool(_ row: [String: Any], _ key: String) -> Bool {
  if let v = row[key] as? Bool { return v }
  if let v = row[key] as? NSNumber { return v.boolValue }
  return false
}

func hfList(_ row: [String: Any], _ key: String) -> [String] {
  ((row[key] as? [Any]) ?? []).map { ($0 as? String) ?? String(describing: $0) }
}

func hfRows(_ row: [String: Any], _ key: String) -> [[String: Any]] {
  (row[key] as? [[String: Any]]) ?? []
}

func hfDict(_ row: [String: Any], _ key: String) -> [String: Any] {
  (row[key] as? [String: Any]) ?? [:]
}

extension Array {
  subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}

/// 中文关键词必须转义，否则 URL(string:) 直接构造失败
func studyEncoded(_ value: String) -> String {
  var allowed = CharacterSet.urlQueryAllowed
  allowed.remove(charactersIn: "&=?+ /%#")
  return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
}

/// 相册图片压到 2400 边长写成 JPEG 临时文件，服务端的图片上限是 12MB
func studyJPEGFile(_ image: UIImage) -> URL? {
  let ratio = min(1, 2400 / max(image.size.width, image.size.height))
  let size = CGSize(width: image.size.width * ratio, height: image.size.height * ratio)
  guard
    let bytes = UIGraphicsImageRenderer(size: size).image(actions: { _ in
      image.draw(in: CGRect(origin: .zero, size: size))
    }).jpegData(compressionQuality: 0.88)
  else { return nil }
  let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".jpg")
  do {
    try bytes.write(to: url)
    return url
  } catch { return nil }
}

private let studySurface = Color(red: 0.09, green: 0.13, blue: 0.20)
private let studyAccent = Color(red: 0.48, green: 0.52, blue: 1)
private let studyLetters = Array("ABCDEFGH")

func studyTargetLabel(_ type: String) -> String {
  switch type {
    case "knowledge": return "知识库"
    case "document": return "资料"
    case "mistake": return "错题"
    case "practice": return "练习"
    case "question": return "题目"
    case "video": return "视频"
    case "extension": return "拓展"
    default: return "来源"
  }
}

/// 选项可能自带「A. 」「（B）」「C、」前缀，展示与判分都按纯正文处理
func studyOptionBody(_ option: String) -> String {
  let pattern = "^[ \u{3000}]*[（(]?[A-Ha-h][）).．、:： \u{3000}]*"
  return option.replacingOccurrences(of: pattern, with: "", options: .regularExpression)
    .trimmingCharacters(in: .whitespacesAndNewlines)
}

func studyOptionLabel(_ option: String, _ index: Int) -> String {
  let letter = index < studyLetters.count ? String(studyLetters[index]) : "\(index + 1)"
  return "\(letter). \(studyOptionBody(option))"
}

/// 「B」「A、C」→ 字母数组；其它内容返回 nil
func studyLetterList(_ value: String) -> [String]? {
  let parts = value.split(whereSeparator: { "、,，/;； \t".contains($0) }).map(String.init)
  guard !parts.isEmpty else { return nil }
  var letters: [String] = []
  for part in parts {
    let clean = part.trimmingCharacters(in: .whitespacesAndNewlines)
    guard clean.count == 1, let scalar = clean.first, "ABCDEFGHabcdefgh".contains(scalar) else {
      return nil
    }
    letters.append(clean.uppercased())
  }
  return letters
}

/// 参考答案带上选项正文，和 Web 端「A（A. 3/4）」的读法一致
func studyAnswerDisplay(answer: String, options: [String], type: String) -> String {
  guard !options.isEmpty, type == "choice" || type == "multi" || type == "judge" else { return answer }
  guard let letters = studyLetterList(answer) else { return answer }
  return letters.map { letter in
    guard let scalar = letter.first?.asciiValue, scalar >= 65, scalar <= 72 else { return letter }
    let index = Int(scalar - 65)
    guard index < options.count else { return letter }
    let body = studyOptionBody(options[index])
    return body.isEmpty ? letter : "\(letter). \(body)"
  }.joined(separator: "、")
}

func studyDuration(_ ms: Int) -> String {
  guard ms > 0 else { return "" }
  let total = ms / 1000
  if total >= 3600 {
    return String(format: "%d:%02d:%02d", total / 3600, (total % 3600) / 60, total % 60)
  }
  return String(format: "%d:%02d", total / 60, total % 60)
}

// MARK: - 数据模型（对齐 services/api 的 camelCase 输出）

struct StudyMistake: Identifiable, Hashable {
  let id: String
  let kbId: String
  let subject: String
  let topic: String
  let question: String
  let options: [String]
  let studentAnswer: String
  let answer: String
  let analysis: String
  let difficulty: Int
  let tags: [String]
  let wrongCount: Int
  let reviewCount: Int
  let mastery: Int
  let status: String
  let nextReviewAt: String
  let due: Bool
  let hasImage: Bool

  init(_ row: [String: Any]) {
    id = hfStr(row, "id")
    kbId = hfStr(row, "kbId")
    subject = hfStr(row, "subject")
    topic = hfStr(row, "topic")
    question = hfStr(row, "question")
    options = hfList(row, "options")
    studentAnswer = hfStr(row, "studentAnswer")
    answer = hfStr(row, "answer")
    analysis = hfStr(row, "analysis")
    difficulty = hfInt(row, "difficulty")
    tags = hfList(row, "tags")
    wrongCount = hfInt(row, "wrongCount")
    reviewCount = hfInt(row, "reviewCount")
    mastery = hfInt(row, "mastery")
    status = hfStr(row, "status")
    nextReviewAt = hfStr(row, "nextReviewAt")
    due = hfBool(row, "due")
    hasImage = hfBool(row, "hasImage")
  }

  var headline: String {
    if !topic.isEmpty { return topic }
    return subject.isEmpty ? "综合错题" : subject
  }

  var statusLabel: String {
    switch status {
      case "mastered": return "已掌握"
      case "reviewing": return "复习中"
      default: return "待复习"
    }
  }

  var firstLine: String {
    question.split(whereSeparator: { $0.isNewline }).first.map(String.init) ?? question
  }
}

struct StudyQuestion: Identifiable, Hashable {
  let id: String
  let idx: Int
  let type: String
  let stem: String
  let options: [String]
  let answer: String
  let analysis: String
  let knowledge: String
  let mistakeId: String
  let answered: String
  let isCorrect: Int

  init(_ row: [String: Any]) {
    id = hfStr(row, "id")
    idx = hfInt(row, "idx")
    type = hfStr(row, "type")
    stem = hfStr(row, "stem")
    options = hfList(row, "options")
    answer = hfStr(row, "answer")
    analysis = hfStr(row, "analysis")
    knowledge = hfStr(row, "knowledge")
    mistakeId = hfStr(row, "mistakeId")
    answered = hfStr(row, "answered")
    isCorrect = hfInt(row, "isCorrect")
  }

  var typeLabel: String {
    switch type {
      case "choice": return "单选"
      case "multi": return "多选"
      case "fill": return "填空"
      case "judge": return "判断"
      case "short": return "简答"
      default: return "题目"
    }
  }

  /// 判断题若模型没给选项，按「对 / 错」作答，服务端同样认这两种写法
  var choices: [String] {
    if !options.isEmpty { return options }
    return type == "judge" ? ["对", "错"] : []
  }

  var answerText: String { studyAnswerDisplay(answer: answer, options: options, type: type) }
}

struct StudySet: Identifiable, Hashable {
  let id: String
  let title: String
  let stage: String
  let focus: String
  let status: String
  let error: String
  let questionCount: Int
  let score: Int
  let correctCount: Int
  let answeredCount: Int
  let questions: [StudyQuestion]

  init(_ row: [String: Any]) {
    id = hfStr(row, "id")
    title = hfStr(row, "title")
    stage = hfStr(row, "stage")
    focus = hfStr(row, "focus")
    status = hfStr(row, "status")
    error = hfStr(row, "error")
    questionCount = hfInt(row, "questionCount")
    score = hfInt(row, "score")
    correctCount = hfInt(row, "correctCount")
    answeredCount = hfInt(row, "answeredCount")
    questions = hfRows(row, "questions").map(StudyQuestion.init)
  }

  var scoreLabel: String { score < 0 ? "未判分" : "\(score) 分" }
}

struct StudyNoteLink: Hashable {
  let targetType: String
  let targetId: String
  let label: String

  init(_ row: [String: Any]) {
    targetType = hfStr(row, "targetType")
    targetId = hfStr(row, "targetId")
    label = hfStr(row, "label")
  }

  var text: String {
    label.isEmpty ? studyTargetLabel(targetType) : "\(studyTargetLabel(targetType)) · \(label)"
  }
}

struct StudyNote: Identifiable, Hashable {
  let id: String
  let title: String
  let content: String
  let category: String
  let tags: [String]
  let source: String
  let starred: Bool
  let links: [StudyNoteLink]

  init(_ row: [String: Any]) {
    id = hfStr(row, "id")
    title = hfStr(row, "title")
    content = hfStr(row, "content")
    category = hfStr(row, "category")
    tags = hfList(row, "tags")
    source = hfStr(row, "source")
    starred = hfBool(row, "starred")
    links = hfRows(row, "links").map(StudyNoteLink.init)
  }

  var sourceLabel: String {
    if source.isEmpty || source == "manual" { return "手写" }
    return studyTargetLabel(source)
  }
}

struct StudySource: Hashable {
  let title: String
  let url: String
  let snippet: String

  init(_ row: [String: Any]) {
    title = hfStr(row, "title")
    url = hfStr(row, "url")
    snippet = hfStr(row, "snippet")
  }
}

struct StudyExtension: Identifiable, Hashable {
  let id: String
  let module: String
  let stage: String
  let title: String
  let summary: String
  let content: String
  let difficulty: Int
  let tags: [String]
  let sources: [StudySource]
  let noteId: String

  init(_ row: [String: Any]) {
    id = hfStr(row, "id")
    module = hfStr(row, "module")
    stage = hfStr(row, "stage")
    title = hfStr(row, "title")
    summary = hfStr(row, "summary")
    content = hfStr(row, "content")
    difficulty = hfInt(row, "difficulty")
    tags = hfList(row, "tags")
    sources = hfRows(row, "sources").map(StudySource.init)
    noteId = hfStr(row, "noteId")
  }
}

// MARK: - 通用小组件

struct StudyChips: View {
  let titles: [String]
  var counts: [Int] = []
  @Binding var selected: Int

  var body: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 8) {
        ForEach(titles.indices, id: \.self) { index in
          Button {
            selected = index
          } label: {
            HStack(spacing: 5) {
              Text(titles[index]).font(.footnote)
              if let count = counts[safe: index], count > 0 {
                Text("\(count)").font(.caption2).foregroundColor(.secondary)
              }
            }.padding(.horizontal, 11).padding(.vertical, 6)
              .background(selected == index ? studyAccent.opacity(0.3) : studySurface)
              .cornerRadius(14)
              .overlay(
                RoundedRectangle(cornerRadius: 14)
                  .stroke(selected == index ? studyAccent : Color.clear, lineWidth: 1)
              )
          }.buttonStyle(.plain)
        }
      }.padding(.vertical, 2)
    }
  }
}

struct StudyTile: View {
  let value: String
  let label: String
  var note = ""

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(value).font(.title3.bold())
      Text(label).font(.caption).foregroundColor(.secondary)
      if !note.isEmpty { Text(note).font(.caption2).foregroundColor(.secondary).lineLimit(2) }
    }.frame(maxWidth: .infinity, alignment: .leading).padding(10).background(studySurface)
      .cornerRadius(12)
  }
}

struct StudyTags: View {
  let items: [String]

  var body: some View {
    if !items.isEmpty {
      Text(items.joined(separator: " · ")).font(.caption).foregroundColor(.secondary)
    }
  }
}

/// iOS 15 没有 TextField(axis:)，多行输入要按系统版本退化
struct StudyField: View {
  var title = ""
  @Binding var text: String
  var grow = false
  var lines: ClosedRange<Int> = 2...6

  var body: some View {
    if grow {
      if #available(iOS 16.0, *) {
        TextField(title, text: $text, axis: .vertical).lineLimit(lines)
      } else {
        TextField(title, text: $text)
      }
    } else {
      TextField(title, text: $text)
    }
  }
}
/// 表单里的知识库多选：不套 NavigationView，直接 Menu 勾选
struct StudyKbMenu: View {
  @EnvironmentObject var m: HubModel
  @Binding var ids: [String]
  var limit = 6
  var multiple = true

  private var summary: String {
    if ids.isEmpty { return "不限" }
    return ids.map { id in m.bases.first(where: { $0.id == id })?.title ?? "已删除" }
      .joined(separator: "、")
  }

  var body: some View {
    Menu {
      Button("不限知识库") { ids = [] }
      ForEach(m.bases) { kb in
        Button {
          if multiple {
            if ids.contains(kb.id) { ids.removeAll { $0 == kb.id } } else if ids.count < limit {
              ids.append(kb.id)
            }
          } else {
            ids = [kb.id]
          }
        } label: {
          Text(ids.contains(kb.id) ? "✓ \(kb.title)" : kb.title)
        }
      }
      if m.bases.isEmpty { Text("请先在「知识库」页新建") }
    } label: {
      HStack {
        Text("知识库").foregroundColor(.secondary)
        Spacer()
        Text(summary).lineLimit(1)
      }
    }.onAppear {
      if m.bases.isEmpty { Task { await m.loadBases() } }
    }
  }
}

// MARK: - 学习首页（看板）

struct StudyHome: View {
  @EnvironmentObject var m: HubModel
  @State private var data: [String: Any] = [:]
  @State private var busy = false
  @State private var showAnalysis = false
  @State private var showPhoto = false
  @State private var showScan = false
  @State private var scanTip = ""
  @State private var showPracticeForm = false
  @State private var practiceFocus = ""
  @State private var openedSet: StudySet?
  @State private var showKids = false

  private var stats: [String: Any] { hfDict(data, "mistakes") }
  private var practice: [String: Any] { hfDict(data, "practice") }
  private var dueCount: Int { hfInt(stats, "due") }

  func reload() async {
    busy = true
    do { data = try await m.api.json("/api/learning/overview?days=30") } catch { m.failure(error) }
    busy = false
  }

  /// 拍照录题：OCR 后由服务端拆题入库，识别为空时返回 warning 而不是错误
  func scan(_ image: UIImage) {
    guard let url = studyJPEGFile(image) else {
      scanTip = "无法读取这张照片"
      return
    }
    busy = true
    Task {
      do {
        let data = try await m.api.upload(kb: nil, url: url, path: "/api/mistakes/scan")
        let warning = hfStr(data, "warning")
        // Swift 不允许在字符串插值里再嵌套双引号，取值先落到局部变量
        let made = hfRows(data, "items").count
        let merged = hfInt(data, "merged")
        let skipped = hfInt(data, "skipped")
        scanTip = warning.isEmpty
          ? "已拆出 \(made) 条 · 并入 \(merged) · 跳过 \(skipped)"
          : warning
        await reload()
      } catch { m.failure(error) }
      busy = false
    }
  }

  var body: some View {
    NavigationView {
      List {
        Section(header: Text("孩子学习"),
          footer: Text("进入孩子模式后，App 里没有返回家长界面的入口；要退出请上滑关掉 App，再重新打开。")) {
          Button {
            showKids = true
          } label: {
            HStack(spacing: 12) {
              ZStack {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                  .fill(Color(red: 1.00, green: 0.788, blue: 0.290))
                  .frame(width: 44, height: 44)
                Text("🧸").font(.system(size: 24))
              }
              VStack(alignment: .leading, spacing: 3) {
                Text("孩子模式 · 小学练习与讲题")
                  .font(.headline)
                Text("按孩子与学科：问作业 / 今日练习 / 错题 / 背诵听写")
                  .font(.caption).foregroundColor(.secondary)
              }
              Spacer()
              Image(systemName: "chevron.right").font(.caption).foregroundColor(.secondary)
            }
            .padding(.vertical, 6)
          }
        }
        Section("学习看板") {
          LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)],
            spacing: 8)
          {
            StudyTile(value: "\(hfInt(stats, "total"))", label: "错题总数",
              note: "已掌握 \(hfInt(stats, "mastered")) · 掌握率 \(hfInt(stats, "masteryRate"))%")
            StudyTile(value: dueCount > 0 ? "\(dueCount) 道" : "已清空", label: "今日复习",
              note: "按遗忘曲线排期")
            StudyTile(value: "\(hfInt(practice, "sets")) 套", label: "针对性练习",
              note: hfInt(practice, "avgScore") < 0 ? "还没有判分记录"
                : "平均分 \(hfInt(practice, "avgScore")) · \(hfInt(practice, "questions")) 题")
            StudyTile(value: "\(hfInt(hfDict(data, "notes"), "total"))", label: "学习笔记",
              note: "错题 / 练习 / 视频都可挂笔记")
            StudyTile(value: "\(hfRows(hfDict(data, "videos"), "categories").count) 类",
              label: "动画视频", note: "分类播放列表 · 推荐流")
            StudyTile(value: "\(hfRows(hfDict(data, "extensions"), "modules").filter { hfInt($0, "count") > 0 }.count) 个",
              label: "知识拓展", note: "奥数 / 思维 / 实验等竞赛线")
          }.listRowBackground(Color.clear).padding(.vertical, 2)
          NavigationLink {
            StudyReviewPage()
          } label: {
            Label(dueCount > 0 ? "今日复习 \(dueCount) 道到期错题" : "复习队列已清空",
              systemImage: "clock.badge.checkmark")
          }
        }
        Section("五大模块") {
          NavigationLink {
            MistakesPage()
          } label: {
            Label("错题本 · 记录错因与复习", systemImage: "book.closed")
          }
          NavigationLink {
            PracticePage()
          } label: {
            Label("针对性练习 · 按薄弱点出题", systemImage: "number.square")
          }
          NavigationLink {
            ExtensionsPage()
          } label: {
            Label("知识拓展 · 联网找竞赛题", systemImage: "globe.asia.australia")
          }
          NavigationLink {
            NotesPage()
          } label: {
            Label("笔记 · 分类与关联", systemImage: "note.text")
          }
          NavigationLink {
            VideoLibraryPage()
          } label: {
            Label("动画视频 · 播放列表", systemImage: "play.rectangle.on.rectangle")
          }
        }
        Section("下一步") {
          ForEach(Array(hfRows(data, "weakKnowledge").enumerated()), id: \.offset) { _, row in
            HStack {
              VStack(alignment: .leading, spacing: 3) {
                Text(hfStr(row, "knowledge")).font(.subheadline)
                Text("错 \(hfInt(row, "wrong")) / \(hfInt(row, "n")) 题")
                  .font(.caption).foregroundColor(.secondary)
              }
              Spacer()
              Button("出题") {
                practiceFocus = hfStr(row, "knowledge")
                showPracticeForm = true
              }.font(.caption)
            }
          }
          ForEach(Array(hfRows(stats, "subjects").enumerated()), id: \.offset) { _, row in
            HStack {
              Text(hfStr(row, "subject")).font(.subheadline)
              Spacer()
              Text("错 \(hfInt(row, "n")) 次").font(.caption).foregroundColor(.secondary)
            }
          }
          if hfRows(data, "weakKnowledge").isEmpty && hfRows(stats, "subjects").isEmpty {
            Text("还没有错题与练习记录，先从拍照记错题开始。").font(.footnote).foregroundColor(.secondary)
          }
        }
        Section("最近错题") {
          ForEach(hfRows(data, "recentMistakes").map(StudyMistake.init)) { item in
            NavigationLink {
              MistakeDetail(initial: item)
            } label: {
              MistakeRow(item: item)
            }
          }
          if hfRows(data, "recentMistakes").isEmpty {
            Text("错题本是空的。").font(.footnote).foregroundColor(.secondary)
          }
        }
        Section("分析工具") {
          Button {
            showAnalysis = true
          } label: {
            Label("结构化分析", systemImage: "chart.bar.xaxis")
          }
          Button {
            showPhoto = true
          } label: {
            Label("拍照识别 · 照片记错题", systemImage: "viewfinder")
          }
          Button {
            showScan = true
          } label: {
            Label("拍照录题 · OCR 拆题入库", systemImage: "text.viewfinder")
          }
          if !scanTip.isEmpty { Text(scanTip).font(.footnote).foregroundColor(.orange) }
          NavigationLink {
            VideoCreatePage()
          } label: {
            Label("生成动画讲解", systemImage: "wand.and.stars")
          }
        }
      }.navigationTitle("学习")
        .task {
          if data.isEmpty { await reload() }
        }
        .refreshable { await reload() }
        .overlay {
          if busy && data.isEmpty { ProgressView() }
        }
        .fullScreenCover(isPresented: $showAnalysis) {
          AnalysisPage(modal: true).environmentObject(m).tint(studyAccent)
        }
        .fullScreenCover(isPresented: $showPhoto) {
          PhotoPage(modal: true).environmentObject(m).tint(studyAccent)
        }
        .fullScreenCover(isPresented: $showScan) {
          PhotoPicker(source: .library) { image in scan(image) }
        }
        .fullScreenCover(isPresented: $showKids) {
          KidsRootView().environmentObject(m)
        }
        .sheet(isPresented: $showPracticeForm) {
          PracticeForm(focus: practiceFocus, saved: { openedSet = $0 })
        }
        .fullScreenCover(item: $openedSet) { set in
          NavigationView {
            PracticeSetPage(initial: set)
          }.navigationViewStyle(.stack)
        }
    }.navigationViewStyle(.stack)
  }
}

// MARK: - 今日复习

struct StudyReviewPage: View {
  @EnvironmentObject var m: HubModel
  @State private var items: [StudyMistake] = []
  @State private var busy = false
  @State private var notice = ""

  func reload() async {
    busy = true
    do {
      let data = try await m.api.json("/api/learning/review?limit=50")
      items = hfRows(data, "items").map(StudyMistake.init)
      if items.isEmpty { notice = "复习队列已清空，明天再来。" }
    } catch { m.failure(error) }
    busy = false
  }

  var body: some View {
    List {
      Section {
        Text("按遗忘曲线排期；答对掌握度上升，答错次日再来。").font(.footnote)
          .foregroundColor(.secondary)
        if !notice.isEmpty { Text(notice).font(.footnote).foregroundColor(.orange) }
      }
      ForEach(items) { item in
        VStack(alignment: .leading, spacing: 10) {
          MistakeBody(item: item)
          HStack(spacing: 12) {
            Button("记住了") { review(item, true) }.disabled(busy)
            Button("还没懂") { review(item, false) }.disabled(busy)
            Spacer()
            NavigationLink {
              MistakeDetail(initial: item)
            } label: {
              Image(systemName: "chevron.right").font(.caption)
            }
          }.font(.subheadline)
        }.padding(.vertical, 4)
      }
      if items.isEmpty && !busy { Text("没有到期错题").foregroundColor(.secondary) }
    }.navigationTitle("今日复习")
      .navigationBarTitleDisplayMode(.inline)
      .task {
        if items.isEmpty { await reload() }
      }
      .refreshable { await reload() }
      .overlay {
        if busy && items.isEmpty { ProgressView() }
      }
  }

  func review(_ item: StudyMistake, _ ok: Bool) {
    busy = true
    Task {
      do {
        let data = try await m.api.json("/api/mistakes/\(item.id)/review", method: "POST",
          body: ["ok": ok])
        let fresh = StudyMistake(hfDict(data, "mistake"))
        if let index = items.firstIndex(where: { $0.id == item.id }) {
          if fresh.due { items[index] = fresh } else { items.remove(at: index) }
        }
        notice = ok ? "已记住，下次复习 \(fresh.nextReviewAt.prefix(10))" : "已排到明天，再练一次"
      } catch { m.failure(error) }
      busy = false
    }
  }
}

// MARK: - 错题本

struct MistakeRow: View {
  let item: StudyMistake

  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 6) {
        Text(item.headline).font(.subheadline.bold())
        if item.due {
          Text("待复习").font(.caption2).padding(.horizontal, 6).padding(.vertical, 2)
            .background(Color.orange.opacity(0.25)).cornerRadius(8)
        }
        Spacer()
        Text(item.statusLabel).font(.caption2).foregroundColor(.secondary)
      }
      Text(item.firstLine).font(.footnote).foregroundColor(.secondary).lineLimit(2)
      HStack(spacing: 8) {
        Text("错 \(item.wrongCount) 次").font(.caption).foregroundColor(.secondary)
        Text("掌握 \(item.mastery)%").font(.caption).foregroundColor(.secondary)
        if item.hasImage { Image(systemName: "photo").font(.caption).foregroundColor(.secondary) }
        Spacer()
        StudyTags(items: item.tags)
      }
    }.padding(.vertical, 3)
  }
}

struct MistakeBody: View {
  @EnvironmentObject var m: HubModel
  let item: StudyMistake

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(item.question).font(.body)
      if !item.options.isEmpty {
        VStack(alignment: .leading, spacing: 4) {
          ForEach(item.options.indices, id: \.self) { index in
            Text(studyOptionLabel(item.options[safe: index] ?? "", index)).font(.subheadline)
          }
        }
      }
      if !item.studentAnswer.isEmpty {
        Text("我的作答：\(item.studentAnswer)").font(.subheadline).foregroundColor(.orange)
      }
      if !item.answer.isEmpty {
        Text("参考答案：\(studyAnswerDisplay(answer: item.answer, options: item.options, type: "choice"))")
          .font(.subheadline)
      }
      if !item.analysis.isEmpty {
        Text("错因解析").font(.caption.bold()).foregroundColor(.secondary)
        Text(item.analysis).font(.subheadline).streamSelection(false)
      }
      if item.hasImage, let url = m.api.mediaURL("/api/mistakes/\(item.id)/image") {
        AsyncImage(url: url) { image in
          image.resizable().scaledToFit()
        } placeholder: {
          ProgressView()
        }.cornerRadius(12)
      }
      StudyTags(items: item.tags)
    }
  }
}

struct MistakesPage: View {
  @EnvironmentObject var m: HubModel
  @State private var items: [StudyMistake] = []
  @State private var total = 0
  @State private var statusSelected = 0
  @State private var sortSelected = 0
  @State private var query = ""
  @State private var busy = false
  @State private var adding = false
  @State private var extracting = false
  private let statusTitles = ["全部", "待复习", "复习中", "已掌握"]
  private let statusValues = ["all", "open", "reviewing", "mastered"]
  private let sortTitles = ["最近", "按到期", "错得最多", "掌握度低"]
  private let sortValues = ["recent", "due", "wrong", "mastery"]

  private var path: String {
    var parts = [
      "limit=60", "status=\(statusValues[safe: statusSelected] ?? "all")",
      "sort=\(sortValues[safe: sortSelected] ?? "recent")",
    ]
    if statusSelected == 1 { parts.append("due=1") }
    let keyword = query.trimmingCharacters(in: .whitespaces)
    if !keyword.isEmpty { parts.append("q=\(studyEncoded(keyword))") }
    return "/api/mistakes?" + parts.joined(separator: "&")
  }

  func reload() async {
    busy = true
    do {
      let data = try await m.api.json(path)
      items = hfRows(data, "items").map(StudyMistake.init)
      total = hfInt(data, "total")
    } catch { m.failure(error) }
    busy = false
  }

  var body: some View {
    List {
      Section {
        StudyChips(titles: statusTitles, selected: $statusSelected)
          .onChange(of: statusSelected) { _ in Task { await reload() } }
        StudyChips(titles: sortTitles, selected: $sortSelected)
          .onChange(of: sortSelected) { _ in Task { await reload() } }
        HStack {
          TextField("搜索题干 / 解析", text: $query).textFieldStyle(.plain)
            .onSubmit { Task { await reload() } }
          Button {
            hideKeyboard()
            Task { await reload() }
          } label: {
            Image(systemName: "magnifyingglass")
          }
        }.font(.subheadline)
        Text("共 \(total) 道 · 本页 \(items.count) 条").font(.caption).foregroundColor(.secondary)
        HStack(spacing: 14) {
          Button {
            adding = true
          } label: {
            Label("记错题", systemImage: "plus.circle")
          }
          Button {
            extracting = true
          } label: {
            Label("文字拆题", systemImage: "doc.on.doc")
          }
          NavigationLink {
            StudyReviewPage()
          } label: {
            Label("今日复习", systemImage: "clock.badge.checkmark")
          }.font(.subheadline)
        }.font(.subheadline)
      }
      ForEach(items) { item in
        NavigationLink {
          MistakeDetail(initial: item)
        } label: {
          MistakeRow(item: item)
        }
      }
      if items.isEmpty && !busy {
        Text("还没有错题。拍一张作业照片，或直接把题目文字粘进来都能记录。").font(.footnote)
          .foregroundColor(.secondary)
      }
    }.navigationTitle("错题本")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItemGroup(placement: .navigationBarTrailing) {
          Button {
            adding = true
          } label: {
            Image(systemName: "plus")
          }.accessibilityLabel("记错题")
          Button {
            Task { await reload() }
          } label: {
            Image(systemName: "arrow.clockwise")
          }.accessibilityLabel("刷新")
        }
      }
      .task {
        if items.isEmpty { await reload() }
      }
      .refreshable { await reload() }
      .sheet(isPresented: $adding) {
        MistakeForm(saved: { Task { await reload() } })
      }
      .sheet(isPresented: $extracting) {
        MistakeExtractPage(saved: { Task { await reload() } })
      }
      .overlay {
        if busy && items.isEmpty { ProgressView() }
      }
  }
}

struct MistakeDetail: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.dismiss) private var dismiss
  @State private var item: StudyMistake
  @State private var notes: [StudyNote] = []
  @State private var busy = false
  @State private var notice = ""
  @State private var noteEditor = false
  @State private var photoPicker = false

  init(initial: StudyMistake) { self._item = State(initialValue: initial) }

  func reload() async {
    busy = true
    do {
      let data = try await m.api.json("/api/mistakes/\(item.id)")
      item = StudyMistake(hfDict(data, "mistake"))
      notes = hfRows(data, "notes").map(StudyNote.init)
    } catch { m.failure(error) }
    busy = false
  }

  var body: some View {
    List {
      Section("错题") {
        MistakeBody(item: item)
        HStack(spacing: 8) {
          Text(item.statusLabel).font(.caption).padding(.horizontal, 8).padding(.vertical, 3)
            .background(studySurface).cornerRadius(10)
          Text("错 \(item.wrongCount) 次 · 复习 \(item.reviewCount) 次").font(.caption)
            .foregroundColor(.secondary)
          Spacer()
          if !item.nextReviewAt.isEmpty {
            Text("下次 \(item.nextReviewAt.prefix(10))").font(.caption).foregroundColor(.secondary)
          }
        }
        if !notice.isEmpty { Text(notice).font(.footnote).foregroundColor(.orange) }
      }
      Section("复习打卡") {
        HStack(spacing: 12) {
          Button("记住了") { review(true) }.disabled(busy)
          Button("还没懂") { review(false) }.disabled(busy)
        }.font(.subheadline)
      }
      Section("继续攻这个点") {
        Button {
          practiceFromMistakes()
        } label: {
          Label("用错题本出一套练习", systemImage: "number.square")
        }.disabled(busy)
        Button {
          explain()
        } label: {
          Label("生成这条错题的讲解动画", systemImage: "play.tv")
        }.disabled(busy)
        Button {
          noteEditor = true
        } label: {
          Label("记一条笔记", systemImage: "note.text")
        }
      }
      Section("配图") {
        Button {
          photoPicker = true
        } label: {
          Label(item.hasImage ? "更换错题配图" : "从相册贴一张错题照片", systemImage: "photo.badge.plus")
        }.disabled(busy)
        Text("配图与网页端同一份文件，拍照录题在「学习」首页。").font(.caption).foregroundColor(
          .secondary)
      }
      Section("笔记 · \(notes.count)") {
        ForEach(notes) { note in
          VStack(alignment: .leading, spacing: 4) {
            Text(note.title).font(.subheadline)
            Text(note.content).font(.footnote).foregroundColor(.secondary).lineLimit(3)
            Text("\(note.category.isEmpty ? "未分类" : note.category) · 来自 \(note.sourceLabel)")
              .font(.caption2).foregroundColor(.secondary)
          }.padding(.vertical, 2)
        }
        if notes.isEmpty {
          Text("还没有关联笔记。").font(.footnote).foregroundColor(.secondary)
        }
      }
      Section {
        Button("删除这条错题", role: .destructive) { remove() }
      }
    }.navigationTitle(item.headline)
      .navigationBarTitleDisplayMode(.inline)
      .task { await reload() }
      .refreshable { await reload() }
      .sheet(isPresented: $noteEditor) {
        NoteEditor(targetType: "mistake", targetId: item.id, label: item.headline,
          preset: "错因：\n下次思路：", saved: { Task { await reload() } })
      }
      .fullScreenCover(isPresented: $photoPicker) {
        PhotoPicker(source: .library) { image in attach(image) }
      }
  }

  /// 上传到 /api/mistakes/:id/image，服务端直接回新的错题记录
  func attach(_ image: UIImage) {
    guard let url = studyJPEGFile(image) else {
      notice = "无法读取这张照片"
      return
    }
    busy = true
    Task {
      do {
        let data = try await m.api.upload(kb: nil, url: url, path: "/api/mistakes/\(item.id)/image")
        item = StudyMistake(hfDict(data, "mistake"))
        notice = "配图已保存，网页端同步可见"
      } catch { m.failure(error) }
      busy = false
    }
  }

  func review(_ ok: Bool) {
    busy = true
    Task {
      do {
        let data = try await m.api.json("/api/mistakes/\(item.id)/review", method: "POST",
          body: ["ok": ok])
        item = StudyMistake(hfDict(data, "mistake"))
        notice = ok ? "已记住，下次复习 \(item.nextReviewAt.prefix(10))" : "已排到明天，再练一次"
      } catch { m.failure(error) }
      busy = false
    }
  }

  func practiceFromMistakes() {
    busy = true
    Task {
      do {
        var body: [String: Any] = ["limit": 10, "title": "错题重练 · \(item.headline)"]
        if !item.kbId.isEmpty { body["kbId"] = item.kbId }
        _ = try await m.api.json("/api/practice/sets/from-mistakes", method: "POST", body: body)
        notice = "已生成一套练习，去「针对性练习」作答"
      } catch { m.failure(error) }
      busy = false
    }
  }

  func explain() {
    busy = true
    Task {
      do {
        _ = try await m.api.json("/api/videos/explain", method: "POST", body: ["mistakeId": item.id])
        notice = "讲解动画已进入生成队列，稍后在「视频」页观看"
      } catch { m.failure(error) }
      busy = false
    }
  }

  func remove() {
    busy = true
    Task {
      do {
        _ = try await m.api.json("/api/mistakes/\(item.id)", method: "DELETE")
        dismiss()
      } catch { m.failure(error) }
      busy = false
    }
  }
}

struct MistakeForm: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.dismiss) private var dismiss
  var saved: () -> Void = {}
  @State private var question = ""
  @State private var options = ""
  @State private var studentAnswer = ""
  @State private var answer = ""
  @State private var analysis = ""
  @State private var subject = ""
  @State private var topic = ""
  @State private var tags = ""
  @State private var difficulty = 3.0
  @State private var kbIds: [String] = []
  @State private var busy = false

  var body: some View {
    NavigationView {
      Form {
        Section("题目") {
          StudyField(title: "题干（必填）", text: $question, grow: true)
          StudyField(title: "选项，每行一个（选择题填写）", text: $options, grow: true)
            .font(.subheadline)
          TextField("我的作答", text: $studentAnswer)
          TextField("参考答案", text: $answer)
          StudyField(title: "错因 / 正确思路", text: $analysis, grow: true)
        }
        Section("标签") {
          TextField("学科，如 数学", text: $subject)
          TextField("知识点，如 分数应用题", text: $topic)
          TextField("标签，逗号分隔", text: $tags)
          Stepper("难度 \(Int(difficulty))", value: $difficulty, in: 1...5)
          StudyKbMenu(ids: $kbIds, limit: 1, multiple: false)
        }
        Section {
          Button {
            submit()
          } label: {
            HStack {
              Spacer()
              if busy { ProgressView() }
              Text(busy ? "保存中…" : "存入错题本").fontWeight(.semibold)
              Spacer()
            }
          }.disabled(busy || question.trimmingCharacters(in: .whitespaces).isEmpty)
        }
      }.navigationTitle("记错题")
        .toolbar { Button("取消") { dismiss() } }
    }.navigationViewStyle(.stack)
  }

  func submit() {
    busy = true
    Task {
      do {
        let body: [String: Any] = [
          "question": question.trimmingCharacters(in: .whitespaces),
          "options": lines(options),
          "studentAnswer": studentAnswer,
          "answer": answer,
          "analysis": analysis,
          "subject": subject,
          "topic": topic,
          "tags": commas(tags),
          "difficulty": Int(difficulty),
          "kbId": kbIds.first ?? "",
          "source": "manual",
        ]
        let data = try await m.api.json("/api/mistakes", method: "POST", body: body)
        if hfBool(data, "merged") {
          m.error = "题干重复，已并入已有错题（错 \(hfInt(hfDict(data, "mistake"), "wrongCount")) 次）"
        }
        saved()
        dismiss()
      } catch { m.failure(error) }
      busy = false
    }
  }
}

struct MistakeExtractPage: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.dismiss) private var dismiss
  var saved: () -> Void = {}
  @State private var text = ""
  @State private var kbIds: [String] = []
  @State private var busy = false
  @State private var notice = ""

  var body: some View {
    NavigationView {
      Form {
        Section {
          Text("把作业或试卷上的文字粘进来，模型会拆成一道道错题入库，重复题干自动并入。")
            .font(.footnote).foregroundColor(.secondary)
        }
        Section("题目文字") {
          TextEditor(text: $text).frame(minHeight: 180).font(.subheadline)
            .accessibilityLabel("题目文字")
        }
        Section {
          StudyKbMenu(ids: $kbIds, limit: 1, multiple: false)
        }
        Section {
          Button {
            run()
          } label: {
            HStack {
              Spacer()
              if busy { ProgressView() }
              Text(busy ? "正在拆题，约需 1 分钟…" : "拆成错题入库").fontWeight(.semibold)
              Spacer()
            }
          }.disabled(busy || text.trimmingCharacters(in: .whitespaces).count < 4)
          if !notice.isEmpty { Text(notice).font(.footnote).foregroundColor(.orange) }
        }
      }.navigationTitle("文字录题")
        .toolbar { Button("取消") { dismiss() } }
    }.navigationViewStyle(.stack)
  }

  func run() {
    busy = true
    Task {
      do {
        let data = try await m.api.json("/api/mistakes/extract", method: "POST", body: [
          "text": text, "kbId": kbIds.first ?? "",
        ])
        let count = hfRows(data, "items").count
        notice = "已录入 \(count) 道错题，跳过重复 \(hfInt(data, "skipped")) 处"
        saved()
        if count > 0 { dismiss() }
      } catch { m.failure(error) }
      busy = false
    }
  }
}

func lines(_ value: String) -> [String] {
  value.split(whereSeparator: { $0.isNewline }).map {
    String($0).trimmingCharacters(in: .whitespaces)
  }.filter { !$0.isEmpty }
}

func commas(_ value: String) -> [String] {
  value.split(whereSeparator: { "，,、".contains($0) }).map {
    String($0).trimmingCharacters(in: .whitespaces)
  }.filter { !$0.isEmpty }
}

// MARK: - 针对性练习

struct PracticePage: View {
  @EnvironmentObject var m: HubModel
  @State private var items: [StudySet] = []
  @State private var busy = false
  @State private var generating = false
  @State private var opened: StudySet?

  func reload() async {
    busy = true
    do {
      let data = try await m.api.json("/api/practice/sets?limit=40")
      items = hfRows(data, "items").map(StudySet.init)
    } catch { m.failure(error) }
    busy = false
  }

  var body: some View {
    List {
      Section {
        Button {
          generating = true
        } label: {
          Label("按知识点出题", systemImage: "wand.and.stars")
        }
        Button {
          fromMistakes()
        } label: {
          Label("错题一键重组出题（不耗模型额度）", systemImage: "arrow.triangle.2.circlepath")
        }.disabled(busy)
      }
      ForEach(items) { item in
        Button {
          opened = item
        } label: {
          VStack(alignment: .leading, spacing: 5) {
            Text(item.title.isEmpty ? "练习卷" : item.title).font(.subheadline.bold())
            Text("\(item.questionCount) 题 · \(item.scoreLabel) · 已答 \(item.answeredCount)")
              .font(.caption).foregroundColor(.secondary)
            if !item.focus.isEmpty {
              Text("重点：\(item.focus)").font(.caption).foregroundColor(.secondary).lineLimit(1)
            }
            if !item.error.isEmpty { Text(item.error).font(.caption).foregroundColor(.orange) }
          }.padding(.vertical, 2)
        }.buttonStyle(.plain)
      }
      if items.isEmpty && !busy {
        Text("还没有练习卷。可以先「错题一键重组出题」，无需等待模型。").font(.footnote)
          .foregroundColor(.secondary)
      }
    }.navigationTitle("针对性练习")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        Button {
          Task { await reload() }
        } label: {
          Image(systemName: "arrow.clockwise")
        }.accessibilityLabel("刷新")
      }
      .task {
        if items.isEmpty { await reload() }
      }
      .refreshable { await reload() }
      .sheet(isPresented: $generating) {
        PracticeForm(saved: { opened = $0 })
      }
      .fullScreenCover(item: $opened) { set in
        NavigationView {
          PracticeSetPage(initial: set)
        }.navigationViewStyle(.stack)
      }
      .overlay {
        if busy && items.isEmpty { ProgressView() }
      }
  }

  func fromMistakes() {
    busy = true
    Task {
      do {
        let data = try await m.api.json("/api/practice/sets/from-mistakes", method: "POST",
          body: ["limit": 10, "title": "错题重练"])
        let set = StudySet(hfDict(data, "set"))
        items.insert(set, at: 0)
        opened = set
      } catch { m.failure(error) }
      busy = false
    }
  }
}

struct PracticeForm: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.dismiss) private var dismiss
  var focus = ""
  var saved: (StudySet) -> Void = { _ in }
  @State private var kbIds: [String] = []
  @State private var topic = ""
  @State private var count = 5.0
  @State private var difficulty = 3.0
  @State private var useMistakes = true
  @State private var types: [String] = ["choice", "fill", "judge"]
  @State private var stage = ""
  @State private var busy = false
  private let typeKeys = ["choice", "multi", "fill", "judge", "short"]
  private let typeNames = ["单选", "多选", "填空", "判断", "简答"]
  private let stageOptions = ["", "学前", "小学", "初中", "高中", "成人"]

  var body: some View {
    NavigationView {
      Form {
        Section("出题范围") {
          StudyKbMenu(ids: $kbIds)
          TextField("考查重点，如「两位数乘法」", text: $topic).onAppear {
            if !focus.isEmpty { topic = focus }
          }
          Picker("学段", selection: $stage) {
            ForEach(stageOptions, id: \.self) { Text($0.isEmpty ? "自动判断" : $0).tag($0) }
          }
        }
        Section("题量与难度") {
          Stepper("题数 \(Int(count))", value: $count, in: 1...20)
          Stepper("难度 \(Int(difficulty))", value: $difficulty, in: 1...5)
          Toggle("结合错题本的薄弱点", isOn: $useMistakes)
        }
        Section("题型") {
          HStack(spacing: 8) {
            ForEach(typeKeys.indices, id: \.self) { index in
              let key = typeKeys[index]
              Button {
                if types.contains(key) { types.removeAll { $0 == key } } else { types.append(key) }
              } label: {
                Text(typeNames[index]).font(.footnote).padding(.horizontal, 10).padding(.vertical, 7)
                  .background(types.contains(key) ? studyAccent.opacity(0.3) : studySurface)
                  .cornerRadius(14)
              }.buttonStyle(.plain)
            }
          }
        }
        Section {
          Button {
            submit()
          } label: {
            HStack {
              Spacer()
              if busy { ProgressView() }
              Text(busy ? "模型出题中，约需 1 分钟…" : "生成练习卷").fontWeight(.semibold)
              Spacer()
            }
          }.disabled(busy || types.isEmpty)
          Text("生成期间可以返回，稍后在列表刷新即可。").font(.caption).foregroundColor(.secondary)
        }
      }.navigationTitle("针对性练习")
        .toolbar { Button("取消") { dismiss() } }
    }.navigationViewStyle(.stack)
  }

  func submit() {
    busy = true
    Task {
      do {
        let data = try await m.api.json("/api/practice/sets", method: "POST", body: [
          "kbIds": kbIds, "focus": topic, "count": Int(count), "difficulty": Int(difficulty),
          "useMistakes": useMistakes, "types": types, "stage": stage,
        ])
        busy = false
        dismiss()
        saved(StudySet(hfDict(data, "set")))
      } catch {
        m.failure(error)
        busy = false
      }
    }
  }
}

struct PracticeSetPage: View {
  @EnvironmentObject var m: HubModel
  @State private var set: StudySet
  @State private var notes: [StudyNote] = []
  @State private var answers: [String: String] = [:]
  @State private var manual: [String: Bool] = [:]
  @State private var addToMistakes = true
  @State private var result: [String: Any]?
  @State private var busy = false
  @State private var notice = ""
  @State private var noteEditor = false
  @State private var markdown = ""
  @State private var markdownShown = false

  init(initial: StudySet) { self._set = State(initialValue: initial) }

  func reload() async {
    do {
      let data = try await m.api.json("/api/practice/sets/\(set.id)")
      set = StudySet(hfDict(data, "set"))
      notes = hfRows(data, "notes").map(StudyNote.init)
    } catch { m.failure(error) }
  }

  var body: some View {
    List {
      Section {
        Text(set.title.isEmpty ? "练习卷" : set.title).font(.headline)
        Text("\(set.questionCount) 题 · 已答 \(set.answeredCount) · \(set.scoreLabel)")
          .font(.caption).foregroundColor(.secondary)
        if !set.focus.isEmpty { Text("重点：\(set.focus)").font(.caption).foregroundColor(.secondary) }
        if !notice.isEmpty { Text(notice).font(.footnote).foregroundColor(.orange) }
      }
      ForEach(set.questions) { question in
        Section {
          HStack(spacing: 6) {
            Text("第 \(question.idx) 题").font(.caption.bold())
            Text(question.typeLabel).font(.caption2).padding(.horizontal, 6).padding(.vertical, 2)
              .background(studySurface).cornerRadius(8)
            if !question.knowledge.isEmpty {
              Text(question.knowledge).font(.caption2).foregroundColor(.secondary).lineLimit(1)
            }
            Spacer()
            if question.isCorrect == 1 {
              Image(systemName: "checkmark.circle.fill").foregroundColor(.green)
            } else if question.isCorrect == 0 {
              Image(systemName: "xmark.circle.fill").foregroundColor(.orange)
            }
          }
          Text(question.stem).font(.body)
          questionBody(question)
          if question.isCorrect >= 0 {
            VStack(alignment: .leading, spacing: 4) {
              Text("参考答案：\(question.answerText)").font(.footnote)
              if !question.analysis.isEmpty {
                Text(question.analysis).font(.footnote).foregroundColor(.secondary)
              }
            }
          }
        } footer: {
          if question.type == "short" {
            HStack(spacing: 10) {
              Text("简答题请自评").font(.caption2).foregroundColor(.secondary)
              Spacer()
              Button("做对了") { manual[question.id] = true }.font(.caption)
                .padding(.horizontal, 8).padding(.vertical, 4)
                .background(manual[question.id] == true ? studyAccent.opacity(0.3) : studySurface)
                .cornerRadius(10)
              Button("答错了") { manual[question.id] = false }.font(.caption)
                .padding(.horizontal, 8).padding(.vertical, 4)
                .background(manual[question.id] == false ? Color.orange.opacity(0.3) : studySurface)
                .cornerRadius(10)
            }
          }
        }
      }
      Section("判分") {
        Toggle("把答错的题写进错题本", isOn: $addToMistakes).font(.subheadline)
        Button {
          grade()
        } label: {
          HStack {
            Spacer()
            if busy { ProgressView() }
            Text("交卷判分").fontWeight(.semibold)
            Spacer()
          }
        }.disabled(busy || set.questions.isEmpty)
        if let result {
          VStack(alignment: .leading, spacing: 6) {
            Text("得分 \(hfInt(result, "score")) · 答对 \(hfInt(result, "correct"))/\(hfInt(result, "total"))")
              .font(.subheadline.bold())
            let wrong = hfRows(result, "wrong").map(StudyQuestion.init)
            if !wrong.isEmpty {
              Text("错题：" + wrong.map { "第 \($0.idx) 题" }.joined(separator: "、")).font(.footnote)
                .foregroundColor(.orange)
            }
            let pending = hfRows(result, "pending").map(StudyQuestion.init)
            if !pending.isEmpty {
              Text("待自评：\(pending.map { "第 \($0.idx) 题" }.joined(separator: "、"))").font(.footnote)
                .foregroundColor(.secondary)
            }
            if hfInt(result, "addedMistakes") > 0 {
              Text("已写入错题本 \(hfInt(result, "addedMistakes")) 条").font(.footnote)
                .foregroundColor(.secondary)
            }
          }.padding(.vertical, 4)
        }
      }
      Section("导出与笔记") {
        Button {
          openMarkdown(false)
        } label: {
          Label("练习卷 Markdown", systemImage: "doc.text")
        }
        Button {
          openMarkdown(true)
        } label: {
          Label("答案卷 Markdown", systemImage: "doc.text.viewfinder")
        }
        Button {
          pdf()
        } label: {
          Label("导出 PDF 练习卷", systemImage: "arrow.down.doc")
        }
        Button {
          noteEditor = true
        } label: {
          Label("记录这套题的笔记", systemImage: "note.text")
        }
        ForEach(notes) { note in
          VStack(alignment: .leading, spacing: 3) {
            Text(note.title).font(.subheadline)
            Text(note.content).font(.caption).foregroundColor(.secondary).lineLimit(2)
          }
        }
      }
    }.navigationTitle("练习卷")
      .navigationBarTitleDisplayMode(.inline)
      .task { await reload() }
      .refreshable { await reload() }
      .sheet(isPresented: $noteEditor) {
        NoteEditor(targetType: "practice", targetId: set.id, label: set.title, saved: {
          Task { await reload() }
        })
      }
      .sheet(isPresented: $markdownShown) {
        NavigationView {
          ScrollView {
            Text(markdown).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
              .padding()
          }.navigationTitle("Markdown")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
              ToolbarItem(placement: .navigationBarLeading) {
                Button("关闭") { markdownShown = false }
              }
              ToolbarItem(placement: .navigationBarTrailing) {
                Button("分享") { shareMarkdown() }
              }
            }
        }.navigationViewStyle(.stack)
      }
  }

  @ViewBuilder
  func questionBody(_ question: StudyQuestion) -> some View {
    if question.type == "choice" || question.type == "judge" || question.type == "multi",
      !question.choices.isEmpty
    {
      let multi = question.type == "multi"
      let selected = multi ? selectedLetters(question.id) : []
      VStack(alignment: .leading, spacing: 6) {
        ForEach(question.choices.indices, id: \.self) { index in
          let value = question.choices[safe: index] ?? ""
          let letter = index < studyLetters.count ? String(studyLetters[index]) : "\(index + 1)"
          Button {
            if multi {
              var current = Set(selected)
              if current.contains(letter) { current.remove(letter) } else { current.insert(letter) }
              answers[question.id] = current.sorted().joined(separator: "、")
            } else {
              answers[question.id] = answers[question.id] == value ? "" : value
            }
          } label: {
            HStack(spacing: 8) {
              Image(
                systemName: multi
                  ? (selected.contains(letter) ? "checkmark.square.fill" : "square")
                  : (answers[question.id] == value ? "largecircle.fill.circle" : "circle")
              ).foregroundColor(
                multi ? (selected.contains(letter) ? studyAccent : .secondary)
                  : (answers[question.id] == value ? studyAccent : .secondary)
              )
              Text(question.options.isEmpty ? value : studyOptionLabel(value, index))
                .font(.subheadline)
              Spacer()
            }
          }.buttonStyle(.plain)
        }
      }
    } else {
      StudyField(
        title: question.type == "short" ? "写下思路（提交后自评）" : "填写答案",
        text: Binding(
          get: { answers[question.id] ?? question.answered },
          set: { answers[question.id] = $0 }
        ), grow: true, lines: 1...5
      ).font(.subheadline).textFieldStyle(.plain)
    }
  }

  func selectedLetters(_ id: String) -> [String] {
    (answers[id] ?? "").split(whereSeparator: { "、,，/;； ".contains($0) }).map(String.init)
      .filter { !$0.isEmpty }
  }

  func grade() {
    busy = true
    Task {
      do {
        var answersPayload: [[String: Any]] = []
        for question in set.questions {
          let value = resolved(question)
          if !value.isEmpty {
            answersPayload.append(["questionId": question.id, "answer": value])
          }
        }
        var body: [String: Any] = ["answers": answersPayload, "addToMistakes": addToMistakes]
        if !manual.isEmpty {
          body["manual"] = manual.map { ["questionId": $0.key, "correct": $0.value] }
        }
        let data = try await m.api.json("/api/practice/sets/\(set.id)/grade", method: "POST",
          body: body)
        result = data
        notice = "判分完成"
        await reload()
      } catch { m.failure(error) }
      busy = false
    }
  }

  /// 没重新作答的题沿用已保存的作答，避免二次判分把空白覆盖上去
  func resolved(_ question: StudyQuestion) -> String {
    if let value = answers[question.id] { return value.trimmingCharacters(in: .whitespaces) }
    return question.answered
  }

  func openMarkdown(_ withAnswers: Bool) {
    busy = true
    Task {
      do {
        markdown = try await m.api.text(
          "/api/practice/sets/\(set.id)/markdown?answers=\(withAnswers ? 1 : 0)")
        markdownShown = true
      } catch { m.failure(error) }
      busy = false
    }
  }

  func shareMarkdown() {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(set.id).md")
    do {
      try markdown.data(using: .utf8)?.write(to: url)
      m.shared = SharedFile(url: url)
    } catch { m.failure(error) }
  }

  func pdf() {
    busy = true
    Task {
      do {
        let data = try await m.api.json("/api/practice/sets/\(set.id)/pdf", method: "POST",
          body: ["withAnswers": false])
        let file = try await m.api.download("/api/exports/\(hfStr(data, "url"))")
        m.shared = SharedFile(url: file)
      } catch { m.failure(error) }
      busy = false
    }
  }
}

// MARK: - 知识拓展（竞赛题联网搜索）

struct ExtensionsPage: View {
  @EnvironmentObject var m: HubModel
  @State private var items: [StudyExtension] = []
  @State private var modules: [[String: Any]] = []
  @State private var moduleSelected = 0
  @State private var query = ""
  @State private var busy = false
  @State private var generating = false

  private var moduleTitles: [String] { ["全部"] + modules.map { hfStr($0, "name") } }
  private var moduleCounts: [Int] { [items.count] + modules.map { hfInt($0, "count") } }

  private var path: String {
    var parts = ["limit=60"]
    if moduleSelected > 0, let name = moduleTitles[safe: moduleSelected] {
      parts.append("module=\(studyEncoded(name))")
    }
    let keyword = query.trimmingCharacters(in: .whitespaces)
    if !keyword.isEmpty { parts.append("q=\(studyEncoded(keyword))") }
    return "/api/extensions?" + parts.joined(separator: "&")
  }

  func reload() async {
    busy = true
    do {
      let data = try await m.api.json(path)
      items = hfRows(data, "items").map(StudyExtension.init)
      modules = hfRows(data, "modules")
    } catch { m.failure(error) }
    busy = false
  }

  var body: some View {
    List {
      Section {
        StudyChips(titles: moduleTitles, counts: moduleCounts, selected: $moduleSelected)
          .onChange(of: moduleSelected) { _ in Task { await reload() } }
        HStack {
          TextField("搜索拓展主题", text: $query).textFieldStyle(.plain)
            .onSubmit { Task { await reload() } }
          Button {
            hideKeyboard()
            Task { await reload() }
          } label: {
            Image(systemName: "magnifyingglass")
          }
        }.font(.subheadline)
        Button {
          generating = true
        } label: {
          Label("联网生成该学段竞赛/拓展题", systemImage: "globe")
        }
      }
      ForEach(items) { item in
        NavigationLink {
          ExtensionDetail(initial: item)
        } label: {
          VStack(alignment: .leading, spacing: 5) {
            Text(item.title).font(.subheadline.bold()).lineLimit(2)
            Text(item.summary).font(.footnote).foregroundColor(.secondary).lineLimit(2)
            HStack(spacing: 8) {
              Text("\(item.module) · \(item.stage)").font(.caption2).padding(.horizontal, 7)
                .padding(.vertical, 2).background(studySurface).cornerRadius(8)
              Text("难度 \(item.difficulty)").font(.caption).foregroundColor(.secondary)
              if !item.sources.isEmpty {
                Label("\(item.sources.count)", systemImage: "link").font(.caption)
                  .foregroundColor(.secondary)
              }
              Spacer()
              if !item.noteId.isEmpty {
                Image(systemName: "note.text").font(.caption).foregroundColor(.secondary)
              }
            }
          }.padding(.vertical, 3)
        }
      }
      if items.isEmpty && !busy {
        Text("这个模块还没有条目。点上方「联网生成」，会按知识库与学段搜索竞赛题并整理成拓展卡。")
          .font(.footnote).foregroundColor(.secondary)
      }
    }.navigationTitle("知识拓展")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        Button {
          generating = true
        } label: {
          Image(systemName: "wand.and.stars")
        }.accessibilityLabel("生成拓展")
      }
      .task {
        if items.isEmpty { await reload() }
      }
      .refreshable { await reload() }
      .sheet(isPresented: $generating) {
        ExtensionForm(saved: { Task { await reload() } })
      }
      .overlay {
        if busy && items.isEmpty { ProgressView() }
      }
  }
}

struct ExtensionDetail: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.dismiss) private var dismiss
  @State private var item: StudyExtension
  @State private var notes: [StudyNote] = []
  @State private var busy = false
  @State private var notice = ""
  @State private var noteEditor = false

  init(initial: StudyExtension) { self._item = State(initialValue: initial) }

  func reload() async {
    busy = true
    do {
      let data = try await m.api.json("/api/extensions/\(item.id)")
      item = StudyExtension(hfDict(data, "item"))
      notes = hfRows(data, "notes").map(StudyNote.init)
    } catch { m.failure(error) }
    busy = false
  }

  var body: some View {
    List {
      Section("\(item.module) · \(item.stage)") {
        Text(item.title).font(.headline)
        if !item.summary.isEmpty {
          Text(item.summary).font(.subheadline).foregroundColor(.secondary)
        }
        Text("难度 \(item.difficulty)").font(.caption).foregroundColor(.secondary)
        StudyTags(items: item.tags)
        if !notice.isEmpty { Text(notice).font(.footnote).foregroundColor(.orange) }
      }
      Section("内容") {
        Text(item.content).font(.subheadline).streamSelection(false)
      }
      if !item.sources.isEmpty {
        Section("联网来源") {
          ForEach(item.sources.indices, id: \.self) { index in
            let source = item.sources[index]
            VStack(alignment: .leading, spacing: 3) {
              Text(source.title.isEmpty ? source.url : source.title).font(.subheadline)
              if !source.snippet.isEmpty {
                Text(source.snippet).font(.caption).foregroundColor(.secondary).lineLimit(3)
              }
              if let url = URL(string: source.url) {
                Link("打开原站", destination: url).font(.caption)
              }
            }.padding(.vertical, 2)
          }
        }
      }
      Section("继续") {
        Button {
          explain()
        } label: {
          Label("生成动画讲解", systemImage: "play.tv")
        }.disabled(busy)
        Button {
          noteEditor = true
        } label: {
          Label("记一条笔记", systemImage: "note.text")
        }
      }
      Section("关联笔记 · \(notes.count)") {
        ForEach(notes) { note in
          VStack(alignment: .leading, spacing: 3) {
            Text(note.title).font(.subheadline)
            Text(note.content).font(.caption).foregroundColor(.secondary).lineLimit(3)
          }
        }
        if notes.isEmpty { Text("暂无关联笔记").font(.footnote).foregroundColor(.secondary) }
      }
      Section {
        Button("删除这条拓展", role: .destructive) { remove() }
      }
    }.navigationTitle(item.module)
      .navigationBarTitleDisplayMode(.inline)
      .task { await reload() }
      .refreshable { await reload() }
      .sheet(isPresented: $noteEditor) {
        NoteEditor(targetType: "extension", targetId: item.id, label: item.title, saved: {
          Task { await reload() }
        })
      }
  }

  func explain() {
    busy = true
    Task {
      do {
        _ = try await m.api.json("/api/videos/explain", method: "POST",
          body: ["extensionId": item.id])
        notice = "讲解动画已进入生成队列"
      } catch { m.failure(error) }
      busy = false
    }
  }

  func remove() {
    busy = true
    Task {
      do {
        _ = try await m.api.json("/api/extensions/\(item.id)", method: "DELETE")
        dismiss()
      } catch { m.failure(error) }
      busy = false
    }
  }
}

struct ExtensionForm: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.dismiss) private var dismiss
  var saved: () -> Void = {}
  @State private var kbIds: [String] = []
  @State private var module = "奥数"
  @State private var stage = "小学"
  @State private var topic = ""
  @State private var count = 3.0
  @State private var createNotes = true
  @State private var offline = false
  @State private var busy = false
  @State private var notice = ""
  private let modules = ["奥数", "思维训练", "实验探究", "阅读理解", "英语拓展", "科技前沿", "人文素养"]
  private let stages = ["学前", "小学", "初中", "高中", "成人"]

  var body: some View {
    NavigationView {
      Form {
        Section {
          Text("按知识库与学段联网搜索该阶段的竞赛题/拓展素材，整理成卡片并同步落成笔记。")
            .font(.footnote).foregroundColor(.secondary)
        }
        Section("范围") {
          Picker("模块", selection: $module) {
            ForEach(modules, id: \.self) { Text($0).tag($0) }
          }
          Picker("学段", selection: $stage) {
            ForEach(stages, id: \.self) { Text($0).tag($0) }
          }
          StudyKbMenu(ids: $kbIds, limit: 1, multiple: false)
          TextField("主题（可选），如「行程问题」", text: $topic)
        }
        Section("生成设置") {
          Stepper("条数 \(Int(count))", value: $count, in: 1...6)
          Toggle("同步生成笔记", isOn: $createNotes)
          Toggle("不联网，只用本地知识库", isOn: $offline)
        }
        Section {
          Button {
            run()
          } label: {
            HStack {
              Spacer()
              if busy { ProgressView() }
              Text(busy ? "联网搜索并整理中…" : "开始生成").fontWeight(.semibold)
              Spacer()
            }
          }.disabled(busy)
          if !notice.isEmpty { Text(notice).font(.footnote).foregroundColor(.orange) }
        }
      }.navigationTitle("知识拓展")
        .toolbar { Button("取消") { dismiss() } }
    }.navigationViewStyle(.stack)
  }

  func run() {
    busy = true
    Task {
      do {
        let data = try await m.api.json("/api/extensions/generate", method: "POST", body: [
          "kbId": kbIds.first ?? "", "module": module, "stage": stage, "topic": topic,
          "count": Int(count), "createNotes": createNotes, "offline": offline,
        ])
        notice = "已生成 \(hfRows(data, "items").count) 条 · 联网来源 \(hfRows(data, "searched").count) 个"
        saved()
        dismiss()
      } catch { m.failure(error) }
      busy = false
    }
  }
}

// MARK: - 笔记

struct NoteEditorTarget: Identifiable {
  var id = UUID().uuidString
  let targetType: String
  let targetId: String
  let label: String
  var note: StudyNote?
  var preset = ""
}

struct NotesPage: View {
  @EnvironmentObject var m: HubModel
  @State private var items: [StudyNote] = []
  @State private var categories: [[String: Any]] = []
  @State private var categorySelected = 0
  @State private var query = ""
  @State private var starredOnly = false
  @State private var total = 0
  @State private var busy = false
  @State private var editor: NoteEditorTarget?
  @State private var managing = false

  private var categoryTitles: [String] { ["全部"] + categories.map { hfStr($0, "name") } }
  private var categoryCounts: [Int] { [total] + categories.map { hfInt($0, "count") } }

  private var path: String {
    var parts = ["limit=80"]
    if categorySelected > 0, let name = categoryTitles[safe: categorySelected] {
      parts.append("category=\(studyEncoded(name))")
    }
    if starredOnly { parts.append("starred=1") }
    let keyword = query.trimmingCharacters(in: .whitespaces)
    if !keyword.isEmpty { parts.append("q=\(studyEncoded(keyword))") }
    return "/api/notes?" + parts.joined(separator: "&")
  }

  func reload() async {
    busy = true
    do {
      let data = try await m.api.json(path)
      items = hfRows(data, "items").map(StudyNote.init)
      total = hfInt(data, "total")
      categories = hfRows(data, "categories")
    } catch { m.failure(error) }
    busy = false
  }

  var body: some View {
    List {
      Section {
        StudyChips(titles: categoryTitles, counts: categoryCounts, selected: $categorySelected)
          .onChange(of: categorySelected) { _ in Task { await reload() } }
        HStack {
          TextField("搜索笔记", text: $query).textFieldStyle(.plain)
            .onSubmit { Task { await reload() } }
          Button {
            hideKeyboard()
            Task { await reload() }
          } label: {
            Image(systemName: "magnifyingglass")
          }
          Toggle("只看收藏", isOn: $starredOnly).labelsHidden().font(.caption)
            .onChange(of: starredOnly) { _ in Task { await reload() } }
        }.font(.subheadline)
        HStack(spacing: 14) {
          Button {
            editor = NoteEditorTarget(targetType: "", targetId: "", label: "")
          } label: {
            Label("写笔记", systemImage: "square.and.pencil")
          }
          Button {
            managing = true
          } label: {
            Label("分类管理", systemImage: "folder.badge.gearshape")
          }.font(.subheadline)
          Spacer()
          Text("\(total) 条").font(.caption).foregroundColor(.secondary)
        }.font(.subheadline)
      }
      ForEach(items) { note in
        Button {
          editor = NoteEditorTarget(targetType: "", targetId: "", label: "", note: note)
        } label: {
          VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
              Text(note.title).font(.subheadline.bold()).lineLimit(1)
              if note.starred {
                Image(systemName: "star.fill").font(.caption).foregroundColor(.yellow)
              }
              Spacer()
              Text(note.category.isEmpty ? "未分类" : note.category).font(.caption2)
                .padding(.horizontal, 7).padding(.vertical, 2).background(studySurface)
                .cornerRadius(8)
            }
            Text(note.content).font(.footnote).foregroundColor(.secondary).lineLimit(3)
            HStack(spacing: 8) {
              Text("来自 \(note.sourceLabel)").font(.caption2).foregroundColor(.secondary)
              if !note.links.isEmpty {
                Text("\(note.links.count) 条关联").font(.caption2).foregroundColor(.secondary)
              }
              Spacer()
              StudyTags(items: note.tags)
            }
          }.padding(.vertical, 3)
        }.buttonStyle(.plain)
      }
      if items.isEmpty && !busy {
        Text("还没有笔记。在错题、练习、拓展或视频里都能一键记录，笔记会自动关联回去。")
          .font(.footnote).foregroundColor(.secondary)
      }
    }.navigationTitle("笔记")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        Button {
          editor = NoteEditorTarget(targetType: "", targetId: "", label: "")
        } label: {
          Image(systemName: "square.and.pencil")
        }.accessibilityLabel("写笔记")
      }
      .task {
        if items.isEmpty { await reload() }
      }
      .refreshable { await reload() }
      .sheet(item: $editor) { target in
        NoteEditor(targetType: target.targetType, targetId: target.targetId, label: target.label,
          note: target.note, saved: { Task { await reload() } })
      }
      .sheet(isPresented: $managing) {
        NoteCategoriesPage(saved: { Task { await reload() } })
      }
      .overlay {
        if busy && items.isEmpty { ProgressView() }
      }
  }
}

struct NoteEditor: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.dismiss) private var dismiss
  var targetType = ""
  var targetId = ""
  var label = ""
  var note: StudyNote?
  var preset = ""
  var saved: () -> Void = {}
  @State private var title = ""
  @State private var content = ""
  @State private var category = ""
  @State private var tags = ""
  @State private var starred = false
  @State private var categories: [String] = []
  @State private var busy = false

  init(targetType: String = "", targetId: String = "", label: String = "", note: StudyNote? = nil,
    preset: String = "", saved: @escaping () -> Void = {})
  {
    self.targetType = targetType
    self.targetId = targetId
    self.label = label
    self.note = note
    self.preset = preset
    self.saved = saved
    if let note {
      _title.wrappedValue = note.title
      _content.wrappedValue = note.content
      _category.wrappedValue = note.category
      _tags.wrappedValue = note.tags.joined(separator: "，")
      _starred.wrappedValue = note.starred
    } else {
      _content.wrappedValue = preset
      _title.wrappedValue = String(label.prefix(60))
    }
  }

  func reloadCategories() async {
    do {
      let data = try await m.api.json("/api/notes/categories")
      categories = hfRows(data, "items").map { hfStr($0, "name") }
      if category.isEmpty { category = categories.first ?? "" }
    } catch { m.failure(error) }
  }

  var body: some View {
    NavigationView {
      Form {
        Section("笔记") {
          TextField("标题", text: $title)
          TextEditor(text: $content).frame(minHeight: 160).font(.subheadline)
            .accessibilityLabel("笔记内容")
        }
        Section("分类") {
          Picker("分类", selection: $category) {
            Text("未分类").tag("")
            ForEach(categories, id: \.self) { Text($0).tag($0) }
          }
          TextField("标签，逗号分隔", text: $tags)
          Toggle("收藏", isOn: $starred)
          if let note, !note.links.isEmpty {
            ForEach(note.links.indices, id: \.self) { index in
              Label(note.links[safe: index]?.text ?? "", systemImage: "link").font(.caption)
            }
          }
        }
        Section {
          Button {
            submit()
          } label: {
            HStack {
              Spacer()
              if busy { ProgressView() }
              Text(note == nil ? "保存笔记" : "更新笔记").fontWeight(.semibold)
              Spacer()
            }
          }.disabled(busy || title.trimmingCharacters(in: .whitespaces).isEmpty)
          if let note {
            Button("删除这条笔记", role: .destructive) { remove(id: note.id) }.disabled(busy)
          }
          if !targetType.isEmpty {
            Text("保存后自动关联到\(studyTargetLabel(targetType))").font(.caption)
              .foregroundColor(.secondary)
          }
        }
      }.navigationTitle(note == nil ? "写笔记" : "编辑笔记")
        .toolbar { Button("取消") { dismiss() } }
        .task { await reloadCategories() }
    }.navigationViewStyle(.stack)
  }

  func submit() {
    busy = true
    Task {
      do {
        var body: [String: Any] = [
          "title": title.trimmingCharacters(in: .whitespaces), "content": content,
          "category": category, "tags": commas(tags), "starred": starred,
        ]
        if let note {
          _ = try await m.api.json("/api/notes/\(note.id)", method: "PATCH", body: body)
        } else {
          body["source"] = targetType.isEmpty ? "manual" : targetType
          if !targetType.isEmpty, !targetId.isEmpty {
            body["links"] = [["targetType": targetType, "targetId": targetId, "label": label]]
          }
          _ = try await m.api.json("/api/notes", method: "POST", body: body)
        }
        saved()
        dismiss()
      } catch { m.failure(error) }
      busy = false
    }
  }

  func remove(id: String) {
    busy = true
    Task {
      do {
        _ = try await m.api.json("/api/notes/\(id)", method: "DELETE")
        saved()
        dismiss()
      } catch { m.failure(error) }
      busy = false
    }
  }
}

struct NoteCategoriesPage: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.dismiss) private var dismiss
  var saved: () -> Void = {}
  @State private var rows: [[String: Any]] = []
  @State private var savedNames: [String] = []
  @State private var adding = ""
  @State private var busy = false

  func reload() async {
    do {
      let data = try await m.api.json("/api/notes/categories")
      rows = hfRows(data, "items")
      savedNames = hfList(data, "saved")
    } catch { m.failure(error) }
  }

  var body: some View {
    NavigationView {
      List {
        Section {
          Text("自定义分类只影响筛选条展示；分类下还有笔记时不能删除。").font(.footnote)
            .foregroundColor(.secondary)
        }
        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
          let name = hfStr(row, "name")
          HStack {
            Text(name).font(.subheadline)
            Spacer()
            Text("\(hfInt(row, "count")) 条").font(.caption).foregroundColor(.secondary)
            if savedNames.contains(name) {
              Button {
                remove(name)
              } label: {
                Image(systemName: "trash").font(.caption).foregroundColor(.orange)
              }.buttonStyle(.plain).disabled(busy)
            } else {
              Text("使用中").font(.caption2).foregroundColor(.secondary)
            }
          }
        }
        Section {
          HStack {
            TextField("新增分类名", text: $adding).textFieldStyle(.plain)
            Button("添加") { add() }
              .disabled(busy || adding.trimmingCharacters(in: .whitespaces).isEmpty)
          }.font(.subheadline)
        }
      }.navigationTitle("笔记分类")
        .toolbar { Button("完成") { dismiss() } }
        .task { await reload() }
    }.navigationViewStyle(.stack)
  }

  func add() {
    busy = true
    let name = adding.trimmingCharacters(in: .whitespaces)
    Task {
      do {
        var next = savedNames
        if !next.contains(name) { next.append(name) }
        _ = try await m.api.json("/api/notes/categories", method: "PUT", body: ["items": next])
        adding = ""
        await reload()
        saved()
      } catch { m.failure(error) }
      busy = false
    }
  }

  func remove(_ name: String) {
    busy = true
    Task {
      do {
        _ = try await m.api.json("/api/notes/categories/\(studyEncoded(name))", method: "DELETE")
        await reload()
        saved()
      } catch { m.failure(error) }
      busy = false
    }
  }
}
