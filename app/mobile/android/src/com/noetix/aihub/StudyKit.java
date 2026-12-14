package com.noetix.aihub;

import android.app.*;
import android.net.Uri;
import android.widget.*;
import java.net.URLEncoder;
import java.util.*;
import org.json.*;

/** Shared pieces of the study screens: option letters, filter chips, the note workflow. */
final class StudyKit {
  static final String[] LETTERS = {"A", "B", "C", "D", "E", "F", "G", "H", "I", "J"};

  static String letter(int index) {
    return index < LETTERS.length ? LETTERS[index] : String.valueOf(index + 1);
  }

  static String option(int index, String value) {
    return letter(index) + ". " + (value == null ? "" : value);
  }

  static String time(int millis) {
    int seconds = Math.max(0, millis / 1000);
    return (seconds / 60) + ":" + String.format(Locale.ROOT, "%02d", seconds % 60);
  }

  static String enc(String value) {
    try {
      return URLEncoder.encode(value == null ? "" : value, "UTF-8").replace("+", "%20");
    } catch (Exception e) {
      return "";
    }
  }

  static String text(JSONObject row, String key) {
    return row == null || row.isNull(key) ? "" : row.optString(key);
  }

  static JSONArray arr(JSONObject row, String key) {
    JSONArray values = row == null ? null : row.optJSONArray(key);
    return values == null ? new JSONArray() : values;
  }

  static JSONObject obj(JSONObject row, String key) {
    return row == null ? null : row.optJSONObject(key);
  }

  static JSONObject at(JSONArray rows, int index) {
    return rows == null || index < 0 || index >= rows.length() ? null : rows.optJSONObject(index);
  }

  static String join(JSONArray values, String sep) {
    StringBuilder out = new StringBuilder();
    if (values == null) return "";
    for (int i = 0; i < values.length(); i++) {
      if (i > 0) out.append(sep);
      out.append(values.optString(i));
    }
    return out.toString();
  }

  /** 按服务端字段上限硬截断（不带省略号），避免 422。 */
  static String cut(String value, int limit) {
    if (value == null) return "";
    String flat = value.trim();
    return flat.length() <= limit ? flat : flat.substring(0, limit);
  }

  /** String array rows (拓展模块、学段) turned into AlertDialog items. */
  static ArrayList<String> list(JSONArray values) {
    ArrayList<String> out = new ArrayList<>();
    if (values == null) return out;
    for (int i = 0; i < values.length(); i++) {
      String value = values.optString(i);
      if (!value.isEmpty()) out.add(value);
    }
    return out;
  }

  static String[] splitTags(String raw) {
    return raw == null ? new String[0] : raw.split("[,，、\\s]+");
  }

  static String typeLabel(String type) {
    if ("choice".equals(type)) return "单选";
    if ("multi".equals(type)) return "多选";
    if ("fill".equals(type)) return "填空";
    if ("judge".equals(type)) return "判断";
    if ("short".equals(type)) return "简答";
    return type == null || type.isEmpty() ? "题目" : type;
  }

  static JSONObject json(Object... pairs) {
    JSONObject out = new JSONObject();
    try {
      for (int i = 0; i + 1 < pairs.length; i += 2) out.put(pairs[i].toString(), pairs[i + 1]);
    } catch (Exception ex) {
      throw new IllegalArgumentException(ex);
    }
    return out;
  }

  /** A scrolling row of small filter buttons; the active one is tinted. */
  static HorizontalScrollView chips(
      MainActivity a, String[] values, String current, java.util.function.Consumer<String> pick) {
    LinearLayout row = new LinearLayout(a);
    for (final String value : values) {
      Button b =
          a.button(
              value,
              () -> {
                a.hideKeyboard();
                pick.accept(value);
              });
      b.setTextSize(12);
      b.setMinWidth(0);
      b.setMinimumWidth(0);
      b.setPadding(a.dp(10), 0, a.dp(10), 0);
      if (value.equals(current)) b.setTextColor(a.ACCENT);
      LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-2, a.dp(34));
      p.setMargins(a.dp(3), 0, a.dp(3), 0);
      row.addView(b, p);
    }
    HorizontalScrollView bar = new HorizontalScrollView(a);
    bar.setHorizontalScrollBarEnabled(false);
    bar.addView(row);
    return bar;
  }

  /** Chip labels built from [{name,count}] rows, keeping the counts visible. */
  static String[] chipLabels(MainActivity a, JSONArray rows, String all) {
    ArrayList<String> out = new ArrayList<>();
    out.add(all);
    if (rows != null)
      for (int i = 0; i < rows.length(); i++) {
        JSONObject row = rows.optJSONObject(i);
        if (row == null) continue;
        String name = row.optString("name");
        if (!name.isEmpty()) out.add(name + " · " + row.optInt("count"));
      }
    return out.toArray(new String[0]);
  }

  interface Kbs {
    void accept(ArrayList<String> ids, ArrayList<String> names);
  }

  /** Knowledge-base multi-select, capped to keep the server-side prompt sane. */
  static void pickKbs(MainActivity a, String title, final int max, final Kbs done) {
    a.hideKeyboard();
    a.request(
        () -> a.api.request("/api/knowledge-bases"),
        v -> {
          JSONArray rows = arr(v, "items");
          if (rows.length() == 0) {
            a.banner.setText("请先在知识库页面新建资料库");
            return;
          }
          String[] labels = new String[rows.length()];
          final boolean[] checked = new boolean[rows.length()];
          for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            labels[i] = row == null ? "未命名知识库" : row.optString("name", "未命名知识库");
          }
          new AlertDialog.Builder(a)
              .setTitle(title)
              .setMultiChoiceItems(labels, checked, (d, i, on) -> checked[i] = on)
              .setPositiveButton(
                  "应用",
                  (d, w) -> {
                    ArrayList<String> ids = new ArrayList<>();
                    ArrayList<String> names = new ArrayList<>();
                    for (int i = 0; i < checked.length && ids.size() < max; i++) {
                      if (!checked[i]) continue;
                      JSONObject row = rows.optJSONObject(i);
                      if (row == null) continue;
                      ids.add(row.optString("id"));
                      names.add(labels[i]);
                    }
                    if (ids.isEmpty()) {
                      a.banner.setText("请至少选择一个知识库");
                      return;
                    }
                    if (checked.length > max) a.banner.setText("最多选择 " + max + " 个知识库");
                    done.accept(ids, names);
                  })
              .setNegativeButton("取消", null)
              .show();
        });
  }

  interface Enter {
    void accept(String value);
  }

  /** Labelled single-line input in a dialog, mirroring MainActivity.prompt. */
  static void ask(MainActivity a, String title, String hint, Enter action) {
    EditText e = a.input(hint, false);
    new AlertDialog.Builder(a)
        .setTitle(title)
        .setView(e)
        .setPositiveButton(
            "保存",
            (d, w) -> {
              String value = e.getText().toString().trim();
              if (value.isEmpty()) {
                a.banner.setText("请填写内容");
                return;
              }
              action.accept(value);
            })
        .setNegativeButton("取消", null)
        .show();
  }

  /** Category picker for notes, including editing the saved category list. */
  static void pickCategory(MainActivity a, String[] holder, final Button trigger) {
    a.request(
        () -> a.api.request("/api/notes/categories"),
        v -> {
          JSONArray rows = arr(v, "items"), saved = arr(v, "saved");
          final ArrayList<String> names = new ArrayList<>();
          for (int i = 0; i < rows.length(); i++) {
            String name = rows.getJSONObject(i).optString("name");
            if (!name.isEmpty() && !names.contains(name)) names.add(name);
          }
          for (int i = 0; i < saved.length(); i++) {
            String name = saved.optString(i);
            if (!name.isEmpty() && !names.contains(name)) names.add(name);
          }
          String[] labels = new String[names.size() + 3];
          labels[0] = "未分类";
          for (int i = 0; i < names.size(); i++) labels[i + 1] = names.get(i);
          labels[names.size() + 1] = "＋ 新增分类";
          labels[names.size() + 2] = "🗑 删除分类";
          new AlertDialog.Builder(a)
              .setTitle("笔记分类")
              .setItems(
                  labels,
                  (d, which) -> {
                    if (which == 0) {
                      holder[0] = "";
                      trigger.setText("分类 · 未分类");
                    } else if (which == names.size() + 1) addCategory(a, names, holder, trigger);
                    else if (which == names.size() + 2) removeCategory(a, names);
                    else {
                      holder[0] = names.get(which - 1);
                      trigger.setText("分类 · " + holder[0]);
                    }
                  })
              .show();
        });
  }

  static void addCategory(MainActivity a, ArrayList<String> names, String[] holder, Button trigger) {
    ask(
        a,
        "新增分类",
        "分类名，最多 20 字",
        value -> {
          if (value.length() > 20) {
            a.banner.setText("分类名最多 20 字");
            return;
          }
          final ArrayList<String> next = new ArrayList<>(names);
          if (!next.contains(value)) next.add(value);
          a.request(
              () ->
                  a.api.request(
                      "/api/notes/categories", "PUT", StudyKit.json("items", new JSONArray(next))),
              r -> {
                holder[0] = value;
                trigger.setText("分类 · " + value);
                a.banner.setText("已添加分类「" + value + "」");
              });
        });
  }

  static void removeCategory(MainActivity a, ArrayList<String> names) {
    if (names.isEmpty()) {
      a.banner.setText("还没有可删除的分类");
      return;
    }
    String[] all = names.toArray(new String[0]);
    new AlertDialog.Builder(a)
        .setTitle("删除分类")
        .setItems(
            all,
            (e, index) ->
                a.request(
                    () ->
                        a.api.request("/api/notes/categories/" + enc(all[index]), "DELETE", null),
                    r -> a.banner.setText("分类「" + all[index] + "」已删除")))
        .show();
  }

  /**
   * Create or edit a note, optionally linked to a mistake / practice / extension / video. Where the
   * device transport rejects PATCH the note is rewritten as a fresh record so editing never
   * dead-ends.
   */
  static void note(
      MainActivity a,
      final JSONObject existing,
      final String targetType,
      final String targetId,
      final String label,
      final Runnable done) {
    a.hideKeyboard();
    final String[] category = {existing == null ? "" : text(existing, "category")};
    final boolean[] starred = {existing != null && existing.optBoolean("starred")};
    final EditText title = a.input("笔记标题，最多 120 字", false);
    final EditText content = a.input("笔记内容", true);
    final EditText tags = a.input("标签，用逗号分隔", false);
    content.setMinLines(6);
    content.setGravity(android.view.Gravity.TOP);
    if (existing != null) {
      title.setText(text(existing, "title"));
      content.setText(text(existing, "content"));
      tags.setText(join(arr(existing, "tags"), ","));
    }
    final Button[] trigger = new Button[1];
    trigger[0] =
        a.button(
            "分类 · " + (category[0].isEmpty() ? "未分类" : category[0]),
            () -> pickCategory(a, category, trigger[0]));
    final CheckBox favorite = new CheckBox(a);
    favorite.setText("收藏这条笔记");
    favorite.setTextColor(a.TEXT);
    favorite.setChecked(starred[0]);
    favorite.setOnCheckedChangeListener((b, on) -> starred[0] = on);
    LinearLayout form = a.column();
    a.add(form, title);
    a.add(form, trigger[0]);
    a.add(form, tags);
    a.add(form, content);
    a.add(form, favorite);
    ScrollView box = new ScrollView(a);
    box.addView(form);
    AlertDialog dialog =
        new AlertDialog.Builder(a)
            .setTitle(existing == null ? "新建笔记" : "编辑笔记")
            .setView(box)
            .setPositiveButton("保存", null)
            .setNegativeButton("取消", null)
            .setNeutralButton(existing == null ? "关闭" : "删除笔记", null)
            .create();
    dialog.setOnShowListener(
        d -> {
          dialog
              .getButton(AlertDialog.BUTTON_POSITIVE)
              .setOnClickListener(
                  v -> {
                    String name = title.getText().toString().trim();
                    if (name.isEmpty() || name.length() > 120) {
                      title.setError("标题需要 1 至 120 字");
                      return;
                    }
                    if (content.getText().length() > 20000) {
                      content.setError("笔记内容最多 2 万字");
                      return;
                    }
                    ArrayList<String> words = new ArrayList<>();
                    for (String word : splitTags(tags.getText().toString()))
                      if (!word.isEmpty() && word.length() <= 20 && words.size() < 12) words.add(word);
                    final JSONObject body =
                        json(
                            "title",
                            name,
                            "content",
                            content.getText().toString(),
                            "category",
                            category[0],
                            "tags",
                            new JSONArray(words),
                            "starred",
                            starred[0],
                            "links",
                            targetLinks(existing, targetType, targetId, label));
                    dialog.dismiss();
                    if (existing == null)
                      a.request(
                          () -> a.api.request("/api/notes", "POST", body),
                          r -> {
                            a.banner.setText("笔记已保存");
                            if (done != null) done.run();
                          });
                    else saveEdit(a, existing, body, done);
                  });
          dialog
              .getButton(AlertDialog.BUTTON_NEUTRAL)
              .setOnClickListener(
                  v -> {
                    dialog.dismiss();
                    if (existing == null) return;
                    a.request(
                        () ->
                            a.api.request("/api/notes/" + existing.optString("id"), "DELETE", null),
                        r -> {
                          a.banner.setText("笔记已删除");
                          if (done != null) done.run();
                        });
                  });
        });
    dialog.show();
  }

  static JSONArray targetLinks(
      JSONObject existing, String targetType, String targetId, String label) {
    JSONArray out = existing == null ? new JSONArray() : arr(existing, "links");
    if (targetType == null || targetType.isEmpty() || targetId == null || targetId.isEmpty())
      return out;
    for (int i = 0; i < out.length(); i++) {
      JSONObject row = out.optJSONObject(i);
      if (row != null
          && targetId.equals(row.optString("targetId"))
          && targetType.equals(row.optString("targetType"))) return out;
    }
    out.put(
        json(
            "targetType",
            targetType,
            "targetId",
            targetId,
            "label",
            label == null ? "" : label));
    return out;
  }

  static void saveEdit(
      MainActivity a, JSONObject existing, final JSONObject body, final Runnable done) {
    final String id = existing.optString("id");
    a.request(
        () -> {
          try {
            return a.api.request("/api/notes/" + id, "PATCH", body);
          } catch (java.net.ProtocolException unsupported) {
            JSONObject created = a.api.request("/api/notes", "POST", body);
            try {
              a.api.request("/api/notes/" + id, "DELETE", null);
            } catch (Exception ignored) {
            }
            return created;
          }
        },
        r -> {
          a.banner.setText("笔记已保存");
          if (done != null) done.run();
        });
  }

  /**
   * 收藏、改分类这类局部改动：优先 PATCH 单个字段，设备传输层拒绝 PATCH 时退化为「整条重建 +
   * 删除旧记录」，保证按钮不会白点。返回服务器最新的那条笔记。
   */
  static JSONObject patchSafe(MainActivity a, JSONObject existing, JSONObject patch)
      throws Exception {
    final String id = existing.optString("id");
    try {
      return a.api.request("/api/notes/" + enc(id), "PATCH", patch);
    } catch (java.net.ProtocolException unsupported) {
      JSONObject body =
          json(
              "title", text(existing, "title"),
              "content", text(existing, "content"),
              "category", text(existing, "category"),
              "tags", arr(existing, "tags"),
              "links", arr(existing, "links"),
              "starred", existing.optBoolean("starred"));
      String source = text(existing, "source");
      if (!source.isEmpty()) body.put("source", source);
      String kbId = text(existing, "kbId");
      if (!kbId.isEmpty()) body.put("kbId", kbId);
      for (Iterator<String> it = patch.keys(); it.hasNext(); ) {
        String key = it.next();
        body.put(key, patch.opt(key));
      }
      JSONObject created = a.api.request("/api/notes", "POST", body);
      try {
        a.api.request("/api/notes/" + enc(id), "DELETE", null);
      } catch (Exception ignored) {
      }
      return created;
    }
  }

  static String targetLabel(String type) {
    if ("mistake".equals(type)) return "错题";
    if ("practice".equals(type)) return "练习";
    if ("question".equals(type)) return "题目";
    if ("video".equals(type)) return "视频";
    if ("extension".equals(type)) return "拓展";
    if ("document".equals(type)) return "文档";
    return "知识库";
  }

  /** Read a note and jump to whatever it is attached to. */
  static void viewer(MainActivity a, JSONObject note, Runnable done) {
    final JSONArray rows = arr(note, "links");
    StringBuilder body = new StringBuilder();
    String content = text(note, "content");
    body.append(content.isEmpty() ? "（这条笔记还没有正文）" : content);
    if (rows.length() > 0) {
      body.append("\n\n关联：");
      for (int i = 0; i < rows.length(); i++) {
        JSONObject link = rows.optJSONObject(i);
        if (link != null)
          body.append("\n· ")
              .append(targetLabel(link.optString("targetType")))
              .append(" ")
              .append(link.optString("label", ""));
      }
    }
    AlertDialog.Builder builder =
        new AlertDialog.Builder(a)
            .setTitle(text(note, "title"))
            .setMessage(body)
            .setPositiveButton("编辑", (d, w) -> note(a, note, "", "", "", done))
            .setNegativeButton("关闭", null);
    if (rows.length() > 0)
      builder.setNeutralButton(
          "打开关联",
          (d, w) -> {
            JSONObject link = rows.optJSONObject(0);
            if (link != null) openTarget(a, link);
          });
    builder.show();
  }

  static void openTarget(MainActivity a, JSONObject link) {
    String type = link.optString("targetType"), id = link.optString("targetId");
    if (id.isEmpty()) return;
    if ("mistake".equals(type)
        || "question".equals(type)
        || "practice".equals(type)
        || "extension".equals(type)) {
      if (a.study == null) a.study = new StudyModule(a);
      a.study.openTarget(type, id);
      return;
    }
    if ("video".equals(type)) {
      if (a.video == null) a.video = new VideoModule(a);
      a.video.openVideo(id);
      return;
    }
    a.banner.setText("请在知识库页面查看关联资料");
  }

  static Uri uri(String value) {
    return value == null || value.isEmpty() ? null : Uri.parse(value);
  }
}
