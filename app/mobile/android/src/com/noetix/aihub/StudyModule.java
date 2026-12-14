package com.noetix.aihub;

import android.app.*;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.net.Uri;
import android.text.TextUtils;
import android.widget.*;
import java.io.*;
import java.util.*;
import org.json.*;

/**
 * 学习模块的原生界面：看板、今日复习、错题本、针对性练习、知识拓展、笔记。 与网页共用同一批接口与记录，不打开任何
 * WebView。
 */
final class StudyModule {
  static final String[] MISTAKE_STATUS = {"全部", "待复习", "复习中", "已掌握"};
  static final String[] MISTAKE_STATUS_VALUES = {"all", "open", "reviewing", "mastered"};
  static final String[] MISTAKE_SORTS = {"最近", "到期", "已掌握度", "错得最多"};
  static final String[] MISTAKE_SORT_VALUES = {"recent", "due", "mastery", "wrong"};
  static final String[] TYPE_LABELS = {"单选", "多选", "填空", "判断", "简答"};
  static final String[] TYPE_VALUES = {"choice", "multi", "fill", "judge", "short"};

  final MainActivity a;
  int view = 0;
  boolean busy = false;
  String error = "";
  int scrollY = 0;
  boolean resetScroll = true;
  ScrollView scroll;

  JSONObject overview;
  JSONArray items = new JSONArray();
  JSONObject mistakeStats;
  String mistakeStatus = "all", mistakeSort = "recent", mistakeQuery = "";

  String mistakeId = "", setId = "", extensionId = "";
  JSONObject mistake, set, extension, grade;
  JSONArray linkedNotes = new JSONArray();
  final LinkedHashMap<String, String> answers = new LinkedHashMap<>();
  final LinkedHashMap<String, Boolean> marks = new LinkedHashMap<>();
  boolean addToMistakes = true;

  JSONArray extModules = new JSONArray();
  JSONArray extOptions = new JSONArray();
  JSONArray extStages = new JSONArray();
  String extModule = "", extStage = "";
  int extCount = 3;
  boolean extNotes = true;

  JSONArray noteCategories = new JSONArray();
  String noteCategory = "", noteQuery = "";
  boolean noteStarred = false;

  final ArrayList<String> genKbIds = new ArrayList<>();
  String genKbNames = "未选择", genStage = "", genFocus = "", genTitle = "";
  int genCount = 5, genDifficulty = 0;
  boolean genUseMistakes = true;
  final LinkedHashSet<String> genTypes = new LinkedHashSet<>(Arrays.asList("choice", "judge"));
  /** 学段留给服务端做难度校准，空值表示让模型自己判断。 */
  static final String[] STAGE_VALUES = {"", "学前", "小学", "初中", "高中", "成人"};
  static final String[] STAGE_LABELS = {"自动判断", "学前", "小学", "初中", "高中", "成人"};

  String extractKb = "", extractKbName = "不关联知识库";
  /** 相册选图是无状态的回调，模式与目标 id 只能暂存在这里，30 号请求码回来时消费。 */
  String pendingImageMode = "", pendingImageId = "";
  String pasteTitle = "", pasteQuestion = "", pasteOptions = "", pasteStudent = "", pasteAnswer = "",
      pasteAnalysis = "", pasteSubject = "", pasteTags = "";
  int pasteDifficulty = 3;

  StudyModule(MainActivity a) {
    this.a = a;
  }

  /* ---------------------------------------------------------------- 页面框架 */

  void show() {
    LinearLayout head = new LinearLayout(a);
    Button back =
        a.button(
            view == 0 ? "返回对话" : "〈 返回",
            () -> {
              if (!busy) back();
            });
    back.setTextSize(13);
    head.addView(back, new LinearLayout.LayoutParams(0, a.dp(38), 1));
    Button refresh =
        a.button(
            "刷新",
            () -> {
              if (!busy) load();
            });
    refresh.setTextSize(13);
    head.addView(refresh, new LinearLayout.LayoutParams(0, a.dp(38), 1));
    Button home =
        a.button(
            "看板",
            () -> {
              if (!busy) go(0);
            });
    home.setTextSize(13);
    head.addView(home, new LinearLayout.LayoutParams(0, a.dp(38), 1));
    a.add(a.body, head);
    if (!error.isEmpty()) a.add(a.body, a.text(error, 14, a.ACCENT));
    if (busy) a.add(a.body, a.text("正在处理，请稍候…", 14, a.MUTED));
    scroll = new ScrollView(a);
    LinearLayout page = a.column();
    scroll.addView(page);
    scroll.post(() -> scroll.scrollTo(0, scrollY));
    a.body.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
    render(page);
    if (busy) {
      enable(head, false);
      enable(page, false);
    }
  }

  void enable(android.view.View v, boolean on) {
    v.setEnabled(on);
    if (v instanceof android.view.ViewGroup) {
      android.view.ViewGroup group = (android.view.ViewGroup) v;
      for (int i = 0; i < group.getChildCount(); i++) enable(group.getChildAt(i), on);
    }
  }

  void openKidsPage(String path) {
    a.request(() -> a.api.request("/api/children"), response -> {
      JSONArray children = StudyKit.arr(response, "items");
      if (children.length() == 0) {
        if (path.equals("/ask")) {
          android.widget.Toast.makeText(a, "请先建立孩子档案", android.widget.Toast.LENGTH_LONG).show();
          return;
        }
        a.workbench = new Workbench(a);
        a.workbench.show("/");
        return;
      }
      String[] names = new String[children.length()];
      for (int index = 0; index < names.length; index++) {
        JSONObject child = children.optJSONObject(index);
        names[index] = child.optString("name");
      }
      new AlertDialog.Builder(a)
          .setTitle("选择孩子")
          .setItems(names, (dialog, index) -> {
            String id = children.optJSONObject(index).optString("id");
            if (path.equals("/ask")) {
              a.kidPhotoAsk = new KidPhotoAsk(a, id, this);
              a.kidPhotoAsk.show();
            } else {
              a.workbench = new Workbench(a);
              a.workbench.show("/child/" + Uri.encode(id) + path);
            }
          })
          .setNegativeButton("取消", null)
          .show();
    });
  }

  void render(LinearLayout page) {
    if (view == 0) {
      a.add(page, a.button("孩子练习中心", () -> openKidsPage("/practice-center?entry=app")));
      a.add(page, a.button("学科题库", () -> openKidsPage("/question-bank")));
      a.add(page, a.button("孩子学习看板", () -> openKidsPage("/report")));
      a.add(page, a.button("拍照问问题", () -> openKidsPage("/ask")));
      dashboard(page);
    }
    else if (view == 1) reviewPage(page);
    else if (view == 2) mistakeList(page);
    else if (view == 3) mistakePage(page);
    else if (view == 4) practicePage(page);
    else if (view == 5) setPage(page);
    else if (view == 6) extensionPage(page);
    else if (view == 7) extensionDetail(page);
    else noteList(page);
  }

  void redraw() {
    if (a.tab != 6) return;
    if (resetScroll) {
      scrollY = 0;
      resetScroll = false;
    } else if (scroll != null) scrollY = scroll.getScrollY();
    a.home(6);
  }

  void go(int next) {
    view = next;
    resetScroll = true;
    a.home(6);
    load();
  }

  void back() {
    if (view == 3 || view == 5 || view == 7) go(view - 1);
    else if (view != 0) go(0);
    else a.home(0);
  }

  /** Deep link from a note's attachment. */
  void openTarget(String type, String id) {
    if ("mistake".equals(type) || "question".equals(type)) {
      mistakeId = id;
      view = 3;
    } else if ("practice".equals(type)) {
      setId = id;
      view = 5;
    } else {
      extensionId = id;
      view = 7;
    }
    resetScroll = true;
    a.home(6);
    load();
  }

  void job(MainActivity.Job work, MainActivity.Success done) {
    if (busy) {
      a.banner.setText("正在处理，请稍候…");
      return;
    }
    busy = true;
    error = "";
    final Exception[] failure = {null};
    redraw();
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
    if (view == 0)
      job(
          () -> a.api.request("/api/learning/overview?days=14"),
          v -> overview = v);
    else if (view == 1)
      job(
          () -> a.api.request("/api/learning/review?limit=30"),
          v -> {
            items = StudyKit.arr(v, "items");
            mistakeStats = StudyKit.obj(v, "stats");
          });
    else if (view == 2)
      job(
          () -> a.api.request(mistakePath()),
          v -> {
            items = StudyKit.arr(v, "items");
            mistakeStats = StudyKit.obj(v, "stats");
          });
    else if (view == 3)
      job(
          () -> a.api.request("/api/mistakes/" + StudyKit.enc(mistakeId)),
          v -> {
            mistake = StudyKit.obj(v, "mistake");
            linkedNotes = StudyKit.arr(v, "notes");
          });
    else if (view == 4)
      job(
          () -> a.api.request("/api/practice/sets?limit=30"),
          v -> {
            items = StudyKit.arr(v, "items");
            mistakeStats = StudyKit.obj(v, "stats");
          });
    else if (view == 5)
      job(
          () -> a.api.request("/api/practice/sets/" + StudyKit.enc(setId)),
          v -> {
            set = StudyKit.obj(v, "set");
            linkedNotes = StudyKit.arr(v, "notes");
            grade = null;
          });
    else if (view == 6)
      job(
          () ->
              a.api.request(
                  "/api/extensions?limit=30"
                      + (extModule.isEmpty() ? "" : "&module=" + StudyKit.enc(extModule))
                      + (extStage.isEmpty() ? "" : "&stage=" + StudyKit.enc(extStage))),
          v -> {
            items = StudyKit.arr(v, "items");
            extModules = StudyKit.arr(v, "modules");
            extOptions = StudyKit.arr(v, "moduleOptions");
            extStages = StudyKit.arr(v, "stages");
          });
    else if (view == 7)
      job(
          () -> a.api.request("/api/extensions/" + StudyKit.enc(extensionId)),
          v -> {
            extension = StudyKit.obj(v, "item");
            linkedNotes = StudyKit.arr(v, "notes");
            JSONObject single = StudyKit.obj(v, "note");
            if (linkedNotes.length() == 0 && single != null) linkedNotes = new JSONArray().put(single);
          });
    else
      job(
          () -> a.api.request(notePath()),
          v -> {
            items = StudyKit.arr(v, "items");
            noteCategories = StudyKit.arr(v, "categories");
          });
  }

  String mistakePath() {
    return "/api/mistakes?limit=50&status="
        + mistakeStatus
        + "&sort="
        + mistakeSort
        + (mistakeQuery.isEmpty() ? "" : "&q=" + StudyKit.enc(mistakeQuery));
  }

  String notePath() {
    return "/api/notes?limit=60"
        + (noteCategory.isEmpty() ? "" : "&category=" + StudyKit.enc(noteCategory))
        + (noteQuery.isEmpty() ? "" : "&q=" + StudyKit.enc(noteQuery))
        + (noteStarred ? "&starred=1" : "");
  }

  /* ------------------------------------------------------------------ 看板 */

  void dashboard(LinearLayout page) {
    a.add(page, a.text("学习看板", 24, a.TEXT));
    a.add(page, a.text("复习、错题、练习、拓展与笔记都从这里进入，数据与网页完全同步。", 14, a.MUTED));
    if (overview == null) {
      a.add(page, a.text(busy ? "正在读取学习数据…" : "还没有读到学习数据，点上方「刷新」。", 16, a.MUTED));
    } else {
      JSONObject mistakes = StudyKit.obj(overview, "mistakes"),
          practice = StudyKit.obj(overview, "practice"),
          notes = StudyKit.obj(overview, "notes"),
          videos = StudyKit.obj(overview, "videos"),
          due = StudyKit.obj(overview, "due");
      int playable = 0;
      JSONArray videoCategories = StudyKit.arr(videos, "categories");
      for (int i = 0; i < videoCategories.length(); i++) {
        JSONObject row = videoCategories.optJSONObject(i);
        if (row != null) playable += row.optInt("count");
      }
      ArrayList<String[]> cells = new ArrayList<>();
      cells.add(new String[] {String.valueOf(due == null ? 0 : due.optInt("count")), "今日到期复习"});
      cells.add(new String[] {String.valueOf(mistakes == null ? 0 : mistakes.optInt("total")), "错题总数"});
      cells.add(new String[] {(mistakes == null ? 0 : mistakes.optInt("masteryRate")) + "%", "掌握率"});
      cells.add(new String[] {String.valueOf(practice == null ? 0 : practice.optInt("sets")), "练习套数"});
      cells.add(
          new String[] {
            practice != null && practice.optInt("avgScore") >= 0 ? practice.optInt("avgScore") + "分" : "未判分",
            "练习平均分"
          });
      cells.add(new String[] {String.valueOf(notes == null ? 0 : notes.optInt("total")), "笔记条数"});
      cells.add(new String[] {String.valueOf(playable), "可播放视频"});
      statCards(page, cells);
      int days = overview.optInt("rangeDays");
      JSONArray activity = StudyKit.arr(overview, "activity");
      int total = 0;
      for (int i = 0; i < activity.length(); i++) {
        JSONObject row = activity.optJSONObject(i);
        if (row != null) total += row.optInt("n");
      }
      a.add(page, a.text("近 " + (days <= 0 ? 14 : days) + " 天学习记录 " + total + " 次", 14, a.MUTED));
      weak(page, "薄弱知识点", StudyKit.arr(overview, "weakKnowledge"), "knowledge");
      JSONArray subjects = StudyKit.arr(overview, "weakSubjects");
      if (subjects.length() > 0) {
        StringBuilder line = new StringBuilder();
        for (int i = 0; i < subjects.length() && i < 6; i++) {
          JSONObject row = subjects.optJSONObject(i);
          if (row == null) continue;
          if (line.length() > 0) line.append("　");
          line.append(row.optString("subject")).append("（错 ").append(row.optInt("n")).append("）");
        }
        a.add(page, a.text("薄弱学科", 16, a.ACCENT));
        a.add(page, a.text(line.toString(), 15, a.TEXT));
      }
    }
    a.add(page, a.text("功能入口", 20, a.TEXT));
    a.add(page, a.button("今日复习 · 到期队列", () -> go(1)));
    a.add(page, a.button("错题本 · 录入与复习", () -> go(2)));
    a.add(page, a.button("针对性练习 · 出题与判分", () -> go(4)));
    a.add(page, a.button("知识拓展 · 竞赛与延伸", () -> go(6)));
    a.add(page, a.button("笔记 · 整理与回顾", () -> go(8)));
    a.add(
        page,
        a.button(
            "视频 · 动画讲解流",
            () -> {
              if (a.video == null) a.video = new VideoModule(a);
              a.home(7);
            }));
  }

  void statCards(LinearLayout page, ArrayList<String[]> cells) {
    LinearLayout row = null;
    for (int i = 0; i < cells.size(); i++) {
      if (i % 2 == 0) {
        row = new LinearLayout(a);
        a.add(page, row);
      }
      LinearLayout card = a.column();
      card.setBackground(a.shape(a.CARD));
      card.setPadding(a.dp(14), a.dp(10), a.dp(14), a.dp(10));
      card.addView(noPadding(a.text(cells.get(i)[0], 20, a.ACCENT)));
      card.addView(noPadding(a.text(cells.get(i)[1], 13, a.MUTED)));
      LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, -2, 1);
      p.setMargins(i % 2 == 0 ? 0 : a.dp(4), 0, i % 2 == 0 ? a.dp(4) : 0, 0);
      row.addView(card, p);
    }
  }

  TextView noPadding(TextView t) {
    t.setPadding(0, 0, 0, 0);
    return t;
  }

  void weak(LinearLayout page, String title, JSONArray rows, String key) {
    if (rows == null || rows.length() == 0) return;
    a.add(page, a.text(title, 16, a.ACCENT));
    for (int i = 0; i < rows.length() && i < 8; i++) {
      JSONObject row = rows.optJSONObject(i);
      if (row == null) continue;
      a.add(
          page,
          a.text(
              "· "
                  + row.optString(key, "未归类")
                  + "  错 "
                  + row.optInt("wrong")
                  + " / "
                  + row.optInt("n"),
              15,
              a.TEXT));
    }
  }

  /* -------------------------------------------------------------- 今日复习 */

  void reviewPage(LinearLayout page) {
    a.add(page, a.text("今日复习", 22, a.TEXT));
    a.add(page, a.text("按遗忘曲线排好的队列，答「记住了」会拉长下次复习间隔。", 14, a.MUTED));
    if (items.length() == 0 && !busy) a.add(page, a.text("今天没有到期错题，可以先去错题本添几条。", 16, a.MUTED));
    for (int i = 0; i < items.length(); i++) {
      JSONObject m = items.optJSONObject(i);
      if (m == null) continue;
      LinearLayout card = a.column();
      card.setBackground(a.shape(a.CARD));
      card.setPadding(a.dp(14), a.dp(10), a.dp(14), a.dp(10));
      a.add(card, a.text(mistakeHead(m), 13, a.MUTED));
      a.add(card, a.text(first(m.optString("question"), 120), 17, a.TEXT));
      if (!text(m, "studentAnswer").isEmpty())
        a.add(card, a.text("我的作答：" + first(text(m, "studentAnswer"), 60), 14, a.MUTED));
      if (!text(m, "answer").isEmpty())
        a.add(card, a.text("参考答案：" + first(text(m, "answer"), 60), 14, a.TEXT));
      a.add(
          card,
          a.text(
              "已错 " + m.optInt("wrongCount") + " 次 · 掌握度 " + m.optInt("mastery") + "%",
              13,
              a.MUTED));
      LinearLayout actions = new LinearLayout(a);
      actions.addView(
          small("记住了", () -> review(m.optString("id"), true)),
          new LinearLayout.LayoutParams(0, a.dp(40), 1));
      actions.addView(
          small("再练一次", () -> review(m.optString("id"), false)),
          new LinearLayout.LayoutParams(0, a.dp(40), 1));
      actions.addView(
          small("讲解视频", () -> explain(m.optString("id"))),
          new LinearLayout.LayoutParams(0, a.dp(40), 1));
      a.add(card, actions);
      a.add(
          card,
          small("打开详情", () -> {
            mistakeId = m.optString("id");
            go(3);
          }));
      a.add(page, card);
    }
  }

  Button small(String label, Runnable action) {
    Button b = a.button(label, action);
    b.setTextSize(13);
    b.setMinWidth(0);
    b.setMinimumWidth(0);
    b.setPadding(a.dp(4), 0, a.dp(4), 0);
    return b;
  }

  /** 复习打卡走 /review 接口，返回的那条直接替换列表里的旧记录。 */
  void review(String id, boolean ok) {
    job(
        () ->
            a.api.request(
                "/api/mistakes/" + StudyKit.enc(id) + "/review", "POST", StudyKit.json("ok", ok)),
        v -> {
          JSONObject next = StudyKit.obj(v, "mistake");
          if (next != null) replace(items, id, next);
          a.banner.setText(ok ? "已记录：记住了" : "已安排明天再练");
        });
  }

  void replace(JSONArray rows, String id, JSONObject next) {
    for (int i = 0; i < rows.length(); i++) {
      JSONObject row = rows.optJSONObject(i);
      if (row != null && id.equals(row.optString("id"))) {
        try {
          rows.put(i, next);
        } catch (Exception ignored) {
        }
        return;
      }
    }
  }

  /* -------------------------------------------------------------- 错题本 */

  void mistakeList(LinearLayout page) {
    a.add(page, a.text("错题本", 22, a.TEXT));
    a.add(
        page,
        StudyKit.chips(
            a,
            MISTAKE_STATUS,
            labelOf(MISTAKE_STATUS_VALUES, MISTAKE_STATUS, mistakeStatus),
            value -> {
              mistakeStatus = valueOf(MISTAKE_STATUS, MISTAKE_STATUS_VALUES, value);
              go(2);
            }));
    a.add(
        page,
        StudyKit.chips(
            a,
            MISTAKE_SORTS,
            labelOf(MISTAKE_SORT_VALUES, MISTAKE_SORTS, mistakeSort),
            value -> {
              mistakeSort = valueOf(MISTAKE_SORTS, MISTAKE_SORT_VALUES, value);
              go(2);
            }));
    if (!mistakeQuery.isEmpty())
      a.add(page, a.text("搜索：" + mistakeQuery, 14, a.MUTED));
    if (mistakeStats != null)
      a.add(
          page,
          a.text(
              "共 "
                  + mistakeStats.optInt("total")
                  + " 条 · 到期 "
                  + mistakeStats.optInt("due")
                  + " · 已掌握 "
                  + mistakeStats.optInt("mastered")
                  + " · 掌握率 "
                  + mistakeStats.optInt("masteryRate")
                  + "%",
              14,
              a.MUTED));
    LinearLayout actions = new LinearLayout(a);
    actions.addView(small("＋ 记错题", this::mistakeForm), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    actions.addView(small("文字录题", this::extractForm), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    actions.addView(
        small("搜索", () ->
            StudyKit.ask(
                a,
                "搜索错题",
                "关键词，最多 60 字",
                value -> {
                  mistakeQuery = value.length() > 60 ? value.substring(0, 60) : value;
                  go(2);
                })),
        new LinearLayout.LayoutParams(0, a.dp(40), 1));
    actions.addView(
        small("清空筛选", () -> {
          mistakeQuery = "";
          mistakeStatus = "all";
          mistakeSort = "recent";
          go(2);
        }),
        new LinearLayout.LayoutParams(0, a.dp(40), 1));
    a.add(page, actions);
    LinearLayout scanRow = new LinearLayout(a);
    scanRow.addView(
        small("📷 拍照录题", () -> pickImage("scan", extractKb)),
        new LinearLayout.LayoutParams(0, a.dp(40), 1));
    a.add(page, scanRow);
    a.add(
        page,
        a.text(
            "拍照录题按「文字录题」选好的知识库（当前 " + extractKbName + "）归档，识别约需 30 到 90 秒。", 13, a.MUTED));
    if (items.length() == 0 && !busy) a.add(page, a.text("错题本还是空的，先记一条或粘贴一段作业文字。", 16, a.MUTED));
    for (int i = 0; i < items.length(); i++) {
      JSONObject m = items.optJSONObject(i);
      if (m == null) continue;
      LinearLayout card = a.column();
      card.setBackground(a.shape(a.CARD));
      card.setPadding(a.dp(14), a.dp(10), a.dp(14), a.dp(10));
      a.add(card, a.text(mistakeHead(m), 13, a.MUTED));
      a.add(card, noPadding(a.text(first(m.optString("question"), 90), 17, a.TEXT)));
      LinearLayout row = new LinearLayout(a);
      row.addView(
          small("详情", () -> {
            mistakeId = m.optString("id");
            go(3);
          }),
          new LinearLayout.LayoutParams(0, a.dp(38), 1));
      row.addView(
          small("记笔记", () -> StudyKit.note(a, null, "mistake", m.optString("id"), first(m.optString("question"), 30), () -> load())),
          new LinearLayout.LayoutParams(0, a.dp(38), 1));
      row.addView(
          small("讲解", () -> explain(m.optString("id"))),
          new LinearLayout.LayoutParams(0, a.dp(38), 1));
      card.addView(row);
      a.add(page, card);
    }
    if (items.length() >= 50) a.add(page, a.text("只显示前 50 条，可用搜索或筛选缩小范围。", 13, a.MUTED));
  }

  String mistakeHead(JSONObject m) {
    StringBuilder out = new StringBuilder();
    String subject = text(m, "subject"), topic = text(m, "topic"), kb = text(m, "kbName");
    if (!subject.isEmpty()) out.append(subject);
    if (!topic.isEmpty()) out.append(out.length() > 0 ? " · " : "").append(topic);
    if (!kb.isEmpty()) out.append(out.length() > 0 ? " · " : "").append(kb);
    out.append(" · 错 ").append(m.optInt("wrongCount")).append(" 次 · 掌握 ").append(m.optInt("mastery")).append("%");
    if (m.optBoolean("due")) out.append(" · 今日到期");
    String status = m.optString("status");
    out.append(" · ").append("mastered".equals(status) ? "已掌握" : "reviewing".equals(status) ? "复习中" : "待复习");
    return out.toString();
  }

  void mistakePage(LinearLayout page) {
    if (mistake == null) {
      a.add(page, a.text(busy ? "正在读取错题…" : "没有这条错题了。", 16, a.MUTED));
      return;
    }
    final JSONObject m = mistake;
    a.add(page, a.text(mistakeHead(m), 14, a.MUTED));
    TextView question = a.text(m.optString("question"), 18, a.TEXT);
    question.setTextIsSelectable(true);
    a.add(page, question);
    JSONArray options = StudyKit.arr(m, "options");
    for (int i = 0; i < options.length(); i++)
      a.add(page, a.text(StudyKit.option(i, options.optString(i)), 16, a.TEXT));
    showIf(page, "我的作答", text(m, "studentAnswer"));
    showIf(page, "参考答案", text(m, "answer"));
    showIf(page, "解析", text(m, "analysis"));
    mistakeImage(page, m);
    showIf(page, "学科", text(m, "subject"));
    showIf(page, "主题", text(m, "topic"));
    showIf(page, "标签", StudyKit.join(StudyKit.arr(m, "tags"), "、"));
    showIf(page, "下次复习", date(m, "nextReviewAt"));
    a.add(
        page,
        a.text(
            "难度 " + m.optInt("difficulty") + " · 复习 " + m.optInt("reviewCount") + " 次 · 掌握度 " + m.optInt("mastery") + "%",
            14,
            a.MUTED));
    LinearLayout first = new LinearLayout(a);
    first.addView(small("记住了", () -> reviewDetail(m.optString("id"), true)), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    first.addView(small("再练一次", () -> reviewDetail(m.optString("id"), false)), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    a.add(page, first);
    LinearLayout second = new LinearLayout(a);
    second.addView(small("生成讲解视频", () -> explain(m.optString("id"))), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    second.addView(small("错题组卷", this::fromMistakes), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    a.add(page, second);
    a.add(
        page,
        a.button(
            "📝 记笔记",
            () -> StudyKit.note(a, null, "mistake", m.optString("id"), first(m.optString("question"), 30), () -> load())));
    noteSection(page);
    a.add(
        page,
        a.button(
            "🗑 删除这条错题",
            () ->
                new AlertDialog.Builder(a)
                    .setTitle("删除错题？")
                    .setMessage("删除后无法恢复，网页端同步消失。")
                    .setNegativeButton("取消", null)
                    .setPositiveButton(
                        "删除",
                        (d, w) ->
                            job(
                                () -> a.api.request("/api/mistakes/" + StudyKit.enc(m.optString("id")), "DELETE", null),
                                v -> {
                                  view = 2;
                                  a.home(6);
                                }))
                    .show()));
  }

  void reviewDetail(String id, boolean ok) {
    job(
        () -> a.api.request("/api/mistakes/" + StudyKit.enc(id) + "/review", "POST", StudyKit.json("ok", ok)),
        v -> {
          mistake = StudyKit.obj(v, "mistake");
          a.banner.setText(ok ? "已记录：记住了" : "已安排明天再练");
        });
  }

  /** 错题配图：图片走 download()（带 cookie），只在 hasImage 时请求，换图后服务器回最新记录。 */
  void mistakeImage(LinearLayout page, JSONObject m) {
    final String id = m.optString("id");
    if (m.optBoolean("hasImage")) {
      final ImageView pic = new ImageView(a);
      pic.setScaleType(ImageView.ScaleType.FIT_CENTER);
      pic.setBackgroundColor(Color.rgb(248, 248, 248));
      page.addView(pic, new LinearLayout.LayoutParams(-1, a.dp(260)));
      final Bitmap[] holder = new Bitmap[1];
      quiet(
          () -> {
            holder[0] = decodeScaled(a.api.download("/api/mistakes/" + StudyKit.enc(id) + "/image"), 1400);
            return new JSONObject();
          },
          v -> {
            if (holder[0] != null) pic.setImageBitmap(holder[0]);
            else a.banner.setText("配图读取失败，下拉刷新再试");
          });
    }
    LinearLayout row = new LinearLayout(a);
    row.addView(
        small(m.optBoolean("hasImage") ? "更换配图" : "贴错题照片", () -> pickImage("attach", id)),
        new LinearLayout.LayoutParams(0, a.dp(40), 1));
    a.add(page, row);
  }

  /**
   * 系统相册选一张图，30 号请求码回送。attach 给已有错题补配图，scan 走拍照录题（OCR + 抽取入库）。
   *
   * @param id attach 时必填；scan 时传要关联的知识库，可为空
   */
  void pickImage(String mode, String id) {
    if ("attach".equals(mode) && id.isEmpty()) return;
    pendingImageMode = mode;
    pendingImageId = id;
    a.startActivityForResult(
        Intent.createChooser(
            new Intent(Intent.ACTION_GET_CONTENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("image/*"),
            "attach".equals(mode) ? "选择错题配图" : "选择错题照片"),
        30);
  }

  /** 相册返回后按模式分发；两种模式都要 multipart，字段名固定是 file。 */
  void imagePicked(Uri uri) {
    final String mode = pendingImageMode;
    final String id = pendingImageId;
    pendingImageMode = "";
    pendingImageId = "";
    if (uri == null) return;
    if ("attach".equals(mode)) attachImage(id, uri);
    else if ("scan".equals(mode)) scanImage(id, uri);
  }

  void attachImage(String id, Uri uri) {
    if (id.isEmpty()) return;
    a.banner.setText("正在上传配图…");
    quiet(
        () ->
            a.api.uploadTo(
                "/api/mistakes/" + StudyKit.enc(id) + "/image",
                "mistake.jpg",
                a.getContentResolver().getType(uri),
                readImage(uri)),
        v -> {
          JSONObject next = StudyKit.obj(v, "mistake");
          if (next != null) mistake = next;
          a.banner.setText("配图已保存，网页端同步可见");
          redraw();
        });
  }

  /** 拍照录题：OCR 为空时服务端返回 warning 而不是报错，这里如实转达。 */
  void scanImage(String kbId, Uri uri) {
    a.banner.setText("正在识别照片里的题目…");
    quiet(
        () ->
            a.api.uploadTo(
                "/api/mistakes/scan",
                "mistake.jpg",
                a.getContentResolver().getType(uri),
                readImage(uri),
                new String[] {"kbId", kbId}),
        v -> {
          String tip = StudyKit.text(v, "warning");
          if (!tip.isEmpty()) a.banner.setText(tip);
          else
            a.banner.setText(
                "已拆出 "
                    + StudyKit.arr(v, "items").length()
                    + " 条（并入 "
                    + v.optInt("merged")
                    + " · 跳过 "
                    + v.optInt("skipped")
                    + "）");
          go(2);
        });
  }

  /** 相册里的图读成字节，超过服务端 12MB 上限就先拦下，省一次失败请求。 */
  byte[] readImage(Uri uri) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    try (InputStream in = a.getContentResolver().openInputStream(uri)) {
      if (in == null) throw new IOException("读不到这张照片");
      byte[] buffer = new byte[8192];
      int n;
      while ((n = in.read(buffer)) != -1) {
        if (out.size() + n > 12 * 1024 * 1024) throw new IOException("照片最大 12MB，请先压缩");
        out.write(buffer, 0, n);
      }
    }
    return out.toByteArray();
  }

  static Bitmap decodeScaled(byte[] bytes, int maxEdge) {
    if (bytes == null || bytes.length == 0) return null;
    BitmapFactory.Options bounds = new BitmapFactory.Options();
    bounds.inJustDecodeBounds = true;
    BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
    BitmapFactory.Options options = new BitmapFactory.Options();
    options.inSampleSize = 1;
    while (Math.max(bounds.outWidth, bounds.outHeight) / options.inSampleSize > maxEdge)
      options.inSampleSize *= 2;
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
  }

  void noteSection(LinearLayout page) {
    a.add(page, a.text("关联笔记 " + linkedNotes.length() + " 条", 16, a.ACCENT));
    for (int i = 0; i < linkedNotes.length(); i++) {
      final JSONObject note = linkedNotes.optJSONObject(i);
      if (note == null) continue;
      a.add(
          page,
          a.button(
              (note.optBoolean("starred") ? "★ " : "") + text(note, "title") + " · " + (text(note, "category").isEmpty() ? "未分类" : text(note, "category")),
              () -> StudyKit.viewer(a, note, () -> load())));
    }
    if (linkedNotes.length() == 0) a.add(page, a.text("还没有关联笔记。", 14, a.MUTED));
  }

  void showIf(LinearLayout page, String label, String value) {
    if (value == null || value.isEmpty()) return;
    a.add(page, a.text(label, 15, a.ACCENT));
    TextView t = a.text(value, 16, a.TEXT);
    t.setTextIsSelectable(true);
    a.add(page, t);
  }

  String date(String iso) {
    return iso == null || iso.length() < 10 ? "" : iso.substring(0, 10);
  }

  String date(JSONObject row, String key) {
    return date(text(row, key));
  }

  String first(String value, int max) {
    String clean = value == null ? "" : value.replaceAll("[\\r\\n\\t]+", " ").trim();
    return clean.length() <= max ? clean : clean.substring(0, max) + "…";
  }

  String labelOf(String[] codes, String[] labels, String code) {
    for (int i = 0; i < codes.length; i++) if (codes[i].equals(code)) return labels[i];
    return labels[0];
  }

  String valueOf(String[] labels, String[] codes, String label) {
    for (int i = 0; i < labels.length; i++) if (labels[i].equals(label)) return codes[i];
    return codes[0];
  }

  /* ---------------------------------------------------- 记错题 / 文字录题 */

  void mistakeForm() {
    final EditText question = a.input("题干（必填）", true),
        options = a.input("选项，每行一个（选择题才填）", true),
        student = a.input("我的答案", false),
        answer = a.input("参考答案", false),
        analysis = a.input("解析", true),
        subject = a.input("学科，如 数学", false),
        tags = a.input("标签，用逗号分隔", false);
    question.setText(pasteQuestion);
    options.setText(pasteOptions);
    student.setText(pasteStudent);
    answer.setText(pasteAnswer);
    analysis.setText(pasteAnalysis);
    subject.setText(pasteSubject);
    tags.setText(pasteTags);
    final int[] difficulty = {pasteDifficulty};
    Button level = a.button("难度 · " + difficulty[0], () -> {});
    level.setText("难度 · " + difficulty[0]);
    LinearLayout form = a.column();
    a.add(form, question);
    a.add(form, options);
    a.add(form, student);
    a.add(form, answer);
    a.add(form, analysis);
    a.add(form, subject);
    a.add(form, tags);
    a.add(form, level);
    ScrollView box = new ScrollView(a);
    box.addView(form);
    AlertDialog dialog =
        new AlertDialog.Builder(a)
            .setTitle("记一条错题")
            .setView(box)
            .setNegativeButton("取消", null)
            .setPositiveButton("保存", null)
            .create();
    level.setOnClickListener(
        v ->
            new AlertDialog.Builder(a)
                .setTitle("难度")
                .setItems(
                    new String[] {"1 · 基础", "2 · 巩固", "3 · 常规", "4 · 拔高", "5 · 竞赛"},
                    (d, w) -> {
                      difficulty[0] = w + 1;
                      level.setText("难度 · " + difficulty[0]);
                    })
                .show());
    dialog.setOnShowListener(
        d ->
            dialog
                .getButton(AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener(
                    v -> {
                      String stem = question.getText().toString().trim();
                      if (stem.isEmpty()) {
                        question.setError("请填写题干");
                        return;
                      }
                      if (stem.length() > 6000) {
                        question.setError("题干最多 6000 字");
                        return;
                      }
                      ArrayList<String> picked = new ArrayList<>();
                      for (String line : options.getText().toString().split("\\n")) {
                        String value = line.trim();
                        if (!value.isEmpty() && picked.size() < 8) picked.add(StudyKit.cut(value, 400));
                      }
                      ArrayList<String> words = new ArrayList<>();
                      for (String word : StudyKit.splitTags(tags.getText().toString()))
                        if (!word.isEmpty() && word.length() <= 20 && words.size() < 10) words.add(word);
                      pasteQuestion = stem;
                      pasteOptions = options.getText().toString();
                      pasteStudent = student.getText().toString();
                      pasteAnswer = answer.getText().toString();
                      pasteAnalysis = analysis.getText().toString();
                      pasteSubject = subject.getText().toString();
                      pasteTags = tags.getText().toString();
                      pasteDifficulty = difficulty[0];
                      final JSONObject body =
                          StudyKit.json(
                              "question",
                              StudyKit.cut(stem, 6000),
                              "subject",
                              StudyKit.cut(subject.getText().toString(), 40),
                              "options",
                              new JSONArray(picked),
                              "studentAnswer",
                              StudyKit.cut(student.getText().toString(), 2000),
                              "answer",
                              StudyKit.cut(answer.getText().toString(), 2000),
                              "analysis",
                              StudyKit.cut(analysis.getText().toString(), 4000),
                              "tags",
                              new JSONArray(words),
                              "difficulty",
                              difficulty[0],
                              "source",
                              "manual");
                      dialog.dismiss();
                      a.banner.setText("正在保存错题…");
                      // 回调里要跳页并重新取数，job 的 busy 还没放开，只能用 quiet
                      quiet(
                          () -> a.api.request("/api/mistakes", "POST", body),
                          r -> {
                            mistake = StudyKit.obj(r, "mistake");
                            mistakeId = mistake == null ? "" : mistake.optString("id");
                            a.banner.setText(r.optBoolean("merged") ? "已并入已有错题" : "错题已保存");
                            if (mistakeId.isEmpty()) go(2);
                            else go(3);
                          });
                    }));
    dialog.show();
  }

  void extractForm() {
    final EditText text = a.input("粘贴整段作业或试卷文字（4 至 20000 字）", true);
    text.setMinLines(10);
    text.setGravity(android.view.Gravity.TOP);
    Button kb = a.button("知识库 · " + extractKbName, () -> {});
    kb.setOnClickListener(
        v ->
            a.chooseKb(
                k -> {
                  extractKb = k.has("id") ? k.optString("id") : "";
                  extractKbName = extractKb.isEmpty() ? "不关联知识库" : k.optString("name", "知识库");
                  kb.setText("知识库 · " + extractKbName);
                },
                true));
    LinearLayout form = a.column();
    a.add(form, kb);
    a.add(form, text);
    ScrollView box = new ScrollView(a);
    box.addView(form);
    AlertDialog dialog =
        new AlertDialog.Builder(a)
            .setTitle("文字录题")
            .setMessage("AI 会把文字拆成错题存入错题本，可能需要 30 到 90 秒。")
            .setView(box)
            .setNegativeButton("取消", null)
            .setPositiveButton("开始拆题", null)
            .create();
    dialog.setOnShowListener(
        d ->
            dialog
                .getButton(AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener(
                    v -> {
                      final String raw = text.getText().toString().trim();
                      if (raw.length() < 4) {
                        a.banner.setText("请至少粘贴 4 个字");
                        return;
                      }
                      if (raw.length() > 20000) {
                        a.banner.setText("文字超过 2 万字，请分段粘贴");
                        return;
                      }
                      dialog.dismiss();
                      final JSONObject body =
                          extractKb.isEmpty()
                              ? StudyKit.json("text", raw)
                              : StudyKit.json("text", raw, "kbId", extractKb);
                      a.banner.setText("正在拆题…");
                      quiet(
                          () -> a.api.request("/api/mistakes/extract", "POST", body),
                          r -> {
                            int merged = r.optInt("merged"), skipped = r.optInt("skipped");
                            a.banner.setText("已拆出 " + StudyKit.arr(r, "items").length() + " 条（并入 " + merged + " · 跳过 " + skipped + "）");
                            go(2);
                          });
                    }));
    dialog.show();
  }

  /* ---------------------------------------------------------- 针对性练习 */

  void practicePage(LinearLayout page) {
    a.add(page, a.text("针对性练习", 22, a.TEXT));
    if (mistakeStats != null) {
      JSONObject stats = mistakeStats;
      a.add(
          page,
          a.text(
              "练习 " + stats.optInt("sets") + " 套 · 题目 " + stats.optInt("questions") + " 道 · 平均分 "
                  + (stats.optInt("avgScore") >= 0 ? stats.optInt("avgScore") : "未判分"),
              14,
              a.MUTED));
      weak(page, "练习中的薄弱点", StudyKit.arr(stats, "weakKnowledge"), "knowledge");
    }
    LinearLayout actions = new LinearLayout(a);
    actions.addView(small("＋ 智能出题", this::practiceForm), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    actions.addView(small("错题一键出题", this::fromMistakes), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    a.add(page, actions);
    a.add(page, a.text("出题会调用模型，可能需要 1 分钟；错题组卷是即时的。", 13, a.MUTED));
    if (items.length() == 0 && !busy) a.add(page, a.text("还没有练习卷。", 16, a.MUTED));
    for (int i = 0; i < items.length(); i++) {
      final JSONObject row = items.optJSONObject(i);
      if (row == null) continue;
      LinearLayout card = a.column();
      card.setBackground(a.shape(a.CARD));
      card.setPadding(a.dp(14), a.dp(10), a.dp(14), a.dp(10));
      a.add(
          card,
          noPadding(
              a.text(
                  row.optString("title", "练习卷") + " · " + row.optInt("questionCount") + " 题",
                  17,
                  a.TEXT)));
      a.add(
          card,
          a.text(
              (row.optInt("score") >= 0 ? "得分 " + row.optInt("score") + " · 答对 " + row.optInt("correctCount") : "未判分")
                  + " · 已答 "
                  + row.optInt("answeredCount")
                  + " · "
                  + setStatus(row.optString("status")),
              13,
              a.MUTED));
      String err = text(row, "error");
      if (!err.isEmpty()) a.add(card, a.text(err, 13, a.ACCENT));
      LinearLayout row2 = new LinearLayout(a);
      row2.addView(
          small("打开", () -> {
            setId = row.optString("id");
            answers.clear();
            marks.clear();
            go(5);
          }),
          new LinearLayout.LayoutParams(0, a.dp(38), 1));
      row2.addView(
          small("记笔记", () -> StudyKit.note(a, null, "practice", row.optString("id"), row.optString("title", "练习"), () -> load())),
          new LinearLayout.LayoutParams(0, a.dp(38), 1));
      row2.addView(
          small("删除", () -> deleteSet(row.optString("id"))),
          new LinearLayout.LayoutParams(0, a.dp(38), 1));
      card.addView(row2);
      a.add(page, card);
    }
  }

  String setStatus(String status) {
    if ("ready".equals(status)) return "可作答";
    if ("generating".equals(status)) return "生成中";
    if ("grading".equals(status)) return "批改中";
    if ("failed".equals(status)) return "生成失败";
    if ("graded".equals(status)) return "已判分";
    return status.isEmpty() ? "待生成" : status;
  }

  void deleteSet(String id) {
    new AlertDialog.Builder(a)
        .setTitle("删除这套练习？")
        .setMessage("题目与作答记录会一起删除。")
        .setNegativeButton("取消", null)
        .setPositiveButton(
            "删除",
            (d, w) ->
                job(
                    () -> a.api.request("/api/practice/sets/" + StudyKit.enc(id), "DELETE", null),
                    v -> {
                      if (view == 5 && id.equals(setId)) {
                        view = 4;
                        setId = "";
                      }
                    }))
        .show();
  }

  void fromMistakes() {
    job(
        () -> a.api.request("/api/practice/sets/from-mistakes", "POST", StudyKit.json("limit", 10)),
        v -> {
          JSONObject row = StudyKit.obj(v, "set");
          if (row == null) {
            a.banner.setText("组卷失败，请重试");
            return;
          }
          setId = row.optString("id");
          set = row;
          answers.clear();
          marks.clear();
          a.banner.setText("已用错题组出 " + row.optInt("questionCount") + " 道题");
          view = 5;
        });
  }

  void practiceForm() {
    final EditText focus = a.input("考查重点，如 分数应用题", true),
        title = a.input("标题（可选）", false);
    focus.setText(genFocus);
    title.setText(genTitle);
    final int[] count = {genCount}, difficulty = {genDifficulty};
    Button kb = a.button("知识库 · " + genKbNames, () -> {});
    Button level = a.button(difficulty[0] == 0 ? "难度 · 不限" : "难度 · " + difficulty[0], () -> {});
    final Button number = a.button("题数 · " + count[0], () -> {});
    final Button types = a.button("题型 · " + typeSummary(), () -> {});
    final Button stagePick = a.button(stageLabel(), () -> {});
    final CheckBox combine = new CheckBox(a);
    combine.setText("结合错题本的薄弱点");
    combine.setTextColor(a.TEXT);
    combine.setChecked(genUseMistakes);
    combine.setOnCheckedChangeListener((b, on) -> genUseMistakes = on);
    LinearLayout form = a.column();
    a.add(form, kb);
    a.add(form, focus);
    a.add(form, title);
    LinearLayout picks = new LinearLayout(a);
    picks.addView(number, new LinearLayout.LayoutParams(0, a.dp(40), 1));
    picks.addView(level, new LinearLayout.LayoutParams(0, a.dp(40), 1));
    a.add(form, picks);
    a.add(form, types);
    a.add(form, stagePick);
    a.add(form, combine);
    a.add(form, a.text("生成一套需要 30 到 90 秒，期间不要重复点击。", 13, a.MUTED));
    ScrollView box = new ScrollView(a);
    box.addView(form);
    AlertDialog dialog =
        new AlertDialog.Builder(a)
            .setTitle("智能出题")
            .setView(box)
            .setNegativeButton("取消", null)
            .setPositiveButton("开始出题", null)
            .create();
    kb.setOnClickListener(
        v ->
            StudyKit.pickKbs(
                a,
                "选择知识库（最多 6 个）",
                6,
                (ids, names) -> {
                  genKbIds.clear();
                  genKbIds.addAll(ids);
                  genKbNames = TextUtils.join("、", names);
                  kb.setText("知识库 · " + genKbNames);
                }));
    number.setOnClickListener(
        v ->
            new AlertDialog.Builder(a)
                .setTitle("题数")
                .setItems(
                    new String[] {"3 题", "5 题", "8 题", "10 题", "15 题", "20 题"},
                    (d, w) -> {
                      count[0] = new int[] {3, 5, 8, 10, 15, 20}[w];
                      number.setText("题数 · " + count[0]);
                    })
                .show());
    level.setOnClickListener(
        v ->
            new AlertDialog.Builder(a)
                .setTitle("难度")
                .setItems(
                    new String[] {"不限", "1 · 基础", "2 · 巩固", "3 · 常规", "4 · 拔高", "5 · 竞赛"},
                    (d, w) -> {
                      difficulty[0] = w;
                      level.setText(w == 0 ? "难度 · 不限" : "难度 · " + w);
                    })
                .show());
    types.setOnClickListener(
        v ->
            new AlertDialog.Builder(a)
                .setTitle("题型")
                .setMultiChoiceItems(
                    TYPE_LABELS,
                    new boolean[] {
                      genTypes.contains("choice"),
                      genTypes.contains("multi"),
                      genTypes.contains("fill"),
                      genTypes.contains("judge"),
                      genTypes.contains("short")
                    },
                    (d, w, on) -> {
                      if (on) genTypes.add(TYPE_VALUES[w]);
                      else genTypes.remove(TYPE_VALUES[w]);
                      types.setText("题型 · " + typeSummary());
                    })
                .setNegativeButton("关闭", null)
                .show());
    stagePick.setOnClickListener(
        v ->
            new AlertDialog.Builder(a)
                .setTitle("学段")
                .setItems(STAGE_LABELS, (d, w) -> {
                  genStage = STAGE_VALUES[w];
                  stagePick.setText(stageLabel());
                })
                .show());
    dialog.setOnShowListener(
        d ->
            dialog
                .getButton(AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener(
                    v -> {
                      if (genKbIds.isEmpty()) {
                        a.banner.setText("请先选择知识库");
                        return;
                      }
                      String focusText = focus.getText().toString().trim();
                      if (focusText.length() > 300) {
                        a.banner.setText("考查重点最多 300 字");
                        return;
                      }
                      genFocus = focusText;
                      genTitle = StudyKit.cut(title.getText().toString(), 80);
                      genCount = count[0];
                      genDifficulty = difficulty[0];
                      final JSONObject body =
                          StudyKit.json(
                              "kbIds",
                              new JSONArray(genKbIds),
                              "count",
                              genCount,
                              "useMistakes",
                              genUseMistakes,
                              "types",
                              new JSONArray(new ArrayList<>(genTypes)));
                      opt(body, "focus", focusText);
                      opt(body, "title", genTitle);
                      opt(body, "stage", genStage);
                      if (genDifficulty > 0)
                        try {
                          body.put("difficulty", genDifficulty);
                        } catch (Exception ignored) {
                        }
                      dialog.dismiss();
                      a.banner.setText("正在出题，请稍候…");
                      job(
                          () -> a.api.request("/api/practice/sets", "POST", body),
                          r -> {
                            JSONObject row = StudyKit.obj(r, "set");
                            if (row == null) {
                              a.banner.setText("服务器没有返回题目");
                              return;
                            }
                            setId = row.optString("id");
                            set = row;
                            answers.clear();
                            marks.clear();
                            grade = null;
                            view = 5;
                            a.banner.setText("已生成 " + row.optInt("questionCount") + " 道题");
                          });
                    }));
    dialog.show();
  }

  void opt(JSONObject body, String key, String value) {
    if (value == null || value.isEmpty()) return;
    try {
      body.put(key, value);
    } catch (Exception ignored) {
    }
  }

  String typeSummary() {
    if (genTypes.isEmpty()) return "未选";
    ArrayList<String> out = new ArrayList<>();
    for (String value : TYPE_VALUES) if (genTypes.contains(value)) out.add(StudyKit.typeLabel(value));
    return TextUtils.join("/", out);
  }

  String stageLabel() {
    return "学段 · " + (genStage.isEmpty() ? "自动判断" : genStage);
  }

  /* ------------------------------------------------------------ 练习详情 */

  void setPage(LinearLayout page) {
    if (set == null) {
      a.add(page, a.text(busy ? "正在读取练习…" : "没有这套练习。", 16, a.MUTED));
      return;
    }
    final JSONObject current = set;
    a.add(page, a.text(current.optString("title", "练习卷"), 22, a.TEXT));
    a.add(
        page,
        a.text(
            StudyKit.arr(current, "questions").length()
                + " 题 · "
                + setStatus(current.optString("status"))
                + (text(current, "focus").isEmpty() ? "" : " · 重点：" + text(current, "focus")),
            14,
            a.MUTED));
    String err = text(current, "error");
    if (!err.isEmpty()) a.add(page, a.text(err, 14, a.ACCENT));
    if (grade != null) gradeCard(page);
    JSONArray questions = StudyKit.arr(current, "questions");
    for (int i = 0; i < questions.length(); i++) {
      JSONObject q = questions.optJSONObject(i);
      if (q != null) questionCard(page, q);
    }
    if (questions.length() == 0 && !busy)
      a.add(page, a.text("这套练习还没有题目，可能仍在生成中，稍后刷新。", 16, a.MUTED));
    CheckBox write = new CheckBox(a);
    write.setText("把错题写入错题本");
    write.setTextColor(a.TEXT);
    write.setChecked(addToMistakes);
    write.setOnCheckedChangeListener((b, on) -> addToMistakes = on);
    a.add(page, write);
    LinearLayout submit = new LinearLayout(a);
    submit.addView(small("交卷判分", this::gradeSet), new LinearLayout.LayoutParams(0, a.dp(42), 1));
    submit.addView(
        small("清空作答", () -> {
          answers.clear();
          marks.clear();
          grade = null;
          redraw();
        }),
        new LinearLayout.LayoutParams(0, a.dp(42), 1));
    a.add(page, submit);
    LinearLayout exports = new LinearLayout(a);
    exports.addView(
        small("纸质卷 PDF", () -> exportPdf(false)), new LinearLayout.LayoutParams(0, a.dp(42), 1));
    exports.addView(
        small("答案卷 PDF", () -> exportPdf(true)), new LinearLayout.LayoutParams(0, a.dp(42), 1));
    a.add(page, exports);
    LinearLayout mdRow = new LinearLayout(a);
    mdRow.addView(
        small("题目 Markdown", () -> exportMarkdown(false)), new LinearLayout.LayoutParams(0, a.dp(42), 1));
    mdRow.addView(
        small("答案 Markdown", () -> exportMarkdown(true)), new LinearLayout.LayoutParams(0, a.dp(42), 1));
    a.add(page, mdRow);
    a.add(
        page,
        a.button(
            "📝 记笔记",
            () ->
                StudyKit.note(
                    a, null, "practice", current.optString("id"), current.optString("title", "练习"), () -> load())));
    noteSection(page);
    a.add(page, a.button("🗑 删除这套练习", () -> deleteSet(current.optString("id"))));
  }

  void gradeCard(LinearLayout page) {
    a.add(page, a.text("判分结果", 18, a.ACCENT));
    a.add(
        page,
        a.text(
            "得分 "
                + grade.optInt("score")
                + " 分 · 答对 "
                + grade.optInt("correct")
                + " / 共 "
                + grade.optInt("total")
                + " · 已答 "
                + grade.optInt("answered"),
            17,
            a.TEXT));
    if (grade.optInt("addedMistakes") > 0)
      a.add(page, a.text("已写入错题本 " + grade.optInt("addedMistakes") + " 条", 15, a.ACCENT));
    JSONArray pending = StudyKit.arr(grade, "pending");
    if (pending.length() > 0)
      a.add(page, a.text("待批改 " + pending.length() + " 题：勾选自评后再次交卷", 14, a.MUTED));
  }

  void questionCard(LinearLayout page, JSONObject q) {
    final String id = q.optString("id"), type = q.optString("type");
    int idx = q.optInt("idx", 1);
    String mine = answers.get(id);
    if (mine == null) mine = "";
    LinearLayout card = a.column();
    card.setBackground(a.shape(a.CARD));
    card.setPadding(a.dp(14), a.dp(10), a.dp(14), a.dp(10));
    a.add(card, a.text("第 " + idx + " 题 · " + StudyKit.typeLabel(type) + " · 难度 " + q.optInt("difficulty"), 14, a.ACCENT));
    TextView stem = a.text(q.optString("stem"), 17, a.TEXT);
    stem.setTextIsSelectable(true);
    a.add(card, stem);
    JSONArray options = StudyKit.arr(q, "options");
    boolean graded = q.optInt("isCorrect", -1) >= 0;
    if ((("choice".equals(type) || "multi".equals(type)) && options.length() > 0)) {
      boolean multi = "multi".equals(type);
      final ArrayList<String> order = new ArrayList<>();
      for (int k = 0; k < options.length(); k++) order.add(StudyKit.option(k, options.optString(k)));
      final ArrayList<String> chosen = new ArrayList<>(Arrays.asList(mine.split("、")));
      for (int i = 0; i < options.length(); i++) {
        final String label = StudyKit.option(i, options.optString(i));
        if (multi) {
          final CheckBox box = new CheckBox(a);
          box.setText(label);
          box.setTextColor(a.TEXT);
          box.setChecked(chosen.contains(label));
          box.setOnCheckedChangeListener(
              (b, on) -> {
                if (on && !chosen.contains(label)) chosen.add(label);
                else if (!on) chosen.remove(label);
                // 统一按选项顺序回写，勾选顺序不同也不会产生两种答案串
                ArrayList<String> next =
                    on ? addLabel(chosen, label, order) : removeLabel(chosen, label, order);
                answers.put(id, TextUtils.join("、", next));
              });
          if (graded) box.setEnabled(false);
          a.add(card, box);
        } else {
          Button b =
              a.button(
                  (label.equals(mine) ? "✓ " : "") + label,
                  () -> {
                    answers.put(id, label);
                    redraw();
                  });
          b.setTextSize(15);
          if (label.equals(mine)) b.setTextColor(a.ACCENT);
          if (graded && isRight(q, options, label)) b.setTextColor(Color.rgb(120, 220, 160));
          a.add(card, b);
        }
      }
    } else if ("judge".equals(type) && options.length() == 0) {
      LinearLayout row = new LinearLayout(a);
      String[] words = {"对", "错"};
      for (final String word : words)
        row.addView(
            small(word, () -> {
              answers.put(id, word);
              redraw();
            }),
            new LinearLayout.LayoutParams(0, a.dp(40), 1));
      a.add(card, row);
      if (!mine.isEmpty()) a.add(card, a.text("已选 " + mine, 14, a.MUTED));
    } else {
      final EditText field = a.input("short".equals(type) ? "写下思路，交卷后自评" : "填写答案", "short".equals(type));
      field.setText(mine);
      if (!"short".equals(type)) field.setSingleLine(true);
      a.watch(field, v -> answers.put(id, v));
      if ("short".equals(type)) field.setMinLines(4);
      a.add(card, field);
    }
    if (graded) {
      a.add(card, a.text("你的作答 " + (text(q, "answered").isEmpty() ? "未答" : text(q, "answered")), 15, q.optInt("isCorrect") == 1 ? Color.rgb(120, 220, 160) : a.ACCENT));
      a.add(card, a.text("正确答案 " + first(text(q, "answer"), 200), 15, a.TEXT));
      showIf(card, "解析", text(q, "analysis"));
      showIf(card, "知识点", text(q, "knowledge"));
    }
    if ("short".equals(type)) {
      Boolean mark = marks.get(id);
      LinearLayout row = new LinearLayout(a);
      row.addView(
          small(mark != null && mark ? "✓ 已掌握" : "自评已掌握", () -> {
            marks.put(id, Boolean.TRUE);
            redraw();
          }),
          new LinearLayout.LayoutParams(0, a.dp(38), 1));
      row.addView(
          small(mark != null && !mark ? "✓ 待加强" : "自评待加强", () -> {
            marks.put(id, Boolean.FALSE);
            redraw();
          }),
          new LinearLayout.LayoutParams(0, a.dp(38), 1));
      a.add(card, row);
    }
    if (q.optInt("isCorrect") == 0 && q.optInt("mistakeId") == 0)
      a.add(
          card,
          small("移入错题本", () ->
              job(
                  () -> a.api.request("/api/practice/questions/" + StudyKit.enc(id) + "/to-mistake", "POST", new JSONObject()),
                  v -> a.banner.setText("已写入错题本"))));
    a.add(page, card);
  }

  ArrayList<String> addLabel(ArrayList<String> current, String label, ArrayList<String> order) {
    ArrayList<String> out = new ArrayList<>();
    for (String value : order)
      if (value.equals(label) || current.contains(value)) out.add(value);
    return out;
  }

  ArrayList<String> removeLabel(ArrayList<String> current, String label, ArrayList<String> order) {
    ArrayList<String> out = new ArrayList<>();
    for (String value : current) if (!value.equals(label)) out.add(value);
    return out;
  }

  boolean isRight(JSONObject q, JSONArray options, String label) {
    String expected = text(q, "answer");
    if (expected.isEmpty() || q.optInt("isCorrect") != 1) return false;
    return label.equals(text(q, "answered"));
  }

  void gradeSet() {
    if (set == null) return;
    JSONArray rows = new JSONArray();
    for (Map.Entry<String, String> entry : answers.entrySet())
      if (entry.getValue() != null && !entry.getValue().trim().isEmpty())
        rows.put(StudyKit.json("questionId", entry.getKey(), "answer", entry.getValue()));
    if (rows.length() == 0) {
      a.banner.setText("还没有作答任何题目");
      return;
    }
    JSONArray manual = new JSONArray();
    for (Map.Entry<String, Boolean> entry : marks.entrySet())
      manual.put(StudyKit.json("questionId", entry.getKey(), "correct", entry.getValue()));
    final JSONObject body =
        StudyKit.json("answers", rows, "manual", manual, "addToMistakes", addToMistakes);
    final String id = set.optString("id");
    a.banner.setText("正在判分…");
    job(
        () -> a.api.request("/api/practice/sets/" + StudyKit.enc(id) + "/grade", "POST", body),
        v -> {
          grade = v;
          quiet(
              () -> a.api.request("/api/practice/sets/" + StudyKit.enc(id)),
              r -> {
                set = StudyKit.obj(r, "set");
                linkedNotes = StudyKit.arr(r, "notes");
                redraw();
              });
        });
  }

  void exportPdf(boolean withAnswers) {
    if (set == null) return;
    final String id = set.optString("id");
    a.banner.setText("正在生成 PDF…");
    job(
        () ->
            a.api.request(
                "/api/practice/sets/" + StudyKit.enc(id) + "/pdf",
                "POST",
                StudyKit.json("withAnswers", withAnswers)),
        v -> {
          String exportId = v.optString("url");
          if (exportId.isEmpty()) {
            a.banner.setText("导出失败，请重试");
            return;
          }
          // 服务端只回导出 id，真正的文件在 /api/exports/<id>
          a.download("/api/exports/" + exportId);
        });
  }

  /** Markdown 直接是文本响应，交给通用下载器存成 document.md 再分享。 */
  void exportMarkdown(boolean withAnswers) {
    if (set == null) return;
    a.download(
        "/api/practice/sets/" + StudyKit.enc(set.optString("id")) + "/markdown?answers=" + (withAnswers ? 1 : 0),
        "md");
  }

  /* ---------------------------------------------------------- 知识拓展 */

  void extensionPage(LinearLayout page) {
    a.add(page, a.text("知识拓展", 22, a.TEXT));
    a.add(page, a.text("联网搜索竞赛题、拓展阅读与实验探究，再整理成可读条目与笔记。", 14, a.MUTED));
    ArrayList<String> chips = new ArrayList<>();
    chips.add("全部模块");
    for (int i = 0; i < extModules.length(); i++) {
      JSONObject row = extModules.optJSONObject(i);
      if (row != null) chips.add(row.optString("name") + " · " + row.optInt("count"));
    }
    a.add(
        page,
        StudyKit.chips(
            a,
            chips.toArray(new String[0]),
            extModule.isEmpty() ? "全部模块" : extModule + " ·",
            value -> {
              extModule = value.startsWith("全部") ? "" : value.split(" · ")[0];
              go(6);
            }));
    ArrayList<String> stages = new ArrayList<>();
    stages.add("全部学段");
    for (int i = 0; i < extStages.length(); i++) stages.add(extStages.optString(i));
    a.add(
        page,
        StudyKit.chips(
            a,
            stages.toArray(new String[0]),
            extStage.isEmpty() ? "全部学段" : extStage,
            value -> {
              extStage = value.startsWith("全部") ? "" : value;
              go(6);
            }));
    a.add(page, a.button("🌐 生成拓展内容", this::extensionForm));
    if (items.length() == 0 && !busy) a.add(page, a.text("还没有拓展条目，点上方按钮联网生成。", 16, a.MUTED));
    for (int i = 0; i < items.length(); i++) {
      final JSONObject row = items.optJSONObject(i);
      if (row == null) continue;
      LinearLayout card = a.column();
      card.setBackground(a.shape(a.CARD));
      card.setPadding(a.dp(14), a.dp(10), a.dp(14), a.dp(10));
      a.add(card, noPadding(a.text(row.optString("title", "拓展条目"), 17, a.TEXT)));
      a.add(card, a.text(first(row.optString("summary"), 90), 14, a.MUTED));
      a.add(
          card,
          a.text(
              row.optString("module")
                  + (text(row, "stage").isEmpty() ? "" : " · " + row.optString("stage"))
                  + " · 来源 "
                  + StudyKit.arr(row, "sources").length()
                  + " 个 · 难度 "
                  + row.optInt("difficulty"),
              13,
              a.MUTED));
      String err = text(row, "error");
      if (!err.isEmpty()) a.add(card, a.text(err, 13, a.ACCENT));
      LinearLayout actions = new LinearLayout(a);
      actions.addView(
          small("打开", () -> {
            extensionId = row.optString("id");
            go(7);
          }),
          new LinearLayout.LayoutParams(0, a.dp(38), 1));
      actions.addView(
          small("删除", () ->
              job(
                  () -> a.api.request("/api/extensions/" + StudyKit.enc(row.optString("id")), "DELETE", null),
                  v -> {})),
          new LinearLayout.LayoutParams(0, a.dp(38), 1));
      card.addView(actions);
      a.add(page, card);
    }
  }

  void extensionForm() {
    final String[] module = {extOptions.length() > 0 ? extOptions.optString(0) : "奥数"};
    final String[] stage = {extStages.length() > 0 ? extStages.optString(0) : "小学"};
    if (!extModule.isEmpty()) module[0] = extModule;
    if (!extStage.isEmpty()) stage[0] = extStage;
    final EditText topic = a.input("主题（可选），如 鸡兔同笼", false);
    final int[] count = {extCount};
    Button pickModule = a.button("模块 · " + module[0], () -> {});
    Button pickStage = a.button("学段 · " + stage[0], () -> {});
    Button pickCount = a.button("条数 · " + count[0], () -> {});
    final CheckBox notes = new CheckBox(a);
    notes.setText("同步生成笔记");
    notes.setTextColor(a.TEXT);
    notes.setChecked(extNotes);
    notes.setOnCheckedChangeListener((b, on) -> extNotes = on);
    LinearLayout form = a.column();
    a.add(form, pickModule);
    a.add(form, pickStage);
    a.add(form, topic);
    a.add(form, pickCount);
    a.add(form, notes);
    a.add(form, a.text("会先联网搜索，再由模型整理，通常需要 1 到 2 分钟。", 13, a.MUTED));
    ScrollView box = new ScrollView(a);
    box.addView(form);
    AlertDialog dialog =
        new AlertDialog.Builder(a)
            .setTitle("生成知识拓展")
            .setView(box)
            .setNegativeButton("取消", null)
            .setPositiveButton("开始生成", null)
            .create();
    pickModule.setOnClickListener(
        v ->
            new AlertDialog.Builder(a)
                .setTitle("拓展模块")
                .setItems(StudyKit.list(extOptions).toArray(new String[0]), (d, w) -> {
                  module[0] = extOptions.optString(w);
                  pickModule.setText("模块 · " + module[0]);
                })
                .show());
    pickStage.setOnClickListener(
        v ->
            new AlertDialog.Builder(a)
                .setTitle("学段")
                .setItems(StudyKit.list(extStages).toArray(new String[0]), (d, w) -> {
                  stage[0] = extStages.optString(w);
                  pickStage.setText("学段 · " + stage[0]);
                })
                .show());
    pickCount.setOnClickListener(
        v ->
            new AlertDialog.Builder(a)
                .setTitle("条数")
                .setItems(
                    new String[] {"1 条", "2 条", "3 条", "4 条", "5 条", "6 条"},
                    (d, w) -> {
                      count[0] = w + 1;
                      pickCount.setText("条数 · " + count[0]);
                    })
                .show());
    dialog.setOnShowListener(
        d ->
            dialog
                .getButton(AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener(
                    v -> {
                      extModule = module[0];
                      extStage = stage[0];
                      extCount = count[0];
                      final String subject = topic.getText().toString().trim();
                      final JSONObject body =
                          StudyKit.json("module", module[0], "stage", stage[0], "count", count[0], "createNotes", extNotes);
                      opt(body, "topic", subject.length() > 100 ? subject.substring(0, 100) : subject);
                      dialog.dismiss();
                      a.banner.setText("正在联网搜索并生成拓展内容…");
                      quiet(
                          () -> a.api.request("/api/extensions/generate", "POST", body),
                          r -> {
                            int made = StudyKit.arr(r, "items").length(),
                                sources = StudyKit.arr(r, "searched").length();
                            a.banner.setText("已生成 " + made + " 条 · 联网来源 " + sources + " 个");
                            go(6);
                          });
                    }));
    dialog.show();
  }

  void extensionDetail(LinearLayout page) {
    if (extension == null) {
      a.add(page, a.text(busy ? "正在读取拓展内容…" : "没有这条拓展内容。", 16, a.MUTED));
      return;
    }
    final JSONObject row = extension;
    a.add(page, a.text(row.optString("title", "拓展条目"), 22, a.TEXT));
    a.add(
        page,
        a.text(
            text(row, "module")
                + (text(row, "stage").isEmpty() ? "" : " · " + text(row, "stage"))
                + " · 难度 "
                + row.optInt("difficulty")
                + (text(row, "kbName").isEmpty() ? "" : " · " + text(row, "kbName")),
            14,
            a.MUTED));
    showIf(page, "摘要", text(row, "summary"));
    showIf(page, "正文", text(row, "content"));
    showIf(page, "标签", StudyKit.join(StudyKit.arr(row, "tags"), "、"));
    JSONArray sources = StudyKit.arr(row, "sources");
    if (sources.length() > 0) {
      a.add(page, a.text("联网来源 " + sources.length() + " 个", 16, a.ACCENT));
      for (int i = 0; i < sources.length(); i++) {
        final JSONObject source = sources.optJSONObject(i);
        if (source == null) continue;
        a.add(page, a.text(first(source.optString("title"), 80), 15, a.TEXT));
        a.add(page, a.text(first(source.optString("snippet"), 120), 13, a.MUTED));
        a.add(page, small("打开链接", () -> a.openExternal(source.optString("url"))));
      }
    }
    final String id = row.optString("id");
    a.add(page, a.button("🎞 生成讲解视频", () -> explainExtension(id, first(row.optString("title"), 40))));
    a.add(page, a.button("📝 记笔记", () -> StudyKit.note(a, null, "extension", id, first(row.optString("title"), 30), () -> load())));
    noteSection(page);
    a.add(
        page,
        a.button(
            "🗑 删除这条拓展",
            () ->
                job(
                    () -> a.api.request("/api/extensions/" + StudyKit.enc(id), "DELETE", null),
                    v -> {
                      view = 6;
                      extensionId = "";
                    }))
    );
  }

  /* -------------------------------------------------------------- 笔记 */

  void noteList(LinearLayout page) {
    a.add(page, a.text("笔记", 22, a.TEXT));
    a.add(
        page,
        StudyKit.chips(
            a,
            StudyKit.chipLabels(a, noteCategories, "全部分类"),
            noteCategory.isEmpty() ? "全部分类" : noteCategory,
            value -> {
              noteCategory = value.startsWith("全部") ? "" : value.split(" · ")[0];
              go(8);
            }));
    LinearLayout actions = new LinearLayout(a);
    actions.addView(small("＋ 新建笔记", () -> StudyKit.note(a, null, "", "", "", () -> load())), new LinearLayout.LayoutParams(0, a.dp(40), 1));
    actions.addView(
        small(noteStarred ? "★ 只看收藏" : "全部笔记", () -> {
          noteStarred = !noteStarred;
          go(8);
        }),
        new LinearLayout.LayoutParams(0, a.dp(40), 1));
    actions.addView(
        small("搜索", () ->
            StudyKit.ask(
                a,
                "搜索笔记",
                "关键词，最多 60 字",
                value -> {
                  noteQuery = value.length() > 60 ? value.substring(0, 60) : value;
                  go(8);
                })),
        new LinearLayout.LayoutParams(0, a.dp(40), 1));
    a.add(page, actions);
    if (!noteQuery.isEmpty()) a.add(page, a.text("搜索：" + noteQuery, 14, a.MUTED));
    if (items.length() == 0 && !busy) a.add(page, a.text("还没有笔记，可以从错题、练习、拓展或视频里记一条。", 16, a.MUTED));
    for (int i = 0; i < items.length(); i++) {
      final JSONObject note = items.optJSONObject(i);
      if (note == null) continue;
      LinearLayout card = a.column();
      card.setBackground(a.shape(a.CARD));
      card.setPadding(a.dp(14), a.dp(10), a.dp(14), a.dp(10));
      a.add(
          card,
          noPadding(
              a.text(
                  (note.optBoolean("starred") ? "★ " : "") + text(note, "title"),
                  17,
                  a.TEXT)));
      a.add(card, a.text(first(text(note, "content"), 90), 14, a.MUTED));
      a.add(
          card,
          a.text(
              (text(note, "category").isEmpty() ? "未分类" : text(note, "category"))
                  + (text(note, "source").isEmpty() ? "" : " · " + text(note, "source"))
                  + " · 关联 "
                  + StudyKit.arr(note, "links").length()
                  + " 项",
              13,
              a.MUTED));
      LinearLayout row = new LinearLayout(a);
      row.addView(small("查看", () -> StudyKit.viewer(a, note, () -> load())), new LinearLayout.LayoutParams(0, a.dp(38), 1));
      row.addView(small("编辑", () -> StudyKit.note(a, note, "", "", "", () -> load())), new LinearLayout.LayoutParams(0, a.dp(38), 1));
      row.addView(
          small(note.optBoolean("starred") ? "取消收藏" : "收藏", () -> toggleStar(note)),
          new LinearLayout.LayoutParams(0, a.dp(38), 1));
      card.addView(row);
      a.add(page, card);
    }
  }

  /** 收藏只在服务器确认后才翻牌，然后用当前筛选条件重新拉一次列表。 */
  void toggleStar(JSONObject note) {
    final boolean next = !note.optBoolean("starred");
    final String label = first(text(note, "title"), 14);
    quiet(
        () -> StudyKit.patchSafe(a, note, StudyKit.json("starred", next)),
        v -> {
          a.banner.setText(next ? "已收藏「" + label + "」" : "已取消收藏「" + label + "」");
          load();
        });
  }

  /* -------------------------------------------------------- 视频侧动作 */

  void explain(String mistakeId) {
    if (mistakeId == null || mistakeId.isEmpty()) return;
    job(
        () ->
            a.api.request(
                "/api/videos/explain", "POST", StudyKit.json("mistakeId", mistakeId)),
        v -> a.banner.setText("已加入生成队列，可在「视频」页查看进度"));
  }

  void explainExtension(String id, String label) {
    if (id == null || id.isEmpty()) return;
    job(
        () -> a.api.request("/api/videos/explain", "POST", StudyKit.json("extensionId", id)),
        v -> a.banner.setText("已加入生成队列：讲解「" + label + "」"));
  }

  String text(JSONObject row, String key) {
    return StudyKit.text(row, key);
  }
}
