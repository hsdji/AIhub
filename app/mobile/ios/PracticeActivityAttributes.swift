import ActivityKit
import Foundation

@available(iOS 16.1, *)
struct PracticeActivityAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    var completed: Int
    var total: Int
    var remaining: Int
  }

  var scheduledStart: Date?
}
