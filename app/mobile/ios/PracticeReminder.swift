import ActivityKit
import SwiftUI
import UserNotifications

final class PracticeNotificationDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
  static let opened = Notification.Name("practiceReminderOpened")
  static let pendingRoute = "practiceReminderPendingRoute"

  func application(_ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    UNUserNotificationCenter.current().delegate = self
    return true
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse) async {
    guard response.notification.request.identifier.hasPrefix("practice-reminder-") else { return }
    await MainActor.run {
      UserDefaults.standard.set(true, forKey: Self.pendingRoute)
      NotificationCenter.default.post(name: Self.opened, object: nil)
    }
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter,
    willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
    notification.request.identifier.hasPrefix("practice-reminder-") ? [.banner, .sound] : []
  }
}

@MainActor
enum PracticeReminder {
  static let enabledKey = "dailyPracticeReminder"
  static let remainingKey = "dailyPracticeReminderRemaining"
  private static let prefix = "practice-reminder-"
  private static var refreshing = false

  static func refresh() async throws {
    guard !refreshing else { return }
    refreshing = true
    defer { refreshing = false }
    let center = UNUserNotificationCenter.current()
    let allowed = await center.notificationSettings().authorizationStatus
    guard UserDefaults.standard.bool(forKey: enabledKey),
          [.authorized, .provisional, .ephemeral].contains(allowed) else { return }
    let calendar = Calendar.autoupdatingCurrent
    let time = DateComponents(hour: 16, minute: 0)
    let remaining = UserDefaults.standard.integer(forKey: remainingKey)
    let content = UNMutableNotificationContent()
    content.title = "今日练习"
    content.body = remaining > 0 ? "上次还有 \(remaining) 道题待完成，继续练习吧。" : "打开学习，开始今天的练习。"
    content.sound = .default

    var scheduled: Date?
    if #available(iOS 26.0, *), ActivityAuthorizationInfo().areActivitiesEnabled,
       let next = calendar.nextDate(after: Date(), matching: time, matchingPolicy: .nextTime) {
      let state = PracticeActivityAttributes.ContentState(completed: 0, total: 0, remaining: remaining)
      let activityContent = ActivityContent(state: state, staleDate: next.addingTimeInterval(4 * 3600))
      let pending = Activity<PracticeActivityAttributes>.activities.filter { $0.activityState == .pending }
      if let same = pending.first(where: { $0.attributes.scheduledStart == next }) {
        await same.update(activityContent)
        scheduled = next
      } else {
        for activity in pending { await activity.end(nil, dismissalPolicy: .immediate) }
        let alert = AlertConfiguration(title: "今日练习", body: "打开学习，查看练习进度。", sound: .default)
        if (try? Activity.request(attributes: PracticeActivityAttributes(scheduledStart: next),
          content: activityContent, pushType: nil, style: .standard, alertConfiguration: alert, start: next)) != nil {
          scheduled = next
        }
      }
    }

    let previous = await center.pendingNotificationRequests().filter { $0.identifier.hasPrefix(prefix) }
    center.removePendingNotificationRequests(withIdentifiers: previous.map(\.identifier))
    guard UserDefaults.standard.bool(forKey: enabledKey) else { return }
    if let scheduled {
      for day in 1...30 {
        guard let date = calendar.date(byAdding: .day, value: day, to: scheduled) else { continue }
        let components = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
        try await center.add(.init(identifier: prefix + String(day), content: content,
          trigger: UNCalendarNotificationTrigger(dateMatching: components, repeats: false)))
      }
    } else {
      try await center.add(.init(identifier: prefix + "daily", content: content,
        trigger: UNCalendarNotificationTrigger(dateMatching: time, repeats: true)))
    }
  }

  static func clear() async {
    let center = UNUserNotificationCenter.current()
    let pending = await center.pendingNotificationRequests().filter { $0.identifier.hasPrefix(prefix) }
    center.removePendingNotificationRequests(withIdentifiers: pending.map(\.identifier))
    if #available(iOS 16.2, *) {
      for activity in Activity<PracticeActivityAttributes>.activities {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
    }
  }

  static func updateProgress(completed: Int, total: Int, finished: Bool) async {
    guard #available(iOS 16.2, *), UserDefaults.standard.bool(forKey: enabledKey),
          ActivityAuthorizationInfo().areActivitiesEnabled else { return }
    let ongoing = Activity<PracticeActivityAttributes>.activities.filter { $0.activityState == .active }
    if finished {
      for activity in ongoing { await activity.end(nil, dismissalPolicy: .immediate) }
      return
    }
    let content = ActivityContent(state: PracticeActivityAttributes.ContentState(
      completed: min(completed, total), total: total, remaining: max(total - completed, 0)),
      staleDate: Date().addingTimeInterval(3600))
    if let activity = ongoing.first {
      await activity.update(content)
    } else if UIApplication.shared.applicationState == .active {
      _ = try? Activity.request(attributes: PracticeActivityAttributes(scheduledStart: nil),
        content: content, pushType: nil)
    }
  }
}

struct PracticeReminderControl: View {
  @AppStorage(PracticeReminder.enabledKey) private var enabled = false
  @State private var working = false
  @State private var error = ""

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Button {
        Task { await change() }
      } label: {
        Label(enabled ? "每日 16:00 练习提醒已开启" : "开启每日 16:00 练习提醒",
          systemImage: enabled ? "bell.badge" : "bell")
      }
      .buttonStyle(KidGhostButtonStyle())
      .disabled(working)
      if !error.isEmpty { Text(error).font(.footnote).foregroundColor(KC.danger) }
    }
  }

  @MainActor private func change() async {
    working = true
    error = ""
    defer { working = false }
    if enabled {
      enabled = false
      await PracticeReminder.clear()
      return
    }
    do {
      guard try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) else {
        error = "请在系统设置中允许 AIHub 通知后再开启。"
        return
      }
      enabled = true
      try await PracticeReminder.refresh()
    } catch {
      enabled = false
      await PracticeReminder.clear()
      self.error = error.localizedDescription
    }
  }
}
