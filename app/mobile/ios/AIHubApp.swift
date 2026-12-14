import AVFoundation
import Speech
import SwiftUI
import UIKit
import UniformTypeIdentifiers

private let ink = Color(red: 0.04, green: 0.06, blue: 0.11)
private let surface = Color(red: 0.09, green: 0.13, blue: 0.20)
private let violet = Color(red: 0.48, green: 0.52, blue: 1)
struct HubItem: Identifiable {
  var id: String
  var title: String
  var detail: String = ""
}
struct ChatLine: Identifiable {
  var id = UUID().uuidString
  var role: String
  var text: String
  var fileID: String?
  var fileName: String?
  var status = ""
  var reasoning = ""
  var attachments: [String] = []
}
@MainActor final class HubModel: ObservableObject {
  let api = NativeAPI()
  lazy var resumes: ResumeStore = {
    let store = ResumeStore(api: api)
    store.unauthorized = { [weak self] in
      self?.clear()
      self?.error = "登录已过期，请重新登录"
    }
    return store
  }()
  @Published var signedIn = false
  @Published var username = ""
  @Published var busy = false
  @Published var error = ""
  @Published var registration = false
  @Published var tab = 0
  @Published var conversations: [HubItem] = []
  /// 对话 v2：孩子列表 + 当前孩子专属对话的归属与摘要
  @Published var children: [KidChild] = []
  @Published var currentChildID = ""
  @Published var chatChildID = ""
  @Published var convChildName = ""
  @Published var convSummary = ""
  @Published var convSummaryUpto = 0
  @Published var compressing = false
  @Published var bases: [HubItem] = []
  @Published var documents: [HubItem] = []
  @Published var messages: [ChatLine] = []
  @Published var conversationID: String?
  @Published var assistantID: String?
  @Published var selectedKB = ""
  @Published var skills: [HubItem] = []
  @Published var selectedSkills: Set<String> = []
  @Published var skillsError = ""
  @Published var skillsLoading = false
  @Published var thinking = false
  @Published var analysisConversation = false
  @Published var analysisKind = "问题分析"
  @Published var analysisGoal = ""
  @Published var analysisMaterial = ""
  @Published var analysisConstraints = ""
  @Published var draft = ""
  @Published var attachmentName = ""
  @Published var attachmentText = ""
  @Published var attaching = false
  @Published var attachmentStatus = ""
  @Published var attachmentError = ""
  @Published var attachmentPhoto: UIImage?
  private var attachmentURL: URL?
  private var attachmentAttempt = UUID()
  func removeAttachment() {
    attachmentAttempt = UUID()
    attachmentURL = nil
    attachmentName = ""
    attachmentText = ""
    attachmentStatus = ""
    attachmentError = ""
    attachmentPhoto = nil
    attaching = false
  }
  func retryAttachment() async {
    if let url = attachmentURL { await attach(url, name: attachmentName) }
  }

  @Published var recording = false
  private var engine: AVAudioEngine?
  private var speechRequest: SFSpeechAudioBufferRecognitionRequest?
  private var speechTask: SFSpeechRecognitionTask?
  @Published var running = false
  @Published var recovering = false
  @Published var photoText = ""
  @Published var photoTitle = "照片笔记"
  @Published var photoSending = false
  @Published var photoImage: UIImage?
  @Published var recognizing = false
  private var recognitionRun = UUID()
  private var recognitionTask: Task<[String: Any], Error>?
  @Published var analysisResources: [AnalysisResource] = []
  func cancelRecognition() {
    recognitionRun = UUID()
    recognitionTask?.cancel()
    recognitionTask = nil
    recognizing = false
  }
  func sendPhotoToAI() async {
    guard !photoSending, tab == 2 else { return }
    let account = epoch
    photoSending = true
    defer { if account == epoch { photoSending = false } }
    guard !recognizing, !photoText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      error = "请先完成识别或填写文字"
      return
    }
    let text = photoText
    guard text.utf16.count <= 32000 else {
      error = "识别文字超过32000字，请缩短后发送"
      return
    }
    if running { await stop() }
    guard signedIn, account == epoch else { return }
    newChat()
    tab = 0
    send(text)
  }
  func addAnalysisResource(_ url: URL, name: String? = nil, photo: UIImage? = nil) async {
    guard analysisResources.count < 4 else {
      error = "最多上传4份分析资料"
      return
    }
    let item = AnalysisResource(name: name ?? url.lastPathComponent, source: url, photo: photo)
    analysisResources.append(item)
    let e = epoch
    let access = url.startAccessingSecurityScopedResource()
    defer { if access { url.stopAccessingSecurityScopedResource() } }
    do {
      let api = self.api
      let result = try await Task.detached { try await api.upload(kb: nil, url: url) }.value
      guard e == epoch, let i = analysisResources.firstIndex(where: { $0.id == item.id }) else {
        return
      }
      guard let text = result["text"] as? String,
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      else { throw HubError(status: 422, message: "未解析到文字，请换用清晰资料") }
      analysisResources[i].text = text
      analysisResources[i].status = "已就绪"
    } catch {
      guard e == epoch, let i = analysisResources.firstIndex(where: { $0.id == item.id }) else {
        return
      }
      analysisResources[i].status = "失败"
      analysisResources[i].error = error.localizedDescription
      if (error as? HubError)?.status == 401 { failure(error) }
    }
  }
  func addAnalysisPhoto(_ image: UIImage) async {
    let size = image.size
    let scale = min(1, 2400 / max(size.width, size.height))
    let resized = CGSize(width: size.width * scale, height: size.height * scale)
    guard
      let bytes = UIGraphicsImageRenderer(size: resized).image(actions: { _ in
        image.draw(in: CGRect(origin: .zero, size: resized))
      }).jpegData(compressionQuality: 0.88)
    else { return }
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(
      UUID().uuidString + ".jpg")
    do {
      try bytes.write(to: url)
      await addAnalysisResource(url, name: "资料照片.jpg", photo: image)
    } catch { failure(error) }
  }

  @Published var shared: SharedFile?
  private var generation: Task<Void, Never>?
  private var epoch = 0
  var sessionEpoch: Int { epoch }
  private var activeRun = UUID()
  func failure(_ e: Error) {
    error = e.localizedDescription
    if let e = e as? HubError, e.status == 401 {
      clear()
      error = "登录已过期，请重新登录"
    }
  }
  func bootstrap() async {
    if api.hasSession {
      busy = true
      do {
        let r = try await api.json("/api/auth/me")
        username = (r["user"] as? [String: Any])?["username"] as? String ?? ""
        signedIn = true
        await loadBases()
      } catch { failure(error) }
      busy = false
    }
    do {
      let r = try await api.json("/api/auth/status")
      registration = r["registrationEnabled"] as? Bool ?? false
    } catch { if !signedIn { self.error = error.localizedDescription } }
  }
  func login(_ name: String, _ password: String) async {
    guard !busy else { return }
    busy = true
    error = ""
    do {
      let r = try await api.json(
        "/api/auth/login", method: "POST", body: ["username": name, "password": password])
      username = (r["user"] as? [String: Any])?["username"] as? String ?? name
      signedIn = true
      await loadBases()
    } catch { failure(error) }
    busy = false
  }
  func clear() {
    resumes.reset()
    epoch += 1
    generation?.cancel()
    cancelRecognition()
    photoSending = false
    photoImage = nil
    analysisResources = []
    endVoice()
    removeAttachment()
    signedIn = false
    username = ""
    messages = []
    conversations = []
    bases = []
    documents = []
    photoText = ""
    photoTitle = "照片笔记"
    draft = ""
    conversationID = nil
    assistantID = nil
    selectedKB = ""
    selectedSkills = []
    skills = []
    skillsError = ""
    analysisGoal = ""
    analysisMaterial = ""
    analysisConstraints = ""
    analysisConversation = false
    running = false
    recovering = false
    recognizing = false
    shared = nil
    tab = 0
    try? api.save("")
  }
  func logout() async {
    UserDefaults.standard.removeObject(forKey: PracticeReminder.remainingKey)
    UserDefaults.standard.removeObject(forKey: PracticeReminder.enabledKey)
    await PracticeReminder.clear()
    guard !running else {
      error = "请先停止当前回答，再退出登录"
      return
    }
    busy = true
    do {
      _ = try await api.json("/api/auth/logout", method: "POST", body: [:])
      clear()
    } catch { failure(error) }
    busy = false
  }
  func loadBases() async {
    let e = epoch
    do {
      let r = try await api.json("/api/knowledge-bases")
      guard e == epoch else { return }
      bases = (r["items"] as? [[String: Any]] ?? []).map {
        HubItem(
          id: $0["id"] as? String ?? "", title: $0["name"] as? String ?? "",
          detail: "\($0["doc_count"] as? Int ?? 0) 份文档")
      }
    } catch { failure(error) }
  }
  func loadChildren() async {
    let e = epoch
    do {
      let r = try await api.json("/api/children")
      guard e == epoch else { return }
      let data = try JSONSerialization.data(withJSONObject: r)
      children = (try? JSONDecoder().decode(KidChildren.self, from: data))?.items ?? []
      if currentChildID.isEmpty { currentChildID = children.first?.id ?? "" }
    } catch {
      if let e = error as? HubError, e.status == 401 { failure(e) }
    }
  }
  /// 对话列表：不传 childId 是普通对话，传了是该孩子的专属对话
  func history(childId: String = "") async {
    do {
      let path = childId.isEmpty
        ? "/api/conversations" : "/api/conversations?childId=\(childId)"
      let r = try await api.json(path)
      conversations = (r["items"] as? [[String: Any]] ?? []).map {
        HubItem(
          id: $0["id"] as? String ?? "", title: $0["title"] as? String ?? "新对话",
          detail: $0["last_message"] as? String ?? "")
      }
    } catch { failure(error) }
  }
  func deleteConversation(_ id: String) async {
    guard !(running && id == conversationID) else {
      error = "请先停止当前回答"
      return
    }
    do {
      _ = try await api.json("/api/conversations/\(id)", method: "DELETE")
      conversations.removeAll { $0.id == id }
      if id == conversationID {
        // 删除后留在原来的对话类型里：孩子专属继续以同一孩子新开
        newChat(child: chatChildID.isEmpty ? nil : chatChildID)
      }
    } catch { failure(error) }
  }
  /// 手动压缩：把最近 10 轮之外的旧对话并进摘要
  func compressNow() async {
    guard let id = conversationID, !compressing, !running else { return }
    compressing = true
    defer { compressing = false }
    do {
      let r = try await api.json("/api/conversations/\(id)/compress", method: "POST", body: [:])
      guard id == conversationID else { return }
      convSummary = r["summary"] as? String ?? ""
      convSummaryUpto = r["upto"] as? Int ?? 0
      if r["compressed"] as? Bool != true {
        error = "暂时没有可压缩的内容：保留最近 10 轮原文，更早的对话才会并进摘要"
      }
    } catch { failure(error) }
  }
  /// 回答完成后服务端会自动压缩上下文：稍等一拍把新摘要取回来
  func refreshSummary() async {
    guard let id = conversationID else { return }
    try? await Task.sleep(nanoseconds: 2_000_000_000)
    guard id == conversationID else { return }
    guard let r = try? await api.json("/api/conversations/\(id)"),
      let conv = r["conversation"] as? [String: Any]
    else { return }
    convSummary = conv["summary"] as? String ?? ""
    convSummaryUpto = conv["summaryUpto"] as? Int ?? 0
    if let child = conv["child"] as? [String: Any], let name = child["name"] as? String {
      convChildName = name
    }
  }
  func open(_ id: String) async {
    guard !running || recovering else {
      error = "请先停止当前回答"
      return
    }
    do {
      let r = try await api.json("/api/conversations/\(id)")
      conversationID = id
      convChildName = ""
      convSummary = ""
      convSummaryUpto = 0
      if let conv = r["conversation"] as? [String: Any] {
        selectedSkills = Set(conv["skillIds"] as? [String] ?? [])
        selectedKB = (conv["kb_ids"] as? [String])?.first ?? ""
        convSummary = conv["summary"] as? String ?? ""
        convSummaryUpto = conv["summaryUpto"] as? Int ?? 0
        if let child = conv["child"] as? [String: Any], let name = child["name"] as? String {
          convChildName = name
        }
        if let cid = conv["childId"] as? String, !cid.isEmpty {
          chatChildID = cid
          currentChildID = cid
        } else {
          chatChildID = ""
        }
      }
      messages = (r["messages"] as? [[String: Any]] ?? []).map { row in
        let meta = row["meta"] as? [String: Any] ?? [:]
        return ChatLine(
          id: row["id"] as? String ?? UUID().uuidString,
          role: row["role"] as? String ?? "assistant", text: row["content"] as? String ?? "",
          fileID: meta["fileId"] as? String, fileName: meta["fileName"] as? String,
          status: meta["status"] as? String ?? "", reasoning: meta["reasoning"] as? String ?? "",
          attachments: (meta["attachments"] as? [[String: Any]] ?? meta["images"]
            as? [[String: Any]] ?? []).compactMap { $0["name"] as? String })
      }
      analysisConversation =
        messages.first(where: { $0.role == "user" })?.text.hasPrefix("分析任务：") == true
      recovering = messages.last?.status == "running"
      running = recovering
      if recovering { assistantID = messages.last?.id }
      tab = 0
    } catch { failure(error) }
  }
  func newChat(child: String? = nil) {
    guard !running else {
      error = "请先停止当前回答"
      return
    }
    removeAttachment()
    messages = []
    analysisConversation = false
    conversationID = nil
    assistantID = nil
    draft = ""
    chatChildID = child ?? ""
    if let child { currentChildID = child }
    convChildName = chatChildID.isEmpty ? "" : (children.first { $0.id == chatChildID }?.name ?? "")
    convSummary = ""
    convSummaryUpto = 0
  }
  func send(_ input: String? = nil) {
    endVoice()
    let question = (input ?? draft).trimmingCharacters(in: .whitespacesAndNewlines)
    let q =
      attachmentText.isEmpty
      ? question : question + "\n\n【用户附件：" + attachmentName + "】\n" + attachmentText
    guard !q.isEmpty, !running, !attaching else { return }
    if !attachmentName.isEmpty && attachmentText.isEmpty {
      error = "附件尚未就绪，请重试或移除后发送"
      return
    }
    guard q.count <= 32000 else {
      error = "内容过长，请缩短到 32000 字以内"
      return
    }
    error = ""
    let attachedName = attachmentName
    removeAttachment()
    draft = ""
    running = true
    recovering = false
    assistantID = nil
    messages.append(
      ChatLine(role: "user", text: q, attachments: attachedName.isEmpty ? [] : [attachedName]))
    let answer = ChatLine(role: "assistant", text: "")
    messages.append(answer)
    var payload: [String: Any] = [
      "message": q, "skillIds": Array(selectedSkills).sorted(),
      "thinking": thinking || analysisConversation,
    ]
    if !attachedName.isEmpty { payload["attachments"] = [["name": attachedName, "text": ""]] }
    if let conversationID {
      payload["conversationId"] = conversationID
    } else if !chatChildID.isEmpty {
      // 新建的孩子专属对话：带上孩子，服务端会读资料库/错题本并自动命名
      payload["childId"] = chatChildID
    }
    if !selectedKB.isEmpty {
      payload["kbIds"] = [selectedKB]
      payload["useKnowledge"] = true
    }
    let e = epoch
    let run = UUID()
    activeRun = run
    let box = GenerationBox()
    generationBox = box
    generation = Task {
      do {
        try await api.stream(payload) { [weak self] event in
          guard let self = self, self.epoch == e else { return }
          if event["type"] as? String == "meta" {
            box.assistantID = event["assistantId"] as? String
          }
          if box.stopped {
            if let id = box.assistantID, !box.stopSent {
              box.stopSent = true
              do {
                _ = try await self.api.json(
                  "/api/chat/stop", method: "POST", body: ["messageId": id])
              } catch { self.error = "本地已停止；服务端停止失败，请检查历史会话：" + error.localizedDescription }
              box.task?.cancel()
            }
            return
          }
          self.receive(event, answerID: answer.id, epoch: e, run: run)
        }
      } catch {
        if e == epoch && run == activeRun {
          failure(error)
          running = false
          if let i = messages.firstIndex(where: { $0.id == answer.id }) {
            messages[i].status = "interrupted"
          }
        }
      }
      if e == epoch && run == activeRun { running = false }
    }
    box.task = generation
  }
  private func receive(_ event: [String: Any], answerID: String, epoch e: Int, run: UUID) {
    guard e == epoch, run == activeRun, let i = messages.firstIndex(where: { $0.id == answerID })
    else { return }
    switch event["type"] as? String {
    case "meta":
      conversationID = event["conversationId"] as? String
      assistantID = event["assistantId"] as? String
      if !chatChildID.isEmpty {
        convChildName =
          children.first { $0.id == chatChildID }?.name ?? convChildName
      }
    case "reasoning": messages[i].reasoning += event["content"] as? String ?? ""
    case "delta": messages[i].text += event["content"] as? String ?? ""
    case "error", "notice": error = event["message"] as? String ?? "生成遇到问题"
    case "file":
      messages[i].fileID = event["fileId"] as? String
      messages[i].fileName = event["fileName"] as? String
    case "done":
      running = false
      messages[i].status = event["status"] as? String ?? "done"
      // 服务端回答后会自动压缩孩子对话上下文，稍后把新摘要取回来
      if !chatChildID.isEmpty { Task { await refreshSummary() } }
    default: break
    }
  }
  final class GenerationBox {
    var stopped = false
    var stopSent = false
    var assistantID: String?
    var task: Task<Void, Never>?
  }
  private var generationBox: GenerationBox?
  func stop() async {
    guard running else { return }
    let box = generationBox
    box?.stopped = true
    activeRun = UUID()
    running = false
    recovering = false
    if let i = messages.indices.last { messages[i].status = "stopped" }
    guard let id = assistantID ?? box?.assistantID else {
      error = "已停止显示；连接建立后会自动停止服务端任务"
      return
    }
    box?.stopSent = true
    box?.task?.cancel()
    do { _ = try await api.json("/api/chat/stop", method: "POST", body: ["messageId": id]) } catch {
      self.error = "本地已停止；服务端停止失败，请检查历史会话：" + error.localizedDescription
    }
    box?.task?.cancel()
  }
  func attach(_ url: URL, name: String? = nil) async {
    guard !attaching, !running else { return }
    let e = epoch
    let attempt = UUID()
    attachmentAttempt = attempt
    if name == nil { attachmentPhoto = nil }
    attachmentURL = url
    attachmentName = name ?? url.lastPathComponent
    attachmentText = ""
    attachmentStatus = "正在上传并解析…"
    attachmentError = ""
    attaching = true
    let access = url.startAccessingSecurityScopedResource()
    defer { if access { url.stopAccessingSecurityScopedResource() } }
    do {
      let api = self.api
      let result = try await Task.detached(priority: .userInitiated) {
        try await api.upload(kb: nil, url: url)
      }.value
      guard e == epoch, attempt == attachmentAttempt else { return }
      guard let text = result["text"] as? String,
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      else { throw HubError(status: 422, message: "未识别到文字，请换一张清晰照片或补充文字") }
      attachmentText = text
      attachmentStatus = "已就绪 · \(text.count) 字 · 点击预览"
      attaching = false
    } catch {
      guard e == epoch, attempt == attachmentAttempt else { return }
      attaching = false
      attachmentStatus = "添加失败"
      attachmentError =
        (error as? HubError)?.status == 404
        ? "服务器缺少附件解析接口，请更新本次服务器包后重试" : error.localizedDescription
      if (error as? HubError)?.status == 401 { failure(error) }
    }
  }
  func attachPhoto(_ image: UIImage) async {
    guard !attaching, !running else { return }
    attachmentPhoto = image
    let ratio = min(1, 2400 / max(image.size.width, image.size.height))
    let size = CGSize(width: image.size.width * ratio, height: image.size.height * ratio)
    guard
      let bytes = UIGraphicsImageRenderer(size: size).image(actions: { _ in
        image.draw(in: CGRect(origin: .zero, size: size))
      }).jpegData(compressionQuality: 0.88)
    else {
      error = "无法读取照片"
      return
    }
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(
      UUID().uuidString + ".jpg")
    do {
      try bytes.write(to: url)
      await attach(url, name: "照片.jpg")
    } catch { self.error = error.localizedDescription }
  }
  func endVoice() {
    if let engine {
      engine.stop()
      engine.inputNode.removeTap(onBus: 0)
    }
    speechRequest?.endAudio()
    speechTask?.cancel()
    engine = nil
    speechRequest = nil
    speechTask = nil
    recording = false
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
  func startVoice(capture: ((String) -> Void)? = nil, onError: ((String) -> Void)? = nil) async {
    guard !running else { return }
    if recording {
      endVoice()
      return
    }
    let reportError = onError ?? { [weak self] text in self?.error = text }
    let e = epoch
    let authorization = await withCheckedContinuation { continuation in
      SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
    }
    let mic = await withCheckedContinuation { continuation in
      AVAudioSession.sharedInstance().requestRecordPermission { continuation.resume(returning: $0) }
    }
    guard e == epoch, !Task.isCancelled else { return }
    guard authorization == .authorized, mic else {
      reportError("请在系统设置中允许麦克风和语音识别")
      return
    }
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")),
      recognizer.isAvailable
    else {
      reportError("当前语音识别不可用，请检查网络或使用键盘语音输入")
      return
    }
    do {
      let audio = AVAudioSession.sharedInstance()
      try audio.setCategory(.record, mode: .measurement, options: .duckOthers)
      try audio.setActive(true)
      let engine = AVAudioEngine()
      let request = SFSpeechAudioBufferRecognitionRequest()
      request.shouldReportPartialResults = true
      let format = engine.inputNode.outputFormat(forBus: 0)
      guard format.sampleRate > 0 else { throw HubError(status: 400, message: "麦克风不可用") }
      engine.inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
        request.append(buffer)
      }
      self.engine = engine
      self.speechRequest = request
      let prefix = draft
      speechTask = recognizer.recognitionTask(with: request) { [weak self] result, err in
        Task { @MainActor in
          guard let self, self.epoch == e, self.recording else { return }
          if let result {
            let text = result.bestTranscription.formattedString
            if let capture { capture(text) }
            else { self.draft = prefix + text }
          }
          if result?.isFinal == true || err != nil {
            self.endVoice()
            if let err { reportError("语音识别结束：" + err.localizedDescription) }
          }
        }
      }
      engine.prepare()
      try engine.start()
      recording = true
    } catch {
      endVoice()
      if onError != nil { reportError(error.localizedDescription) }
      else { failure(error) }
    }
  }
  func recognize(_ image: UIImage) async {
    cancelRecognition()
    let run = UUID()
    let e = epoch
    recognitionRun = run
    photoImage = image
    photoText = ""
    recognizing = true
    error = ""
    defer {
      if run == recognitionRun {
        recognizing = false
        recognitionTask = nil
      }
    }
    let ratio = min(1, 2400 / max(image.size.width, image.size.height))
    let size = CGSize(width: image.size.width * ratio, height: image.size.height * ratio)
    guard
      let jpeg = UIGraphicsImageRenderer(size: size).image(actions: { _ in
        image.draw(in: CGRect(origin: .zero, size: size))
      }).jpegData(compressionQuality: 0.9)
    else {
      error = "照片读取失败"
      return
    }
    let api = self.api
    let task = Task { try await api.photo(jpeg) }
    recognitionTask = task
    do {
      let r = try await task.value
      guard e == epoch, run == recognitionRun else { return }
      photoText = r["text"] as? String ?? ""
      error = r["warning"] as? String ?? ""
    } catch { if e == epoch, run == recognitionRun { failure(error) } }
  }
  func saveText(kb: String, title: String, content: String) async -> Bool {
    guard !title.trimmingCharacters(in: .whitespaces).isEmpty,
      !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else {
      error = "请填写标题和内容"
      return false
    }
    do {
      _ = try await api.json(
        "/api/knowledge-bases/\(kb)/documents", method: "POST",
        body: ["title": title, "content": content, "sourceName": "App 笔记"])
      await loadBases()
      return true
    } catch {
      failure(error)
      return false
    }
  }
  func loadSkills() async {
    let accountEpoch = epoch
    guard !skillsLoading else { return }
    skillsLoading = true
    skillsError = ""
    defer { skillsLoading = false }
    do {
      let response = try await api.json("/api/skills")
      guard accountEpoch == epoch else { return }
      skills = (response["items"] as? [[String: Any]] ?? []).filter {
        ($0["enabled"] as? Bool ?? false)
      }.map {
        HubItem(
          id: $0["id"] as? String ?? "", title: $0["name"] as? String ?? "",
          detail: $0["description"] as? String ?? "")
      }
      selectedSkills.formIntersection(Set(skills.map(\.id)))
    } catch let e as HubError where e.status == 403 { skillsError = "当前账号没有技能访问权限，请联系管理员。" } catch {
      skillsError = error.localizedDescription
      if let e = error as? HubError, e.status == 401 { failure(e) }
    }
  }
  func startAnalysis() {
    guard !running else {
      error = "请先停止当前回答"
      return
    }
    let goal = analysisGoal.trimmingCharacters(in: .whitespacesAndNewlines)
    guard
      !goal.isEmpty || !analysisMaterial.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        || !analysisResources.isEmpty || !selectedKB.isEmpty
    else {
      error = "请上传资料、填写背景或选择知识库；问题可以留空"
      return
    }
    guard !analysisResources.contains(where: { $0.status != "已就绪" }) else {
      error = "请等待资料解析完成，或移除失败资料"
      return
    }
    let resourceText = analysisResources.map { "【资料：\($0.name)】\n\($0.text)" }.joined(
      separator: "\n\n")
    let prompt =
      "分析任务：\(analysisKind)\n目标：\(goal.isEmpty ? "请根据资料自动梳理重点并分析" : goal)\n资料：\(analysisMaterial)\n\(resourceText)\n约束：\(analysisConstraints)\n请完成结构化分析：先给结论，再列证据与推断、关键问题、备选方案对比、风险、按优先级排列的行动建议。资料不足时明确缺口，不要编造事实。"
    guard prompt.count <= 32000 else {
      error = "分析资料过长，请缩短后重试"
      return
    }
    newChat()
    analysisConversation = true
    tab = 0
    send(prompt)
  }
  func download(_ id: String) async {
    do { shared = SharedFile(url: try await api.download("/api/exports/\(id)")) } catch {
      failure(error)
    }
  }
}
@main struct AIHubApp: App {
  @UIApplicationDelegateAdaptor(PracticeNotificationDelegate.self) private var practiceNotifications
  @StateObject private var model = HubModel()
  init() { UITextView.appearance().backgroundColor = .clear }
  var body: some Scene {
    WindowGroup { HubRoot().environmentObject(model).preferredColorScheme(.dark).tint(violet) }
  }
}
struct HubRoot: View {
  @Environment(\.scenePhase) private var scenePhase
  @EnvironmentObject var m: HubModel
  private func openPracticeReminder() {
    guard m.signedIn, UserDefaults.standard.bool(forKey: PracticeNotificationDelegate.pendingRoute) else { return }
    UserDefaults.standard.removeObject(forKey: PracticeNotificationDelegate.pendingRoute)
    m.tab = 5
  }
  var body: some View {
    Group {
      if m.signedIn {
        TabView(selection: $m.tab) {
          ChatPage().tabItem { Label("对话", systemImage: "bubble.left.and.bubble.right") }.tag(0)
          StudyHome().tabItem { Label("学习", systemImage: "graduationcap") }.tag(5)
          VideoFeedPage().tabItem { Label("视频", systemImage: "play.tv") }.tag(6)
          KnowledgePage().tabItem { Label("知识库", systemImage: "books.vertical") }.tag(1)
          ProfilePage().tabItem { Label("我的", systemImage: "person.crop.circle") }.tag(3)
        }
      } else {
        LoginPage()
      }
    }
    .onReceive(NotificationCenter.default.publisher(for: PracticeNotificationDelegate.opened)) { _ in
      openPracticeReminder()
    }
    .onOpenURL { url in
      guard url.scheme == "aihub-practice", url.host == "learning" else { return }
      UserDefaults.standard.set(true, forKey: PracticeNotificationDelegate.pendingRoute)
      openPracticeReminder()
    }
    .onChange(of: scenePhase) { phase in
      if phase == .active, m.signedIn {
        Task { try? await PracticeReminder.refresh() }
      }
    }
    .onChange(of: m.signedIn) { signedIn in
      if signedIn {
        openPracticeReminder()
        Task { try? await PracticeReminder.refresh() }
      }
    }
    .background(ink.ignoresSafeArea()).task { await m.bootstrap() }
    .safeAreaInset(edge: .top) {
      if !m.error.isEmpty {
        HStack {
          Text(m.error).font(.footnote)
          Spacer()
          Button {
            m.error = ""
          } label: {
            Image(systemName: "xmark")
          }
        }.padding(12).background(surface)
      }
    }
    .sheet(item: $m.shared) { ShareView(url: $0.url) }
  }
}
struct LoginPage: View {
  @EnvironmentObject var m: HubModel
  @State private var name = ""
  @State private var password = ""
  @State private var confirm = ""
  @State private var registering = false
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 22) {
        Spacer().frame(height: 50)
        Image(systemName: "sparkles").font(.system(size: 42)).foregroundColor(violet).padding(22)
          .background(surface).cornerRadius(24)
        Text(registering ? "创建你的账号" : "欢迎回来").font(.system(size: 34, weight: .bold))
        Text("你的知识，你的灵感，你的 AI 助手。打开 AI Hub，让想法更进一步。").foregroundColor(.secondary)
        VStack(spacing: 16) {
          TextField("账号", text: $name).textContentType(.username).autocapitalization(.none)
            .disableAutocorrection(true).padding().background(surface).cornerRadius(14)
          SecureField("密码", text: $password).textContentType(registering ? .newPassword : .password)
            .padding().background(surface).cornerRadius(14)
          if registering {
            SecureField("确认密码", text: $confirm).padding().background(surface).cornerRadius(14)
          }
          Button {
            Task {
              if registering {
                guard password == confirm else {
                  m.error = "两次密码不同"
                  return
                }
                m.busy = true
                do {
                  _ = try await m.api.json(
                    "/api/auth/register", method: "POST",
                    body: ["username": name, "password": password])
                  registering = false
                  confirm = ""
                  m.error = "注册成功，请登录"
                } catch { m.failure(error) }
                m.busy = false
              } else {
                await m.login(name.trimmingCharacters(in: .whitespaces), password)
                if m.signedIn { password = "" }
              }
            }
          } label: {
            HStack {
              Spacer()
              if m.busy { ProgressView() }
              Text(registering ? "注册账号" : "登 录").fontWeight(.semibold)
              Spacer()
            }.padding().background(violet).foregroundColor(.white).cornerRadius(14)
          }.disabled(m.busy || name.isEmpty || password.isEmpty)
          if m.registration { Button(registering ? "返回登录" : "创建账号") { registering.toggle() } }
        }.padding(.top, 16)
        Label("专属服务器 · 123.57.62.152:3001", systemImage: "server.rack").font(.footnote)
          .foregroundColor(.secondary)
        Text("当前服务器使用 HTTP，连接未加密。").font(.caption).foregroundColor(.secondary)
      }.padding(28)
    }.background(ink.ignoresSafeArea())
  }
}
struct ChatPage: View {
  @EnvironmentObject var m: HubModel
  /// 孩子模式里以全屏页打开时提供的关闭按钮；作为底部标签根页面时为 nil
  var onClose: (() -> Void)? = nil
  @State private var history = false
  /// 历史会话面板：false = 普通对话，true = 孩子专属
  @State private var convScopeChild = false
  @State private var summaryOpen = false
  @State private var skills = false
  @State private var viewportHeight: CGFloat = 0
  @State private var followBottom = true
  @State private var attachmentPreview = false
  @State private var chatFile = false
  @State private var chatPhoto: PhotoSource?
  @State private var expanded: Set<String> = []
  /// 聊天里的内联练习：同一时间只带一组，跟在发起它的那条回复下面
  @State private var chatPractice: ChatPracticeModel?
  @State private var practiceCardBusy: String?
  @State private var practiceCardErrors: [String: String] = [:]
  @FocusState private var composing: Bool
  /// 当前对话归属的孩子名；空串表示普通对话
  private var kidName: String {
    m.children.first { $0.id == m.chatChildID }?.name ?? m.convChildName
  }
  private var isKidChat: Bool { !kidName.isEmpty }
  private func reloadHistory(child: Bool) async {
    await m.loadChildren()
    if child {
      if m.currentChildID.isEmpty { m.currentChildID = m.children.first?.id ?? "" }
      if !m.currentChildID.isEmpty { await m.history(childId: m.currentChildID) } else {
        m.conversations = []
      }
    } else {
      await m.history()
    }
  }
  var body: some View {
    NavigationView {
      VStack(spacing: 0) {
        HStack(spacing: 12) {
          Picker("知识库", selection: $m.selectedKB) {
            Text("知识库").tag("")
            ForEach(m.bases) { Text($0.title).tag($0.id) }
          }.pickerStyle(.menu).lineLimit(1)
          Button {
            composing = false
            skills = true
          } label: {
            Label("技能 · \(m.selectedSkills.count)", systemImage: "sparkles")
          }
          Spacer(minLength: 0)
          Button {
            m.thinking.toggle()
          } label: {
            Image(systemName: m.thinking ? "brain.fill" : "brain")
          }.accessibilityLabel(m.thinking ? "关闭深度思考" : "开启深度思考")
        }.font(.subheadline).padding(.horizontal, 14).frame(height: 36).disabled(m.running)
        if m.conversationID != nil && !kidName.isEmpty {
          VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
              Image(systemName: "text.book.closed").font(.caption2)
                .foregroundColor(isKidChat ? KC.sky : violet)
              Text(
                m.convSummary.isEmpty
                  ? "更早的对话还没有压缩，当前保留最近 10 轮原文"
                  : "前情摘要 · 已覆盖到第 \(m.convSummaryUpto) 条消息"
              ).font(.caption2).foregroundColor(.secondary).lineLimit(1)
              Spacer(minLength: 0)
              if !m.convSummary.isEmpty {
                Button(summaryOpen ? "收起" : "展开") {
                  summaryOpen.toggle()
                }.font(.caption2)
              }
              Button {
                Task { await m.compressNow() }
              } label: {
                Text(m.compressing ? "压缩中…" : "压缩上下文").font(.caption2)
              }.disabled(m.compressing || m.running)
            }
            if summaryOpen && !m.convSummary.isEmpty {
              Text(m.convSummary).font(.caption2).foregroundColor(.secondary)
            }
          }.padding(.horizontal, 14).padding(.vertical, 5)
        }
        ScrollViewReader { proxy in
          ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
              if m.messages.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                  if kidName.isEmpty {
                    Text("今天，想探索什么？").font(.title3.bold())
                    Text("直接提问，或前往「分析」拆解复杂问题。").font(.subheadline).foregroundColor(.secondary)
                    Button("帮我梳理今天的重点") {
                      composing = false
                      m.send("帮我梳理今天的重点")
                    }.font(.subheadline)
                  } else {
                    Text("想了解\(kidName)的什么？").font(.title3.bold())
                    Text("这是\(kidName)的专属对话，会自动读取孩子的资料库、错题本与学习报告，给出针对性的建议。")
                      .font(.subheadline).foregroundColor(.secondary)
                    Button("总结一下\(kidName)最近一周的学习情况") {
                      composing = false
                      m.send("总结一下\(kidName)最近一周的学习情况，并给出接下来一周的学习建议")
                    }.font(.subheadline)
                  }
                }.padding(14).frame(maxWidth: .infinity, alignment: .leading)
                  .background(isKidChat ? KC.paper : surface)
                  .cornerRadius(16)
              }
              ForEach(m.messages) { line in
                chatRow(line).id(line.id)
              }
              KidsChatPracticeSlot(model: chatPractice) {
                followBottom = true
                withAnimation(.easeOut(duration: 0.25)) {
                  proxy.scrollTo("chatBottom", anchor: .bottom)
                }
              }
              Color.clear.frame(height: 1).id("chatBottom").background(
                GeometryReader { g in
                  Color.clear.preference(
                    key: ChatBottomKey.self, value: g.frame(in: .named("chatViewport")).maxY)
                })
            }.padding(.horizontal, 12).padding(.vertical, 8)
          }.frame(maxWidth: .infinity, maxHeight: .infinity).layoutPriority(1)
            .coordinateSpace(name: "chatViewport")
            .background(
              GeometryReader { g in
                Color.clear.preference(key: ChatHeightKey.self, value: g.size.height)
              }
            )
            .onPreferenceChange(ChatHeightKey.self) { viewportHeight = $0 }
            .onPreferenceChange(ChatBottomKey.self) {
              _ = $0  // Only the explicit latest button resumes automatic following.
            }
            .simultaneousGesture(DragGesture().onChanged { _ in followBottom = false })
            .dismissKeyboardOnScroll()
            .onTapGesture { composing = false }
            .overlay(alignment: .bottomTrailing) {
              if !followBottom {
                Button("回到最新") {
                  followBottom = true
                  proxy.scrollTo("chatBottom", anchor: .bottom)
                }.padding(8).background(isKidChat ? KC.paper : surface).cornerRadius(12).padding(12)
              }
            }
            .onChange(of: m.messages.count) { _ in
              followBottom = true
              proxy.scrollTo("chatBottom", anchor: .bottom)
            }
            .onChange(of: m.messages.last?.text) { _ in
              if followBottom { proxy.scrollTo("chatBottom", anchor: .bottom) }
            }
        }
        if !m.attachmentName.isEmpty {
          HStack(spacing: 10) {
            if let image = m.attachmentPhoto {
              Image(uiImage: image).resizable().scaledToFill().frame(width: 44, height: 44)
                .clipped().cornerRadius(8)
            } else {
              Image(systemName: "doc.fill").frame(width: 36, height: 44)
            }
            Button {
              if !m.attachmentText.isEmpty { attachmentPreview = true }
            } label: {
              VStack(alignment: .leading, spacing: 4) {
                Text(m.attachmentName).lineLimit(1)
                Text(m.attachmentError.isEmpty ? m.attachmentStatus : m.attachmentError).font(
                  .caption
                ).foregroundColor(m.attachmentError.isEmpty ? .secondary : .orange).lineLimit(3)
              }.frame(maxWidth: .infinity, alignment: .leading)
            }.buttonStyle(.plain)
            if m.attaching { ProgressView() }
            if !m.attachmentError.isEmpty { Button("重试") { Task { await m.retryAttachment() } } }
            Button {
              m.removeAttachment()
            } label: {
              Image(systemName: "xmark.circle.fill")
            }.accessibilityLabel("移除附件")
          }.padding(10).background(isKidChat ? KC.paper : surface).cornerRadius(12).padding(.horizontal, 12)
            .accessibilityElement(children: .contain).accessibilityLabel("聊天附件")
        }
        if isKidChat {
          KidsChatPracticeDock(model: chatPractice)
        }
        HStack {
          Menu {
            Button("照片图库") {
              chatPhoto = .library
            }
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
              Button("拍照") {
                chatPhoto = .camera
              }
            }
            Button("文件 / 文档") { chatFile = true }
          } label: {
            Label(m.attaching ? "解析中…" : "添加照片 / 文件", systemImage: "plus.circle")
          }.disabled(m.running || m.attaching)
          Spacer(minLength: 0)
          Button {
            composing = false
            Task { await m.startVoice() }
          } label: {
            Image(systemName: m.recording ? "mic.fill" : "mic").foregroundColor(
              m.recording ? .red : violet)
          }.accessibilityLabel(m.recording ? "结束语音输入" : "语音输入").disabled(m.running)
        }.font(.subheadline).padding(.horizontal, 14).frame(height: 34)
        HStack(alignment: .bottom, spacing: 8) {
          ZStack(alignment: .topLeading) {
            if m.draft.isEmpty {
              Text("输入消息…").foregroundColor(.secondary).padding(.horizontal, 12).padding(.top, 12)
                .allowsHitTesting(false)
            }
            TextEditor(text: $m.draft).hubEditorBackground().focused($composing).frame(height: 44)
              .padding(.horizontal, 6).background(Color.clear).accessibilityLabel("消息")
          }.background(isKidChat ? KC.paper : surface).cornerRadius(14)
          Button {
            composing = false
            hideKeyboard()
          } label: {
            Image(systemName: "keyboard.chevron.compact.down").frame(width: 36, height: 44)
          }.accessibilityLabel("收起键盘")
          Button {
            composing = false
            hideKeyboard()
            if m.running { Task { await m.stop() } } else { m.send() }
          } label: {
            Image(systemName: m.running ? "stop.fill" : "arrow.up").font(.headline).frame(
              width: 44, height: 44
            ).background(isKidChat ? (m.running ? KC.danger : KC.sun) : violet)
              .foregroundColor(isKidChat ? KC.ink : .white).cornerRadius(14)
          }.accessibilityLabel(m.running ? "停止生成" : "发送消息")
        }.padding(.horizontal, 12).padding(.vertical, 6)
      }.background((isKidChat ? KC.cream : ink).ignoresSafeArea())
        .navigationTitle(
          m.analysisConversation ? "分析结果" : (kidName.isEmpty ? "AI 对话" : "\(kidName)的专属对话")
        )
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .navigationBarLeading) {
            HStack(spacing: 14) {
              if let onClose {
                Button {
                  composing = false
                  hideKeyboard()
                  onClose()
                } label: {
                  Image(systemName: "xmark")
                }.accessibilityLabel("关闭专属对话")
              }
              Button {
                composing = false
                convScopeChild = !m.chatChildID.isEmpty
                if convScopeChild { m.currentChildID = m.chatChildID }
                history = true
              } label: {
                Image(systemName: "clock.arrow.circlepath")
              }.accessibilityLabel("历史会话")
            }
          }
          ToolbarItemGroup(placement: .navigationBarTrailing) {
            NavigationLink {
              WorkbenchPage(api: m.api, path: m.conversationID.map { "/chat/" + $0 } ?? "/chat")
            } label: {
              Image(systemName: "ellipsis.circle")
            }.accessibilityLabel("完整对话功能")
            if m.recovering {
              Button("刷新") { Task { if let id = m.conversationID { await m.open(id) } } }
            }
            Button {
              composing = false
              chatPractice = nil
              practiceCardErrors = [:]
              if kidName.isEmpty || m.chatChildID.isEmpty {
                m.newChat()
              } else {
                m.newChat(child: m.chatChildID)
              }
            } label: {
              Image(systemName: "square.and.pencil")
            }.accessibilityLabel("新对话")
          }

        }
        .onChange(of: m.conversationID) { _ in
          summaryOpen = false
          chatPractice = nil
          practiceCardErrors = [:]
        }
        .task { if m.children.isEmpty { await m.loadChildren() } }
        .onDisappear { m.endVoice() }
        .sheet(isPresented: $attachmentPreview) {
          NavigationView {
            ScrollView { Text(m.attachmentText).textSelection(.enabled).padding() }.navigationTitle(
              m.attachmentName
            ).toolbar { Button("关闭") { attachmentPreview = false } }
          }
        }
        .fileImporter(isPresented: $chatFile, allowedContentTypes: [.item]) { result in
          switch result {
          case .success(let url): Task { await m.attach(url) }
          case .failure(let err): m.failure(err)
          }
        }
        .fullScreenCover(item: $chatPhoto) { source in
          PhotoPicker(source: source) { image in Task { await m.attachPhoto(image) } }
        }
        .sheet(isPresented: $skills) { SkillsPanel() }
        .sheet(isPresented: $history) {
          NavigationView {
            VStack(spacing: 0) {
              Picker("范围", selection: $convScopeChild) {
                Text("普通对话").tag(false)
                Text("孩子专属").tag(true)
              }.pickerStyle(.segmented).padding(.horizontal, 14).padding(.top, 8)
                .onChange(of: convScopeChild) { child in
                  Task { await reloadHistory(child: child) }
                }
              if convScopeChild {
                ScrollView(.horizontal, showsIndicators: false) {
                  HStack(spacing: 8) {
                    ForEach(m.children) { kid in
                      Button {
                        m.currentChildID = kid.id
                        Task { await m.history(childId: kid.id) }
                      } label: {
                        HStack(spacing: 4) {
                          Image(systemName: "person.crop.circle").font(.caption2)
                          Text(kid.name).font(.caption)
                        }.padding(.horizontal, 10).padding(.vertical, 5).background(
                          m.currentChildID == kid.id ? Color.accentColor.opacity(0.18) : Color.clear
                        ).cornerRadius(12)
                      }
                    }
                  }.padding(.horizontal, 14)
                }.padding(.vertical, 6)
                if m.children.isEmpty {
                  Text("还没有孩子档案，先在「学习」里添加").font(.caption).foregroundColor(.secondary)
                    .padding(.bottom, 6)
                } else {
                  let current = m.children.first { $0.id == m.currentChildID }
                  Button {
                    m.newChat(child: m.currentChildID)
                    history = false
                  } label: {
                    Label(
                      "新建\(current?.name ?? "")的专属对话", systemImage: "square.and.pencil"
                    ).font(.footnote)
                  }.padding(.bottom, 6)
                }
              }
              List(m.conversations) { c in
                Button {
                  chatPractice = nil
                  practiceCardErrors = [:]
                  Task {
                    await m.open(c.id)
                    history = false
                  }
                } label: {
                  VStack(alignment: .leading, spacing: 6) {
                    Text(c.title)
                    Text(c.detail).font(.caption).foregroundColor(.secondary).lineLimit(2)
                  }
                }.swipeActions(edge: .trailing) {
                  Button(role: .destructive) {
                    Task { await m.deleteConversation(c.id) }
                  } label: {
                    Label("删除", systemImage: "trash")
                  }
                }
              }.listStyle(.plain)
                .overlay {
                  if m.conversations.isEmpty {
                    Text(convScopeChild ? "这个孩子还没有专属对话" : "还没有历史会话")
                      .foregroundColor(.secondary)
                  }
                }
            }.navigationTitle("历史会话").navigationBarTitleDisplayMode(.inline)
              .toolbar { Button("完成") { history = false } }
              .task { await reloadHistory(child: convScopeChild) }
          }
        }
    }.navigationViewStyle(.stack).hideBottomBarWhileTyping(composing)
      .preferredColorScheme(isKidChat ? .light : .dark)
      .tint(isKidChat ? KC.sky : Color.accentColor)
  }

  /// 普通对话保持原来的深色卡片；孩子专属对话用奶油底 + 白/蓝气泡，
  /// AI 回复末尾的 [[练习:…]] 标记剥掉后挂一张「来一组练习」卡片
  @ViewBuilder
  private func chatRow(_ line: ChatLine) -> some View {
    let parsed = kidSplitPracticeMarker(line.text)
    let streaming = m.running && m.messages.last?.id == line.id
    VStack(alignment: .leading, spacing: 8) {
      Label(
        line.role == "user" ? "你" : (isKidChat ? "AI 老师" : "AI Hub"),
        systemImage: line.role == "user" ? "person.crop.circle" : "sparkles"
      ).font(.caption.bold())
        .foregroundColor(isKidChat ? (line.role == "user" ? KC.sky : KC.mint) : violet)
      if line.role == "assistant" {
        DisclosureGroup(
          isExpanded: Binding(
            get: { !expanded.contains(line.id) },
            set: { value in
              if value { expanded.remove(line.id) } else { expanded.insert(line.id) }
            })
        ) {
          Text(line.reasoning.isEmpty ? "当前模型或服务器未提供思考内容" : line.reasoning).font(
            .subheadline
          ).foregroundColor(.secondary).streamSelection(streaming)
        } label: {
          Text("思考过程").font(.caption)
        }
      }
      ForEach(Array(line.attachments.enumerated()), id: \.offset) { _, name in
        Label(name, systemImage: "paperclip").font(.caption)
          .foregroundColor(isKidChat ? KC.sub : violet)
      }
      Text(parsed.text.isEmpty ? "正在思考…" : parsed.text)
        .foregroundColor(isKidChat ? KC.ink : Color.primary)
        .streamSelection(streaming)
        .frame(maxWidth: .infinity, alignment: .leading)
      if !line.status.isEmpty && !["done", "completed"].contains(line.status) {
        Text(line.status == "stopped" ? "已停止 · 部分回答" : "生成状态：\(line.status)").font(
          .caption
        ).foregroundColor(.orange)
      }
      if let id = line.fileID {
        Button {
          Task { await m.download(id) }
        } label: {
          Label(line.fileName ?? "下载文件", systemImage: "arrow.down.doc")
        }
      }
      if isKidChat, line.role == "assistant", let card = parsed.card, !streaming {
        KidsChatPracticeCardSlot(
          card: card,
          messageID: line.id,
          generating: practiceCardBusy == line.id,
          error: practiceCardErrors[line.id],
          model: chatPractice,
          onStart: { Task { await startChatPractice(card, messageID: line.id) } })
      }
    }
    .padding(14)
    .background(isKidChat ? (line.role == "user" ? KC.skySoft : KC.paper) : surface)
    .cornerRadius(16)
    .overlay(
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .stroke(isKidChat && line.role == "assistant" ? KC.line : Color.clear, lineWidth: 1))
  }

  /// 点「开始练习」才真出题：科目/单元/题量来自 AI 回复里的卡片标记
  private func startChatPractice(_ card: ChatPracticeCard, messageID: String) async {
    guard !m.chatChildID.isEmpty else { return }
    practiceCardBusy = messageID
    practiceCardErrors[messageID] = nil
    let model = ChatPracticeModel(
      childId: m.chatChildID, card: card, messageID: messageID, api: m.api)
    await model.start()
    practiceCardBusy = nil
    if model.data != nil {
      chatPractice = model
      model.open = true
    } else {
      practiceCardErrors[messageID] = model.error.isEmpty ? "出题没成功，再点一次试试" : model.error
    }
  }
}
struct SkillsPanel: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.dismiss) private var dismiss
  var body: some View {
    NavigationView {
      List {
        Section { Toggle("深度思考", isOn: $m.thinking) }
        Section("本轮对话挂载技能") {
          if m.skillsLoading { ProgressView("正在加载技能…") }
          if !m.skillsError.isEmpty { Text(m.skillsError).foregroundColor(.orange) }
          if !m.skillsLoading && m.skills.isEmpty && m.skillsError.isEmpty {
            Text("服务器暂无已启用技能，请在 Web 技能中心配置。").foregroundColor(.secondary)
          }
          ForEach(m.skills) { skill in
            Button {
              if m.selectedSkills.contains(skill.id) {
                m.selectedSkills.remove(skill.id)
              } else {
                m.selectedSkills.insert(skill.id)
              }
            } label: {
              HStack {
                VStack(alignment: .leading, spacing: 5) {
                  Text(skill.title).foregroundColor(.primary)
                  if !skill.detail.isEmpty {
                    Text(skill.detail).font(.caption).foregroundColor(.secondary)
                  }
                }
                Spacer()
                Image(
                  systemName: m.selectedSkills.contains(skill.id)
                    ? "checkmark.circle.fill" : "circle")
              }
            }
          }
        }.disabled(m.running)
        Section {
          Text("选择后随消息提交给服务器。终端命令仍需在 Web 确认执行。").font(.caption).foregroundColor(.secondary)
        }
      }.navigationTitle("技能与思考").toolbar {
        ToolbarItem(placement: .navigationBarLeading) {
          Button("刷新") { Task { await m.loadSkills() } }
        }
        ToolbarItem(placement: .navigationBarTrailing) { Button("完成") { dismiss() } }
      }.task { await m.loadSkills() }
    }
  }
}
struct AnalysisPage: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.dismiss) private var dismiss
  /// 从「学习」页以全屏方式打开时提供关闭按钮（原本只在底部标签里）
  var modal = false
  @State private var skills = false
  @State private var files = false
  @State private var photos: PhotoSource?
  @State private var resourcePreview: AnalysisResource?
  var body: some View {
    NavigationView {
      Form {
        Section {
          NavigationLink {
            ResumeHome(store: m.resumes)
          } label: {
            Label("简历分析 · 评分 / 优化 / 岗位匹配", systemImage: "person.text.rectangle")
          }
        }
        Section {
          Text("明确目标、整理资料，让 AI 给出有依据的结论和行动建议。").font(.subheadline).foregroundColor(.secondary)
        }
        Section("分析任务") {
          Picker("类型", selection: $m.analysisKind) {
            ForEach(["问题分析", "方案对比", "资料分析"], id: \.self) { Text($0) }
          }
          TextField("需要分析的问题（可选）", text: $m.analysisGoal)
        }
        Section("上传分析资料") {
          Menu("添加资料 / 照片") {
            Button("选择文件") { files = true }
            Button("选择照片") {
              photos = .library
            }
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
              Button("拍照") {
                photos = .camera
              }
            }
          }.disabled(m.analysisResources.count >= 4)
          ForEach(m.analysisResources) { item in
            HStack {
              Button {
                resourcePreview = item
              } label: {
                VStack(alignment: .leading) {
                  Text(item.name)
                  Text(item.error.isEmpty ? item.status : item.error).font(.caption)
                    .foregroundColor(.secondary)
                }
              }
              Spacer()
              Button("移除") { m.analysisResources.removeAll { $0.id == item.id } }
            }
          }
        }
        Section("资料与背景") {
          TextEditor(text: $m.analysisMaterial).hubEditorBackground().frame(minHeight: 120)
            .accessibilityLabel("分析资料")
        }
        Section("约束与要求") { TextField("例如：预算、期限、关注重点", text: $m.analysisConstraints) }
        Section("资料与工具") {
          Picker("知识库", selection: $m.selectedKB) {
            Text("不使用知识库").tag("")
            ForEach(m.bases) { Text($0.title).tag($0.id) }
          }
          Button("选择技能 · \(m.selectedSkills.count)") {
            hideKeyboard()
            skills = true
          }
        }
      }.dismissKeyboardOnScroll().navigationTitle("分析").navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom) {
          VStack(spacing: 4) {
            Button {
              hideKeyboard()
              m.startAnalysis()
            } label: {
              Label("开始分析", systemImage: "chart.bar.xaxis").frame(maxWidth: .infinity).padding(12)
                .background(violet).foregroundColor(.white).cornerRadius(12)
            }.disabled(m.running || m.analysisResources.contains { $0.status == "解析中" })
            Text("保存为独立会话，可继续追问").font(.caption).foregroundColor(.secondary)
          }.padding(.horizontal, 16).padding(.vertical, 6).background(ink)
        }
        .toolbar {
          ToolbarItem(placement: .navigationBarLeading) {
            if modal { Button("关闭") { dismiss() } }
          }
          ToolbarItem(placement: .navigationBarTrailing) {
            Button {
              hideKeyboard()
            } label: {
              Image(systemName: "keyboard.chevron.compact.down")
            }.accessibilityLabel("收起键盘")
          }
        }
        .fileImporter(isPresented: $files, allowedContentTypes: [.item]) { result in
          if case .success(let url) = result { Task { await m.addAnalysisResource(url) } }
          if case .failure(let error) = result { m.failure(error) }
        }
        .fullScreenCover(item: $photos) { source in
          PhotoPicker(source: source) { image in Task { await m.addAnalysisPhoto(image) } }
        }
        .sheet(item: $resourcePreview) { item in
          NavigationView {
            ScrollView {
              Text(item.text.isEmpty ? item.error : item.text).textSelection(.enabled).padding()
            }.navigationTitle(item.name).toolbar { Button("关闭") { resourcePreview = nil } }
          }
        }
        .sheet(isPresented: $skills) { SkillsPanel() }
    }.navigationViewStyle(.stack)
  }
}
func hideKeyboard() {
  UIApplication.shared.sendAction(
    #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
}
extension View {
  @ViewBuilder func dismissKeyboardOnScroll() -> some View {
    if #available(iOS 16.0, *) { self.scrollDismissesKeyboard(.interactively) } else { self }
  }
  @ViewBuilder func hideBottomBarWhileTyping(_ hidden: Bool) -> some View {
    if #available(iOS 16.0, *) {
      self.toolbar(hidden ? .hidden : .visible, for: .tabBar)
    } else {
      self
    }
  }
}
struct KnowledgePage: View {
  @EnvironmentObject var m: HubModel
  @State private var adding = false
  @State private var name = ""
  @State private var children: [KidChild] = []
  @State private var childError = ""
  var body: some View {
    NavigationView {
      List {
        Section { Text("让每一份资料，都成为答案。").foregroundColor(.secondary) }
        Section {
          ForEach(children) { child in
            NavigationLink {
              KidsLibraryPage(child: child)
            } label: {
              HStack(spacing: 12) {
                KidAvatar(name: child.name, avatar: child.avatar, color: child.color, size: 42)
                VStack(alignment: .leading, spacing: 4) {
                  HStack(spacing: 6) {
                    Text(child.name).font(.headline)
                    if let grade = child.grade, !grade.isEmpty {
                      Text(grade).font(.caption2).foregroundColor(.secondary)
                    }
                  }
                  Text(kidLibrarySummary(child)).font(.caption).foregroundColor(.secondary)
                }
              }.padding(.vertical, 4)
            }
          }
          if children.isEmpty {
            Text(
              childError.isEmpty
                ? "还没有孩子档案。先到「孩子学习」建一个，再回来这里看资料。"
                : childError
            ).font(.footnote).foregroundColor(.secondary)
          }
        } header: {
          Text("孩子的资料库")
        } footer: {
          Text("资料按孩子 × 学科分开，与电脑 Web 同一份。手机上只读；上传、删除与引用开关在 Web 家长端。")
        }
        Section {
          ForEach(m.bases) { kb in
            NavigationLink {
              DocumentPage(kb: kb)
            } label: {
              Label {
                VStack(alignment: .leading, spacing: 8) {
                  Text(kb.title).font(.headline)
                  Text(kb.detail).font(.caption).foregroundColor(.secondary)
                }
              } icon: {
                Image(systemName: "books.vertical.fill").foregroundColor(violet)
              }.padding(.vertical, 8)
            }
          }
          if m.bases.isEmpty { Text("还没有知识库，点右上角添加。").foregroundColor(.secondary) }
        } header: {
          Text("通用知识库")
        } footer: {
          Text("通用知识库仍只用于对话与问答；孩子的学科库不会混进这里，也不会出现在问 AI 的知识库下拉里。")
        }
      }.refreshable {
        await m.loadBases()
        await loadChildren()
      }.navigationTitle("知识库").toolbar {
        Button {
          adding = true
        } label: {
          Image(systemName: "plus")
        }
      }.sheet(isPresented: $adding) {
        NavigationView {
          Form {
            TextField("知识库名称", text: $name)
            Button("创建知识库") {
              Task {
                do {
                  _ = try await m.api.json(
                    "/api/knowledge-bases", method: "POST", body: ["name": name])
                  await m.loadBases()
                  adding = false
                  name = ""
                } catch { m.failure(error) }
              }
            }.disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
          }.navigationTitle("新建知识库").toolbar { Button("取消") { adding = false } }
        }
      }.task {
        await m.loadBases()
        await loadChildren()
      }
    }.navigationViewStyle(.stack)
  }

  func loadChildren() async {
    do {
      let data: KidChildren = try await KidsAPI(api: m.api).get("/api/children")
      children = data.items
      childError = ""
    } catch { childError = error.localizedDescription }
  }

  private func kidLibrarySummary(_ child: KidChild) -> String {
    let materials = child.materialCount ?? 0
    var parts: [String] = [materials > 0 ? "\(materials) 份材料" : "还没有材料"]
    if let subjects = child.subjectCount, subjects > 0 { parts.append("\(subjects) 个学科") }
    if let ready = child.readyCount, ready > 0 { parts.append("\(ready) 份已就绪") }
    return parts.joined(separator: " · ")
  }
}
struct DocumentPage: View {
  @EnvironmentObject var m: HubModel
  let kb: HubItem
  @State private var rows: [HubItem] = []
  @State private var adding = false
  @State private var title = ""
  @State private var content = ""
  @State private var preview = false
  @State private var importing = false
  func reload() async {
    do {
      let r = try await m.api.json("/api/knowledge-bases/\(kb.id)/documents")
      rows = (r["items"] as? [[String: Any]] ?? []).map {
        HubItem(
          id: $0["id"] as? String ?? "", title: $0["title"] as? String ?? "",
          detail: $0["status"] as? String ?? "")
      }
    } catch { m.failure(error) }
  }
  var body: some View {
    List {
      ForEach(rows) { row in
        Button {
          Task {
            do {
              let r = try await m.api.json("/api/documents/\(row.id)/content")
              content = r["content"] as? String ?? ""
              title = row.title
              preview = true
            } catch { m.failure(error) }
          }
        } label: {
          VStack(alignment: .leading, spacing: 8) {
            Text(row.title)
            Text(row.detail).font(.caption).foregroundColor(.secondary)
          }
        }
      }
      if rows.isEmpty { Text("添加一份文字笔记，或去识别页面上传照片。").foregroundColor(.secondary) }
    }.fileImporter(isPresented: $importing, allowedContentTypes: [.data]) { result in
      Task {
        do {
          let url = try result.get()
          let access = url.startAccessingSecurityScopedResource()
          defer { if access { url.stopAccessingSecurityScopedResource() } }
          let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
          guard size <= 50 * 1024 * 1024 else { throw HubError(status: 413, message: "文件最大 50MB") }
          _ = try await m.api.upload(kb: kb.id, url: url)
          await reload()
        } catch { m.failure(error) }
      }
    }.navigationTitle(kb.title).task { await reload() }.refreshable { await reload() }.toolbar {
      ToolbarItemGroup(placement: .navigationBarTrailing) {
        Button {
          importing = true
        } label: {
          Image(systemName: "square.and.arrow.up")
        }
        Button {
          title = ""
          content = ""
          adding = true
        } label: {
          Image(systemName: "plus")
        }
      }
    }.sheet(isPresented: $adding) {
      NavigationView {
        Form {
          TextField("标题", text: $title)
          TextEditor(text: $content).hubEditorBackground().frame(minHeight: 250)
          Button("保存到知识库") {
            Task {
              if await m.saveText(kb: kb.id, title: title, content: content) {
                adding = false
                await reload()
              }
            }
          }
        }.navigationTitle("新建笔记").toolbar { Button("取消") { adding = false } }
      }
    }.sheet(isPresented: $preview) {
      NavigationView {
        ScrollView { Text(content).textSelection(.enabled).padding() }.navigationTitle(title)
          .toolbar { Button("完成") { preview = false } }
      }
    }
  }
}
struct PhotoPage: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.dismiss) private var dismiss
  /// 从「学习」页以全屏方式打开时提供关闭按钮（原本只在底部标签里）
  var modal = false
  @State private var picker: PhotoSource?
  @State private var save = false
  @State private var saved = false
  @State private var preview = false
  var body: some View {
    NavigationView {
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          Text("拍一张照片，把文字留下。").font(.title2.bold())
          Text("识别、校对、存入知识库，也可以直接交给 AI。 ").foregroundColor(.secondary)
          if let image = m.photoImage {
            Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: 180).frame(
              maxWidth: .infinity
            ).cornerRadius(16).onTapGesture {
              hideKeyboard()
              preview = true
            }.accessibilityLabel("查看原始照片")
          }
          HStack {
            Button {
              picker = .library
            } label: {
              Label("相册选择", systemImage: "photo")
            }
            Spacer()
            Button {
              if UIImagePickerController.isSourceTypeAvailable(.camera) {
                picker = .camera
              } else {
                m.error = "当前设备没有可用相机，请选择相册"
              }
            } label: {
              Label("拍照", systemImage: "camera")
            }
          }.padding().background(surface).cornerRadius(16).disabled(m.recognizing)
          if m.recognizing {
            HStack {
              ProgressView("正在识别照片…")
              Spacer()
              Button("停止识别") { m.cancelRecognition() }
            }
          }
          TextField("笔记标题", text: $m.photoTitle).padding().background(surface).cornerRadius(14)
          TextEditor(text: $m.photoText).hubEditorBackground().frame(minHeight: 220).padding(10)
            .background(surface)
            .cornerRadius(16).accessibilityLabel("识别文字，可编辑").disabled(m.recognizing)
          if saved { Text("已保存，资料正在建立索引。").foregroundColor(.green) }
        }.padding(20)
      }.dismissKeyboardOnScroll().background(BackgroundKeyboardDismiss()).background(ink)
        .safeAreaInset(edge: .bottom) {
          HStack(spacing: 10) {
            Button {
              hideKeyboard()
              Task { await m.sendPhotoToAI() }
            } label: {
              Label("发给AI · 新对话", systemImage: "bubble.left").frame(maxWidth: .infinity).padding(12)
                .background(violet).foregroundColor(.white).cornerRadius(12)
            }
            Button {
              hideKeyboard()
              save = true
            } label: {
              Label("存入知识库", systemImage: "books.vertical").frame(maxWidth: .infinity).padding(12)
                .background(surface).cornerRadius(12)
            }
          }.font(.subheadline).padding(.horizontal, 16).padding(.vertical, 6).background(ink)
            .disabled(
              m.photoText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || m.recognizing
                || m.photoSending)
        }
        .navigationTitle("照片识别").navigationBarTitleDisplayMode(.inline).toolbar {
          ToolbarItem(placement: .navigationBarLeading) {
            if modal { Button("关闭") { dismiss() } }
          }
          ToolbarItemGroup(placement: .navigationBarTrailing) {
            if m.recognizing { Button("停止识别") { m.cancelRecognition() } }
            Button {
              hideKeyboard()
            } label: {
              Image(systemName: "keyboard.chevron.compact.down")
            }.accessibilityLabel("收起键盘")
          }
        }.fullScreenCover(item: $picker) { source in
          PhotoPicker(source: source) { photo in
            saved = false
            Task { await m.recognize(photo) }
          }
        }.sheet(isPresented: $preview) { if let image = m.photoImage { PhotoViewer(image: image) } }
        .sheet(isPresented: $save) {
          NavigationView {
            List(m.bases) { kb in
              Button(kb.title) {
                Task {
                  if await m.saveText(kb: kb.id, title: m.photoTitle, content: m.photoText) {
                    save = false
                    saved = true
                  }
                }
              }
            }.overlay { if m.bases.isEmpty { Text("请先新建知识库") } }.navigationTitle("选择知识库").toolbar {
              Button("取消") { save = false }
            }
          }
        }
    }.navigationViewStyle(.stack)
  }
}
struct ProfilePage: View {
  @EnvironmentObject var m: HubModel
  var body: some View {
    NavigationView {
      List {
        Section {
          HStack(spacing: 18) {
            Image(systemName: "person.crop.circle.fill").font(.system(size: 50)).foregroundColor(
              violet)
            VStack(alignment: .leading, spacing: 8) {
              Text(m.username).font(.title2.bold())
              Text("你的专属 AI 工作空间").font(.caption).foregroundColor(.secondary)
            }
          }.padding(.vertical)
        }
        Section("完整工作台") {
          NavigationLink("会话管理、技能中心、统计与设置") { WorkbenchPage(api: m.api) }
          Text("与网页版使用同一账号和功能；完成后返回原生页面刷新数据。").font(.caption).foregroundColor(.secondary)
        }
        Section("服务连接") {
          Label("123.57.62.152:3001", systemImage: "server.rack")
          Text("HTTP 连接未加密").font(.caption).foregroundColor(.secondary)
        }
        Section("账号") {
          NavigationLink("修改密码") { PasswordPage() }
          Button("退出登录", role: .destructive) { Task { await m.logout() } }.disabled(
            m.busy || m.running)
        }
        Section {
          Text("AI Hub 0.7.4 · 对话 / 分析 / 知识库 / 照片识别").font(.caption).foregroundColor(.secondary)
        }
      }.navigationTitle("我的")
    }.navigationViewStyle(.stack)
  }
}
struct PasswordPage: View {
  @EnvironmentObject var m: HubModel
  @State private var old = ""
  @State private var new = ""
  @State private var confirm = ""
  @State private var busy = false
  var body: some View {
    Form {
      SecureField("当前密码", text: $old)
      SecureField("新密码", text: $new)
      SecureField("确认新密码", text: $confirm)
      Button("更新密码并重新登录") {
        guard new == confirm else {
          m.error = "两次新密码不同"
          return
        }
        busy = true
        Task {
          do {
            _ = try await m.api.json(
              "/api/auth/password", method: "POST", body: ["oldPassword": old, "newPassword": new])
            m.clear()
            m.error = "密码已更新，请重新登录"
          } catch { m.failure(error) }
          busy = false
        }
      }.disabled(busy || old.isEmpty || new.count < 8 || m.running)
    }.navigationTitle("修改密码")
  }
}
enum PhotoSource: String, Identifiable {
  case camera, library

  var id: Self { self }
  var pickerSource: UIImagePickerController.SourceType {
    self == .camera ? .camera : .photoLibrary
  }
}

struct PhotoPicker: UIViewControllerRepresentable {
  let source: PhotoSource
  let selected: (UIImage) -> Void
  @Environment(\.dismiss) private var dismiss
  func makeCoordinator() -> Coordinator { Coordinator(self) }
  func makeUIViewController(context: Context) -> UIImagePickerController {
    let p = UIImagePickerController()
    p.sourceType = source.pickerSource
    p.delegate = context.coordinator
    return p
  }
  func updateUIViewController(_ c: UIImagePickerController, context: Context) {}
  class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    let parent: PhotoPicker
    init(_ parent: PhotoPicker) { self.parent = parent }
    func imagePickerController(
      _ picker: UIImagePickerController,
      didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
    ) {
      if let image = info[.originalImage] as? UIImage { parent.selected(image) }
      parent.dismiss()
    }
    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { parent.dismiss() }
  }
}
struct SharedFile: Identifiable {
  let id = UUID()
  let url: URL
}
struct ShareView: UIViewControllerRepresentable {
  let url: URL
  func makeUIViewController(context: Context) -> UIActivityViewController {
    UIActivityViewController(activityItems: [url], applicationActivities: nil)
  }
  func updateUIViewController(_ c: UIActivityViewController, context: Context) {}
}

extension View {
  @ViewBuilder func hubEditorBackground() -> some View {
    if #available(iOS 16.0, *) { self.scrollContentBackground(.hidden) } else { self }
  }
}

private struct ChatBottomKey: PreferenceKey {
  static var defaultValue: CGFloat = 0
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}
private struct ChatHeightKey: PreferenceKey {
  static var defaultValue: CGFloat = 0
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

struct AnalysisResource: Identifiable {
  let id = UUID().uuidString
  var name: String
  var source: URL
  var photo: UIImage?
  var text = ""
  var status = "解析中"
  var error = ""
}
struct PhotoViewer: View {
  let image: UIImage
  @Environment(\.dismiss) private var dismiss
  var body: some View {
    NavigationView {
      ZoomPhoto(image: image).background(Color.black).ignoresSafeArea(edges: .bottom)
        .navigationTitle("原始照片").navigationBarTitleDisplayMode(.inline).toolbar {
          Button("关闭") { dismiss() }
        }
    }
  }
}
struct ZoomPhoto: UIViewRepresentable {
  let image: UIImage
  func makeUIView(context: Context) -> PhotoZoomScroll { PhotoZoomScroll(image: image) }
  func updateUIView(_ view: PhotoZoomScroll, context: Context) {}
}
final class PhotoZoomScroll: UIScrollView, UIScrollViewDelegate {
  let picture = UIImageView()
  var previous = CGSize.zero
  init(image: UIImage) {
    super.init(frame: .zero)
    picture.image = image
    picture.contentMode = .scaleAspectFit
    addSubview(picture)
    minimumZoomScale = 1
    maximumZoomScale = 6
    delegate = self
  }
  required init?(coder: NSCoder) { fatalError() }
  override func layoutSubviews() {
    super.layoutSubviews()
    if bounds.size != previous, bounds.width > 0, bounds.height > 0 {
      previous = bounds.size
      zoomScale = 1
      picture.frame = CGRect(origin: .zero, size: bounds.size)
      contentSize = bounds.size
    }
  }
  func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }
}
// Dismiss only taps on non-editable background; text fields retain their normal focus behavior.
struct BackgroundKeyboardDismiss: UIViewRepresentable {
  func makeUIView(context: Context) -> TapDismissHost { TapDismissHost() }
  func updateUIView(_ view: TapDismissHost, context: Context) {}
}
final class TapDismissHost: UIView, UIGestureRecognizerDelegate {
  weak var installed: UIView?
  var tap: UITapGestureRecognizer?
  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      if let tap { installed?.removeGestureRecognizer(tap) }
      tap = nil
      return
    }
    guard tap == nil, let window else { return }
    let gesture = UITapGestureRecognizer(target: self, action: #selector(dismissKeyboard))
    gesture.cancelsTouchesInView = false
    gesture.delegate = self
    window.addGestureRecognizer(gesture)
    installed = window
    tap = gesture
  }
  @objc func dismissKeyboard() { hideKeyboard() }
  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch)
    -> Bool
  {
    guard bounds.contains(touch.location(in: self)) else { return false }
    var target = touch.view
    while let view = target {
      if view is UITextView || view is UITextField || view is UIControl { return false }
      target = view.superview
    }
    return true
  }
}

extension View {
  @ViewBuilder func streamSelection(_ streaming: Bool) -> some View {
    if streaming { self.textSelection(.disabled) } else { self.textSelection(.enabled) }
  }
}
