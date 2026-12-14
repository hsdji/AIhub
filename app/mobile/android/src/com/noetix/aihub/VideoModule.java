package com.noetix.aihub;

import android.app.*;
import android.content.*;
import android.net.Uri;
import android.os.*;
import android.view.*;
import android.widget.*;
import java.util.*;
import org.json.*;

/**
 * 视频模块的原生界面：类抖音竖屏推荐流、分类播放列表、动画生成与联网搜索。 播放走服务端 ?t= 只读令牌，笔记与「笔记模块」同源。
 */
final class VideoModule {
  static final String[] STATUS_LABELS = {"全部状态", "已完成", "生成中", "失败"};
  static final String[] STATUS_VALUES = {"all", "ready", "queued", "failed"};
  static final String[] STYLE_LABELS = {"动漫", "卡通", "绘本", "极简"};
  static final String[] STYLE_VALUES = {"anime", "cartoon", "picture-book", "minimal"};

  final MainActivity a;
  int view = 0;
  boolean busy = false;
  String error = "";
  ScrollView scroll;
  int scrollY = 0;
  boolean resetScroll = true;

  /* 推荐流 */
  JSONArray items = new JSONArray();
  JSONArray categories = new JSONArray();
  int position = 0, cursor = 0;
  boolean exhausted = false;
  final HashSet<String> counted = new HashSet<>();
  final HashSet<String> liked = new HashSet<>();
  VideoView player;
  VideoView detailPlayer;
  String playingId = "";
  FrameLayout stage;
  LinearLayout overlay;
  GestureDetector gestures;

  /* 详情 / 生成 */
  String videoId = "";
  JSONObject video, job;
  JSONArray notes = new JSONArray();
  String category = "", status = "all", notice = "";

  /* 生成表单 */
  final ArrayList<String> genKbIds = new ArrayList<>();
  String genKbNames = "不关联知识库", genTopic = "", genTitle = "", genCategory = "知识库动画";
  String genStyle = "anime", genMaterial = "", genModel = "";
  int genScenes = 6;
  boolean genUseMistakes = true;
  String capabilities = "";

  /* 搜索 */
  JSONArray searchResults = new JSONArray();
  String searchQuery = "", searchWarning = "";

  final Handler timers = new Handler(Looper.getMainLooper());
  int pollGeneration = 0;
  boolean polling = false;

  VideoModule(MainActivity a) {
    this.a = a;
  }

  /* ------------------------------------------------------------------ 页面框架 */

  void show() {
    LinearLayout head = new LinearLayout(a);
    head.addView(
        small(
            view == 0 ? "返回对话" : "〈 返回",
            () -> {
              if (view == 0) a.home(0);
              else back();
            }),
        new LinearLayout.LayoutParams(0, a.dp(38), 1));
    head.addView(
        small("刷新", () -> load()),
        new LinearLayout.LayoutParams(0, a.dp(38), 1));
    head.addView(
        small("推荐流", () -> go(0)),
        new LinearLayout.LayoutParams(0, a.dp(38), 1));
    head.addView(
        small("播放列表", () -> go(1)),
        new LinearLayout.LayoutParams(0, a.dp(38), 1));
    head.addView(
        small("生成", () -> go(3)),
        new LinearLayout.LayoutParams(0, a.dp(38), 1));
    a.add(a.body, head);
    if (!error.isEmpty()) a.add(a.body, a.text(error, 14, a.ACCENT));
    if (busy) a.add(a.body, a.text("正在处理，请稍候…", 14, a.MUTED));
    if (view == 0) {
      feed(a.body);
      return;
    }
    scroll = new ScrollView(a);
    LinearLayout page = a.column();
    scroll.addView(page);
    scroll.post(() -> scroll.scrollTo(0, scrollY));
    a.body.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
    if (view == 1) library(page);
    else if (view == 2) detail(page);
    else if (view == 3) create(page);
    else search(page);
    if (busy) enable(page, false);
  }

  void enable(android.view.View v, boolean on) {
    v.setEnabled(on);
    if (v instanceof android.view.ViewGroup) {
      android.view.ViewGroup group = (android.view.ViewGroup) v;
      for (int i = 0; i < group.getChildCount(); i++) enable(group.getChildAt(i), on);
    }
  }

  Button small(String label, Runnable action) {
    Button b = a.button(label, action);
    b.setTextSize(13);
    b.setMinWidth(0);
    b.setMinimumWidth(0);
    b.setPadding(a.dp(6), 0, a.dp(6), 0);
    return b;
  }

  void redraw() {
    if (resetScroll) {
      scrollY = 0;
      resetScroll = false;
    } else if (scroll != null) scrollY = scroll.getScrollY();
    // 推荐流正在播放时只重画覆盖层：重建视图树会销毁 SurfaceView，动画得从 0 重来。
    if (view == 0 && error.isEmpty() && stage != null && stage.getParent() != null && playing()) {
      showCurrent();
      return;
    }
    a.home(7);
  }

  /** 当前这条是否正在播，用来决定重画能不能保住 SurfaceView。 */
  boolean playing() {
    if (player == null || playingId.isEmpty()) return false;
    JSONObject row = StudyKit.at(items, position);
    if (row == null || !playingId.equals(row.optString("id"))) return false;
    try {
      return player.isPlaying();
    } catch (Exception e) {
      return false;
    }
  }

  void go(int next) {
    stopTimers();
    if (view != next) dropPlayers();
    view = next;
    resetScroll = true;
    error = "";
    a.home(7);
    load();
  }

  /** 视图树重建前必须显式停掉播放器，否则 SurfaceView 被回收后声音还在跑。 */
  void dropPlayers() {
    release(player);
    release(detailPlayer);
    player = null;
    detailPlayer = null;
    playingId = "";
  }

  /** 返回 true 表示返回键被视频内部页面消化掉了，推荐流根页交还给 Activity。 */
  boolean back() {
    stopTimers();
    if (view == 0) return false;
    if (view == 2) go(1);
    else go(0);
    return true;
  }

  void stopTimers() {
    ++pollGeneration;
    polling = false;
    timers.removeCallbacksAndMessages(null);
  }

  /** Activity 退到后台：两处播放器都得静音，VideoView 不会自己停。 */
  void pausePlayer() {
    pause(player);
    pause(detailPlayer);
  }

  void pause(VideoView v) {
    if (v == null) return;
    try {
      if (v.isPlaying()) v.pause();
    } catch (Exception ignored) {
    }
  }

  /** 退出登录、销毁 Activity：停轮询并释放 MediaPlayer。 */
  void release() {
    stopTimers();
    dropPlayers();
    stage = null;
    overlay = null;
    scroll = null;
  }

  void release(VideoView v) {
    if (v == null) return;
    try {
      v.stopPlayback();
    } catch (Exception ignored) {
    }
  }

  /** 从笔记的关联跳转进来，或从推荐流点「详情」。 */
  void openVideo(String id) {
    stopTimers();
    dropPlayers();
    videoId = id == null ? "" : id;
    view = videoId.isEmpty() ? 0 : 2;
    resetScroll = true;
    a.home(7);
    load();
  }

  void job(MainActivity.Job work, MainActivity.Success done) {
    if (busy) {
      a.banner.setText("正在处理，请稍候…");
      return;
    }
    busy = true;
    error = "";
    redraw();
    final Exception[] failure = {null};
    a.request(
        () -> {
          try {
            return work.run();
          } catch (Exception ex) {
            failure[0] = ex;
            throw ex;
          }
        },
        done::run,
        () -> {
          busy = false;
          if (failure[0] != null) error = failure[0].getMessage();
          redraw();
        });
  }

  void quiet(MainActivity.Job work, MainActivity.Success done) {
    a.request(work, done);
  }

  void load() {
    a.ensureBases();
    if (view == 0) loadFeed(0, true);
    else if (view == 1)
      job(
          () -> a.api.request(libraryPath()),
          v -> {
            items = StudyKit.arr(v, "items");
            categories = StudyKit.arr(v, "categories");
          });
    else if (view == 2)
      job(
          () -> {
            JSONObject single = a.api.request("/api/videos/" + StudyKit.enc(videoId));
            JSONObject linked = a.api.request("/api/notes/for/video/" + StudyKit.enc(videoId));
            return StudyKit.json("video", StudyKit.obj(single, "video"),
                "notes", StudyKit.arr(linked, "items"));
          },
          v -> {
            video = StudyKit.obj(v, "video");
            notes = StudyKit.arr(v, "notes");
            if (video == null) error = "这条视频已经被删除";
          });
    else if (view == 3)
      job(
          () -> a.api.request("/api/videos/capabilities"),
          v -> {
            JSONObject ffmpeg = StudyKit.obj(v, "ffmpeg");
            JSONObject art = StudyKit.obj(v, "illustration");
            if (ffmpeg != null && !ffmpeg.optBoolean("available"))
              capabilities =
                  "服务器缺少 ffmpeg，合成会失败：" + StudyKit.text(ffmpeg, "reason");
            else if (art != null && !art.optBoolean("configured"))
              capabilities = "未配置插图模型，将使用内置分镜画面（文字卡 + 田字格）。";
            else capabilities = "";
          });
    else if (view == 4 && !searchQuery.isEmpty()) runSearch(searchQuery);
  }

  String libraryPath() {
    return "/api/videos?limit=60&status="
        + status
        + (category.isEmpty() ? "" : "&category=" + StudyKit.enc(category));
  }

  /* ------------------------------------------------------------------ 推荐流 */

  void loadFeed(final int from, final boolean reset) {
    if (busy && !reset) return;
    busy = true;
    error = "";
    if (reset) notice = "";
    redraw();
    final Exception[] failure = {null};
    a.request(
        () ->
            StudyKit.json(
                "feed", a.api.request(feedPath(from)),
                "categories",
                StudyKit.arr(a.api.request("/api/videos?status=all&limit=1"), "categories")),
        v -> {
          JSONObject feed = StudyKit.obj(v, "feed");
          if (feed == null) return;
          categories = StudyKit.arr(v, "categories");
          JSONArray page = StudyKit.arr(feed, "items");
          if (reset) {
            items = new JSONArray();
            position = 0;
          }
          for (int i = 0; i < page.length(); i++) {
            JSONObject entry = page.optJSONObject(i);
            if (entry != null) items.put(entry);
          }
          cursor = feed.optInt("nextCursor", -1);
          if (cursor > 200) cursor = -1; // 服务端 cursor 上限 200，超过就当作已经到底
          exhausted = cursor < 0;
          if (items.length() == 0)
            notice = "还没有可播放的动画。点上方「生成」做一条，或联网搜索讲解视频收藏进来。";
          else applyPending();
        },
        () -> {
          busy = false;
          if (failure[0] != null) error = failure[0].getMessage();
          redraw();
          if (view == 0) showCurrent();
        });
  }

  String feedPath(int from) {
    return "/api/videos/feed?limit=5"
        + (category.isEmpty() ? "" : "&category=" + StudyKit.enc(category))
        + (from > 0 ? "&cursor=" + from : "");
  }

  void feed(LinearLayout page) {
    if (gestures == null) {
      gestures =
          new GestureDetector(
              a,
              new GestureDetector.SimpleOnGestureListener() {
                public boolean onFling(
                    MotionEvent first, MotionEvent last, float vx, float vy) {
                  if (Math.abs(vy) < 220) return false;
                  if (Math.abs(last.getY() - first.getY()) < a.dp(36)) return false;
                  step(vy < 0 ? 1 : -1);
                  return true;
                }

                public boolean onSingleTapConfirmed(MotionEvent e) {
                  toggle();
                  return true;
                }
              });
    }
    android.view.View bar =
        StudyKit.chips(
            a,
            StudyKit.chipLabels(a, categories, "全部分类"),
            category.isEmpty() ? "全部分类" : category,
            value -> {
              category = value.startsWith("全部") ? "" : value.split(" · ")[0];
              loadFeed(0, true);
            });
    a.add(page, bar);
    LinearLayout tools = new LinearLayout(a);
    tools.addView(
        small("🔍 搜讲解视频", () -> go(4)), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    tools.addView(
        small("📃 播放列表", () -> go(1)), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    tools.addView(
        small("✚ 生成动画", () -> go(3)), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    a.add(page, tools);
    stage = new FrameLayout(a);
    stage.setBackground(a.shape(a.CARD));
    player = new VideoView(a);
    stage.addView(player, new FrameLayout.LayoutParams(-1, -1));
    overlay = a.column();
    overlay.setGravity(Gravity.BOTTOM);
    stage.addView(overlay, new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM));
    stage.setOnTouchListener(
        (v, e) -> gestures.onTouchEvent(e));
    page.addView(stage, new LinearLayout.LayoutParams(-1, 0, 1));
    if (items.length() == 0 && !busy) {
      a.add(page, a.text(notice.isEmpty() ? "正在读取推荐流…" : notice, 16, a.MUTED));
      return;
    }
    if (!notice.isEmpty()) a.add(page, a.text(notice, 14, a.ACCENT));
    showCurrent();
  }

  void bindOverlay() {
    if (overlay == null) return;
    overlay.removeAllViews();
    JSONObject row = StudyKit.at(items, position);
    if (row == null) return;
    String title = titleOf(row);
    LinearLayout box = a.column();
    box.setBackground(a.shape(android.graphics.Color.argb(200, 10, 16, 29)));
    box.setPadding(a.dp(12), a.dp(8), a.dp(12), a.dp(8));
    a.add(box, a.text(title, 17, a.TEXT));
    a.add(
        box,
        a.text(
            metaOf(row) + " · 播放 " + row.optInt("viewCount") + " · 点赞 " + likeCount(row),
            13,
            a.MUTED));
    String transcript = StudyKit.text(row, "transcript");
    if (!transcript.isEmpty()) a.add(box, a.text(shorten(transcript, 120), 13, a.TEXT));
    else if (!notice.isEmpty()) a.add(box, a.text(notice, 13, a.TEXT));
    overlay.addView(box, new LinearLayout.LayoutParams(-1, -2));
    LinearLayout actions = new LinearLayout(a);
    actions.addView(
        small(liked.contains(row.optString("id")) ? "❤ 已赞" : "♡ 点赞", () -> like(row)),
        new LinearLayout.LayoutParams(0, a.dp(40), 1));
    actions.addView(
        small("📝 笔记", () -> notesFor(row)), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    actions.addView(
        small("💬 字幕", () -> captionsOf(row)), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    actions.addView(
        small(isExternal(row) ? "↗ 原站" : "ℹ 详情",
            () -> {
              if (isExternal(row)) a.openExternal(StudyKit.text(row, "externalUrl"));
              else openVideo(row.optString("id"));
            }),
        new LinearLayout.LayoutParams(0, a.dp(40), 1));
    overlay.addView(actions, new LinearLayout.LayoutParams(-1, -2));
  }

  void showCurrent() {
    bindOverlay();
    if (player == null) return;
    JSONObject row = StudyKit.at(items, position);
    if (row == null) {
      player.stopPlayback();
      playingId = "";
      return;
    }
    String id = row.optString("id");
    if (!"ready".equals(StudyKit.text(row, "status")) || isExternal(row)) {
      player.stopPlayback();
      playingId = "";
      if (!isExternal(row)) {
        int progress = row.optInt("progress");
        timers.postDelayed(
            () -> {
              if (view == 0 && id.equals(StudyKit.text(StudyKit.at(items, position), "id")))
                refreshOne(id);
            },
            4000);
        a.banner.setText(
            progress > 0
                ? "这条动画还在生成：" + StudyKit.text(row, "stage") + " " + progress + "%"
                : "这条动画还不能播放");
      }
      return;
    }
    // 已经解码过这条（哪怕被用户暂停）就不要再 setVideoURI，否则会从头重播。
    if (id.equals(playingId)) {
      if (position >= items.length() - 2 && !exhausted && !busy) loadFeed(cursor, false);
      return;
    }
    player.setOnPreparedListener(
        mp -> {
          mp.setLooping(false);
          mp.start();
        });
    player.setOnCompletionListener(v -> step(1));
    player.setOnErrorListener(
        (mp, what, extra) -> {
          playingId = "";
          a.banner.setText("这条动画播放失败，可能文件已丢失，可在详情页重新生成");
          return true;
        });
    player.setOnInfoListener(
        (mp, what, extra) -> {
          if (what == android.media.MediaPlayer.MEDIA_INFO_BUFFERING_START)
            a.banner.setText("正在缓冲…");
          if (what == android.media.MediaPlayer.MEDIA_INFO_BUFFERING_END)
            a.banner.setText("");
          return false;
        });
    String url = a.api.mediaUrl("/api/videos/" + StudyKit.enc(id) + "/stream");
    if (url.isEmpty()) {
      a.banner.setText("登录状态不可用，请重新登录");
      return;
    }
    playingId = id;
    player.setVideoURI(Uri.parse(url));
    player.start();
    countPlay(id);
    if (position >= items.length() - 2 && !exhausted && !busy) loadFeed(cursor, false);
  }

  void refreshOne(final String id) {
    quiet(
        () -> a.api.request("/api/videos/" + StudyKit.enc(id)),
        v -> {
          JSONObject fresh = StudyKit.obj(v, "video");
          if (fresh == null) return;
          for (int i = 0; i < items.length(); i++) {
            JSONObject row = items.optJSONObject(i);
            if (row != null && id.equals(row.optString("id"))) {
              items.put(i, fresh);
              break;
            }
          }
          if (view == 0) showCurrent();
        });
  }

  boolean isExternal(JSONObject row) {
    return "external".equals(StudyKit.text(row, "source"))
        || !StudyKit.text(row, "externalUrl").isEmpty();
  }

  int likeCount(JSONObject row) {
    return row.optInt("likeCount") + (liked.contains(row.optString("id")) ? 1 : 0);
  }

  String titleOf(JSONObject row) {
    String title = StudyKit.text(row, "title");
    if (!title.isEmpty()) return title;
    String topic = StudyKit.text(row, "topic");
    return topic.isEmpty() ? "未命名动画" : topic;
  }

  String metaOf(JSONObject row) {
    String category = StudyKit.text(row, "category");
    return (category.isEmpty() ? "动画" : category)
        + " · " + styleLabel(StudyKit.text(row, "style"))
        + (row.optInt("durationMs") > 0 ? " · " + StudyKit.time(row.optInt("durationMs")) : "");
  }

  String styleLabel(String value) {
    for (int i = 0; i < STYLE_VALUES.length; i++)
      if (STYLE_VALUES[i].equals(value)) return STYLE_LABELS[i];
    if ("external".equals(value)) return "网络";
    return value.isEmpty() ? "动画" : value;
  }

  String statusLabel(JSONObject row) {
    String value = StudyKit.text(row, "status");
    if ("ready".equals(value)) return "已完成";
    if ("failed".equals(value)) return "生成失败";
    String stage = StudyKit.text(row, "stage");
    if ("queued".equals(value)) return stage.isEmpty() ? "排队中" : stage;
    return stage.isEmpty() ? "生成中" : stage;
  }

  String shorten(String value, int limit) {
    String flat = value.replaceAll("\\s+", " ").trim();
    return flat.length() <= limit ? flat : flat.substring(0, limit) + "…";
  }

  void step(int delta) {
    int next = position + delta;
    if (next < 0) return;
    if (next >= items.length()) {
      if (!exhausted && !busy) loadFeed(cursor, false);
      return;
    }
    position = next;
    showCurrent();
  }

  void toggle() {
    if (player == null) return;
    try {
      if (player.isPlaying()) player.pause();
      else player.start();
    } catch (Exception ignored) {
    }
  }

  void countPlay(String id) {
    if (id == null || id.isEmpty() || counted.contains(id)) return;
    counted.add(id);
    quiet(
        () -> a.api.request(
            "/api/videos/" + StudyKit.enc(id) + "/event", "POST", StudyKit.json("kind", "play")),
        v -> {});
  }

  void like(JSONObject row) {
    final String id = row.optString("id");
    if (id.isEmpty()) return;
    if (liked.contains(id)) {
      a.banner.setText("服务端只累计点赞次数，取消需要重新生成计数");
      return;
    }
    liked.add(id);
    if (view == 0) bindOverlay();
    quiet(
        () -> a.api.request(
            "/api/videos/" + StudyKit.enc(id) + "/event", "POST", StudyKit.json("kind", "like")),
        v -> a.banner.setText("已点赞，推荐流会把它排到前面"));
  }

  void captionsOf(JSONObject row) {
    JSONArray scenes = StudyKit.arr(row, "scenes");
    StringBuilder body = new StringBuilder();
    for (int i = 0; i < scenes.length(); i++) {
      JSONObject scene = scenes.optJSONObject(i);
      if (scene == null) continue;
      String caption = StudyKit.text(scene, "caption");
      if (caption.isEmpty()) continue;
      body.append(scene.optInt("idx", i + 1)).append(". ").append(caption).append("\n");
    }
    if (body.length() == 0) body.append(StudyKit.text(row, "transcript"));
    new AlertDialog.Builder(a)
        .setTitle("字幕（" + scenes.length() + " 段）")
        .setMessage(body.length() == 0 ? "这条视频还没有字幕" : body)
        .setPositiveButton("下载 SRT",
            (d, w) ->
                a.download("/api/videos/" + StudyKit.enc(row.optString("id")) + "/caption", "srt"))
        .setNegativeButton("关闭", null)
        .show();
  }

  /* ---------------------------------------------------------------- 视频笔记 */

  void notesFor(JSONObject row) {
    final String id = row.optString("id");
    if (id.isEmpty()) return;
    a.request(
        () -> a.api.request("/api/notes/for/video/" + StudyKit.enc(id)),
        v -> {
          final JSONArray rows = StudyKit.arr(v, "items");
          String[] labels = new String[rows.length() + 1];
          labels[0] = "＋ 给这条视频写笔记";
          for (int i = 0; i < rows.length(); i++) {
            JSONObject note = rows.optJSONObject(i);
            labels[i + 1] =
                (note != null && note.optBoolean("starred") ? "★ " : "")
                    + StudyKit.text(note, "title")
                    + " · "
                    + (StudyKit.text(note, "category").isEmpty() ? "未分类"
                        : StudyKit.text(note, "category"));
          }
          new AlertDialog.Builder(a)
              .setTitle("视频笔记 · " + shorten(titleOf(row), 20))
              .setItems(
                  labels,
                  (d, which) -> {
                    if (which == 0) {
                      StudyKit.note(a, null, "video", id, titleOf(row),
                          () -> {
                            if (view == 0) bindOverlay();
                            else load();
                          });
                      return;
                    }
                    JSONObject note = StudyKit.at(rows, which - 1);
                    if (note != null) StudyKit.viewer(a, note, () -> load());
                  })
              .setNegativeButton("关闭", null)
              .show();
        });
  }

  /* ---------------------------------------------------------------- 播放列表 */

  void library(LinearLayout page) {
    a.add(page, a.text("播放列表", 22, a.TEXT));
    a.add(
        page,
        StudyKit.chips(
            a, STATUS_LABELS, labelOf(STATUS_LABELS, STATUS_VALUES, status),
            value -> {
              status = valueOf(STATUS_LABELS, STATUS_VALUES, value);
              go(1);
            }));
    a.add(
        page,
        StudyKit.chips(
            a,
            StudyKit.chipLabels(a, categories, "全部分类"),
            category.isEmpty() ? "全部分类" : category,
            value -> {
              category = value.startsWith("全部") ? "" : value.split(" · ")[0];
              go(1);
            }));
    if (items.length() == 0 && !busy)
      a.add(page, a.text("这个筛选下还没有视频。点上方「生成」做一条动画讲解。", 16, a.MUTED));
    for (int i = 0; i < items.length(); i++) {
      final JSONObject row = items.optJSONObject(i);
      if (row == null) continue;
      LinearLayout card = a.column();
      card.setBackground(a.shape(a.CARD));
      card.setPadding(a.dp(14), a.dp(10), a.dp(14), a.dp(10));
      a.add(card, a.text(titleOf(row), 17, a.TEXT));
      a.add(card, a.text(metaOf(row) + " · " + statusLabel(row), 13, a.MUTED));
      int progress = row.optInt("progress");
      if (!"ready".equals(StudyKit.text(row, "status")) && progress > 0)
        a.add(card, a.text(StudyKit.text(row, "stage") + " " + progress + "%", 13, a.MUTED));
      String failure = StudyKit.text(row, "error");
      if (!failure.isEmpty()) a.add(card, a.text(failure, 13, a.ACCENT));
      String size = sizeOf(row);
      if (!size.isEmpty()) a.add(card, a.text(size + " · 关联 " + kbNames(row), 12, a.MUTED));
      LinearLayout actions = new LinearLayout(a);
      actions.addView(
          small("详情", () -> openVideo(row.optString("id"))),
          new LinearLayout.LayoutParams(0, a.dp(38), 1));
      actions.addView(
          small("刷这条", () -> playInFeed(row)), new LinearLayout.LayoutParams(0, a.dp(38), 1));
      actions.addView(
          small("📝 笔记", () -> notesFor(row)), new LinearLayout.LayoutParams(0, a.dp(38), 1));
      if (isExternal(row))
        actions.addView(
            small("原站", () -> a.openExternal(StudyKit.text(row, "externalUrl"))),
            new LinearLayout.LayoutParams(0, a.dp(38), 1));
      if ("failed".equals(StudyKit.text(row, "status")))
        actions.addView(
            small("重新生成", () -> retry(row)), new LinearLayout.LayoutParams(0, a.dp(38), 1));
      actions.addView(
          small("删除", () -> remove(row)), new LinearLayout.LayoutParams(0, a.dp(38), 1));
      card.addView(actions);
      a.add(page, card);
    }
  }

  String labelOf(String[] labels, String[] values, String value) {
    for (int i = 0; i < values.length; i++) if (values[i].equals(value)) return labels[i];
    return labels[0];
  }

  String valueOf(String[] labels, String[] values, String label) {
    for (int i = 0; i < labels.length; i++) if (labels[i].equals(label)) return values[i];
    return values[0];
  }

  String sizeOf(JSONObject row) {
    int bytes = row.optInt("sizeBytes");
    return bytes <= 0 ? "" : String.format(Locale.ROOT, "%.1fMB", bytes / 1048576.0);
  }

  String kbNames(JSONObject row) {
    JSONArray ids = StudyKit.arr(row, "kbIds");
    ArrayList<String> names = new ArrayList<>();
    for (int i = 0; i < ids.length(); i++) {
      String id = ids.optString(i);
      String label = id;
      for (int k = 0; k < a.bases.length(); k++) {
        JSONObject kb = a.bases.optJSONObject(k);
        if (kb != null && id.equals(kb.optString("id"))) label = kb.optString("name", id);
      }
      names.add(label);
    }
    return names.isEmpty() ? "无知识库" : StudyKit.join(new JSONArray(names), "、");
  }

  /** 从播放列表/详情跳回推荐流：那份 items 属于列表页，只能带着这条记录重新置顶。 */
  JSONObject pendingPlay;

  void playInFeed(JSONObject row) {
    if (row == null || row.optString("id").isEmpty()) return;
    pendingPlay = row;
    go(0);
  }

  void applyPending() {
    JSONObject row = pendingPlay;
    pendingPlay = null;
    if (row == null) return;
    String id = row.optString("id");
    for (int i = 0; i < items.length(); i++) {
      JSONObject candidate = items.optJSONObject(i);
      if (candidate != null && id.equals(candidate.optString("id"))) {
        position = i;
        return;
      }
    }
    try {
      items.put(0, row);
    } catch (Exception ignored) {
    }
    position = 0;
  }

  /** 重新排队生成：job 的回调里 busy 还没放开，只能用 quiet 再拉一次列表。 */
  void retry(JSONObject row) {
    final String id = row.optString("id");
    quiet(
        () -> a.api.request("/api/videos/" + StudyKit.enc(id) + "/retry", "POST", StudyKit.json()),
        v -> {
          a.banner.setText("已重新排队生成");
          load();
        });
  }

  void remove(final JSONObject row) {
    final String id = row.optString("id");
    new AlertDialog.Builder(a)
        .setTitle("删除这条视频？")
        .setMessage("视频文件与字幕会一并从服务器删除，关联的笔记保留。")
        .setPositiveButton(
            "删除",
            (d, w) ->
                quiet(
                    () -> a.api.request("/api/videos/" + StudyKit.enc(id), "DELETE", null),
                    v -> {
                      a.banner.setText("已删除");
                      if (view == 2) {
                        videoId = "";
                        video = null;
                        go(1);
                      } else {
                        if (view == 0) dropPlayers();
                        load();
                      }
                    }))
        .setNegativeButton("取消", null)
        .show();
  }

  /* -------------------------------------------------------------------- 详情 */

  void detail(LinearLayout page) {
    if (video == null) {
      a.add(page, a.text(busy ? "正在读取这条视频…" : "没有读到这条视频，点上方「刷新」。", 16, a.MUTED));
      return;
    }
    final JSONObject row = video;
    a.add(page, a.text(titleOf(row), 22, a.TEXT));
    a.add(page, a.text(metaOf(row) + " · " + statusLabel(row), 14, a.MUTED));
    String failure = StudyKit.text(row, "error");
    if (!failure.isEmpty()) a.add(page, a.text(failure, 14, a.ACCENT));
    if (!"ready".equals(StudyKit.text(row, "status"))) {
      int progress = row.optInt("progress");
      a.add(page, a.text(StudyKit.text(row, "stage") + " " + progress + "%", 14, a.MUTED));
      if (!"failed".equals(StudyKit.text(row, "status"))) startPolling(row.optString("id"));
    }
    if (isExternal(row)) {
      a.add(
          page,
          a.text("这条来自网络（" + hostOf(row) + "），APP 打开原站观看。", 14, a.MUTED));
      LinearLayout external = new LinearLayout(a);
      external.addView(
          small("打开原站", () -> a.openExternal(StudyKit.text(row, "externalUrl"))),
          new LinearLayout.LayoutParams(0, a.dp(40), 1));
      external.addView(
          small("重新收藏", () -> saveExternal(row)),
          new LinearLayout.LayoutParams(0, a.dp(40), 1));
      a.add(page, external);
    } else if ("ready".equals(StudyKit.text(row, "status"))) {
      release(detailPlayer);
      VideoView box = new VideoView(a);
      detailPlayer = box;
      box.setBackground(a.shape(a.CARD));
      String url = a.api.mediaUrl("/api/videos/" + StudyKit.enc(row.optString("id")) + "/stream");
      page.addView(box, new LinearLayout.LayoutParams(-1, a.dp(240)));
      box.setOnPreparedListener(mp -> mp.start());
      box.setOnErrorListener(
          (mp, w, x) -> {
            a.banner.setText("播放失败，视频文件可能已丢失，可重新生成");
            return true;
          });
      if (!url.isEmpty()) box.setVideoURI(Uri.parse(url));
      LinearLayout controls = new LinearLayout(a);
      controls.addView(
          small("暂停/播放", () -> {
            try {
              if (box.isPlaying()) box.pause();
              else box.start();
            } catch (Exception ignored) {
            }
          }),
          new LinearLayout.LayoutParams(0, a.dp(40), 1));
      controls.addView(
          small("在推荐流里刷", () -> playInFeed(row)),
          new LinearLayout.LayoutParams(0, a.dp(40), 1));
      controls.addView(
          small("点赞", () -> like(row)), new LinearLayout.LayoutParams(0, a.dp(40), 1));
      a.add(page, controls);
    }
    String topic = StudyKit.text(row, "topic");
    if (!topic.isEmpty()) a.add(page, a.text("主题：" + topic, 14, a.TEXT));
    String transcript = StudyKit.text(row, "transcript");
    if (!transcript.isEmpty()) {
      TextView full = a.text("旁白全文\n" + transcript, 14, a.MUTED);
      full.setTextIsSelectable(true);
      a.add(page, full);
    }
    a.add(page, a.text("关联知识库：" + kbNames(row), 13, a.MUTED));
    LinearLayout tools = new LinearLayout(a);
    tools.addView(
        small("💬 字幕", () -> captionsOf(row)), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    tools.addView(
        small("📝 写笔记",
            () ->
                StudyKit.note(a, null, "video", row.optString("id"), titleOf(row), () -> load())),
        new LinearLayout.LayoutParams(0, a.dp(40), 1));
    tools.addView(
        small("按主题出题", () -> practiceFrom(row)),
        new LinearLayout.LayoutParams(0, a.dp(40), 1));
    a.add(page, tools);
    if ("failed".equals(StudyKit.text(row, "status"))) {
      LinearLayout fixes = new LinearLayout(a);
      fixes.addView(
          small("重新生成", () -> retry(row)), new LinearLayout.LayoutParams(0, a.dp(40), 1));
      a.add(page, fixes);
    }
    a.add(page, a.text("这条视频的笔记（" + notes.length() + "）", 16, a.TEXT));
    for (int i = 0; i < notes.length(); i++) {
      final JSONObject note = notes.optJSONObject(i);
      if (note == null) continue;
      a.add(
          page,
          small(
              (note.optBoolean("starred") ? "★ " : "")
                  + StudyKit.text(note, "title")
                  + " · "
                  + (StudyKit.text(note, "category").isEmpty() ? "未分类"
                      : StudyKit.text(note, "category")),
              () -> StudyKit.note(a, note, "video", row.optString("id"), titleOf(row),
                  () -> load())));
    }
    if (notes.length() == 0)
      a.add(page, a.text("还没有笔记。写下的笔记会进入「学习 · 笔记」，并按分类和关联回到这条视频。", 13, a.MUTED));
    a.add(
        page,
        small("删除这条视频", () -> remove(row)));
  }

  String hostOf(JSONObject row) {
    String url = StudyKit.text(row, "externalUrl");
    try {
      String host = Uri.parse(url).getHost();
      return host == null || host.isEmpty() ? "网络视频" : host;
    } catch (Exception e) {
      return "网络视频";
    }
  }

  void practiceFrom(JSONObject row) {
    JSONArray ids = StudyKit.arr(row, "kbIds");
    String raw = StudyKit.text(row, "topic");
    final String topic = raw.isEmpty() ? titleOf(row) : raw;
    job(
        () ->
            a.api.request(
                "/api/practice/sets",
                "POST",
                StudyKit.json(
                    "kbIds", ids,
                    "focus", topic.length() > 300 ? topic.substring(0, 300) : topic,
                    "count", 5)),
        v -> {
          JSONObject made = StudyKit.obj(v, "set");
          if (made == null) {
            a.banner.setText("服务器没有返回题目");
            return;
          }
          if (a.study == null) a.study = new StudyModule(a);
          a.study.setId = made.optString("id");
          a.banner.setText("已按这条视频的主题出 " + made.optInt("questionCount") + " 道题");
          a.study.go(5);
        });
  }

  void saveExternal(JSONObject row) {
    job(
        () ->
            a.api.request(
                "/api/videos/external",
                "POST",
                noteBody(row)),
        v -> {
          a.banner.setText("已重新收藏，进入分类播放列表");
          openVideo(StudyKit.text(StudyKit.obj(v, "video"), "id"));
        });
  }

  JSONObject noteBody(JSONObject row) {
    return StudyKit.json(
        "title", titleOf(row),
        "url", StudyKit.text(row, "externalUrl"),
        "category", StudyKit.text(row, "category").isEmpty() ? "网络视频" : StudyKit.text(row, "category"),
        "topic", StudyKit.text(row, "topic"),
        "summary", shorten(StudyKit.text(row, "transcript"), 600),
        "kbIds", StudyKit.arr(row, "kbIds"));
  }

  /* -------------------------------------------------------------------- 生成 */

  void create(LinearLayout page) {
    a.add(page, a.text("生成动画讲解", 22, a.TEXT));
    a.add(
        page,
        a.text(
            "选好知识库后，分镜脚本、旁白与配图都基于库内资料；不选知识库则按主题联网生成。配音走服务端 TTS，背景音乐默认压到 -18dB。",
            13, a.MUTED));
    if (!capabilities.isEmpty()) a.add(page, a.text("提示：" + capabilities, 13, a.ACCENT));
    final EditText topic = a.input("要讲什么，例如：两位数乘两位数的竖式", false);
    topic.setText(genTopic);
    a.watch(topic, v -> genTopic = v);
    final EditText title = a.input("标题（可选，默认取主题）", false);
    title.setText(genTitle);
    a.watch(title, v -> genTitle = v);
    final EditText categoryField = a.input("分类，默认「知识库动画」", false);
    categoryField.setText(genCategory);
    a.watch(categoryField, v -> genCategory = v);
    a.add(page, topic);
    a.add(page, title);
    a.add(page, categoryField);
    final Button[] kbTrigger = new Button[1];
    kbTrigger[0] = small("知识库 · " + genKbNames, () -> chooseKbs(kbTrigger[0]));
    a.add(page, kbTrigger[0]);
    a.add(
        page,
        StudyKit.chips(
            a, STYLE_LABELS, labelOf(STYLE_LABELS, STYLE_VALUES, genStyle),
            value -> {
              genStyle = valueOf(STYLE_LABELS, STYLE_VALUES, value);
              go(3);
            }));
    LinearLayout count = new LinearLayout(a);
    count.addView(
        small("－ 分镜", () -> {
          if (genScenes > 2) {
            genScenes--;
            redraw();
          }
        }),
        new LinearLayout.LayoutParams(0, a.dp(40), 1));
    count.addView(
        a.text("分镜 " + genScenes + " 段 · 约 " + StudyKit.time(genScenes * 5000), 14, a.TEXT),
        new LinearLayout.LayoutParams(0, a.dp(40), 2));
    count.addView(
        small("＋ 分镜", () -> {
          if (genScenes < 12) {
            genScenes++;
            redraw();
          }
        }),
        new LinearLayout.LayoutParams(0, a.dp(40), 1));
    a.add(page, count);
    final CheckBox useMistakes = new CheckBox(a);
    useMistakes.setText("结合最近错题一起讲");
    useMistakes.setTextColor(a.TEXT);
    useMistakes.setChecked(genUseMistakes);
    useMistakes.setOnCheckedChangeListener((b, on) -> genUseMistakes = on);
    a.add(page, useMistakes);
    final EditText material = a.input("补充素材（可选，最多 2 万字）", true);
    material.setMinLines(4);
    material.setText(genMaterial);
    a.watch(material, v -> genMaterial = v);
    a.add(page, material);
    final EditText model = a.input("模型（留空用默认讲解模型）", false);
    model.setText(genModel);
    a.watch(model, v -> genModel = v);
    a.add(page, model);
    a.add(page, small("✚ 生成动画讲解", () -> startCreate()));
    if (job != null) {
      JSONObject row = job;
      a.add(
          page,
          a.text(
              "生成进度：" + statusLabel(row) + " " + row.optInt("progress") + "%", 15, a.TEXT));
      a.add(page, a.text(StudyKit.text(row, "stage"), 13, a.MUTED));
      String failure = StudyKit.text(row, "error");
      if (!failure.isEmpty()) a.add(page, a.text(failure, 13, a.ACCENT));
      if (!row.optBoolean("hasAudio"))
        a.add(page, a.text("未配置语音合成，这条只有画面与字幕。", 13, a.MUTED));
      LinearLayout done = new LinearLayout(a);
      done.addView(
          small("看这条动画", () -> openVideo(row.optString("id"))),
          new LinearLayout.LayoutParams(0, a.dp(40), 1));
      done.addView(
          small("去推荐流", () -> go(0)), new LinearLayout.LayoutParams(0, a.dp(40), 1));
      a.add(page, done);
    }
  }

  void chooseKbs(Button trigger) {
    StudyKit.pickKbs(
        a, "选择动画依据的知识库（最多 4 个）", 4,
        (ids, names) -> {
          genKbIds.clear();
          genKbIds.addAll(ids);
          genKbNames = StudyKit.join(new JSONArray(names), "、");
          trigger.setText("知识库 · " + genKbNames);
        });
  }

  void startCreate() {
    String subject = genTopic.trim();
    if (subject.length() < 2) {
      a.banner.setText("请先填写要讲解的主题");
      return;
    }
    final JSONObject body =
        StudyKit.json(
            "kbIds", new JSONArray(genKbIds),
            "topic", StudyKit.cut(subject, 200),
            "title",
            genTitle.trim().isEmpty() ? shorten(subject, 30) : StudyKit.cut(genTitle, 80),
            "category",
            genCategory.trim().isEmpty() ? "知识库动画" : StudyKit.cut(genCategory, 24),
            "style", genStyle,
            "sceneCount", genScenes,
            "useMistakes", genUseMistakes,
            "material", StudyKit.cut(genMaterial, 20000),
            "model", StudyKit.cut(genModel, 80));
    job(
        () -> a.api.request("/api/videos", "POST", body),
        v -> {
          job = StudyKit.obj(v, "video");
          a.banner.setText("已进入生成队列，可离开本页，稍后在播放列表查看进度");
          if (job != null) startPolling(job.optString("id"));
        });
  }

  void startPolling(final String id) {
    if (id == null || id.isEmpty()) return;
    stopTimers();
    final int generation = ++pollGeneration;
    polling = true;
    timers.postDelayed(
        new Runnable() {
          public void run() {
            if (generation != pollGeneration || a.tab != 7) {
              polling = false;
              return;
            }
            a.request(
                () -> a.api.request("/api/videos/" + StudyKit.enc(id)),
                v -> {
                  JSONObject row = StudyKit.obj(v, "video");
                  if (row == null) return;
                  if (view == 3) job = row;
                  if (view == 2) video = row;
                  String state = StudyKit.text(row, "status");
                  if ("ready".equals(state) || "failed".equals(state)) {
                    polling = false;
                    redraw();
                    if ("ready".equals(state)) a.banner.setText("动画已生成，可以在推荐流里刷到");
                  } else {
                    redraw();
                    timers.postDelayed(this, 2500);
                  }
                });
          }
        },
        2000);
  }

  /* ---------------------------------------------------------------- 联网搜索 */

  void search(LinearLayout page) {
    a.add(page, a.text("联网找讲解视频", 22, a.TEXT));
    a.add(
        page,
        a.text(
            "搜索结果给出来源页面：可直接在浏览器观看，也能一键收藏，收藏后进入同一分类体系与推荐流。", 13, a.MUTED));
    LinearLayout tools = new LinearLayout(a);
    tools.addView(
        small("🔍 搜索知识点", () -> StudyKit.ask(a, "搜索讲解视频", "例如：两位数乘法 动画", this::runSearch)),
        new LinearLayout.LayoutParams(0, a.dp(40), 1));
    tools.addView(
        small("推荐流", () -> go(0)), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    a.add(page, tools);
    if (!searchQuery.isEmpty()) a.add(page, a.text("搜索：" + searchQuery, 14, a.MUTED));
    if (!searchWarning.isEmpty()) a.add(page, a.text(searchWarning, 13, a.ACCENT));
    if (searchResults.length() == 0 && !busy)
      a.add(page, a.text("还没有结果。换个说法，例如把「分数」改成「分数应用题 讲解」。", 15, a.MUTED));
    for (int i = 0; i < searchResults.length(); i++) {
      final JSONObject row = searchResults.optJSONObject(i);
      if (row == null) continue;
      LinearLayout card = a.column();
      card.setBackground(a.shape(a.CARD));
      card.setPadding(a.dp(14), a.dp(10), a.dp(14), a.dp(10));
      a.add(card, a.text(titleOf(row), 16, a.TEXT));
      String summary = StudyKit.text(row, "transcript");
      if (!summary.isEmpty()) a.add(card, a.text(shorten(summary, 120), 13, a.MUTED));
      a.add(
          card,
          a.text(
              hostOf(row)
                  + (row.optInt("durationMs") > 0 ? " · " + StudyKit.time(row.optInt("durationMs")) : "")
                  + (StudyKit.text(row, "id").startsWith("ext-")
                      ? " · 未收藏" : " · 已在播放列表"),
              12,
              a.MUTED));
      LinearLayout actions = new LinearLayout(a);
      actions.addView(
          small("打开原站", () -> a.openExternal(StudyKit.text(row, "externalUrl"))),
          new LinearLayout.LayoutParams(0, a.dp(38), 1));
      actions.addView(
          small("收藏", () -> saveExternal(row)), new LinearLayout.LayoutParams(0, a.dp(38), 1));
      card.addView(actions);
      a.add(page, card);
    }
  }

  void runSearch(String value) {
    String keyword = StudyKit.cut(value, 80);
    if (keyword.length() < 2) {
      a.banner.setText("请输入至少 2 个字的知识点或题型");
      return;
    }
    if (view != 4) {
      searchQuery = keyword;
      go(4);
      return;
    }
    searchQuery = keyword;
    job(
        () -> a.api.request("/api/videos/search?q=" + StudyKit.enc(keyword) + "&limit=10"),
        v -> {
          searchResults = StudyKit.arr(v, "items");
          searchWarning = StudyKit.text(v, "warning");
          if (searchResults.length() == 0 && searchWarning.isEmpty())
            searchWarning = "没有找到视频，换个说法再试。";
        });
  }

  String text(JSONObject row, String key) {
    return StudyKit.text(row, key);
  }
}
