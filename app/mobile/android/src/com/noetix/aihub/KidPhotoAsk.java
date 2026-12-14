package com.noetix.aihub;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Dialog;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Rect;
import android.net.Uri;
import android.provider.MediaStore;
import android.speech.RecognizerIntent;
import android.speech.tts.TextToSpeech;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Locale;
import java.util.function.Supplier;
import org.json.JSONArray;
import org.json.JSONObject;

final class KidPhotoAsk {
  static final int CAMERA = 41;
  static final int GALLERY = 42;
  static final int VOICE = 43;
  private static final Uri CAMERA_URI = Uri.parse("content://com.noetix.aihub.files/camera.jpg");

  private final MainActivity app;
  private final StudyModule study;
  private final String path;
  private final ArrayList<String> subjects = new ArrayList<>();
  private Dialog dialog;
  private LinearLayout page;
  private android.widget.Button chooseBank;
  private JSONObject classification;
  private EditText question;
  private ImageView photo;
  private TextView status;
  private TextView bankNotice;
  private FrameLayout waitingMask;
  private ScrollView scroll;
  private TextView explanation;
  private LinearLayout explanationTools;
  private TextToSpeech speaker;
  private boolean speechReady;
  private String pendingSpeech = "";
  private LinearLayout history;
  private String imageId = "";
  private String sessionId = "";
  private boolean busy;
  private boolean failedAnswer;
  private NativeApi.StreamControl stream;

  KidPhotoAsk(MainActivity app, String childId, StudyModule study) {
    this.app = app;
    this.study = study;
    path = "/api/children/" + Uri.encode(childId);
  }

  void show() {
    dialog = new Dialog(app) {
      @Override public boolean dispatchTouchEvent(MotionEvent event) {
        if (event.getActionMasked() == MotionEvent.ACTION_DOWN && getCurrentFocus() instanceof EditText) {
          View focused = getCurrentFocus();
          Rect bounds = new Rect();
          focused.getGlobalVisibleRect(bounds);
          if (!bounds.contains((int) event.getRawX(), (int) event.getRawY())) hideKeyboard(focused);
        }
        return super.dispatchTouchEvent(event);
      }
    };
    page = app.column();
    page.setBackgroundColor(app.BG);
    page.setPadding(app.dp(16), app.dp(12), app.dp(16), app.dp(12));
    scroll = new ScrollView(app);
    scroll.addView(page);
    app.add(page, app.text("拍照问问题", 23, app.TEXT));
    app.add(page, app.button("关闭", () -> dialog.dismiss()));
    app.add(page, app.button("拍照", this::openCamera));
    app.add(page, app.button("从相册选照片", this::openGallery));
    photo = new ImageView(app);
    photo.setScaleType(ImageView.ScaleType.FIT_CENTER);
    photo.setContentDescription("查看原题照片");
    photo.setOnClickListener(v -> { if (!imageId.isEmpty()) showImage(imageId); });
    photo.setVisibility(android.view.View.GONE);
    page.addView(photo, new LinearLayout.LayoutParams(-1, app.dp(180)));
    question = app.input("补充文字或语音（选填）", true);
    app.add(page, question);
    app.add(page, app.button("语音补充", this::recordVoice));
    app.add(page, app.button("问 AI 老师", this::submit));
    status = app.text("", 14, app.MUTED);
    status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
    app.add(page, status);
    explanation = app.text("", 16, app.TEXT);
    configureExplanationPreview(explanation);
    app.add(page, explanation);
    explanationTools = explanationActions(() -> explanation.getText().toString(), true);
    explanationTools.setVisibility(View.GONE);
    app.add(page, explanationTools);
    bankNotice = app.text("", 14, app.MUTED);
    app.add(page, bankNotice);
    chooseBank = app.button("选择或新建题库", () -> {
      if (classification != null && !sessionId.isEmpty()) choosePhotoBank(sessionId, classification);
    });
    chooseBank.setVisibility(android.view.View.GONE);
    app.add(page, chooseBank);
    app.add(page, app.text("拍照历史 · 左滑删除", 20, app.TEXT));
    history = app.column();
    app.add(page, history);
    FrameLayout content = new FrameLayout(app);
    content.addView(scroll, new FrameLayout.LayoutParams(-1, -1));
    waitingMask = new FrameLayout(app);
    waitingMask.setBackgroundColor(Color.argb(145, 0, 0, 0));
    waitingMask.setClickable(true);
    waitingMask.setVisibility(View.GONE);
    LinearLayout progress = app.column();
    progress.setGravity(Gravity.CENTER);
    progress.setPadding(app.dp(20), app.dp(20), app.dp(20), app.dp(16));
    progress.setBackground(app.shape(app.CARD));
    progress.addView(new ProgressBar(app), new LinearLayout.LayoutParams(app.dp(34), app.dp(34)));
    TextView waitingText = app.text("正在等待 AI 老师讲题…", 16, app.TEXT);
    waitingText.setGravity(Gravity.CENTER);
    waitingText.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
    app.add(progress, waitingText);
    app.add(progress, app.button("停止等待", this::stopWaiting));
    waitingMask.addView(progress, new FrameLayout.LayoutParams(app.dp(250), -2, Gravity.CENTER));
    content.addView(waitingMask, new FrameLayout.LayoutParams(-1, -1));
    dialog.setContentView(content);
    dialog.setOnDismissListener(d -> {
      stopSpeech();
      if (speaker != null) { speaker.shutdown(); speaker = null; }
      speechReady = false;
      if (stream != null) {
        NativeApi.StreamControl current = stream;
        app.pool.execute(current::cancel);
      }
      if (app.kidPhotoAsk == this) app.kidPhotoAsk = null;
    });
    dialog.show();
    if (dialog.getWindow() != null) {
      dialog.getWindow().setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
      dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
    }
    app.request(() -> app.api.request(path + "/library"), result -> {
      if (!active()) return;
      JSONArray rows = result.optJSONArray("subjects");
      for (int i = 0; rows != null && i < rows.length(); i++) {
        JSONObject item = rows.optJSONObject(i);
        if (item != null && !item.optString("subject").isEmpty()) subjects.add(item.optString("subject"));
      }
    });
    refreshHistory();
  }

  private boolean active() { return dialog != null && dialog.isShowing(); }

  private void hideKeyboard(View focused) {
    Object service = app.getSystemService(Activity.INPUT_METHOD_SERVICE);
    if (service instanceof android.view.inputmethod.InputMethodManager)
      ((android.view.inputmethod.InputMethodManager) service).hideSoftInputFromWindow(focused.getWindowToken(), 0);
    focused.clearFocus();
  }

  private void setWaiting(boolean waiting) {
    waitingMask.setVisibility(waiting ? View.VISIBLE : View.GONE);
    scroll.setImportantForAccessibility(waiting ? View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS : View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
  }

  private void stopWaiting() {
    NativeApi.StreamControl control = stream;
    if (control == null) return;
    control.cancelled = true;
    app.pool.execute(control::cancel);
    failedAnswer = true;
    setWaiting(false);
    status.setText("已停止等待，可重新提问");
  }

  private void revealStatus() {
    scroll.post(() -> {
      if (active()) scroll.smoothScrollTo(0, status.getTop());
    });
  }

  private void recordVoice() {
    if (busy) return;
    stopSpeech();
    Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
    intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
    intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
    intent.putExtra(RecognizerIntent.EXTRA_PROMPT, "说完可在输入框修改");
    try { app.startActivityForResult(intent, VOICE); }
    catch (Exception failure) { status.setText("当前设备没有可用的语音识别，请手动输入"); }
  }

  void voicePicked(Intent data) {
    if (!active() || data == null) return;
    ArrayList<String> words = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
    if (words == null || words.isEmpty()) return;
    String previous = question.getText().toString().trim();
    question.setText(previous.isEmpty() ? words.get(0) : previous + " " + words.get(0));
    question.setSelection(question.length());
  }

  private void openCamera() {
    if (busy) return;
    Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
    intent.putExtra(MediaStore.EXTRA_OUTPUT, CAMERA_URI);
    intent.setClipData(ClipData.newRawUri("题目照片", CAMERA_URI));
    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
    try { app.startActivityForResult(intent, CAMERA); }
    catch (Exception failure) { status.setText("无法打开相机，请从相册选择"); }
  }

  private void openGallery() {
    if (busy) return;
    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
    intent.setType("image/*");
    intent.addCategory(Intent.CATEGORY_OPENABLE);
    try { app.startActivityForResult(intent, GALLERY); }
    catch (Exception failure) { status.setText("无法打开相册"); }
  }

  void imagePicked(int source, Intent data) {
    Uri uri = source == CAMERA ? CAMERA_URI : data == null ? null : data.getData();
    if (uri == null || !active()) return;
    sessionId = "";
    failedAnswer = false;
    imageId = "";
    classification = null;
    chooseBank.setVisibility(android.view.View.GONE);
    question.setText("");
    resetExplanation();
    bankNotice.setText("");
    photo.setImageDrawable(null);
    photo.setVisibility(android.view.View.GONE);
    busy = true;
    status.setText("正在保存照片…");
    app.request(() -> {
      byte[] bytes = study.readImage(uri);
      String mime = app.getContentResolver().getType(uri);
      return app.api.uploadTo(path + "/photo-ocr?mode=store", "题目照片", mime == null ? "application/octet-stream" : mime, bytes);
    }, result -> {
      if (!active()) return;
      JSONObject image = result.optJSONObject("image");
      imageId = image == null ? "" : image.optString("id");
      String warning = result.optString("warning");
      status.setText(imageId.isEmpty() ? "照片保存失败，请重新选择" :
        warning.isEmpty() ? "照片上传成功，可以问 AI 老师了" : "照片已上传：" + warning);
      if (!imageId.isEmpty()) loadPreview(imageId);
    }, () -> {
      busy = false;
      if (active() && imageId.isEmpty()) status.setText("照片保存失败，请重新拍照或选图");
    });
  }

  private Bitmap fetchImage(String id) throws Exception {
    byte[] data = app.api.download("/api/chat/images/" + Uri.encode(id));
    Bitmap bitmap = StudyModule.decodeScaled(data, 2400);
    if (bitmap == null) throw new IOException("无法打开原题照片");
    try {
      return MainActivity.orientPhoto(bitmap, new java.io.ByteArrayInputStream(data));
    } catch (IOException unsupported) {
      return bitmap;
    }
  }

  private void loadPreview(String id) {
    app.pool.execute(() -> {
      try {
        Bitmap bitmap = fetchImage(id);
        app.runOnUiThread(() -> {
          if (!active() || !id.equals(imageId)) return;
          photo.setImageBitmap(bitmap);
          photo.setVisibility(android.view.View.VISIBLE);
        });
      } catch (Exception failure) {
        app.runOnUiThread(() -> { if (active() && id.equals(imageId)) status.setText("照片已保存，预览加载失败"); });
      }
    });
  }

  private void showImage(String id) {
    app.pool.execute(() -> {
      try {
        Bitmap bitmap = fetchImage(id);
        app.runOnUiThread(() -> {
          if (!active()) return;
          app.showPhotoPreview(bitmap);
        });
      } catch (Exception failure) {
        app.runOnUiThread(() -> { if (active()) app.error(failure); });
      }
    });
  }

  private void submit() {
    if (busy) return;
    boolean retry = !sessionId.isEmpty() && failedAnswer;
    if (!sessionId.isEmpty() && !retry) {
      status.setText("这道题已保存。拍摄或选择另一张照片可继续提问。");
      return;
    }
    if (imageId.isEmpty()) {
      status.setText("请先选择照片");
      return;
    }
    if (question.length() > 2000) {
      status.setText("补充文字最多 2000 字");
      return;
    }
    String asked = question.getText().toString().trim();
    JSONObject payload = new JSONObject();
    try {
      payload.put("question", asked).put("imageId", imageId).put("photoBank", true);
      if (retry) payload.put("sessionId", sessionId).put("retryPhoto", true);
    } catch (Exception failure) { app.error(failure); return; }
    busy = true;
    question.setEnabled(false);
    hideKeyboard(question);
    resetExplanation();
    failedAnswer = false;
    bankNotice.setText("");
    status.setText("正在等待 AI 老师讲题…");
    setWaiting(true);
    NativeApi.StreamControl control = new NativeApi.StreamControl();
    stream = control;
    app.pool.execute(() -> {
      try {
        app.api.stream(path + "/ask", payload, event -> app.runOnUiThread(() -> {
          if (!active() || control.cancelled) return;
          switch (event.optString("type")) {
            case "meta":
              sessionId = event.optString("sessionId");
              status.setText(event.optBoolean("photoBankQueued") ? "原题已保存，正在生成 10 道同类题" : "原题已保存");
              break;
            case "delta":
              explanation.append(event.optString("content"));
              if (explanation.length() > 0) {
                setWaiting(false);
                explanationTools.setVisibility(View.VISIBLE);
              }
              break;
            case "notice": status.setText(event.optString("message")); break;
            case "photo_classification":
              classification = event;
              showClassification(event);
              break;
            case "error":
              failedAnswer = true;
              setWaiting(false);
              status.setText("讲题失败：" + event.optString("message") + "。可重新问 AI 老师。");
              revealStatus();
              break;
            case "done":
              setWaiting(false);
              if (!failedAnswer) {
                boolean completed = !event.optBoolean("aborted") && !explanation.getText().toString().trim().isEmpty();
                failedAnswer = !completed;
                status.setText(completed ? "讲题完成" : "讲题失败：未收到完整讲解，可重新问 AI 老师");
                revealStatus();
              }
              break;
            default: break;
          }
        }), control);
      } catch (Exception failure) {
        app.runOnUiThread(() -> {
          if (!active() || control.cancelled) return;
          setWaiting(false);
          if (!failedAnswer) status.setText("讲题失败：" + (failure.getMessage() == null ? "请稍后重试" : failure.getMessage()));
          failedAnswer = true;
          revealStatus();
        });
      } finally {
        app.runOnUiThread(() -> {
          if (!active()) return;
          busy = false;
          if (stream == control) stream = null;
          setWaiting(false);
          question.setEnabled(true);
          refreshHistory();
        });
      }
    });
  }

  private void resetExplanation() {
    stopSpeech();
    explanation.setText("");
    explanationTools.setVisibility(View.GONE);
  }

  private void configureExplanationPreview(TextView text) {
    text.setTextIsSelectable(true);
    text.setMaxLines(8);
    text.setEllipsize(TextUtils.TruncateAt.END);
  }

  private LinearLayout explanationActions(Supplier<String> content, boolean offerFull) {
    LinearLayout actions = new LinearLayout(app);
    actions.setOrientation(LinearLayout.HORIZONTAL);
    if (offerFull) actions.addView(app.button("完整讲解", () -> showFullExplanation(content.get())),
      new LinearLayout.LayoutParams(0, -2, 1));
    actions.addView(app.button("听讲解", () -> speakExplanation(content.get())),
      new LinearLayout.LayoutParams(0, -2, 1));
    actions.addView(app.button("停止朗读", this::stopSpeech),
      new LinearLayout.LayoutParams(0, -2, 1));
    return actions;
  }

  private void showFullExplanation(String text) {
    Dialog detail = new Dialog(app);
    LinearLayout layout = app.column();
    layout.setBackgroundColor(app.BG);
    layout.setPadding(app.dp(16), app.dp(12), app.dp(16), app.dp(12));
    app.add(layout, app.text("完整讲解", 22, app.TEXT));
    app.add(layout, explanationActions(() -> text, false));
    ScrollView body = new ScrollView(app);
    body.setContentDescription("完整讲解，可滑动查看");
    TextView fullText = app.text(text, 16, app.TEXT);
    fullText.setTextIsSelectable(true);
    body.addView(fullText);
    layout.addView(body, new LinearLayout.LayoutParams(-1, 0, 1));
    app.add(layout, app.button("关闭", detail::dismiss));
    detail.setContentView(layout);
    detail.setOnDismissListener(ignored -> stopSpeech());
    detail.show();
    if (detail.getWindow() != null) detail.getWindow().setLayout(-1, -1);
  }

  private void speakExplanation(String text) {
    String spoken = KidMathSpeech.text(text);
    if (spoken.isEmpty()) return;
    pendingSpeech = spoken;
    if (speechReady) {
      playPendingSpeech();
    } else if (speaker == null) {
      speaker = new TextToSpeech(app, result -> app.runOnUiThread(() -> {
        if (speaker == null || !active()) return;
        if (result != TextToSpeech.SUCCESS || speaker.setLanguage(Locale.SIMPLIFIED_CHINESE) < TextToSpeech.LANG_AVAILABLE) {
          speaker.shutdown();
          speaker = null;
          pendingSpeech = "";
          app.error(new IOException("当前设备缺少可用的中文朗读语音"));
          return;
        }
        speaker.setSpeechRate(0.95f);
        speechReady = true;
        playPendingSpeech();
      }));
    }
  }

  private void playPendingSpeech() {
    if (pendingSpeech.isEmpty()) return;
    speaker.stop();
    int index = 0;
    for (String chunk : KidMathSpeech.chunks(pendingSpeech, Math.min(320, TextToSpeech.getMaxSpeechInputLength()))) {
      speaker.speak(chunk, TextToSpeech.QUEUE_ADD, null, "kid-explanation-" + index++);
    }
    pendingSpeech = "";
  }

  private void stopSpeech() {
    pendingSpeech = "";
    if (speaker != null && speechReady) speaker.stop();
  }

  private void refreshHistory() {
    app.request(() -> app.api.request(path + "/sessions?photos=1"), result -> {
      if (!active()) return;
      history.removeAllViews();
      JSONArray rows = result.optJSONArray("items");
      for (int i = 0; rows != null && i < rows.length(); i++) {
        JSONObject row = rows.optJSONObject(i);
        if (row == null) continue;
        String label = row.optString("title") + " · " + row.optString("subject");
        String id = row.optString("id");
        android.widget.Button button = app.button(label, () -> openHistory(id));
        button.setOnLongClickListener(view -> { confirmDelete(id); return true; });
        button.setOnTouchListener(new android.view.View.OnTouchListener() {
          private float x;
          private float y;
          @Override public boolean onTouch(android.view.View view, MotionEvent event) {
            if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
              x = event.getRawX();
              y = event.getRawY();
            } else if (event.getActionMasked() == MotionEvent.ACTION_UP
                && x - event.getRawX() > app.dp(48) && Math.abs(y - event.getRawY()) < app.dp(32)) {
              view.cancelPendingInputEvents();
              view.setPressed(false);
              confirmDelete(id);
              return true;
            }
            return false;
          }
        });
        app.add(history, button);
      }
      if (history.getChildCount() == 0) app.add(history, app.text("提交的原题照片和讲解会显示在这里。", 14, app.MUTED));
    });
  }

  private void confirmDelete(String id) {
    if (busy || !active()) return;
    new AlertDialog.Builder(app).setTitle("删除这条拍照记录？")
      .setNegativeButton("取消", null)
      .setPositiveButton("删除", (dialog, which) -> {
        if (busy) return;
        busy = true;
        app.request(() -> app.api.request(path + "/sessions/" + Uri.encode(id), "DELETE", null), result -> {
          if (!active()) return;
          if (id.equals(sessionId)) {
            sessionId = "";
            imageId = "";
            failedAnswer = false;
            resetExplanation();
            classification = null;
            chooseBank.setVisibility(android.view.View.GONE);
            question.setText("");
            status.setText("");
            photo.setImageDrawable(null);
            photo.setVisibility(android.view.View.GONE);
          }
          refreshHistory();
        }, () -> busy = false);
      }).show();
  }

  private void showClassification(JSONObject result) {
    String bank = result.optString("bankSubject");
    String detected = result.optString("detectedSubject");
    chooseBank.setVisibility(bank.isEmpty() ? android.view.View.VISIBLE : android.view.View.GONE);
    bankNotice.setText(bank.isEmpty()
      ? detected.isEmpty() ? "未识别出学科，可手动选择题库" : "识别学科：" + detected + "，可选择题库保存"
      : "已提交到「" + bank + "」题库生成同类题");
  }

  private void choosePhotoBank(String id, JSONObject detail) {
    if (busy || !active()) return;
    ArrayList<String> options = new ArrayList<>(subjects);
    options.add("＋ 新建学科");
    new AlertDialog.Builder(app).setTitle("选择题库")
      .setItems(options.toArray(new String[0]), (dialog, index) -> {
        boolean create = index == subjects.size();
        confirmBank(id, detail, create ? detail.optString("detectedSubject") : options.get(index), create);
      }).setNegativeButton("取消", null).show();
  }

  private void confirmBank(String id, JSONObject detail, String name, boolean create) {
    if (!create && detail.optBoolean("hasTranscript")) {
      savePhotoBank(id, name, false, "");
      return;
    }
    LinearLayout fields = app.column();
    fields.setBackgroundColor(app.BG);
    fields.setPadding(app.dp(16), app.dp(8), app.dp(16), app.dp(8));
    EditText subjectName = app.input("新学科名称", false);
    subjectName.setText(name);
    if (create) app.add(fields, subjectName);
    EditText source = app.input("补充原题文字", true);
    if (!detail.optBoolean("hasTranscript")) app.add(fields, source);
    AlertDialog entry = new AlertDialog.Builder(app).setTitle("加入题库").setView(fields)
      .setNegativeButton("取消", null).setPositiveButton("加入", null).create();
    entry.setOnShowListener(dialog -> entry.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
      String chosen = subjectName.getText().toString().trim();
      String text = source.getText().toString().trim();
      if (chosen.isEmpty() || chosen.length() > 20) { subjectName.setError("请输入 1 到 20 字的学科名"); return; }
      if (!detail.optBoolean("hasTranscript") && (text.isEmpty() || text.length() > 4000)) {
        source.setError("请输入 1 到 4000 字的原题文字");
        return;
      }
      entry.dismiss();
      savePhotoBank(id, chosen, create, text);
    }));
    entry.show();
  }

  private void savePhotoBank(String id, String name, boolean create, String text) {
    if (busy) return;
    busy = true;
    bankNotice.setText("正在加入题库…");
    boolean[] added = { false };
    app.request(() -> app.api.request(path + "/sessions/" + Uri.encode(id) + "/photo-bank", "POST",
      new JSONObject().put("subject", name).put("create", create).put("text", text)), result -> {
        if (!active()) return;
        String bank = result.optString("bankSubject");
        added[0] = !bank.isEmpty();
        if (!subjects.contains(bank)) subjects.add(bank);
        if (id.equals(sessionId)) classification = result;
        if (id.equals(sessionId)) showClassification(result);
        else bankNotice.setText("已加入「" + bank + "」题库");
        refreshHistory();
      }, () -> {
        busy = false;
        if (active() && !added[0]) bankNotice.setText("加入题库失败，可重新选择后再试");
      });
  }

  private void openHistory(String id) {
    stopSpeech();
    app.request(() -> app.api.request(path + "/sessions/" + Uri.encode(id)), result -> {
      if (!active()) return;
      LinearLayout content = app.column();
      content.setBackgroundColor(app.BG);
      content.setPadding(app.dp(16), app.dp(8), app.dp(16), app.dp(8));
      JSONArray messages = result.optJSONArray("messages");
      for (int i = 0; messages != null && i < messages.length(); i++) {
        JSONObject entry = messages.optJSONObject(i);
        if (entry == null) continue;
        String photoId = entry.optString("imageId");
        if (!photoId.isEmpty()) app.add(content, app.button("查看原题照片", () -> showImage(photoId)));
        String text = entry.optString("ocrText");
        if (!text.isEmpty()) app.add(content, app.text(text, 16, app.TEXT));
        String body = entry.optString("content");
        TextView line = app.text(body, 16, app.TEXT);
        line.setTextIsSelectable(true);
        if ("assistant".equals(entry.optString("role")) && !body.isEmpty()) {
          configureExplanationPreview(line);
          app.add(content, line);
          app.add(content, explanationActions(() -> body, true));
        } else {
          app.add(content, line);
        }
      }
      JSONObject session = result.optJSONObject("session");
      JSONObject detail = session == null ? null : session.optJSONObject("photoClassification");
      if (detail != null && detail.optString("bankSubject").isEmpty()) {
        app.add(content, app.button("选择或新建题库", () -> choosePhotoBank(id, detail)));
      }
      ScrollView scroll = new ScrollView(app);
      scroll.addView(content);
      AlertDialog details = new AlertDialog.Builder(app).setTitle("原题与讲解").setView(scroll)
        .setPositiveButton("关闭", null).create();
      details.setOnDismissListener(ignored -> stopSpeech());
      details.show();
    });
  }
}
