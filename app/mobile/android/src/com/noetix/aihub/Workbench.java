package com.noetix.aihub;

import android.app.*;
import android.content.*;
import android.net.Uri;
import android.webkit.*;
import android.widget.*;
import java.io.ByteArrayInputStream;

/** Full server UI for advanced functions, isolated from external navigation and local files. */
final class Workbench {
  final MainActivity a;
  Dialog dialog;
  WebView web;
  ValueCallback<Uri[]> files;
  Uri capturedPhoto;

  Workbench(MainActivity a) {
    this.a = a;
  }

  static boolean trusted(String url) {
    try {
      Uri u = Uri.parse(url), root = Uri.parse(NativeApi.SERVER);
      return root.getScheme().equals(u.getScheme())
          && root.getHost().equals(u.getHost())
          && root.getPort() == u.getPort()
          && u.getUserInfo() == null;
    } catch (Exception e) {
      return false;
    }
  }

  void show(String path) {
    if (!path.startsWith("/") || path.startsWith("//")) return;
    dialog = new Dialog(a, android.R.style.Theme_Material_Light_NoActionBar);
    LinearLayout root = a.column(), bar = new LinearLayout(a);
    web = new WebView(a);
    web.getSettings().setJavaScriptEnabled(true);
    web.getSettings().setDomStorageEnabled(true);
    web.getSettings()
        .setUserAgentString(web.getSettings().getUserAgentString() + " AIHubNative/0.8.1");
    web.getSettings().setAllowFileAccess(false);
    web.getSettings().setAllowContentAccess(true);
    web.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    web.setWebViewClient(
        new WebViewClient() {
          @Override
          public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            String url = request.getUrl().toString();
            if (trusted(url)) return false;
            if (request.hasGesture()
                && ("https".equals(request.getUrl().getScheme())
                    || "http".equals(request.getUrl().getScheme())))
              try {
                a.startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
              } catch (Exception ignored) {
              }
            return true;
          }

          @Override
          public WebResourceResponse shouldInterceptRequest(
              WebView view, WebResourceRequest request) {
            return trusted(request.getUrl().toString())
                ? null
                : new WebResourceResponse(
                    "text/plain", "UTF-8", new ByteArrayInputStream(new byte[0]));
          }

          @Override
          public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError error) {
            if (r.isForMainFrame())
              a.runOnUiThread(() -> Toast.makeText(a, "工作台加载失败，可点击刷新重试", Toast.LENGTH_LONG).show());
          }
        });
    web.setWebChromeClient(
        new WebChromeClient() {
          @Override
          public boolean onShowFileChooser(
              WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (files != null) files.onReceiveValue(null);
            files = callback;
            try {
              capturedPhoto = null;
              if (params.isCaptureEnabled()) {
                capturedPhoto = Uri.parse("content://com.noetix.aihub.files/camera.jpg");
                Intent camera = new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE);
                camera.putExtra(android.provider.MediaStore.EXTRA_OUTPUT, capturedPhoto);
                camera.setClipData(ClipData.newRawUri("Photo", capturedPhoto));
                camera.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                try {
                  a.startActivityForResult(camera, 28);
                  return true;
                } catch (ActivityNotFoundException unavailable) {
                  capturedPhoto = null;
                }
              }
              a.startActivityForResult(params.createIntent(), 28);
              return true;
            } catch (Exception e) {
              files.onReceiveValue(null);
              files = null;
              return false;
            }
          }
        });
    web.setDownloadListener(
        (url, agent, disposition, mime, length) -> {
          if (trusted(url) && Uri.parse(url).getPath().startsWith("/api/"))
            a.download(
                url,
                Uri.parse(url).getPath().endsWith("/backup")
                    ? "db"
                    : Uri.parse(url).getPath().endsWith("/export") ? "md" : "pdf");
          else Toast.makeText(a, "请使用原生页面的保存/分享操作", Toast.LENGTH_LONG).show();
        });
    bar.addView(
        a.button(
            "后退",
            () -> {
              if (web.canGoBack()) web.goBack();
            }),
        new LinearLayout.LayoutParams(0, a.dp(44), 1));
    bar.addView(a.button("刷新", () -> web.reload()), new LinearLayout.LayoutParams(0, a.dp(44), 1));
    bar.addView(
        a.button("完成", () -> dialog.dismiss()), new LinearLayout.LayoutParams(0, a.dp(44), 1));
    root.addView(bar);
    root.addView(web, new LinearLayout.LayoutParams(-1, 0, 1));
    dialog.setContentView(root);
    dialog.setOnDismissListener(
        d -> {
          close();
          a.request(
              () -> a.api.request("/api/auth/me"),
              v -> {
                if (a.tab == 0 && a.conversationId != null && !a.running)
                  a.recover(a.conversationId);
              });
        });
    dialog.show();
    dialog.getWindow().setLayout(-1, -1);
    CookieManager cookies = CookieManager.getInstance();
    cookies.setAcceptCookie(true);
    cookies.setAcceptThirdPartyCookies(web, false);
    cookies.removeAllCookies(
        done -> {
          WebStorage.getInstance().deleteAllData();
          cookies.setCookie(
              NativeApi.SERVER,
              a.api.sessionCookie() + "; Path=/; HttpOnly; SameSite=Lax",
              ok -> {
                if (dialog.isShowing()) web.loadUrl(NativeApi.SERVER + path);
              });
        });
  }

  void result(int code, Intent data) {
    if (files != null) {
      Uri[] result = capturedPhoto != null && code == android.app.Activity.RESULT_OK
          ? new Uri[] {capturedPhoto}
          : WebChromeClient.FileChooserParams.parseResult(code, data);
      capturedPhoto = null;
      files.onReceiveValue(result);
      files = null;
    }
  }

  void dispose() {
    if (dialog != null) {
      dialog.setOnDismissListener(null);
      dialog.dismiss();
    }
    close();
  }

  void close() {
    if (files != null) {
      files.onReceiveValue(null);
      files = null;
    }
    if (web != null) {
      web.stopLoading();
      web.clearHistory();
      web.clearCache(true);
      web.destroy();
      web = null;
    }
    CookieManager.getInstance().removeAllCookies(null);
    WebStorage.getInstance().deleteAllData();
  }
}
