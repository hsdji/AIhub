package com.noetix.aihub;

import android.app.Instrumentation;
import android.os.Bundle;
import org.json.*;

/** Compile only into the local fixture variant, never the production APK. */
public class AndroidSmoke extends Instrumentation {
  public void onCreate(Bundle args) {
    super.onCreate(args);
    start();
  }

  private void check(boolean value, String message) throws Exception {
    if (!value) throw new Exception(message);
  }

  void waitResume(MainActivity screen) throws Exception {
    java.util.concurrent.atomic.AtomicBoolean pending =
        new java.util.concurrent.atomic.AtomicBoolean(true);
    for (int i = 0; i < 80 && pending.get(); i++) {
      Thread.sleep(100);
      runOnMainSync(() -> pending.set(screen.resumes.busy));
    }
    check(!pending.get(), "resume operation timed out");
  }

  public void onStart() {
    Bundle report = new Bundle();
    try {
      NativeApi api = new NativeApi(getTargetContext());
      api.clear();
      try {
        api.login("demo", "wrong");
        throw new Exception("bad password accepted");
      } catch (NativeApi.Failure e) {
        check(e.status == 401, "bad password status");
      }
      api.login("demo", "fixture-password");
      check(api.hasSession(), "cookie not saved");
      NativeApi restored = new NativeApi(getTargetContext());
      check(
          restored
              .request("/api/auth/me")
              .getJSONObject("user")
              .getString("username")
              .equals("demo"),
          "restore failed");
      check(
          api.request("/api/knowledge-bases").getJSONArray("items").length() == 1,
          "knowledge list failed");
      check(
          api.upload("kb-fixture", "笔记.txt", "text/plain", "test content".getBytes("UTF-8"))
              .getString("status")
              .equals("pending"),
          "upload failed");
      check(
          api.photo(new byte[] {1, 2, 3}).getString("text").equals("照片识别文字"),
          "photo upload failed");
      StringBuilder text = new StringBuilder();
      api.stream(
          new JSONObject().put("message", "hello"),
          e -> {
            if (e.optString("type").equals("delta")) text.append(e.optString("content"));
          });
      check(text.toString().contains("原生 App"), "UTF8 stream failed");
      try {
        api.stream(new JSONObject().put("message", "interrupt"), e -> {});
        throw new Exception("interruption accepted");
      } catch (java.io.IOException expected) {
      }
      try {
        api.request("/api/missing");
        throw new Exception("404 accepted");
      } catch (NativeApi.Failure expected) {
        check(expected.status == 404, "404 status");
      }
      MainActivity screen =
          (MainActivity)
              startActivitySync(
                  new android.content.Intent(getTargetContext(), MainActivity.class)
                      .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK));
      runOnMainSync(
          () -> {
            screen.user = "demo";
            screen.home(0);
            screen.composer.setText("draft persists");
            screen.composer.requestFocus();
            screen.hideKeyboard();
            if (screen.composer.hasFocus())
              throw new AssertionError("keyboard dismiss retained input focus");
            screen.home(2);
            screen.ocrText.setText("photo edit persists");
            screen.home(0);
          });
      runOnMainSync(
          () -> {
            if (!screen.composer.getText().toString().equals("draft persists"))
              throw new AssertionError("draft lost");
            screen.home(2);
            if (!screen.ocrText.getText().toString().equals("photo edit persists"))
              throw new AssertionError("OCR edits lost");
            screen.home(1);
            screen.home(3);
            screen.home(0);
            screen.send("hello");
          });
      java.util.concurrent.atomic.AtomicBoolean active =
          new java.util.concurrent.atomic.AtomicBoolean(true);
      for (int i = 0; i < 60 && active.get(); i++) {
        Thread.sleep(100);
        runOnMainSync(() -> active.set(screen.running));
      }
      check(!active.get(), "native UI chat did not complete");
      runOnMainSync(
          () -> {
            if (!screen
                .messages
                .get(screen.messages.size() - 1)
                .optString("content")
                .contains("原生 App")) throw new AssertionError("native UI stream failed");
            if (screen.scroll.getHeight() < screen.body.getHeight() / 2)
              throw new AssertionError("chat display occupies less than half of body");
            screen.home(4);
            screen.analysisGoal = "改善产品体验";
            screen.analysisMaterial = "聊天区域太小";
            screen.selectedSkills.add("skill-fixture");
            screen.startAnalysis();
          });
      active.set(true);
      for (int i = 0; i < 60 && active.get(); i++) {
        Thread.sleep(100);
        runOnMainSync(() -> active.set(screen.running));
      }
      check(!active.get(), "analysis did not complete");
      runOnMainSync(
          () -> {
            if (!screen.analysisConversation
                || !screen
                    .messages
                    .get(screen.messages.size() - 1)
                    .optString("content")
                    .contains("skills=skill-fixture;thinking=True"))
              throw new AssertionError("analysis/skill payload missing");
            if (!screen
                .messages
                .get(screen.messages.size() - 1)
                .optString("reasoning")
                .contains("思考测试")) throw new AssertionError("reasoning missing");
          });
      JSONObject attachment = api.upload(null, "note.txt", "text/plain", "资料".getBytes("UTF-8"));
      check(attachment.optString("text").contains("附件内容"), "chat attachment failed");
      runOnMainSync(
          () -> {
            screen.attachmentName = "note.txt";
            screen.attachmentText = attachment.optString("text");
            screen.send("资料问题");
          });
      Thread.sleep(700);
      runOnMainSync(
          () -> {
            if (!screen
                .messages
                .get(screen.messages.size() - 2)
                .optString("content")
                .contains("附件内容")) throw new AssertionError("attachment not sent");
            for (int n = 0; n < 15; n++)
              try {
                screen.messages.add(
                    new JSONObject()
                        .put("role", "user")
                        .put("content", "历史消息\n第一行\n第二行\n第三行\n第四行"));
              } catch (Exception ex) {
                throw new RuntimeException(ex);
              }
            screen.send("slow");
          });
      Thread.sleep(350);
      runOnMainSync(
          () -> {
            screen.scroll.scrollTo(0, 0);
            screen.followBottom = false;
          });
      Thread.sleep(400);
      runOnMainSync(
          () -> {
            if (screen.scroll.getScrollY() > 100)
              throw new AssertionError("stream forced scrolling to bottom");
          });
      final String[] partial = {""};
      runOnMainSync(
          () -> {
            screen.followBottom = false;
            screen.stop();
            partial[0] = screen.messages.get(screen.messages.size() - 1).optString("content");
            if (screen.running) throw new AssertionError("stop state failed");
          });
      Thread.sleep(450);
      runOnMainSync(
          () -> {
            if (!screen
                .messages
                .get(screen.messages.size() - 1)
                .optString("content")
                .equals(partial[0])) throw new AssertionError("output continued after stop");
            if (screen.followBottom) throw new AssertionError("manual scroll follow reset");
            screen.send("slow-meta");
            screen.stop();
          });
      Thread.sleep(1000);
      runOnMainSync(
          () -> {
            if (screen.running
                || !screen.messages.get(screen.messages.size() - 1).optString("content").isEmpty())
              throw new AssertionError("stop before metadata failed");
          });
      runOnMainSync(
          () -> {
            screen.home(4);
            screen.resumes = new ResumeModule(screen);
            screen.home(5);
            screen.resumes.load();
          });
      waitResume(screen);
      runOnMainSync(
          () -> {
            if (screen.resumes.items.length() == 0)
              throw new AssertionError("shared resume list missing");
            screen.resumes.open("resume-web");
          });
      waitResume(screen);
      runOnMainSync(
          () -> {
            if (!screen.resumes.detail.optString("rawText").equals("网页已有的简历原文"))
              throw new AssertionError("web detail mismatch");
          });
      check(
          Workbench.trusted(NativeApi.SERVER + "/resume")
              && !Workbench.trusted("https://example.com"),
          "workbench trusted origin failed");
      java.io.File retryFile = new java.io.File(getTargetContext().getCacheDir(), "retry.txt");
      try (java.io.FileOutputStream out = new java.io.FileOutputStream(retryFile)) {
        out.write("fail-once-android".getBytes("UTF-8"));
      }
      runOnMainSync(
          () -> {
            screen.home(0);
            screen.attachFile(android.net.Uri.fromFile(retryFile));
            if (!screen.attaching || screen.attachmentName.isEmpty())
              throw new AssertionError("attachment pending card missing");
          });
      Thread.sleep(650);
      runOnMainSync(
          () -> {
            if (screen.attachmentError.isEmpty() || screen.attachmentName.isEmpty())
              throw new AssertionError("attachment failure not visible");
            screen.attachFile(screen.attachmentUri);
          });
      Thread.sleep(650);
      runOnMainSync(
          () -> {
            if (screen.attachmentText.isEmpty() || !screen.attachmentError.isEmpty())
              throw new AssertionError("attachment retry failed");
            screen.removeAttachment();
            screen.attachFile(android.net.Uri.fromFile(retryFile));
            screen.removeAttachment();
          });
      Thread.sleep(500);
      runOnMainSync(
          () -> {
            if (!screen.attachmentName.isEmpty() || screen.attaching)
              throw new AssertionError("removed upload came back");
            screen.home(5);
          });
      runOnMainSync(
          () -> {
            screen.workbench = new Workbench(screen);
            screen.workbench.show("/workbench-test");
          });
      java.util.concurrent.atomic.AtomicReference<String> webTitle =
          new java.util.concurrent.atomic.AtomicReference<>("");
      for (int i = 0; i < 60; i++) {
        Thread.sleep(100);
        runOnMainSync(() -> webTitle.set(screen.workbench.web.getTitle()));
        if ("demo".equals(webTitle.get())) break;
      }
      check("demo".equals(webTitle.get()), "workbench did not inherit account");
      java.util.concurrent.atomic.AtomicReference<String> jsCookies =
          new java.util.concurrent.atomic.AtomicReference<>(null);
      runOnMainSync(
          () -> screen.workbench.web.evaluateJavascript("document.cookie", v -> jsCookies.set(v)));
      for (int i = 0; i < 20 && jsCookies.get() == null; i++) Thread.sleep(50);
      check(
          jsCookies.get() != null && !jsCookies.get().contains("aihub_session"),
          "workbench exposed HttpOnly session");
      runOnMainSync(() -> screen.workbench.dialog.dismiss());
      java.io.File photoFile = new java.io.File(getTargetContext().getCacheDir(), "ocr.png");
      android.graphics.Bitmap photo =
          android.graphics.Bitmap.createBitmap(80, 80, android.graphics.Bitmap.Config.ARGB_8888);
      photo.eraseColor(android.graphics.Color.WHITE);
      try (java.io.FileOutputStream out = new java.io.FileOutputStream(photoFile)) {
        photo.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, out);
      }
      runOnMainSync(
          () -> {
            screen.home(2);
            screen.recognizePhoto(android.net.Uri.fromFile(photoFile));
            screen.stopOcr();
          });
      Thread.sleep(550);
      runOnMainSync(
          () -> {
            if (screen.ocrBusy || !screen.photoText.isEmpty())
              throw new AssertionError("cancelled OCR returned");
            screen.recognizePhoto(android.net.Uri.fromFile(photoFile));
          });
      Thread.sleep(700);
      runOnMainSync(
          () -> {
            if (screen.ocrPhoto == null || screen.photoText.isEmpty())
              throw new AssertionError("photo preview/result missing");
            screen.previewOcrPhoto();
            if (!screen.ocrPreviewDialog.isShowing())
              throw new AssertionError("photo viewer missing");
            screen.ocrPreviewDialog.dismiss();
            screen.ocrText.requestFocus();
            screen.dispatchTouchEvent(
                android.view.MotionEvent.obtain(
                    android.os.SystemClock.uptimeMillis(),
                    android.os.SystemClock.uptimeMillis(),
                    android.view.MotionEvent.ACTION_DOWN,
                    4,
                    4,
                    0));
            if (screen.ocrText.hasFocus())
              throw new AssertionError("background tap retained keyboard focus");
            screen.photoText = "OCR_AUTO_TEST";
            screen.conversationId = "OLD_CONVERSATION";
            screen.sendPhotoToAI();
            screen.sendPhotoToAI();
          });
      Thread.sleep(700);
      runOnMainSync(
          () -> {
            if (screen.tab != 0
                || screen.messages.size() != 2
                || !screen.messages.get(1).optString("content").contains("独立新会话"))
              throw new AssertionError("OCR auto-send reused old chat");
            screen.analysisGoal = "";
            screen.analysisMaterial = "";
            screen.selectedKb = null;
            screen.analysisResources.clear();
            screen.home(4);
            screen.addAnalysisFile(android.net.Uri.fromFile(retryFile));
          });
      Thread.sleep(650);
      runOnMainSync(
          () -> {
            if (screen.analysisResources.isEmpty()
                || !screen.analysisResources.get(0).optString("status").equals("已就绪"))
              throw new AssertionError("analysis resource failed");
            screen.startAnalysis();
          });
      Thread.sleep(700);
      runOnMainSync(
          () -> {
            if (!screen.analysisConversation
                || !screen.messages.get(0).optString("content").contains("附件内容"))
              throw new AssertionError("optional question analysis failed");
            screen.analysisResources.clear();
            screen.send("long-answer");
          });
      Thread.sleep(500);
      final int[] region = new int[4];
      runOnMainSync(
          () -> {
            int[] point = new int[2];
            screen.scroll.getLocationOnScreen(point);
            region[0] = point[0] + screen.scroll.getWidth() / 2;
            region[1] = point[1] + screen.scroll.getHeight() / 3;
            region[2] = screen.scroll.getHeight() / 3;
            region[3] = screen.scroll.getScrollY();
          });
      long gesture = android.os.SystemClock.uptimeMillis();
      sendPointerSync(
          android.view.MotionEvent.obtain(
              gesture, gesture, android.view.MotionEvent.ACTION_DOWN, region[0], region[1], 0));
      for (int i = 1; i <= 6; i++) {
        Thread.sleep(20);
        sendPointerSync(
            android.view.MotionEvent.obtain(
                gesture,
                android.os.SystemClock.uptimeMillis(),
                android.view.MotionEvent.ACTION_MOVE,
                region[0],
                region[1] + region[2] * i / 6,
                0));
      }
      sendPointerSync(
          android.view.MotionEvent.obtain(
              gesture,
              android.os.SystemClock.uptimeMillis(),
              android.view.MotionEvent.ACTION_UP,
              region[0],
              region[1] + region[2],
              0));
      final int[] held = {0};
      runOnMainSync(
          () -> {
            held[0] = screen.scroll.getScrollY();
            if (screen.followBottom || held[0] >= region[3])
              throw new AssertionError("cannot scroll the active answer");
          });
      Thread.sleep(350);
      runOnMainSync(
          () -> {
            if (screen.scroll.getScrollY() > held[0] + screen.dp(24))
              throw new AssertionError("active answer dragged back to latest");
            screen.stop();
            screen.home(5);
          });
      JSONObject created =
          api.request(
              "/api/resumes",
              "POST",
              new JSONObject().put("title", "Android简历").put("content", "原生简历内容"));
      String resumeID = created.getJSONObject("resume").getString("id");
      runOnMainSync(
          () -> {
            screen.resumes.apply(created);
            screen.resumes.market = "上海移动开发";
            screen.resumes.action("analyze", screen.resumes.json("market", screen.resumes.market));
          });
      waitResume(screen);
      runOnMainSync(
          () -> {
            if (screen.resumes.detail.optJSONObject("analysis").optInt("score") != 82)
              throw new AssertionError("analysis failed");
            screen.resumes.selected.add("impact");
            screen.resumes.action(
                "suggestions/impact/refine", screen.resumes.json("feedback", "突出成果"));
          });
      waitResume(screen);
      runOnMainSync(
          () -> {
            if (!screen.resumes.selected.contains("impact")
                || screen
                        .resumes
                        .detail
                        .optJSONObject("suggestionStates")
                        .optJSONObject("impact")
                        .optJSONArray("history")
                        .length()
                    != 1) throw new AssertionError("refine lost choice/history");
            screen.resumes.action(
                "improve",
                screen.resumes.json(
                    "suggestionIds",
                    new JSONArray(screen.resumes.selected),
                    "targetRole",
                    "iOS开发"));
          });
      waitResume(screen);
      runOnMainSync(
          () -> {
            if (!screen.resumes.detail.optString("improvedText").contains("iOS"))
              throw new AssertionError("improve missing");
            screen.resumes.action(
                "match",
                screen.resumes.json("jobTitle", "移动开发", "jobDescription", "负责iOS应用开发与性能优化工作"));
          });
      waitResume(screen);
      runOnMainSync(
          () -> {
            if (screen.resumes.detail.optJSONObject("match").optInt("score") != 88)
              throw new AssertionError("match failed");
            screen.resumes.section = 3;
            screen.home(5);
            screen.resumes.loadJobs();
          });
      waitResume(screen);
      runOnMainSync(
          () -> {
            if (screen.resumes.jobs.length() != 1 || !screen.resumes.hasCookie)
              throw new AssertionError("jobs missing");
          });
      runOnMainSync(
          () -> {
            screen.resumes.targetRole = "同步岗位";
            screen.resumes.jobTitle = "同步职位";
            screen.resumes.jobDescription = "同步职位描述至少十个汉字内容";
            screen.resumes.saveDraft();
          });
      waitResume(screen);
      JSONObject synced =
          api.request("/api/resumes/" + resumeID)
              .getJSONObject("resume")
              .getJSONObject("preferences");
      check(
          synced.optString("targetRole").equals("同步岗位")
              && synced.getJSONArray("suggestionIds").length() == 1,
          "resume preferences not shared");
      check(
          new String(api.download("/api/resumes/" + resumeID + "/export"), "UTF-8")
              .contains("优化简历"),
          "Markdown export failed");
      check(
          new String(api.download("/api/resumes/" + resumeID + "/export.pdf"), "UTF-8")
              .startsWith("%PDF"),
          "PDF export failed");
      java.io.File downloaded =
          new java.io.File(getTargetContext().getCacheDir(), "stream-download.pdf");
      api.downloadToFile("/api/resumes/" + resumeID + "/export.pdf", downloaded);
      try (java.io.FileInputStream stream = new java.io.FileInputStream(downloaded)) {
        byte[] head = new byte[4];
        check(
            stream.read(head) == 4 && new String(head, "UTF-8").equals("%PDF"),
            "streamed export corrupted");
      }
      check(
          new ShareProvider()
              .getType(android.net.Uri.parse("content://com.noetix.aihub.files/document.db"))
              .equals("application/octet-stream"),
          "backup MIME incorrect");
      JSONObject uploaded =
          api.uploadTo("/api/resumes/upload", "resume.txt", "text/plain", "简历".getBytes("UTF-8"));
      check(
          uploaded.getJSONObject("resume").optString("title").equals("上传简历"),
          "resume upload failed");
      api.request("/api/resumes/" + resumeID, "DELETE", null);
      api.request(
          "/api/resumes/" + uploaded.getJSONObject("resume").getString("id"), "DELETE", null);
      runOnMainSync(
          () -> {
            for (int page = 0; page < 4; page++) {
              screen.resumes.section = page;
              screen.home(5);
            }
            screen.reset();
            if (screen.resumes != null) throw new AssertionError("account reset kept resumes");
            screen.finish();
          });
      api.logout();
      check(!api.hasSession(), "logout not cleared");
      check(!new NativeApi(getTargetContext()).hasSession(), "logout persisted");
      report.putString(
          "stream",
          "PASS: login, secure restore, knowledge, file upload, photo upload, UTF8 SSE, interrupted"
              + " SSE, 404, native five tabs, draft retention, native chat, chat area, analysis"
              + " workflow, skills payload, reasoning, attachments, stop during stream, stop before"
              + " metadata, attachment feedback and retry, removal race, authenticated workbench"
              + " and HttpOnly isolation, OCR preview/cancel/new-chat auto-send, file-only"
              + " analysis, active-answer touch scroll, resume preferences sync, resume shared"
              + " list, import, analysis, refine, selection retention, improve, match, jobs,"
              + " export, delete, logout");
      finish(-1, report);
    } catch (Exception e) {
      report.putString("stream", "FAIL: " + e.toString());
      finish(1, report);
    }
  }
}
