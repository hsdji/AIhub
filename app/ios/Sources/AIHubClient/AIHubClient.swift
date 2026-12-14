import Foundation
import Security

public struct AIHubError: Error { public let status: Int; public let message: String }
/// Native API adapter. The server URL must point to the same HTTPS AI Hub used by Web.
public actor AIHubClient {
    private let baseURL: URL
    private let session: URLSession
    private let account: String
    public init(baseURL: URL, session: URLSession = .shared) throws {
        guard baseURL.scheme == "https", baseURL.host != nil, baseURL.query == nil else { throw AIHubError(status: 0, message: "Use an HTTPS server URL") }
        self.baseURL = baseURL; self.session = session
        self.account = baseURL.absoluteString
    }
    private func storedToken() -> String? {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "AIHub", kSecAttrAccount as String: account, kSecReturnData as String: true]
        var value: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &value) == errSecSuccess, let data = value as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
    private func saveToken(_ token: String?) throws {
        let key: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "AIHub", kSecAttrAccount as String: account]
        SecItemDelete(key as CFDictionary)
        if let token {
            var item = key; item[kSecValueData as String] = Data(token.utf8); item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let status = SecItemAdd(item as CFDictionary, nil)
            guard status == errSecSuccess else { throw AIHubError(status: Int(status), message: "Could not store session securely") }
        }
    }
    private func request(_ path: String, method: String = "GET", body: Data? = nil, contentType: String = "application/json") -> URLRequest {
        var req = URLRequest(url: baseURL.appendingPathComponent("api").appendingPathComponent(path))
        req.httpMethod = method; req.httpBody = body; req.timeoutInterval = 180; req.httpShouldHandleCookies = false
        req.setValue(contentType, forHTTPHeaderField: "Content-Type")
        if let token = storedToken() { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        return req
    }
    private func send(_ req: URLRequest) async throws -> [String: Any] {
        let (data, response) = try await session.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let result = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        guard (200..<300).contains(status) else {
            if status == 401 { try? saveToken(nil) }
            throw AIHubError(status: status, message: result["error"] as? String ?? "Request failed")
        }
        return result
    }
    public func login(username: String, password: String) async throws {
        let data = try JSONSerialization.data(withJSONObject: ["username": username, "password": password])
        let result = try await send(request("auth/token", method: "POST", body: data))
        guard let token = result["accessToken"] as? String else { throw AIHubError(status: 0, message: "Missing access token") }
        try saveToken(token)
    }
    public func register(username: String, password: String) async throws {
        let data = try JSONSerialization.data(withJSONObject: ["username": username, "password": password])
        _ = try await send(request("auth/register", method: "POST", body: data))
        try await login(username: username, password: password)
    }
    public func refresh() async throws {
        let result = try await send(request("auth/refresh", method: "POST"))
        guard let token = result["accessToken"] as? String else { throw AIHubError(status: 0, message: "Missing refreshed token") }
        try saveToken(token)
    }
    public func logout() async throws {
        defer { try? saveToken(nil) }
        _ = try await send(request("auth/logout", method: "POST"))
    }
    public func currentUser() async throws -> [String: Any] { try await send(request("auth/me")) }
    public func knowledgeBases() async throws -> [String: Any] { try await send(request("knowledge-bases")) }
    public func conversations() async throws -> [String: Any] { try await send(request("conversations")) }
    public func conversation(id: String) async throws -> [String: Any] { try await send(request("conversations/\(id)")) }
    public func saveText(knowledgeBaseID: String, title: String, text: String) async throws -> [String: Any] {
        try await send(request("knowledge-bases/\(knowledgeBaseID)/documents", method: "POST", body: try JSONSerialization.data(withJSONObject: ["title": title, "content": text, "sourceName": "照片 OCR"])))
    }
    /// Convert camera output/HEIC to JPEG on device before upload; the server enforces 12MB.
    public func uploadPhoto(_ jpeg: Data, knowledgeBaseID: String? = nil) async throws -> [String: Any] {
        guard jpeg.count <= 12 * 1024 * 1024 else { throw AIHubError(status: 413, message: "Photo exceeds 12MB") }
        let boundary = UUID().uuidString
        var data = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"photo.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n".utf8)
        data.append(jpeg); data.append(Data("\r\n--\(boundary)--\r\n".utf8))
        let path = knowledgeBaseID.map { "knowledge-bases/\($0)/documents" } ?? "ocr"
        return try await send(request(path, method: "POST", body: data, contentType: "multipart/form-data; boundary=\(boundary)"))
    }
    /// Emits each SSE JSON data payload; cancellation of transport alone does not stop generation.
    public func chat(message: String, conversationID: String? = nil, knowledgeBaseIDs: [String] = [], onEvent: @Sendable (String) -> Void) async throws {
        var payload: [String: Any] = ["message": message, "kbIds": knowledgeBaseIDs, "useKnowledge": !knowledgeBaseIDs.isEmpty]
        if let conversationID { payload["conversationId"] = conversationID }
        let req = request("chat/stream", method: "POST", body: try JSONSerialization.data(withJSONObject: payload))
        let (bytes, response) = try await session.bytes(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw AIHubError(status: status, message: "Chat request failed") }
        var completed = false
        for try await line in bytes.lines where line.hasPrefix("data:") {
            let data = String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces)
            onEvent(data)
            if let object = try? JSONSerialization.jsonObject(with: Data(data.utf8)) as? [String: Any], object["type"] as? String == "done" { completed = true }
        }
        if !completed { throw AIHubError(status: 502, message: "Stream interrupted; reload the conversation to recover progress") }
    }
    public func stop(messageID: String) async throws { _ = try await send(request("chat/stop", method: "POST", body: try JSONSerialization.data(withJSONObject: ["messageId": messageID]))) }
}
