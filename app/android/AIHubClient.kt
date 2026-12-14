package aihub.client

import org.json.JSONObject
import org.json.JSONArray
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

/** Call from a background dispatcher. Keep a single instance per signed-in account.
 * Tokens are kept in memory only; integrate Android Keystore-backed storage in the host app.
 */
class AIHubClient(serverUrl: String) {
    private val base = serverUrl.trimEnd('/')
    @Volatile private var token: String? = null
    init { require(URL(base).protocol == "https") { "Use an HTTPS server URL" } }
    class ApiException(val status: Int, message: String): Exception(message)
    private fun connection(path: String, method: String, contentType: String): HttpURLConnection {
        return (URL("$base/api/$path").openConnection() as HttpURLConnection).apply {
            requestMethod = method; connectTimeout = 15000; readTimeout = 180000
            instanceFollowRedirects = false
            setRequestProperty("Content-Type", contentType)
            setRequestProperty("Cookie", "")
            token?.let { setRequestProperty("Authorization", "Bearer $it") }
        }
    }
    private fun request(path: String, method: String = "GET", data: ByteArray? = null, contentType: String = "application/json"): JSONObject {
        val c = connection(path, method, contentType)
        try {
            if (data != null) { c.doOutput = true; c.outputStream.use { it.write(data) } }
            val status = c.responseCode
            val text = (if (status in 200..299) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: "{}"
            val result = try { JSONObject(text) } catch (_: Exception) { JSONObject() }
            if (status !in 200..299) { if (status == 401) token = null; throw ApiException(status, result.optString("error", "Request failed")) }
            return result
        } finally { c.disconnect() }
    }
    fun login(username: String, password: String) {
        token = request("auth/token", "POST", JSONObject().put("username", username).put("password", password).toString().toByteArray()).getString("accessToken")
    }
    fun register(username: String, password: String) {
        request("auth/register", "POST", JSONObject().put("username", username).put("password", password).toString().toByteArray())
        login(username, password)
    }
    fun refresh() { token = request("auth/refresh", "POST", "{}".toByteArray()).getString("accessToken") }
    fun logout() { try { request("auth/logout", "POST", "{}".toByteArray()) } finally { token = null } }
    fun currentUser(): JSONObject = request("auth/me")
    fun knowledgeBases(): JSONObject = request("knowledge-bases")
    fun conversations(): JSONObject = request("conversations")
    fun conversation(id: String): JSONObject = request("conversations/$id")
    fun saveText(knowledgeBaseId: String, title: String, text: String): JSONObject = request("knowledge-bases/$knowledgeBaseId/documents", "POST", JSONObject().put("title",title).put("content",text).put("sourceName","照片 OCR").toString().toByteArray())
    fun uploadPhoto(jpeg: ByteArray, knowledgeBaseId: String? = null): JSONObject {
        require(jpeg.size <= 12 * 1024 * 1024) { "Photo exceeds 12MB" }
        val boundary = UUID.randomUUID().toString()
        val head = "--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"photo.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n".toByteArray()
        val data = head + jpeg + "\r\n--$boundary--\r\n".toByteArray()
        val path = knowledgeBaseId?.let { "knowledge-bases/$it/documents" } ?: "ocr"
        return request(path, "POST", data, "multipart/form-data; boundary=$boundary")
    }
    fun chat(message: String, conversationId: String? = null, knowledgeBaseIds: List<String> = emptyList(), onEvent: (JSONObject) -> Unit) {
        val c = connection("chat/stream", "POST", "application/json")
        try {
            val data = JSONObject().put("message", message).put("useKnowledge", knowledgeBaseIds.isNotEmpty()).put("kbIds", JSONArray(knowledgeBaseIds))
            conversationId?.let { data.put("conversationId", it) }
            c.doOutput = true; c.outputStream.use { it.write(data.toString().toByteArray()) }
            if (c.responseCode != 200) throw ApiException(c.responseCode, "Chat request failed")
            var complete = false
            c.inputStream.bufferedReader().useLines { lines -> lines.filter { it.startsWith("data:") }.forEach { line ->
                val event = JSONObject(line.removePrefix("data:").trim()); onEvent(event)
                if (event.optString("type") == "done") complete = true
            } }
            if (!complete) throw ApiException(502, "Stream interrupted; reload the conversation to recover progress")
        } finally { c.disconnect() }
    }
    fun stop(messageId: String) { request("chat/stop", "POST", JSONObject().put("messageId", messageId).toString().toByteArray()) }
}
