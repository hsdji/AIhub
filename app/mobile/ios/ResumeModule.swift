import SwiftUI
import UniformTypeIdentifiers

struct ResumeSuggestion: Decodable, Identifiable {
  var id: String
  var category: String
  var title: String
  var detail: String
  var example: String
}
struct ResumeAnalysis: Decodable {
  var score: Double
  var summary: String
  var strengths: [String]
  var weaknesses: [String]
  var marketInsights: [String]
  var keywords: [String]
  var suggestions: [ResumeSuggestion]
}
struct ResumeMatch: Decodable {
  var score: Double
  var verdict: String
  var matched: [String]
  var gaps: [String]
  var keywords: [String]
  var advice: [String]
  var jobTitle: String?
  var jobDescription: String?
}
struct ResumeSuggestionHistory: Decodable {
  var at: String
  var feedback: String
  var suggestion: ResumeSuggestion
}
struct ResumeSuggestionState: Decodable {
  var feedback: String
  var current: ResumeSuggestion
  var history: [ResumeSuggestionHistory]
}
struct ResumeSummary: Decodable, Identifiable {
  var id: String
  var title: String
  var status: String
  var score: Double?
  var updatedAt: String?
}
struct ResumePreferences: Decodable {
  var revision: Int
  var suggestionIds: [String]?
  var market: String?
  var targetRole: String?
  var jobTitle: String?
  var jobDescription: String?
}
struct ResumeRecord: Decodable, Identifiable {
  var id: String
  var title: String
  var preferences: ResumePreferences?
  var rawText: String
  var analysis: ResumeAnalysis?
  var improvedText: String?
  var adopted: [String]
  var market: String?
  var match: ResumeMatch?
  var suggestionStates: [String: ResumeSuggestionState]?
  var status: String
  var error: String?
}
struct ResumeJob: Decodable, Identifiable {
  var id: String
  var title: String
  var company: String
  var salary: String
  var location: String
  var score: Double
  var reason: String
  var description: String
  var strengths: [String]
  var gaps: [String]
  var url: String
}
struct ResumeCity: Decodable, Identifiable {
  var label: String
  var code: String
  var id: String { code }
}
@MainActor final class ResumeStore: ObservableObject {
  let api: NativeAPI
  @Published var items: [ResumeSummary] = []
  @Published var detail: ResumeRecord?
  @Published var jobs: [ResumeJob] = []
  @Published var cities: [ResumeCity] = []
  @Published var hasCookie = false
  @Published var busy = false
  @Published var error = ""
  @Published var selected: Set<String> = []
  @Published var market = ""
  @Published var targetRole = ""
  @Published var jobTitle = ""
  @Published var jobDescription = ""
  @Published var keyword = ""
  @Published var city = "101010100"
  @Published var salary = ""
  @Published var experience = ""
  @Published var pages = 2
  @Published var feedback: [String: String] = [:]
  var unauthorized: (() -> Void)?
  private var epoch = 0
  init(api: NativeAPI) { self.api = api }
  func reset() {
    epoch += 1
    items = []
    detail = nil
    jobs = []
    selected = []
    feedback = [:]
    market = ""
    targetRole = ""
    jobTitle = ""
    jobDescription = ""
    keyword = ""
    city = "101010100"
    salary = ""
    experience = ""
    pages = 2
    hasCookie = false
    cities = []
    busy = false
    error = ""
  }
  func decoded<T: Decodable>(_ type: T.Type, _ value: Any) throws -> T {
    try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: value))
  }
  func list() async {
    await perform {
      let r = try await self.api.json("/api/resumes")
      return { self.items = try self.decoded([ResumeSummary].self, r["items"] ?? []) }
    }
  }
  // Fetch work completes before the epoch check; account switches cannot publish stale responses.
  func perform(_ operation: () async throws -> (() throws -> Void)) async {
    guard !busy else { return }
    let e = epoch
    busy = true
    error = ""
    defer { if e == epoch { busy = false } }
    do {
      let apply = try await operation()
      guard e == epoch else { return }
      try apply()
    } catch {
      if e == epoch {
        self.error = error.localizedDescription
        if (error as? HubError)?.status == 401 { self.unauthorized?() }
      }
    }
  }
  func apply(_ r: [String: Any]) throws {
    let record = try decoded(ResumeRecord.self, r["resume"] ?? [:])
    detail = record
    selected = Set(record.preferences?.suggestionIds ?? record.adopted)
    market = record.preferences?.market ?? record.market ?? ""
    jobTitle = record.preferences?.jobTitle ?? record.match?.jobTitle ?? ""
    jobDescription = record.preferences?.jobDescription ?? record.match?.jobDescription ?? ""
    targetRole = record.preferences?.targetRole ?? ""
    feedback = [:]
    jobs = []
  }
  func open(_ id: String) async {
    await perform {
      let r = try await self.api.json("/api/resumes/\(id)")
      return { try self.apply(r) }
    }
  }
  func create(title: String, text: String) async {
    guard !title.trimmingCharacters(in: .whitespaces).isEmpty,
      !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else {
      error = "请填写标题和简历内容"
      return
    }
    guard title.count <= 80, text.count <= 200000 else {
      error = "标题最多80字，简历最多20万字"
      return
    }
    await perform {
      let r = try await self.api.json(
        "/api/resumes", method: "POST", body: ["title": title, "content": text])
      return { try self.apply(r) }
    }
  }
  func upload(_ url: URL) async {
    guard ["pdf", "docx", "txt", "md"].contains(url.pathExtension.lowercased()) else {
      error = "简历支持 PDF、DOCX、TXT、MD"
      return
    }
    await perform {
      let access = url.startAccessingSecurityScopedResource()
      defer { if access { url.stopAccessingSecurityScopedResource() } }
      let r = try await self.api.upload(kb: nil, url: url, path: "/api/resumes/upload")
      return { try self.apply(r) }
    }
  }
  func action(_ name: String, body: [String: Any]) async {
    guard let id = detail?.id else { return }
    await perform {
      _ = try await self.api.json("/api/resumes/\(id)/\(name)", method: "POST", body: body)
      let r = try await self.api.json("/api/resumes/\(id)")
      return {
        let record = try self.decoded(ResumeRecord.self, r["resume"] ?? [:])
        self.detail = record
        let valid = Set(record.analysis?.suggestions.map { $0.id } ?? [])
        self.selected.formIntersection(valid)
        if name == "analyze" { self.feedback = [:] }
        if name.hasPrefix("suggestions/") { self.feedback = [:] }
      }
    }
  }
  func saveDraft() async {
    guard let id = detail?.id else { return }
    await perform {
      let r = try await self.api.json(
        "/api/resumes/\(id)/preferences", method: "POST",
        body: [
          "revision": self.detail?.preferences?.revision ?? 0,
          "suggestionIds": Array(self.selected).sorted(), "market": self.market,
          "targetRole": self.targetRole, "jobTitle": self.jobTitle,
          "jobDescription": self.jobDescription,
        ])
      return { try self.apply(r) }
    }
  }
  func analyze() async {
    guard market.count <= 2000 else {
      error = "目标市场最多2000字"
      return
    }
    await action("analyze", body: ["market": market])
  }
  func improve() async {
    guard !selected.isEmpty else {
      error = "请先在分析页勾选至少一条建议"
      return
    }
    guard targetRole.count <= 80 else {
      error = "目标职位最多80字"
      return
    }
    await action(
      "improve", body: ["suggestionIds": Array(selected).sorted(), "targetRole": targetRole])
  }
  func refine(_ id: String) async {
    let text = feedback[id] ?? ""
    guard text.trimmingCharacters(in: .whitespacesAndNewlines).count >= 2, text.count <= 1000 else {
      error = "评价需填写2至1000字"
      return
    }
    await action("suggestions/\(id)/refine", body: ["feedback": text])
  }
  func match() async {
    guard !jobTitle.trimmingCharacters(in: .whitespaces).isEmpty, jobTitle.count <= 80,
      jobDescription.trimmingCharacters(in: .whitespacesAndNewlines).count >= 10,
      jobDescription.count <= 6000
    else {
      error = "请填写职位名称及10至6000字职位描述"
      return
    }
    await action("match", body: ["jobTitle": jobTitle, "jobDescription": jobDescription])
  }
  func remove(_ id: String) async {
    await perform {
      _ = try await self.api.json("/api/resumes/\(id)", method: "DELETE")
      let r = try await self.api.json("/api/resumes")
      return {
        self.items = try self.decoded([ResumeSummary].self, r["items"] ?? [])
        if self.detail?.id == id { self.detail = nil }
      }
    }
  }
  func loadJobs() async {
    guard let id = detail?.id else { return }
    await perform {
      let r = try await self.api.json("/api/jobs?resumeId=\(id)")
      let status = try? await self.api.json("/api/jobs/boss/status")
      return {
        self.jobs = try self.decoded([ResumeJob].self, r["items"] ?? [])
        self.hasCookie = status?["hasCookie"] as? Bool ?? false
        self.cities = try self.decoded([ResumeCity].self, status?["cities"] ?? [])
      }
    }
  }
  func saveCookie(_ cookie: String) async {
    guard cookie.trimmingCharacters(in: .whitespacesAndNewlines).count >= 20 else {
      error = "请粘贴完整 Cookie"
      return
    }
    await perform {
      let r = try await self.api.json(
        "/api/jobs/boss/cookie", method: "POST", body: ["cookie": cookie])
      return { self.hasCookie = r["hasCookie"] as? Bool ?? false }
    }
  }
  func searchJobs() async {
    guard let id = detail?.id, !keyword.trimmingCharacters(in: .whitespaces).isEmpty,
      keyword.count <= 40
    else {
      error = "请填写40字以内岗位关键词"
      return
    }
    await perform {
      let r = try await self.api.json(
        "/api/jobs/search", method: "POST",
        body: [
          "resumeId": id, "keyword": self.keyword, "city": self.city, "salary": self.salary,
          "experience": self.experience, "pages": self.pages,
        ])
      return { self.jobs = try self.decoded([ResumeJob].self, r["items"] ?? []) }
    }
  }
  func removeJob(_ id: String) async {
    await perform {
      _ = try await self.api.json("/api/jobs/\(id)", method: "DELETE")
      return { self.jobs.removeAll { $0.id == id } }
    }
  }
}
struct ResumeHome: View {
  @ObservedObject var store: ResumeStore
  @State private var importer = false
  @State private var paste = false
  @State private var title = ""
  @State private var text = ""
  @State private var deletion: ResumeSummary?
  var body: some View {
    List {
      Section {
        Text("与网页版共用简历和分析结果。打开或刷新可获取最新数据。").font(.subheadline).foregroundColor(.secondary)
        Button("上传简历 · PDF / DOCX / TXT / MD") { importer = true }
        Button("粘贴简历文字") { paste = true }
        if store.busy { ProgressView("正在处理，请稍候…") }
        if !store.error.isEmpty { Text(store.error).foregroundColor(.orange) }
      }
      Section("我的简历") {
        if store.items.isEmpty && !store.busy { Text("暂无简历，请上传或粘贴文字").foregroundColor(.secondary) }
        ForEach(store.items) { item in
          NavigationLink {
            ResumeDetailPage(store: store, id: item.id)
          } label: {
            VStack(alignment: .leading, spacing: 5) {
              Text(item.title)
              Text(
                "\(item.status == "analyzed" ? "已分析" : item.status == "failed" ? "分析失败" : "待分析")\(item.score.map { " · \(Int($0))分" } ?? "")"
              ).font(.caption).foregroundColor(.secondary)
            }
          }.swipeActions { Button("删除", role: .destructive) { deletion = item } }
        }
      }
    }.navigationTitle("简历分析").navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("刷新") { Task { await store.list() } }.disabled(store.busy) }
      .task { await store.list() }
      .disabled(store.busy)
      .fileImporter(
        isPresented: $importer,
        allowedContentTypes: [
          .pdf, .plainText, UTType(filenameExtension: "docx") ?? .data,
          UTType(filenameExtension: "md") ?? .plainText,
        ]
      ) { result in
        if case .success(let url) = result {
          Task {
            await store.upload(url)
            if store.detail != nil { await store.list() }
          }
        }
        if case .failure(let err) = result { store.error = err.localizedDescription }
      }
      .sheet(isPresented: $paste) {
        NavigationView {
          Form {
            TextField("标题", text: $title)
            TextEditor(text: $text).frame(minHeight: 240).accessibilityLabel("简历原文")
            if !store.error.isEmpty { Text(store.error).foregroundColor(.orange) }
          }.navigationTitle("粘贴简历").toolbar {
            ToolbarItem(placement: .cancellationAction) {
              Button("取消") { paste = false }.disabled(store.busy)
            }
            ToolbarItem(placement: .confirmationAction) {
              Button(store.busy ? "保存中…" : "保存") {
                hideKeyboard()
                Task {
                  await store.create(title: title, text: text)
                  if store.error.isEmpty {
                    paste = false
                    title = ""
                    text = ""
                    await store.list()
                  }
                }
              }.disabled(store.busy)
            }
          }
        }
      }
      .alert(
        "删除简历及分析结果？",
        isPresented: Binding(get: { deletion != nil }, set: { if !$0 { deletion = nil } })
      ) {
        Button("取消", role: .cancel) { deletion = nil }
        Button("删除", role: .destructive) {
          if let id = deletion?.id { Task { await store.remove(id) } }
          deletion = nil
        }
      } message: {
        Text("此操作会同步到网页，无法撤销。")
      }
  }
}
struct ResumeDetailPage: View {
  @ObservedObject var store: ResumeStore
  let id: String
  @EnvironmentObject var hub: HubModel
  @State private var section = 0
  @State private var cookie = ""
  @State private var cookieEditor = false
  @State private var exportBusy = false
  var body: some View {
    VStack(spacing: 0) {
      if store.busy || exportBusy { ProgressView("正在处理，模型调用可能需要一些时间…").padding(8) }
      if !store.error.isEmpty {
        Text(store.error).font(.caption).foregroundColor(.orange).padding(8)
      }
      Picker("内容", selection: $section) {
        Text("原文").tag(0)
        Text("分析").tag(1)
        Text("优化").tag(2)
        Text("岗位").tag(3)
      }.pickerStyle(.segmented).padding(.horizontal)
      if let record = store.detail, record.id == id {
        Form {
          if section == 0 {
            Section("简历原文") {
              Text(record.rawText).textSelection(.enabled)
              Button("保存 / 分享 Markdown") { exportFile(pdf: false) }
            }
          } else if section == 1 {
            Section("目标市场 / 岗位") {
              TextField("例如：上海 iOS 开发，关注项目成果", text: $store.market)
              Button(record.analysis == nil ? "开始分析" : "重新分析（替换旧建议）") {
                hideKeyboard()
                Task { await store.analyze() }
              }
            }
            if let analysis = record.analysis {
              Section("综合评分 · \(Int(analysis.score)) / 100") { Text(analysis.summary) }
              bulletSection("优势", analysis.strengths)
              bulletSection("不足", analysis.weaknesses)
              bulletSection("市场洞察", analysis.marketInsights)
              bulletSection("关键词", analysis.keywords)
              Section("选择采纳的建议") {
                Text("选择要采纳的建议后生成优化简历；保存草稿可同步勾选与输入内容。").font(.caption).foregroundColor(.secondary)
                ForEach(analysis.suggestions) { suggestion in
                  let state = record.suggestionStates?[suggestion.id]
                  let item = state?.current ?? suggestion
                  VStack(alignment: .leading, spacing: 10) {
                    Toggle(
                      item.title,
                      isOn: Binding(
                        get: { store.selected.contains(item.id) },
                        set: {
                          if $0 {
                            store.selected.insert(item.id)
                          } else {
                            store.selected.remove(item.id)
                          }
                        }))
                    Text(item.category).font(.caption).foregroundColor(.secondary)
                    Text(item.detail)
                    if !item.example.isEmpty {
                      Text("示例：\(item.example)").font(.subheadline).textSelection(.enabled)
                    }
                    TextField(
                      "评价此建议，让 AI 重写",
                      text: Binding(
                        get: { store.feedback[item.id] ?? "" },
                        set: { store.feedback[item.id] = $0 }))
                    Button("根据评价重写此建议") {
                      hideKeyboard()
                      Task { await store.refine(item.id) }
                    }
                    if let history = state?.history, !history.isEmpty {
                      DisclosureGroup("查看重写历史 · \(history.count)") {
                        ForEach(Array(history.enumerated()), id: \.offset) { _, entry in
                          VStack(alignment: .leading) {
                            Text(entry.at).font(.caption)
                            Text("评价：\(entry.feedback)")
                            Text(entry.suggestion.detail)
                          }
                        }
                      }
                    }
                  }.padding(.vertical, 8)
                }
              }
            } else {
              Section { Text("分析后可查看评分、优势不足和逐条改进建议。") }
            }
            if let error = record.error, !error.isEmpty {
              Section("服务端状态") { Text(error).foregroundColor(.orange) }
            }
          } else if section == 2 {
            Section("生成优化版本") {
              TextField("目标职位（可选）", text: $store.targetRole)
              Text("已选 \(store.selected.count) 条建议，可在「分析」页修改").font(.caption)
              Button("生成优化简历") {
                hideKeyboard()
                Task { await store.improve() }
              }.disabled(record.analysis == nil)
            }
            if let improved = record.improvedText, !improved.isEmpty {
              Section("优化简历") { Text(improved).textSelection(.enabled) }
              Section("导出") {
                Button("保存 / 分享 PDF") { exportFile(pdf: true) }
                Button("保存 / 分享 Markdown") { exportFile(pdf: false) }
              }
            }
          } else {
            Section("岗位匹配") {
              TextField("目标职位", text: $store.jobTitle)
              TextEditor(text: $store.jobDescription).frame(minHeight: 120).accessibilityLabel(
                "职位描述")
              Button("分析岗位匹配度") {
                hideKeyboard()
                Task { await store.match() }
              }
              if let match = record.match {
                Text("匹配度 \(Int(match.score)) / 100").font(.headline)
                Text(match.verdict)
                bulletSection("匹配项", match.matched)
                bulletSection("差距", match.gaps)
                bulletSection("关键词", match.keywords)
                bulletSection("行动建议", match.advice)
              }
            }
            Section("岗位推荐 · BOSS") {
              Button("刷新推荐与连接状态") { Task { await store.loadJobs() } }
              Text(store.hasCookie ? "已配置服务器 BOSS 连接" : "未配置 BOSS 连接").font(.caption)
              Button("配置 BOSS Cookie") { cookieEditor = true }
              TextField("搜索关键词", text: $store.keyword)
              if !store.cities.isEmpty {
                Picker("城市", selection: $store.city) {
                  ForEach(store.cities) { Text($0.label).tag($0.code) }
                }
              }
              Picker("薪资", selection: $store.salary) {
                Text("不限").tag("")
                ForEach(["10-20K", "20-30K", "30-50K", "50K以上"], id: \.self) { Text($0).tag($0) }
              }
              Picker("经验", selection: $store.experience) {
                Text("不限").tag("")
                ForEach(["1-3年", "3-5年", "5-10年"], id: \.self) { Text($0).tag($0) }
              }
              Stepper("搜索页数：\(store.pages)", value: $store.pages, in: 1...3)
              Button("搜索并按简历匹配排序") {
                hideKeyboard()
                Task { await store.searchJobs() }
              }.disabled(!store.hasCookie)
            }
            ForEach(store.jobs) { job in
              Section("\(job.title) · \(Int(job.score))分") {
                Text("\(job.company) · \(job.salary) · \(job.location)")
                Text(job.reason)
                DisclosureGroup("职位详情") {
                  Text(job.description)
                  bulletSection("优势", job.strengths)
                  bulletSection("差距", job.gaps)
                }
                if let url = URL(string: job.url),
                  ["http", "https"].contains(url.scheme?.lowercased() ?? "")
                {
                  Link("查看原岗位", destination: url)
                }
                Button("移除此推荐", role: .destructive) { Task { await store.removeJob(job.id) } }
              }
            }
          }
        }.dismissKeyboardOnScroll().disabled(store.busy || exportBusy)
      } else if !store.busy {
        Text("无法读取简历，请刷新重试").padding()
      }
    }.navigationTitle(store.detail?.id == id ? store.detail?.title ?? "简历" : "简历")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItemGroup(placement: .navigationBarTrailing) {
          Button("保存草稿") {
            hideKeyboard()
            Task { await store.saveDraft() }
          }.disabled(store.busy)
          Button("刷新") { Task { await store.open(id) } }.disabled(store.busy)
        }
      }
      .task {
        await store.open(id)
        if store.detail?.id == id {
          section = store.detail?.analysis == nil ? 0 : 1
          await store.loadJobs()
        }
      }
      .sheet(isPresented: $cookieEditor, onDismiss: { cookie = "" }) {
        NavigationView {
          Form {
            Text("Cookie 将提交给你的服务器，不保存在 App。使用与网页版相同的 BOSS 连接配置。").font(.caption)
            SecureField("完整 Cookie", text: $cookie)
            if !store.error.isEmpty { Text(store.error).foregroundColor(.orange) }
            Button("保存到服务器") {
              Task {
                await store.saveCookie(cookie)
                if store.error.isEmpty {
                  cookie = ""
                  cookieEditor = false
                }
              }
            }.disabled(store.busy)
          }.navigationTitle("BOSS 连接").toolbar {
            Button("关闭") {
              cookie = ""
              cookieEditor = false
            }
          }
        }
      }
  }
  func exportFile(pdf: Bool) {
    guard !exportBusy else { return }
    exportBusy = true
    let session = hub.sessionEpoch
    Task {
      defer { exportBusy = false }
      do {
        let file = SharedFile(
          url: try await store.api.download(
            "/api/resumes/\(id)/\(pdf ? "export.pdf" : "export")", fileExtension: pdf ? "pdf" : "md"
          ))
        guard session == hub.sessionEpoch, hub.signedIn else { return }
        hub.shared = file
      } catch {
        if session == hub.sessionEpoch {
          store.error = error.localizedDescription
          if (error as? HubError)?.status == 401 { store.unauthorized?() }
        }
      }
    }
  }
  @ViewBuilder func bulletSection(_ title: String, _ lines: [String]) -> some View {
    if !lines.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        Text(title).font(.headline)
        ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
          Text("• " + line).textSelection(.enabled)
        }
      }
    }
  }
}
