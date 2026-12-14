import Foundation
import Security

struct HubError: LocalizedError {
  let status: Int
  let message: String
  var errorDescription: String? { message }
}
final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) { completionHandler(nil) }
}
/// Deliberately supports the owner's existing HTTP server and Cookie-only login.
final class NativeAPI {
  static let server = "http://123.57.62.152:3001"
  private let delegate = NoRedirect()
  private lazy var session: URLSession = {
    let c = URLSessionConfiguration.ephemeral
    c.httpShouldSetCookies = false
    c.httpCookieStorage = nil
    c.timeoutIntervalForRequest = 180
    c.timeoutIntervalForResource = 900
    return URLSession(configuration: c, delegate: delegate, delegateQueue: nil)
  }()
  private let lock = NSLock()
  private var value: String = ""
  init() {
    var result: CFTypeRef?
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "AIHubNative",
      kSecAttrAccount as String: Self.server, kSecReturnData as String: true,
    ]
    if SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
      let data = result as? Data
    {
      value = String(data: data, encoding: .utf8) ?? ""
    }
  }
  func webCookie() -> HTTPCookie? {
    lock.lock()
    defer { lock.unlock() }
    let pair = value.split(separator: "=", maxSplits: 1).map(String.init)
    guard pair.count == 2, let root = URL(string: Self.server), let host = root.host else {
      return nil
    }
    return HTTPCookie(properties: [
      .domain: host, .path: "/", .name: pair[0], .value: pair[1],
      HTTPCookiePropertyKey("HttpOnly"): "TRUE",
    ])
  }
  var hasSession: Bool {
    lock.lock()
    defer { lock.unlock() }
    return !value.isEmpty
  }
  /// 会话令牌本体；播放器与图片控件带不了 Cookie，只能走 ?t= 只读令牌
  func mediaToken() -> String {
    lock.lock()
    defer { lock.unlock() }
    let pair = value.split(separator: "=", maxSplits: 1).map(String.init)
    return pair.count == 2 ? pair[1] : ""
  }
  /// 服务端只对媒体路径放开 ?t=：视频流/封面/字幕、错题配图、导出件
  func mediaURL(_ path: String) -> URL? {
    guard path.hasPrefix("/api/"), !path.contains(".."), !path.contains("\\"),
      let url = URL(string: Self.server + path)
    else { return nil }
    let token = mediaToken()
    guard token.count >= 16, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
    else { return url }
    var items = parts.queryItems ?? []
    items.append(URLQueryItem(name: "t", value: token))
    parts.queryItems = items
    return parts.url
  }
  func save(_ cookie: String) throws {
    lock.lock()
    defer { lock.unlock() }
    let key: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "AIHubNative",
      kSecAttrAccount as String: Self.server,
    ]
    SecItemDelete(key as CFDictionary)
    if !cookie.isEmpty {
      var item = key
      item[kSecValueData as String] = Data(cookie.utf8)
      item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      let status = SecItemAdd(item as CFDictionary, nil)
      guard status == errSecSuccess else {
        throw HubError(status: Int(status), message: "无法安全保存登录（\(status)）")
      }
    }
    value = cookie
  }
  private func request(
    _ path: String, method: String = "GET", data: Data? = nil, type: String = "application/json"
  ) throws -> URLRequest {
    guard path.hasPrefix("/api/"), !path.contains(".."), !path.contains("\\"),
      let url = URL(string: Self.server + path), url.host == "123.57.62.152", url.port == 3001
    else { throw HubError(status: 0, message: "无效接口地址") }
    var r = URLRequest(url: url)
    r.httpMethod = method
    r.httpBody = data
    r.httpShouldHandleCookies = false
    r.setValue(type, forHTTPHeaderField: "Content-Type")
    lock.lock()
    let cookie = value
    lock.unlock()
    if !cookie.isEmpty { r.setValue(cookie, forHTTPHeaderField: "Cookie") }
    return r
  }
  private func check(_ response: URLResponse, data: Data) throws {
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    if !(200..<300).contains(status) {
      if status == 401 { try? save("") }
      let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      throw HubError(
        status: status,
        message: json?["error"] as? String
          ?? (status == 404 ? "服务器尚未提供此功能，请升级 AI Hub 服务端" : "请求失败（\(status)）"))
    }
    if let http = response as? HTTPURLResponse, let url = response.url {
      let fields = http.allHeaderFields.reduce(into: [String: String]()) { out, pair in
        out[String(describing: pair.key)] = String(describing: pair.value)
      }
      if let cookie = HTTPCookie.cookies(withResponseHeaderFields: fields, for: url).first(where: {
        $0.name == "aihub_session"
      }) {
        try save("\(cookie.name)=\(cookie.value)")
      }
    }
  }
  func json(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws
    -> [String: Any]
  {
    let data = try body.map { try JSONSerialization.data(withJSONObject: $0) }
    let (bytes, response) = try await session.data(for: request(path, method: method, data: data))
    try check(response, data: bytes)
    return (try JSONSerialization.jsonObject(with: bytes)) as? [String: Any] ?? [:]
  }
  /// 服务端返回纯文本的接口（练习集 Markdown 导出等）
  func text(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws
    -> String
  {
    let data = try body.map { try JSONSerialization.data(withJSONObject: $0) }
    let (bytes, response) = try await session.data(for: request(path, method: method, data: data))
    try check(response, data: bytes)
    return String(data: bytes, encoding: .utf8) ?? ""
  }
  func photo(_ jpeg: Data, path: String = "/api/ocr") async throws -> [String: Any] {
    guard jpeg.count <= 12 * 1024 * 1024 else {
      throw HubError(status: 413, message: "照片最大 12MB，请压缩后重试")
    }
    let boundary = UUID().uuidString
    var data = Data(
      "--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"photo.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n"
        .utf8)
    data.append(jpeg)
    data.append(Data("\r\n--\(boundary)--\r\n".utf8))
    let (bytes, response) = try await session.data(
      for: request(
        path, method: "POST", data: data, type: "multipart/form-data; boundary=\(boundary)"))
    try check(response, data: bytes)
    return (try JSONSerialization.jsonObject(with: bytes)) as? [String: Any] ?? [:]
  }
  func upload(kb: String?, url: URL, path: String? = nil, fields: [String: String] = [:]) async throws
    -> [String: Any]
  {
    let limit = (kb == nil ? 12 : 50) * 1024 * 1024
    let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    guard size <= limit else { throw HubError(status: 413, message: "文件超过大小限制") }
    let bytes = try Data(contentsOf: url)
    guard bytes.count <= (kb == nil ? 12 : 50) * 1024 * 1024 else {
      throw HubError(status: 413, message: "文件最大 50MB")
    }
    let boundary = UUID().uuidString
    let name = url.lastPathComponent.replacingOccurrences(of: "\"", with: "_").replacingOccurrences(
      of: "\r", with: "_"
    ).replacingOccurrences(of: "\n", with: "_")
    var data = Data()
    // 普通表单字段（如 kbId）由 multer 放进 req.body，空值直接跳过
    for (key, value) in fields where !value.isEmpty {
      data.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(key)\"\r\n\r\n\(value)\r\n".utf8))
    }
    data.append(Data(
      "--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(name)\"\r\nContent-Type: application/octet-stream\r\n\r\n"
        .utf8))
    data.append(bytes)
    data.append(Data("\r\n--\(boundary)--\r\n".utf8))
    let (responseData, response) = try await session.data(
      for: request(
        path ?? kb.map { "/api/knowledge-bases/\($0)/documents" } ?? "/api/chat/attachments",
        method: "POST", data: data,
        type: "multipart/form-data; boundary=\(boundary)"))
    try check(response, data: responseData)
    return (try JSONSerialization.jsonObject(with: responseData)) as? [String: Any] ?? [:]
  }
  func stream(_ payload: [String: Any], path: String = "/api/chat/stream", event: @escaping ([String: Any]) async -> Void) async throws
  {
    let (bytes, response) = try await session.bytes(
      for: request(
        path, method: "POST", data: JSONSerialization.data(withJSONObject: payload)))
    guard (response as? HTTPURLResponse)?.statusCode == 200 else {
      var body = Data()
      for try await byte in bytes {
        try Task.checkCancellation()
        if body.count < 32768 { body.append(byte) } else { break }
      }
      try check(response, data: body)
      return
    }
    var pending = ""
    var completed = false
    func emit(_ text: String) async throws {
      guard let object = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
      else { return }
      if object["type"] as? String == "done" { completed = true }
      await event(object)
    }
    // AsyncBytes.lines omits empty lines on some runtimes; SSE frame boundaries must survive.
    var lineBytes = Data()
    func consumeLine() async throws {
      if lineBytes.last == 13 { lineBytes.removeLast() }
      guard let line = String(data: lineBytes, encoding: .utf8) else {
        throw HubError(status: 502, message: "流式消息编码错误")
      }
      lineBytes.removeAll(keepingCapacity: true)
      if line.isEmpty && !pending.isEmpty {
        try await emit(pending)
        pending = ""
      } else if line.hasPrefix("data:") {
        if !pending.isEmpty { pending += "\n" }
        let field = line.dropFirst(5)
        pending += field.first == " " ? String(field.dropFirst()) : String(field)
        if pending.utf8.count > 4 * 1024 * 1024 { throw HubError(status: 502, message: "流式消息过大") }
      }
    }
    for try await byte in bytes {
      try Task.checkCancellation()
      if byte == 10 {
        try await consumeLine()
      } else {
        lineBytes.append(byte)
        if lineBytes.count > 4 * 1024 * 1024 { throw HubError(status: 502, message: "流式消息过大") }
      }
    }
    if !lineBytes.isEmpty { try await consumeLine() }
    if !pending.isEmpty { try await emit(pending) }
    if !completed { throw HubError(status: 502, message: "连接中断，已保留部分回答；请从历史会话恢复查看") }
  }
  func imageData(id: String) async throws -> Data {
    let (data, response) = try await session.data(for: request("/api/chat/images/\(studyEncoded(id))"))
    try check(response, data: data)
    return data
  }
  func download(_ path: String, fileExtension: String = "pdf") async throws -> URL {
    let (url, response) = try await session.download(for: request(path))
    try check(response, data: Data())
    let destination = FileManager.default.temporaryDirectory.appendingPathComponent(
      UUID().uuidString
        + (["md", "db", "json", "txt", "zip"].contains(fileExtension)
          ? "." + fileExtension : ".pdf"))
    try FileManager.default.moveItem(at: url, to: destination)
    return destination
  }
}
