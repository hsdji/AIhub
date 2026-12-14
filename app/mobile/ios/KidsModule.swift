import AVFoundation
import AudioToolbox
import SwiftUI
import UIKit

/* ==========================================================================
   孩子学习（iOS）：孩子列表 → 孩子首页 → 练习中心 / 练习 / 错题本 / 星星
   与网页版同一套接口与交互；配色沿用儿童版暖色系，iPad 上内容居中限宽。
   ========================================================================== */

// MARK: - 配色与小工具

enum KC {
  static let cream = Color(red: 1.00, green: 0.973, blue: 0.925)
  static let paper = Color.white
  static let ink = Color(red: 0.141, green: 0.188, blue: 0.263)
  static let sub = Color(red: 0.424, green: 0.478, blue: 0.549)
  static let line = Color(red: 0.929, green: 0.902, blue: 0.855)
  static let sun = Color(red: 1.00, green: 0.788, blue: 0.290)
  static let sunSoft = Color(red: 1.00, green: 0.953, blue: 0.839)
  static let mint = Color(red: 0.310, green: 0.765, blue: 0.631)
  static let mintSoft = Color(red: 0.894, green: 0.965, blue: 0.937)
  static let sky = Color(red: 0.435, green: 0.659, blue: 1.00)
  static let skySoft = Color(red: 0.910, green: 0.941, blue: 1.00)
  static let pink = Color(red: 1.00, green: 0.561, blue: 0.659)
  static let pinkSoft = Color(red: 1.00, green: 0.914, blue: 0.937)
  static let danger = Color(red: 0.898, green: 0.329, blue: 0.294)
  static let dangerSoft = Color(red: 0.996, green: 0.925, blue: 0.918)
  static let violetSoft = Color(red: 0.929, green: 0.906, blue: 0.965)
}

let KID_COLORS = ["#FFC94A", "#4FC3A1", "#6FA8FF", "#FF8FA8", "#9D8CFF"]
let KID_AVATARS = ["🐰", "🦊", "🐼", "🐯", "🐳", "🐨"]
let KID_GRADES = ["学前", "一年级", "二年级", "三年级", "四年级", "五年级", "六年级"]

func kidColor(_ hex: String?) -> Color {
  var text = (hex ?? "").trimmingCharacters(in: .whitespaces)
  if text.hasPrefix("#") { text.removeFirst() }
  guard text.count == 6, let value = UInt64(text, radix: 16) else { return KC.sun }
  return Color(
    red: Double((value >> 16) & 0xFF) / 255,
    green: Double((value >> 8) & 0xFF) / 255,
    blue: Double(value & 0xFF) / 255)
}

func kidAvatarInk(_ hex: String?) -> Color {
  (hex ?? "") == "#FFC94A" ? Color(red: 0.353, green: 0.255, blue: 0.0) : .white
}

func kidGreeting() -> String {
  let hour = Calendar.current.component(.hour, from: Date())
  if hour < 11 { return "早上好" }
  if hour < 14 { return "中午好" }
  if hour < 18 { return "下午好" }
  return "晚上好"
}

func kidDateShort(_ raw: String?) -> String {
  let text = raw ?? ""
  guard text.count >= 10 else { return "" }
  let part = text.prefix(10)
  return part.dropFirst(5).replacingOccurrences(of: "-", with: "/")
}

/** 孩子名字的肩标：优先用头像 emoji，没有就用名字第一个字 */
func kidInitial(_ name: String, avatar: String?) -> String {
  if let text = avatar, !text.isEmpty { return String(text.prefix(2)) }
  return String(name.trimmingCharacters(in: .whitespaces).prefix(1))
}

// MARK: - 声音与语音反馈

final class KidSound {
  static let shared = KidSound()
  private let engine = AVAudioEngine()
  private let player = AVAudioPlayerNode()
  private var ready = false
  private let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 1)

  private func prepare() {
    guard !ready, let format else { return }
    try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [.mixWithOthers])
    try? AVAudioSession.sharedInstance().setActive(true)
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: format)
    ready = true
  }

  private func buffer(_ freq: Double, _ duration: Double) -> AVAudioPCMBuffer? {
    guard let format else { return nil }
    let frames = AVAudioFrameCount(44_100 * duration)
    guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames)
    else { return nil }
    buffer.frameLength = frames
    guard let channel = buffer.floatChannelData?[0] else { return nil }
    for index in 0..<Int(frames) {
      let time = Double(index) / 44_100
      let attack = min(1, time / 0.012)
      let release = min(1, max(0, (duration - time) / 0.06))
      channel[index] = Float(sin(2 * .pi * freq * time) * 0.2 * attack * release)
    }
    return buffer
  }

  private func play(_ notes: [(Double, Double)]) {
    prepare()
    guard ready else { return }
    if !engine.isRunning { try? engine.start() }
    player.play()
    for (freq, duration) in notes {
      if let buffer = buffer(freq, duration) {
        player.scheduleBuffer(buffer, at: nil, options: [], completionHandler: nil)
      }
    }
  }

  /// 答对：上行两声；答错：下行两声；待判：轻轻一声
  func good() { play([(880, 0.13), (1174.66, 0.18)]) }
  func bad() { play([(330, 0.16), (247, 0.22)]) }
  func wait() { play([(523.25, 0.14)]) }
}

private func kidReadPlaceholders(_ text: String) -> String {
  let pattern = try! NSRegularExpression(pattern: #"\([\s_]*\)|_{2,}|[□▢▭]"#)
  let source = text as NSString
  let span = NSRange(location: 0, length: source.length)
  let result = NSMutableString(string: text)
  for match in pattern.matches(in: text, range: span).reversed() {
    let start = max(0, match.range.location - 24)
    let end = NSMaxRange(match.range)
    let separators = CharacterSet(charactersIn: "。！？!?；;，,\n")
    let left = source.substring(with: NSRange(location: start, length: match.range.location - start))
      .components(separatedBy: separators).last?.trimmingCharacters(in: .whitespaces) ?? ""
    let right = source.substring(with: NSRange(location: end, length: min(24, source.length - end)))
      .components(separatedBy: separators).first?.trimmingCharacters(in: .whitespaces) ?? ""
    let numeric = left.range(of: #"[\d第+×÷*/=<>≤≥−-]$"#, options: .regularExpression) != nil
      || right.range(of: #"^(?:[+×÷*/=<>≤≥−-]|[个只条本张支朵颗道件次人岁秒天页元角分]|分钟|小时|厘米|千米|公斤|平方米)"#, options: .regularExpression) != nil
    let personal = left.range(of: #"(?:谁|哪位|送给|交给|告诉了|采访了|遇到了|帮助了|由)$"#, options: .regularExpression) != nil
      || right.range(of: #"^(?:一起|一同|说[：:“"]|回答|帮助|负责|(?:和|跟|与).{1,8}(?:一起|一同)|是.{0,8}(?:同桌|同学|老师|朋友|队长|作者|主角))"#, options: .regularExpression) != nil
    result.replaceCharacters(in: match.range, with: !numeric && personal ? "谁" : "几")
  }
  return result as String
}

func kidMathSpeechText(_ text: String) -> String {
  let normalized = text.replacingOccurrences(of: "²", with: "的平方")
    .replacingOccurrences(of: "³", with: "的立方")
    .precomposedStringWithCompatibilityMapping
  let rules: [(String, String)] = [
    (#"\\(?:\(|\)|\[|\])"#, ""),
    (#"(?m)^\s{0,3}(?:#{1,6}|[-*])\s+"#, ""),
    (#"\*\*([^*]+)\*\*"#, "$1"),
    (#"([\d)])\s*[○◯]\s*(?=[\d(])"#, "$1 空格 "),
    (#"\\frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}"#, "$2分之$1"),
    (#"(\d+)\s*⁄\s*(\d+)"#, "$2分之$1"),
    (#"(\d+(?:\.\d+)?)\s*%"#, "百分之$1"),
    (#"(\d)\.(?=\d)"#, "$1点"),
    (#"(?m)(^|[=+×÷(：:，,；;<>≤≥])\s*[-−]\s*(?=\d)"#, "$1负"),
    (#"([\d)格几])\s*[-−]\s*(?=[\d(空几])"#, "$1 减 "),
    (#"([\d)格几])\s*[xX*]\s*(?=[\d(空几])"#, "$1 乘 "),
    (#"([\d)格几])\s*/\s*(?=[\d(空几])"#, "$1 除以 "),
    (#"\^2\b"#, "的平方"), (#"\^3\b"#, "的立方"),
    (#"\((?=\s*(?:[\d(]|负))"#, "左括号 "),
    (#"([\d格几])\s*\)"#, "$1 右括号 "),
    (#"\\(?:leq|le)\b|<=|≤"#, " 小于等于 "), (#"\\(?:geq|ge)\b|>=|≥"#, " 大于等于 "),
    (#"\\(?:neq|ne)\b|!=|≠"#, " 不等于 "), (#"\\times\b|×|⋅"#, " 乘 "),
    (#"\\div\b|÷"#, " 除以 "), (#"\\approx\b|≈"#, " 约等于 "),
    (#"\\sqrt\b|√"#, " 根号 "), ("±", " 正负 "), (#"\+"#, " 加 "),
    ("={1,2}", " 等于 "), (">", " 大于 "), ("<", " 小于 "), (#"[ \t]+"#, " "),
  ]
  return rules.reduce(kidReadPlaceholders(normalized)) { text, rule in
    text.replacingOccurrences(of: rule.0, with: rule.1, options: .regularExpression)
  }.trimmingCharacters(in: .whitespacesAndNewlines)
}

final class KidVoice {
  static let shared = KidVoice()
  private let synth = AVSpeechSynthesizer()

  func speak(_ text: String) {
    let body = kidMathSpeechText(text)
    guard !body.isEmpty else { return }
    synth.stopSpeaking(at: .immediate)
    let utterance = AVSpeechUtterance(string: body)
    utterance.voice = AVSpeechSynthesisVoice(language: "zh-CN")
    utterance.rate = 0.48
    utterance.pitchMultiplier = 1.05
    synth.speak(utterance)
  }

  func stop() { synth.stopSpeaking(at: .immediate) }
}

func kidHaptic(_ good: Bool) {
  let generator = UINotificationFeedbackGenerator()
  generator.notificationOccurred(good ? .success : .error)
}

// MARK: - 接口模型

struct KidChild: Decodable, Identifiable {
  let id: String
  let name: String
  let grade: String?
  let avatar: String?
  let color: String?
  let hasPin: Bool?
  let materialCount: Int?
  let readyCount: Int?
  let subjectCount: Int?
  let unresolvedMistakes: Int?
  let stars: Int?
  let dictLists: Int?
  /// 星星小铺里等家长兑现的奖励数
  let pendingRewards: Int?
}

struct KidChildren: Decodable { let items: [KidChild] }

struct KidUnit: Decodable, Identifiable {
  let id: String
  let name: String
  let state: String
  let mastery: Int?
  let attempts: Int?
  let openMistakes: Int?
  /// 家长手动标过「已学完」
  let done: Bool?
}

struct KidUnitLite: Decodable {
  let id: String
  let name: String
  let state: String?
  let mastery: Int?
}

struct KidPracticeBrief: Decodable, Identifiable {
  let id: String
  let subject: String?
  let title: String?
  let total: Int?
  let correct: Int?
  let skipped: Int?
  let pending: Int?
  let finished: Bool?
  let scopeLabel: String?
  let createdAt: String?
}

struct KidPracticeList: Decodable { let items: [KidPracticeBrief] }

struct KidReportRange: Decodable {
  let days: Int?
  let since: String?
}

struct KidReportKpis: Decodable {
  let tutorSessions: Int?
  let tutorQuestions: Int?
  let mistakesAdded: Int?
  let mistakesResolved: Int?
  let mistakesOpen: Int?
  let practices: Int?
  let practiceAnswered: Int?
  let practiceAccuracy: Int?
  let practiceSkipped: Int?
  let dictations: Int?
  let dictationWords: Int?
  let dictationAccuracy: Int?
}

struct KidReportUnitBrief: Decodable {
  let name: String?
  let mastery: Int?
  let openMistakes: Int?
  let stateLabel: String?
}

struct KidReportUnit: Decodable, Identifiable {
  var id: String { subject }
  let subject: String
  let mastered: Int?
  let total: Int?
  let avgMastery: Int?
  let current: KidReportUnitBrief?
  let weakest: KidReportUnitBrief?
}

struct KidReport: Decodable {
  let availableSubjects: [String]?
  let range: KidReportRange?
  let kpis: KidReportKpis?
  let units: [KidReportUnit]?
  let advice: [String]?
  let hasData: Bool?
}

struct KidQuestion: Decodable {
  let q: String
  let type: String
  let options: [String]?
  let answer: String?
  let explain: String?
  let knowledge: String?
  let unitName: String?
  var userAnswer: String?
  var status: String?
  let left: [String]?
  let right: [String]?
  let blanks: [[String]]?

  var optionsOrEmpty: [String] { options ?? [] }
  var statusOrEmpty: String { status ?? "" }
}

struct KidPractice: Decodable, Identifiable {
  let id: String
  let subject: String?
  let title: String?
  let knowledge: String?
  let total: Int
  let requestedTotal: Int?
  let bankTopicId: String?
  var answered: Int?
  var correct: Int
  var skipped: Int
  var pending: Int?
  let scope: String?
  let scopeLabel: String?
  let difficulty: Int?
  let difficultyLabel: String?
  /// 出题时开了弹窗作答：做题页默认把题卡放进弹窗；老练习没有这个字段按页面作答
  let popup: Bool?
  var finished: Bool?
  let createdAt: String?
  let finishedAt: String?
  let units: [KidUnitLite]?
  var questions: [KidQuestion]
}

struct KidAnswer: Decodable {
  let correct: Bool
  let answer: String
  let explain: String
  let pending: Bool?
  let type: String?
  let progress: KidProgress?
}

struct KidProgress: Decodable {
  let answered: Int
  let total: Int
  let correct: Int
  let skipped: Int
  let finished: Bool
}

struct KidUnfinishedPractice: Decodable, Identifiable {
  let id: String
  let title: String
  let subject: String
  let total: Int
  let requestedTotal: Int
  let remaining: Int
}

struct KidPracticeLibrary: Decodable, Identifiable {
  struct Document: Decodable, Identifiable {
    let id: String
    let title: String
    struct Unit: Decodable, Identifiable { let id: String; let name: String }
    let units: [Unit]?
    let pages: [Int]
  }
  let id: String
  let name: String
  let documents: [Document]
}

struct KidCenter: Decodable {
  struct Child: Decodable {
    let id: String
    let name: String
    let grade: String?
  }
  struct Capabilities: Decodable { let practiceReady: Bool? }
  struct Subject: Decodable, Identifiable {
    var id: String { name }
    let name: String
    let kbId: String?
    let unitCount: Int?
    let sourceLabel: String?
    let current: KidUnit?
    let weakest: KidUnit?
    let mastered: Int?
    let doneCount: Int?
    let avgMastery: Int?
    let units: [KidUnit]
    let unresolvedMistakes: Int?
    let practiceCount: Int?
    let recentPractices: [KidPractice]?
    let libraries: [KidPracticeLibrary]?
  }
  struct Option: Decodable, Identifiable {
    var id: String { value }
    let value: String
    let label: String
  }
  struct TypeOption: Decodable, Identifiable {
    var id: String { value }
    let value: String
    let label: String
    let defaultOn: Bool
    enum CodingKeys: String, CodingKey {
      case value, label
      case defaultOn = "default"
    }
  }
  struct CountOption: Decodable, Identifiable {
    var id: Int { value }
    let value: Int
    let minutes: String?
  }
  struct DifficultyOption: Decodable, Identifiable {
    var id: Int { value }
    let value: Int
    let label: String
    let hint: String?
  }
  struct CustomCount: Decodable {
    let min: Int
    let max: Int
    let defaultCount: Int
    enum CodingKeys: String, CodingKey {
      case min, max
      case defaultCount = "default"
    }
  }
  struct Options: Decodable {
    let scopes: [Option]
    let types: [TypeOption]
    let counts: [CountOption]
    let custom: CustomCount?
    let difficulties: [DifficultyOption]?
    let difficultyDefault: Int?
  }
  let child: Child
  let capabilities: Capabilities
  let unfinishedPractices: [KidUnfinishedPractice]?
  let generationPending: Bool?
  let generationSubject: String?
  let subjects: [Subject]
  let options: Options
}

struct KidMistake: Decodable, Identifiable {
  let correctionCorrect: Int?
  let correctionTarget: Int?
  let id: String
  let subject: String?
  let knowledge: String?
  let question: String
  let reason: String?
  let source: String?
  let unitName: String?
  let wrongCount: Int?
  let resolved: Bool?
  let createdAt: String?
}

struct KidMistakeGroup: Decodable, Identifiable {
  var id: String { knowledge }
  let knowledge: String
  let count: Int
  let unresolved: Int
  let items: [KidMistake]
}

struct KidMistakeStats: Decodable {
  let total: Int
  let unresolved: Int
  let mastered: Int
}

struct KidMistakeBook: Decodable {
  let items: [KidMistake]
  let groups: [KidMistakeGroup]
  let stats: KidMistakeStats
}

struct KidStarActivity: Decodable, Identifiable {
  var id: String { "\(type ?? "")-\(at ?? "")-\(title ?? "")" }
  let type: String?
  let title: String?
  let count: Int?
  let at: String?
}

struct KidStars: Decodable {
  let total: Int
  /// 还能花的星星 = 累计获得 − 已提交/已兑现的兑换
  let available: Int
  let spent: Int
  let week: Int
  let resolvedMistakes: Int
  let rewards: [KidStarReward]
  let redemptions: [KidRedemption]
  let pendingCount: Int
  let maxPending: Int
  let activities: [KidStarActivity]
}

struct KidStarReward: Decodable, Identifiable {
  var id: String { key }
  let key: String
  let icon: String
  let title: String
  let cost: Int
  let desc: String
  let affordable: Bool
}

struct KidRedemption: Decodable, Identifiable {
  let id: String
  let rewardKey: String
  let title: String
  let cost: Int
  let status: String
  let note: String
  let createdAt: String
  let updatedAt: String
}

struct KidCreated: Decodable { let id: String }
struct KidOk: Decodable { let ok: Bool? }

struct KidsAPI {
  let api: NativeAPI

  func get<T: Decodable>(_ path: String, as type: T.Type = T.self) async throws -> T {
    let object = try await api.json(path)
    return try decode(object)
  }

  func send<T: Decodable>(
    _ path: String, method: String = "POST", body: [String: Any]? = nil, as type: T.Type = T.self
  ) async throws -> T {
    let object = try await api.json(path, method: method, body: body)
    return try decode(object)
  }

  private func decode<T: Decodable>(_ object: [String: Any]) throws -> T {
    let data = try JSONSerialization.data(withJSONObject: object)
    do {
      return try JSONDecoder().decode(T.self, from: data)
    } catch {
      throw HubError(status: 0, message: "服务器返回的数据看不懂（\(error.localizedDescription)）")
    }
  }
}

// MARK: - 通用组件

struct KidBackdrop<Content: View>: View {
  @ViewBuilder var content: () -> Content

  var body: some View {
    ZStack(alignment: .top) {
      KC.cream.ignoresSafeArea()
      Circle().fill(KC.sun.opacity(0.16)).frame(width: 300, height: 300).blur(radius: 70)
        .offset(x: 150, y: -190).allowsHitTesting(false)
      Circle().fill(KC.mint.opacity(0.13)).frame(width: 260, height: 260).blur(radius: 80)
        .offset(x: -150, y: 300).allowsHitTesting(false)
      content()
    }
  }
}

struct KidBackButton: View {
  let action: () -> Void
  var body: some View {
    Button(action: action) {
      Image(systemName: "chevron.left")
        .font(.system(size: 15, weight: .bold))
        .foregroundColor(KC.ink)
        .frame(width: 38, height: 38)
        .background(Circle().fill(Color.white))
        .shadow(color: Color.black.opacity(0.06), radius: 6, y: 2)
    }
  }
}

struct KidMenuButton: View {
  let title: String
  let action: () -> Void
  var body: some View {
    Button(action: action) {
      Text(title)
        .font(.system(size: 13, weight: .semibold))
        .foregroundColor(KC.sub)
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(Capsule().fill(Color.white))
        .shadow(color: Color.black.opacity(0.05), radius: 5, y: 2)
    }
  }
}

/// 孩子模式角标：孩子界面里没有任何回家长模式的入口，这里只做提示，不能点
struct KidModeBadge: View {
  var body: some View {
    HStack(spacing: 5) {
      Image(systemName: "lock.fill").font(.system(size: 9.5, weight: .bold))
      Text("孩子模式").font(.system(size: 12, weight: .semibold))
    }
    .foregroundColor(KC.sub)
    .padding(.horizontal, 12)
    .padding(.vertical, 7)
    .background(Capsule().fill(Color.white.opacity(0.85)))
    .accessibilityLabel("当前是孩子模式")
  }
}

struct KidAvatar: View {
  let name: String
  let avatar: String?
  let color: String?
  var size: CGFloat = 46
  var body: some View {
    Text(kidInitial(name, avatar: avatar))
      .font(.system(size: size * 0.44, weight: .bold))
      .foregroundColor(kidAvatarInk(color))
      .frame(width: size, height: size)
      .background(Circle().fill(kidColor(color)))
  }
}

struct KidNotice: View {
  let text: String
  var body: some View {
    Text(text)
      .font(.system(size: 13))
      .foregroundColor(Color(red: 0.545, green: 0.353, blue: 0.129))
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(14)
      .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(KC.sunSoft))
  }
}

struct KidErrorCard: View {
  let text: String
  var body: some View {
    Text(text)
      .font(.system(size: 13))
      .foregroundColor(KC.danger)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(14)
      .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(KC.dangerSoft))
  }
}

struct KidCardModifier: ViewModifier {
  var padding: CGFloat = 18
  func body(content: Content) -> some View {
    content
      .padding(padding)
      .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Color.white))
      .shadow(color: Color(red: 0.2, green: 0.17, blue: 0.12).opacity(0.06), radius: 14, y: 6)
  }
}

extension View {
  func kidCard(padding: CGFloat = 18) -> some View { modifier(KidCardModifier(padding: padding)) }

  func kidToast(_ text: Binding<String>) -> some View {
    ZStack(alignment: .bottom) {
      self
      if !text.wrappedValue.isEmpty {
        Text(text.wrappedValue)
          .font(.system(size: 13, weight: .medium))
          .foregroundColor(.white)
          .padding(.horizontal, 18)
          .padding(.vertical, 10)
          .background(Capsule().fill(KC.ink.opacity(0.92)))
          .padding(.bottom, 30)
          .allowsHitTesting(false)
          .transition(.opacity)
      }
    }
  }
}

struct KidPrimaryButtonStyle: ButtonStyle {
  var disabled = false
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.system(size: 17, weight: .semibold))
      .foregroundColor(disabled ? KC.sub : KC.ink)
      .frame(maxWidth: .infinity)
      .padding(.vertical, 14)
      .background(
        RoundedRectangle(cornerRadius: 16, style: .continuous)
          .fill(disabled ? Color(red: 0.94, green: 0.91, blue: 0.85) : KC.sun)
      )
      .opacity(configuration.isPressed ? 0.85 : 1)
  }
}

struct KidGhostButtonStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.system(size: 15, weight: .medium))
      .foregroundColor(KC.ink)
      .frame(maxWidth: .infinity)
      .padding(.vertical, 12)
      .background(RoundedRectangle(cornerRadius: 15, style: .continuous).fill(Color.white))
      .overlay(
        RoundedRectangle(cornerRadius: 15, style: .continuous).stroke(KC.line, lineWidth: 1.5))
      .opacity(configuration.isPressed ? 0.8 : 1)
  }
}

struct KidSectionTitle: View {
  let text: String
  var note: String = ""
  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Text(text).font(.system(size: 15, weight: .bold)).foregroundColor(KC.ink)
      if !note.isEmpty {
        Text(note).font(.system(size: 11.5)).foregroundColor(KC.sub)
      }
      Spacer()
    }
    .padding(.top, 6)
  }
}

struct KidLoadingCard: View {
  let text: String
  var body: some View {
    HStack(spacing: 10) {
      ProgressView()
      Text(text).font(.system(size: 14)).foregroundColor(KC.sub)
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 30)
    .kidCard()
  }
}

// MARK: - 孩子列表

struct KidsRootView: View {
  @EnvironmentObject var m: HubModel

  var body: some View {
    NavigationView {
      KidsChildrenPage()
    }
    .navigationViewStyle(.stack)
    .preferredColorScheme(.light)
  }
}

struct KidsChildrenPage: View {
  @EnvironmentObject var m: HubModel
  @State private var children: [KidChild] = []
  @State private var loading = true
  @State private var error = ""
  @State private var showAdd = false
  @State private var confirmDelete: KidChild?
  @State private var toast = ""

  private var api: KidsAPI { KidsAPI(api: m.api) }

  func load() async {
    error = ""
    do {
      let data: KidChildren = try await api.get("/api/children")
      children = data.items
    } catch {
      self.error = error.localizedDescription
    }
    loading = false
  }

  var body: some View {
    KidBackdrop {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 4) {
              Text("孩子学习").font(.system(size: 28, weight: .bold)).foregroundColor(KC.ink)
              Text("小学数学语文英语 · 按进度出题、语音讲题、错题复习")
                .font(.system(size: 12.5)).foregroundColor(KC.sub)
            }
            Spacer()
            KidModeBadge()
          }

          if loading {
            KidLoadingCard(text: "正在打开孩子空间…")
          } else if !error.isEmpty && children.isEmpty {
            VStack(spacing: 12) {
              KidErrorCard(text: error)
              Button("再试一次") { Task { await load() } }
                .buttonStyle(KidGhostButtonStyle())
            }
          } else {
            VStack(spacing: 6) {
              Text(children.isEmpty ? "还没有孩子档案" : "今天谁来学习？")
                .font(.system(size: 16, weight: .bold)).foregroundColor(KC.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
              Text(children.isEmpty ? "先建一个档案，学科和练习就会跟着孩子走" : "点一下名字，练习、错题、星星都在里面")
                .font(.system(size: 12)).foregroundColor(KC.sub)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.top, 8)

            LazyVGrid(
              columns: [GridItem(.adaptive(minimum: 210), spacing: 13)], spacing: 13
            ) {
              ForEach(children) { child in
                ZStack(alignment: .topTrailing) {
                  NavigationLink {
                    KidsChildHomePage(childId: child.id)
                  } label: {
                    kidChildCard(child)
                  }
                  .buttonStyle(.plain)
                  Menu {
                    Button(role: .destructive) { confirmDelete = child } label: {
                      Label("删除档案", systemImage: "trash")
                    }
                  } label: {
                    Image(systemName: "ellipsis")
                      .font(.system(size: 14, weight: .bold))
                      .foregroundColor(KC.sub)
                      .frame(width: 30, height: 30)
                      .background(Circle().fill(Color.white.opacity(0.85)))
                  }
                  .padding(10)
                }
              }
              Button {
                showAdd = true
              } label: {
                VStack(spacing: 8) {
                  Image(systemName: "plus")
                    .font(.system(size: 22, weight: .bold)).foregroundColor(KC.sub)
                  Text("添加孩子").font(.system(size: 15, weight: .semibold)).foregroundColor(KC.sub)
                  Text("名字 + 年级就能开始").font(.system(size: 11)).foregroundColor(KC.sub.opacity(0.8))
                }
                .frame(maxWidth: .infinity, minHeight: 140)
                .background(
                  RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .fill(Color.white.opacity(0.55))
                )
                .overlay(
                  RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .strokeBorder(style: StrokeStyle(lineWidth: 1.6, dash: [7, 6]))
                    .foregroundColor(KC.line)
                )
              }
              .buttonStyle(.plain)
            }
          }

          if !error.isEmpty && !children.isEmpty {
            KidErrorCard(text: error)
          }

          Text("家长在网页版「设置 · 模型配置」里配好「出题与解析」和「讲题答疑」后，这里就能出题、讲题。")
            .font(.system(size: 11.5))
            .foregroundColor(KC.sub)
            .padding(.top, 6)
        }
        .padding(20)
        .frame(maxWidth: 760)
        .frame(maxWidth: .infinity)
      }
    }
    .navigationBarHidden(true)
    .task { await load() }
    .sheet(isPresented: $showAdd) {
      KidsChildForm(api: api, color: KID_COLORS[children.count % KID_COLORS.count]) {
        showAdd = false
        Task { await load() }
      }
      .preferredColorScheme(.light)
    }
    .confirmationDialog(
      "删除「\(confirmDelete?.name ?? "")」的档案？",
      isPresented: Binding(
        get: { confirmDelete != nil },
        set: { if !$0 { confirmDelete = nil } }
      ),
      titleVisibility: .visible
    ) {
      Button("删除", role: .destructive) {
        guard let child = confirmDelete else { return }
        confirmDelete = nil
        Task {
          do {
            let _: KidOk = try await api.send("/api/children/\(child.id)", method: "DELETE")
            toast = "已删除"
            await load()
          } catch {
            self.error = error.localizedDescription
          }
        }
      }
      Button("先不删", role: .cancel) { confirmDelete = nil }
    } message: {
      Text("练习、错题、听写和星星会一起删掉，资料库里的材料也会清理。")
    }
    .kidToast($toast)
  }

  private func kidChildCard(_ child: KidChild) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .top) {
        KidAvatar(name: child.name, avatar: child.avatar, color: child.color, size: 52)
        Spacer()
        if let stars = child.stars, stars > 0 {
          HStack(spacing: 3) {
            Image(systemName: "star.fill").font(.system(size: 10)).foregroundColor(KC.sun)
            Text("\(stars)").font(.system(size: 11.5, weight: .bold)).foregroundColor(KC.ink)
          }
          .padding(.horizontal, 9).padding(.vertical, 5)
          .background(Capsule().fill(KC.sunSoft))
          .padding(.trailing, 26)
        }
      }
      Text(child.name).font(.system(size: 20, weight: .bold)).foregroundColor(KC.ink)
      Text((child.grade?.isEmpty == false) ? child.grade! : "没填年级")
        .font(.system(size: 12)).foregroundColor(KC.sub)
      HStack(spacing: 12) {
        Label("\(child.subjectCount ?? 0) 学科", systemImage: "books.vertical")
        Label("\(child.unresolvedMistakes ?? 0) 错题", systemImage: "book.closed")
      }
      .font(.system(size: 11.5, weight: .medium))
      .foregroundColor(KC.sub)
      if let pending = child.pendingRewards, pending > 0 {
        Label("\(pending) 个星星奖励待兑现", systemImage: "gift")
          .font(.system(size: 11.5, weight: .semibold))
          .foregroundColor(Color(red: 0.69, green: 0.49, blue: 0.07))
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(16)
    .background(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(Color.white))
    .shadow(color: Color(red: 0.2, green: 0.17, blue: 0.12).opacity(0.07), radius: 14, y: 6)
  }
}

// MARK: - 添加孩子

struct KidsChildForm: View {
  let api: KidsAPI
  let color: String
  let onCreated: () -> Void
  @Environment(\.presentationMode) private var presentation

  @State private var name = ""
  @State private var grade = "一年级"
  @State private var avatar = KID_AVATARS[0]
  @State private var busy = false
  @State private var error = ""

  var body: some View {
    KidBackdrop {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          HStack {
            Text("添加孩子").font(.system(size: 24, weight: .bold)).foregroundColor(KC.ink)
            Spacer()
            KidMenuButton(title: "取消") { presentation.wrappedValue.dismiss() }
          }

          VStack(alignment: .leading, spacing: 8) {
            KidSectionTitle(text: "叫什么名字")
            TextField("比如：朵朵", text: $name)
              .font(.system(size: 18, weight: .medium))
              .padding(14)
              .background(RoundedRectangle(cornerRadius: 15, style: .continuous).fill(Color.white))
              .overlay(
                RoundedRectangle(cornerRadius: 15, style: .continuous).stroke(KC.line, lineWidth: 1.4))
          }

          VStack(alignment: .leading, spacing: 8) {
            KidSectionTitle(text: "头像")
            HStack(spacing: 10) {
              ForEach(KID_AVATARS, id: \.self) { item in
                Button {
                  avatar = item
                } label: {
                  Text(item)
                    .font(.system(size: 24))
                    .frame(width: 48, height: 48)
                    .background(
                      Circle().fill(avatar == item ? KC.sunSoft : Color.white))
                    .overlay(
                      Circle().stroke(avatar == item ? KC.sun : KC.line, lineWidth: avatar == item ? 2 : 1))
                }
                .buttonStyle(.plain)
              }
            }
          }

          VStack(alignment: .leading, spacing: 8) {
            KidSectionTitle(text: "几年级")
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 88), spacing: 8)], spacing: 8) {
              ForEach(KID_GRADES, id: \.self) { item in
                Button {
                  grade = item
                } label: {
                  Text(item)
                    .font(.system(size: 13.5, weight: grade == item ? .bold : .medium))
                    .foregroundColor(KC.ink)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 10)
                    .background(
                      RoundedRectangle(cornerRadius: 13, style: .continuous)
                        .fill(grade == item ? KC.sun : Color.white))
                    .overlay(
                      RoundedRectangle(cornerRadius: 13, style: .continuous)
                        .stroke(grade == item ? Color.clear : KC.line, lineWidth: 1.2))
                }
                .buttonStyle(.plain)
              }
            }
          }

          if !error.isEmpty { KidErrorCard(text: error) }

          Button {
            Task { await create() }
          } label: {
            Text(busy ? "正在建档案…" : "建好了，开始学习")
          }
          .buttonStyle(KidPrimaryButtonStyle(disabled: busy || name.trimmingCharacters(in: .whitespaces).isEmpty))
          .disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty)
        }
        .padding(22)
        .frame(maxWidth: 640)
        .frame(maxWidth: .infinity)
      }
    }
    .preferredColorScheme(.light)
  }

  func create() async {
    let trimmed = name.trimmingCharacters(in: .whitespaces)
    guard !trimmed.isEmpty else { return }
    busy = true
    error = ""
    do {
      let body: [String: Any] = ["name": trimmed, "grade": grade, "avatar": avatar, "color": color]
      let _: KidCreated = try await api.send("/api/children", body: body)
      presentation.wrappedValue.dismiss()
      onCreated()
    } catch {
      self.error = error.localizedDescription
    }
    busy = false
  }
}

// MARK: - 孩子首页

struct KidsChildHomePage: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.presentationMode) private var presentation
  let childId: String

  @State private var child: KidChild?
  @State private var error = ""
  @State private var loading = true
  @State private var askAI = false

  private var api: KidsAPI { KidsAPI(api: m.api) }

  func load() async {
    do {
      let data: KidChildren = try await api.get("/api/children")
      child = data.items.first { $0.id == childId }
      if child == nil { error = "这个孩子的档案找不到了" }
    } catch {
      self.error = error.localizedDescription
    }
    loading = false
  }

  var body: some View {
    KidBackdrop {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          HStack {
            KidBackButton { presentation.wrappedValue.dismiss() }
            Spacer()
            KidModeBadge()
          }

          if loading {
            KidLoadingCard(text: "正在打开孩子空间…")
          } else if let child {
            HStack(spacing: 13) {
              KidAvatar(name: child.name, avatar: child.avatar, color: child.color, size: 58)
              VStack(alignment: .leading, spacing: 3) {
                Text("\(child.name)，\(kidGreeting())")
                  .font(.system(size: 21, weight: .bold)).foregroundColor(KC.ink)
                Text(
                  (child.readyCount ?? 0) > 0
                    ? "资料库里已经有 \(child.readyCount ?? 0) 份材料可以帮我"
                    : "还没有学习资料，先请家长帮你放一些进来"
                )
                .font(.system(size: 12)).foregroundColor(KC.sub)
              }
              Spacer()
            }
            .padding(.top, 4)

            VStack(spacing: 13) {
              HStack(spacing: 13) {
                NavigationLink {
                  KidsPracticeCenterPage(childId: child.id)
                } label: {
                  kidTile(
                    emoji: "✏️", title: "今日练习",
                    note: (child.subjectCount ?? 0) > 0
                      ? "\(child.subjectCount ?? 0) 个学科 · 按进度出题" : "先请家长加一个学科",
                    colors: [Color(red: 0.929, green: 0.906, blue: 0.965),
                             Color(red: 0.859, green: 0.816, blue: 0.941)])
                }
                .buttonStyle(.plain)

                NavigationLink {
                  KidsMistakesPage(childId: child.id, childName: child.name)
                } label: {
                  kidTile(
                    emoji: "📕", title: "错题练习",
                    note: (child.unresolvedMistakes ?? 0) > 0
                      ? "\(child.unresolvedMistakes ?? 0) 道待复习" : "把错题弄会",
                    colors: [Color(red: 0.875, green: 0.965, blue: 0.933),
                             Color(red: 0.749, green: 0.922, blue: 0.867)])
                }
                .buttonStyle(.plain)
              }

              HStack(spacing: 13) {
                NavigationLink {
                  KidsStarsPage(childId: child.id)
                } label: {
                  kidTile(
                    emoji: "⭐", title: "我的星星",
                    note: (child.stars ?? 0) > 0 ? "\(child.stars ?? 0) 颗 · 可以换奖励" : "答对就能得星星",
                    colors: [Color(red: 1.0, green: 0.902, blue: 0.925),
                             Color(red: 1.0, green: 0.812, blue: 0.855)])
                }
                .buttonStyle(.plain)

                NavigationLink {
                  KidsDashboardPage(childId: child.id)
                } label: {
                  kidTile(
                    emoji: "📊", title: "学习看板",
                    note: (child.unresolvedMistakes ?? 0) > 0
                      ? "这周练得怎么样 · \(child.unresolvedMistakes ?? 0) 道待订正"
                      : "这周练了多少、哪里还要加油",
                    colors: [Color(red: 0.898, green: 0.941, blue: 1.0),
                             Color(red: 0.804, green: 0.878, blue: 0.988)])
                }
                .buttonStyle(.plain)
              }
            }

            NavigationLink {
              KidsQuestionBankHub(childId: child.id)
            } label: {
              kidTile(emoji: "📚", title: "学科题库", note: "扩充、随机练习与组卷",
                      colors: [KC.mintSoft, KC.skySoft])
            }
            .buttonStyle(.plain)

            NavigationLink {
              KidsPhotoAskPage(childId: child.id)
            } label: {
              kidTile(emoji: "📷", title: "拍照问问题", note: "讲解原题，生成 10 道同类题",
                      colors: [KC.cream, KC.sun.opacity(0.5)])
            }
            .buttonStyle(.plain)

            Button {
              m.newChat(child: child.id)
              askAI = true
            } label: {
              HStack(spacing: 12) {
                Text("💬").font(.system(size: 22))
                VStack(alignment: .leading, spacing: 3) {
                  Text("问 AI 老师").font(.system(size: 14, weight: .bold)).foregroundColor(KC.ink)
                  Text("\(child.name)的专属对话：自动读资料库和错题本，给学习建议")
                    .font(.system(size: 12)).foregroundColor(KC.sub)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold))
                  .foregroundColor(KC.sub)
              }
              .frame(maxWidth: .infinity, alignment: .leading)
              .kidCard()
            }
            .buttonStyle(.plain)

            VStack(alignment: .leading, spacing: 6) {
              Text("今天先做点什么？").font(.system(size: 14, weight: .bold)).foregroundColor(KC.ink)
              Text("不会的题回网页版拍给 AI 老师，我会先带你想一想，再一步步讲。练完一组题，星星和错题本都会自己更新。")
                .font(.system(size: 12.5)).foregroundColor(KC.sub)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .kidCard()

            HStack {
              NavigationLink {
                KidsStarsPage(childId: child.id)
              } label: {
                Text("看看这周的星星").font(.system(size: 12.5, weight: .semibold)).foregroundColor(KC.sub)
              }
              Spacer()
            }
            .padding(.top, 2)
          }

          if !error.isEmpty { KidErrorCard(text: error) }
        }
        .padding(20)
        .frame(maxWidth: 720)
        .frame(maxWidth: .infinity)
      }
    }
    .navigationBarHidden(true)
    .task { await load() }
    .fullScreenCover(isPresented: $askAI) {
      ChatPage(onClose: { askAI = false }).environmentObject(m)
    }
  }

  private func kidTile(emoji: String, title: String, note: String, colors: [Color]) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(emoji)
        .font(.system(size: 21))
        .frame(width: 44, height: 44)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white.opacity(0.75)))
      Spacer(minLength: 10)
      Text(title).font(.system(size: 18, weight: .bold)).foregroundColor(KC.ink)
      Text(note).font(.system(size: 11.5)).foregroundColor(Color(red: 0.42, green: 0.357, blue: 0.243))
        .lineLimit(2)
        .multilineTextAlignment(.leading)
        .padding(.top, 2)
    }
    .frame(maxWidth: .infinity, minHeight: 146, alignment: .leading)
    .padding(16)
    .background(
      RoundedRectangle(cornerRadius: 24, style: .continuous)
        .fill(LinearGradient(colors: colors, startPoint: .topLeading, endPoint: .bottomTrailing)))
  }
}

// MARK: - 学习看板

/// 孩子学习看板：这周练了多少、正确率、学科进度、待订正错题和最近练习。
/// 数据全部来自现有接口（/report、/practices、/children），不新增表。
struct KidsDashboardPage: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.presentationMode) private var presentation
  let childId: String

  @State private var child: KidChild?
  @State private var report: KidReport?
  @State private var reportSubject = ""
  @State private var reportSubjects: [String] = []
  @State private var reloadReport = 0
  @State private var practices: [KidPracticeBrief] = []
  @State private var loading = true
  @State private var error = ""

  private var api: KidsAPI { KidsAPI(api: m.api) }

  @MainActor
  func load() async {
    let selected = reportSubject
    let query = studyEncoded(selected)
    loading = true
    error = ""
    report = nil
    practices = []
    let client = api
    do {
      let result: KidReport = try await client.get("/api/children/\(childId)/report?days=7&subject=\(query)")
      guard !Task.isCancelled, selected == reportSubject else { return }
      report = result
      reportSubjects = result.availableSubjects ?? []
      loading = false
    } catch {
      guard !Task.isCancelled, selected == reportSubject else { return }
      self.error = error.localizedDescription
      loading = false
      return
    }

    let recent: KidPracticeList? = try? await client.get("/api/children/\(childId)/practices?subject=\(query)")
    guard !Task.isCancelled, selected == reportSubject else { return }
    practices = recent?.items ?? []

    if child == nil {
      let profiles: KidChildren? = try? await client.get("/api/children")
      guard !Task.isCancelled, selected == reportSubject else { return }
      child = profiles?.items.first { $0.id == childId }
    }
  }

  var body: some View {
    KidBackdrop {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          HStack {
            KidBackButton { presentation.wrappedValue.dismiss() }
            Spacer()
            if let child {
              Text("\(child.name) · \(child.grade ?? "没填年级")")
                .font(.system(size: 11.5, weight: .semibold)).foregroundColor(KC.sub)
                .padding(.horizontal, 12).padding(.vertical, 7)
                .background(Capsule().fill(Color.white))
            }
          }
          Text("学习看板").font(.system(size: 27, weight: .bold)).foregroundColor(KC.ink)
          Text("这 7 天的表现：练了多少、哪里稳、哪里还要加油。")
            .font(.system(size: 12)).foregroundColor(KC.sub)

          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
              reportSubjectButton("")
              ForEach(reportSubjects, id: \.self) { reportSubjectButton($0) }
            }
          }
          .accessibilityLabel("学习看板学科")

          if loading {
            KidLoadingCard(text: "正在整理这周的学习情况…")
          } else if let report {
            if report.hasData == false {
              VStack(spacing: 8) {
                Text("📈").font(.system(size: 30))
                Text("这周还没有学习记录").font(.system(size: 15, weight: .bold)).foregroundColor(KC.ink)
                Text("先去练一组题或者问一次作业，看板就会热闹起来了。")
                  .font(.system(size: 12)).foregroundColor(KC.sub).multilineTextAlignment(.center)
                NavigationLink {
                  KidsPracticeCenterPage(childId: childId)
                } label: {
                  Text("去练一组")
                    .font(.system(size: 13, weight: .semibold)).foregroundColor(KC.ink)
                    .padding(.horizontal, 18).padding(.vertical, 9)
                    .background(Capsule().fill(KC.sun))
                }
                .buttonStyle(.plain)
                .padding(.top, 4)
              }
              .frame(maxWidth: .infinity)
              .padding(.vertical, 30)
              .kidCard()
            } else {
              kpiGrid(report)
              unitSection(report)
              mistakeSection(report)
              adviceSection(report)
              recentSection
            }
          }

          if !error.isEmpty {
            KidErrorCard(text: error)
            Button("重试") { reloadReport += 1 }
              .buttonStyle(.bordered)
          }
        }
        .padding(20)
        .frame(maxWidth: 760)
        .frame(maxWidth: .infinity)
      }
    }
    .navigationBarHidden(true)
    .task(id: [reportSubject, String(reloadReport)]) { await load() }
  }

  private func reportSubjectButton(_ subject: String) -> some View {
    let selected = reportSubject == subject
    return Button {
      reportSubject = subject
    } label: {
      Text(subject.isEmpty ? "整体" : subject)
        .font(.system(size: 14, weight: .semibold))
        .foregroundColor(selected ? KC.ink : KC.sub)
        .padding(.horizontal, 16)
        .frame(minHeight: 44)
        .background(Capsule().fill(selected ? KC.sun : Color.white))
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  @ViewBuilder
  private func kpiGrid(_ report: KidReport) -> some View {
    let kpis = report.kpis
    LazyVGrid(columns: [GridItem(.flexible(), spacing: 11), GridItem(.flexible(), spacing: 11)], spacing: 11) {
      kpiCard(icon: "✏️", value: "\(kpis?.practices ?? 0) 组", label: "这周练习", tone: KC.skySoft)
      kpiCard(icon: "🎯", value: "\(kpis?.practiceAccuracy ?? 0)%", label: "练习正确率", tone: KC.mintSoft)
      kpiCard(icon: "📖", value: "\(kpis?.tutorSessions ?? 0) 次", label: "讲题", tone: KC.sunSoft)
      kpiCard(icon: "📕", value: "\(kpis?.mistakesOpen ?? 0) 道", label: "待订正错题", tone: KC.dangerSoft)
    }
  }

  private func kpiCard(icon: String, value: String, label: String, tone: Color) -> some View {
    HStack(spacing: 10) {
      Text(icon).font(.system(size: 19))
        .frame(width: 38, height: 38)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(tone))
      VStack(alignment: .leading, spacing: 1) {
        Text(value).font(.system(size: 18, weight: .bold)).foregroundColor(KC.ink)
        Text(label).font(.system(size: 10.5)).foregroundColor(KC.sub)
      }
      Spacer(minLength: 0)
    }
    .padding(12)
    .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color.white))
  }

  @ViewBuilder
  private func unitSection(_ report: KidReport) -> some View {
    let units = report.units ?? []
    if !units.isEmpty {
      KidSectionTitle(text: "学科进度", note: "按单元掌握度")
      VStack(spacing: 13) {
        ForEach(units) { unit in
          VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
              Text(unit.subject).font(.system(size: 14, weight: .bold)).foregroundColor(KC.ink)
              Spacer()
              Text("掌握 \(unit.mastered ?? 0)/\(unit.total ?? 0) 课")
                .font(.system(size: 10.5)).foregroundColor(KC.sub)
            }
            GeometryReader { proxy in
              ZStack(alignment: .leading) {
                Capsule().fill(KC.sunSoft)
                Capsule().fill(KC.sun)
                  .frame(width: proxy.size.width * CGFloat(min(max(unit.avgMastery ?? 0, 0), 100)) / 100)
              }
            }
            .frame(height: 7)
            if let current = unit.current, let name = current.name, !name.isEmpty {
              Text("在学：\(name) · 平均掌握度 \(unit.avgMastery ?? 0)%")
                .font(.system(size: 10.5)).foregroundColor(KC.sub)
            } else {
              Text("平均掌握度 \(unit.avgMastery ?? 0)%")
                .font(.system(size: 10.5)).foregroundColor(KC.sub)
            }
          }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .kidCard()
    }
  }

  @ViewBuilder
  private func mistakeSection(_ report: KidReport) -> some View {
    let open = report.kpis?.mistakesOpen ?? 0
    NavigationLink {
      KidsMistakesPage(childId: childId, childName: child?.name ?? "")
    } label: {
      HStack(spacing: 12) {
        Text("📕").font(.system(size: 20))
          .frame(width: 40, height: 40)
          .background(RoundedRectangle(cornerRadius: 13, style: .continuous).fill(KC.dangerSoft))
        VStack(alignment: .leading, spacing: 2) {
          Text(open > 0 ? "还有 \(open) 道错题没订正" : "错题都订正完了")
            .font(.system(size: 14, weight: .bold)).foregroundColor(KC.ink)
          Text(open > 0 ? "点进去就能重做一遍" : "真棒，继续保持")
            .font(.system(size: 10.5)).foregroundColor(KC.sub)
        }
        Spacer()
        Image(systemName: "chevron.right")
          .font(.system(size: 12, weight: .bold)).foregroundColor(KC.line)
      }
      .padding(14)
      .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color.white))
    }
    .buttonStyle(.plain)
  }

  @ViewBuilder
  private func adviceSection(_ report: KidReport) -> some View {
    let advice = report.advice ?? []
    if !advice.isEmpty {
      KidSectionTitle(text: "小建议")
      VStack(alignment: .leading, spacing: 8) {
        ForEach(Array(advice.enumerated()), id: \.offset) { _, line in
          HStack(alignment: .top, spacing: 7) {
            Text("💡").font(.system(size: 13))
            Text(line).font(.system(size: 12)).foregroundColor(KC.ink)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .kidCard()
    }
  }

  @ViewBuilder
  private var recentSection: some View {
    if !practices.isEmpty {
      KidSectionTitle(text: "最近练习", note: "继续做完或再做一组")
      VStack(spacing: 0) {
        ForEach(Array(practices.prefix(3).enumerated()), id: \.offset) { index, item in
          NavigationLink {
            KidsPracticePage(childId: childId, practiceId: item.id, titleHint: item.title)
          } label: {
            HStack(spacing: 10) {
              VStack(alignment: .leading, spacing: 3) {
                Text(item.title ?? "\(item.subject ?? "")练习")
                  .font(.system(size: 13.5, weight: .semibold)).foregroundColor(KC.ink)
                Text(
                  "\(item.subject ?? "") · 共 \(item.total ?? 0) 题 · 对 \(item.correct ?? 0)"
                    + ((item.finished ?? false) ? "" : " · 没做完"))
                  .font(.system(size: 10.5)).foregroundColor(KC.sub)
              }
              Spacer()
              Text(kidDateShort(item.createdAt))
                .font(.system(size: 10.5, weight: .medium)).foregroundColor(KC.sub)
            }
            .padding(.vertical, 11)
          }
          .buttonStyle(.plain)
          if index < min(practices.count, 3) - 1 { Divider().background(KC.line) }
        }
      }
      .padding(.horizontal, 16)
      .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color.white))
    }
  }
}

// MARK: - 我的星星

struct KidsStarsPage: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.presentationMode) private var presentation
  let childId: String

  @State private var data: KidStars?
  @State private var error = ""
  @State private var toast = ""
  @State private var picking: KidStarReward?
  @State private var note = ""
  @State private var busy = false
  @State private var redeemError = ""

  private var api: KidsAPI { KidsAPI(api: m.api) }

  var body: some View {
    KidBackdrop {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          HStack {
            KidBackButton { presentation.wrappedValue.dismiss() }
            Spacer()
          }
          Text("我的星星").font(.system(size: 27, weight: .bold)).foregroundColor(KC.ink)

          if let data {
            HStack(spacing: 14) {
              Text("⭐️").font(.system(size: 44))
              VStack(alignment: .leading, spacing: 2) {
                Text("\(data.available) 颗可以花").font(.system(size: 28, weight: .bold)).foregroundColor(KC.ink)
                Text("一共攒了 \(data.total) 颗，已经用掉 \(data.spent) 颗；练习答对、听写写对都会继续攒")
                  .font(.system(size: 11.5)).foregroundColor(KC.sub)
              }
              Spacer()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .kidCard(padding: 20)

            HStack(spacing: 13) {
              starStat(title: "本周得到", value: "\(data.week)", color: KC.sun)
              starStat(title: "等家长兑现", value: "\(data.pendingCount)", color: KC.sky)
              starStat(title: "本周复习错题", value: "\(data.resolvedMistakes)", color: KC.mint)
            }

            KidSectionTitle(text: "星星小铺", note: "想好换什么再点")
            let locked = data.pendingCount >= data.maxPending
            if locked {
              Text("已经有 \(data.pendingCount) 个奖励在等家长兑现，先等一等，兑现完再来换。")
                .font(.system(size: 12.5))
                .foregroundColor(Color(red: 0.545, green: 0.353, blue: 0.129))
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(14)
                .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(KC.sunSoft))
            }
            VStack(spacing: 10) {
              ForEach(data.rewards) { reward in
                rewardRow(reward, data: data, locked: locked)
              }
            }
            Text("换好后家长会在网页版「学习报告」里看到，兑现或退回都会写进下面的兑换记录。")
              .font(.system(size: 11)).foregroundColor(KC.sub)

            if !data.redemptions.isEmpty {
              KidSectionTitle(text: "我的兑换", note: "最新 \(min(data.redemptions.count, 12)) 条")
              VStack(spacing: 0) {
                ForEach(Array(data.redemptions.enumerated()), id: \.element.id) { index, item in
                  redemptionRow(item)
                  if index < data.redemptions.count - 1 {
                    Divider().background(KC.line)
                  }
                }
              }
              .padding(.horizontal, 16)
              .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color.white))
            } else {
              Text("还没兑换过。攒够 20 颗星，就能换一张睡前故事券。")
                .font(.system(size: 13)).foregroundColor(KC.sub)
                .frame(maxWidth: .infinity, alignment: .leading)
                .kidCard()
            }

            KidSectionTitle(text: "最近做的事", note: "练习、听写、讲题都会记")
            if data.activities.isEmpty {
              Text("还没有记录，先去练一组题吧。")
                .font(.system(size: 13)).foregroundColor(KC.sub)
                .frame(maxWidth: .infinity, alignment: .leading)
                .kidCard()
            } else {
              VStack(spacing: 0) {
                ForEach(Array(data.activities.prefix(30).enumerated()), id: \.offset) { index, item in
                  HStack(spacing: 10) {
                    Text(starEmoji(item.type))
                      .font(.system(size: 18))
                    VStack(alignment: .leading, spacing: 2) {
                      Text(item.title ?? "学习记录")
                        .font(.system(size: 13.5, weight: .medium)).foregroundColor(KC.ink)
                      Text(kidDateShort(item.at))
                        .font(.system(size: 10.5)).foregroundColor(KC.sub)
                    }
                    Spacer()
                    if let count = item.count, count > 0 {
                      Text("+\(count) ⭐").font(.system(size: 12, weight: .bold)).foregroundColor(KC.ink)
                    }
                  }
                  .padding(.vertical, 11)
                  if index < min(data.activities.count, 30) - 1 {
                    Divider().background(KC.line)
                  }
                }
              }
              .padding(.horizontal, 16)
              .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color.white))
            }
          } else if error.isEmpty {
            KidLoadingCard(text: "正在数星星…")
          } else {
            KidErrorCard(text: error)
          }
        }
        .padding(20)
        .frame(maxWidth: 680)
        .frame(maxWidth: .infinity)
      }
    }
    .navigationBarHidden(true)
    .task { await load() }
    .sheet(item: $picking, onDismiss: {
      note = ""
      redeemError = ""
    }) { reward in
      redeemSheet(reward)
    }
    .kidToast($toast)
  }

  func load() async {
    do {
      data = try await api.get("/api/children/\(childId)/stars")
    } catch {
      self.error = error.localizedDescription
    }
  }

  private func rewardRow(_ reward: KidStarReward, data: KidStars, locked: Bool) -> some View {
    let usable = reward.affordable && !locked
    return HStack(spacing: 12) {
      Text(reward.icon)
        .font(.system(size: 25))
        .frame(width: 48, height: 48)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(KC.cream))
      VStack(alignment: .leading, spacing: 3) {
        Text(reward.title).font(.system(size: 15, weight: .bold)).foregroundColor(KC.ink)
        Text(reward.desc)
          .font(.system(size: 11.5)).foregroundColor(KC.sub)
          .lineLimit(2)
          .fixedSize(horizontal: false, vertical: true)
        Text("\(reward.cost) 颗星")
          .font(.system(size: 12, weight: .bold))
          .foregroundColor(Color(red: 0.69, green: 0.49, blue: 0.07))
      }
      Spacer(minLength: 6)
      Button {
        note = ""
        redeemError = ""
        picking = reward
      } label: {
        Text(locked ? "等兑现" : (reward.affordable ? "兑换" : "还差 \(max(0, reward.cost - data.available)) 颗"))
          .font(.system(size: 12.5, weight: .bold))
          .foregroundColor(usable ? Color(red: 0.478, green: 0.337, blue: 0.012) : KC.sub)
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(Capsule().fill(usable ? KC.sun : KC.line.opacity(0.55)))
      }
      .buttonStyle(.plain)
      .disabled(!usable)
    }
    .padding(14)
    .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color.white))
    .shadow(color: Color(red: 0.2, green: 0.17, blue: 0.12).opacity(0.05), radius: 8, y: 4)
  }

  private func redemptionRow(_ item: KidRedemption) -> some View {
    HStack(spacing: 10) {
      Text(redemptionEmoji(item.status)).font(.system(size: 18))
      VStack(alignment: .leading, spacing: 2) {
        Text(item.note.isEmpty ? item.title : "\(item.title)：\(item.note)")
          .font(.system(size: 13.5, weight: .medium)).foregroundColor(KC.ink)
          .lineLimit(2)
        Text("\(redemptionLabel(item.status)) · \(kidDateShort(item.createdAt))")
          .font(.system(size: 10.5)).foregroundColor(KC.sub)
      }
      Spacer()
      Text(item.status == "rejected" ? "已退回" : "−\(item.cost)")
        .font(.system(size: 12, weight: .bold))
        .foregroundColor(item.status == "rejected" ? KC.mint : Color(red: 0.69, green: 0.49, blue: 0.07))
    }
    .padding(.vertical, 11)
  }

  private func redeemSheet(_ reward: KidStarReward) -> some View {
    let available = data?.available ?? 0
    let invalid = busy || (reward.key == "wish" && note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    return KidBackdrop {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          HStack {
            Text("兑换「\(reward.title)」").font(.system(size: 22, weight: .bold)).foregroundColor(KC.ink)
            Spacer()
            KidMenuButton(title: "取消") { picking = nil }
          }

          HStack(spacing: 12) {
            Text(reward.icon).font(.system(size: 30))
            VStack(alignment: .leading, spacing: 3) {
              Text(reward.title).font(.system(size: 16, weight: .bold)).foregroundColor(KC.ink)
              Text(reward.desc).font(.system(size: 12)).foregroundColor(KC.sub)
            }
            Spacer()
          }
          .padding(14)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(KC.sunSoft))

          Text("现在有 \(available) 颗星星，兑换后还剩 \(available - reward.cost) 颗")
            .font(.system(size: 12.5, weight: .bold))
            .foregroundColor(Color(red: 0.69, green: 0.49, blue: 0.07))

          VStack(alignment: .leading, spacing: 8) {
            KidSectionTitle(text: reward.key == "wish" ? "写下你的心愿（必填）" : "想对家长说的一句话（可不填）")
            TextField(
              reward.key == "wish" ? "比如：周末去公园野餐" : "比如：今晚想听恐龙的故事",
              text: $note
            )
            .font(.system(size: 15))
            .padding(14)
            .background(RoundedRectangle(cornerRadius: 15, style: .continuous).fill(Color.white))
            .overlay(
              RoundedRectangle(cornerRadius: 15, style: .continuous).stroke(KC.line, lineWidth: 1.4))
            .onChange(of: note) { value in
              if value.count > 60 { note = String(value.prefix(60)) }
            }
          }

          if !redeemError.isEmpty { KidErrorCard(text: redeemError) }

          Button {
            Task { await redeem(reward) }
          } label: {
            Text(busy ? "兑换中…" : "用 \(reward.cost) 颗星兑换")
          }
          .buttonStyle(KidPrimaryButtonStyle(disabled: invalid))
          .disabled(invalid)

          Text("兑换后星星先扣掉；家长退回的话，星星会自动还给你。")
            .font(.system(size: 11.5)).foregroundColor(KC.sub)
        }
        .padding(22)
        .frame(maxWidth: 640)
        .frame(maxWidth: .infinity)
      }
    }
    .preferredColorScheme(.light)
  }

  func redeem(_ reward: KidStarReward) async {
    let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
    if reward.key == "wish" && trimmed.isEmpty {
      redeemError = "心愿卡要写一句心愿再兑换"
      return
    }
    busy = true
    redeemError = ""
    do {
      let body: [String: Any] = ["rewardKey": reward.key, "note": trimmed]
      let next: KidStars = try await api.send("/api/children/\(childId)/stars/redeem", body: body)
      data = next
      picking = nil
      note = ""
      toast = "兑换好啦，星星先扣掉，等家长兑现"
    } catch {
      redeemError = error.localizedDescription
    }
    busy = false
  }

  private func starStat(title: String, value: String, color: Color) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(value).font(.system(size: 24, weight: .bold)).foregroundColor(KC.ink)
      Text(title).font(.system(size: 11.5)).foregroundColor(KC.sub)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(14)
    .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(color.opacity(0.22)))
  }

  private func redemptionEmoji(_ status: String) -> String {
    switch status {
    case "done": return "✅"
    case "rejected": return "↩️"
    default: return "⏳"
    }
  }

  private func redemptionLabel(_ status: String) -> String {
    switch status {
    case "done": return "家长已兑现"
    case "rejected": return "家长退回了星星"
    default: return "等家长兑现"
    }
  }

  private func starEmoji(_ type: String?) -> String {
    switch type {
    case "practice": return "✏️"
    case "dictation": return "🎧"
    case "tutor": return "💡"
    case "mistake": return "📕"
    default: return "⭐️"
    }
  }
}

// MARK: - 错题本（简版）

struct KidsMistakesPage: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.presentationMode) private var presentation
  let childId: String
  let childName: String

  @State private var book: KidMistakeBook?
  @State private var error = ""
  @State private var toast = ""
  @State private var busy = false
  @State private var making = false
  @State private var practiceGo = false
  @State private var madePractice: KidPractice?

  private var api: KidsAPI { KidsAPI(api: m.api) }

  func load() async {
    do {
      book = try await api.get("/api/children/\(childId)/mistakes")
    } catch {
      self.error = error.localizedDescription
    }
  }

  func toggle(_ item: KidMistake) {
    Task {
      do {
        let _: KidOk = try await api.send(
          "/api/children/\(childId)/mistakes/\(item.id)", method: "PATCH",
          body: ["resolved": !(item.resolved ?? false)])
        toast = item.resolved == true ? "又放回待订正" : "订正好了"
        await load()
      } catch {
        self.error = error.localizedDescription
      }
    }
  }

  func practiceFromMistakes(_ item: KidMistake? = nil) async {
    guard !making else { return }
    making = true
    error = ""
    do {
      var body: [String: Any] = ["scope": "mistake", "count": item == nil ? 5 : 1]
      if let item {
        body["mistakeIds"] = [item.id]
        if let subject = item.subject, !subject.isEmpty { body["subject"] = subject }
      }
      let practice: KidPractice = try await api.send(
        "/api/children/\(childId)/practices/generate", body: body)
      madePractice = practice
      practiceGo = true
    } catch {
      self.error = error.localizedDescription
    }
    making = false
  }

  var body: some View {
    KidBackdrop {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          HStack {
            KidBackButton { presentation.wrappedValue.dismiss() }
            Spacer()
          }
          Text("错题练习").font(.system(size: 27, weight: .bold)).foregroundColor(KC.ink)
          Text("\(childName)的错题本。每道错题连续答对两次后自动订正。")
            .font(.system(size: 12)).foregroundColor(KC.sub)

          if let book {
            HStack(spacing: 13) {
              mistakeStat(value: "\(book.stats.unresolved)", title: "待订正", color: KC.pink)
              mistakeStat(value: "\(book.stats.mastered)", title: "已订正", color: KC.mint)
              mistakeStat(value: "\(book.stats.total)", title: "总共", color: KC.sky)
            }

            if book.items.isEmpty {
              Text("错题本还是空的。练习答错的题会自动记进来，网页版也能手动补题。")
                .font(.system(size: 13)).foregroundColor(KC.sub)
                .frame(maxWidth: .infinity, alignment: .leading)
                .kidCard()
            } else {
              Button {
                Task { await practiceFromMistakes() }
              } label: {
                Text(making ? "正在出题…" : "用错题出一组练习（5 题）")
              }
              .buttonStyle(KidPrimaryButtonStyle(disabled: making || book.stats.unresolved == 0))
              .disabled(making || book.stats.unresolved == 0)
              if book.stats.unresolved == 0 {
                Text("现在没有待订正的错题；下面的旧题可以点「放回待订正」再练。")
                  .font(.system(size: 11.5)).foregroundColor(KC.sub)
              }

              ForEach(book.groups) { group in
                KidSectionTitle(
                  text: group.knowledge.isEmpty ? "没写知识点" : group.knowledge,
                  note: "\(group.count) 道 · \(group.unresolved) 道没订正")
                VStack(spacing: 0) {
                  ForEach(Array(group.items.enumerated()), id: \.offset) { index, item in
                    mistakeRow(item)
                    if index < group.items.count - 1 {
                      Divider().background(KC.line)
                    }
                  }
                }
                .padding(.horizontal, 16)
                .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color.white))
              }
            }
          } else if error.isEmpty {
            KidLoadingCard(text: "正在翻错题本…")
          }

          if !error.isEmpty { KidErrorCard(text: error) }
        }
        .padding(20)
        .frame(maxWidth: 760)
        .frame(maxWidth: .infinity)
      }
    }
    .navigationBarHidden(true)
    .task(id: practiceGo) { if !practiceGo { await load() } }
    .background(
      NavigationLink(
        isActive: $practiceGo,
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
  }

  private func mistakeRow(_ item: KidMistake) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .top, spacing: 8) {
        Text(item.question)
          .font(.system(size: 14, weight: .medium))
          .foregroundColor((item.resolved ?? false) ? KC.sub : KC.ink)
          .fixedSize(horizontal: false, vertical: true)
        Spacer()
        Button {
          toggle(item)
        } label: {
          Image(systemName: (item.resolved ?? false) ? "checkmark.circle.fill" : "circle")
            .font(.system(size: 20))
            .foregroundColor((item.resolved ?? false) ? KC.mint : KC.line)
        }
        .buttonStyle(.plain)
      }
      if item.resolved != true {
        HStack {
          Text("已连续答对 \(item.correctionCorrect ?? 0)/\(item.correctionTarget ?? 2) 次")
            .font(.system(size: 11)).foregroundColor(KC.sub)
          Spacer()
          Button("练这道") { Task { await practiceFromMistakes(item) } }
            .buttonStyle(.borderless).disabled(making)
        }
      }
      if let reason = item.reason, !reason.isEmpty {
        Text("错因：\(reason)").font(.system(size: 11.5)).foregroundColor(KC.sub)
      }
      HStack(spacing: 8) {
        if let unit = item.unitName, !unit.isEmpty {
          mistakeTag(unit)
        }
        if let subject = item.subject, !subject.isEmpty {
          mistakeTag(subject)
        }
        Spacer()
        Text(kidDateShort(item.createdAt)).font(.system(size: 10.5)).foregroundColor(KC.sub)
      }
    }
    .padding(.vertical, 11)
    .opacity((item.resolved ?? false) ? 0.66 : 1)
  }

  private func mistakeTag(_ text: String) -> some View {
    Text(text)
      .font(.system(size: 10, weight: .medium))
      .foregroundColor(KC.sub)
      .padding(.horizontal, 7).padding(.vertical, 3)
      .background(Capsule().fill(KC.cream))
  }

  private func mistakeStat(value: String, title: String, color: Color) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(value).font(.system(size: 23, weight: .bold)).foregroundColor(KC.ink)
      Text(title).font(.system(size: 11)).foregroundColor(KC.sub)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(14)
    .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(color.opacity(0.22)))
  }
}

// MARK: - 手机「知识库」里的孩子资料库（只读）

/// 资料库的向量状态（与 Web 家长端同一份）
struct KidEmbedStatus: Decodable {
  let canEmbed: Bool?
  let totalChunks: Int?
  let embeddedChunks: Int?
  let staleDocs: Int?
}

struct KidLibrarySubject: Decodable, Identifiable {
  var id: String { subject }
  let subject: String
  let kbId: String?
  let count: Int?
  let readyCount: Int?
  let citableCount: Int?
  let unitCount: Int?
  let unitsDone: Int?
  let currentUnit: String?
  let unresolvedMistakes: Int?
  let practiceCount: Int?
  let embed: KidEmbedStatus?
}

struct KidMaterial: Decodable, Identifiable {
  let id: String
  let kbId: String?
  let subject: String?
  let title: String?
  let sourceType: String?
  let sourceName: String?
  let charCount: Int?
  let chunkCount: Int?
  let status: String?
  let error: String?
  let materialType: String?
  let allowCitation: Bool?
  let mediaKind: String?
  let note: String?
  let unitId: String?
  let unitName: String?
  let createdAt: String?

  var titleText: String {
    let text = (title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    return text.isEmpty ? "未命名材料" : text
  }
  var isReady: Bool { status == "ready" }
  var isFailed: Bool { status == "failed" }
  var isBusy: Bool { status == "pending" || status == "indexing" }
  var isVideo: Bool { mediaKind == "video" }
  var isAudio: Bool { mediaKind == "audio" }
  var isMedia: Bool { isVideo || isAudio }
  var typeLabel: String {
    let text = (materialType ?? "").trimmingCharacters(in: .whitespaces)
    return text.isEmpty ? "资料" : text
  }
  var statusText: String {
    switch status {
    case "pending": return "排队中"
    case "indexing": return "解析中"
    case "ready": return "已就绪"
    case "failed": return "失败"
    default: return (status ?? "").isEmpty ? "未知" : status!
    }
  }
  var statusColor: Color {
    if isReady { return KC.mint }
    if isFailed { return KC.danger }
    return Color(red: 0.71, green: 0.47, blue: 0.05)
  }
  var icon: String {
    if isAudio { return "🎧" }
    if isVideo { return "🎬" }
    if materialType == "答案" { return "🔑" }
    if sourceType == "image" || sourceType == "image-reviewed" { return "🖼️" }
    if sourceType == "text" { return "📝" }
    return "📄"
  }
  var sourceLine: String {
    if isAudio { return "音频 · 只存放和播放，不参与检索" }
    if isVideo { return "视频 · 只存放和播放，不参与检索" }
    var line = "\(charCount ?? 0) 字 · \(chunkCount ?? 0) 段"
    let source = (sourceName ?? "").trimmingCharacters(in: .whitespaces)
    if !source.isEmpty { line += " · 来源：\(source)" }
    return line
  }
}

struct KidLibrary: Decodable {
  let child: KidChild
  let subjects: [KidLibrarySubject]
  let embed: KidEmbedStatus?
  let materials: [KidMaterial]
}

func kidClock(_ seconds: Double) -> String {
  guard seconds.isFinite, seconds >= 0 else { return "0:00" }
  let total = Int(seconds.rounded())
  return String(format: "%d:%02d", total / 60, total % 60)
}

struct KidsLibraryPage: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.presentationMode) private var presentation
  let child: KidChild

  @State private var data: KidLibrary?
  @State private var loading = true
  @State private var error = ""
  @State private var tab = "all"
  @State private var playingID = ""
  @StateObject private var playback = VideoPlayback()

  private var api: KidsAPI { KidsAPI(api: m.api) }
  private var subjects: [KidLibrarySubject] { data?.subjects ?? [] }
  private var materials: [KidMaterial] {
    guard let data else { return [] }
    return tab == "all" ? data.materials : data.materials.filter { ($0.subject ?? "") == tab }
  }
  private var busyCount: Int { data?.materials.filter { $0.isBusy }.count ?? 0 }
  private var currentEmbed: KidEmbedStatus? {
    if tab == "all" { return data?.embed }
    return subjects.first { $0.subject == tab }?.embed ?? data?.embed
  }

  func load(silent: Bool = false) async {
    if !silent {
      loading = data == nil
      error = ""
    }
    do {
      let next: KidLibrary = try await api.get("/api/children/\(child.id)/library")
      data = next
      if tab != "all" && !next.subjects.contains(where: { $0.subject == tab }) { tab = "all" }
    } catch {
      if !silent { self.error = error.localizedDescription }
    }
    loading = false
  }

  /// 有排队中/解析中的材料时每 3 秒拉一次，全部就绪自动停
  func pollWhileBusy() async {
    while !Task.isCancelled && busyCount > 0 {
      try? await Task.sleep(nanoseconds: 3_000_000_000)
      if Task.isCancelled { return }
      await load(silent: true)
    }
  }

  func stopPlayback() {
    playingID = ""
    playback.stop()
  }

  func toggleMedia(_ item: KidMaterial) {
    guard item.isReady else { return }
    if playingID == item.id {
      playback.toggle()
      return
    }
    playingID = item.id
    playback.load(m.api.mediaURL("/api/documents/\(item.id)/file"), id: item.id)
  }

  var body: some View {
    KidBackdrop {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          HStack(spacing: 10) {
            KidBackButton { presentation.wrappedValue.dismiss() }
            Spacer()
            KidMenuButton(title: "刷新") { Task { await load() } }
          }

          HStack(spacing: 12) {
            KidAvatar(name: child.name, avatar: child.avatar, color: child.color, size: 52)
            VStack(alignment: .leading, spacing: 3) {
              Text("\(child.name)的资料库")
                .font(.system(size: 21, weight: .bold)).foregroundColor(KC.ink)
              Text(
                (child.grade ?? "").isEmpty
                  ? "与电脑 Web 同一份" : "\(child.grade ?? "") · 与电脑 Web 同一份"
              )
              .font(.system(size: 12)).foregroundColor(KC.sub)
            }
            Spacer()
          }

          if loading && data == nil {
            KidLoadingCard(text: "正在同步\(child.name)的资料库…")
          } else {
            tabsRow
            if let embed = currentEmbed { embedBar(embed) }
            Text("🔒 手机上只读：能看清单、看正文、听音频、看视频；上传、删除、引用开关、重建向量在电脑 Web 端。")
              .font(.system(size: 11.5)).foregroundColor(KC.sub)
              .frame(maxWidth: .infinity, alignment: .leading)

            if !error.isEmpty && materials.isEmpty {
              VStack(spacing: 12) {
                KidErrorCard(text: error)
                Button("再试一次") { Task { await load() } }
                  .buttonStyle(KidGhostButtonStyle())
              }
            }
            if materials.isEmpty {
              Text(
                tab == "all"
                  ? "这个孩子的资料库还没有材料。到电脑 Web 家长端的资料库里上传，手机刷新就能看到。"
                  : "这个学科还没有材料。到电脑 Web 家长端的资料库里上传，手机刷新就能看到。"
              )
              .font(.system(size: 13)).foregroundColor(KC.sub)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(16)
              .background(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                  .fill(Color.white.opacity(0.7)))
            } else {
              VStack(spacing: 11) {
                ForEach(materials) { item in materialCard(item) }
              }
            }
            if !error.isEmpty && !materials.isEmpty { KidErrorCard(text: error) }
          }
        }
        .padding(20)
        .frame(maxWidth: 760)
        .frame(maxWidth: .infinity)
      }
    }
    .navigationBarHidden(true)
    .onDisappear { stopPlayback() }
    .task { await load() }
    .task(id: busyCount) { await pollWhileBusy() }
  }

  private var tabsRow: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 8) {
        tabChip("all", title: "全部", count: data?.materials.count ?? 0)
        ForEach(subjects) { item in
          tabChip(item.subject, title: item.subject, count: item.count ?? 0)
        }
      }
      .padding(.vertical, 2)
    }
  }

  private func tabChip(_ key: String, title: String, count: Int) -> some View {
    let on = tab == key
    return Button {
      tab = key
      stopPlayback()
    } label: {
      HStack(spacing: 5) {
        Text(title).font(.system(size: 13, weight: .semibold))
        Text("\(count)").font(.system(size: 11, weight: .semibold)).opacity(0.7)
      }
      .foregroundColor(on ? .white : KC.sub)
      .padding(.horizontal, 12)
      .padding(.vertical, 7)
      .background(Capsule().fill(on ? KC.ink : Color.white))
    }
    .buttonStyle(.plain)
  }

  private func embedBar(_ embed: KidEmbedStatus) -> some View {
    let total = embed.totalChunks ?? 0
    let done = embed.embeddedChunks ?? 0
    let stale = embed.staleDocs ?? 0
    let text: String
    if embed.canEmbed == false {
      text = "向量检索未启用：出题和讲题会按关键词找资料；配置请在电脑 Web 家长端。"
    } else if stale > 0 {
      text = "有 \(stale) 份材料还没生成向量，到 Web 家长端重建后才能按语义检索。"
    } else if total == 0 {
      text = "还没有生成向量：材料解析完成后会自动补。"
    } else {
      text = "向量已就绪：\(done)/\(total) 段。"
    }
    return Text(text)
      .font(.system(size: 11.5)).foregroundColor(KC.sub)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(11)
      .background(
        RoundedRectangle(cornerRadius: 13, style: .continuous).fill(Color.white.opacity(0.65)))
  }

  @ViewBuilder
  private func materialCard(_ item: KidMaterial) -> some View {
    let body = VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .top, spacing: 10) {
        Text(item.icon)
          .font(.system(size: 22))
          .frame(width: 40, height: 40)
          .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous).fill(KC.cream))
        VStack(alignment: .leading, spacing: 4) {
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(item.titleText)
              .font(.system(size: 14.5, weight: .semibold)).foregroundColor(KC.ink)
              .lineLimit(2)
            Spacer(minLength: 4)
            statusPill(item)
          }
          Text(subLine(item)).font(.system(size: 11)).foregroundColor(KC.sub)
          Text(item.sourceLine).font(.system(size: 11)).foregroundColor(KC.sub)
        }
      }
      if let note = item.note, !note.trimmingCharacters(in: .whitespaces).isEmpty {
        Text("备注：\(note)").font(.system(size: 11)).foregroundColor(KC.sub)
      }
      if item.isFailed {
        Text(
          (item.error ?? "").isEmpty
            ? "解析失败。重新上传或重建请在电脑 Web 家长端操作。" : (item.error ?? "")
        )
        .font(.system(size: 11.5)).foregroundColor(KC.danger)
      }
      if item.isBusy { busyLine(item) }
      if item.isReady && item.isMedia { mediaControls(item) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(13)
    .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color.white))
    .opacity(item.isFailed ? 0.82 : 1)

    if item.isReady && !item.isMedia {
      NavigationLink {
        KidsMaterialPage(material: item, childName: child.name)
      } label: {
        body
      }
      .buttonStyle(.plain)
    } else {
      body
    }
  }

  private func statusPill(_ item: KidMaterial) -> some View {
    Text(item.statusText)
      .font(.system(size: 10, weight: .semibold))
      .foregroundColor(item.statusColor)
      .padding(.horizontal, 7).padding(.vertical, 3)
      .background(Capsule().fill(item.statusColor.opacity(0.14)))
  }

  private func subLine(_ item: KidMaterial) -> String {
    var parts = [item.typeLabel]
    let subject = (item.subject ?? "").trimmingCharacters(in: .whitespaces)
    if !subject.isEmpty { parts.append(subject) }
    let unit = (item.unitName ?? "").trimmingCharacters(in: .whitespaces)
    if !unit.isEmpty { parts.append(unit) }
    if !item.isMedia { parts.append(item.allowCitation == true ? "允许引用" : "不引用") }
    return parts.joined(separator: " · ")
  }

  private func busyLine(_ item: KidMaterial) -> some View {
    HStack(spacing: 7) {
      ProgressView().scaleEffect(0.7)
      Text(
        item.status == "pending" ? "正在排队解析，完成后自动出来，不用刷新。" : "正在解析，完成后自动出来，不用刷新。"
      )
      .font(.system(size: 11)).foregroundColor(KC.sub)
    }
  }

  @ViewBuilder
  private func mediaControls(_ item: KidMaterial) -> some View {
    let on = playingID == item.id
    VStack(alignment: .leading, spacing: 8) {
      if on && item.isVideo {
        VideoSurface(player: playback.av, gravity: .resizeAspect)
          .frame(height: 180)
          .frame(maxWidth: .infinity)
          .background(Color.black.opacity(0.85))
          .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
          .onTapGesture { playback.toggle() }
      }
      HStack(spacing: 10) {
        Button {
          toggleMedia(item)
        } label: {
          Image(systemName: on && playback.playing ? "pause.fill" : "play.fill")
            .font(.system(size: 13, weight: .bold))
            .foregroundColor(.white)
            .frame(width: 34, height: 34)
            .background(Circle().fill(KC.ink))
        }
        .buttonStyle(.plain)
        VStack(alignment: .leading, spacing: 4) {
          if on {
            GeometryReader { proxy in
              ZStack(alignment: .leading) {
                Capsule().fill(KC.line)
                Capsule().fill(KC.mint)
                  .frame(width: proxy.size.width * mediaFraction)
              }
            }
            .frame(height: 4)
            Text("\(kidClock(playback.seconds)) / \(kidClock(playback.total))")
              .font(.system(size: 10.5)).foregroundColor(KC.sub)
          } else {
            Text(item.isAudio ? "点播放听这一段音频" : "点播放看视频")
              .font(.system(size: 11.5)).foregroundColor(KC.sub)
          }
        }
        Spacer()
        if on && playback.failed {
          Text("播放失败").font(.system(size: 10.5)).foregroundColor(KC.danger)
        }
      }
    }
    .padding(.top, 2)
  }

  private var mediaFraction: CGFloat {
    let total = playback.total
    guard total > 0, playback.seconds.isFinite else { return 0 }
    return CGFloat(min(1, max(0, playback.seconds / total)))
  }
}

/// 材料正文：只读预览（原文件仍以 Web 家长端为准）
struct KidsMaterialPage: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.presentationMode) private var presentation
  let material: KidMaterial
  let childName: String

  @State private var content = ""
  @State private var loading = true
  @State private var error = ""

  var body: some View {
    KidBackdrop {
      ScrollView {
        VStack(alignment: .leading, spacing: 13) {
          HStack {
            KidBackButton { presentation.wrappedValue.dismiss() }
            Spacer()
          }
          VStack(alignment: .leading, spacing: 5) {
            Text(material.titleText)
              .font(.system(size: 20, weight: .bold)).foregroundColor(KC.ink)
            Text("\(childName) · \(material.typeLabel)\(subjectSuffix)")
              .font(.system(size: 12)).foregroundColor(KC.sub)
          }
          HStack(spacing: 6) {
            metaTag(material.statusText, color: material.statusColor)
            if material.allowCitation == true {
              metaTag("允许引用", color: KC.mint)
            } else {
              metaTag("不引用", color: KC.sub)
            }
            if let unit = material.unitName, !unit.isEmpty {
              metaTag(unit, color: KC.sun)
            }
          }

          if loading {
            KidLoadingCard(text: "正在取正文…")
          } else if !error.isEmpty {
            VStack(spacing: 12) {
              KidErrorCard(text: error)
              Button("再试一次") { Task { await load() } }
                .buttonStyle(KidGhostButtonStyle())
            }
          } else if content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            KidNotice(text: "这份材料还没有可显示的正文。原文件请到电脑 Web 家长端查看。")
          } else {
            Text(displayText)
              .font(.system(size: 14.5))
              .foregroundColor(KC.ink)
              .lineSpacing(4)
              .textSelection(.enabled)
              .frame(maxWidth: .infinity, alignment: .leading)
              .kidCard(padding: 16)
          }

          Text("正文是解析后的文本，与电脑 Web 家长端是同一份；原文件（PDF / 照片）在 Web 上更清楚。手机只读。")
            .font(.system(size: 11.5)).foregroundColor(KC.sub)
        }
        .padding(20)
        .frame(maxWidth: 720)
        .frame(maxWidth: .infinity)
      }
    }
    .navigationBarHidden(true)
    .task { await load() }
  }

  private var subjectSuffix: String {
    let subject = (material.subject ?? "").trimmingCharacters(in: .whitespaces)
    return subject.isEmpty ? "" : " · \(subject)"
  }

  private var displayText: String {
    content
      .split(separator: "\n", omittingEmptySubsequences: false)
      .map { line -> String in
        let text = String(line)
        if text.hasPrefix("## ") { return String(text.dropFirst(3)) }
        return text
      }
      .joined(separator: "\n")
  }

  private func metaTag(_ text: String, color: Color) -> some View {
    Text(text)
      .font(.system(size: 10.5, weight: .semibold))
      .foregroundColor(color)
      .padding(.horizontal, 8).padding(.vertical, 3)
      .background(Capsule().fill(color.opacity(0.14)))
  }

  func load() async {
    loading = true
    error = ""
    do {
      let r = try await m.api.json("/api/documents/\(material.id)/content")
      content = r["content"] as? String ?? ""
    } catch {
      self.error = error.localizedDescription
    }
    loading = false
  }
}

// MARK: - 拍照问问题

private struct KidPhotoSession: Decodable, Identifiable {
  let id: String
  let title: String
  let subject: String
  let updatedAt: String
}

private struct KidPhotoSessions: Decodable {
  let items: [KidPhotoSession]
}

private struct KidPhotoMessage: Decodable, Identifiable {
  let id: String
  let role: String
  let content: String
  let ocrText: String?
  let imageId: String?
}

private struct KidPhotoClassification: Decodable {
  let detectedSubject: String
  let bankSubject: String
  let hasTranscript: Bool
}

private struct KidPhotoSessionDetail: Decodable {
  struct Session: Decodable { let photoClassification: KidPhotoClassification? }
  let session: Session?
  let messages: [KidPhotoMessage]
}

struct KidsPhotoAskPage: View {
  @EnvironmentObject private var m: HubModel
  @Environment(\.presentationMode) private var presentation
  let childId: String

  @State private var subjects: [String] = []
  @State private var history: [KidPhotoSession] = []
  @State private var messages: [KidPhotoMessage]? = nil
  @State private var photo: UIImage?
  @State private var preview: UIImage?
  @State private var showingPreview = false
  @State private var photoSource: PhotoSource?
  @State private var imageId = ""
  @State private var question = ""
  @State private var answer = ""
  @State private var message = ""
  @State private var error = ""
  @State private var busy = false
  @State private var waitingForTeacher = false
  @State private var feedback = ""
  @State private var photoSessionId = ""
  @State private var pendingDelete: KidPhotoSession?
  @State private var operation: Task<Void, Never>?
  @State private var voiceTask: Task<Void, Never>?
  @State private var historySessionId = ""
  @State private var classification: KidPhotoClassification?
  @State private var showBank = false
  @State private var bankChoice = ""
  @State private var bankNewName = ""
  @State private var creatingBank = false
  @State private var bankText = ""

  private var path: String { "/api/children/\(childId)" }
  private var client: KidsAPI { KidsAPI(api: m.api) }
  private var canAsk: Bool { !busy && !m.recording && !imageId.isEmpty }
  private var sent: Bool { !photoSessionId.isEmpty }

  var body: some View {
    KidBackdrop {
      List {
        Group {
          HStack {
            KidBackButton {
              if messages != nil { messages = nil; historySessionId = ""; classification = nil; error = "" }
              else {
                operation?.cancel()
                voiceTask?.cancel()
                if m.recording { m.endVoice() }
                presentation.wrappedValue.dismiss()
              }
            }
            Spacer()
          }
          Text(messages == nil ? "拍照问问题" : "原题与讲解").font(.system(size: 27, weight: .bold)).foregroundColor(KC.ink)
          if let messages {
            ForEach(messages) { entry in
              VStack(alignment: .leading, spacing: 10) {
                Text(entry.role == "user" ? "原题" : "AI 讲解").font(.headline).foregroundColor(KC.ink)
                if let id = entry.imageId, !id.isEmpty {
                  Button("查看原题照片") { showSavedImage(id) }.disabled(busy)
                }
                if let text = entry.ocrText, !text.isEmpty { Text(text).foregroundColor(KC.ink) }
                if entry.role == "assistant" && !entry.content.isEmpty {
                  KidPhotoExplanation(text: entry.content)
                } else {
                  Text(entry.content).foregroundColor(KC.ink).textSelection(.enabled)
                }
              }
              .frame(maxWidth: .infinity, alignment: .leading)
              .kidCard()
            }
          } else {
            captureCard
            KidSectionTitle(text: "拍照历史", note: "向左滑动删除")
            if history.isEmpty { Text("提交的原题照片和讲解会保存在这里。").foregroundColor(KC.sub) }
            ForEach(history) { item in
              Button { openHistory(item.id) } label: {
                VStack(alignment: .leading, spacing: 4) {
                  Text(item.title).font(.headline).foregroundColor(KC.ink)
                  Text("\(item.subject) · \(kidDateShort(item.updatedAt))").font(.caption).foregroundColor(KC.sub)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .kidCard()
              }
              .buttonStyle(.plain)
              .disabled(busy)
              .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                Button(role: .destructive) { pendingDelete = item } label: {
                  Label("删除", systemImage: "trash")
                }.disabled(busy)
              }
            }
          }
          if let classification, !busy {
            if !classification.bankSubject.isEmpty {
              KidNotice(text: "已提交到「\(classification.bankSubject)」题库生成同类题")
            } else {
              Text(classification.detectedSubject.isEmpty ? "未识别出学科" : "识别学科：\(classification.detectedSubject)")
                .foregroundColor(KC.sub)
              Button("选择或新建题库") {
                bankChoice = ""
                bankNewName = classification.detectedSubject
                bankText = ""
                creatingBank = subjects.isEmpty
                showBank = true
              }
            }
          }
          if messages != nil && !error.isEmpty { KidErrorCard(text: error) }
        }
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
      }
      .listStyle(.plain)
      .dismissKeyboardOnScroll()
      .background(BackgroundKeyboardDismiss())
    }
    .accessibilityHidden(waitingForTeacher)
    .overlay {
      if waitingForTeacher {
        ZStack {
          Color.black.opacity(0.28).ignoresSafeArea()
          VStack(spacing: 14) {
            ProgressView().tint(KC.ink)
            Text("正在等待 AI 老师讲题…").font(.headline).foregroundColor(KC.ink)
            Button("停止等待") {
              operation?.cancel()
              waitingForTeacher = false
              message = ""
              error = "已停止等待，可重新提问"
            }
            .buttonStyle(.bordered)
          }
          .padding(24)
          .background(RoundedRectangle(cornerRadius: 16).fill(KC.paper))
        }
        .accessibilityElement(children: .contain)
      }
    }
    .navigationBarHidden(true)
    .alert("删除这条拍照记录？", isPresented: Binding(
      get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }
    ), presenting: pendingDelete) { item in
      Button("删除", role: .destructive) { removeHistory(item.id) }
      Button("取消", role: .cancel) {}
    } message: { _ in
      Text("该记录会从拍照历史移除。")
    }
    .task { await load() }
    .onDisappear { KidVoice.shared.stop() }
    .sheet(isPresented: $showBank) { bankForm }
    .fullScreenCover(item: $photoSource) { source in PhotoPicker(source: source, selected: recognize) }
    .fullScreenCover(isPresented: $showingPreview) {
      if let preview { PhotoViewer(image: preview) }
    }
  }

  private var captureCard: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Button { openCamera() } label: { Label("拍照", systemImage: "camera") }
        Button { photoSource = .library } label: { Label("相册", systemImage: "photo") }
      }
      .buttonStyle(.bordered)
      .disabled(busy || sent)
      if let photo {
        Button {
          preview = photo
          showingPreview = true
        } label: {
          Image(uiImage: photo).resizable().scaledToFit().frame(maxWidth: .infinity, maxHeight: 180)
            .accessibilityLabel("查看原题照片")
        }.buttonStyle(.plain)
      }
      if !sent {
        if photo != nil {
          TextField("补充文字或语音（选填）", text: $question).foregroundColor(KC.ink).disabled(busy || m.recording)
          Button {
            if m.recording { m.endVoice() }
            else {
              KidVoice.shared.stop()
              let prefix = question.isEmpty ? "" : "\(question) "
              voiceTask = Task { await m.startVoice(capture: { question = prefix + $0 }, onError: { error = $0 }) }
            }
          } label: {
            Label(m.recording ? "结束录音" : "语音补充", systemImage: m.recording ? "stop.circle" : "mic")
          }
          .disabled(busy)
          Button("问 AI 老师") { submit() }
            .buttonStyle(.borderedProminent).disabled(!canAsk)
          if imageId.isEmpty && !busy {
            Button("重新上传") { if let photo { recognize(photo) } }
          }
        }
      } else if !busy {
        if !error.isEmpty && feedback != "讲题完成" { Button("重新问 AI 老师") { submit(retry: true) }.buttonStyle(.borderedProminent) }
        Button("拍另一道题") { clearDraft() }.buttonStyle(.bordered)
      }
      if busy && !waitingForTeacher { ProgressView(photo == nil ? "读取中…" : "正在处理…") }
      if !error.isEmpty {
        KidErrorCard(text: error)
      }
      if !feedback.isEmpty {
        Label(feedback, systemImage: "checkmark.circle.fill")
          .font(.callout).foregroundColor(KC.ink)
      }
      if !message.isEmpty { Text(message).font(.callout).foregroundColor(KC.sub) }
      if !answer.isEmpty {
        Text("AI 老师讲解").font(.headline).foregroundColor(KC.ink)
        KidPhotoExplanation(text: answer)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .kidCard()
  }

  @MainActor private func load() async {
    do {
      let library: KidLibrary = try await client.get("\(path)/library")
      subjects = library.subjects.map(\.subject)

    } catch {
      self.error = error.localizedDescription
    }
    await refreshHistory()
  }

  @MainActor private func refreshHistory() async {
    do {
      let response: KidPhotoSessions = try await client.get("\(path)/sessions?photos=1")
      history = response.items
    } catch {
      self.error = error.localizedDescription
    }
  }

  private func clearDraft() {
    photo = nil
    imageId = ""
    photoSessionId = ""
    question = ""
    classification = nil
    answer = ""
    error = ""
    message = ""
    feedback = ""
  }

  private func openCamera() {
    guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
      error = "当前设备没有可用相机"
      return
    }
    error = ""
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized:
      photoSource = .camera
    case .notDetermined:
      perform {
        guard await AVCaptureDevice.requestAccess(for: .video) else {
          throw HubError(status: 0, message: "请在系统设置中允许 AI Hub 使用相机")
        }
        try Task.checkCancellation()
        photoSource = .camera
      }
    default:
      error = "请在系统设置中允许 AI Hub 使用相机"
    }
  }

  private func recognize(_ image: UIImage) {
    clearDraft()
    photo = image
    perform(failurePrefix: "照片上传失败") {
      guard let file = studyJPEGFile(image) else { throw HubError(status: 0, message: "无法读取照片") }
      defer { try? FileManager.default.removeItem(at: file) }
      let result = try await m.api.photo(Data(contentsOf: file), path: "\(path)/photo-ocr?mode=store")
      try Task.checkCancellation()
      imageId = (result["image"] as? [String: Any])?["id"] as? String ?? ""
      if imageId.isEmpty { throw HubError(status: 0, message: "请重新上传原题照片") }
      message = result["warning"] as? String ?? ""
      feedback = "照片上传成功，可以问 AI 老师了"
      kidHaptic(true)
    }
  }

  private func submit(retry: Bool = false) {
    guard canAsk, !sent || retry else { return }
    answer = ""
    feedback = ""
    message = ""
    KidVoice.shared.stop()
    hideKeyboard()
    waitingForTeacher = true
    let asked = question.trimmingCharacters(in: .whitespacesAndNewlines)
    var payload: [String: Any] = [
      "question": String(asked.prefix(2000)), "imageId": imageId, "photoBank": true,
    ]
    if retry { payload["sessionId"] = photoSessionId; payload["retryPhoto"] = true }
    perform(failurePrefix: "讲题失败") {
      defer { waitingForTeacher = false }
      var streamError: String?
      var finished = false
      do {
        try await m.api.stream(payload, path: "\(path)/ask") { event in
          switch event["type"] as? String {
          case "meta":
            photoSessionId = event["sessionId"] as? String ?? ""
            message = event["photoBankQueued"] as? Bool == true
              ? "原题照片已保存，正在生成 10 道同类题" : "原题照片已保存"
          case "delta":
            answer += event["content"] as? String ?? ""
            if !answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { waitingForTeacher = false }
          case "done":
            finished = event["aborted"] as? Bool != true
          case "notice": message = event["message"] as? String ?? message
          case "photo_classification":
            classification = KidPhotoClassification(detectedSubject: event["detectedSubject"] as? String ?? "",
              bankSubject: event["bankSubject"] as? String ?? "", hasTranscript: event["hasTranscript"] as? Bool ?? false)
          case "error": streamError = event["message"] as? String
          default: break
          }
        }
      } catch {
        if !Task.isCancelled {
          waitingForTeacher = false
          await refreshHistory()
          throw HubError(status: 0, message: streamError ?? error.localizedDescription)
        }
        throw error
      }
      waitingForTeacher = false
      try Task.checkCancellation()
      if let streamError { throw HubError(status: 0, message: streamError) }
      guard finished, !answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        throw HubError(status: 0, message: "AI 老师暂未返回讲解，可重新提问")
      }
      feedback = "讲题完成"
      kidHaptic(true)
      await refreshHistory()
    }
  }

  private var bankForm: some View {
    NavigationView {
      Form {
        Toggle("新建学科", isOn: $creatingBank)
        if creatingBank {
          TextField("学科名称", text: $bankNewName)
        } else {
          Picker("题库", selection: $bankChoice) {
            Text("请选择").tag("")
            ForEach(subjects, id: \.self) { Text($0).tag($0) }
          }
        }
        if classification?.hasTranscript == false { TextField("补充原题文字", text: $bankText) }
        if !error.isEmpty { Text(error).foregroundColor(.red) }
        Button("加入题库") {
          let id = historySessionId.isEmpty ? photoSessionId : historySessionId
          let name = String((creatingBank ? bankNewName : bankChoice).trimmingCharacters(in: .whitespacesAndNewlines).prefix(20))
          perform(failurePrefix: "加入题库失败") {
            var payload: [String: Any] = ["subject": name, "create": creatingBank]
            if !bankText.isEmpty { payload["text"] = String(bankText.prefix(4000)) }
            let result: KidPhotoClassification = try await client.send("\(path)/sessions/\(studyEncoded(id))/photo-bank", body: payload)
            classification = result
            if !subjects.contains(result.bankSubject) { subjects.append(result.bankSubject) }
            showBank = false
            kidHaptic(true)
            await refreshHistory()
          }
        }
        .disabled(busy || (creatingBank ? bankNewName : bankChoice).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                  || (classification?.hasTranscript == false && bankText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
      }
      .navigationTitle("加入题库")
      .toolbar { Button("关闭") { showBank = false } }
    }
    .navigationViewStyle(.stack)
  }

  private func removeHistory(_ id: String) {
    perform {
      let _: KidOk = try await client.send("\(path)/sessions/\(studyEncoded(id))", method: "DELETE")
      history.removeAll { $0.id == id }
      if id == photoSessionId { clearDraft() }
    }
  }

  private func openHistory(_ id: String) {
    KidVoice.shared.stop()
    perform {
      let result: KidPhotoSessionDetail = try await client.get("\(path)/sessions/\(studyEncoded(id))")
      try Task.checkCancellation()
      messages = result.messages
      historySessionId = id
      classification = result.session?.photoClassification
    }
  }

  private func showSavedImage(_ id: String) {
    perform {
      let data = try await m.api.imageData(id: id)
      try Task.checkCancellation()
      guard let image = UIImage(data: data) else { throw HubError(status: 0, message: "原题照片无法打开") }
      preview = image
      showingPreview = true
    }
  }

  private func perform(failurePrefix: String? = nil, _ action: @escaping @MainActor () async throws -> Void) {
    guard !busy else { return }
    error = ""
    busy = true
    operation = Task { @MainActor in
      defer { busy = false }
      do { try await action() }
      catch {
        guard !Task.isCancelled else { return }
        let detail = error.localizedDescription
        self.error = failurePrefix.map { "\($0)：\(detail)" } ?? detail
        if failurePrefix != nil { kidHaptic(false) }
      }
    }
  }
}


private struct KidPhotoExplanation: View {
  let text: String
  @State private var expanded = false

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(text)
        .foregroundColor(KC.ink)
        .lineLimit(8)
        .fixedSize(horizontal: false, vertical: true)
        .textSelection(.enabled)
      Button("查看完整讲解") { expanded = true }
        .buttonStyle(.bordered)
      speechControls
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .sheet(isPresented: $expanded, onDismiss: { KidVoice.shared.stop() }) {
      NavigationView {
        VStack(spacing: 0) {
          speechControls.padding()
          ScrollView {
            Text(text)
              .frame(maxWidth: .infinity, alignment: .leading)
              .fixedSize(horizontal: false, vertical: true)
              .textSelection(.enabled)
              .padding()
          }
          .accessibilityLabel("完整讲解，可滑动查看")
        }
        .navigationTitle("完整讲解")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("关闭") { expanded = false } }
      }
      .navigationViewStyle(.stack)
    }
  }

  private var speechControls: some View {
    HStack {
      Button { KidVoice.shared.speak(text) } label: { Label("听讲解", systemImage: "speaker.wave.2") }
      Button("停止朗读") { KidVoice.shared.stop() }
    }
    .buttonStyle(.bordered)
  }
}
