import SwiftUI
import UIKit

@main struct SmokeApp: App {
  var body: some Scene { WindowGroup { Text("Running native API tests").task { await run() } } }
  func check(_ ok: Bool, _ message: String) throws {
    if !ok { throw HubError(status: 0, message: message) }
  }
  @MainActor func run() async {
    var report = ""
    do {
      let api = NativeAPI()
      try api.save("")
      do {
        _ = try await api.json(
          "/api/auth/login", method: "POST", body: ["username": "demo", "password": "wrong"])
        throw HubError(status: 0, message: "bad password accepted")
      } catch let e as HubError { try check(e.status == 401, "bad password status") }
      _ = try await api.json(
        "/api/auth/login", method: "POST",
        body: ["username": "demo", "password": "fixture-password"])
      try check(api.hasSession, "cookie not saved")
      let restored = NativeAPI()
      let me = try await restored.json("/api/auth/me")
      try check((me["user"] as? [String: Any])?["username"] as? String == "demo", "restore failed")
      let k = try await api.json("/api/knowledge-bases")
      try check((k["items"] as? [Any])?.count == 1, "knowledge list failed")
      let temp = FileManager.default.temporaryDirectory.appendingPathComponent("笔记.txt")
      try Data("test content".utf8).write(to: temp)
      let upload = try await api.upload(kb: "kb-fixture", url: temp)
      try check(upload["status"] as? String == "pending", "file upload failed")
      let photo = try await api.photo(Data([1, 2, 3]))
      try check(photo["text"] as? String == "照片识别文字", "photo upload failed")
      var text = ""
      try await api.stream(["message": "hello"]) { e in
        if e["type"] as? String == "delta" { text += e["content"] as? String ?? "" }
      }
      try check(text.contains("原生 App"), "UTF8 stream failed")
      do {
        try await api.stream(["message": "interrupt"]) { _ in }
        throw HubError(status: 0, message: "interruption accepted")
      } catch let e as HubError { try check(e.status == 502, "interruption status") }
      do {
        _ = try await api.json("/api/missing")
        throw HubError(status: 0, message: "404 accepted")
      } catch let e as HubError { try check(e.status == 404, "404 status") }
      _ = try await api.json("/api/auth/logout", method: "POST", body: [:])
      try api.save("")
      try check(!NativeAPI().hasSession, "logout persisted")
      let model = HubModel()
      await model.login("demo", "fixture-password")
      try check(model.signedIn, "model login failed")
      await model.loadSkills()
      try check(model.skills.count == 1, "enabled skills filtering failed")
      model.selectedSkills = ["skill-fixture"]
      model.analysisGoal = "改善产品体验"
      model.analysisMaterial = "聊天区域太小"
      model.startAnalysis()
      for _ in 0..<100 {
        if !model.running { break }
        try await Task.sleep(nanoseconds: 100_000_000)
      }
      try check(
        model.analysisConversation && model.conversationID != nil, "analysis conversation missing")
      try check(
        model.messages.last?.text.contains("skills=skill-fixture;thinking=True") == true,
        "analysis skill/thinking payload missing")
      try check(model.messages.last?.reasoning.contains("思考测试") == true, "reasoning missing")
      await model.attach(temp)
      try check(!model.attachmentText.isEmpty, "chat attachment missing")
      model.send("资料问题")
      for _ in 0..<60 {
        if !model.running { break }
        try await Task.sleep(nanoseconds: 100_000_000)
      }
      try check(
        model.messages[model.messages.count - 2].text.contains("附件内容"), "attachment not sent")
      model.send("slow")
      try await Task.sleep(nanoseconds: 350_000_000)
      await model.stop()
      let partial = model.messages.last?.text
      try check(!model.running && model.messages.last?.status == "stopped", "stop state failed")
      try await Task.sleep(nanoseconds: 400_000_000)
      try check(model.messages.last?.text == partial, "output continued after stop")
      model.send("slow-meta")
      await model.stop()
      try await Task.sleep(nanoseconds: 900_000_000)
      try check(
        !model.running && model.messages.last?.text.isEmpty == true, "stop before metadata failed")
      let badFile = FileManager.default.temporaryDirectory.appendingPathComponent("重试.txt")
      try Data("fail-once-ios".utf8).write(to: badFile)
      let failedAttachment = Task { await model.attach(badFile) }
      try await Task.sleep(nanoseconds: 60_000_000)
      try check(
        model.attaching && !model.attachmentName.isEmpty && !model.attachmentStatus.isEmpty,
        "attachment pending feedback missing")
      await failedAttachment.value
      try check(
        !model.attachmentError.isEmpty && model.attachmentName == "重试.txt",
        "failed attachment lost card")
      await model.retryAttachment()
      try check(
        model.attachmentError.isEmpty && !model.attachmentText.isEmpty, "attachment retry failed")
      model.removeAttachment()
      let removedUpload = Task { await model.attach(temp) }
      try await Task.sleep(nanoseconds: 60_000_000)
      model.removeAttachment()
      await removedUpload.value
      try check(model.attachmentName.isEmpty && !model.attaching, "removed attachment came back")
      try check(
        WorkbenchModel.trusted(URL(string: NativeAPI.server + "/resume")!)
          && !WorkbenchModel.trusted(URL(string: "https://example.com")!),
        "workbench origin policy failed")
      try check(model.api.webCookie()?.isHTTPOnly == true, "workbench cookie must be HttpOnly")
      let workbench = WorkbenchModel(api: model.api, path: "/workbench-test")
      for _ in 0..<60 {
        if workbench.web.title == "demo" { break }
        try await Task.sleep(nanoseconds: 100_000_000)
      }
      try check(workbench.web.title == "demo", "workbench did not inherit authenticated account")
      let jsCookies = try await workbench.web.evaluateJavaScript("document.cookie") as? String ?? ""
      try check(!jsCookies.contains("aihub_session"), "workbench exposed HttpOnly cookie")
      workbench.close()
      let photoImage = UIGraphicsImageRenderer(size: CGSize(width: 80, height: 80)).image { ctx in
        UIColor.white.setFill()
        ctx.fill(CGRect(x: 0, y: 0, width: 80, height: 80))
      }
      let cancelledRecognition = Task { await model.recognize(photoImage) }
      try await Task.sleep(nanoseconds: 70_000_000)
      model.cancelRecognition()
      await cancelledRecognition.value
      try check(
        !model.recognizing && model.photoText.isEmpty && model.photoImage != nil,
        "OCR cancel/preview state incorrect")
      model.photoText = "OCR_AUTO_TEST"
      model.conversationID = "OLD_CONVERSATION"
      model.messages = [ChatLine(role: "user", text: "OLD_CONTEXT")]
      model.tab = 2
      await model.sendPhotoToAI()
      await model.sendPhotoToAI()  // repeated old-page action must not create another session
      for _ in 0..<60 {
        if !model.running { break }
        try await Task.sleep(nanoseconds: 100_000_000)
      }
      try check(
        model.tab == 0 && model.messages.count == 2 && model.messages.first?.text == "OCR_AUTO_TEST"
          && model.messages.last?.text.contains("独立新会话") == true,
        "OCR did not auto-send in a new conversation")
      model.analysisGoal = ""
      model.analysisMaterial = ""
      model.selectedKB = ""
      model.analysisResources = []
      await model.addAnalysisResource(temp)
      try check(model.analysisResources.first?.status == "已就绪", "analysis file upload failed")
      model.startAnalysis()
      for _ in 0..<60 {
        if !model.running { break }
        try await Task.sleep(nanoseconds: 100_000_000)
      }
      try check(
        model.messages.first?.text.contains("附件内容") == true && model.analysisConversation,
        "attachment-only analysis failed")
      model.analysisResources = []
      await model.addAnalysisPhoto(photoImage)
      try check(
        model.analysisResources.first?.photo != nil
          && model.analysisResources.first?.status == "已就绪", "analysis photo missing")
      let resumes = model.resumes
      await resumes.list()
      try check(resumes.items.contains { $0.id == "resume-web" }, "web resume not shared")
      await resumes.open("resume-web")
      try check(resumes.detail?.rawText == "网页已有的简历原文", "shared detail missing")
      await resumes.create(title: "原生简历", text: "原生端填写的简历内容")
      let resumeID = resumes.detail?.id ?? ""
      try check(!resumeID.isEmpty && resumeID != "resume-web", "native create failed")
      resumes.market = "上海移动开发"
      await resumes.analyze()
      try check(resumes.detail?.analysis?.score == 82, "resume analysis missing")
      resumes.selected = ["impact"]
      resumes.feedback["impact"] = "突出具体成果"
      await resumes.refine("impact")
      try check(resumes.selected.contains("impact"), "refine lost selected suggestions")
      try check(
        resumes.detail?.suggestionStates?["impact"]?.history.count == 1, "refine history missing")
      resumes.targetRole = "同步岗位"
      resumes.jobTitle = "同步职位"
      resumes.jobDescription = "同步职位描述至少十个汉字内容"
      await resumes.saveDraft()
      let secondStore = ResumeStore(api: model.api)
      await secondStore.open(resumeID)
      try check(
        secondStore.targetRole == "同步岗位" && secondStore.selected.contains("impact")
          && secondStore.jobDescription == "同步职位描述至少十个汉字内容", "cross-client preferences missing")
      resumes.targetRole = "iOS 开发"
      await resumes.improve()
      try check(
        resumes.detail?.adopted == ["impact"]
          && resumes.detail?.improvedText?.contains("iOS") == true, "resume improve missing")
      resumes.jobTitle = "移动开发"
      resumes.jobDescription = "负责iOS应用开发与性能优化工作"
      await resumes.match()
      try check(
        resumes.detail?.match?.score == 88 && resumes.jobDescription.contains("性能"),
        "resume match or draft missing")
      await resumes.loadJobs()
      try check(resumes.jobs.count == 1 && resumes.cities.count == 2, "resume jobs missing")
      resumes.keyword = "移动开发"
      await resumes.searchJobs()
      try check(resumes.jobs.first?.score == 88, "job search failed")
      let md = try await resumes.api.download(
        "/api/resumes/\(resumeID)/export", fileExtension: "md")
      try check(
        md.pathExtension == "md" && (try String(contentsOf: md, encoding: .utf8)).contains("优化简历"),
        "Markdown export failed")
      let pdf = try await resumes.api.download("/api/resumes/\(resumeID)/export.pdf")
      try check(try Data(contentsOf: pdf).starts(with: Data("%PDF".utf8)), "PDF export failed")
      await resumes.upload(temp)
      try check(resumes.detail?.title == "上传简历", "resume upload failed")
      let uploadID = resumes.detail?.id ?? ""
      await resumes.remove(uploadID)
      try check(!resumes.items.contains { $0.id == uploadID }, "resume delete failed")
      await resumes.remove(resumeID)
      model.clear()
      try check(
        model.selectedSkills.isEmpty && model.analysisGoal.isEmpty && resumes.detail == nil
          && resumes.items.isEmpty,
        "account reset retained analysis data")
      report =
        "PASS: login, Keychain restore, knowledge, file upload, photo upload, UTF8 SSE, interrupted SSE, 404, analysis workflow, skills payload, reasoning, chat attachment, stop during stream, stop before metadata, attachment pending feedback, retry, removal race, workbench authenticated page and HttpOnly isolation, OCR cancel and retained photo, OCR new-chat auto-send, optional-question file/photo analysis, resume preferences sync, resume shared list, create, upload, analysis, refine, selection retention, improve, match, jobs, export, delete, account reset, logout"
    } catch { report = "FAIL: \(error)" }
    let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    try? report.write(
      to: folder.appendingPathComponent("smoke.txt"), atomically: true, encoding: .utf8)
  }
}
