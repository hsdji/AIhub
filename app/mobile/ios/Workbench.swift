import SwiftUI
import WebKit

@MainActor final class WorkbenchModel: NSObject, ObservableObject, WKNavigationDelegate {
  let api: NativeAPI
  let initialPath: String
  let web: WKWebView
  @Published var error = ""
  var export: ((URL) -> Void)?
  init(api: NativeAPI, path: String) {
    self.api = api
    initialPath = path
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    web = WKWebView(frame: .zero, configuration: config)
    super.init()
    web.navigationDelegate = self
    web.customUserAgent = (web.customUserAgent ?? "Mozilla/5.0 Mobile") + " AIHubNative/0.7.0"
    Task {
      guard let cookie = api.webCookie(), let url = URL(string: NativeAPI.server + path) else {
        error = "登录已过期，请重新登录"
        return
      }
      await web.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
      web.load(URLRequest(url: url))
    }
  }
  static func trusted(_ url: URL) -> Bool {
    guard let root = URL(string: NativeAPI.server) else { return false }
    return url.scheme == root.scheme && url.host == root.host && url.port == root.port
      && url.user == nil && url.password == nil
  }
  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url else {
      decisionHandler(.cancel)
      return
    }
    guard Self.trusted(url) else {
      if action.navigationType == .linkActivated, ["https", "http"].contains(url.scheme ?? "") {
        UIApplication.shared.open(url)
      }
      decisionHandler(.cancel)
      return
    }
    if url.path.hasPrefix("/api/"),
      url.path.hasSuffix("/export") || url.path.hasSuffix(".pdf")
        || url.path.hasPrefix("/api/exports/") || url.path == "/api/settings/backup"
    {
      export?(url)
      decisionHandler(.cancel)
      return
    }
    if action.targetFrame == nil {
      webView.load(action.request)
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }
  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError err: Error
  ) {
    if (err as NSError).code != NSURLErrorCancelled { error = "加载失败：" + err.localizedDescription }
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { error = "" }
  func close() {
    web.stopLoading()
    web.navigationDelegate = nil
    export = nil
  }
}
struct WorkbenchSurface: UIViewRepresentable {
  let model: WorkbenchModel
  func makeUIView(context: Context) -> WKWebView { model.web }
  func updateUIView(_ uiView: WKWebView, context: Context) {}
}
struct WorkbenchPage: View {
  @StateObject private var model: WorkbenchModel
  @EnvironmentObject var hub: HubModel
  init(api: NativeAPI, path: String = "/") {
    _model = StateObject(wrappedValue: WorkbenchModel(api: api, path: path))
  }
  var body: some View {
    VStack(spacing: 0) {
      if !model.error.isEmpty {
        Text(model.error).font(.caption).foregroundColor(.orange).padding(8)
      }
      WorkbenchSurface(model: model)
    }.navigationTitle("完整工作台").navigationBarTitleDisplayMode(.inline).toolbar {
      ToolbarItemGroup(placement: .navigationBarTrailing) {
        Button("后退") { if model.web.canGoBack { model.web.goBack() } }
        Button("刷新") { model.web.reload() }
      }
    }.onAppear {
      model.web.navigationDelegate = model
      model.export = { url in
        let epoch = hub.sessionEpoch
        Task {
          do {
            let file = try await model.api.download(
              url.path + (url.query.map { "?" + $0 } ?? ""),
              fileExtension: url.path.hasSuffix("/backup")
                ? "db" : url.path.hasSuffix("/export") ? "md" : "pdf")
            if epoch == hub.sessionEpoch { hub.shared = SharedFile(url: file) }
          } catch { if epoch == hub.sessionEpoch { hub.failure(error) } }
        }
      }
    }.onDisappear {
      model.close()
      Task {
        await hub.bootstrap()
        if model.initialPath.hasPrefix("/chat"), let id = hub.conversationID, hub.signedIn,
          !hub.running
        {
          await hub.open(id)
        }
      }
    }
  }
}
