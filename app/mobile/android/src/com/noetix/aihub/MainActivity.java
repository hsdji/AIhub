package com.noetix.aihub;

import android.app.*;
import android.content.*;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.view.inputmethod.InputMethodManager;
import android.widget.*;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;

/** Native screens. Never opens the website or exposes a JavaScript bridge. */
public class MainActivity extends Activity {
  final int BG = Color.rgb(10, 16, 29),
      CARD = Color.rgb(23, 33, 51),
      TEXT = Color.rgb(235, 240, 250),
      MUTED = Color.rgb(153, 170, 194),
      ACCENT = Color.rgb(115, 126, 255);
  final ExecutorService pool = Executors.newFixedThreadPool(3);
  NativeApi api;
  LinearLayout root, body, nav;
  TextView banner;
  String user = "",
      conversationId = null,
      assistantId = null,
      selectedKb = null,
      selectedKbName = "不使用知识库";
  JSONArray bases = new JSONArray();
  boolean basesLoaded = false;
  ArrayList<JSONObject> messages = new ArrayList<>();
  boolean running = false, ocrBusy = false, recoveringRun = false;
  int tab = 0;
  volatile int epoch = 0, runSerial = 0;
  boolean keyboardVisible = false, thinking = false;
  LinkedHashSet<String> selectedSkills = new LinkedHashSet<>();
  JSONArray skills = new JSONArray();
  String analysisKind = "问题分析", analysisGoal = "", analysisMaterial = "", analysisConstraints = "";
  boolean analysisConversation = false;
  EditText composer, ocrText, ocrTitle;
  Workbench workbench;
  ResumeModule resumes;
  StudyModule study;
  VideoModule video;
  Button sendButton, jumpToLatest;
  int manualScrollVersion = 0, ocrRun = 0;
  NativeApi.StreamControl ocrControl;
  Bitmap ocrPhoto;
  Dialog ocrPreviewDialog;
  Uri ocrUri;
  final ArrayList<JSONObject> analysisResources = new ArrayList<>();

  NativeApi.StreamControl streamControl;
  final IdentityHashMap<JSONObject, TextView> answerViews = new IdentityHashMap<>();
  final IdentityHashMap<JSONObject, TextView> reasonViews = new IdentityHashMap<>();
  final Set<JSONObject> expandedReasons = Collections.newSetFromMap(new IdentityHashMap<>());
  boolean followBottom = true;
  String attachmentName = "", attachmentText = "";
  boolean attaching = false;
  String attachmentStatus = "", attachmentError = "";
  Uri attachmentUri;
  Bitmap attachmentPhoto;
  int attachmentAttempt = 0;

  void removeAttachment() {
    ++attachmentAttempt;
    attachmentUri = null;
    attachmentPhoto = null;
    attachmentName = "";
    attachmentText = "";
    attachmentStatus = "";
    attachmentError = "";
    attaching = false;
    if (tab == 0) home(0);
  }

  String photoText = "", photoTitle = "照片笔记";
  Uri cameraUri;

  interface Job {
    JSONObject run() throws Exception;
  }

  interface Success {
    void run(JSONObject value) throws Exception;
  }

  int dp(float n) {
    return (int) (getResources().getDisplayMetrics().density * n + .5f);
  }

  public void onCreate(Bundle state) {
    super.onCreate(state);
    api = new NativeApi(this);
    getWindow().setStatusBarColor(BG);
    getWindow().setNavigationBarColor(BG);
    getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
    if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
    loginScreen();
    if (api.hasSession())
      request(
          () -> api.request("/api/auth/me"),
          v -> {
            user = v.getJSONObject("user").getString("username");
            home(0);
          });
  }

  GradientDrawable shape(int color) {
    GradientDrawable d = new GradientDrawable();
    d.setColor(color);
    d.setCornerRadius(dp(18));
    return d;
  }

  LinearLayout column() {
    LinearLayout v = new LinearLayout(this);
    v.setOrientation(1);
    return v;
  }

  TextView text(String value, int size, int color) {
    TextView t = new TextView(this);
    t.setText(value);
    t.setTextSize(size);
    t.setTextColor(color);
    t.setPadding(dp(4), dp(7), dp(4), dp(7));
    return t;
  }

  EditText input(String hint, boolean multi) {
    EditText e = new EditText(this);
    e.setHint(hint);
    e.setTextColor(TEXT);
    e.setHintTextColor(MUTED);
    e.setTextSize(16);
    e.setPadding(dp(16), dp(14), dp(16), dp(14));
    e.setBackground(shape(CARD));
    e.setSingleLine(!multi);
    return e;
  }

  Button button(String title, Runnable action) {
    Button b = new Button(this);
    b.setText(title);
    b.setTextColor(TEXT);
    b.setTextSize(15);
    b.setAllCaps(false);
    b.setBackground(shape(CARD));
    b.setPadding(dp(12), dp(8), dp(12), dp(8));
    b.setOnClickListener(v -> action.run());
    return b;
  }

  void add(LinearLayout parent, View v) {
    LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, -2);
    p.setMargins(0, dp(5), 0, dp(5));
    parent.addView(v, p);
  }

  void watch(EditText field, java.util.function.Consumer<String> changed) {
    field.addTextChangedListener(
        new android.text.TextWatcher() {
          public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

          public void onTextChanged(CharSequence s, int start, int before, int count) {
            changed.accept(s.toString());
          }

          public void afterTextChanged(android.text.Editable e) {}
        });
  }

  void base() {
    root = column();
    root.setFocusableInTouchMode(true);
    root.setBackgroundColor(BG);
    root.setPadding(dp(20), dp(12), dp(20), dp(8));
    root.setOnApplyWindowInsetsListener(
        (v, i) -> {
          int top, bottom;
          if (Build.VERSION.SDK_INT >= 30) {
            android.graphics.Insets bars = i.getInsets(WindowInsets.Type.systemBars());
            keyboardVisible = i.isVisible(WindowInsets.Type.ime());
            top = bars.top;
            bottom =
                keyboardVisible
                    ? Math.max(bars.bottom, i.getInsets(WindowInsets.Type.ime()).bottom)
                    : bars.bottom;
          } else {
            top = i.getSystemWindowInsetTop();
            bottom = Math.min(i.getSystemWindowInsetBottom(), dp(48));
          }
          root.setPadding(dp(12), Math.max(dp(4), top), dp(12), Math.max(dp(4), bottom));
          if (nav != null) nav.setVisibility(keyboardVisible ? View.GONE : View.VISIBLE);
          return i.consumeSystemWindowInsets();
        });
    setContentView(root);
    if (Build.VERSION.SDK_INT < 30)
      root.getViewTreeObserver()
          .addOnGlobalLayoutListener(
              () -> {
                android.graphics.Rect visible = new android.graphics.Rect();
                root.getWindowVisibleDisplayFrame(visible);
                keyboardVisible = root.getRootView().getHeight() - visible.bottom > dp(150);
                if (nav != null) nav.setVisibility(keyboardVisible ? View.GONE : View.VISIBLE);
              });
    banner = text("", 13, MUTED);
    banner.setVisibility(View.GONE);
    banner.addTextChangedListener(
        new android.text.TextWatcher() {
          public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

          public void onTextChanged(CharSequence s, int start, int before, int count) {
            banner.setVisibility(s.length() == 0 ? View.GONE : View.VISIBLE);
          }

          public void afterTextChanged(android.text.Editable e) {}
        });
    add(root, banner);
  }

  void error(Exception e) {
    String message = e.getMessage() == null ? "网络连接失败，请重试" : e.getMessage();
    if (e instanceof NativeApi.Failure
        && ((NativeApi.Failure) e).status == 401
        && !user.isEmpty()) {
      reset();
      message = "登录已过期，请重新登录";
    }
    banner.setText(message);
    Toast.makeText(this, message, Toast.LENGTH_LONG).show();
  }

  void request(Job work, Success done) {
    request(work, done, () -> {});
  }

  void request(Job work, Success done, Runnable finished) {
    final int e = epoch;
    pool.execute(
        () -> {
          try {
            if (e != epoch || isDestroyed()) return;
            JSONObject value = work.run();
            runOnUiThread(
                () -> {
                  if (e != epoch || isDestroyed()) return;
                  try {
                    done.run(value);
                  } catch (Exception ex) {
                    error(ex);
                  } finally {
                    finished.run();
                  }
                });
          } catch (Exception ex) {
            runOnUiThread(
                () -> {
                  if (e == epoch && !isDestroyed()) {
                    error(ex);
                    finished.run();
                  }
                });
          }
        });
  }

  void loginScreen() {
    base();
    add(root, text("AI", 44, ACCENT));
    add(root, text("欢迎回来", 32, TEXT));
    add(root, text("登录你的 AI Hub，继续思考与创造", 16, MUTED));
    EditText name = input("账号", false), pass = input("密码", false);
    pass.setInputType(129);
    add(root, name);
    add(root, pass);
    Button login = button("登 录", () -> {});
    login.setBackground(shape(ACCENT));
    login.setOnClickListener(
        v -> {
          if (name.getText().toString().trim().isEmpty() || pass.getText().length() == 0) {
            banner.setText("请输入账号和密码");
            return;
          }
          login.setEnabled(false);
          banner.setText("正在登录…");
          final String password = pass.getText().toString();
          request(
              () -> api.login(name.getText().toString().trim(), password),
              value -> {
                pass.setText("");
                user = value.getJSONObject("user").getString("username");
                home(0);
              },
              () -> login.setEnabled(true));
        });
    add(root, login);
    add(root, text("专属服务器 · 123.57.62.152:3001", 13, MUTED));
    add(root, text("当前服务器使用 HTTP，连接未加密", 12, MUTED));
    request(
        () -> api.request("/api/auth/status"),
        value -> {
          if (user.isEmpty() && value.optBoolean("registrationEnabled"))
            add(root, button("创建账号", () -> signup()));
        });
  }

  void signup() {
    EditText n = input("账号", false),
        p = input("密码，至少 8 位", false),
        confirm = input("再次输入密码", false);
    p.setInputType(129);
    confirm.setInputType(129);
    LinearLayout form = column();
    add(form, n);
    add(form, p);
    add(form, confirm);
    AlertDialog d =
        new AlertDialog.Builder(this)
            .setTitle("创建账号")
            .setView(form)
            .setPositiveButton("注册", null)
            .setNegativeButton("取消", null)
            .create();
    d.setOnShowListener(
        v ->
            d.getButton(-1)
                .setOnClickListener(
                    w -> {
                      if (!p.getText().toString().equals(confirm.getText().toString())) {
                        confirm.setError("两次密码不同");
                        return;
                      }
                      d.getButton(-1).setEnabled(false);
                      request(
                          () ->
                              api.request(
                                  "/api/auth/register",
                                  "POST",
                                  new JSONObject()
                                      .put("username", n.getText().toString())
                                      .put("password", p.getText().toString())),
                          r -> {
                            d.dismiss();
                            banner.setText("注册成功，请使用新账号登录");
                          },
                          () -> d.getButton(-1).setEnabled(true));
                    }));
    d.show();
  }

  void home(int next) {
    tab = next;
    base();
    LinearLayout head = new LinearLayout(this);
    TextView title =
        text(
            new String[] {
                  analysisConversation ? "分析结果" : "AI 对话",
                  "知识库",
                  "照片识别",
                  "我的",
                  "分析",
                  "简历分析",
                  "学习",
                  "视频"
                }
                [tab],
            tab == 0 ? 20 : 24,
            TEXT);
    head.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
    if (tab == 0) {
      Button advanced =
          button(
              "⋯",
              () -> {
                workbench = new Workbench(this);
                workbench.show(conversationId == null ? "/chat" : "/chat/" + conversationId);
              });
      advanced.setMinWidth(0);
      advanced.setMinimumWidth(0);
      advanced.setContentDescription("完整对话功能");
      head.addView(advanced, new LinearLayout.LayoutParams(dp(40), dp(36)));
      head.addView(button("历史", () -> history()));
      if (recoveringRun) head.addView(button("刷新", () -> recover(conversationId)));
      head.addView(
          button(
              "＋",
              () -> {
                if (running) {
                  banner.setText("请先停止当前回答");
                  return;
                }
                conversationId = null;
                analysisConversation = false;
                messages.clear();
                draft = "";
                home(0);
              }));
    }
    add(root, head);
    body = column();
    root.addView(body, new LinearLayout.LayoutParams(-1, 0, 1));
    if (tab == 0) chatPage();
    else if (tab == 1) knowledgePage();
    else if (tab == 2) ocrPage();
    else if (tab == 4) analysisPage();
    else if (tab == 5) {
      if (resumes == null) resumes = new ResumeModule(this);
      resumes.show();
    } else if (tab == 6) {
      if (study == null) study = new StudyModule(this);
      study.show();
    } else if (tab == 7) {
      if (video == null) video = new VideoModule(this);
      video.show();
    } else profilePage();
    nav = new LinearLayout(this);
    String[] labels = {"对话", "分析", "学习", "知识库", "识别", "视频", "我的"};
    int[] targets = {0, 4, 6, 1, 2, 7, 3};
    for (int i = 0; i < labels.length; i++) {
      final int target = targets[i];
      Button item =
          button(
              labels[i],
              () -> {
                hideKeyboard();
                home(target);
              });
      item.setTextSize(12);
      item.setMinWidth(0);
      item.setMinimumWidth(0);
      item.setPadding(dp(3), 0, dp(3), 0);
      if (tab == target || (tab == 5 && target == 4)) item.setTextColor(ACCENT);
      nav.addView(item, new LinearLayout.LayoutParams(0, dp(44), 1));
    }
    nav.setVisibility(keyboardVisible ? View.GONE : View.VISIBLE);
    add(root, nav);
  }

  String uploadKb = null;
  String draft = "";
  LinearLayout feed;
  ScrollView scroll;

  void hideKeyboard() {
    View focus = getCurrentFocus();
    if (focus != null) {
      ((InputMethodManager) getSystemService(INPUT_METHOD_SERVICE))
          .hideSoftInputFromWindow(focus.getWindowToken(), 0);
      focus.clearFocus();
    }
    if (root != null) root.requestFocus();
    keyboardVisible = false;
    if (nav != null) nav.setVisibility(View.VISIBLE);
  }

  void chooseSkills() {
    if (running) {
      banner.setText("请先停止当前回答");
      return;
    }
    hideKeyboard();
    banner.setText("正在加载技能…");
    request(
        () -> api.request("/api/skills"),
        v -> {
          banner.setText("");
          JSONArray rows = v.optJSONArray("items");
          skills = new JSONArray();
          if (rows != null)
            for (int i = 0; i < rows.length(); i++) {
              JSONObject item = rows.getJSONObject(i);
              if (item.optBoolean("enabled")) skills.put(item);
            }
          if (skills.length() == 0) {
            new AlertDialog.Builder(this)
                .setTitle("技能")
                .setMessage("服务器暂无已启用技能，请在 Web 技能中心配置。")
                .setPositiveButton("关闭", null)
                .show();
            return;
          }
          String[] names = new String[skills.length()];
          boolean[] checked = new boolean[skills.length()];
          LinkedHashSet<String> pending = new LinkedHashSet<>(selectedSkills);
          for (int i = 0; i < skills.length(); i++) {
            JSONObject item = skills.getJSONObject(i);
            names[i] =
                item.optString("name")
                    + ("terminal".equals(item.optString("type")) ? " · 执行需 Web 确认" : "");
            checked[i] = pending.contains(item.optString("id"));
          }
          new AlertDialog.Builder(this)
              .setTitle("选择技能")
              .setMultiChoiceItems(
                  names,
                  checked,
                  (d, index, on) -> {
                    String id = skills.optJSONObject(index).optString("id");
                    if (on) pending.add(id);
                    else pending.remove(id);
                  })
              .setPositiveButton(
                  "应用",
                  (d, w) -> {
                    selectedSkills = pending;
                    home(tab);
                  })
              .setNeutralButton(
                  "清空",
                  (d, w) -> {
                    selectedSkills.clear();
                    home(tab);
                  })
              .setNegativeButton("取消", null)
              .show();
        });
  }

  void chatPage() {
    LinearLayout tools = new LinearLayout(this);
    Button kb =
        button(
            selectedKb == null ? "知识库" : selectedKbName,
            () -> {
              hideKeyboard();
              chooseKb(
                  k -> {
                    selectedKb = k.has("id") ? k.optString("id") : null;
                    selectedKbName = k.optString("name", "不使用知识库");
                    home(0);
                  },
                  true);
            });
    kb.setTextSize(13);
    tools.addView(kb, new LinearLayout.LayoutParams(0, dp(38), 1));
    Button skill = button("技能 · " + selectedSkills.size(), () -> chooseSkills());
    skill.setTextSize(13);
    tools.addView(skill, new LinearLayout.LayoutParams(0, dp(38), 1));
    Button think =
        button(
            thinking ? "思考 ✓" : "思考",
            () -> {
              thinking = !thinking;
              home(0);
            });
    think.setTextSize(13);
    tools.addView(think, new LinearLayout.LayoutParams(0, dp(38), 1));
    add(body, tools);
    scroll = new ScrollView(this);
    feed = column();
    scroll.setFillViewport(true);
    scroll.setOnScrollChangeListener(
        (v, x, y, oldX, oldY) -> {
          if (y < oldY) followBottom = false;
          if (jumpToLatest != null)
            jumpToLatest.setVisibility(followBottom ? View.GONE : View.VISIBLE);
        });
    scroll.addView(feed);
    scroll.setOnTouchListener(
        (v, event) -> {
          if (event.getAction() == android.view.MotionEvent.ACTION_DOWN) hideKeyboard();
          if (event.getAction() == android.view.MotionEvent.ACTION_MOVE) {
            manualScrollVersion++;
            followBottom = false;
            if (jumpToLatest != null) jumpToLatest.setVisibility(View.VISIBLE);
          }
          return false;
        });
    body.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
    renderMessages();
    jumpToLatest =
        button(
            "回到最新",
            () -> {
              followBottom = true;
              manualScrollVersion++;
              scroll.scrollTo(0, Math.max(0, feed.getHeight() - scroll.getHeight()));
              jumpToLatest.setVisibility(View.GONE);
            });
    jumpToLatest.setVisibility(followBottom ? View.GONE : View.VISIBLE);
    add(body, jumpToLatest);
    if (!attachmentName.isEmpty()) {
      LinearLayout card = column();
      card.setPadding(dp(10), dp(6), dp(10), dp(6));
      card.setBackground(shape(CARD));
      LinearLayout summary = new LinearLayout(this), info = column();
      if (attachmentPhoto != null) {
        ImageView image = new ImageView(this);
        image.setImageBitmap(attachmentPhoto);
        image.setScaleType(ImageView.ScaleType.CENTER_CROP);
        summary.addView(image, new LinearLayout.LayoutParams(dp(48), dp(48)));
      }
      TextView name = text("附件 · " + attachmentName, 14, TEXT);
      name.setMaxLines(1);
      name.setEllipsize(android.text.TextUtils.TruncateAt.END);
      add(info, name);
      add(
          info,
          text(
              attachmentError.isEmpty() ? attachmentStatus : attachmentError,
              12,
              attachmentError.isEmpty() ? MUTED : Color.rgb(255, 184, 80)));
      summary.addView(info, new LinearLayout.LayoutParams(0, -2, 1));
      add(card, summary);
      LinearLayout actions = new LinearLayout(this);
      if (!attachmentText.isEmpty())
        actions.addView(
            button(
                "预览",
                () ->
                    new AlertDialog.Builder(this)
                        .setTitle(attachmentName)
                        .setMessage(attachmentText)
                        .setPositiveButton("关闭", null)
                        .show()));
      if (!attachmentError.isEmpty())
        actions.addView(
            button(
                "重试",
                () -> {
                  if (attachmentUri != null) attachFile(attachmentUri);
                }));
      actions.addView(button("移除", () -> removeAttachment()));
      add(card, actions);
      add(body, card);
    }
    LinearLayout attachments = new LinearLayout(this);
    attachments.addView(
        button(attaching ? "解析中…" : "＋ 照片 / 文件", () -> chooseAttachment()),
        new LinearLayout.LayoutParams(0, dp(34), 1));
    attachments.addView(
        button("语音", () -> voiceInput()), new LinearLayout.LayoutParams(dp(68), dp(34)));
    add(body, attachments);
    LinearLayout row = new LinearLayout(this);
    row.setGravity(Gravity.BOTTOM);
    composer = input("输入消息…", true);
    composer.setMaxLines(3);
    composer.setMinLines(1);
    composer.setMinimumHeight(dp(44));
    composer.setPadding(dp(10), dp(8), dp(10), dp(8));
    composer.setText(draft);
    watch(composer, v -> draft = v);
    row.addView(composer, new LinearLayout.LayoutParams(0, -2, 1));
    Button hide = button("⌄", () -> hideKeyboard());
    hide.setContentDescription("收起键盘");
    hide.setMinWidth(0);
    hide.setMinimumWidth(0);
    row.addView(hide, new LinearLayout.LayoutParams(dp(42), dp(44)));
    Button send =
        button(
            running ? "■" : "↑",
            () -> {
              hideKeyboard();
              if (running) {
                stop();
                return;
              }
              String q = composer.getText().toString().trim();
              if (q.isEmpty() && attachmentText.isEmpty()) return;
              composer.setText("");
              draft = "";
              send(q);
            });
    sendButton = send;
    send.setContentDescription(running ? "停止生成" : "发送消息");
    send.setMinWidth(0);
    send.setMinimumWidth(0);
    send.setBackground(shape(ACCENT));
    row.addView(send, new LinearLayout.LayoutParams(dp(44), dp(44)));
    add(body, row);
  }

  void analysisPage() {
    ScrollView scroll = new ScrollView(this);
    LinearLayout form = column();
    scroll.addView(form);
    body.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
    add(
        form,
        button(
            "简历分析 · 评分 / 优化 / 岗位匹配",
            () -> {
              if (resumes == null) resumes = new ResumeModule(this);
              home(5);
              resumes.load();
            }));
    add(form, text("把复杂问题，拆成可执行的方案", 20, TEXT));
    add(form, text("填写目标与资料，AI 将输出结论、依据、方案对比、风险和行动建议。", 14, MUTED));
    add(
        form,
        button(
            "分析类型 · " + analysisKind,
            () ->
                new AlertDialog.Builder(this)
                    .setTitle("分析类型")
                    .setItems(
                        new String[] {"问题分析", "方案对比", "资料分析"},
                        (d, i) -> {
                          analysisKind = new String[] {"问题分析", "方案对比", "资料分析"}[i];
                          home(4);
                        })
                    .show()));
    add(
        form,
        button(
            "上传分析资料 / 照片",
            () -> {
              Intent i =
                  new Intent(Intent.ACTION_OPEN_DOCUMENT)
                      .addCategory(Intent.CATEGORY_OPENABLE)
                      .setType("*/*");
              startActivityForResult(Intent.createChooser(i, "选择分析资料或照片"), 29);
            }));
    for (JSONObject resource : new ArrayList<>(analysisResources)) {
      add(form, text(resource.optString("name") + " · " + resource.optString("status"), 14, TEXT));
      if (!resource.optString("error").isEmpty())
        add(form, text(resource.optString("error"), 13, MUTED));
      add(
          form,
          button(
              "预览资料",
              () ->
                  new AlertDialog.Builder(this)
                      .setTitle(resource.optString("name"))
                      .setMessage(resource.optString("text", resource.optString("error")))
                      .setPositiveButton("关闭", null)
                      .show()));
      add(
          form,
          button(
              "移除资料",
              () -> {
                analysisResources.remove(resource);
                home(4);
              }));
    }
    EditText goal = input("需要分析的问题（可选）", true);
    goal.setText(analysisGoal);
    watch(goal, v -> analysisGoal = v);
    add(form, goal);
    EditText material = input("相关资料、背景或待对比的方案", true);
    material.setMinLines(5);
    material.setText(analysisMaterial);
    watch(material, v -> analysisMaterial = v);
    add(form, material);
    EditText constraints = input("约束条件、预算或期望输出", true);
    constraints.setText(analysisConstraints);
    watch(constraints, v -> analysisConstraints = v);
    add(form, constraints);
    add(
        form,
        button(
            "知识库 · " + selectedKbName,
            () ->
                chooseKb(
                    k -> {
                      selectedKb = k.has("id") ? k.optString("id") : null;
                      selectedKbName = k.optString("name", "不使用知识库");
                      home(4);
                    },
                    true)));
    add(form, button("技能 · " + selectedSkills.size(), () -> chooseSkills()));
    Button start = button("开始分析", () -> startAnalysis());
    start.setBackground(shape(ACCENT));
    LinearLayout actions = new LinearLayout(this);
    actions.addView(start, new LinearLayout.LayoutParams(0, dp(44), 1));
    Button dismiss = button("⌄", () -> hideKeyboard());
    dismiss.setContentDescription("收起键盘");
    dismiss.setMinimumWidth(0);
    dismiss.setMinWidth(0);
    actions.addView(dismiss, new LinearLayout.LayoutParams(dp(44), dp(44)));
    add(body, actions);
  }

  String analysisResourceText() {
    StringBuilder text = new StringBuilder();
    for (JSONObject resource : analysisResources)
      text.append("\n【资料：")
          .append(resource.optString("name"))
          .append("】\n")
          .append(resource.optString("text"));
    return text.toString();
  }

  void addAnalysisFile(Uri uri) {
    if (analysisResources.size() >= 4) {
      banner.setText("最多上传4份分析资料");
      return;
    }
    final int e = epoch;
    final JSONObject item = new JSONObject();
    try {
      item.put("name", uri.getLastPathSegment()).put("status", "解析中");
    } catch (Exception ignored) {
    }
    analysisResources.add(item);
    if (tab == 4) home(4);
    pool.execute(
        () -> {
          try {
            String name = "资料.txt";
            try (android.database.Cursor c =
                getContentResolver().query(uri, new String[] {"_display_name"}, null, null, null)) {
              if (c != null && c.moveToFirst()) name = c.getString(0);
            }
            final String label = name;
            runOnUiThread(
                () -> {
                  if (e == epoch && analysisResources.contains(item)) {
                    try {
                      item.put("name", label);
                    } catch (Exception ignored) {
                    }
                    if (tab == 4) home(4);
                  }
                });
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (InputStream in = getContentResolver().openInputStream(uri)) {
              byte[] bytes = new byte[8192];
              int n;
              while ((n = in.read(bytes)) != -1) {
                if (out.size() + n > 12 * 1024 * 1024) throw new IOException("资料最大12MB");
                out.write(bytes, 0, n);
              }
            }
            JSONObject r =
                api.upload(null, name, getContentResolver().getType(uri), out.toByteArray());
            String text = r.optString("text");
            if (text.trim().isEmpty()) throw new IOException("资料未解析到文字");
            runOnUiThread(
                () -> {
                  if (e != epoch || !analysisResources.contains(item)) return;
                  try {
                    item.put("text", text).put("status", "已就绪");
                  } catch (Exception ignored) {
                  }
                  if (tab == 4) home(4);
                });
          } catch (Exception ex) {
            runOnUiThread(
                () -> {
                  if (e != epoch || !analysisResources.contains(item)) return;
                  try {
                    item.put("status", "失败").put("error", ex.getMessage());
                  } catch (Exception ignored) {
                  }
                  if (tab == 4) home(4);
                });
          }
        });
  }

  String analysisPrompt() {
    return "分析任务："
        + analysisKind
        + "\n目标："
        + (analysisGoal.trim().isEmpty() ? "请根据资料自动梳理重点并分析" : analysisGoal)
        + "\n资料："
        + analysisMaterial
        + analysisResourceText()
        + "\n约束："
        + analysisConstraints
        + "\n请完成结构化分析：先给结论，再列证据与推断、关键问题、备选方案对比、风险、按优先级排列的行动建议。资料不足时明确缺口，不要编造事实。";
  }

  void startAnalysis() {
    if (running) {
      banner.setText("请先停止当前回答");
      return;
    }
    if (analysisGoal.trim().isEmpty()
        && analysisMaterial.trim().isEmpty()
        && analysisResources.isEmpty()
        && selectedKb == null) {
      banner.setText("请上传资料、填写背景或选择知识库；问题可以留空");
      return;
    }
    for (JSONObject resource : analysisResources)
      if (!resource.optString("status").equals("已就绪")) {
        banner.setText("请等待资料解析完成，或移除失败资料");
        return;
      }
    String prompt = analysisPrompt();
    if (prompt.length() > 32000) {
      banner.setText("分析资料过长，请缩短后重试");
      return;
    }
    hideKeyboard();
    removeAttachment();
    conversationId = null;
    messages.clear();
    analysisConversation = true;
    draft = "";
    send(prompt);
  }

  void renderMessages() {
    if (feed == null || tab != 0) return;
    final int oldY = scroll.getScrollY();
    final boolean follow = followBottom;
    feed.removeAllViews();
    answerViews.clear();
    reasonViews.clear();
    if (messages.isEmpty()) {
      add(feed, text("今天，想探索什么？", 20, TEXT));
      add(feed, text("直接提问，或前往「分析」拆解复杂问题。", 14, MUTED));
    }
    for (JSONObject m : messages) {
      JSONObject savedMeta = m.optJSONObject("meta");
      if (savedMeta != null && !m.has("reasoning"))
        try {
          m.put("reasoning", savedMeta.optString("reasoning"));
        } catch (Exception ignored) {
        }
      LinearLayout card = column();
      card.setPadding(dp(14), dp(8), dp(14), dp(8));
      card.setBackground(shape(CARD));
      add(card, text("user".equals(m.optString("role")) ? "你" : "AI Hub", 12, ACCENT));
      TextView content =
          text(m.optString("content").isEmpty() ? "正在思考…" : m.optString("content"), 16, TEXT);
      content.setTextIsSelectable(!running || messages.get(messages.size() - 1) != m);
      if (!"user".equals(m.optString("role"))) {
        Button toggle =
            button(
                "思考过程 · 点击展开 / 收起",
                () -> {
                  if (!expandedReasons.add(m)) expandedReasons.remove(m);
                  TextView rv = reasonViews.get(m);
                  if (rv != null)
                    rv.setVisibility(expandedReasons.contains(m) ? View.VISIBLE : View.GONE);
                });
        add(card, toggle);
        TextView reason = text(m.optString("reasoning", "当前模型未提供思考内容"), 14, MUTED);
        reason.setTextIsSelectable(!running || messages.get(messages.size() - 1) != m);
        reason.setVisibility(expandedReasons.contains(m) ? View.VISIBLE : View.GONE);
        reasonViews.put(m, reason);
        add(card, reason);
      }
      add(card, content);
      answerViews.put(m, content);
      JSONObject meta = m.optJSONObject("meta");
      if (meta != null && !m.has("reasoning"))
        try {
          m.put("reasoning", meta.optString("reasoning"));
        } catch (Exception ignored) {
        }
      if (meta != null) {
        JSONArray attached = meta.optJSONArray("attachments");
        if (attached == null) attached = meta.optJSONArray("images");
        if (attached != null)
          for (int i = 0; i < attached.length(); i++)
            add(card, text("📎 " + attached.optJSONObject(i).optString("name", "附件"), 12, ACCENT));
        String status = meta.optString("status");
        if (!status.isEmpty() && !"completed".equals(status) && !"done".equals(status))
          add(card, text(status, 12, MUTED));
        String path =
            meta.optString(
                "url", meta.has("fileId") ? "/api/exports/" + meta.optString("fileId") : "");
        if (!path.isEmpty()) add(card, button("下载文件", () -> download(path)));
      }
      add(feed, card);
    }
    scroll.post(
        () -> {
          if (follow && followBottom)
            scroll.scrollTo(0, Math.max(0, feed.getHeight() - scroll.getHeight()));
          else scroll.scrollTo(0, oldY);
          if (!follow) followBottom = false;
        });
  }

  void send(String q) {
    if (running || attaching) return;
    if (!attachmentName.isEmpty() && attachmentText.isEmpty()) {
      banner.setText("附件尚未就绪，请重试或移除后发送");
      return;
    }
    if (!attachmentText.isEmpty())
      q = (q.isEmpty() ? "请分析附件内容" : q) + "\n\n【用户附件：" + attachmentName + "】\n" + attachmentText;
    if (q.length() > 32000) {
      banner.setText("内容过长，请缩短后重试");
      return;
    }
    final String attachedName = attachmentName;
    attachmentText = "";
    attachmentName = "";
    attachmentUri = null;
    attachmentPhoto = null;
    attachmentError = "";
    attachmentStatus = "";
    ++attachmentAttempt;
    followBottom = true;
    running = true;
    assistantId = null;
    recoveringRun = false;
    try {
      messages.add(
          new JSONObject()
              .put("role", "user")
              .put("content", q)
              .put(
                  "meta",
                  attachedName.isEmpty()
                      ? new JSONObject()
                      : new JSONObject()
                          .put(
                              "attachments",
                              new JSONArray().put(new JSONObject().put("name", attachedName)))));
      JSONObject answer = new JSONObject().put("role", "assistant").put("content", "");
      messages.add(answer);
      expandedReasons.add(answer);
      home(0);
      JSONObject payload =
          new JSONObject()
              .put("message", q)
              .put("skillIds", new JSONArray(selectedSkills))
              .put("thinking", thinking || analysisConversation);
      if (!attachedName.isEmpty())
        payload.put(
            "attachments",
            new JSONArray().put(new JSONObject().put("name", attachedName).put("text", "")));
      if (conversationId != null) payload.put("conversationId", conversationId);
      if (selectedKb != null)
        payload.put("useKnowledge", true).put("kbIds", new JSONArray().put(selectedKb));
      final NativeApi.StreamControl control = new NativeApi.StreamControl();
      streamControl = control;
      final int e = epoch, run = ++runSerial;
      pool.execute(
          () -> {
            try {
              if (e != epoch || run != runSerial) return;
              api.stream(
                  payload,
                  event ->
                      runOnUiThread(
                          () -> {
                            if (e != epoch) return;
                            if (run != runSerial) {
                              if (event.optString("type").equals("meta")) {
                                final String lateId = event.optString("assistantId");
                                pool.execute(
                                    () -> {
                                      try {
                                        api.request(
                                            "/api/chat/stop",
                                            "POST",
                                            new JSONObject().put("messageId", lateId));
                                      } catch (Exception ignored) {
                                      }
                                      control.cancel();
                                    });
                              }
                              return;
                            }
                            try {
                              String type = event.optString("type");
                              if (type.equals("meta")) {
                                conversationId = event.optString("conversationId");
                                assistantId = event.optString("assistantId");
                              } else if (type.equals("delta")) {
                                answer.put(
                                    "content",
                                    answer.optString("content") + event.optString("content"));
                                updateAnswer(answer);
                              } else if (type.equals("reasoning")) {
                                answer.put(
                                    "reasoning",
                                    answer.optString("reasoning") + event.optString("content"));
                                updateAnswer(answer);
                              } else if (type.equals("notice") || type.equals("error")) {
                                banner.setText(
                                    event.optString("message", event.optString("error")));
                              } else if (type.equals("file")) {
                                answer.put("meta", event);
                                renderMessages();
                              } else if (type.equals("done")) {
                                running = false;
                                String status = event.optString("status", "done");
                                JSONObject meta = answer.optJSONObject("meta");
                                if (meta == null) meta = new JSONObject();
                                meta.put("status", status);
                                answer.put("meta", meta);
                                if (!status.equals("completed") && !status.equals("done"))
                                  banner.setText(
                                      status.equals("stopped") ? "已停止，保留部分回答" : "生成未完成，请查看回答状态");
                                if (tab == 0) {
                                  renderMessages();
                                  if (sendButton != null) {
                                    sendButton.setText("↑");
                                    sendButton.setContentDescription("发送消息");
                                  }
                                }
                              }
                            } catch (Exception ex) {
                              error(ex);
                            }
                          }),
                  control);
            } catch (Exception ex) {
              runOnUiThread(
                  () -> {
                    if (e == epoch && run == runSerial) {
                      running = false;
                      try {
                        answer.put("meta", new JSONObject().put("status", "interrupted"));
                      } catch (Exception ignored) {
                      }
                      error(ex);
                      if (tab == 0 && !user.isEmpty()) home(0);
                      banner.setText(ex.getMessage());
                    }
                  });
            }
          });
    } catch (Exception ex) {
      running = false;
      error(ex);
    }
  }

  void updateAnswer(JSONObject answer) {
    final int y = scroll == null ? 0 : scroll.getScrollY(), version = manualScrollVersion;
    TextView content = answerViews.get(answer), reason = reasonViews.get(answer);
    if (content != null)
      content.setText(
          answer.optString("content").isEmpty() ? "正在思考…" : answer.optString("content"));
    if (reason != null) reason.setText(answer.optString("reasoning", "当前模型未提供思考内容"));
    if (followBottom && scroll != null)
      scroll.post(
          () -> {
            if (followBottom)
              scroll.scrollTo(0, Math.max(0, feed.getHeight() - scroll.getHeight()));
          });
    if (!followBottom && scroll != null)
      scroll.post(
          () -> {
            if (!followBottom && version == manualScrollVersion) scroll.scrollTo(0, y);
          });
  }

  void stop() {
    if (!running) return;
    final String id = assistantId;
    final NativeApi.StreamControl control = streamControl;
    ++runSerial;
    running = false;
    recoveringRun = false;
    if (!messages.isEmpty())
      try {
        JSONObject answer = messages.get(messages.size() - 1);
        JSONObject meta = answer.optJSONObject("meta");
        if (meta == null) meta = new JSONObject();
        meta.put("status", "stopped");
        answer.put("meta", meta);
      } catch (Exception ignored) {
      }
    if (sendButton != null) {
      sendButton.setText("↑");
      sendButton.setContentDescription("发送消息");
    }
    renderMessages();
    banner.setText(id == null ? "已停止显示，连接建立后将自动停止服务端任务" : "已停止，保留部分回答");
    if (id != null)
      pool.execute(
          () -> {
            if (control != null) control.cancel();
            try {
              api.request("/api/chat/stop", "POST", new JSONObject().put("messageId", id));
            } catch (Exception ex) {
              runOnUiThread(() -> banner.setText("本地已停止；服务端停止失败，请在历史会话中检查：" + ex.getMessage()));
            } finally {
              if (control != null) control.cancel();
            }
          });
  }

  void voiceInput() {
    if (running) {
      banner.setText("请先停止回答，再输入下一条消息");
      return;
    }
    hideKeyboard();
    Intent i = new Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
    i.putExtra(
        android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL,
        android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
    i.putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
    i.putExtra(android.speech.RecognizerIntent.EXTRA_PROMPT, "说完后可在输入框校对，不会自动发送");
    try {
      startActivityForResult(i, 25);
    } catch (ActivityNotFoundException ex) {
      banner.setText("本机没有语音识别服务，可使用系统键盘语音输入");
    }
  }

  void chooseAttachment() {
    if (running || attaching) return;
    new AlertDialog.Builder(this)
        .setTitle("聊天附件 · 最大 12MB")
        .setItems(
            new String[] {"照片 / 图片", "文件（PDF、Word、Excel、PPT、文本和代码）", "拍照"},
            (d, which) -> {
              if (which == 2) {
                cameraUri = Uri.parse("content://com.noetix.aihub.files/camera.jpg");
                Intent camera = new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE);
                camera.putExtra(android.provider.MediaStore.EXTRA_OUTPUT, cameraUri);
                camera.addFlags(
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                try {
                  startActivityForResult(camera, 26);
                } catch (Exception ex) {
                  error(new IOException("无法打开相机，请选择照片"));
                }
                return;
              }
              Intent i =
                  new Intent(Intent.ACTION_OPEN_DOCUMENT)
                      .addCategory(Intent.CATEGORY_OPENABLE)
                      .setType(which == 0 ? "image/*" : "*/*");
              startActivityForResult(Intent.createChooser(i, "选择聊天附件"), 24);
            })
        .setNegativeButton("取消", null)
        .show();
  }

  void attachFile(Uri uri) {
    final int account = epoch;
    if (attaching) return;
    final int attempt = ++attachmentAttempt;
    attachmentUri = uri;
    attachmentPhoto = null;
    attachmentName = uri.getLastPathSegment() == null ? "所选文件" : uri.getLastPathSegment();
    attachmentText = "";
    attachmentError = "";
    attachmentStatus = "正在上传并解析…";
    attaching = true;
    if (tab == 0) home(0);
    banner.setText("正在解析附件…");
    pool.execute(
        () -> {
          try {
            String name = "file.txt";
            try (android.database.Cursor c =
                getContentResolver().query(uri, new String[] {"_display_name"}, null, null, null)) {
              if (c != null && c.moveToFirst()) name = c.getString(0);
            }
            final String selectedName = name;
            runOnUiThread(
                () -> {
                  if (account == epoch && attempt == attachmentAttempt) {
                    attachmentName = selectedName;
                    if (tab == 0) home(0);
                  }
                });
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (InputStream in = getContentResolver().openInputStream(uri)) {
              byte[] buffer = new byte[8192];
              int n;
              while ((n = in.read(buffer)) != -1) {
                if (out.size() + n > 12 * 1024 * 1024) throw new IOException("聊天附件最大12MB");
                out.write(buffer, 0, n);
              }
            }
            byte[] bytes = out.toByteArray();
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
            if (bounds.outWidth > 0 && bounds.outHeight > 0) {
              BitmapFactory.Options options = new BitmapFactory.Options();
              options.inSampleSize = 1;
              while (Math.max(bounds.outWidth, bounds.outHeight) / options.inSampleSize > 256)
                options.inSampleSize *= 2;
              final Bitmap thumbnail =
                  BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
              runOnUiThread(
                  () -> {
                    if (account == epoch && attempt == attachmentAttempt) {
                      attachmentPhoto = thumbnail;
                      if (tab == 0) home(0);
                    }
                  });
            }
            JSONObject result = api.upload(null, name, getContentResolver().getType(uri), bytes);
            final String filename = name;
            runOnUiThread(
                () -> {
                  if (account != epoch || attempt != attachmentAttempt) return;
                  attaching = false;
                  attachmentName = filename;
                  attachmentText = result.optString("text");
                  attachmentStatus =
                      attachmentText.trim().isEmpty()
                          ? "未识别到文字"
                          : "已就绪 · " + attachmentText.length() + "字";
                  attachmentError = attachmentText.trim().isEmpty() ? "未提取到文字，请换用清晰图片或文本文件" : "";
                  if (tab == 0) home(0);
                  banner.setText(attachmentText.isEmpty() ? "附件未提取到文字" : "附件已就绪，发送前可移除");
                });
          } catch (Exception ex) {
            runOnUiThread(
                () -> {
                  if (account == epoch && attempt == attachmentAttempt) {
                    attaching = false;
                    attachmentStatus = "添加失败";
                    attachmentError =
                        ex instanceof NativeApi.Failure && ((NativeApi.Failure) ex).status == 404
                            ? "服务器缺少附件解析接口，请更新本次服务器包后重试"
                            : ex.getMessage();
                    if (tab == 0) home(0);
                    if (ex instanceof NativeApi.Failure && ((NativeApi.Failure) ex).status == 401)
                      error(ex);
                  }
                });
          }
        });
  }

  void history() {
    if (running) {
      banner.setText("请先停止当前回答");
      return;
    }
    request(
        () -> api.request("/api/conversations"),
        value -> {
          JSONArray items = value.optJSONArray("items");
          String[] titles = new String[items.length()];
          for (int i = 0; i < titles.length; i++)
            titles[i] = items.getJSONObject(i).optString("title", "新对话");
          if (titles.length == 0) {
            banner.setText("还没有历史对话");
            return;
          }
          new AlertDialog.Builder(this)
              .setTitle("历史会话")
              .setItems(
                  titles,
                  (d, which) -> {
                    try {
                      String id = items.getJSONObject(which).getString("id");
                      recover(id);
                    } catch (Exception ex) {
                      error(ex);
                    }
                  })
              .show();
        });
  }

  void recover(String id) {
    if (id == null) return;
    request(
        () -> api.request("/api/conversations/" + id),
        r -> {
          conversationId = id;
          JSONObject conv = r.optJSONObject("conversation");
          if (conv != null) {
            JSONArray ids = conv.optJSONArray("skillIds");
            selectedSkills.clear();
            if (ids != null)
              for (int k = 0; k < ids.length(); k++) selectedSkills.add(ids.optString(k));
          }
          messages.clear();
          JSONArray rows = r.getJSONArray("messages");
          running = false;
          recoveringRun = false;
          for (int j = 0; j < rows.length(); j++) {
            JSONObject m = rows.getJSONObject(j);
            messages.add(m);
            JSONObject meta = m.optJSONObject("meta");
            if (meta != null && !m.has("reasoning"))
              try {
                m.put("reasoning", meta.optString("reasoning"));
              } catch (Exception ignored) {
              }
            if (meta != null && "running".equals(meta.optString("status"))) {
              assistantId = m.optString("id");
              running = true;
              recoveringRun = true;
            }
          }
          analysisConversation =
              !messages.isEmpty() && messages.get(0).optString("content").startsWith("分析任务：");
          home(0);
        });
  }

  interface Pick {
    void accept(JSONObject kb) throws Exception;
  }

  /** 视频/学习页要显示知识库名字，但 bases 只有选库时才加载；这里补一次并重画。 */
  void ensureBases() {
    if (basesLoaded) return;
    basesLoaded = true;
    request(
        () -> api.request("/api/knowledge-bases"),
        v -> {
          JSONArray rows = v.optJSONArray("items");
          if (rows != null) bases = rows;
          if (tab == 7 && video != null) video.redraw();
          else if (tab == 6 && study != null) study.redraw();
        });
  }

  void chooseKb(Pick pick, boolean none) {
    request(
        () -> api.request("/api/knowledge-bases"),
        v -> {
          bases = v.getJSONArray("items");
          basesLoaded = true;
          ArrayList<String> names = new ArrayList<>();
          if (none) names.add("不使用知识库");
          for (int i = 0; i < bases.length(); i++)
            names.add(bases.getJSONObject(i).optString("name"));
          if (names.isEmpty()) {
            banner.setText("请先在知识库页面新建资料库");
            return;
          }
          new AlertDialog.Builder(this)
              .setTitle("选择知识库")
              .setItems(
                  names.toArray(new String[0]),
                  (d, i) -> {
                    try {
                      pick.accept(
                          none && i == 0
                              ? new JSONObject()
                              : bases.getJSONObject(i - (none ? 1 : 0)));
                    } catch (Exception ex) {
                      error(ex);
                    }
                  })
              .show();
        });
  }

  void knowledgePage() {
    add(body, text("让每一份资料，都成为答案", 16, MUTED));
    add(
        body,
        button(
            "＋ 新建知识库",
            () ->
                prompt(
                    "新建知识库",
                    "知识库名称",
                    name ->
                        request(
                            () ->
                                api.request(
                                    "/api/knowledge-bases",
                                    "POST",
                                    new JSONObject().put("name", name)),
                            v -> {
                              if (tab == 1) home(1);
                            }))));
    ScrollView list = new ScrollView(this);
    LinearLayout items = column();
    list.addView(items);
    body.addView(list);
    request(
        () -> api.request("/api/knowledge-bases"),
        r -> {
          if (tab != 1) return;
          JSONArray rows = r.getJSONArray("items");
          items.removeAllViews();
          if (rows.length() == 0) add(items, text("还没有资料。新建知识库，或识别一张照片。", 16, MUTED));
          for (int i = 0; i < rows.length(); i++) {
            JSONObject kb = rows.getJSONObject(i);
            add(
                items,
                button(
                    kb.optString("name") + "  ·  " + kb.optInt("doc_count") + " 份文档",
                    () -> documents(kb)));
          }
        });
  }

  interface Enter {
    void accept(String value);
  }

  void prompt(String title, String hint, Enter action) {
    EditText e = input(hint, false);
    new AlertDialog.Builder(this)
        .setTitle(title)
        .setView(e)
        .setPositiveButton(
            "保存",
            (d, w) -> {
              String value = e.getText().toString().trim();
              if (!value.isEmpty()) action.accept(value);
            })
        .setNegativeButton("取消", null)
        .show();
  }

  void documents(JSONObject kb) {
    String id = kb.optString("id");
    request(
        () -> api.request("/api/knowledge-bases/" + id + "/documents"),
        r -> {
          JSONArray rows = r.getJSONArray("items");
          String[] titles = new String[rows.length()];
          for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            titles[i] = row.optString("title") + " · " + row.optString("status");
          }
          new AlertDialog.Builder(this)
              .setTitle(kb.optString("name"))
              .setNeutralButton(
                  "上传文件",
                  (d, w) -> {
                    uploadKb = id;
                    Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                    i.setType("*/*");
                    startActivityForResult(Intent.createChooser(i, "选择文档或图片"), 23);
                  })
              .setItems(
                  titles,
                  (d, which) -> {
                    try {
                      JSONObject doc = rows.getJSONObject(which);
                      request(
                          () -> api.request("/api/documents/" + doc.getString("id") + "/content"),
                          v -> {
                            TextView t =
                                text(v.optString("content", v.optString("text")), 16, Color.DKGRAY);
                            t.setTextIsSelectable(true);
                            ScrollView s = new ScrollView(this);
                            s.addView(t);
                            new AlertDialog.Builder(this)
                                .setTitle(doc.optString("title"))
                                .setView(s)
                                .setPositiveButton("关闭", null)
                                .show();
                          });
                    } catch (Exception e) {
                      error(e);
                    }
                  })
              .setPositiveButton(
                  "存入文字",
                  (d, w) -> {
                    final EditText title = input("标题", false), content = input("文字内容", true);
                    LinearLayout form = column();
                    add(form, title);
                    add(form, content);
                    new AlertDialog.Builder(this)
                        .setTitle("添加笔记")
                        .setView(form)
                        .setPositiveButton(
                            "保存",
                            (x, y) ->
                                request(
                                    () ->
                                        api.request(
                                            "/api/knowledge-bases/" + id + "/documents",
                                            "POST",
                                            new JSONObject()
                                                .put("title", title.getText().toString())
                                                .put("content", content.getText().toString())),
                                    v -> {
                                      banner.setText("已保存，正在建立索引");
                                      if (tab == 1) home(1);
                                    }))
                        .setNegativeButton("取消", null)
                        .show();
                  })
              .setNegativeButton("关闭", null)
              .show();
        });
  }

  void ocrPage() {
    if (ocrPhoto != null) {
      ImageView preview = new ImageView(this);
      preview.setImageBitmap(ocrPhoto);
      preview.setScaleType(ImageView.ScaleType.FIT_CENTER);
      preview.setContentDescription("查看原始照片");
      preview.setOnClickListener(
          v -> {
            hideKeyboard();
            previewOcrPhoto();
          });
      body.addView(preview, new LinearLayout.LayoutParams(-1, dp(140)));
    }
    if (ocrBusy) add(body, button("停止识别", () -> stopOcr()));
    else if (ocrUri != null) add(body, button("重新识别", () -> recognizePhoto(ocrUri)));
    LinearLayout host = body;
    ScrollView container = new ScrollView(this);
    LinearLayout body = column();
    container.addView(body);
    host.addView(container, new LinearLayout.LayoutParams(-1, 0, 1));
    add(body, text("拍一张照片，把文字留下", 22, TEXT));
    add(body, text("识别后可校对；发给 AI 会新建对话并自动发送文字。", 14, MUTED));
    add(
        body,
        button(
            ocrBusy ? "正在识别…" : "从相册选择照片",
            () -> {
              if (ocrBusy) return;
              Intent i = new Intent(Intent.ACTION_GET_CONTENT);
              i.setType("image/*");
              startActivityForResult(Intent.createChooser(i, "选择照片"), 21);
            }));
    add(
        body,
        button(
            "拍照识别",
            () -> {
              if (ocrBusy) return;
              cameraUri = Uri.parse("content://com.noetix.aihub.files/camera.jpg");
              Intent i = new Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE);
              i.putExtra(android.provider.MediaStore.EXTRA_OUTPUT, cameraUri);
              i.addFlags(
                  Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
              try {
                startActivityForResult(i, 22);
              } catch (Exception e) {
                error(new IOException("无法打开相机，请从相册选择"));
              }
            }));
    ocrTitle = input("笔记标题", false);
    ocrTitle.setText(photoTitle);
    watch(ocrTitle, v -> photoTitle = v);
    add(body, ocrTitle);
    ocrText = input("识别结果可在这里编辑，也可以手动输入", true);
    ocrText.setEnabled(!ocrBusy);
    ocrText.setGravity(Gravity.TOP);
    ocrText.setText(photoText);
    watch(ocrText, v -> photoText = v);
    body.addView(ocrText, new LinearLayout.LayoutParams(-1, dp(180)));
    add(
        host,
        button(
            "发给 AI · 新对话",
            () -> {
              photoText = ocrText.getText().toString();
              sendPhotoToAI();
            }));
    add(
        host,
        button(
            "保存到知识库",
            () -> {
              photoText = ocrText.getText().toString();
              photoTitle = ocrTitle.getText().toString();
              if (photoText.trim().isEmpty()) {
                banner.setText("请先识别或填写文字");
                return;
              }
              chooseKb(
                  k ->
                      request(
                          () ->
                              api.request(
                                  "/api/knowledge-bases/" + k.getString("id") + "/documents",
                                  "POST",
                                  new JSONObject()
                                      .put("title", photoTitle)
                                      .put("content", photoText)
                                      .put("sourceName", "照片 OCR")),
                          v -> banner.setText("已保存，正在建立索引")),
                  false);
            }));
  }

  @Override
  public boolean dispatchTouchEvent(MotionEvent event) {
    if (event.getAction() == MotionEvent.ACTION_DOWN) {
      View focused = getCurrentFocus();
      if (focused instanceof EditText) {
        android.graphics.Rect bounds = new android.graphics.Rect();
        focused.getGlobalVisibleRect(bounds);
        if (!bounds.contains((int) event.getRawX(), (int) event.getRawY())) hideKeyboard();
      }
    }
    return super.dispatchTouchEvent(event);
  }

  void stopOcr() {
    ocrRun++;
    ocrBusy = false;
    NativeApi.StreamControl control = ocrControl;
    if (control != null) {
      control.cancelled = true;
      pool.execute(control::cancel);
    }
    if (tab == 2) home(2);
    banner.setText("已停止识别，可重新识别或手动填写文字");
  }

  void sendPhotoToAI() {
    if (tab != 2) return;
    if (ocrBusy || photoText.trim().isEmpty()) {
      banner.setText("请先完成识别或填写文字");
      return;
    }
    String text = photoText;
    if (text.length() > 32000) {
      banner.setText("识别文字超过32000字，请缩短后发送");
      return;
    }
    if (running) stop();
    hideKeyboard();
    conversationId = null;
    assistantId = null;
    analysisConversation = false;
    messages.clear();
    removeAttachment();
    draft = "";
    send(text);
  }

  void previewOcrPhoto() {
    if (ocrPhoto != null) showPhotoPreview(ocrPhoto);
  }

  void showPhotoPreview(Bitmap bitmap) {
    Dialog dialog = new Dialog(this, android.R.style.Theme_Material_Light_NoActionBar);
    LinearLayout page = column();
    page.setBackgroundColor(Color.BLACK);
    page.addView(button("关闭照片", () -> dialog.dismiss()));
    ImageView image = new ImageView(this);
    image.setImageBitmap(bitmap);
    image.setScaleType(ImageView.ScaleType.FIT_CENTER);
    page.addView(image, new LinearLayout.LayoutParams(-1, 0, 1));
    ScaleGestureDetector scale =
        new ScaleGestureDetector(
            this,
            new ScaleGestureDetector.SimpleOnScaleGestureListener() {
              float zoom = 1;

              @Override
              public boolean onScale(ScaleGestureDetector detector) {
                zoom = Math.max(1, Math.min(6, zoom * detector.getScaleFactor()));
                image.setScaleX(zoom);
                image.setScaleY(zoom);
                return true;
              }
            });
    image.setOnTouchListener(
        (v, e) -> {
          scale.onTouchEvent(e);
          return true;
        });
    ocrPreviewDialog = dialog;
    dialog.setContentView(page);
    dialog.show();
    dialog.getWindow().setLayout(-1, -1);
  }

  protected void onActivityResult(int code, int result, Intent data) {
    super.onActivityResult(code, result, data);
    if (code == KidPhotoAsk.VOICE) {
      if (result == RESULT_OK && kidPhotoAsk != null) kidPhotoAsk.voicePicked(data);
      return;
    }
    if (code == KidPhotoAsk.CAMERA || code == KidPhotoAsk.GALLERY) {
      if (result == RESULT_OK && kidPhotoAsk != null) kidPhotoAsk.imagePicked(code, data);
      return;
    }
    if (code == 29) {
      if (result == RESULT_OK && data != null && data.getData() != null)
        addAnalysisFile(data.getData());
      return;
    }
    if (code == 28) {
      if (workbench != null) workbench.result(result, data);
      return;
    }
    if (result != RESULT_OK) return;
    if (code == 27) {
      if (data != null && data.getData() != null) {
        if (resumes == null) resumes = new ResumeModule(this);
        resumes.upload(data.getData());
      }
      return;
    }
    if (code == 30) {
      if (study != null) study.imagePicked(data == null ? null : data.getData());
      return;
    }
    if (code == 26) {
      if (cameraUri != null) attachFile(cameraUri);
      return;
    }
    if (code == 25) {
      ArrayList<String> words =
          data == null
              ? null
              : data.getStringArrayListExtra(android.speech.RecognizerIntent.EXTRA_RESULTS);
      if (words != null && !words.isEmpty()) {
        draft += words.get(0);
        if (composer != null) composer.setText(draft);
      }
      return;
    }
    if (code == 24) {
      if (data != null && data.getData() != null) attachFile(data.getData());
      return;
    }
    if (code == 23) {
      uploadDocument(data);
      return;
    }
    if (code != 21 && code != 22) return;
    Uri uri = code == 22 ? cameraUri : data == null ? null : data.getData();
    if (uri == null) return;
    recognizePhoto(uri);
  }

  KidPhotoAsk kidPhotoAsk;

  static Bitmap orientPhoto(Bitmap image, InputStream raw) throws IOException {
    android.media.ExifInterface exif = new android.media.ExifInterface(raw);
    int o = exif.getAttributeInt(android.media.ExifInterface.TAG_ORIENTATION, 1);
    Matrix matrix = new Matrix();
    switch (o) {
      case 2:
        matrix.setScale(-1, 1);
        break;
      case 3:
        matrix.setRotate(180);
        break;
      case 4:
        matrix.setScale(1, -1);
        break;
      case 5:
        matrix.setRotate(90);
        matrix.postScale(-1, 1);
        break;
      case 6:
        matrix.setRotate(90);
        break;
      case 7:
        matrix.setRotate(-90);
        matrix.postScale(-1, 1);
        break;
      case 8:
        matrix.setRotate(-90);
        break;
    }
    if (!matrix.isIdentity()) {
      Bitmap rotated =
          Bitmap.createBitmap(
              image, 0, 0, image.getWidth(), image.getHeight(), matrix, true);
      if (rotated != image) image.recycle();
      image = rotated;
    }
    return image;
  }

  void recognizePhoto(Uri uri) {
    stopOcr();
    final int run = ++ocrRun;
    final NativeApi.StreamControl control = new NativeApi.StreamControl();
    ocrControl = control;
    ocrUri = uri;
    photoText = "";
    ocrBusy = true;
    if (tab == 2) home(2);
    banner.setText("正在识别，请稍候…");
    final int e = epoch;
    pool.execute(
        () -> {
          try {
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inJustDecodeBounds = true;
            try (InputStream in = getContentResolver().openInputStream(uri)) {
              BitmapFactory.decodeStream(in, null, opts);
            }
            if (opts.outWidth <= 0) throw new IOException("无法读取照片，请选择 JPG 或 PNG");
            opts.inJustDecodeBounds = false;
            opts.inSampleSize = 1;
            while (Math.max(opts.outWidth, opts.outHeight) / opts.inSampleSize > 2400)
              opts.inSampleSize *= 2;
            Bitmap image;
            try (InputStream in = getContentResolver().openInputStream(uri)) {
              image = BitmapFactory.decodeStream(in, null, opts);
            }
            try (InputStream raw = getContentResolver().openInputStream(uri)) {
              image = orientPhoto(image, raw);
            } catch (IOException ignored) {
            }
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            image.compress(Bitmap.CompressFormat.JPEG, 90, out);
            final Bitmap preview = image;
            runOnUiThread(
                () -> {
                  if (e == epoch && run == ocrRun) {
                    ocrPhoto = preview;
                    if (tab == 2) home(2);
                  }
                });
            JSONObject value = api.photo(out.toByteArray(), control);
            runOnUiThread(
                () -> {
                  if (e != epoch || run != ocrRun) return;
                  ocrBusy = false;
                  photoText = value.optString("text");
                  if (tab == 2) home(2);
                  banner.setText(
                      value.optString("warning").isEmpty()
                          ? "识别完成，请校对文字"
                          : value.optString("warning"));
                });
          } catch (Exception ex) {
            runOnUiThread(
                () -> {
                  if (e == epoch && run == ocrRun) {
                    ocrBusy = false;
                    if (tab == 2) home(2);
                    error(ex);
                  }
                });
          }
        });
  }

  void uploadDocument(Intent data) {
    if (data == null || data.getData() == null || uploadKb == null) return;
    final Uri uri = data.getData();
    final String kb = uploadKb;
    banner.setText("正在上传资料…");
    request(
        () -> {
          String name = "document";
          try (android.database.Cursor c =
              getContentResolver().query(uri, new String[] {"_display_name"}, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
          }
          ByteArrayOutputStream out = new ByteArrayOutputStream();
          try (InputStream in = getContentResolver().openInputStream(uri)) {
            byte[] buffer = new byte[8192];
            int n;
            while ((n = in.read(buffer)) != -1) {
              if (out.size() + n > 50 * 1024 * 1024) throw new IOException("文件最大 50MB");
              out.write(buffer, 0, n);
            }
          }
          return api.upload(kb, name, getContentResolver().getType(uri), out.toByteArray());
        },
        v -> {
          if (tab == 1) home(1);
          banner.setText("上传成功，正在解析并建立索引");
        });
  }

  void profilePage() {
    add(body, text("AI Hub · 0.8.1", 14, MUTED));
    add(body, text("对话 / 分析 / 学习 / 视频 / 知识库 / 照片识别", 13, MUTED));
    add(
        body,
        button(
            "完整工作台 · 会话 / 技能 / 统计 / 设置",
            () -> {
              workbench = new Workbench(this);
              workbench.show("/");
            }));
    add(body, text(user, 30, TEXT));
    add(body, text("你的专属 AI 工作空间", 16, MUTED));
    add(body, text("服务器\n123.57.62.152:3001\nHTTP · 连接未加密", 14, MUTED));
    add(
        body,
        button(
            "修改密码",
            () -> {
              if (running) {
                banner.setText("请先停止当前回答");
                return;
              }
              EditText old = input("原密码", false), next = input("新密码", false);
              old.setInputType(129);
              next.setInputType(129);
              LinearLayout form = column();
              add(form, old);
              add(form, next);
              new AlertDialog.Builder(this)
                  .setTitle("修改密码")
                  .setView(form)
                  .setPositiveButton(
                      "确认",
                      (d, w) ->
                          request(
                              () ->
                                  api.request(
                                      "/api/auth/password",
                                      "POST",
                                      new JSONObject()
                                          .put("oldPassword", old.getText().toString())
                                          .put("newPassword", next.getText().toString())),
                              v -> {
                                api.clear();
                                reset();
                                banner.setText("密码已修改，请重新登录");
                              }))
                  .setNegativeButton("取消", null)
                  .show();
            }));
    add(
        body,
        button(
            "退出登录",
            () -> {
              if (running || ocrBusy) {
                banner.setText("请先停止生成或等待识别完成");
                return;
              }
              new AlertDialog.Builder(this)
                  .setTitle("退出登录？")
                  .setMessage("服务器资料会保留，本机草稿会清除。")
                  .setPositiveButton(
                      "退出",
                      (d, w) ->
                          request(
                              () -> {
                                try {
                                  api.logout();
                                } catch (Exception ignored) {
                                }
                                return new JSONObject();
                              },
                              v -> reset()))
                  .setNegativeButton("取消", null)
                  .show();
            }));
  }

  void reset() {
    if (workbench != null) {
      workbench.dispose();
      workbench = null;
    }
    epoch++;
    ocrRun++;
    if (ocrControl != null) {
      ocrControl.cancelled = true;
      pool.execute(ocrControl::cancel);
    }
    ocrPhoto = null;
    ocrUri = null;
    analysisResources.clear();
    api.clear();
    user = "";
    conversationId = null;
    assistantId = null;
    selectedKb = null;
    selectedKbName = "不使用知识库";
    messages.clear();
    draft = "";
    selectedSkills.clear();
    skills = new JSONArray();
    analysisGoal = "";
    analysisMaterial = "";
    analysisConstraints = "";
    analysisConversation = false;
    attachmentText = "";
    attachmentName = "";
    attachmentUri = null;
    attachmentPhoto = null;
    attachmentError = "";
    attachmentStatus = "";
    ++attachmentAttempt;
    attaching = false;
    expandedReasons.clear();
    resumes = null;
    bases = new JSONArray();
    basesLoaded = false;
    study = null;
    if (video != null) video.release();
    video = null;
    thinking = false;
    photoText = "";
    photoTitle = "照片笔记";
    composer = null;
    ocrText = null;
    ocrTitle = null;
    running = false;
    loginScreen();
  }

  void download(String url) {
    download(url, "pdf");
  }

  void download(String url, String extension) {
    final String name = sharedName(extension);
    final String mime = sharedType(extension);
    String path = url.startsWith(NativeApi.SERVER) ? url.substring(NativeApi.SERVER.length()) : url;
    request(
        () -> {
          File folder = new File(getCacheDir(), "shared");
          folder.mkdirs();
          api.downloadToFile(path, new File(folder, name));
          return new JSONObject();
        },
        v -> {
          Intent i = new Intent(Intent.ACTION_SEND);
          i.setType(mime);
          i.putExtra(
              Intent.EXTRA_STREAM, Uri.parse("content://com.noetix.aihub.files/" + name));
          i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
          startActivity(Intent.createChooser(i, "保存或分享文件"));
        });
  }

  /** ShareProvider 只放行这几个文件名，新增格式要同时改两处。 */
  static String sharedName(String extension) {
    if ("db".equals(extension)) return "document.db";
    if ("md".equals(extension)) return "document.md";
    if ("srt".equals(extension)) return "document.srt";
    return "document.pdf";
  }

  static String sharedType(String extension) {
    if ("db".equals(extension)) return "application/octet-stream";
    if ("md".equals(extension)) return "text/markdown";
    if ("srt".equals(extension)) return "application/x-subrip";
    return "application/pdf";
  }

  /** Opens a third-party page outside the app; never inside the native screens. */
  void openExternal(String url) {
    if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) {
      banner.setText("链接不可用");
      return;
    }
    try {
      startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
    } catch (Exception e) {
      banner.setText("没有应用可以打开这个链接");
    }
  }

  public void onBackPressed() {
    if (keyboardVisible) {
      hideKeyboard();
      return;
    }
    if (tab == 5 && resumes != null) {
      if (resumes.busy || resumes.detail == null) home(4);
      else {
        resumes.detail = null;
        home(5);
        resumes.load();
      }
      return;
    }
    if (tab == 6 && study != null && study.view != 0) {
      study.back();
      return;
    }
    if (tab == 7 && video != null && video.back()) return;
    if (tab != 0) home(0);
    else super.onBackPressed();
  }

  protected void onPause() {
    if (video != null) video.pausePlayer();
    super.onPause();
  }

  protected void onDestroy() {
    if (workbench != null) workbench.dispose();
    if (video != null) video.release();
    epoch++;
    pool.shutdownNow();
    super.onDestroy();
  }
}
