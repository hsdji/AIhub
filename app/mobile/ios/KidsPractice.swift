import SwiftUI
import UIKit

/* ==========================================================================
   练习中心 + 练习页：六种题型、内嵌填空、拼音/数字键盘自动切换、连线题、
   语音反馈、星星、自动下一题与结算，全部对齐网页版行为。
   ========================================================================== */

private let KID_TYPE_LABEL: [String: String] = [
  "choice": "单选题", "multi": "多选题", "fill": "填空题",
  "judge": "判断题", "short": "简答题", "match": "连线题",
]

private func kidClamp(_ value: Int, _ range: (min: Int, max: Int)) -> Int {
  min(range.max, max(range.min, value))
}

private func kidTypeName(_ type: String) -> String { KID_TYPE_LABEL[type] ?? type }

/** 弹窗作答默认口径：数学、英语开，其他学科关 */
private struct KidPracticeSource: Hashable {
  let documentId: String
  var page: Int? = nil
  var unitId: String? = nil

  var payload: [String: Any] {
    var result: [String: Any] = ["documentId": documentId]
    if let page { result["page"] = page }
    if let unitId { result["unitId"] = unitId }
    return result
  }
}

private func kidPopupDefault(_ subject: String) -> Bool {
  subject.range(of: "数学|英语|english|math", options: [.regularExpression, .caseInsensitive]) != nil
}

/** 手动改过就按本机记住的来，没改过按学科默认 */
private func kidPopupPref(_ subject: String) -> Bool {
  guard !subject.isEmpty else { return false }
  let key = "kd.practice.popup.\(subject)"
  if UserDefaults.standard.object(forKey: key) != nil {
    return UserDefaults.standard.bool(forKey: key)
  }
  return kidPopupDefault(subject)
}

private func kidWritePopupPref(_ subject: String, _ on: Bool) {
  guard !subject.isEmpty else { return }
  UserDefaults.standard.set(on, forKey: "kd.practice.popup.\(subject)")
}

private struct KidFeedback {
  let correct: Bool
  let pending: Bool
  let skipped: Bool
  let answer: String
  let explain: String
}

/** 把「左—右，左—右」转成 [左: 右] */
private func kidPairMap(_ raw: String) -> [String: String] {
  var map: [String: String] = [:]
  for token in raw.components(separatedBy: CharacterSet(charactersIn: "，,、;；\n")) {
    let item = token.trimmingCharacters(in: .whitespaces)
    if item.isEmpty { continue }
    var pieces = item.components(separatedBy: "—")
    if pieces.count < 2 { pieces = item.components(separatedBy: "–") }
    if pieces.count < 2 { pieces = item.components(separatedBy: "→") }
    if pieces.count < 2 { pieces = item.components(separatedBy: "=") }
    if pieces.count < 2 { pieces = item.components(separatedBy: "-") }
    guard pieces.count >= 2 else { continue }
    let left = pieces[0].trimmingCharacters(in: .whitespaces)
    let right = pieces.dropFirst().joined(separator: "—").trimmingCharacters(in: .whitespaces)
    if !left.isEmpty, !right.isEmpty { map[left] = right }
  }
  return map
}

/** 选项判中：原文、或字母，和后端 indexesOfResponse 一个思路 */
private func kidOptionPicked(_ option: String, _ response: String) -> Bool {
  let text = response.trimmingCharacters(in: .whitespaces)
  if text.isEmpty { return false }
  let body = option.trimmingCharacters(in: .whitespaces)
  let tokens = text.components(separatedBy: CharacterSet(charactersIn: "，,、;；｜|\n"))
    .map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
  if !body.isEmpty, text == body || tokens.contains(body) { return true }
  let lettersOnly = tokens.allSatisfy { token in token.count == 1 && "ABCDEFGH".contains(token.uppercased()) }
  guard lettersOnly else { return false }
  let letters = text.uppercased().filter { "ABCDEFGH".contains($0) }
  return letters.contains { letter in
    body.hasPrefix("\(letter).") || body.hasPrefix("\(letter)、") || body.hasPrefix("\(letter)）")
      || body.hasPrefix("\(letter) ")
  }
}

private func kidDisplayAnswer(_ question: KidQuestion, _ raw: String) -> String {
  let base = raw.trimmingCharacters(in: .whitespaces)
  if base.isEmpty { return "略" }
  if question.type == "choice" || question.type == "multi", !question.optionsOrEmpty.isEmpty {
    let allowed = CharacterSet(charactersIn: "ABCDEFGHabcdefgh ,，、｜|\n")
    if base.unicodeScalars.allSatisfy({ allowed.contains($0) }) {
      var hits: [String] = []
      for letter in base.uppercased() where "ABCDEFGH".contains(letter) {
        let index = Int(letter.unicodeScalars.first!.value - 65)
        if question.optionsOrEmpty.indices.contains(index) { hits.append(question.optionsOrEmpty[index]) }
      }
      if !hits.isEmpty { return "\(base)（\(hits.joined(separator: "；"))）" }
    }
  }
  return base
}

private func kidBlankMode(_ alts: [String]) -> UIKeyboardType {
  let list = alts.filter { !$0.isEmpty }
  let numeric = list.contains {
    $0.range(of: "^[\\d０-９.．+\\-×÷=/%]+$", options: .regularExpression) != nil
  }
  return numeric ? .numberPad : .default
}

private struct KidQuestionBank: Decodable {
  struct Topic: Decodable, Identifiable {
    let id: String
    let name: String
    let unitName: String
    let active: Int
  }
  struct Review: Decodable, Identifiable {
    let id: String
    let question: String
    let knowledge: String
    let dueAt: Double
  }
  struct Paper: Decodable, Identifiable {
    let id: String
    let title: String
  }
  struct Expansion: Decodable {
    let status: String
    let requested: Int
    let added: Int
  }
  let canExpand: Bool?
  let expansionSize: Int?
  let expansion: Expansion?
  let papers: [Paper]?
  struct Categories: Decodable {
    let new: Int
    let repeated: Int
    let untried: Int
    let other: Int
  }
  let minimum: Int?
  let refillTarget: Int?
  let fillingMinimum: Bool?
  let categories: Categories?
  let unitCount: Int
  let active: Int
  let due: Int
  let updatedUnits: Int
  let failedUnits: Int
  let updating: Bool
  let topics: [Topic]
  let review: [Review]
}

struct KidsQuestionBankHub: View {
  @EnvironmentObject private var m: HubModel
  let childId: String
  var initialSubject = ""
  @State private var subject = ""
  @State private var subjects: [String] = []
  @State private var loaded = false
  @State private var error = ""

  var body: some View {
    VStack(spacing: 0) {
      if !subjects.isEmpty {
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 8) {
            ForEach(subjects, id: \.self) { item in
              Button { subject = item } label: {
                Text(item)
                  .font(.system(size: 14, weight: .semibold))
                  .foregroundColor(subject == item ? KC.ink : KC.sub)
                  .padding(.horizontal, 16)
                  .frame(minHeight: 44)
                  .background(Capsule().fill(subject == item ? KC.sun : Color.white))
              }
              .buttonStyle(.plain)
              .accessibilityAddTraits(subject == item ? .isSelected : [])
            }
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 4)
        }
        .accessibilityLabel("题库学科")
        KidQuestionBankPage(childId: childId, subject: subject, popup: kidPopupPref(subject))
          .id(subject)
      } else if !error.isEmpty {
        KidErrorCard(text: error)
      } else if loaded {
        Text("先在资料库添加一个学科").foregroundColor(KC.sub).padding()
      } else {
        ProgressView("正在加载学科…").padding()
      }
    }
    .frame(maxHeight: .infinity, alignment: .top)
    .background(KC.cream)
    .navigationBarHidden(false)
    .navigationTitle("学科题库")
    .navigationBarTitleDisplayMode(.inline)
    .task {
      do {
        let library: KidLibrary = try await KidsAPI(api: m.api).get("/api/children/\(childId)/library")
        subjects = library.subjects.map(\.subject)
        if !subjects.contains(subject) {
          subject = subjects.contains(initialSubject) ? initialSubject : subjects.first ?? ""
        }
        loaded = true
      } catch {
        if !Task.isCancelled { self.error = error.localizedDescription }
      }
    }
  }
}

private struct KidBankQuestion: Decodable, Identifiable {
  let id: String
  let q: String
  let knowledge: String
  let options: [String]?
  let left: [String]?
}

private struct KidBankQuestionPage: Decodable {
  let items: [KidBankQuestion]
  let nextBefore: Int?
}

private struct KidQuestionBankPage: View {
  @EnvironmentObject var m: HubModel
  let childId: String
  let subject: String
  let popup: Bool
  @State private var bank: KidQuestionBank?
  @State private var topic = ""
  @State private var count = 5
  @State private var busy = false
  @State private var error = ""
  @State private var destination: KidPractice?
  @State private var openDestination = false
  @State private var questions: [KidBankQuestion] = []
  @State private var selected: [String] = []
  @State private var nextBefore: Int?
  @State private var loadingQuestions = false
  @State private var questionError = ""

  private var api: KidsAPI { KidsAPI(api: m.api) }
  private var path: String {
    let encoded = subject.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/?#"))) ?? ""
    return "/api/children/\(childId)/question-bank/\(encoded)"
  }

  private func loadBank() async {
    do { bank = try await api.get(path) }
    catch { self.error = error.localizedDescription }
  }

  private func run(_ mode: String) async {
    guard !busy else { return }
    busy = true
    error = ""
    defer { busy = false }
    do {
      if mode == "expand" {
        bank = try await api.send(path + "/expand", body: [:])
      } else if mode == "selected" {
        destination = try await api.send(path + "/draw-selected", body: ["questionIds": selected, "popup": popup])
        openDestination = true
      } else {
        var body: [String: Any] = ["mode": mode, "count": count, "popup": popup]
        if mode == "practice" && !topic.isEmpty { body["topicId"] = topic }
        destination = try await api.send(path + "/draw", body: body)
        openDestination = true
      }
    } catch {
      self.error = error.localizedDescription
    }
  }

  private func loadQuestions(before: Int? = nil) async {
    guard !loadingQuestions else { return }
    loadingQuestions = true
    questionError = ""
    defer { loadingQuestions = false }
    do {
      let suffix = before.map { "?before=\($0)" } ?? ""
      let page: KidBankQuestionPage = try await api.get(path + "/questions" + suffix)
      guard !Task.isCancelled else { return }
      questions = before == nil ? page.items : questions + page.items
      nextBefore = page.nextBefore
    } catch {
      if !Task.isCancelled { questionError = error.localizedDescription }
    }
  }

  private var selectionSection: some View {
    Section("选题练习") {
      Button("练习已选题目（\(selected.count)）") { Task { await run("selected") } }
        .disabled(selected.isEmpty || busy)
      if loadingQuestions { ProgressView("正在加载题目") }
      if !questionError.isEmpty {
        Text(questionError).foregroundColor(.red)
      } else if questions.isEmpty && !loadingQuestions {
        Text("当前学科暂无可选题。").foregroundColor(.secondary)
      }
      ForEach(questions) { item in
        let checked = selected.contains(item.id)
        Button {
          if checked { selected.removeAll { $0 == item.id } }
          else { selected.append(item.id) }
        } label: {
          HStack(alignment: .top, spacing: 10) {
            Image(systemName: checked ? "checkmark.square.fill" : "square")
              .foregroundColor(checked ? .accentColor : .secondary)
            VStack(alignment: .leading, spacing: 4) {
              Text(item.q).foregroundColor(.primary)
              let options = item.left?.isEmpty == false ? item.left ?? [] : item.options ?? []
              if !options.isEmpty { Text(options.joined(separator: " · ")).font(.footnote).foregroundColor(.secondary) }
              Text(item.knowledge).font(.footnote).foregroundColor(.secondary)
            }
            Spacer(minLength: 0)
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(busy || (!checked && selected.count >= 60))
        .accessibilityAddTraits(checked ? .isSelected : [])
      }
      if let before = nextBefore {
        Button("加载更多") { Task { await loadQuestions(before: before) } }.disabled(loadingQuestions || busy)
      }
      if !questionError.isEmpty || !error.isEmpty || (questions.isEmpty && !loadingQuestions) {
        Button("刷新题目") { Task { selected = []; await loadQuestions() } }.disabled(loadingQuestions || busy)
      }
    }
  }

  var body: some View {
    List {
      if !error.isEmpty { Text(error).foregroundColor(.red) }
      if let bank {
        Section("题库进度") {
          Text("\(bank.active) 道可练 · \(bank.due) 道到期待复习")
          Text("每科低于 \(bank.minimum ?? 30) 道可练时自动补到 \(bank.refillTarget ?? 60) 道。答对后移入待复习，答错保留并增加抽题权重。")
            .font(.footnote)
          if let categories = bank.categories {
            Text("新学 \(categories.new) · 一错再错 \(categories.repeated) · 未练 \(categories.untried) · 其他 \(categories.other)")
              .font(.footnote)
          }
          if let expansion = bank.expansion, expansion.status == "running" {
            Text("正在扩充 \(expansion.requested) 道题…")
          } else if let expansion = bank.expansion {
            Text("本次新增 \(expansion.added)/\(expansion.requested) 道\(expansion.status == "partial" ? "，当前学科来源不足或暂未生成足够的新题。" : "")")
          }
          Text(bank.fillingMinimum == true ? "正在补齐到 \(bank.refillTarget ?? 60) 道…" : bank.updating ? "正在补充题库…" : "本周已更新 \(bank.updatedUnits)/\(bank.unitCount) 个单元")
          if bank.failedUnits > 0 { Text("\(bank.failedUnits) 个单元待重试").font(.footnote) }
          if bank.canExpand != true { Text("先标记已学完或在学的单元，或上传学科资料。").font(.footnote) }
          Button("扩充题库 · \(bank.expansionSize ?? 20) 道") { Task { await run("expand") } }
            .disabled(busy || bank.updating || bank.canExpand != true)
        }
        selectionSection
        Section("从题库出题") {
          Picker("随机练习的知识点", selection: $topic) {
            Text("全部知识点").tag("")
            ForEach(bank.topics.filter { $0.active > 0 }) { item in
              Text("\(item.name) · \(item.unitName)（\(item.active) 道）").tag(item.id)
            }
          }
          Stepper("题量 \(count)", value: $count, in: 1...60)
          Button("随机练习") { Task { await run("practice") } }
            .disabled(busy || count > (topic.isEmpty ? bank.active : bank.topics.first { $0.id == topic }?.active ?? 0))
          Button("组一套试卷") { Task { await run("exam") } }
            .disabled(busy || count > bank.active)
          Button("练到期题") { Task { await run("review") } }
            .disabled(busy || count > bank.due)
        }
        if let papers = bank.papers, !papers.isEmpty {
          Section("已组试卷") {
            ForEach(papers) { paper in
              NavigationLink {
                WorkbenchPage(api: m.api, path: "/child/\(childId)/practice/\(paper.id)/paper")
              } label: {
                Text(paper.title)
              }
            }
          }
        }
        if !bank.review.isEmpty {
          Section("待复习列表") {
            ForEach(bank.review) { item in
              VStack(alignment: .leading, spacing: 4) {
                Text(item.question)
                Text("\(item.knowledge) · \(Date(timeIntervalSince1970: item.dueAt / 1000).formatted(date: .abbreviated, time: .omitted)) 复习")
                  .font(.footnote)
              }
            }
          }
        }
      } else if error.isEmpty {
        ProgressView("正在加载题库")
      }
    }
    .task { await loadBank() }
    .task { await loadQuestions() }
    .task(id: bank?.updating == true) {
      while bank?.updating == true {
        do { try await Task.sleep(nanoseconds: 3_000_000_000) } catch { return }
        await loadBank()
      }
    }
    .background(
      NavigationLink(isActive: $openDestination) {
        if let destination {
          if destination.scope == "bank-exam" {
            WorkbenchPage(api: m.api, path: "/child/\(childId)/practice/\(destination.id)/paper")
          } else {
            KidsPracticePage(childId: childId, practiceId: destination.id, titleHint: destination.title)
          }
        }
      } label: { EmptyView() }
      .hidden()
    )
  }
}

// MARK: - 练习中心

struct KidsPracticeCenterPage: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.presentationMode) private var presentation
  let childId: String

  @State private var data: KidCenter?
  @State private var subject = ""
  @State private var scope = "now"
  @State private var sourceDocument: KidPracticeLibrary.Document?
  @State private var selectedSources: Set<KidPracticeSource> = []
  @State private var selectedUnitIds: Set<String> = []
  @State private var focus = ""
  @State private var types: [String] = []
  @State private var count = 5
  @State private var useCustom = false
  @State private var customText = ""
  @State private var busy = false
  @State private var error = ""
  @State private var genError = ""
  @State private var savedNotice = ""
  @State private var partialPractice: KidPractice?
  @State private var toast = ""
  @State private var goPractice = false
  @State private var madePractice: KidPractice?

  @AppStorage("kd.practice.sound") private var soundOn = true
  @AppStorage("kd.practice.autoNext") private var autoNextOn = true
  // 自动读题：进入新题后自动把题目读一遍；答题页里也能随时关掉/打开
  @AppStorage("kd.practice.autoRead") private var autoReadOn = true
  // 出题难度：1 基础 / 2 进阶 / 3 挑战，等级越高越难；记住上次的选择
  @AppStorage("kd.practice.difficulty") private var difficulty = 2
  // 弹窗作答：数学、英语默认开，其他学科默认关；按学科记住上次的选择
  @State private var popupOn = true

  private var api: KidsAPI { KidsAPI(api: m.api) }
  private var current: KidCenter.Subject? { data?.subjects.first { $0.name == subject } }
  private var customRange: (min: Int, max: Int) {
    guard let custom = data?.options.custom else { return (1, 60) }
    return (custom.min, custom.max)
  }
  private var minutes: String {
    if useCustom {
      return "约 \(max(2, Int((Double(count) * 1.6).rounded()))) 分钟"
    }
    return data?.options.counts.first { $0.value == count }?.minutes ?? ""
  }
  private var difficultyOptions: [KidCenter.DifficultyOption] {
    if let list = data?.options.difficulties, !list.isEmpty { return list }
    return [
      KidCenter.DifficultyOption(value: 1, label: "基础", hint: "一步能做出来"),
      KidCenter.DifficultyOption(value: 2, label: "进阶", hint: "要多想一步"),
      KidCenter.DifficultyOption(value: 3, label: "挑战", hint: "多步加易错点"),
    ]
  }

  func load() async {
    do {
      let center: KidCenter = try await api.get("/api/children/\(childId)/practice-center")
      data = center
      UserDefaults.standard.set((center.unfinishedPractices ?? []).reduce(0) { $0 + $1.remaining },
        forKey: PracticeReminder.remainingKey)
      try? await PracticeReminder.refresh()
      if subject.isEmpty || !center.subjects.contains(where: { $0.name == subject }) {
        subject = center.subjects.first?.name ?? ""
      }
      if types.isEmpty {
        types = center.options.types.filter { $0.defaultOn }.map { $0.value }
      }
      if !center.options.counts.contains(where: { $0.value == count }) , !useCustom {
        count = center.options.counts.first?.value ?? 5
      }
      if let list = center.options.difficulties, !list.isEmpty,
         !list.contains(where: { $0.value == difficulty }) {
        difficulty = center.options.difficultyDefault ?? 2
      }
    } catch {
      self.error = error.localizedDescription
    }
  }

  func flash(_ text: String) {
    toast = text
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.4) {
      if toast == text { toast = "" }
    }
  }

  /// 数字键盘没有回车键：点空白、换预设、点出题时都由这里收键盘
  private func dismissKeyboard() {
    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
  }

  private var preparationCount: Int? {
    guard useCustom else { return count }
    guard let value = Int(customText.trimmingCharacters(in: .whitespaces)), value > 0 else { return nil }
    return kidClamp(value, customRange)
  }

  private var preparationKey: String {
    guard let current, data?.capabilities.practiceReady != false,
          scope == "now", let count = preparationCount, count <= 20, !types.isEmpty else { return "" }
    return "\(current.name)/\(count)/\(difficulty)/\(types.sorted().joined(separator: ","))"
  }

  private func prepare() async {
    guard !preparationKey.isEmpty, !busy, let current, let count = preparationCount else { return }
    let order = data?.options.types.map { $0.value } ?? types
    struct Acknowledgment: Decodable { let ok: Bool }
    let _: Acknowledgment? = try? await api.send(
      "/api/children/\(childId)/practices/prepare",
      body: ["subject": current.name, "scope": scope,
             "types": order.filter { types.contains($0) },
             "count": count, "difficulty": difficulty])
  }

  func generate() async {
    if let custom = data?.options.custom {
      if useCustom {
        guard let value = Int(customText.trimmingCharacters(in: .whitespaces)), value > 0 else {
          flash("先填一下要做几题（\(custom.min)~\(custom.max)）")
          return
        }
        count = kidClamp(value, (custom.min, custom.max))
        customText = "\(count)"
      }
    }
    guard let current else {
      flash("先添加一个学科")
      return
    }
    if types.isEmpty {
      flash("至少选一种题型")
      return
    }
    let topic = focus.trimmingCharacters(in: .whitespacesAndNewlines)
    let unitIds = current.units.map(\.id).filter { selectedUnitIds.contains($0) }
    if scope == "special" && unitIds.isEmpty && selectedSources.isEmpty && topic.isEmpty {
      flash("请选择资料或填写要练的知识点")
      return
    }
    dismissKeyboard()
    busy = true
    defer { busy = false }
    genError = ""
    savedNotice = ""
    error = ""
    do {
      let order = data?.options.types.map { $0.value } ?? types
      let picked = order.filter { types.contains($0) }
      var body: [String: Any] = ["subject": current.name, "scope": scope, "types": picked, "count": count,
                                 "difficulty": difficulty, "popup": popupOn]
      if scope == "special" {
        body["unitIds"] = unitIds
        body["sources"] = selectedSources.map(\.payload)
        body["knowledge"] = topic
      }
      let practice: KidPractice = try await api.send(
        "/api/children/\(childId)/practices/generate",
        body: body)
      guard current.name == subject else { await load(); return }
      if let requested = practice.requestedTotal, practice.total < requested {
        partialPractice = practice
        savedNotice = "本次只出好了 \(practice.total)/\(requested) 道题，已保存到待完成练习。"
        await load()
      } else {
        madePractice = practice
        goPractice = true
      }
    } catch let failure as HubError where failure.status == 409 && failure.message.contains("正在后台生成") {
      await load()
    } catch {
      if current.name == subject { genError = error.localizedDescription }
    }
  }

  var body: some View {
    KidBackdrop {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          HStack {
            KidBackButton { presentation.wrappedValue.dismiss() }
            Spacer()
            if let data {
              Text("\(data.child.name) · \(data.child.grade ?? "没填年级")")
                .font(.system(size: 11.5, weight: .semibold)).foregroundColor(KC.sub)
                .padding(.horizontal, 12).padding(.vertical, 7)
                .background(Capsule().fill(Color.white))
            }
          }
            Text("今日练习").font(.system(size: 27, weight: .bold)).foregroundColor(KC.ink)
            PracticeReminderControl()

          if !error.isEmpty { KidErrorCard(text: error) }

          if let data {
            if data.generationPending == true && data.generationSubject == subject {
              KidNotice(text: "题目仍在生成，通过校验后会自动出现在待完成练习。")
            } else if !savedNotice.isEmpty {
              KidNotice(text: savedNotice)
              if let partialPractice {
                Button("先做这 \(partialPractice.total) 题") {
                  madePractice = partialPractice
                  goPractice = true
                }.buttonStyle(KidGhostButtonStyle()).disabled(busy)
              }
            }
              KidSectionTitle(text: "练哪一科？")
              if data.subjects.isEmpty {
                Text("还没有学科。请家长在网页版资料库里新建一个（名字随便写，「数学」「口算」都行）。")
                  .font(.system(size: 13)).foregroundColor(KC.sub)
                  .frame(maxWidth: .infinity, alignment: .leading).kidCard()
              } else {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 168), spacing: 11)], spacing: 11) {
                  ForEach(data.subjects) { item in
                    subjectCard(item)
                  }
                }
              }
              
              
            if data.capabilities.practiceReady == false {
              KidNotice(text: "出题要用网页版「设置 · 模型配置」里的「出题与解析」这一行，现在还没配好，所以只能看进度、暂时不能出题。")
            }

            

            if let current {
              let pending = data.unfinishedPractices?.filter { $0.subject == current.name } ?? []
              if !pending.isEmpty { unfinishedList(pending).id(current.name) }
              subjectDetail(current, data: data)
            }
          } else if error.isEmpty {
            KidLoadingCard(text: "正在打开练习中心…")
          }
        }
        .padding(20)
        .frame(maxWidth: 760)
        .frame(maxWidth: .infinity)
      }
      .onTapGesture { dismissKeyboard() }
    }
    .sheet(item: $sourceDocument) { document in
      NavigationView {
        ScrollView {
          VStack(alignment: .leading, spacing: 14) {
            if let units = document.units, !units.isEmpty {
              Text("单元").font(.headline)
              ForEach(units) { unit in
                practiceSourceRow(unit.name, source: KidPracticeSource(documentId: document.id, unitId: unit.id))
              }
            }
            if !document.pages.isEmpty {
              Text("已标注页面").font(.headline)
              ForEach(document.pages, id: \.self) { page in
                practiceSourceRow("第 \(page) 页", source: KidPracticeSource(documentId: document.id, page: page))
              }
            }
          }.padding(20)
        }
        .navigationTitle(document.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .confirmationAction) {
            Button("完成") { sourceDocument = nil }
          }
        }
      }.navigationViewStyle(.stack)
    }
    .navigationBarHidden(true)
    .task(id: data?.generationPending == true) {
      for _ in 0..<10 {
        guard data?.generationPending == true else { return }
        do { try await Task.sleep(nanoseconds: 2_000_000_000) } catch { return }
        await load()
      }
    }
    .task(id: preparationKey) {
      guard !preparationKey.isEmpty else { return }
      do { try await Task.sleep(nanoseconds: 400_000_000) } catch { return }
      await prepare()
    }
    // 换学科就切回这一科的弹窗偏好（数学、英语默认开，其余默认关）
    .onChange(of: subject) { value in
      popupOn = kidPopupPref(value)
    }
    .onAppear { Task { await load() } }
    .background(
      NavigationLink(
        isActive: $goPractice,
        destination: {
          if let practice = madePractice {
            KidsPracticePage(childId: childId, practiceId: practice.id, titleHint: practice.title)
          }
        },
        label: { EmptyView() }
      )
      .hidden()
    )
    .kidToast($toast)
    // 出题要等模型：整页加一层遮罩，避免以为没点上又重复点
    .overlay {
      if busy {
        ZStack {
          Color.black.opacity(0.18).ignoresSafeArea()
          VStack(spacing: 12) {
            ProgressView()
              .progressViewStyle(CircularProgressViewStyle(tint: KC.sun))
              .scaleEffect(1.25)
            Text("正在出题…").font(.system(size: 16, weight: .bold)).foregroundColor(KC.ink)
            Text("这次要出 \(count) 题，题量多的时候要多等一会儿，先别退出这一页。")
              .font(.system(size: 11.5)).foregroundColor(KC.sub)
              .multilineTextAlignment(.center)
              .frame(maxWidth: 230)
          }
          .padding(.horizontal, 26)
          .padding(.vertical, 22)
          .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color.white))
          .shadow(color: Color.black.opacity(0.14), radius: 18, y: 8)
        }
      }
    }
  }

  private func unfinishedList(_ items: [KidUnfinishedPractice]) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      KidSectionTitle(text: "待完成练习")
      ScrollView(.horizontal, showsIndicators: items.count > 1) {
        LazyHStack(spacing: 10) {
          ForEach(items) { item in
            NavigationLink {
              KidsPracticePage(childId: childId, practiceId: item.id, titleHint: item.title)
            } label: {
              VStack(alignment: .leading, spacing: 5) {
                Text(item.title)
                  .font(.system(size: 14, weight: .semibold)).foregroundColor(KC.ink)
                  .lineLimit(2)
                Text("还剩 \(item.remaining) 道")
                  .font(.system(size: 11)).foregroundColor(KC.sub)
                Spacer(minLength: 0)
                Label("继续做", systemImage: "arrow.right")
                  .font(.system(size: 12, weight: .semibold)).foregroundColor(KC.ink)
              }
              .multilineTextAlignment(.leading)
              .frame(width: 170, height: 86, alignment: .topLeading)
              .kidCard()
            }
            .buttonStyle(.plain)
          }
        }
        .padding(.vertical, 3)
      }
    }
  }

  private func subjectCard(_ item: KidCenter.Subject) -> some View {
    Button {
      guard subject != item.name else { return }
      selectedUnitIds.removeAll()
      selectedSources.removeAll()
      focus = ""
      genError = ""
      savedNotice = ""
      partialPractice = nil
      subject = item.name
      scope = "now"
      Task { await load() }
    } label: {
      VStack(alignment: .leading, spacing: 5) {
        Text(item.name).font(.system(size: 17, weight: .bold)).foregroundColor(KC.ink)
        Text(
          item.current != nil
            ? "在学：\(item.current?.name ?? "")"
            : (item.unitCount ?? 0) > 0 ? "还没标在学单元" : "还没有单元进度"
        )
        .font(.system(size: 10.5)).foregroundColor(KC.sub).lineLimit(1)
        if (item.unresolvedMistakes ?? 0) > 0 {
          Text("\(item.unresolvedMistakes ?? 0) 道待订正")
            .font(.system(size: 10.5, weight: .semibold)).foregroundColor(KC.danger)
        }
        HStack(spacing: 3) {
          ForEach(Array(item.units.prefix(12).enumerated()), id: \.offset) { _, unit in
            Circle().fill((unit.done ?? false) ? KC.mint : unitColor(unit.state)).frame(width: 7, height: 7)
          }
        }
        .padding(.top, 2)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(14)
      .background(
        RoundedRectangle(cornerRadius: 18, style: .continuous)
          .fill(item.name == subject ? Color.white : Color.white.opacity(0.6)))
      .overlay(
        RoundedRectangle(cornerRadius: 18, style: .continuous)
          .stroke(item.name == subject ? KC.sun : KC.line, lineWidth: item.name == subject ? 2 : 1))
    }
    .buttonStyle(.plain)
  }

  private func unitColor(_ state: String) -> Color {
    switch state {
    case "ok": return KC.mint
    case "weak": return KC.pink
    case "now": return KC.sun
    case "doing": return KC.sky
    default: return KC.line
    }
  }

  @ViewBuilder
  private func subjectDetail(_ current: KidCenter.Subject, data: KidCenter) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text("当前在学").font(.system(size: 11, weight: .semibold)).foregroundColor(KC.sub)
      Text(current.current?.name ?? "还没标出在学单元")
        .font(.system(size: 17, weight: .bold)).foregroundColor(KC.ink)
      GeometryReader { proxy in
        ZStack(alignment: .leading) {
          Capsule().fill(KC.sunSoft)
          Capsule().fill(KC.sun)
            .frame(width: proxy.size.width * fraction(current))
        }
      }
      .frame(height: 8)
      .padding(.vertical, 4)
      Text(
        (current.unitCount ?? 0) > 0
          ? "教材进度 \(learnedCount(current)) / \(current.unitCount ?? 0) 课 · 已学完 \(current.doneCount ?? 0) 课 · 平均掌握度 \(current.avgMastery ?? 0)%"
          : "这个学科还没有单元"
      )
      .font(.system(size: 11)).foregroundColor(KC.sub)
      Text("进度来源：\(current.sourceLabel ?? "还没识别过教材目录")")
        .font(.system(size: 10.5)).foregroundColor(KC.sub)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .kidCard()

    NavigationLink {
      KidsQuestionBankHub(childId: childId, initialSubject: current.name)
    } label: {
      Label("学科题库 · 组卷与待复习", systemImage: "books.vertical")
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .buttonStyle(KidGhostButtonStyle())

    KidSectionTitle(text: "出题范围", note: "选一种")
    VStack(spacing: 8) {
      ForEach(data.options.scopes.filter { $0.value != "pages" }) { option in
        let blocked = option.value == "mistake" && (current.unresolvedMistakes ?? 0) == 0
        Button {
          if blocked {
            flash("\(option.label)：这个学科还没有待订正的错题")
          } else {
            scope = option.value
          }
        } label: {
          HStack {
            VStack(alignment: .leading, spacing: 2) {
              Text(option.label).font(.system(size: 14, weight: .semibold)).foregroundColor(KC.ink)
              Text(blocked ? "现在没有待订正的错题" : scopeHint(option.value))
                .font(.system(size: 10.5)).foregroundColor(KC.sub)
            }
            Spacer()
            Image(systemName: scope == option.value ? "checkmark.circle.fill" : "circle")
              .font(.system(size: 18))
              .foregroundColor(scope == option.value ? KC.sun : KC.line)
          }
          .padding(12)
          .background(
            RoundedRectangle(cornerRadius: 15, style: .continuous)
              .fill(scope == option.value ? KC.sunSoft : Color.white))
          .overlay(
            RoundedRectangle(cornerRadius: 15, style: .continuous)
              .stroke(scope == option.value ? KC.sun : KC.line, lineWidth: 1.2))
        }
        .buttonStyle(.plain)
        .opacity(blocked ? 0.65 : 1)
      }
    }

    if scope == "special" {
      VStack(alignment: .leading, spacing: 10) {
        Text("专项练习 · \(current.name)").font(.headline).foregroundColor(KC.ink)
        Text("练习范围")
          .font(.system(size: 14, weight: .semibold)).foregroundColor(KC.ink)
        if let libraries = current.libraries {
          if libraries.isEmpty {
            Text("当前学科暂无知识库").foregroundColor(KC.sub)
          }
          ForEach(libraries) { library in
            Text(library.name).font(.subheadline.weight(.semibold))
            if library.documents.isEmpty {
              Text("暂无可出题的资料").font(.footnote).foregroundColor(KC.sub)
            }
            ForEach(library.documents) { document in
              if !document.pages.isEmpty || !(document.units ?? []).isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                  Button {
                    dismissKeyboard()
                    sourceDocument = document
                  } label: {
                    HStack {
                      Text(document.title).foregroundColor(KC.ink)
                      Spacer()
                      Image(systemName: "chevron.right").foregroundColor(KC.sub)
                    }.contentShape(Rectangle())
                  }.buttonStyle(.plain)
                  let picked = selectedSourceLabels(document)
                  if !picked.isEmpty {
                    Text(picked.joined(separator: "、")).font(.footnote).foregroundColor(KC.sub)
                  }
                }
              } else {
                practiceSourceRow(document.title, source: KidPracticeSource(documentId: document.id))
              }
            }
          }
        } else {
          ForEach(current.units) { unit in
            Button {
              if selectedUnitIds.contains(unit.id) {
                selectedUnitIds.remove(unit.id)
              } else if selectedUnitIds.count < 12 {
                selectedUnitIds.insert(unit.id)
              } else {
                flash("最多选 12 个单元")
              }
            } label: {
              HStack {
                Text(unit.name).foregroundColor(KC.ink)
                Spacer()
                Image(systemName: selectedUnitIds.contains(unit.id) ? "checkmark.square.fill" : "square")
                  .foregroundColor(selectedUnitIds.contains(unit.id) ? KC.ink : KC.sub)
              }
              .padding(.vertical, 5)
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(selectedUnitIds.contains(unit.id) ? .isSelected : [])
          }
        }
        TextField("补充知识点（可选）", text: $focus)
          .textFieldStyle(.roundedBorder)
          .onChange(of: focus) { value in
            if value.utf16.count > 30 { focus = String(decoding: value.utf16.prefix(30), as: UTF16.self) }
          }
      }
      .kidCard()
    }

    KidSectionTitle(text: "题型", note: "可多选，按勾选的种类分配")
    LazyVGrid(columns: [GridItem(.adaptive(minimum: 86), spacing: 8)], spacing: 8) {
      ForEach(data.options.types) { option in
        let on = types.contains(option.value)
        Button {
          if on { types.removeAll { $0 == option.value } } else { types.append(option.value) }
        } label: {
          Text(option.label)
            .font(.system(size: 12.5, weight: on ? .bold : .medium))
            .foregroundColor(on ? KC.ink : KC.sub)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 9)
            .background(Capsule().fill(on ? KC.sun : Color.white))
            .overlay(Capsule().stroke(on ? Color.clear : KC.line, lineWidth: 1.1))
        }
        .buttonStyle(.plain)
      }
    }

    KidSectionTitle(text: "难度", note: "等级越高，难度越大")
    HStack(spacing: 8) {
      ForEach(difficultyOptions) { option in
        let on = difficulty == option.value
        Button {
          difficulty = option.value
        } label: {
          VStack(spacing: 3) {
            Text(option.label)
              .font(.system(size: 12.5, weight: on ? .bold : .medium))
              .foregroundColor(KC.ink)
            Text(option.hint ?? "")
              .font(.system(size: 9.5))
              .foregroundColor(KC.sub)
              .multilineTextAlignment(.center)
              .lineLimit(2)
              .frame(maxWidth: .infinity, minHeight: 24)
          }
          .padding(.vertical, 8)
          .padding(.horizontal, 4)
          .frame(maxWidth: .infinity)
          .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
              .fill(on ? KC.sun : Color.white))
          .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
              .stroke(on ? Color.clear : KC.line, lineWidth: 1.1))
        }
        .buttonStyle(.plain)
      }
    }

    KidSectionTitle(text: "题量", note: "也可以自己填")
    HStack(spacing: 5) {
      ForEach(data.options.counts) { option in
        Button {
          dismissKeyboard()
          useCustom = false
          count = option.value
        } label: {
          VStack(spacing: 1) {
            Text("\(option.value) 题").font(.system(size: 12.5, weight: !useCustom && count == option.value ? .bold : .medium))
            Text(option.minutes ?? "").font(.system(size: 9))
          }
          .foregroundColor(KC.ink)
          .frame(maxWidth: .infinity)
          .padding(.vertical, 8)
          .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
              .fill(!useCustom && count == option.value ? Color.white : Color.clear))
          .shadow(color: (!useCustom && count == option.value) ? Color.black.opacity(0.07) : Color.clear, radius: 6, y: 3)
        }
        .buttonStyle(.plain)
      }
      Button {
        useCustom = true
        if customText.isEmpty { customText = "\(count)" }
      } label: {
        VStack(spacing: 1) {
          Text("自定义").font(.system(size: 12.5, weight: useCustom ? .bold : .medium))
          Text("\(customRange.min)~\(customRange.max) 题").font(.system(size: 9))
        }
        .foregroundColor(KC.ink)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
        .background(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .fill(useCustom ? Color.white : Color.clear))
        .shadow(color: useCustom ? Color.black.opacity(0.07) : Color.clear, radius: 6, y: 3)
      }
      .buttonStyle(.plain)
    }
    .padding(4)
    .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color(red: 0.945, green: 0.918, blue: 0.859)))

    if useCustom {
      HStack(spacing: 10) {
        TextField("\(customRange.min)~\(customRange.max)", text: $customText)
          .keyboardType(.numberPad)
          .font(.system(size: 20, weight: .bold))
          .multilineTextAlignment(.center)
          .frame(width: 96)
          .padding(.vertical, 9)
          .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white))
          .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
              .stroke(KC.sun, lineWidth: 1.6))
          .onChange(of: customText) { value in
            let digits = String(value.filter(\.isNumber).prefix(2))
            if digits != value { customText = digits }
            if let number = Int(digits), number > 0 {
              count = kidClamp(number, customRange)
            }
          }
        Text("题").font(.system(size: 13)).foregroundColor(KC.sub)
        Spacer()
        Text(minutes).font(.system(size: 11.5)).foregroundColor(KC.sub)
      }
      .padding(.bottom, 4)
    }

    VStack(spacing: 0) {
      prefRow(
        title: "弹窗作答",
        note: "题目和作答区放进弹窗；做题时也能随时切回页面",
        on: Binding(
          get: { popupOn },
          set: { value in
            popupOn = value
            kidWritePopupPref(subject, value)
          }))
      Divider().background(KC.line)
      prefRow(title: "声音反馈", note: "答对、答错都有提示音和语音", on: $soundOn)
      Divider().background(KC.line)
      prefRow(title: "自动读题", note: "进入新题后自动读一遍题目，答题页也能随时关", on: $autoReadOn)
      Divider().background(KC.line)
      prefRow(title: "答对自动下一题", note: "答对后约 2 秒自动跳到下一题", on: $autoNextOn)
    }
    .padding(.horizontal, 16)
    .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color.white))

    if scope == "special" {
      let files = Set(selectedSources.map(\.documentId)).count
      Text("已选 \(files) 份资料 · \(selectedSources.count + selectedUnitIds.count) 个范围")
        .font(.footnote).foregroundColor(KC.sub).frame(maxWidth: .infinity, alignment: .leading)
    }

    Button {
      Task { await generate() }
    } label: {
      Text(busy ? "正在出题…" : scope == "special" ? "开始出题" : "按进度出题")
    }
    .buttonStyle(KidPrimaryButtonStyle(disabled: busy || data.capabilities.practiceReady == false))
    .disabled(busy || data.capabilities.practiceReady == false)
    .padding(.top, 4)

    if !minutes.isEmpty {
      Text("\(minutes)就能做完").font(.system(size: 11.5)).foregroundColor(KC.sub)
        .frame(maxWidth: .infinity)
    }

    if !genError.isEmpty {
      VStack(alignment: .leading, spacing: 6) {
        Text("出题没成功").font(.system(size: 14, weight: .bold)).foregroundColor(KC.danger)
        Text(genError).font(.system(size: 12)).foregroundColor(KC.ink)
        Text("刚才的设置都还在，点一下再试。").font(.system(size: 11.5)).foregroundColor(KC.sub)
        Button(busy ? "正在重新出题…" : "再试一次") { Task { await generate() } }
          .buttonStyle(KidGhostButtonStyle())
          .disabled(busy)
          .padding(.top, 2)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(14)
      .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color.white))
    }

    let pendingIds = Set(data.unfinishedPractices?.map(\.id) ?? [])
    if let recent = current.recentPractices?.filter({ !pendingIds.contains($0.id) }), !recent.isEmpty {
      KidSectionTitle(text: "这一科最近练的")
      VStack(spacing: 0) {
        ForEach(Array(recent.prefix(8).enumerated()), id: \.offset) { index, item in
          NavigationLink {
            KidsPracticePage(childId: childId, practiceId: item.id, titleHint: item.title)
          } label: {
            HStack {
              VStack(alignment: .leading, spacing: 3) {
                Text(item.title ?? "\(item.subject ?? "")练习")
                  .font(.system(size: 13.5, weight: .semibold)).foregroundColor(KC.ink)
                Text(
                  "\(item.scopeLabel ?? "") · \(item.total) 题 · 对 \(item.correct)"
                    + (item.skipped > 0 ? " · 跳过 \(item.skipped)" : "")
                    + ((item.finished ?? false) ? "" : " · 没做完")
                )
                .font(.system(size: 10.5)).foregroundColor(KC.sub)
              }
              Spacer()
              Text(kidDateShort(item.createdAt))
                .font(.system(size: 10.5, weight: .medium)).foregroundColor(KC.sub)
            }
            .padding(.vertical, 11)
          }
          .buttonStyle(.plain)
          if index < min(recent.count, 8) - 1 { Divider().background(KC.line) }
        }
      }
      .padding(.horizontal, 16)
      .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color.white))
    }
  }

  private func scopeHint(_ value: String) -> String {
    switch value {
    case "now": return "只练标记为「在学」的单元"
    case "weak": return "根据掌握度和待订正错题补弱"
    case "mix": return "已学完的单元出复习题，正在学的出新题"
    case "mistake": return "用待订正错题的考点出同类变式"
    case "special": return "多选单元，或填写指定知识点"
    default: return ""
    }
  }

  /// 教材进度：家长标了「已学完」的 + 练到掌握的，两边都算学过
  private func selectedSourceLabels(_ document: KidPracticeLibrary.Document) -> [String] {
    let units = (document.units ?? []).filter {
      selectedSources.contains(KidPracticeSource(documentId: document.id, unitId: $0.id))
    }.map(\.name)
    let pages = document.pages.filter {
      selectedSources.contains(KidPracticeSource(documentId: document.id, page: $0))
    }.map { "第 \($0) 页" }
    return units + pages
  }

  private func practiceSourceRow(_ title: String, source: KidPracticeSource) -> some View {
    Button {
      if selectedSources.contains(source) {
        selectedSources.remove(source)
      } else if selectedSources.count < 12 {
        selectedSources.insert(source)
      } else {
        flash("最多选择 12 项资料")
      }
    } label: {
      HStack {
        Text(title)
        Spacer()
        Image(systemName: selectedSources.contains(source) ? "checkmark.square.fill" : "square")
      }
      .foregroundColor(KC.ink)
      .padding(.vertical, 5)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selectedSources.contains(source) ? .isSelected : [])
  }

  private func learnedCount(_ subject: KidCenter.Subject) -> Int {
    subject.units.filter { ($0.done ?? false) || $0.state == "ok" }.count
  }

  private func fraction(_ subject: KidCenter.Subject) -> CGFloat {
    guard let total = subject.unitCount, total > 0 else { return 0 }
    return CGFloat(learnedCount(subject)) / CGFloat(total)
  }

  private func prefRow(title: String, note: String, on: Binding<Bool>) -> some View {
    HStack {
      VStack(alignment: .leading, spacing: 2) {
        Text(title).font(.system(size: 13.5, weight: .semibold)).foregroundColor(KC.ink)
        Text(note).font(.system(size: 10.5)).foregroundColor(KC.sub)
      }
      Spacer()
      Button {
        on.wrappedValue.toggle()
        if !on.wrappedValue { KidVoice.shared.stop() }
      } label: {
        ZStack(alignment: on.wrappedValue ? .trailing : .leading) {
          Capsule().fill(on.wrappedValue ? KC.mint : Color(red: 0.85, green: 0.85, blue: 0.83))
            .frame(width: 46, height: 27)
          Circle().fill(Color.white).frame(width: 23, height: 23).padding(2)
            .shadow(color: Color.black.opacity(0.12), radius: 2, y: 1)
        }
      }
      .buttonStyle(.plain)
    }
    .padding(.vertical, 11)
  }
}

// MARK: - 练习页

struct KidsPracticePage: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.presentationMode) private var presentation
  let childId: String
  let practiceId: String
  var titleHint: String? = nil

  @State private var data: KidPractice?
  @State private var index = 0
  @State private var busy = false
  @State private var error = ""
  @State private var toast = ""
  @State private var picked: String?
  @State private var multiPicked: [String] = []
  @State private var blanks: [String] = []
  @State private var pairs: [Int: Int] = [:]
  @State private var pairPick: Int?
  @State private var shortText = ""
  @State private var feedback: KidFeedback?
  @State private var feedbackSeq = 0
  @State private var explanationIndex: Int?
  @State private var summary = false
  // 弹窗作答：进页时按这份练习的出题配置打开；顶部 ⇄ 可以随时切回页面
  @State private var popupOpen = false
  @State private var autoGoing = false
  @State private var autoFrac: CGFloat = 0
  @State private var autoTask: Task<Void, Never>?
  // 当前正在填的空：键盘上「下一个 / 提交答案」跟着它走
  @FocusState private var blankFocus: Int?

  @AppStorage("kd.practice.sound") private var soundOn = true
  @AppStorage("kd.practice.autoNext") private var autoNextOn = true
  @AppStorage("kd.practice.autoRead") private var autoReadOn = true

  private var api: KidsAPI { KidsAPI(api: m.api) }
  private var question: KidQuestion? {
    guard let data, data.questions.indices.contains(index) else { return nil }
    return data.questions[index]
  }
  private var hasPending: Bool { (data?.pending ?? 0) > 0 }
  private var waitingGrade: Bool {
    guard let q = question else { return false }
    return q.type == "short" && q.statusOrEmpty.isEmpty && !(q.userAnswer ?? "").isEmpty
  }
  private var displayFeedback: KidFeedback? {
    if let feedback { return feedback }
    guard let q = question else { return nil }
    switch q.statusOrEmpty {
    case "right":
      return KidFeedback(correct: true, pending: false, skipped: false, answer: q.answer ?? "", explain: q.explain ?? "")
    case "wrong":
      return KidFeedback(correct: false, pending: false, skipped: false, answer: q.answer ?? "", explain: q.explain ?? "")
    case "skipped":
      return KidFeedback(correct: false, pending: false, skipped: true, answer: q.answer ?? "", explain: q.explain ?? "")
    default:
      if q.type == "short", !(q.userAnswer ?? "").isEmpty {
        return KidFeedback(correct: false, pending: true, skipped: false, answer: q.answer ?? "", explain: q.explain ?? "")
      }
      return nil
    }
  }

  var body: some View {
    KidBackdrop {
      ScrollViewReader { scroller in
        ScrollView {
          VStack(alignment: .leading, spacing: 12) {
            header
            if !error.isEmpty { KidErrorCard(text: error) }
            if let data {
              if summary {
                summaryView(data)
              } else if let question {
                if popupOpen {
                  // 弹窗作答：题目都收进下面的浮层，这里给个安静的空状态
                  popupPlaceholder(data)
                } else {
                  cite(data)
                  starsRow(data)
                  questionCard(question, data: data)
                  if let fb = displayFeedback {
                    feedbackView(fb, question: question, data: data).id("feedback")
                  }
                  finishEarlyButton()
                }
              }
            } else if error.isEmpty {
              KidLoadingCard(text: "正在打开练习…")
            }
          }
          .padding(20)
          // iPad 上答题区尽量大：内容放宽到 960，手机宽度不受影响
          .frame(maxWidth: 960)
          .frame(maxWidth: .infinity)
        }
        .dismissKeyboardOnScroll()
        .onChange(of: feedbackSeq) { _ in
          withAnimation(.easeOut(duration: 0.25)) {
            scroller.scrollTo("feedback", anchor: .bottom)
          }
        }
        .onChange(of: blankFocus) { target in
          // 键盘避让：焦点换到哪个空，就把它滚进屏幕中间
          guard let target else { return }
          withAnimation(.easeOut(duration: 0.2)) {
            scroller.scrollTo("kid-blank-\(target)", anchor: .center)
          }
        }
      }
    }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      if !popupOpen, !summary, let data, let question {
        answerBar(question, data: data)
      }
    }
    .navigationBarHidden(true)
    .onChange(of: index) { _ in explanationIndex = nil }
    .task(id: data.map { "\($0.answered ?? 0):\($0.skipped):\($0.finished == true)" }) {
      guard let data else { return }
      await PracticeReminder.updateProgress(completed: (data.answered ?? 0) + data.skipped,
        total: data.total, finished: data.finished == true)
    }
    .task { await load() }
    .onDisappear {
      autoTask?.cancel()
      KidVoice.shared.stop()
    }
    .toolbar {
      ToolbarItemGroup(placement: .keyboard) {
        Spacer()
        if !summary, let q = question, q.type == "fill", q.statusOrEmpty.isEmpty {
          // 多空填空：还没填到最后一个空时显示「下一个」，到最后一个（或只有一个空）显示「提交答案」
          let lastBlank = max((q.blanks ?? []).count - 1, 0)
          let focused = blankFocus ?? lastBlank
          let onLast = focused >= lastBlank
          Button(busy ? "正在判…" : (onLast ? "提交答案" : "下一个")) {
            if onLast {
              Task { await submitBlanks() }
            } else {
              blankFocus = min(focused + 1, lastBlank)
            }
          }
          .font(.system(size: 16, weight: .bold))
          .disabled(busy)
        } else {
          Button("完成") { hideKeyboard() }
        }
      }
    }
    .overlay {
      if popupOpen, !summary, let data, let question {
        popupLayer(data: data, question: question)
      }
    }
    .kidToast($toast)
  }

  private var header: some View {
    HStack(spacing: 10) {
      KidBackButton { presentation.wrappedValue.dismiss() }
      VStack(alignment: .leading, spacing: 1) {
        Text(data?.title ?? titleHint ?? "今日练习")
          .font(.system(size: 17, weight: .bold)).foregroundColor(KC.ink).lineLimit(1)
        if data != nil {
          Text("\(data?.subject ?? "") · 共 \(data?.total ?? 0) 题")
            .font(.system(size: 10.5)).foregroundColor(KC.sub)
        }
      }
      Spacer()
      // 弹窗作答与页面作答来回切：只影响这一刻的展示，答案不丢
      if data != nil, !summary {
        Button {
          popupOpen.toggle()
        } label: {
          Image(systemName: popupOpen ? "arrow.left.arrow.right.circle.fill" : "arrow.left.arrow.right")
            .font(.system(size: 15, weight: .semibold))
            .foregroundColor(popupOpen ? KC.ink : KC.sub)
            .frame(width: 36, height: 36)
            .background(Circle().fill(Color.white))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(popupOpen ? "切回页面作答" : "切到弹窗作答")
      }
      Button {
        soundOn.toggle()
        if !soundOn { KidVoice.shared.stop() }
      } label: {
        Image(systemName: soundOn ? "speaker.wave.2.fill" : "speaker.slash.fill")
          .font(.system(size: 14, weight: .semibold))
          .foregroundColor(soundOn ? KC.ink : KC.sub)
          .frame(width: 36, height: 36)
          .background(Circle().fill(Color.white))
      }
      .buttonStyle(.plain)
      .accessibilityLabel("声音反馈")
      // 答题页里的自动读题开关：关掉后后面不再读题，再点一下就恢复
      Button {
        autoReadOn.toggle()
        if autoReadOn {
          if !summary, let q = question { listenQuestion(q) }
          flash("每道新题都会自动读题了")
        } else {
          KidVoice.shared.stop()
          flash("后面不再自动读题，点这个按钮还能打开")
        }
      } label: {
        Image(systemName: autoReadOn ? "text.bubble.fill" : "text.bubble")
          .font(.system(size: 14, weight: .semibold))
          .foregroundColor(autoReadOn ? KC.ink : KC.sub)
          .frame(width: 36, height: 36)
          .background(Circle().fill(Color.white))
      }
      .buttonStyle(.plain)
      .accessibilityLabel("自动读题")
      if let data {
        Text("\(progressAnswered(data))/\(data.total)")
          .font(.system(size: 11.5, weight: .bold)).foregroundColor(KC.sub)
          .padding(.horizontal, 10).padding(.vertical, 6)
          .background(Capsule().fill(Color.white))
      }
    }
  }

  private func progressAnswered(_ practice: KidPractice) -> Int {
    practice.questions.filter { $0.statusOrEmpty == "right" || $0.statusOrEmpty == "wrong" }.count
  }

  /// 弹窗作答时页面上留的占位：题目本身在浮层里
  private func popupPlaceholder(_ practice: KidPractice) -> some View {
    VStack(spacing: 10) {
      Image(systemName: "rectangle.on.rectangle")
        .font(.system(size: 30, weight: .medium))
        .foregroundColor(KC.sun)
      Text("正在弹窗作答")
        .font(.system(size: 16, weight: .bold)).foregroundColor(KC.ink)
      Text("题目和作答区都在弹窗里，点右上角 ⇄ 可以切回整页作答。")
        .font(.system(size: 11.5)).foregroundColor(KC.sub)
        .multilineTextAlignment(.center)
        .frame(maxWidth: 300)
      Text("第 \(index + 1) / \(practice.total) 题")
        .font(.system(size: 12, weight: .semibold)).foregroundColor(KC.sub)
        .padding(.horizontal, 12).padding(.vertical, 5)
        .background(Capsule().fill(Color.white))
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 46)
    .kidCard()
  }

  @ViewBuilder
  private func finishEarlyButton() -> some View {
    if hasPending && !waitingGrade {
      Button {
        Task { await finishNow() }
      } label: {
        Text(busy ? "正在交卷…" : "还没做完，提前交卷")
          .font(.system(size: 12.5, weight: .semibold)).foregroundColor(KC.sub)
      }
      .buttonStyle(.plain)
      .frame(maxWidth: .infinity)
      .disabled(busy)
    }
  }

  /// 弹窗作答层：题目、作答区、反馈和底部操作都在这块浮层里，背景压暗
  private func popupLayer(data: KidPractice, question: KidQuestion) -> some View {
    ZStack {
      Color.black.opacity(0.42).ignoresSafeArea()
      VStack(spacing: 0) {
        HStack(spacing: 8) {
          Text("弹窗作答")
            .font(.system(size: 11.5, weight: .bold)).foregroundColor(KC.ink)
            .padding(.horizontal, 10).padding(.vertical, 5)
            .background(Capsule().fill(KC.sunSoft))
          Text("第 \(index + 1) / \(data.total) 题")
            .font(.system(size: 11.5, weight: .semibold)).foregroundColor(KC.sub)
          Spacer()
          Button {
            popupOpen = false
          } label: {
            HStack(spacing: 4) {
              Image(systemName: "arrow.left.arrow.right").font(.system(size: 10.5, weight: .bold))
              Text("页面作答").font(.system(size: 12, weight: .bold))
            }
            .foregroundColor(Color(red: 0.243, green: 0.427, blue: 0.714))
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(Capsule().fill(KC.skySoft))
          }
          .buttonStyle(.plain)
          Button {
            popupOpen = false
          } label: {
            Image(systemName: "xmark")
              .font(.system(size: 12, weight: .bold)).foregroundColor(KC.sub)
              .frame(width: 30, height: 30)
              .background(Circle().fill(Color.white))
              .shadow(color: Color.black.opacity(0.06), radius: 4, y: 1)
          }
          .buttonStyle(.plain)
          .accessibilityLabel("收起弹窗，切回页面作答")
        }
        .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 10)
        Divider().background(KC.line)
        ScrollViewReader { scroller in
          ScrollView {
            VStack(alignment: .leading, spacing: 12) {
              questionCard(question, data: data)
              if let fb = displayFeedback {
                feedbackView(fb, question: question, data: data).id("feedback")
              }
              finishEarlyButton()
            }
            .padding(16)
            .frame(maxWidth: 960)
            .frame(maxWidth: .infinity)
          }
          .dismissKeyboardOnScroll()
          .onChange(of: feedbackSeq) { _ in
            withAnimation(.easeOut(duration: 0.25)) {
              scroller.scrollTo("feedback", anchor: .bottom)
            }
          }
          .onChange(of: blankFocus) { target in
            guard let target else { return }
            withAnimation(.easeOut(duration: 0.2)) {
              scroller.scrollTo("kid-blank-\(target)", anchor: .center)
            }
          }
        }
        answerBar(question, data: data)
      }
      .background(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(KC.cream))
      .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
      .shadow(color: Color.black.opacity(0.24), radius: 30, y: 12)
      .padding(.horizontal, 12)
      .padding(.top, 44)
      .padding(.bottom, 12)
    }
  }

  private func cite(_ practice: KidPractice) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      Text("\(practice.scopeLabel ?? "练习")\(practice.knowledge?.isEmpty == false ? " · \(practice.knowledge!)" : "")")
        .font(.system(size: 12.5, weight: .semibold)).foregroundColor(KC.ink)
      Text("\(practice.subject ?? "练习") · 难度 \(practice.difficultyLabel ?? "进阶") · 共 \(practice.total) 题")
        .font(.system(size: 10.5)).foregroundColor(KC.sub)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(12)
    .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white.opacity(0.8)))
  }

  private func starsRow(_ practice: KidPractice) -> some View {
    // 题多的时候星星只占一行，横着滑；当前题的星星自动滑到中间
    ScrollViewReader { strip in
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 4) {
          ForEach(Array(practice.questions.enumerated()), id: \.offset) { order, item in
            Button {
              jump(order)
            } label: {
              starIcon(item, current: order == index)
            }
            .buttonStyle(.plain)
            .id(order)
          }
        }
        .padding(.horizontal, 2)
        .padding(.vertical, 2)
      }
      .onAppear {
        DispatchQueue.main.async {
          strip.scrollTo(index, anchor: .center)
        }
      }
      .onChange(of: index) { value in
        withAnimation(.easeOut(duration: 0.2)) {
          strip.scrollTo(value, anchor: .center)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder
  private func starIcon(_ item: KidQuestion, current: Bool) -> some View {
    let pending = item.type == "short" && item.statusOrEmpty.isEmpty && !(item.userAnswer ?? "").isEmpty
    Image(
      systemName: item.statusOrEmpty == "right"
        ? "star.fill" : pending ? "star.leadinghalf.filled" : item.statusOrEmpty.isEmpty ? "star" : "star.fill"
    )
    .font(.system(size: current ? 19 : 16, weight: .medium))
    .foregroundColor(
      item.statusOrEmpty == "right"
        ? KC.sun
        : item.statusOrEmpty == "wrong" ? KC.danger
        : item.statusOrEmpty == "skipped" ? Color(red: 0.78, green: 0.76, blue: 0.72)
        : pending ? KC.sky
        : current ? KC.ink : Color(red: 0.85, green: 0.82, blue: 0.76))
    .frame(width: 26, height: 26)
    .overlay(
      Circle().stroke(current ? KC.ink.opacity(0.18) : Color.clear, lineWidth: 1.2)
    )
  }

  @ViewBuilder
  private func questionCard(_ question: KidQuestion, data: KidPractice) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 6) {
        Text(isCompareSymbolQuestion(question) ? "比大小" : kidTypeName(question.type))
          .font(.system(size: 10, weight: .bold)).foregroundColor(KC.ink)
          .padding(.horizontal, 8).padding(.vertical, 4)
          .background(Capsule().fill(typeColor(question.type)))
        if let unit = question.unitName, !unit.isEmpty {
          Text(unit).font(.system(size: 10)).foregroundColor(KC.sub).lineLimit(1)
        }
        Spacer()
        Text("第 \(index + 1)/\(data.total) 题")
          .font(.system(size: 10.5, weight: .semibold)).foregroundColor(KC.sub)
        Button {
          listenQuestion(question)
        } label: {
          Label("听题", systemImage: "speaker.wave.1.fill")
            .font(.system(size: 10.5, weight: .semibold)).foregroundColor(KC.sub)
            .padding(.horizontal, 8).padding(.vertical, 4)
            .background(Capsule().fill(KC.cream))
        }
        .buttonStyle(.plain)
      }

      if question.type == "fill" {
        fillStem(question)
      } else {
        Text(question.q)
          .font(.system(size: 21, weight: .medium))
          .foregroundColor(KC.ink)
          .fixedSize(horizontal: false, vertical: true)
          .lineSpacing(4)
      }

      if isCompareSymbolQuestion(question) {
        compareView(question)
      } else if question.type == "choice" || question.type == "multi" {
        optionsView(question)
      } else if question.type == "judge" {
        judgeView(question)
      } else if question.type == "short" {
        shortView(question)
      } else if question.type == "match" {
        matchView(question)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .kidCard(padding: 16)
  }

  private func typeColor(_ type: String) -> Color {
    switch type {
    case "multi": return KC.skySoft
    case "fill": return KC.mintSoft
    case "judge": return KC.violetSoft
    case "match": return KC.pinkSoft
    case "short": return KC.sunSoft
    default: return KC.sunSoft
    }
  }

  // MARK: 单选题 / 多选题

  @ViewBuilder
  private func optionsView(_ question: KidQuestion) -> some View {
    let locked = !question.statusOrEmpty.isEmpty || busy
    if question.optionsOrEmpty.isEmpty {
      KidErrorCard(text: "这道题的选项没带出来，点「先跳过」换下一题。")
    } else {
      VStack(spacing: 8) {
        ForEach(Array(question.optionsOrEmpty.enumerated()), id: \.offset) { order, option in
          Button {
            guard !locked else { return }
            if question.type == "multi" {
              if multiPicked.contains(option) {
                multiPicked.removeAll { $0 == option }
              } else {
                multiPicked.append(option)
              }
              return
            }
            picked = option
          } label: {
            HStack(spacing: 10) {
              if question.type == "multi" {
                Text(multiPicked.contains(option) ? "✓" : "")
                  .font(.system(size: 12, weight: .bold))
                  .foregroundColor(.white)
                  .frame(width: 22, height: 22)
                  .background(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                      .fill(multiPicked.contains(option) ? KC.mint : Color.clear))
                  .overlay(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                      .stroke(multiPicked.contains(option) ? KC.mint : KC.line, lineWidth: 1.5))
              } else {
                Text(String(Array("ABCDEFGH")[min(order, 7)]))
                  .font(.system(size: 12, weight: .bold)).foregroundColor(KC.sub)
                  .frame(width: 24, height: 24)
                  .background(Circle().fill(KC.cream))
              }
              Text(option).font(.system(size: 17, weight: .medium)).foregroundColor(KC.ink)
              Spacer()
            }
            .padding(.horizontal, 12).padding(.vertical, 11)
            .background(
              RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(optionBg(question, option)))
            .overlay(
              RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(optionBorder(question, option), lineWidth: 1.4))
          }
          .buttonStyle(.plain)
          .disabled(locked && optionState(question, option).isEmpty)
        }
      }
    }
  }

  private func optionState(_ question: KidQuestion, _ option: String) -> String {
    if question.statusOrEmpty.isEmpty {
      if question.type == "multi" { return multiPicked.contains(option) ? "picked" : "" }
      return picked == option ? "picked" : ""
    }
    if question.statusOrEmpty == "skipped" { return "" }
    if kidOptionPicked(option, question.answer ?? "") { return "right" }
    if kidOptionPicked(option, question.userAnswer ?? "") { return "wrong" }
    return ""
  }

  private func optionBg(_ question: KidQuestion, _ option: String) -> Color {
    switch optionState(question, option) {
    case "right": return KC.mintSoft
    case "wrong": return KC.dangerSoft
    case "picked": return KC.sunSoft
    default: return Color.white
    }
  }

  private func optionBorder(_ question: KidQuestion, _ option: String) -> Color {
    switch optionState(question, option) {
    case "right": return KC.mint
    case "wrong": return KC.danger
    case "picked": return KC.sun
    default: return KC.line
    }
  }

  // MARK: 比大小

  /// 比大小题：选项就是 >、<、=，用三枚大符号按钮作答，不套 A/B/C 字母
  private func isCompareSymbolQuestion(_ question: KidQuestion) -> Bool {
    guard question.type == "choice" || question.type == "multi" else { return false }
    let symbols = question.optionsOrEmpty.map { $0.trimmingCharacters(in: .whitespaces) }
    let allowed = [">", "<", "=", "＞", "＜", "＝"]
    return symbols.count >= 2 && symbols.count <= 3 && symbols.allSatisfy { allowed.contains($0) }
  }

  @ViewBuilder
  private func compareView(_ question: KidQuestion) -> some View {
    let locked = !question.statusOrEmpty.isEmpty || busy
    HStack(spacing: 10) {
      ForEach(Array(question.optionsOrEmpty.enumerated()), id: \.offset) { _, option in
        Button {
          guard !locked else { return }
          picked = option
        } label: {
          Text(option)
            .font(.system(size: 30, weight: .bold, design: .rounded))
            .foregroundColor(KC.ink)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 17)
            .background(
              RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(optionState(question, option) == "right" ? KC.mintSoft
                      : optionState(question, option) == "wrong" ? KC.dangerSoft
                      : optionState(question, option) == "picked" ? KC.sunSoft : Color.white))
            .overlay(
              RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(
                  optionState(question, option) == "right" ? KC.mint
                    : optionState(question, option) == "wrong" ? KC.danger
                    : optionState(question, option) == "picked" ? KC.sun : KC.line,
                  lineWidth: 1.5))
        }
        .buttonStyle(.plain)
        .disabled(locked && optionState(question, option).isEmpty)
      }
    }
  }

  // MARK: 判断题

  @ViewBuilder
  private func judgeView(_ question: KidQuestion) -> some View {
    let locked = !question.statusOrEmpty.isEmpty || busy
    HStack(spacing: 10) {
      ForEach(Array(question.optionsOrEmpty.prefix(2).enumerated()), id: \.offset) { _, option in
        Button {
          guard !locked else { return }
          picked = option
        } label: {
          VStack(spacing: 3) {
            Text(option == (question.optionsOrEmpty.first ?? "正确") ? "✓" : "✕")
              .font(.system(size: 26, weight: .bold))
            Text(option).font(.system(size: 14, weight: .semibold))
          }
          .foregroundColor(KC.ink)
          .frame(maxWidth: .infinity)
          .padding(.vertical, 16)
          .background(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
              .fill(optionState(question, option) == "right" ? KC.mintSoft
                    : optionState(question, option) == "wrong" ? KC.dangerSoft
                    : optionState(question, option) == "picked" ? KC.sunSoft : Color.white))
          .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
              .stroke(
                optionState(question, option) == "right" ? KC.mint
                  : optionState(question, option) == "wrong" ? KC.danger
                  : optionState(question, option) == "picked" ? KC.sun : KC.line,
                lineWidth: 1.5))
        }
        .buttonStyle(.plain)
        .disabled(locked && optionState(question, option).isEmpty)
      }
    }
  }

  // MARK: 填空题

  @ViewBuilder
  private func fillStem(_ question: KidQuestion) -> some View {
    let alts = question.blanks ?? []
    if alts.count > 0 {
      KidInlineBlanks(
        stem: question.q,
        blanks: alts,
        values: $blanks,
        states: blankStates(question),
        focus: $blankFocus,
        locked: !question.statusOrEmpty.isEmpty || busy)
    } else {
      VStack(alignment: .leading, spacing: 8) {
        Text(question.q)
          .font(.system(size: 21, weight: .medium)).foregroundColor(KC.ink)
          .fixedSize(horizontal: false, vertical: true)
        HStack(spacing: 8) {
          TextField("写答案", text: Binding(
            get: { blanks.first ?? "" },
            set: { value in
              if blanks.isEmpty { blanks = [value] } else { blanks[0] = value }
            }))
            .font(.system(size: 18, weight: .semibold))
            .padding(10)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.white))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(KC.line, lineWidth: 1.4))
            .disabled(!question.statusOrEmpty.isEmpty || busy)
            .focused($blankFocus, equals: 0)
            .id("kid-blank-0")
        }
      }
    }
  }

  private func blankStates(_ question: KidQuestion) -> [String] {
    guard !question.statusOrEmpty.isEmpty, question.statusOrEmpty != "skipped" else { return [] }
    if question.statusOrEmpty == "right" {
      return (question.blanks ?? []).indices.map { _ in "right" }
    }
    let mine = (question.userAnswer ?? "").components(
      separatedBy: CharacterSet(charactersIn: "，,、;；"))
    return (question.blanks ?? []).indices.map { order in
      let alts = question.blanks?[order] ?? []
      guard alts.count > 0, mine.indices.contains(order) else { return "" }
      let value = kidNormBlank(mine[order])
      return alts.contains { kidNormBlank($0) == value } ? "right" : "wrong"
    }
  }

  // MARK: 简答题

  @ViewBuilder
  private func shortView(_ question: KidQuestion) -> some View {
    let locked = !question.statusOrEmpty.isEmpty || waitingGrade || busy
    VStack(alignment: .leading, spacing: 6) {
      ZStack(alignment: .topLeading) {
        if shortText.isEmpty {
          Text("把想法写在这里，不会写的字可以用拼音")
            .font(.system(size: 14)).foregroundColor(KC.sub.opacity(0.7))
            .padding(.horizontal, 14).padding(.vertical, 14)
        }
        TextEditor(text: $shortText)
          .font(.system(size: 15))
          .padding(8)
          .frame(minHeight: 92)
          .opacity(shortText.isEmpty ? 0.7 : 1)
          .disabled(locked)
      }
      .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white))
      .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(KC.line, lineWidth: 1.4))
      Text("简答题要说思路，由家长判对错。")
        .font(.system(size: 10.5)).foregroundColor(KC.sub)
    }
  }

  // MARK: 连线题

  @ViewBuilder
  private func matchView(_ question: KidQuestion) -> some View {
    let left = question.left ?? []
    let right = question.right ?? []
    if left.isEmpty || right.isEmpty {
      KidErrorCard(text: "这道连线题的选项没带出来，点「先跳过」换下一题。")
    } else {
      KidMatchBoard(
        left: left,
        right: right,
        pairs: $pairs,
        pick: $pairPick,
        locked: !question.statusOrEmpty.isEmpty || busy,
        truth: matchTruth(question),
        graded: question.statusOrEmpty)
      Text(pairPick == nil ? "先点左边一个，再点右边和它配对。再点已连的左边可以取消。" : "右边点一个来配对；点已连的右边会先取消。")
        .font(.system(size: 10.5)).foregroundColor(KC.sub)
    }
  }

  /** 判过之后才有正确映射；没判不给，避免提前把答案画出来 */
  private func matchTruth(_ question: KidQuestion) -> [Int: Int] {
    guard !question.statusOrEmpty.isEmpty else { return [:] }
    let map = kidPairMap(question.answer ?? "")
    let right = question.right ?? []
    var truth: [Int: Int] = [:]
    for (order, label) in (question.left ?? []).enumerated() {
      if let target = map[label], let hit = right.firstIndex(of: target) { truth[order] = hit }
    }
    return truth
  }

  // MARK: 反馈

  @ViewBuilder
  private func feedbackView(_ fb: KidFeedback, question: KidQuestion, data: KidPractice) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 10) {
        Text(fb.skipped ? "🙂" : (fb.correct || fb.pending) ? "🎉" : "💡")
          .font(.system(size: 26))
        VStack(alignment: .leading, spacing: 2) {
          Text(
            fb.skipped ? "先放着，这道题不算错题"
              : fb.pending ? "等家长判一判"
              : fb.correct ? "答对了！" : "啊哦～")
            .font(.system(size: 16, weight: .bold))
            .foregroundColor(fb.skipped ? KC.sub : (fb.correct || fb.pending) ? KC.ink : KC.danger)
          Text(
            fb.skipped ? "想补就回练习中心再来一组"
              : fb.pending ? "简答题不自动判对错，也不会进错题本"
              : fb.correct ? "\(data.questions.filter { $0.statusOrEmpty == "right" }.count) 颗星星亮起来了"
              : "差一点点，可以展开 AI 讲解")
            .font(.system(size: 11.5)).foregroundColor(KC.sub)
        }
        Spacer()
      }

      DisclosureGroup(
        isExpanded: Binding(
          get: { explanationIndex == index },
          set: { open in
            explanationIndex = open ? index : nil
            if open {
              autoTask?.cancel()
              autoGoing = false
            }
          }
        )
      ) {
        VStack(alignment: .leading, spacing: 8) {
          answerLine("答案：", question: question, raw: fb.answer.isEmpty ? "略" : fb.answer)
          if !fb.explain.isEmpty {
            Text(fb.explain).font(.system(size: 13)).foregroundColor(KC.ink)
            Button {
              listenFeedback(fb, question: question)
            } label: {
              Label("听讲解", systemImage: "speaker.wave.2.fill")
                .font(.system(size: 12, weight: .semibold)).foregroundColor(KC.ink)
            }
            .buttonStyle(.plain)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 6)
      } label: {
        Text("AI 讲解").font(.system(size: 13, weight: .semibold)).foregroundColor(KC.ink)
      }
      if explanationIndex != index {
        Text("答案：略").font(.system(size: 13)).foregroundColor(KC.sub)
      }
      if fb.correct && !fb.pending && !fb.skipped {
        Text("这道题已经记进单元掌握度").font(.system(size: 10.5)).foregroundColor(KC.sub)
      }
      if !fb.correct && !fb.pending && !fb.skipped {
        Text("这道题已经加入错题本").font(.system(size: 10.5)).foregroundColor(KC.sub)
      }
      if autoGoing {
        GeometryReader { proxy in
          ZStack(alignment: .leading) {
            Capsule().fill(KC.line.opacity(0.6))
            Capsule().fill(KC.mint).frame(width: proxy.size.width * autoFrac)
          }
        }
        .frame(height: 4)
        Text("马上自动到下一题，也可以直接点").font(.system(size: 10.5)).foregroundColor(KC.sub)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(14)
    .background(
      RoundedRectangle(cornerRadius: 18, style: .continuous)
        .fill(fb.skipped ? Color(red: 0.96, green: 0.95, blue: 0.92)
              : (fb.correct || fb.pending) ? KC.mintSoft : KC.dangerSoft))
  }

  @ViewBuilder
  private func answerLine(_ label: String, question: KidQuestion, raw: String) -> some View {
    if question.type == "match" {
      VStack(alignment: .leading, spacing: 3) {
        Text(label).font(.system(size: 11.5)).foregroundColor(KC.sub)
        Text(raw.replacingOccurrences(of: "，", with: "  ").replacingOccurrences(of: ",", with: "  "))
          .font(.system(size: 13, weight: .semibold)).foregroundColor(KC.ink)
      }
    } else {
      Text("\(label) \(kidDisplayAnswer(question, raw))")
        .font(.system(size: 13.5, weight: .semibold)).foregroundColor(KC.ink)
    }
  }

  // MARK: 底部按钮

  private func answerBar(_ question: KidQuestion, data: KidPractice) -> some View {
    VStack(spacing: 0) {
      Divider()
      footer(question, data: data)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .frame(maxWidth: 960)
        .frame(maxWidth: .infinity)
    }
    .background(KC.cream)
  }

  @ViewBuilder
  private func footer(_ question: KidQuestion, data: KidPractice) -> some View {
    HStack(spacing: 8) {
      if (question.type == "choice" || question.type == "judge") && question.statusOrEmpty.isEmpty {
        Button {
          guard let picked else { return }
          Task { await submit(picked) }
        } label: {
          Text(busy ? "正在判…" : "提交答案")
        }
        .buttonStyle(KidPrimaryButtonStyle(disabled: busy || picked == nil))
        .disabled(busy || picked == nil)
      }
      if question.type == "multi" && question.statusOrEmpty.isEmpty {
        Button {
          Task { await submit(multiPicked.joined(separator: "，")) }
        } label: {
          Text(multiPicked.count < 2 ? "至少选两个" : "提交答案（\(multiPicked.count) 个）")
        }
        .buttonStyle(KidPrimaryButtonStyle(disabled: busy || multiPicked.count < 2))
        .disabled(busy || multiPicked.count < 2)
      }
      if question.type == "fill" && question.statusOrEmpty.isEmpty {
        Button {
          Task { await submitBlanks() }
        } label: {
          Text(busy ? "正在看…" : "提交答案")
        }
        .buttonStyle(KidPrimaryButtonStyle(disabled: busy || blanks.contains { $0.trimmingCharacters(in: .whitespaces).isEmpty }))
        .disabled(busy)
      }
      if question.type == "short" && question.statusOrEmpty.isEmpty && !waitingGrade {
        Button {
          Task { await submit(shortText) }
        } label: {
          Text("交给家长看看")
        }
        .buttonStyle(KidPrimaryButtonStyle(disabled: busy || shortText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
        .disabled(busy || shortText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }
      if question.type == "match" && question.statusOrEmpty.isEmpty {
        let connected = pairs.count
        Button {
          Task { await submitMatch(question) }
        } label: {
          Text(connected < (question.left ?? []).count ? "还剩 \((question.left ?? []).count - connected) 个没连" : "提交答案")
        }
        .buttonStyle(KidPrimaryButtonStyle(disabled: busy || connected < (question.left ?? []).count))
        .disabled(busy || connected < (question.left ?? []).count)
      }
      if waitingGrade {
        Button {
          Task { await grade(true) }
        } label: {
          Text("做对了")
        }
        .buttonStyle(KidPrimaryButtonStyle(disabled: busy))
        .disabled(busy)
        Button {
          Task { await grade(false) }
        } label: {
          Text("再想想")
        }
        .buttonStyle(KidGhostButtonStyle())
        .disabled(busy)
      }
      if !question.statusOrEmpty.isEmpty {
        Button {
          goNext()
        } label: {
          Text(index + 1 >= data.total && !hasPending ? "看看结果" : "下一题")
        }
        .buttonStyle(KidPrimaryButtonStyle(disabled: false))
      }
      if question.statusOrEmpty.isEmpty && !waitingGrade {
        Button {
          Task { await skip() }
        } label: {
          Text("先跳过")
        }
        .buttonStyle(KidGhostButtonStyle())
        .disabled(busy)
      }
    }
  }

  // MARK: 结算

  @ViewBuilder
  private func summaryView(_ practice: KidPractice) -> some View {
    VStack(spacing: 10) {
      Text("🏆").font(.system(size: 56))
        .frame(width: 108, height: 108)
        .background(Circle().fill(KC.sunSoft))
      Text(
        practice.correct == practice.total && practice.total > 0
          ? "全对，太厉害啦！"
          : (practice.finished ?? false) ? "做完啦，真棒！" : "这一组做完了"
      )
      .font(.system(size: 22, weight: .bold)).foregroundColor(KC.ink)
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 30), spacing: 6)], spacing: 6) {
        ForEach(Array(practice.questions.enumerated()), id: \.offset) { _, item in
          starIcon(item, current: false).font(.system(size: 22))
        }
      }
      .frame(maxWidth: 320)

      HStack(spacing: 26) {
        VStack(spacing: 1) {
          Text("\(practice.correct)").font(.system(size: 24, weight: .bold)).foregroundColor(KC.mint)
          Text("答对").font(.system(size: 10.5)).foregroundColor(KC.sub)
        }
        VStack(spacing: 1) {
          Text("\(max(practice.total - practice.correct - practice.skipped - (practice.pending ?? 0), 0))")
            .font(.system(size: 24, weight: .bold)).foregroundColor(KC.danger)
          Text("答错 / 跳过").font(.system(size: 10.5)).foregroundColor(KC.sub)
        }
        if (practice.pending ?? 0) > 0 {
          VStack(spacing: 1) {
            Text("\(practice.pending ?? 0)").font(.system(size: 24, weight: .bold)).foregroundColor(KC.sky)
            Text("待家长判").font(.system(size: 10.5)).foregroundColor(KC.sub)
          }
        }
      }

      Text(
        practice.total > 0 && practice.correct == practice.total
          ? "全对！这些知识点已经很稳了。"
          : (practice.pending ?? 0) > 0
            ? "简答题等家长判一判，判错才会进错题本。"
            : practice.skipped > 0
              ? "跳过的题没算进错题本，想补就回练习中心再来一组。"
              : "答错的题已经回到错题本，过两天再练一次。"
      )
      .font(.system(size: 12)).foregroundColor(KC.sub)
      .multilineTextAlignment(.center)

      Button {
        Task { await again() }
      } label: {
        Text(busy ? "正在出题…" : "再练一组")
      }
      .buttonStyle(KidPrimaryButtonStyle(disabled: busy))
      .disabled(busy)
      .padding(.top, 6)

      Button {
        presentation.wrappedValue.dismiss()
      } label: {
        Text("改出题设置")
      }
      .buttonStyle(KidGhostButtonStyle())
    }
    .frame(maxWidth: .infinity)
    .kidCard(padding: 22)
  }

  // MARK: - 数据与动作

  func load() async {
    error = ""
    do {
      let practice: KidPractice = try await api.get("/api/children/\(childId)/practices/\(practiceId)")
      data = practice
      place(practice)
    } catch {
      self.error = error.localizedDescription
    }
  }

  func place(_ practice: KidPractice) {
    autoTask?.cancel()
    autoGoing = false
    autoFrac = 0
    feedback = nil
    // 这份练习开了弹窗就先把题卡放进弹窗；没开的老练习照旧整页作答
    popupOpen = practice.popup ?? false
    if let target = practice.questions.firstIndex(where: { $0.statusOrEmpty.isEmpty }) {
      index = target
      resetInput(practice.questions[target])
      summary = false
    } else {
      index = max(practice.questions.count - 1, 0)
      if let item = practice.questions.last { resetInput(item) }
      summary = practice.finished ?? true
    }
    autoListen()
  }

  func resetInput(_ item: KidQuestion?) {
    picked = nil
    multiPicked = []
    shortText = ""
    pairPick = nil
    blanks = []
    pairs = [:]
    blankFocus = nil
    guard let item else { return }
    let answered = item.statusOrEmpty == "skipped" ? "" : (item.userAnswer ?? "")
    if item.type == "choice" || item.type == "judge" {
      picked = answered.isEmpty ? nil : answered
    }
    if item.type == "multi", !answered.isEmpty {
      multiPicked = item.optionsOrEmpty.filter { kidOptionPicked($0, answered) }
    }
    if item.type == "short" { shortText = answered }
    if item.type == "fill", (item.blanks ?? []).count >= 1 {
      let parts = answered.components(separatedBy: CharacterSet(charactersIn: "，,、;；"))
        .map { $0.trimmingCharacters(in: .whitespaces) }
      blanks = (0..<(item.blanks ?? []).count).map { order in
        parts.indices.contains(order) ? parts[order] : ""
      }
    }
    if item.type == "match" {
      let right = item.right ?? []
      var restored: [Int: Int] = [:]
      if !answered.isEmpty {
        let map = kidPairMap(answered)
        for (order, label) in (item.left ?? []).enumerated() {
          if let target = map[label], let hit = right.firstIndex(of: target) { restored[order] = hit }
        }
      }
      pairs = restored
    }
  }

  func jump(_ target: Int) {
    guard let data, data.questions.indices.contains(target) else { return }
    autoTask?.cancel()
    autoGoing = false
    autoFrac = 0
    index = target
    feedback = nil
    summary = false
    resetInput(data.questions[target])
    autoListen()
  }

  func goNext() {
    autoTask?.cancel()
    autoGoing = false
    autoFrac = 0
    guard let data else { return }
    if let after = data.questions.indices.first(where: { $0 > index && data.questions[$0].statusOrEmpty.isEmpty }) {
      jump(after)
      return
    }
    if let first = data.questions.indices.first(where: { data.questions[$0].statusOrEmpty.isEmpty }) {
      jump(first)
      flash("后面还有没做的题，先看这一题")
      return
    }
    summary = true
    Task { await finishNow(alreadySummary: true) }
  }

  func submit(_ value: String) async {
    guard let data, let question else { return }
    guard question.statusOrEmpty.isEmpty, !busy else { return }
    let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else {
      flash(question.type == "fill" ? "每个空都要填上才能交" : "先写一点再交")
      return
    }
    hideKeyboard()
    busy = true
    error = ""
    do {
      let result: KidAnswer = try await api.send(
        "/api/children/\(childId)/practices/\(data.id)/answer",
        body: ["index": index, "answer": text])
      apply(result, submitted: text, practiceId: data.id)
    } catch {
      self.error = error.localizedDescription
    }
    busy = false
  }

  func submitBlanks() async {
    guard question != nil else { return }
    let values = blanks.map { $0.trimmingCharacters(in: .whitespaces) }
    if let missing = values.firstIndex(where: { $0.isEmpty }) {
      flash("每个空都要填上才能交")
      // 键盘还开着就直接跳到第一个没填的空，方便接着写
      if blankFocus != nil { blankFocus = missing }
      return
    }
    await submit(values.joined(separator: "，"))
  }

  func submitMatch(_ question: KidQuestion) async {
    let left = question.left ?? []
    guard pairs.count == left.count, !left.isEmpty else { return }
    let text = left.enumerated().map { order, label in
      let rightLabel = (question.right ?? [])[pairs[order] ?? 0]
      return "\(label)—\(rightLabel)"
    }.joined(separator: "，")
    await submit(text)
  }

  func skip() async {
    guard let data, let question else { return }
    guard question.statusOrEmpty.isEmpty, !busy else { return }
    busy = true
    error = ""
    do {
      let result: KidAnswer = try await api.send(
        "/api/children/\(childId)/practices/\(data.id)/skip",
        body: ["index": index])
      feedback = KidFeedback(correct: false, pending: false, skipped: true,
        answer: result.answer, explain: result.explain)
      feedbackSeq += 1
      mark("skipped", answer: question.userAnswer ?? "")
      patchProgress(result.progress)
      flash("先跳过，这道题不算错题")
    } catch {
      self.error = error.localizedDescription
    }
    busy = false
  }

  func grade(_ correct: Bool) async {
    guard let data, let question else { return }
    guard waitingGrade, !busy else { return }
    busy = true
    error = ""
    do {
      let result: KidAnswer = try await api.send(
        "/api/children/\(childId)/practices/\(data.id)/grade",
        body: ["index": index, "correct": correct])
      apply(result, submitted: question.userAnswer ?? "", practiceId: data.id)
    } catch {
      self.error = error.localizedDescription
    }
    busy = false
  }

  func apply(_ result: KidAnswer, submitted: String, practiceId _: String) {
    let pending = result.pending ?? false
    feedback = KidFeedback(
      correct: result.correct, pending: pending, skipped: false,
      answer: result.answer, explain: result.explain)
    feedbackSeq += 1
    mark(pending ? "" : (result.correct ? "right" : "wrong"), answer: submitted)
    patchProgress(result.progress)
    if let progress = result.progress, progress.finished {
      data?.finished = true
    }
    if soundOn {
      if pending {
        KidSound.shared.wait()
        KidVoice.shared.speak("好，交给家长看看。")
      } else if result.correct {
        KidSound.shared.good()
        KidVoice.shared.speak(["答对啦，你真棒！", "太棒了，答对啦！", "答对啦，真厉害！"].randomElement() ?? "答对啦")
      } else {
        KidSound.shared.bad()
        KidVoice.shared.speak(["啊哦，再想一想", "啊哦，这次差一点点，再想一想"].randomElement() ?? "啊哦")
      }
    }
    kidHaptic(result.correct || pending)
    if result.correct && !pending {
      scheduleAdvance()
    }
  }

  func scheduleAdvance() {
    guard autoNextOn, let data else { return }
    guard data.questions.indices.contains(where: { $0 > index && data.questions[$0].statusOrEmpty.isEmpty })
    else { return }
    autoTask?.cancel()
    autoGoing = true
    autoFrac = 0
    withAnimation(.linear(duration: 1.9)) { autoFrac = 1 }
    autoTask = Task { @MainActor in
      try? await Task.sleep(nanoseconds: 1_900_000_000)
      guard !Task.isCancelled else { return }
      goNext()
    }
  }

  func mark(_ status: String, answer: String) {
    guard var practice = data, practice.questions.indices.contains(index) else { return }
    practice.questions[index].status = status
    practice.questions[index].userAnswer = answer
    data = practice
  }

  func patchProgress(_ progress: KidProgress?) {
    guard let progress, var practice = data else { return }
    practice.answered = progress.answered
    practice.correct = progress.correct
    practice.skipped = progress.skipped
    practice.finished = progress.finished || (practice.finished ?? false)
    data = practice
  }

  func finishNow(alreadySummary: Bool = false) async {
    guard let data else { return }
    if !alreadySummary { summary = true }
    busy = true
    error = ""
    do {
      let done: KidPractice = try await api.send(
        "/api/children/\(childId)/practices/\(data.id)/finish", body: [:])
      self.data = done
      if soundOn {
        KidVoice.shared.speak(
          "做完啦，你答对了 \(done.correct) 题"
            + ((done.pending ?? 0) > 0 ? "，还有简答题等家长看看。" : "，真棒！"))
      }
    } catch {
      self.error = error.localizedDescription
    }
    busy = false
  }

  func again() async {
    guard let data else { return }
    busy = true
    error = ""
    do {
      var types: [String] = []
      for item in data.questions where !types.contains(item.type) { types.append(item.type) }
      var body: [String: Any] = [
        "subject": data.subject ?? "",
        "scope": data.scope ?? "now",
        // 保留上一组的题量，不再截到 10（后端按 1~60 夹取）
        "count": max(data.total, 1),
        "types": types,
        "popup": data.popup ?? false,
      ]
      if let knowledge = data.knowledge, !knowledge.isEmpty { body["knowledge"] = knowledge }
      if let bankTopicId = data.bankTopicId { body["bankTopicId"] = bankTopicId }
      let practice: KidPractice = try await api.send(
        "/api/children/\(childId)/practices/generate", body: body)
      self.data = practice
      place(practice)
    } catch {
      self.error = error.localizedDescription
    }
    busy = false
  }

  func flash(_ text: String) {
    toast = text
    DispatchQueue.main.asyncAfter(deadline: .now() + 2.2) {
      if toast == text { toast = "" }
    }
  }

  // MARK: 语音

  /// 自动读题：开关开着、不是结算页、这题还没答过，就把题目读一遍
  func autoListen() {
    guard autoReadOn, !summary, let q = question, q.statusOrEmpty.isEmpty else { return }
    listenQuestion(q)
  }

  func listenQuestion(_ question: KidQuestion) {
    let stem = question.q
    var options = ""
    if question.type == "choice" || question.type == "multi" || question.type == "judge" {
      options = "。选项：\(question.optionsOrEmpty.joined(separator: "；"))"
    }
    KidVoice.shared.speak((question.type == "match" ? "连线题。" : "") + stem + options)
  }

  fileprivate func listenFeedback(_ fb: KidFeedback, question: KidQuestion) {
    if fb.correct || fb.pending {
      KidVoice.shared.speak(fb.explain.isEmpty ? "答对啦" : fb.explain)
    } else {
      KidVoice.shared.speak(
        "正确答案是 \(kidDisplayAnswer(question, fb.answer))。\(fb.explain)")
    }
  }
}

private func kidNormBlank(_ value: String) -> String {
  let drop = CharacterSet(charactersIn: " \u{3000}。．.，,；;：:！!？?、（）()【】[]\"'“”‘’")
  return String(value.uppercased().unicodeScalars.filter { !drop.contains($0) })
}

// MARK: - 内嵌填空

private struct KidWidthKey: PreferenceKey {
  static var defaultValue: CGFloat = 0
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

private enum KidStemPart {
  case text(String)
  case blank(Int)
  var isBlank: Bool { if case .blank = self { return true }; return false }
}

private struct KidInlineBlanks: View {
  let stem: String
  let blanks: [[String]]
  @Binding var values: [String]
  let states: [String]
  /// 答题页的焦点状态：键盘上「下一个 / 提交答案」靠它判断现在填到哪
  var focus: FocusState<Int?>.Binding
  let locked: Bool

  @Environment(\.horizontalSizeClass) private var hSize
  @State private var width: CGFloat = 0
  private static let marker = try! NSRegularExpression(
    pattern: "_{2,}|＿{2,}|（\\s*）|\\(\\s*\\)")
  private static let font = UIFont.systemFont(ofSize: 21, weight: .medium)

  /// 空的大小：iPad 上放大，答题区尽量大
  private var fieldSize: CGSize {
    hSize == .regular ? CGSize(width: 116, height: 48) : CGSize(width: 92, height: 40)
  }

  /// 兜底宽度：测量还没回来时也按屏幕宽度估算，避免 iPad 上过早折行
  private var fallbackWidth: CGFloat {
    let screen = UIScreen.main.bounds
    return min(max(min(screen.width, screen.height) - 72, 240), 720)
  }

  /// 实际排版宽度：测量值优先，没测到用兜底
  private var layoutWidth: CGFloat {
    max(width, fallbackWidth)
  }

  private var parsed: (parts: [KidStemPart], inline: Bool) {
    parse()
  }

  var body: some View {
    let result = parsed
    VStack(alignment: .leading, spacing: 10) {
      if result.inline {
        ForEach(Array(rows(result.parts, width: layoutWidth).enumerated()), id: \.offset) { _, row in
          HStack(alignment: .center, spacing: 4) {
            ForEach(row, id: \.0) { _, part in
              switch part {
              case .text(let text):
                Text(text)
                  .font(.system(size: 21, weight: .medium))
                  .foregroundColor(KC.ink)
              case .blank(let order):
                blankField(order)
              }
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
      } else {
        Text(stem)
          .font(.system(size: 21, weight: .medium)).foregroundColor(KC.ink)
          .fixedSize(horizontal: false, vertical: true)
        VStack(alignment: .leading, spacing: 8) {
          ForEach(blanks.indices, id: \.self) { order in
            HStack(spacing: 8) {
              Text("第 \(order + 1) 空")
                .font(.system(size: 11, weight: .semibold)).foregroundColor(KC.sub)
                .frame(width: 48, alignment: .leading)
              blankField(order)
              Spacer()
            }
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(GeometryReader { proxy in
      Color.clear.preference(key: KidWidthKey.self, value: proxy.size.width)
    })
    .onPreferenceChange(KidWidthKey.self) { value in
      if abs(value - width) > 1 { width = value }
    }
  }

  private func parse() -> (parts: [KidStemPart], inline: Bool) {
    let ns = stem as NSString
    let found = Self.marker.matches(
      in: stem, range: NSRange(location: 0, length: ns.length))
    guard !blanks.isEmpty else { return ([.text(stem)], false) }
    if found.count == blanks.count {
      var parts: [KidStemPart] = []
      var last = 0
      for (order, match) in found.enumerated() {
        let piece = ns.substring(with: NSRange(location: last, length: match.range.location - last))
        if !piece.isEmpty { parts.append(.text(piece)) }
        parts.append(.blank(order))
        last = match.range.location + match.range.length
      }
      let tail = ns.substring(from: last)
      if !tail.isEmpty { parts.append(.text(tail)) }
      return (parts, true)
    }
    return ([.text(stem)], false)
  }

  private func rows(_ parts: [KidStemPart], width: CGFloat) -> [[(Int, KidStemPart)]] {
    var result: [[(Int, KidStemPart)]] = [[]]
    var x: CGFloat = 0
    for (order, part) in parts.enumerated() {
      let w = partWidth(part)
      if x + w > width, !result[result.count - 1].isEmpty {
        result.append([])
        x = 0
      }
      result[result.count - 1].append((order, part))
      x += w + 4
    }
    return result
  }

  private func partWidth(_ part: KidStemPart) -> CGFloat {
    switch part {
    case .blank:
      return fieldSize.width + 2
    case .text(let text):
      if text.isEmpty { return 0 }
      let size = (text as NSString).size(withAttributes: [.font: Self.font])
      return ceil(size.width) + 2
    }
  }

  @ViewBuilder
  private func blankField(_ order: Int) -> some View {
    let alts = order < blanks.count ? blanks[order] : []
    let state = order < states.count ? states[order] : ""
    let mode = kidBlankMode(alts)
    ZStack(alignment: .topTrailing) {
      TextField("", text: Binding(
        get: { order < values.count ? values[order] : "" },
        set: { value in
          if order < values.count { values[order] = value }
        }))
        .keyboardType(mode)
        .font(.system(size: hSize == .regular ? 21 : 19, weight: .semibold))
        .multilineTextAlignment(.center)
        .frame(width: fieldSize.width, height: fieldSize.height)
        .background(
          RoundedRectangle(cornerRadius: 10, style: .continuous)
            .fill(Color.white))
        .overlay(
          RoundedRectangle(cornerRadius: 10, style: .continuous)
            .stroke(
              state == "right" ? KC.mint : state == "wrong" ? KC.danger : KC.line,
              lineWidth: state.isEmpty ? 1.6 : 2))
        .disabled(locked)
        .focused(focus, equals: order)
        .id("kid-blank-\(order)")
      if !locked {
        Text(mode == .numberPad ? "123" : "abc")
          .font(.system(size: hSize == .regular ? 9.5 : 8, weight: .bold))
          .foregroundColor(KC.sub.opacity(0.8))
          .padding(3)
      }
    }
  }
}

// MARK: - 连线题画板

private struct KidMatchAnchorKey: PreferenceKey {
  static var defaultValue: [String: Anchor<CGPoint>] = [:]
  static func reduce(value: inout [String: Anchor<CGPoint>], nextValue: () -> [String: Anchor<CGPoint>]) {
    value.merge(nextValue(), uniquingKeysWith: { $1 })
  }
}

private struct KidMatchBoard: View {
  let left: [String]
  let right: [String]
  @Binding var pairs: [Int: Int]
  @Binding var pick: Int?
  let locked: Bool
  let truth: [Int: Int]
  let graded: String

  var body: some View {
    HStack(alignment: .top, spacing: 54) {
      VStack(spacing: 10) {
        ForEach(left.indices, id: \.self) { order in
          pill(left[order], tail: false, state: leftState(order))
            .anchorPreference(key: KidMatchAnchorKey.self, value: .trailing) { ["L\(order)": $0] }
        }
      }
      VStack(spacing: 10) {
        ForEach(right.indices, id: \.self) { order in
          pill(right[order], tail: true, state: rightState(order))
            .anchorPreference(key: KidMatchAnchorKey.self, value: .leading) { ["R\(order)": $0] }
        }
      }
    }
    .padding(.vertical, 2)
    .overlayPreferenceValue(KidMatchAnchorKey.self) { anchors in
      GeometryReader { proxy in
        ForEach(Array(pairs.keys.sorted()), id: \.self) { order in
          if let target = pairs[order],
            let fromAnchor = anchors["L\(order)"],
            let toAnchor = anchors["R\(target)"]
          {
            let from = proxy[fromAnchor]
            let to = proxy[toAnchor]
            Path { path in
              path.move(to: from)
              let mid = (from.x + to.x) / 2
              path.addCurve(
                to: to,
                control1: CGPoint(x: mid, y: from.y),
                control2: CGPoint(x: mid, y: to.y))
            }
            .stroke(lineColor(order, target), style: StrokeStyle(lineWidth: 3, lineCap: .round))
          }
        }
      }
      .allowsHitTesting(false)
    }
  }

  private func pill(_ text: String, tail: Bool, state: String) -> some View {
    Button {
      if tail { tapRight(text) } else { tapLeft(text) }
    } label: {
      Text(text)
        .font(.system(size: 15, weight: .semibold))
        .foregroundColor(KC.ink)
        .lineLimit(2)
        .minimumScaleFactor(0.8)
        .frame(maxWidth: .infinity, minHeight: 46)
        .padding(.horizontal, 6)
        .background(
          RoundedRectangle(cornerRadius: 13, style: .continuous)
            .fill(state == "picked" ? KC.sunSoft
                  : state == "ok" ? KC.mintSoft
                  : state == "bad" ? KC.dangerSoft : Color.white))
        .overlay(
          RoundedRectangle(cornerRadius: 13, style: .continuous)
            .stroke(
              state == "picked" ? KC.sun
                : state == "ok" ? KC.mint
                : state == "bad" ? KC.danger : KC.line,
              lineWidth: state.isEmpty ? 1.4 : 2))
    }
    .buttonStyle(.plain)
    .disabled(locked)
  }

  private func tapLeft(_ text: String) {
    guard !locked, let order = left.firstIndex(of: text) else { return }
    if pairs[order] != nil {
      pairs[order] = nil
      pick = nil
      return
    }
    pick = pick == order ? nil : order
  }

  private func tapRight(_ text: String) {
    guard !locked, let order = right.firstIndex(of: text) else { return }
    if let owner = pairs.first(where: { $0.value == order })?.key {
      pairs[owner] = nil
      pick = nil
      return
    }
    if let current = pick {
      pairs[current] = order
      pick = nil
    }
  }

  private func leftState(_ order: Int) -> String {
    if graded.isEmpty || graded == "skipped" { return pick == order ? "picked" : "" }
    guard let target = pairs[order] else { return "" }
    return truth[order] == target ? "ok" : "bad"
  }

  private func rightState(_ order: Int) -> String {
    if graded.isEmpty || graded == "skipped" { return "" }
    guard let owner = pairs.first(where: { $0.value == order })?.key else { return "" }
    return truth[owner] == order ? "ok" : "bad"
  }

  private func lineColor(_ order: Int, _ target: Int) -> Color {
    if graded.isEmpty { return KC.sun }
    if graded == "skipped" { return Color(red: 0.78, green: 0.76, blue: 0.72) }
    return truth[order] == target ? KC.mint : KC.danger
  }
}

// MARK: - 聊天内联练习（问 AI 老师）

/// AI 回复末尾的练习标记：[[练习:数学|两位数加减法|5]]
struct ChatPracticeCard: Equatable {
  var subject: String
  var unit: String
  var count: Int
}

/// 兼容全角分隔符、多余空白和省略题量的写法；题量在客户端夹到 3~10
private let KID_CHAT_PRACTICE_MARKER = try! NSRegularExpression(
  pattern: "\\[\\[\\s*练习\\s*[:：]\\s*([^|｜\\]\\n]{0,20})[|｜]([^|｜\\]\\n]{0,40}?)(?:[|｜]\\s*(\\d{1,2})\\s*)?\\]\\]")

/// 把回复正文里的练习标记剥离出来；流式输出还没吐完的 [[… 尾巴先藏起来，不闪原文
func kidSplitPracticeMarker(_ raw: String) -> (text: String, card: ChatPracticeCard?) {
  let ns = raw as NSString
  var text = raw
  var card: ChatPracticeCard?
  let matches = KID_CHAT_PRACTICE_MARKER.matches(in: raw, range: NSRange(location: 0, length: ns.length))
  if let match = matches.last {
    func group(_ index: Int) -> String {
      let range = match.range(at: index)
      return range.location == NSNotFound ? "" : ns.substring(with: range).trimmingCharacters(in: .whitespaces)
    }
    let subject = group(1)
    card = ChatPracticeCard(
      subject: subject.isEmpty ? "数学" : subject,
      unit: group(2),
      count: min(10, max(3, Int(group(3)) ?? 5)))
    text = ns.replacingCharacters(in: match.range, with: "")
  }
  if let start = text.range(of: "[[", options: .backwards), !text[start.lowerBound...].contains("]]") {
    text = String(text[..<start.lowerBound])
  }
  return (text.trimmingCharacters(in: .whitespacesAndNewlines), card)
}

/// 聊天里的这一组练习：答题状态跟着模型走，面板收起/再展开进度都不丢
@MainActor
final class ChatPracticeModel: ObservableObject {
  let childId: String
  let card: ChatPracticeCard
  let originMessageID: String
  private let api: KidsAPI

  @Published var data: KidPractice?
  @Published var index = 0
  @Published var busy = false
  @Published var generating = false
  @Published var error = ""
  @Published var picked: String?
  @Published var blanks: [String] = []
  @Published fileprivate var feedback: KidFeedback?
  @Published var feedbackSeq = 0
  @Published var summary = false
  @Published var open = false
  @Published var autoGoing = false
  @Published var autoFrac: CGFloat = 0
  @Published var discarded = false
  private var autoTask: Task<Void, Never>?

  init(childId: String, card: ChatPracticeCard, messageID: String, api: NativeAPI) {
    self.childId = childId
    self.card = card
    self.originMessageID = messageID
    self.api = KidsAPI(api: api)
  }

  var question: KidQuestion? {
    guard let data, data.questions.indices.contains(index) else { return nil }
    return data.questions[index]
  }

  var total: Int { data?.total ?? card.count }

  /// 自动下一题、声音反馈都和孩子练习页共用同一份偏好
  private var autoNextOn: Bool {
    UserDefaults.standard.object(forKey: "kd.practice.autoNext") as? Bool ?? true
  }
  private var soundOn: Bool {
    UserDefaults.standard.object(forKey: "kd.practice.sound") as? Bool ?? true
  }

  func start() async {
    generating = true
    error = ""
    do {
      var body: [String: Any] = [
        "count": min(10, max(3, card.count)),
        // 聊天内联只出能立即判分的题型，简答题仍回练习中心做
        "types": ["choice", "fill", "judge"],
        "difficulty": 2,
        "scope": "now",
        "popup": false,
      ]
      if !card.subject.isEmpty { body["subject"] = card.subject }
      if !card.unit.isEmpty { body["knowledge"] = String(card.unit.prefix(30)) }
      let practice: KidPractice = try await api.send(
        "/api/children/\(childId)/practices/generate", body: body)
      data = practice
      place(practice)
    } catch {
      self.error = error.localizedDescription
    }
    generating = false
  }

  func again() async {
    summary = false
    data = nil
    index = 0
    feedback = nil
    picked = nil
    blanks = []
    await start()
    if data != nil { open = true }
  }

  func place(_ practice: KidPractice) {
    autoTask?.cancel()
    autoGoing = false
    autoFrac = 0
    feedback = nil
    if let target = practice.questions.firstIndex(where: { $0.statusOrEmpty.isEmpty }) {
      index = target
      resetInput(practice.questions[target])
      summary = false
    } else {
      index = max(practice.questions.count - 1, 0)
      if let item = practice.questions.last { resetInput(item) }
      summary = practice.finished ?? true
    }
  }

  func resetInput(_ item: KidQuestion?) {
    picked = nil
    blanks = []
    guard let item else { return }
    let answered = item.statusOrEmpty == "skipped" ? "" : (item.userAnswer ?? "")
    if item.type == "choice" || item.type == "judge" {
      picked = answered.isEmpty ? nil : answered
    }
    if item.type == "fill", (item.blanks ?? []).count >= 1 {
      let parts = answered.components(separatedBy: CharacterSet(charactersIn: "，,、;；"))
        .map { $0.trimmingCharacters(in: .whitespaces) }
      blanks = (0..<(item.blanks ?? []).count).map { order in
        parts.indices.contains(order) ? parts[order] : ""
      }
    }
  }

  func goNext() {
    autoTask?.cancel()
    autoGoing = false
    autoFrac = 0
    guard let data else { return }
    if let after = data.questions.indices.first(where: { $0 > index && data.questions[$0].statusOrEmpty.isEmpty }) {
      jump(after)
      return
    }
    if let first = data.questions.indices.first(where: { data.questions[$0].statusOrEmpty.isEmpty }) {
      jump(first)
      return
    }
    summary = true
    Task { await refresh() }
  }

  func jump(_ target: Int) {
    guard let data, data.questions.indices.contains(target) else { return }
    autoTask?.cancel()
    autoGoing = false
    autoFrac = 0
    index = target
    feedback = nil
    summary = false
    resetInput(data.questions[target])
  }

  func submit(_ value: String) async {
    guard let data, let question else { return }
    guard question.statusOrEmpty.isEmpty, !busy else { return }
    let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return }
    hideKeyboard()
    busy = true
    error = ""
    do {
      let result: KidAnswer = try await api.send(
        "/api/children/\(childId)/practices/\(data.id)/answer",
        body: ["index": index, "answer": text])
      apply(result, submitted: text)
    } catch {
      self.error = error.localizedDescription
    }
    busy = false
  }

  func submitBlanks() async {
    let values = blanks.map { $0.trimmingCharacters(in: .whitespaces) }
    guard !values.contains(where: { $0.isEmpty }) else {
      error = "每个空都要填上才能交"
      return
    }
    await submit(values.joined(separator: "，"))
  }

  func skip() async {
    guard let data, let question else { return }
    guard question.statusOrEmpty.isEmpty, !busy else { return }
    busy = true
    error = ""
    do {
      let result: KidAnswer = try await api.send(
        "/api/children/\(childId)/practices/\(data.id)/skip",
        body: ["index": index])
      feedback = KidFeedback(correct: false, pending: false, skipped: true,
        answer: result.answer, explain: result.explain)
      feedbackSeq += 1
      mark("skipped", answer: question.userAnswer ?? "")
      patchProgress(result.progress)
    } catch {
      self.error = error.localizedDescription
    }
    busy = false
  }

  func apply(_ result: KidAnswer, submitted: String) {
    feedback = KidFeedback(
      correct: result.correct, pending: false, skipped: false,
      answer: result.answer, explain: result.explain)
    feedbackSeq += 1
    mark(result.correct ? "right" : "wrong", answer: submitted)
    patchProgress(result.progress)
    if soundOn {
      if result.correct {
        KidSound.shared.good()
        KidVoice.shared.speak("答对啦")
      } else {
        KidSound.shared.bad()
        KidVoice.shared.speak("啊哦，再想一想")
      }
    }
    kidHaptic(result.correct)
    if result.correct { scheduleAdvance() }
  }

  func scheduleAdvance() {
    guard autoNextOn, let data else { return }
    guard data.questions.indices.contains(where: { $0 > index && data.questions[$0].statusOrEmpty.isEmpty })
    else { return }
    autoTask?.cancel()
    autoGoing = true
    autoFrac = 0
    withAnimation(.linear(duration: 1.2)) { autoFrac = 1 }
    autoTask = Task { @MainActor in
      try? await Task.sleep(nanoseconds: 1_200_000_000)
      guard !Task.isCancelled else { return }
      goNext()
    }
  }

  func mark(_ status: String, answer: String) {
    guard var practice = data, practice.questions.indices.contains(index) else { return }
    practice.questions[index].status = status
    practice.questions[index].userAnswer = answer
    data = practice
  }

  func patchProgress(_ progress: KidProgress?) {
    guard let progress, var practice = data else { return }
    practice.answered = progress.answered
    practice.correct = progress.correct
    practice.skipped = progress.skipped
    practice.finished = progress.finished || (practice.finished ?? false)
    data = practice
  }

  func refresh() async {
    guard let id = data?.id else { return }
    do {
      let fresh: KidPractice = try await api.get("/api/children/\(childId)/practices/\(id)")
      data = fresh
    } catch { /* 结算页先用本地计数，拉不到不影响继续做题 */ }
  }

  func collapse() {
    autoTask?.cancel()
    autoGoing = false
    autoFrac = 0
    open = false
  }

  /// 放弃本次：删掉这组练习（成绩不保留，已答错写进错题本的会留着），面板收起
  func discard() async {
    autoTask?.cancel()
    autoGoing = false
    autoFrac = 0
    if let id = data?.id {
      busy = true
      _ = try? await api.api.json(
        "/api/children/\(childId)/practices/\(id)", method: "DELETE", body: [:])
      busy = false
    }
    data = nil
    discarded = true
    open = false
  }
}

/// AI 气泡下的一张「来一组练习」卡片
struct KidsChatPracticeCardView: View {
  let card: ChatPracticeCard
  let buttonTitle: String
  let busy: Bool
  let error: String?
  let note: String?
  let action: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 6) {
        Text(card.unit.isEmpty ? "\(card.subject)练习" : "\(card.subject) · \(card.unit)")
          .font(.system(size: 11, weight: .bold))
          .foregroundColor(Color(red: 0.541, green: 0.353, blue: 0))
          .padding(.horizontal, 9).padding(.vertical, 3)
          .background(Capsule().fill(Color(red: 1, green: 0.914, blue: 0.69)))
        Text("约 1 分钟")
          .font(.system(size: 11))
          .foregroundColor(Color(red: 0.663, green: 0.541, blue: 0.271))
        Spacer(minLength: 0)
        HStack(spacing: 3) {
          Image(systemName: "star.fill").font(.system(size: 10))
          Text("答对得星").font(.system(size: 11.5, weight: .bold))
        }
        .foregroundColor(Color(red: 0.706, green: 0.482, blue: 0.039))
      }
      Text("\(card.unit.isEmpty ? card.subject : card.unit) · 来一组练习")
        .font(.system(size: 15.5, weight: .bold))
        .foregroundColor(Color(red: 0.361, green: 0.263, blue: 0.031))
        .padding(.top, 7)
      Text("\(card.count) 题 · 单选题 / 填空题 / 判断题")
        .font(.system(size: 12))
        .foregroundColor(Color(red: 0.608, green: 0.51, blue: 0.282))
        .padding(.top, 3)
      Button(action: action) {
        HStack(spacing: 7) {
          if busy { ProgressView().scaleEffect(0.8) }
          Text(buttonTitle).font(.system(size: 14.5, weight: .bold))
        }
        .foregroundColor(Color(red: 0.29, green: 0.204, blue: 0.024))
        .frame(maxWidth: .infinity)
        .frame(height: 42)
        .background(
          RoundedRectangle(cornerRadius: 14, style: .continuous)
            .fill(LinearGradient(
              colors: [KC.sun, Color(red: 1, green: 0.706, blue: 0.247)],
              startPoint: .topLeading, endPoint: .bottomTrailing)))
        .shadow(color: KC.sun.opacity(0.30), radius: 8, y: 4)
      }
      .buttonStyle(.plain)
      .disabled(busy)
      .padding(.top, 11)
      if let error, !error.isEmpty {
        Text(error).font(.system(size: 11)).foregroundColor(KC.danger).padding(.top, 6)
      }
      if let note, !note.isEmpty {
        Text(note).font(.system(size: 11)).foregroundColor(KC.sub).padding(.top, 6)
      }
    }
    .padding(14)
    .background(
      RoundedRectangle(cornerRadius: 20, style: .continuous)
        .fill(LinearGradient(
          colors: [Color(red: 1, green: 0.976, blue: 0.914), Color(red: 1, green: 0.953, blue: 0.839)],
          startPoint: .top, endPoint: .bottom)))
    .overlay(
      RoundedRectangle(cornerRadius: 20, style: .continuous)
        .stroke(Color(red: 1, green: 0.882, blue: 0.651), lineWidth: 1.5))
    .shadow(color: KC.sun.opacity(0.14), radius: 11, y: 5)
  }
}

/// 卡片按「还没开始 / 正在出题 / 进行中 / 已完成 / 已放弃」切换按钮文案
struct KidsChatPracticeCardSlot: View {
  let card: ChatPracticeCard
  let messageID: String
  let generating: Bool
  let error: String?
  let model: ChatPracticeModel?
  let onStart: () -> Void

  @ViewBuilder var body: some View {
    if let model, model.originMessageID == messageID {
      KidsChatPracticeCardLive(card: card, model: model, onStart: onStart)
    } else {
      KidsChatPracticeCardView(
        card: card,
        buttonTitle: generating ? "正在出题…" : "开始练习",
        busy: generating,
        error: error,
        note: nil,
        action: onStart)
    }
  }
}

struct KidsChatPracticeCardLive: View {
  let card: ChatPracticeCard
  @ObservedObject var model: ChatPracticeModel
  let onStart: () -> Void

  @ViewBuilder var body: some View {
    if model.discarded {
      VStack(alignment: .leading, spacing: 6) {
        KidsChatPracticeCardView(
          card: card, buttonTitle: "开始练习", busy: false, error: nil, note: nil,
          action: onStart)
        Text("已放弃本次练习，没有记成绩").font(.system(size: 11)).foregroundColor(KC.sub)
      }
    } else {
      KidsChatPracticeCardView(
        card: card,
        buttonTitle: model.generating
          ? "正在出题…" : model.summary
            ? "再来一组" : "继续练习 · 第 \(model.index + 1)/\(model.total) 题",
        busy: model.generating,
        error: model.data == nil && !model.generating && !model.error.isEmpty ? model.error : nil,
        note: nil,
        action: {
          if model.summary {
            Task { await model.again() }
          } else {
            model.open = true
          }
        })
    }
  }
}

/// 收起后浮在输入框上方的「继续练习」芯片
struct KidsChatPracticeDock: View {
  let model: ChatPracticeModel?
  @ViewBuilder var body: some View {
    if let model { KidsChatPracticeDockLive(model: model) }
  }
}

struct KidsChatPracticeDockLive: View {
  @ObservedObject var model: ChatPracticeModel

  @ViewBuilder var body: some View {
    if !model.open && !model.summary && !model.discarded, model.data != nil {
      Button {
        model.open = true
      } label: {
        HStack(spacing: 6) {
          Image(systemName: "play.circle.fill").font(.system(size: 14, weight: .bold))
          Text("继续练习 · 第 \(model.index + 1)/\(model.total) 题")
            .font(.system(size: 12.5, weight: .bold))
        }
        .foregroundColor(Color(red: 0.29, green: 0.204, blue: 0.024))
        .padding(.horizontal, 14).padding(.vertical, 7)
        .background(Capsule().fill(KC.sun))
        .shadow(color: KC.sun.opacity(0.35), radius: 7, y: 3)
      }
      .buttonStyle(.plain)
      .frame(maxWidth: .infinity, alignment: .center)
      .padding(.top, 4)
      .accessibilityLabel("继续练习，第 \(model.index + 1) 题，共 \(model.total) 题")
    }
  }
}

/// 面板插槽：收起时不渲染，展开、切题、出反馈时把聊天滚到底
struct KidsChatPracticeSlot: View {
  let model: ChatPracticeModel?
  let onNeedsScroll: () -> Void
  @ViewBuilder var body: some View {
    if let model { KidsChatPracticeSlotLive(model: model, onNeedsScroll: onNeedsScroll) }
  }
}

struct KidsChatPracticeSlotLive: View {
  @ObservedObject var model: ChatPracticeModel
  let onNeedsScroll: () -> Void

  var body: some View {
    Group {
      if model.open {
        KidsChatPracticePanel(model: model)
      }
    }
    .onAppear {
      if model.open { DispatchQueue.main.async { onNeedsScroll() } }
    }
    .onChange(of: model.open) { open in if open { onNeedsScroll() } }
    .onChange(of: model.index) { _ in if model.open { onNeedsScroll() } }
    .onChange(of: model.feedbackSeq) { _ in if model.open { onNeedsScroll() } }
    .onChange(of: model.summary) { _ in if model.open { onNeedsScroll() } }
  }
}

/// 聊天里的答题面板：点选项直接判分，答对按开关自动下一题，答错停留看解析
struct KidsChatPracticePanel: View {
  @ObservedObject var model: ChatPracticeModel
  @AppStorage("kd.practice.autoNext") private var autoNextOn = true
  @State private var askClose = false
  @FocusState private var blankFocus: Int?

  var body: some View {
    Group {
      if model.summary {
        summaryView
      } else if let question = model.question {
        exercise(question)
      } else if model.generating {
        HStack(spacing: 10) {
          ProgressView()
          Text("正在按\(model.card.subject) · \(model.card.unit.isEmpty ? "当前进度" : model.card.unit)出 \(model.card.count) 道题…")
            .font(.system(size: 13)).foregroundColor(KC.sub)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 26)
        .kidCard()
      } else {
        VStack(spacing: 8) {
          Text("出题没成功，再试一次吧")
            .font(.system(size: 14, weight: .semibold)).foregroundColor(KC.ink)
          if !model.error.isEmpty {
            Text(model.error).font(.system(size: 12)).foregroundColor(KC.danger)
              .multilineTextAlignment(.center)
          }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 22)
        .kidCard()
      }
    }
    .confirmationDialog("练习还做到一半", isPresented: $askClose, titleVisibility: .visible) {
      Button("先收起，等会儿继续") { model.collapse() }
      Button("放弃本次练习", role: .destructive) { Task { await model.discard() } }
      Button("继续答题", role: .cancel) {}
    } message: {
      Text("收起后进度会保留，聊天里点「继续练习」就能接着做。放弃后这次练习作废、不记成绩；已经答错的题会留在错题本。")
    }
  }

  // MARK: 面板骨架

  private func exercise(_ question: KidQuestion) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 8) {
        Text("\(model.card.subject)练习")
          .font(.system(size: 11, weight: .bold))
          .foregroundColor(Color(red: 0.243, green: 0.427, blue: 0.714))
          .padding(.horizontal, 9).padding(.vertical, 3)
          .background(Capsule().fill(KC.skySoft))
        Text("第 \(model.index + 1)/\(model.total) 题")
          .font(.system(size: 12)).foregroundColor(KC.sub)
        Spacer(minLength: 0)
        Button {
          askClose = true
        } label: {
          Image(systemName: "xmark")
            .font(.system(size: 12, weight: .bold)).foregroundColor(KC.sub)
            .frame(width: 30, height: 30)
            .background(Circle().fill(Color(red: 0.965, green: 0.945, blue: 0.906)))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("收起练习")
      }

      HStack(spacing: 8) {
        HStack(spacing: 4) {
          ForEach(0..<max(model.total, 1), id: \.self) { order in
            Capsule().fill(dotColor(order)).frame(width: 12, height: 6)
          }
        }
        Spacer(minLength: 4)
        Toggle(isOn: $autoNextOn) {
          Text("答对自动下一题").font(.system(size: 10.5)).foregroundColor(KC.sub)
        }
        .toggleStyle(SwitchToggleStyle(tint: KC.mint))
        .scaleEffect(0.72)
        .fixedSize()
      }

      questionCard(question)

      if let feedback = model.feedback {
        feedbackCard(feedback, question: question)
      }
      if !model.error.isEmpty {
        Text(model.error).font(.system(size: 11.5)).foregroundColor(KC.danger)
      }
      actionRow(question)
    }
    .padding(14)
    .background(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(KC.paper))
    .overlay(
      RoundedRectangle(cornerRadius: 24, style: .continuous)
        .stroke(Color(red: 1, green: 0.914, blue: 0.749), lineWidth: 2))
    .shadow(color: Color(red: 0.2, green: 0.17, blue: 0.12).opacity(0.08), radius: 13, y: 5)
  }

  private func dotColor(_ order: Int) -> Color {
    guard let data = model.data, data.questions.indices.contains(order) else { return KC.line }
    if order == model.index { return KC.sun }
    switch data.questions[order].statusOrEmpty {
    case "right": return KC.mint
    case "wrong": return KC.danger
    case "skipped": return Color(red: 0.78, green: 0.76, blue: 0.72)
    default: return KC.line
    }
  }

  // MARK: 题卡与作答

  private func questionCard(_ question: KidQuestion) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(isCompareSymbolQuestion(question) ? "比大小" : kidTypeName(question.type))
        .font(.system(size: 10, weight: .bold))
        .foregroundColor(Color(red: 0.243, green: 0.427, blue: 0.714))
        .padding(.horizontal, 8).padding(.vertical, 3)
        .background(Capsule().fill(KC.skySoft))
      if question.type == "fill" {
        fillArea(question)
      } else {
        Text(question.q)
          .font(.system(size: 19, weight: .medium))
          .foregroundColor(KC.ink)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .center)
          .multilineTextAlignment(.center)
        answerArea(question)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(12)
    .background(
      RoundedRectangle(cornerRadius: 18, style: .continuous)
        .fill(Color(red: 1, green: 0.992, blue: 0.969)))
    .overlay(
      RoundedRectangle(cornerRadius: 18, style: .continuous)
        .stroke(Color(red: 0.953, green: 0.914, blue: 0.831), lineWidth: 1))
  }

  /// 比大小题：选项就是 >、<、=，用三枚大符号按钮作答
  private func isCompareSymbolQuestion(_ question: KidQuestion) -> Bool {
    guard question.type == "choice" || question.type == "multi" else { return false }
    let symbols = question.optionsOrEmpty.map { $0.trimmingCharacters(in: .whitespaces) }
    let allowed = [">", "<", "=", "＞", "＜", "＝"]
    return symbols.count >= 2 && symbols.count <= 3 && symbols.allSatisfy { allowed.contains($0) }
  }

  @ViewBuilder
  private func answerArea(_ question: KidQuestion) -> some View {
    let locked = !question.statusOrEmpty.isEmpty || model.busy
    if isCompareSymbolQuestion(question) {
      HStack(spacing: 10) {
        ForEach(Array(question.optionsOrEmpty.enumerated()), id: \.offset) { _, option in
          Button {
            choose(option)
          } label: {
            Text(option)
              .font(.system(size: 30, weight: .bold, design: .rounded))
              .foregroundColor(KC.ink)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 14)
              .background(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                  .fill(optionBg(question, option)))
              .overlay(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                  .stroke(optionBorder(question, option), lineWidth: 1.5))
          }
          .buttonStyle(.plain)
          .disabled(locked && optionState(question, option).isEmpty)
        }
      }
    } else if question.type == "judge" {
      HStack(spacing: 10) {
        ForEach(Array(question.optionsOrEmpty.prefix(2).enumerated()), id: \.offset) { _, option in
          Button {
            choose(option)
          } label: {
            VStack(spacing: 3) {
              Text(option == (question.optionsOrEmpty.first ?? "正确") ? "✓" : "✕")
                .font(.system(size: 24, weight: .bold))
              Text(option).font(.system(size: 13, weight: .semibold))
            }
            .foregroundColor(KC.ink)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 14)
            .background(
              RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(optionBg(question, option)))
            .overlay(
              RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(optionBorder(question, option), lineWidth: 1.5))
          }
          .buttonStyle(.plain)
          .disabled(locked && optionState(question, option).isEmpty)
        }
      }
    } else {
      VStack(spacing: 8) {
        ForEach(Array(question.optionsOrEmpty.enumerated()), id: \.offset) { order, option in
          Button {
            choose(option)
          } label: {
            HStack(spacing: 10) {
              Text(String(Array("ABCDEFGH")[min(order, 7)]))
                .font(.system(size: 12, weight: .bold)).foregroundColor(KC.sub)
                .frame(width: 24, height: 24)
                .background(Circle().fill(KC.cream))
              Text(option)
                .font(.system(size: 16, weight: .medium)).foregroundColor(KC.ink)
                .multilineTextAlignment(.leading)
              Spacer(minLength: 0)
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            .background(
              RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(optionBg(question, option)))
            .overlay(
              RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(optionBorder(question, option), lineWidth: 1.4))
          }
          .buttonStyle(.plain)
          .disabled(locked && optionState(question, option).isEmpty)
        }
      }
    }
  }

  @ViewBuilder
  private func fillArea(_ question: KidQuestion) -> some View {
    let locked = !question.statusOrEmpty.isEmpty || model.busy
    if let alts = question.blanks, !alts.isEmpty {
      KidInlineBlanks(
        stem: question.q,
        blanks: alts,
        values: $model.blanks,
        states: blankStates(question),
        focus: $blankFocus,
        locked: locked)
      if !locked {
        Button {
          hideKeyboard()
          Task { await model.submitBlanks() }
        } label: {
          Text(model.busy ? "正在看…" : "填好了，提交答案")
        }
        .buttonStyle(KidPrimaryButtonStyle(disabled: model.busy))
        .disabled(model.busy)
      }
    } else {
      Text(question.q)
        .font(.system(size: 19, weight: .medium))
        .foregroundColor(KC.ink)
        .fixedSize(horizontal: false, vertical: true)
      if !locked {
        HStack(spacing: 9) {
          TextField("填答案", text: Binding(
            get: { model.blanks.first ?? "" },
            set: { model.blanks = [$0] }))
            .font(.system(size: 20, weight: .bold))
            .multilineTextAlignment(.center)
            .padding(10)
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white))
            .overlay(
              RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(KC.line, lineWidth: 1.6))
            .onSubmit {
              hideKeyboard()
              Task { await model.submitBlanks() }
            }
          Button {
            hideKeyboard()
            Task { await model.submitBlanks() }
          } label: {
            Text("确定")
              .font(.system(size: 15, weight: .bold))
              .foregroundColor(Color(red: 0.243, green: 0.427, blue: 0.714))
              .frame(width: 74, height: 48)
              .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(KC.skySoft))
          }
          .buttonStyle(.plain)
          .disabled(model.busy)
        }
      }
    }
  }

  private func blankStates(_ question: KidQuestion) -> [String] {
    guard !question.statusOrEmpty.isEmpty, question.statusOrEmpty != "skipped" else { return [] }
    if question.statusOrEmpty == "right" {
      return (question.blanks ?? []).indices.map { _ in "right" }
    }
    let mine = (question.userAnswer ?? "").components(
      separatedBy: CharacterSet(charactersIn: "，,、;；"))
    return (question.blanks ?? []).indices.map { order in
      let alts = question.blanks?[order] ?? []
      guard alts.count > 0, mine.indices.contains(order) else { return "" }
      let value = kidNormBlank(mine[order])
      return alts.contains { kidNormBlank($0) == value } ? "right" : "wrong"
    }
  }

  private func choose(_ value: String) {
    guard !model.busy, let question = model.question, question.statusOrEmpty.isEmpty else { return }
    model.picked = value
    hideKeyboard()
    Task { await model.submit(value) }
  }

  private func optionState(_ question: KidQuestion, _ option: String) -> String {
    if question.statusOrEmpty.isEmpty { return model.picked == option ? "picked" : "" }
    if question.statusOrEmpty == "skipped" { return "" }
    if kidOptionPicked(option, question.answer ?? "") { return "right" }
    if kidOptionPicked(option, question.userAnswer ?? "") { return "wrong" }
    return ""
  }

  private func optionBg(_ question: KidQuestion, _ option: String) -> Color {
    switch optionState(question, option) {
    case "right": return KC.mintSoft
    case "wrong": return KC.dangerSoft
    case "picked": return KC.sunSoft
    default: return Color.white
    }
  }

  private func optionBorder(_ question: KidQuestion, _ option: String) -> Color {
    switch optionState(question, option) {
    case "right": return KC.mint
    case "wrong": return KC.danger
    case "picked": return KC.sun
    default: return KC.line
    }
  }

  // MARK: 反馈与操作

  private func feedbackCard(_ fb: KidFeedback, question: KidQuestion) -> some View {
    VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 6) {
        Text(fb.skipped ? "🙂" : fb.correct ? "🎉" : "💡").font(.system(size: 16))
        Text(fb.skipped ? "先放着，这道题不算错题" : fb.correct ? "答对啦！" : "这次没答对")
          .font(.system(size: 14, weight: .bold))
          .foregroundColor(
            fb.skipped ? KC.sub
              : fb.correct ? Color(red: 0.133, green: 0.408, blue: 0.31)
              : Color(red: 0.557, green: 0.184, blue: 0.157))
      }
      if !fb.correct && !fb.skipped {
        Text("正确答案：\(kidDisplayAnswer(question, fb.answer))")
          .font(.system(size: 12.5, weight: .semibold)).foregroundColor(KC.ink)
      }
      if !fb.explain.isEmpty {
        Text(fb.explain)
          .font(.system(size: 12.5))
          .foregroundColor(Color(red: 0.306, green: 0.38, blue: 0.447))
          .fixedSize(horizontal: false, vertical: true)
      }
      if model.autoGoing {
        GeometryReader { proxy in
          ZStack(alignment: .leading) {
            Capsule().fill(KC.line.opacity(0.6))
            Capsule().fill(KC.mint).frame(width: proxy.size.width * model.autoFrac)
          }
        }
        .frame(height: 4)
        Text("马上自动到下一题，也可以直接点").font(.system(size: 10.5)).foregroundColor(KC.sub)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(11)
    .background(
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .fill(fb.skipped ? Color(red: 0.96, green: 0.95, blue: 0.92)
              : fb.correct ? KC.mintSoft : KC.dangerSoft))
  }

  @ViewBuilder
  private func actionRow(_ question: KidQuestion) -> some View {
    HStack(spacing: 8) {
      if question.statusOrEmpty.isEmpty {
        Button {
          Task { await model.skip() }
        } label: {
          Text("先跳过")
        }
        .buttonStyle(KidGhostButtonStyle())
        .disabled(model.busy)
      } else {
        Button {
          model.goNext()
        } label: {
          Text(model.index + 1 >= model.total ? "看结果" : "下一题")
        }
        .buttonStyle(KidPrimaryButtonStyle(disabled: false))
      }
    }
  }

  // MARK: 结算

  private var summaryView: some View {
    let practice = model.data
    let done = practice?.correct ?? 0
    let total = practice?.total ?? model.card.count
    let skipped = practice?.skipped ?? 0
    let stars = practice?.questions.filter { $0.statusOrEmpty == "right" }.count ?? done
    return VStack(spacing: 10) {
      Text("🏆").font(.system(size: 50))
        .frame(width: 96, height: 96)
        .background(Circle().fill(KC.sunSoft))
      Text(done == total && total > 0 ? "全对，太厉害啦！" : "太棒了，做完啦！")
        .font(.system(size: 21, weight: .bold)).foregroundColor(KC.ink)
      if let practice {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 26), spacing: 6)], spacing: 6) {
          ForEach(Array(practice.questions.enumerated()), id: \.offset) { _, item in
            starIcon(item)
          }
        }
        .frame(maxWidth: 300)
      }
      Text("答对 \(done)/\(total) 题 · 星星 +\(stars) 已进账")
        .font(.system(size: 13, weight: .semibold)).foregroundColor(KC.ink)
      Text(
        done == total && total > 0
          ? "全对！这些知识点已经很稳了。"
          : skipped > 0
            ? "跳过的题没算进错题本，想补就再来一组。"
            : "答错的题已经回到错题本，过两天再练一次。")
        .font(.system(size: 12)).foregroundColor(KC.sub)
        .multilineTextAlignment(.center)
      HStack(spacing: 8) {
        Button {
          model.collapse()
        } label: {
          Text("回到聊天")
        }
        .buttonStyle(KidGhostButtonStyle())
        Button {
          Task { await model.again() }
        } label: {
          Text(model.generating ? "正在出题…" : "再来一组")
        }
        .buttonStyle(KidPrimaryButtonStyle(disabled: model.generating))
        .disabled(model.generating)
      }
      .padding(.top, 4)
    }
    .frame(maxWidth: .infinity)
    .padding(16)
    .background(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(KC.paper))
    .overlay(
      RoundedRectangle(cornerRadius: 24, style: .continuous)
        .stroke(Color(red: 1, green: 0.914, blue: 0.749), lineWidth: 2))
    .shadow(color: Color(red: 0.2, green: 0.17, blue: 0.12).opacity(0.08), radius: 13, y: 5)
  }

  private func starIcon(_ item: KidQuestion) -> some View {
    Image(systemName: item.statusOrEmpty == "right" ? "star.fill" : item.statusOrEmpty.isEmpty ? "star" : "star.fill")
      .font(.system(size: 16, weight: .medium))
      .foregroundColor(
        item.statusOrEmpty == "right" ? KC.sun
          : item.statusOrEmpty == "wrong" ? KC.danger
          : Color(red: 0.85, green: 0.82, blue: 0.76))
      .frame(width: 24, height: 24)
  }
}
