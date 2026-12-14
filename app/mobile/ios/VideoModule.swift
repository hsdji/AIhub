import AVFoundation
import SwiftUI
import UIKit

// MARK: - 视频数据模型（对齐 services/api video.ts 的 camelCase 输出）

/// 按服务端字段上限硬截断，避免 422
func clipText(_ value: String, _ limit: Int) -> String {
  let flat = value.trimmingCharacters(in: .whitespacesAndNewlines)
  return flat.count <= limit ? flat : String(flat.prefix(limit))
}

struct StudyVideo: Identifiable, Hashable {
  let id: String
  let title: String
  let category: String
  let topic: String
  let style: String
  let status: String
  let stage: String
  let error: String
  let progress: Int
  let fileKey: String
  let coverKey: String
  let durationMs: Int
  let sizeBytes: Int
  let hasAudio: Bool
  let transcript: String
  let captions: [String]
  let viewCount: Int
  let likeCount: Int
  let source: String
  let externalUrl: String
  let kbIds: [String]
  let createdAt: String

  init(_ row: [String: Any]) {
    id = hfStr(row, "id")
    title = hfStr(row, "title")
    category = hfStr(row, "category")
    topic = hfStr(row, "topic")
    style = hfStr(row, "style")
    status = hfStr(row, "status")
    stage = hfStr(row, "stage")
    error = hfStr(row, "error")
    progress = hfInt(row, "progress")
    fileKey = hfStr(row, "fileKey")
    coverKey = hfStr(row, "coverKey")
    durationMs = hfInt(row, "durationMs")
    sizeBytes = hfInt(row, "sizeBytes")
    hasAudio = hfBool(row, "hasAudio")
    transcript = hfStr(row, "transcript")
    captions = hfRows(row, "scenes").map { hfStr($0, "caption") }.filter { !$0.isEmpty }
    viewCount = hfInt(row, "viewCount")
    likeCount = hfInt(row, "likeCount")
    source = hfStr(row, "source")
    externalUrl = hfStr(row, "externalUrl")
    kbIds = hfList(row, "kbIds")
    createdAt = hfStr(row, "createdAt")
  }

  var headline: String {
    if !title.isEmpty { return title }
    if !topic.isEmpty { return topic }
    return "未命名动画"
  }

  var isExternal: Bool { source == "external" || !externalUrl.isEmpty }
  var isReady: Bool { status == "ready" }
  var isFailed: Bool { status == "failed" }

  /// 只有服务端合成的动画才能直接播流；网络视频要去原站观看
  var playableLocally: Bool { isReady && !isExternal && !fileKey.isEmpty }

  var statusLabel: String {
    switch status {
      case "ready": return "已完成"
      case "failed": return "生成失败"
      case "queued": return stage.isEmpty ? "排队中" : stage
      default: return stage.isEmpty ? "生成中" : stage
    }
  }

  var durationLabel: String { studyDuration(durationMs) }

  var styleLabel: String {
    switch style {
      case "anime": return "动漫"
      case "cartoon": return "卡通"
      case "picture-book": return "绘本"
      case "minimal": return "极简"
      case "external": return "网络"
      default: return style.isEmpty ? "动画" : style
    }
  }

  var sizeLabel: String {
    guard sizeBytes > 0 else { return "" }
    return String(format: "%.1fMB", Double(sizeBytes) / 1_048_576)
  }

  var hostLabel: String {
    guard let host = URL(string: externalUrl)?.host else { return "网络视频" }
    return host
  }
}

private let videoAccent = Color(red: 0.48, green: 0.52, blue: 1)

/// 播放器与图片控件带不了 Cookie，统一走 ?t= 只读令牌
func videoMediaURL(_ api: NativeAPI, _ path: String) -> URL? { api.mediaURL(path) }

func videoOpenExternal(_ url: String) {
  guard let target = URL(string: url) else { return }
  UIApplication.shared.open(target)
}

// MARK: - 播放控制

final class VideoPlayback: ObservableObject {
  let av = AVPlayer()
  @Published var mediaID = ""
  @Published var playing = false
  @Published var failed = false
  @Published var seconds = 0.0
  @Published var total = 0.0
  private var periodic: Any?
  private var endObserver: NSObjectProtocol?
  private var rateObservation: NSKeyValueObservation?

  init() {
    av.actionAtItemEnd = .none
    rateObservation = av.observe(\.timeControlStatus, options: [.initial, .new]) { [weak self] player, _ in
      let on = player.timeControlStatus == .playing
      guard let self = self, self.playing != on else { return }
      DispatchQueue.main.async { self.playing = on }
    }
  }

  func load(_ url: URL?, id: String) {
    stop()
    mediaID = id
    failed = url == nil
    seconds = 0
    total = 0
    guard let url = url else { return }
    let item = AVPlayerItem(url: url)
    endObserver = NotificationCenter.default.addObserver(
      forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main
    ) { [weak self] _ in
      self?.av.seek(to: CMTime(seconds: 0, preferredTimescale: 600))
      self?.av.play()
    }
    av.replaceCurrentItem(with: item)
    periodic = av.addPeriodicTimeObserver(
      forInterval: CMTime(seconds: 0.25, preferredTimescale: 600), queue: .main
    ) { [weak self] time in
      guard let self = self else { return }
      let current = CMTimeGetSeconds(time)
      if current.isFinite { self.seconds = max(0, current) }
      let span = CMTimeGetSeconds(self.av.currentItem?.asset.duration ?? CMTime.zero)
      if span.isFinite, span > 0 { self.total = span }
    }
    av.play()
  }

  func toggle() {
    guard !failed else { return }
    if av.timeControlStatus == .playing { av.pause() } else { av.play() }
  }

  func stop() {
    av.pause()
    if let token = periodic {
      av.removeTimeObserver(token)
      periodic = nil
    }
    if let observer = endObserver {
      NotificationCenter.default.removeObserver(observer)
      endObserver = nil
    }
    av.replaceCurrentItem(with: nil)
  }

  deinit {
    stop()
    rateObservation?.invalidate()
  }
}

/// AVPlayerLayer 直接作为视图层：无控件、可铺满，符合竖屏短视频的手感
struct VideoSurface: UIViewRepresentable {
  let player: AVPlayer
  var gravity: AVLayerVideoGravity = .resizeAspectFill

  func makeUIView(context: Context) -> VideoLayerView {
    let view = VideoLayerView()
    view.attach(player)
    view.gravity(gravity)
    return view
  }
  func updateUIView(_ view: VideoLayerView, context: Context) {
    view.attach(player)
    view.gravity(gravity)
  }
}

final class VideoLayerView: UIView {
  override class var layerClass: AnyClass { AVPlayerLayer.self }
  private var videoLayer: AVPlayerLayer? { layer as? AVPlayerLayer }
  func attach(_ player: AVPlayer) {
    if videoLayer?.player !== player { videoLayer?.player = player }
  }
  func gravity(_ value: AVLayerVideoGravity) {
    if videoLayer?.videoGravity != value { videoLayer?.videoGravity = value }
  }
}

// MARK: - 类抖音视频流

struct VideoFeedPage: View {
  @EnvironmentObject var m: HubModel
  @StateObject private var playback = VideoPlayback()
  @State private var items: [StudyVideo] = []
  @State private var index = 0
  @State private var cursor = 0
  @State private var exhausted = false
  @State private var loading = false
  @State private var notice = ""
  @State private var liked: Set<String> = []
  @State private var counted: Set<String> = []
  @State private var showCaptions = false
  @State private var drag: CGSize = .zero
  @State private var category = ""
  @State private var categories: [[String: Any]] = []
  @State private var notesFor: StudyVideo?
  @State private var searching = false

  private var current: StudyVideo? { items[safe: index] }

  func reload() async {
    await fetch(from: 0, reset: true)
    await loadCategories()
  }

  func loadCategories() async {
    do {
      let data = try await m.api.json("/api/videos?status=all&limit=1")
      categories = hfRows(data, "categories")
    } catch { m.failure(error) }
  }

  func fetch(from newCursor: Int, reset: Bool) async {
    if loading { return }
    loading = true
    if reset { notice = "" }
    var path = "/api/videos/feed?limit=6"
    if !category.isEmpty { path += "&category=" + studyEncoded(category) }
    if newCursor > 0 && newCursor <= 200 { path += "&cursor=\(newCursor)" }
    do {
      let data = try await m.api.json(path)
      let page = hfRows(data, "items").map(StudyVideo.init)
      if reset {
        items = page
        index = 0
      } else {
        items.append(contentsOf: page)
      }
      cursor = hfInt(data, "nextCursor")
      if cursor > 200 { cursor = -1 } // 服务端 cursor 上限 200，超过就当作已经到底
      exhausted = cursor < 0
      if reset && page.isEmpty {
        notice = "还没有可播放的动画。到「播放列表」挑一个知识库生成，或联网搜索讲解视频。"
      }
    } catch {
      m.failure(error)
      if reset { notice = error.localizedDescription }
    }
    loading = false
    if reset { await open(index) }
  }

  /// 切到某一条：换源、补播、预取下一页
  func open(_ position: Int) async {
    guard let video = items[safe: position] else {
      playback.stop()
      return
    }
    showCaptions = false
    if video.playableLocally {
      playback.load(videoMediaURL(m.api, "/api/videos/\(video.id)/stream"), id: video.id)
      if !counted.contains(video.id) {
        counted.insert(video.id)
        do {
          _ = try await m.api.json("/api/videos/\(video.id)/event", method: "POST",
            body: ["kind": "play"])
        } catch { m.failure(error) }
      }
    } else {
      playback.stop()
    }
    if position >= items.count - 2, !exhausted, !loading {
      await fetch(from: cursor, reset: false)
    }
  }

  func step(_ delta: Int) {
    let next = index + delta
    guard items.indices.contains(next) else {
      if delta > 0, !exhausted { Task { await fetch(from: cursor, reset: false) } }
      return
    }
    withAnimation(.easeOut(duration: 0.22)) { drag = .zero }
    index = next
    Task { await open(next) }
  }

  func like(_ video: StudyVideo) {
    guard !video.id.isEmpty else { return }
    if liked.contains(video.id) {
      liked.remove(video.id)
      notice = "已取消点赞（服务端只记录点赞次数）"
      return
    }
    liked.insert(video.id)
    Task {
      do {
        _ = try await m.api.json("/api/videos/\(video.id)/event", method: "POST",
          body: ["kind": "like"])
      } catch { m.failure(error) }
    }
  }

  var body: some View {
    NavigationView {
      ZStack(alignment: .bottom) {
        Color.black.ignoresSafeArea()
        if let video = current {
          stage(video)
        } else if loading {
          ProgressView().tint(.white)
        } else {
          emptyStage
        }
        if !notice.isEmpty {
          Text(notice).font(.caption).padding(10).frame(maxWidth: .infinity)
            .background(Color.black.opacity(0.65)).foregroundColor(.white)
        }
      }
      .background(Color.black.ignoresSafeArea())
      .navigationTitle("视频")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .navigationBarLeading) { categoryMenu }
        ToolbarItemGroup(placement: .navigationBarTrailing) {
          Button {
            searching = true
          } label: {
            Image(systemName: "magnifyingglass")
          }.accessibilityLabel("搜索讲解视频")
          NavigationLink {
            VideoLibraryPage()
          } label: {
            Image(systemName: "play.rectangle.on.rectangle")
          }.accessibilityLabel("播放列表")
          NavigationLink {
            VideoCreatePage()
          } label: {
            Image(systemName: "wand.and.stars")
          }.accessibilityLabel("生成动画")
        }
      }
      .task {
        if items.isEmpty { await reload() }
      }
      .sheet(item: $notesFor) { video in
        VideoNotesPage(video: video)
      }
      .sheet(isPresented: $searching) {
        VideoSearchPage(saved: { Task { await reload() } })
      }
      .onDisappear { playback.stop() }
    }.navigationViewStyle(.stack)
  }

  @ViewBuilder private func stage(_ video: StudyVideo) -> some View {
    ZStack(alignment: .bottomTrailing) {
      if video.playableLocally {
        VideoSurface(player: playback.av)
          .gesture(
            DragGesture(minimumDistance: 24)
              .onChanged { drag = $0.translation }
              .onEnded { value in
                if value.translation.height < -56 { step(1) }
                else if value.translation.height > 56 { step(-1) }
                else { withAnimation { drag = .zero } }
              }
          )
          .onTapGesture { playback.toggle() }
      } else {
        externalStage(video)
      }
      VStack(spacing: 0) {
        Spacer()
        HStack(alignment: .bottom, spacing: 12) {
          info(video)
          rail(video)
        }.padding(.horizontal, 14).padding(.bottom, 8)
        if video.playableLocally { timeline }
      }
    }.offset(y: drag.height * 0.2)
  }

  private var timeline: some View {
    GeometryReader { geo in
      let span = playback.total > 0 ? playback.total : 1
      ZStack(alignment: .leading) {
        Rectangle().fill(Color.white.opacity(0.25)).frame(height: 3)
        Rectangle().fill(videoAccent)
          .frame(width: max(0, min(1, playback.seconds / span)) * geo.size.width, height: 3)
      }
    }.frame(height: 3).padding(.horizontal, 14).padding(.bottom, 6)
  }

  @ViewBuilder private func info(_ video: StudyVideo) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 6) {
        Text(video.category.isEmpty ? "动画" : video.category).font(.caption2)
          .padding(.horizontal, 8).padding(.vertical, 3)
          .background(videoAccent.opacity(0.75)).foregroundColor(.white).cornerRadius(9)
        Text(video.styleLabel).font(.caption2).foregroundColor(.white.opacity(0.75))
        if !video.durationLabel.isEmpty {
          Text(video.durationLabel).font(.caption2).foregroundColor(.white.opacity(0.75))
        }
        if !playback.mediaID.isEmpty, playback.failed {
          Text("播放失败").font(.caption2).foregroundColor(.orange)
        } else if !playback.playing, video.playableLocally {
          Image(systemName: "play.fill").font(.caption).foregroundColor(.white.opacity(0.8))
        }
      }
      Text(video.headline).font(.headline).foregroundColor(.white).fixedSize(horizontal: false,
        vertical: true)
      if !kbNames(video).isEmpty {
        Text("关联知识库 · " + kbNames(video).joined(separator: "、")).font(.caption)
          .foregroundColor(.white.opacity(0.8)).lineLimit(2)
      }
      if showCaptions, !video.captions.isEmpty {
        VStack(alignment: .leading, spacing: 3) {
          ForEach(video.captions.indices, id: \.self) { line in
            Text(video.captions[safe: line] ?? "").font(.caption).foregroundColor(.white.opacity(0.9))
          }
        }.padding(8).background(Color.black.opacity(0.5)).cornerRadius(8)
      } else if !video.transcript.isEmpty {
        Text(video.transcript).font(.caption).foregroundColor(.white.opacity(0.85)).lineLimit(3)
      }
      HStack(spacing: 10) {
        Text("播放 \(video.viewCount) · 点赞 \(video.likeCount + (liked.contains(video.id) ? 1 : 0))")
          .font(.caption2).foregroundColor(.white.opacity(0.7))
        NavigationLink {
          VideoDetailPage(initial: video)
        } label: {
          Text("详情").font(.caption2).foregroundColor(.white.opacity(0.85))
        }
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder private func rail(_ video: StudyVideo) -> some View {
    VStack(spacing: 16) {
      railButton(liked.contains(video.id) ? "heart.fill" : "heart",
        title: "\(video.likeCount + (liked.contains(video.id) ? 1 : 0))") { like(video) }
      railButton("note.text.badge.plus", title: "笔记") { notesFor = video }
      railButton(showCaptions ? "captions.bubble.fill" : "captions.bubble", title: "字幕") {
        showCaptions.toggle()
      }
      if video.isExternal {
        railButton("safari", title: "原站") { videoOpenExternal(video.externalUrl) }
      } else {
        railButton("square.and.arrow.up", title: "打开") {
          Task { await openExport(video) }
        }
      }
    }.frame(width: 56)
  }

  func openExport(_ video: StudyVideo) async {
    do {
      let url = try await m.api.download("/api/videos/\(video.id)/caption", fileExtension: "srt")
      m.shared = SharedFile(url: url)
    } catch { m.failure(error) }
  }

  private func railButton(_ icon: String, title: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      VStack(spacing: 3) {
        Image(systemName: icon).font(.system(size: 24))
        Text(title).font(.caption2)
      }.foregroundColor(.white)
    }.buttonStyle(.plain)
  }

  private var categoryMenu: some View {
    Menu {
      Button("全部推荐") {
        category = ""
        Task { await fetch(from: 0, reset: true) }
      }
      ForEach(categories.indices, id: \.self) { line in
        let name = hfStr(categories[safe: line] ?? [:], "name")
        Button("\(name)（\(hfInt(categories[safe: line] ?? [:], "count"))）") {
          category = name
          Task { await fetch(from: 0, reset: true) }
        }
      }
      if categories.isEmpty { Text("还没有已完成的动画") }
    } label: {
      Image(systemName: "line.3.horizontal.decrease.circle")
    }.accessibilityLabel("按分类筛选")
  }

  @ViewBuilder private func externalStage(_ video: StudyVideo) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 12) {
        HStack(spacing: 8) {
          Image(systemName: video.isExternal ? "link" : "hourglass").font(.title)
          Text(video.isExternal ? "这条视频来自网络" : video.statusLabel).font(.headline)
        }
        Text(video.isExternal ?
          "APP 不代理第三方站点，点「原站」在手机浏览器观看；收藏后会进入推荐流和播放列表。" :
          "动画还在生成，可以先看已完成的其它视频。").font(.footnote)
          .foregroundColor(.secondary)
        if !video.isExternal, video.progress > 0 {
          ProgressView(value: Double(video.progress), total: 100)
          Text(video.stage).font(.caption2).foregroundColor(.secondary)
        }
        if !video.error.isEmpty {
          Text(video.error).font(.caption).foregroundColor(.orange)
        }
        HStack(spacing: 12) {
          if !video.externalUrl.isEmpty {
            Button("打开原站") { videoOpenExternal(video.externalUrl) }
              .buttonStyle(.borderedProminent).tint(videoAccent)
          }
          NavigationLink {
            VideoDetailPage(initial: video)
          } label: {
            Text("详情").font(.footnote)
          }
          NavigationLink {
            VideoCreatePage()
          } label: {
            Text("自己生成一条").font(.footnote)
          }
        }
      }.padding(16).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(red: 0.09, green: 0.13, blue: 0.20)).cornerRadius(16)
    }.padding(.horizontal, 16)
  }

  private var emptyStage: some View {
    VStack(spacing: 14) {
      Image(systemName: "play.tv").font(.system(size: 44)).foregroundColor(.white.opacity(0.6))
      Text("播放列表还是空的").font(.headline).foregroundColor(.white)
      Text(notice.isEmpty ?
        "可以从知识库生成动画讲解，也可以联网搜索题型讲解视频收藏进来。" : notice)
        .font(.footnote).foregroundColor(.white.opacity(0.75)).multilineTextAlignment(.center)
        .padding(.horizontal, 30)
      HStack(spacing: 16) {
        NavigationLink {
          VideoCreatePage()
        } label: {
          Text("生成动画").font(.subheadline).foregroundColor(.white)
            .padding(.horizontal, 16).padding(.vertical, 8).background(videoAccent).cornerRadius(10)
        }
        Button {
          searching = true
        } label: {
          Text("联网搜索").font(.subheadline).foregroundColor(.white)
            .padding(.horizontal, 16).padding(.vertical, 8)
            .background(Color.white.opacity(0.18)).cornerRadius(10)
        }
      }
    }.frame(maxWidth: .infinity)
  }

  func kbNames(_ video: StudyVideo) -> [String] {
    video.kbIds.map { id in m.bases.first(where: { $0.id == id })?.title ?? "" }
      .filter { !$0.isEmpty }
  }
}

// MARK: - 视频笔记（落库到笔记模块，自动关联）

struct VideoNotesPage: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.dismiss) private var dismiss
  let video: StudyVideo
  @State private var items: [StudyNote] = []
  @State private var editor: NoteEditorTarget?
  @State private var busy = false
  @State private var notice = ""

  func reload() async {
    busy = true
    do {
      let data = try await m.api.json("/api/notes/for/video/" + studyEncoded(video.id))
      items = hfRows(data, "items").map(StudyNote.init)
    } catch {
      m.failure(error)
      notice = error.localizedDescription
    }
    busy = false
  }

  var body: some View {
    NavigationView {
      List {
        Section {
          Button {
            editor = NoteEditorTarget(targetType: "video", targetId: video.id,
              label: video.headline,
              preset: "《\(video.headline)》笔记\n")
          } label: {
            Label("给这条视频写笔记", systemImage: "square.and.pencil")
          }
          if !notice.isEmpty { Text(notice).font(.caption).foregroundColor(.orange) }
        }
        ForEach(items) { note in
          Button {
            editor = NoteEditorTarget(targetType: "video", targetId: video.id,
              label: video.headline, note: note)
          } label: {
            VStack(alignment: .leading, spacing: 4) {
              HStack(spacing: 6) {
                Text(note.title).font(.subheadline.bold()).lineLimit(1)
                Spacer()
                Text(note.category.isEmpty ? "未分类" : note.category).font(.caption2)
                  .foregroundColor(.secondary)
              }
              Text(note.content).font(.footnote).foregroundColor(.secondary).lineLimit(3)
              StudyTags(items: note.tags)
            }
          }.buttonStyle(.plain)
        }
        if items.isEmpty && !busy {
          Text("还没有笔记。笔记会同步到「学习 · 笔记」，并按分类和关联回到这条视频。")
            .font(.footnote).foregroundColor(.secondary)
        }
      }.navigationTitle("视频笔记")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          Button("关闭") { dismiss() }
        }
        .task { await reload() }
        .refreshable { await reload() }
        .sheet(item: $editor) { target in
          NoteEditor(targetType: target.targetType, targetId: target.targetId, label: target.label,
            note: target.note, preset: target.preset,
            saved: { Task { await reload() } })
        }
    }.navigationViewStyle(.stack)
  }
}

// MARK: - 联网搜索讲解视频

struct VideoSearchPage: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.dismiss) private var dismiss
  var saved: () -> Void = {}
  @State private var query = ""
  @State private var items: [StudyVideo] = []
  @State private var busy = false
  @State private var notice = ""

  func search() async {
    let keyword = String(query.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
    guard keyword.count >= 2 else {
      notice = "请输入至少 2 个字的知识点或题型，例如「两位数乘法 动画」"
      return
    }
    busy = true
    notice = ""
    do {
      let data = try await m.api.json("/api/videos/search?q=" + studyEncoded(keyword) + "&limit=10")
      items = hfRows(data, "items").map(StudyVideo.init)
      if let warning = data["warning"] as? String, !warning.isEmpty { notice = warning }
      if items.isEmpty, notice.isEmpty { notice = "没有找到视频，换个说法再试。" }
    } catch {
      m.failure(error)
      notice = error.localizedDescription
    }
    busy = false
  }

  func bookmark(_ video: StudyVideo) {
    busy = true
    Task {
      do {
        var body: [String: Any] = [
          "title": video.headline, "url": video.externalUrl,
          "category": video.category.isEmpty ? "网络视频" : video.category,
          "topic": video.topic.isEmpty ? query : video.topic,
          "summary": video.transcript,
        ]
        if !video.kbIds.isEmpty { body["kbIds"] = Array(video.kbIds.prefix(4)) }
        _ = try await m.api.json("/api/videos/external", method: "POST", body: body)
        notice = "已收藏到「\(body["category"] as? String ?? "网络视频")」播放列表"
        saved()
      } catch { m.failure(error) }
      busy = false
    }
  }

  var body: some View {
    List {
      Section {
        HStack {
          TextField("知识点 / 题型，如：两位数乘法 讲解", text: $query).textFieldStyle(.plain)
            .onSubmit { Task { await search() } }
          Button {
            hideKeyboard()
            Task { await search() }
          } label: {
            Image(systemName: "magnifyingglass")
          }
        }.font(.subheadline)
        Text("搜索结果只给出来源页，APP 打开原站观看；收藏后进入分类播放列表和推荐流。")
          .font(.caption2).foregroundColor(.secondary)
        if !notice.isEmpty { Text(notice).font(.caption).foregroundColor(.orange) }
      }
      ForEach(items) { video in
        VStack(alignment: .leading, spacing: 6) {
          Text(video.headline).font(.subheadline.bold()).lineLimit(2)
          if !video.transcript.isEmpty {
            Text(video.transcript).font(.caption).foregroundColor(.secondary).lineLimit(2)
          }
          HStack(spacing: 10) {
            Text(video.hostLabel).font(.caption2).foregroundColor(.secondary)
            if !video.durationLabel.isEmpty {
              Text(video.durationLabel).font(.caption2).foregroundColor(.secondary)
            }
            Spacer()
            Button("打开原站") { videoOpenExternal(video.externalUrl) }.font(.caption)
            Button("收藏") { bookmark(video) }.font(.caption)
              .disabled(video.externalUrl.isEmpty || busy)
          }
        }.padding(.vertical, 3)
      }
      if items.isEmpty, !busy {
        Text("还没有结果。").font(.footnote).foregroundColor(.secondary)
      }
    }.navigationTitle("搜索讲解视频")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        Button("关闭") { dismiss() }
      }
      .overlay {
        if busy { ProgressView() }
      }
  }
}

// MARK: - 播放列表（分类 + 状态）

struct VideoLibraryPage: View {
  @EnvironmentObject var m: HubModel
  @State private var items: [StudyVideo] = []
  @State private var categories: [[String: Any]] = []
  @State private var categorySelected = 0
  @State private var statusSelected = 0
  @State private var busy = false
  @State private var detail: StudyVideo?
  @State private var deleteTarget: StudyVideo?
  @State private var notice = ""

  private let statusTitles = ["全部", "已完成", "生成中", "失败"]
  private let statusValues = ["all", "ready", "queued", "failed"]

  private var path: String {
    var parts = ["limit=60"]
    let status = statusValues[safe: statusSelected] ?? "all"
    if status != "all" { parts.append("status=" + status) }
    if categorySelected > 0, let row = categories[safe: categorySelected - 1] {
      parts.append("category=" + studyEncoded(hfStr(row, "name")))
    }
    return "/api/videos?" + parts.joined(separator: "&")
  }

  func reload() async {
    busy = true
    do {
      let data = try await m.api.json(path)
      items = hfRows(data, "items").map(StudyVideo.init)
      categories = hfRows(data, "categories")
    } catch {
      m.failure(error)
      notice = error.localizedDescription
    }
    busy = false
  }

  func retry(_ video: StudyVideo) {
    busy = true
    Task {
      do {
        let data = try await m.api.json("/api/videos/\(video.id)/retry", method: "POST",
          body: [:])
        if let row = data["video"] as? [String: Any] {
          detail = StudyVideo(row)
        }
        notice = "已重新排队生成"
        await reload()
      } catch { m.failure(error) }
      busy = false
    }
  }

  func remove(_ video: StudyVideo) {
    busy = true
    Task {
      do {
        _ = try await m.api.json("/api/videos/\(video.id)", method: "DELETE")
        await reload()
      } catch { m.failure(error) }
      busy = false
      deleteTarget = nil
    }
  }

  var body: some View {
    List {
      Section {
        StudyChips(titles: statusTitles, selected: $statusSelected)
          .onChange(of: statusSelected) { _ in Task { await reload() } }
        StudyChips(titles: ["全部分类"] + categories.map { hfStr($0, "name") },
          counts: [items.count] + categories.map { hfInt($0, "count") },
          selected: $categorySelected)
          .onChange(of: categorySelected) { _ in Task { await reload() } }
        if !notice.isEmpty { Text(notice).font(.caption).foregroundColor(.orange) }
      }
      ForEach(items) { video in
        VideoRow(video: video, api: m.api) {
          detail = video
        } retry: {
          retry(video)
        } delete: {
          deleteTarget = video
        }
      }
      if items.isEmpty && !busy {
        VStack(alignment: .leading, spacing: 10) {
          Text("这个筛选下还没有视频。").font(.footnote).foregroundColor(.secondary)
          NavigationLink {
            VideoCreatePage()
          } label: {
            Text("生成一条动画讲解").font(.subheadline)
          }
        }
      }
    }.navigationTitle("播放列表")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItemGroup(placement: .navigationBarTrailing) {
          NavigationLink {
            VideoCreatePage()
          } label: {
            Image(systemName: "plus")
          }.accessibilityLabel("生成动画")
        }
      }
      .task {
        if items.isEmpty { await reload() }
      }
      .refreshable { await reload() }
      .overlay {
        if busy && items.isEmpty { ProgressView() }
      }
      .sheet(item: $detail) { video in
        NavigationView {
          VideoDetailPage(initial: video, inSheet: true)
        }.navigationViewStyle(.stack)
      }
      .alert("删除这条视频？", isPresented: Binding(
        get: { deleteTarget != nil },
        set: { if !$0 { deleteTarget = nil } }
      )) {
        Button("取消", role: .cancel) { deleteTarget = nil }
        Button("删除", role: .destructive) {
          if let video = deleteTarget { remove(video) }
        }
      } message: {
        Text("视频文件和字幕会一并从服务器删除，关联的笔记不会被删除。")
      }
  }
}

private struct VideoRow: View {
  let video: StudyVideo
  let api: NativeAPI
  var open: () -> Void
  var retry: () -> Void
  var delete: () -> Void

  var body: some View {
    Button(action: open) {
      HStack(alignment: .top, spacing: 11) {
        cover.frame(width: 74, height: 100).clipShape(RoundedRectangle(cornerRadius: 10))
        VStack(alignment: .leading, spacing: 5) {
          Text(video.headline).font(.subheadline.bold()).lineLimit(2)
          HStack(spacing: 6) {
            Text(video.category.isEmpty ? "未分类" : video.category).font(.caption2)
              .padding(.horizontal, 7).padding(.vertical, 2).background(Color(white: 0.18))
              .cornerRadius(8)
            Text(video.styleLabel).font(.caption2).foregroundColor(.secondary)
            if !video.durationLabel.isEmpty {
              Text(video.durationLabel).font(.caption2).foregroundColor(.secondary)
            }
            Spacer()
          }
          if video.isReady {
            HStack(spacing: 8) {
              Text("播放 \(video.viewCount) · 点赞 \(video.likeCount)").font(.caption2)
                .foregroundColor(.secondary)
              if !video.hasAudio { Text("无旁白").font(.caption2).foregroundColor(.orange) }
            }
          } else if video.isFailed {
            Text(video.error.isEmpty ? "生成失败" : video.error).font(.caption2)
              .foregroundColor(.orange).lineLimit(2)
          } else {
            VStack(alignment: .leading, spacing: 4) {
              Text(video.statusLabel).font(.caption2).foregroundColor(.secondary)
              ProgressView(value: Double(video.progress), total: 100)
            }
          }
          HStack(spacing: 12) {
            if video.isExternal {
              Button("原站") { videoOpenExternal(video.externalUrl) }.font(.caption)
            }
            if video.isFailed { Button("重新生成") { retry() }.font(.caption) }
            Button("删除", role: .destructive) { delete() }.font(.caption)
            Spacer()
          }
        }
      }.padding(.vertical, 3)
    }.buttonStyle(.plain)
  }

  private var cover: some View {
    ZStack {
      LinearGradient(colors: [Color(white: 0.16), Color(white: 0.08)],
        startPoint: .top, endPoint: .bottom)
      if video.playableLocally {
        AsyncImage(url: api.mediaURL("/api/videos/\(video.id)/cover")) { image in
          image.resizable().scaledToFill()
        } placeholder: {
          Image(systemName: "film").font(.title3).foregroundColor(.white.opacity(0.4))
        }
      } else {
        Image(systemName: video.isExternal ? "link" : "hourglass")
          .font(.title3).foregroundColor(.white.opacity(0.5))
      }
    }
  }
}

// MARK: - 单条视频详情

struct VideoDetailPage: View {
  @EnvironmentObject var m: HubModel
  @Environment(\.dismiss) private var dismiss
  var inSheet = false
  @StateObject private var playback = VideoPlayback()
  @State private var video: StudyVideo
  @State private var notes: [StudyNote] = []
  @State private var editor: NoteEditorTarget?
  @State private var busy = false
  @State private var notice = ""

  init(initial: StudyVideo, inSheet: Bool = false) {
    _video = State(initialValue: initial)
    self.inSheet = inSheet
  }

  func reload() async {
    do {
      let data = try await m.api.json("/api/videos/\(video.id)")
      let row = hfDict(data, "video")
      if !hfStr(row, "id").isEmpty { video = StudyVideo(row) }
      let linked = try await m.api.json("/api/notes/for/video/" + studyEncoded(video.id))
      notes = hfRows(linked, "items").map(StudyNote.init)
    } catch { m.failure(error) }
  }

  func start() {
    guard video.playableLocally else { playback.stop(); return }
    playback.load(videoMediaURL(m.api, "/api/videos/\(video.id)/stream"), id: video.id)
  }

  func practiceFrom(_ video: StudyVideo) {
    busy = true
    notice = "正在按这条视频的主题出题…"
    Task {
      do {
        var body: [String: Any] = ["kbIds": Array(video.kbIds.prefix(4)), "count": 5]
        body["focus"] = clipText(video.topic.isEmpty ? video.headline : video.topic, 300)
        let data = try await m.api.json("/api/practice/sets", method: "POST", body: body)
        let made = hfDict(data, "set")
        notice = "已出 \(hfInt(made, "questionCount")) 道题，正在打开「学习 · 针对性练习」"
        m.tab = 5
      } catch {
        m.failure(error)
        notice = error.localizedDescription
      }
      busy = false
    }
  }

  var body: some View {
    List {
      if video.playableLocally {
        Section {
          VideoSurface(player: playback.av, gravity: .resizeAspectFill)
            .frame(height: 260).clipShape(RoundedRectangle(cornerRadius: 12))
            .onTapGesture { playback.toggle() }
          HStack(spacing: 16) {
            Button(playback.playing ? "暂停" : "播放") { playback.toggle() }
            Button {
              Task {
                _ = try? await m.api.json("/api/videos/\(video.id)/event", method: "POST",
                  body: ["kind": "like"])
                await reload()
              }
            } label: {
              Text("点赞 \(video.likeCount)")
            }
            Spacer()
            Text("\(video.durationLabel) · \(video.sizeLabel)").font(.caption)
              .foregroundColor(.secondary)
          }.font(.subheadline)
        }.listRowBackground(Color.clear)
      } else if video.isExternal {
        Section {
          Label("来自 \(video.hostLabel)，APP 打开原站观看", systemImage: "link")
            .font(.subheadline)
          Button("打开原站") { videoOpenExternal(video.externalUrl) }
            .buttonStyle(.borderedProminent).tint(videoAccent)
        }.listRowBackground(Color.clear)
      } else {
        Section {
          Label(video.statusLabel, systemImage: "hourglass")
          if video.progress > 0 { ProgressView(value: Double(video.progress), total: 100) }
          if !video.stage.isEmpty { Text(video.stage).font(.caption).foregroundColor(.secondary) }
          if !video.error.isEmpty { Text(video.error).font(.caption).foregroundColor(.orange) }
          HStack(spacing: 14) {
            Button("重新生成") {
              busy = true
              Task {
                do {
                  let data = try await m.api.json("/api/videos/\(video.id)/retry",
                    method: "POST", body: [:])
                  if !hfDict(data, "video").isEmpty { video = StudyVideo(hfDict(data, "video")) }
                  await reload()
                } catch { m.failure(error) }
                busy = false
              }
            }.disabled(busy)
            Button("刷新进度") { Task { await reload() } }.font(.subheadline)
          }
        }.listRowBackground(Color.clear)
      }
      Section("内容") {
        Text(video.headline).font(.headline)
        if !video.topic.isEmpty { Text(video.topic).font(.footnote).foregroundColor(.secondary) }
        HStack(spacing: 8) {
          Text(video.category.isEmpty ? "未分类" : video.category).font(.caption2)
            .padding(.horizontal, 7).padding(.vertical, 2).background(Color(white: 0.18))
            .cornerRadius(8)
          Text(video.styleLabel).font(.caption2).foregroundColor(.secondary)
          Text("播放 \(video.viewCount)").font(.caption2).foregroundColor(.secondary)
        }
        if !video.kbIds.isEmpty {
          ForEach(video.kbIds, id: \.self) { id in
            Label(m.bases.first(where: { $0.id == id })?.title ?? "已删除的知识库",
              systemImage: "books.vertical").font(.caption)
          }
        }
        if !video.transcript.isEmpty {
          Text(video.transcript).font(.footnote).textSelection(.enabled)
        }
        if !video.captions.isEmpty {
          Button("下载字幕（\(video.captions.count) 段）") {
            Task {
              do {
                m.shared = SharedFile(url: try await m.api.download(
                  "/api/videos/\(video.id)/caption", fileExtension: "srt"))
              } catch { m.failure(error) }
            }
          }.font(.subheadline)
        }
        Button("按主题出 5 道题") { practiceFrom(video) }.disabled(busy || video.kbIds.isEmpty)
          .font(.subheadline)
        if !notice.isEmpty { Text(notice).font(.caption).foregroundColor(.orange) }
      }
      Section("笔记") {
        Button {
          editor = NoteEditorTarget(targetType: "video", targetId: video.id, label: video.headline,
            preset: "《\(video.headline)》笔记\n")
        } label: {
          Label("写笔记", systemImage: "square.and.pencil")
        }
        ForEach(notes) { note in
          Button {
            editor = NoteEditorTarget(targetType: "video", targetId: video.id,
              label: video.headline, note: note)
          } label: {
            VStack(alignment: .leading, spacing: 3) {
              Text(note.title).font(.subheadline)
              Text(note.content).font(.caption).foregroundColor(.secondary).lineLimit(2)
            }
          }.buttonStyle(.plain)
        }
        if notes.isEmpty { Text("还没有笔记").font(.caption).foregroundColor(.secondary) }
      }
      Section {
        Button("删除这条视频", role: .destructive) {
          busy = true
          Task {
            do {
              _ = try await m.api.json("/api/videos/\(video.id)", method: "DELETE")
              if inSheet { dismiss() } else { notice = "已删除" }
            } catch { m.failure(error) }
            busy = false
          }
        }.disabled(busy)
      }
    }.navigationTitle("视频详情")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .navigationBarLeading) {
          if inSheet { Button("关闭") { dismiss() } }
        }
      }
      .task {
        await reload()
        start()
      }
      .onChange(of: video.id) { _ in start() }
      .onDisappear { playback.stop() }
      .sheet(item: $editor) { target in
        NoteEditor(targetType: target.targetType, targetId: target.targetId, label: target.label,
          note: target.note, preset: target.preset,
            saved: { Task { await reload() } })
      }
  }
}

// MARK: - 生成动画

struct VideoCreatePage: View {
  @EnvironmentObject var m: HubModel
  @State private var kbIds: [String] = []
  @State private var topic = ""
  @State private var title = ""
  @State private var category = "知识库动画"
  @State private var style = "anime"
  @State private var sceneCount = 6
  @State private var useMistakes = true
  @State private var material = ""
  @State private var model = ""
  @State private var job: StudyVideo?
  @State private var busy = false
  @State private var notice = ""
  @State private var capabilities: [String: Any] = [:]

  private let styleNames = ["动漫", "卡通", "绘本", "极简"]

  func styleValue(_ name: String) -> String {
    switch name {
      case "动漫": return "anime"
      case "卡通": return "cartoon"
      case "绘本": return "picture-book"
      case "极简": return "minimal"
      default: return "anime"
    }
  }

  func loadCapabilities() async {
    do {
      capabilities = try await m.api.json("/api/videos/capabilities")
    } catch { capabilities = [:] }
  }

  func create() {
    let subject = topic.trimmingCharacters(in: .whitespacesAndNewlines)
    guard subject.count >= 2 else {
      notice = "请先填写要讲解的主题，例如「两位数乘两位数的竖式」"
      return
    }
    busy = true
    notice = ""
    Task {
      do {
        var body: [String: Any] = [
          "kbIds": Array(kbIds.prefix(4)), "topic": clipText(subject, 200),
          "title": title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?
            String(subject.prefix(30)) : clipText(title, 80),
          "category": category.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?
            "知识库动画" : clipText(category, 24),
          "style": style, "sceneCount": sceneCount, "useMistakes": useMistakes,
        ]
        if !material.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          body["material"] = clipText(material, 20_000)
        }
        if !model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          body["model"] = clipText(model, 80)
        }
        let data = try await m.api.json("/api/videos", method: "POST", body: body)
        job = StudyVideo(hfDict(data, "video"))
        notice = "已进入生成队列，可离开本页，稍后在播放列表查看进度。"
        await poll()
      } catch {
        m.failure(error)
        notice = error.localizedDescription
      }
      busy = false
    }
  }

  func poll() async {
    guard let id = job?.id, !id.isEmpty else { return }
    while !Task.isCancelled {
      do {
        let data = try await m.api.json("/api/videos/\(id)")
        let video = StudyVideo(hfDict(data, "video"))
        job = video
        if video.isReady || video.isFailed { return }
      } catch {
        m.failure(error)
        return
      }
      try? await Task.sleep(nanoseconds: 2_000_000_000)
    }
  }

  var body: some View {
    Form {
      Section("主题") {
        TextField("要讲什么，例如：两位数乘两位数的竖式", text: $topic)
        TextField("标题（可选，默认取主题）", text: $title)
        TextField("分类（默认进「知识库动画」）", text: $category)
        StudyKbMenu(ids: $kbIds, limit: 4)
        Toggle("结合最近错题", isOn: $useMistakes)
          .font(.subheadline)
        Text("选好知识库后，脚本、旁白和配图都基于库内资料；不选则按主题联网生成。")
          .font(.caption2).foregroundColor(.secondary)
      }
      Section("画面与时长") {
        Picker("风格", selection: $style) {
          ForEach(styleNames, id: \.self) { name in
            Text(name).tag(styleValue(name))
          }
        }
        Stepper(value: $sceneCount, in: 2...12) {
          Text("分镜数：\(sceneCount) 段（约 \(studyDuration(sceneCount * 5000))）")
        }.font(.subheadline)
      }
      Section("补充素材（可选）") {
        TextEditor(text: $material).frame(minHeight: 90).font(.subheadline)
          .accessibilityLabel("补充素材")
        TextField("模型（留空用默认讲解模型）", text: $model)
      }
      Section {
        Button(action: create) {
          HStack {
            Spacer()
            if busy { ProgressView() }
            Text(job == nil ? "生成动画讲解" : "重新生成一条").fontWeight(.semibold)
            Spacer()
          }
        }.disabled(busy)
        if let warning = capabilitiesWarning {
          Label(warning, systemImage: "exclamationmark.triangle")
            .font(.caption).foregroundColor(.orange)
        }
        if !notice.isEmpty { Text(notice).font(.caption).foregroundColor(.secondary) }
      }
      if let job {
        Section("生成进度") {
          HStack(spacing: 8) {
            Text(job.statusLabel).font(.subheadline)
            Spacer()
            Text("\(job.progress)%").font(.caption).foregroundColor(.secondary)
          }
          ProgressView(value: Double(job.progress), total: 100)
          if !job.stage.isEmpty { Text(job.stage).font(.caption).foregroundColor(.secondary) }
          if !job.error.isEmpty { Text(job.error).font(.caption).foregroundColor(.orange) }
          if job.isReady {
            NavigationLink {
              VideoDetailPage(initial: job)
            } label: {
              Label("看这条动画", systemImage: "play.rectangle")
            }
            Button("去推荐流刷视频") {
              m.tab = 6
            }.font(.subheadline)
          }
        }
      }
    }.navigationTitle("生成动画讲解")
      .navigationBarTitleDisplayMode(.inline)
      .onAppear {
        if m.bases.isEmpty { Task { await m.loadBases() } }
        Task { await loadCapabilities() }
      }
  }

  private var capabilitiesWarning: String? {
    guard !capabilities.isEmpty else { return nil }
    let ffmpeg = hfDict(capabilities, "ffmpeg")
    if !hfBool(ffmpeg, "available") {
      let reason = hfStr(ffmpeg, "reason")
      return "服务器缺少 ffmpeg，合成会失败。" + (reason.isEmpty ? "" : reason)
    }
    let illustration = hfDict(capabilities, "illustration")
    if !hfBool(illustration, "configured") {
      return "未配置插图模型，将使用内置分镜画面（文字卡 + 田字格等）。"
    }
    return nil
  }
}
