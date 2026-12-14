import ActivityKit
import SwiftUI
import WidgetKit

@main
struct PracticeWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: PracticeActivityAttributes.self) { context in
      VStack(alignment: .leading, spacing: 8) {
        Label("今日练习", systemImage: "pencil.line").font(.headline)
        progress(context.state)
      }
      .padding()
      .widgetURL(URL(string: "aihub-practice://learning"))
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) { Image(systemName: "pencil.line") }
        DynamicIslandExpandedRegion(.center) { Text("今日练习") }
        DynamicIslandExpandedRegion(.bottom) { progress(context.state) }
      } compactLeading: {
        Image(systemName: "pencil.line")
      } compactTrailing: {
        Text(context.state.total > 0 ? "\(context.state.completed)/\(context.state.total)" :
          context.state.remaining > 0 ? "\(context.state.remaining)题" : "练习")
      } minimal: {
        Image(systemName: "pencil.line")
      }
      .widgetURL(URL(string: "aihub-practice://learning"))
    }
  }

  @ViewBuilder
  private func progress(_ state: PracticeActivityAttributes.ContentState) -> some View {
    if state.total > 0 {
      ProgressView(value: Double(state.completed), total: Double(state.total))
      Text("已完成 \(state.completed) / \(state.total) 题").font(.caption)
    } else {
      Text(state.remaining > 0 ? "还有 \(state.remaining) 道题待完成" : "打开学习，开始今天的练习")
        .font(.subheadline)
    }
  }
}
