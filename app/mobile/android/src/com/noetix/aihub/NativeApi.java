package com.noetix.aihub;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.*;
import java.net.*;
import java.security.KeyStore;
import java.util.*;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.*;

/** Single trusted origin; native sessions also work with older Cookie-only AI Hub servers. */
final class NativeApi {
  static final String SERVER = "http://123.57.62.152:3001";
  private final SharedPreferences prefs;
  private volatile String cookie = "";

  static class Failure extends Exception {
    final int status;

    Failure(int status, String message) {
      super(message);
      this.status = status;
    }
  }

  interface Event {
    void receive(JSONObject event) throws Exception;
  }

  NativeApi(Context context) {
    prefs = context.getSharedPreferences("native-session", 0);
    try {
      String[] parts = prefs.getString("session", "").split(":");
      if (parts.length == 2) {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(parts[0], 0)));
        cookie = new String(c.doFinal(Base64.decode(parts[1], 0)), "UTF-8");
      }
    } catch (Exception e) {
      prefs.edit().clear().apply();
    }
  }

  private javax.crypto.SecretKey key() throws Exception {
    KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
    ks.load(null);
    if (!ks.containsAlias("aihub-session")) {
      KeyGenerator gen = KeyGenerator.getInstance("AES", "AndroidKeyStore");
      gen.init(
          new KeyGenParameterSpec.Builder(
                  "aihub-session", KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
              .setBlockModes("GCM")
              .setEncryptionPaddings("NoPadding")
              .build());
      gen.generateKey();
    }
    return (javax.crypto.SecretKey) ks.getKey("aihub-session", null);
  }

  private synchronized void store(String value) throws Exception {
    if (value.isEmpty()) {
      cookie = "";
      prefs.edit().clear().apply();
      return;
    }
    Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
    c.init(Cipher.ENCRYPT_MODE, key());
    String encrypted =
        Base64.encodeToString(c.getIV(), 2)
            + ":"
            + Base64.encodeToString(c.doFinal(value.getBytes("UTF-8")), 2);
    if (!prefs.edit().putString("session", encrypted).commit())
      throw new IOException("无法安全保存登录，请重试");
    cookie = value;
  }

  String sessionCookie() {
    return cookie;
  }

  /** Read-only token for media URLs; VideoView cannot send Cookie headers. Never logged. */
  String mediaToken() {
    for (String key : new String[] {"aihub_session=", "session=", "sid="}) {
      int at = cookie.indexOf(key);
      if (at >= 0) return cookie.substring(at + key.length()).split(";", 2)[0].trim();
    }
    return "";
  }

  /** Absolute address of a server media path, carrying the session token in the query. */
  String mediaUrl(String path) {
    if (!path.startsWith("/api/") || path.contains("..")) return "";
    String token = mediaToken();
    return SERVER + path + (token.isEmpty() ? "" : (path.indexOf('?') >= 0 ? "&" : "?") + "t=" + token);
  }

  boolean hasSession() {
    return !cookie.isEmpty();
  }

  void clear() {
    try {
      store("");
    } catch (Exception ignored) {
    }
  }

  private HttpURLConnection open(String path, String method, String contentType) throws Exception {
    if (!path.startsWith("/api/")
        || path.contains("..")
        || path.contains("\\")
        || path.contains("\r")
        || path.contains("\n")) throw new IOException("无效接口地址");
    HttpURLConnection c = (HttpURLConnection) new URL(SERVER + path).openConnection();
    c.setRequestMethod(method);
    c.setConnectTimeout(15000);
    c.setReadTimeout(180000);
    c.setInstanceFollowRedirects(false);
    c.setRequestProperty("Content-Type", contentType);
    c.setRequestProperty("Cookie", cookie);
    return c;
  }

  private void cookies(HttpURLConnection c) throws Exception {
    for (Map.Entry<String, List<String>> h : c.getHeaderFields().entrySet()) {
      if ("Set-Cookie".equalsIgnoreCase(h.getKey())) {
        for (String v : h.getValue()) {
          String pair = v.split(";", 2)[0];
          // Server currently issues exactly one HttpOnly session cookie.
          if (pair.startsWith("aihub_session=")
              || pair.startsWith("session=")
              || pair.startsWith("sid=")) store(pair);
        }
      }
    }
  }

  private byte[] read(InputStream input, int limit) throws Exception {
    if (input == null) return new byte[0];
    try (InputStream in = input;
        ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      byte[] b = new byte[8192];
      int n;
      while ((n = in.read(b)) != -1) {
        if (out.size() + n > limit) throw new IOException("文件过大");
        out.write(b, 0, n);
      }
      return out.toByteArray();
    }
  }

  JSONObject request(String path) throws Exception {
    return request(path, "GET", null);
  }

  JSONObject request(String path, String method, JSONObject json) throws Exception {
    return send(
        path, method, json == null ? null : json.toString().getBytes("UTF-8"), "application/json");
  }

  private JSONObject send(String path, String method, byte[] data, String type) throws Exception {
    return send(path, method, data, type, null);
  }

  private JSONObject send(
      String path, String method, byte[] data, String type, StreamControl control)
      throws Exception {
    HttpURLConnection c = open(path, method, type);
    if (control != null) {
      control.connection = c;
      if (control.cancelled) {
        c.disconnect();
        throw new IOException("已停止识别");
      }
    }
    try {
      if (data != null) {
        c.setDoOutput(true);
        try (OutputStream out = c.getOutputStream()) {
          out.write(data);
        }
      }
      int status = c.getResponseCode();
      String body =
          new String(
              read(
                  status >= 200 && status < 300 ? c.getInputStream() : c.getErrorStream(),
                  16 * 1024 * 1024),
              "UTF-8");
      JSONObject result;
      try {
        result = new JSONObject(body);
      } catch (Exception e) {
        result = new JSONObject();
      }
      if (status < 200 || status >= 300) {
        if (status == 401) clear();
        throw new Failure(
            status,
            result.optString(
                "error", status == 404 ? "服务器尚未提供此功能，请升级 AI Hub 服务端" : "请求失败（" + status + "）"));
      }
      cookies(c);
      return result;
    } finally {
      c.disconnect();
    }
  }

  JSONObject login(String name, String password) throws Exception {
    return request(
        "/api/auth/login",
        "POST",
        new JSONObject().put("username", name).put("password", password));
  }

  void logout() throws Exception {
    try {
      request("/api/auth/logout", "POST", new JSONObject());
    } finally {
      clear();
    }
  }

  JSONObject photo(byte[] jpeg) throws Exception {
    return photo(jpeg, null);
  }

  JSONObject photo(byte[] jpeg, StreamControl control) throws Exception {
    if (jpeg.length > 12 * 1024 * 1024) throw new IOException("照片最大 12MB，请压缩后重试");
    String boundary = UUID.randomUUID().toString();
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    out.write(
        ("--"
                + boundary
                + "\r\n"
                + "Content-Disposition: form-data; name=\"file\"; filename=\"photo.jpg\"\r\n"
                + "Content-Type: image/jpeg\r\n\r\n")
            .getBytes("UTF-8"));
    out.write(jpeg);
    out.write(("\r\n--" + boundary + "--\r\n").getBytes("UTF-8"));
    return send(
        "/api/ocr",
        "POST",
        out.toByteArray(),
        "multipart/form-data; boundary=" + boundary,
        control);
  }

  JSONObject upload(String kb, String name, String mime, byte[] bytes) throws Exception {
    return uploadTo(
        kb == null ? "/api/chat/attachments" : "/api/knowledge-bases/" + kb + "/documents",
        name,
        mime,
        bytes);
  }

  JSONObject uploadTo(String path, String name, String mime, byte[] bytes) throws Exception {
    return uploadTo(path, name, mime, bytes, null);
  }

  /**
   * 除文件外再带几个普通表单字段（成对的 key、value，如 kbId），服务端 multer 会放进 req.body。
   */
  JSONObject uploadTo(String path, String name, String mime, byte[] bytes, String[] fields)
      throws Exception {
    if (bytes.length > 12 * 1024 * 1024 && !path.startsWith("/api/knowledge-bases/"))
      throw new IOException("聊天附件最大 12MB");
    String boundary = UUID.randomUUID().toString();
    String filename =
        name.replace((char) 13, '_')
            .replace((char) 10, '_')
            .replace((char) 34, '_')
            .replace((char) 92, '_');
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    if (fields != null)
      for (int i = 0; i + 1 < fields.length; i += 2) {
        if (fields[i + 1] == null || fields[i + 1].isEmpty()) continue;
        out.write(
            ("--"
                    + boundary
                    + "\r\nContent-Disposition: form-data; name=\""
                    + fields[i]
                    + "\"\r\n\r\n"
                    + fields[i + 1]
                    + "\r\n")
                .getBytes("UTF-8"));
      }
    out.write(
        ("--"
                + boundary
                + "\r\nContent-Disposition: form-data; name=\"file\"; filename=\""
                + filename
                + "\"\r\nContent-Type: "
                + (mime == null ? "application/octet-stream" : mime)
                + "\r\n\r\n")
            .getBytes("UTF-8"));
    out.write(bytes);
    out.write(("\r\n--" + boundary + "--\r\n").getBytes("UTF-8"));
    return send(path, "POST", out.toByteArray(), "multipart/form-data; boundary=" + boundary);
  }

  static class StreamControl {
    volatile boolean cancelled;
    volatile HttpURLConnection connection;

    void cancel() {
      cancelled = true;
      HttpURLConnection c = connection;
      if (c != null) c.disconnect();
    }
  }

  void stream(JSONObject body, Event event) throws Exception {
    stream(body, event, new StreamControl());
  }

  void stream(JSONObject body, Event event, StreamControl control) throws Exception {
    stream("/api/chat/stream", body, event, control);
  }

  void stream(String path, JSONObject body, Event event, StreamControl control) throws Exception {
    HttpURLConnection c = open(path, "POST", "application/json");
    control.connection = c;
    if (control.cancelled) {
      c.disconnect();
      return;
    }
    try {
      c.setDoOutput(true);
      try (OutputStream out = c.getOutputStream()) {
        out.write(body.toString().getBytes("UTF-8"));
      }
      int status = c.getResponseCode();
      if (status != 200) {
        String text = new String(read(c.getErrorStream(), 100000), "UTF-8");
        if (status == 401) clear();
        throw new Failure(status, new JSONObject(text).optString("error", "无法开始对话"));
      }
      boolean done = false;
      try (BufferedReader reader =
          new BufferedReader(new InputStreamReader(c.getInputStream(), "UTF-8"))) {
        String line;
        StringBuilder data = new StringBuilder();
        while (!control.cancelled && (line = reader.readLine()) != null) {
          if (line.isEmpty() && data.length() > 0) {
            JSONObject e = new JSONObject(data.toString());
            event.receive(e);
            if ("done".equals(e.optString("type"))) done = true;
            data.setLength(0);
          } else if (line.startsWith("data:")) {
            if (data.length() > 0) data.append('\n');
            data.append(line.substring(5).trim());
          }
        }
        if (data.length() > 0) {
          JSONObject e = new JSONObject(data.toString());
          event.receive(e);
          if ("done".equals(e.optString("type"))) done = true;
        }
      }
      if (!done) throw new IOException("连接中断，已保留部分回答；请重新打开历史会话查看进度");
    } finally {
      c.disconnect();
    }
  }

  void downloadToFile(String path, java.io.File file) throws Exception {
    HttpURLConnection c = open(path, "GET", "application/octet-stream");
    try {
      int status = c.getResponseCode();
      if (status != 200) {
        if (status == 401) clear();
        throw new Failure(status, "下载失败（" + status + "）");
      }
      try (InputStream in = c.getInputStream();
          OutputStream out = new java.io.FileOutputStream(file)) {
        byte[] buffer = new byte[32768];
        int n;
        long total = 0;
        while ((n = in.read(buffer)) != -1) {
          total += n;
          if (total > 512L * 1024 * 1024) throw new IOException("文件超过512MB，请在电脑网页下载");
          out.write(buffer, 0, n);
        }
      }
    } catch (Exception ex) {
      file.delete();
      throw ex;
    } finally {
      c.disconnect();
    }
  }

  byte[] download(String path) throws Exception {
    HttpURLConnection c = open(path, "GET", "application/octet-stream");
    try {
      if (c.getResponseCode() != 200) throw new IOException("下载失败");
      return read(c.getInputStream(), 40 * 1024 * 1024);
    } finally {
      c.disconnect();
    }
  }
}
