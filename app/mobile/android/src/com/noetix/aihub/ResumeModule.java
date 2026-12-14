package com.noetix.aihub;

import android.app.*;
import android.content.*;
import android.net.Uri;
import android.widget.*;
import java.io.*;
import java.util.*;
import org.json.*;

/** Native resume workflow backed by the same endpoints and records as the web app. */
final class ResumeModule {
  final MainActivity a;
  JSONArray items = new JSONArray(), jobs = new JSONArray(), cities = new JSONArray();
  JSONObject detail;
  final LinkedHashSet<String> selected = new LinkedHashSet<>();
  final HashMap<String, String> feedback = new HashMap<>();
  boolean busy, hasCookie;
  String error = "";
  String market = "",
      targetRole = "",
      jobTitle = "",
      jobDescription = "",
      keyword = "",
      city = "101010100",
      cityLabel = "北京",
      salary = "",
      experience = "",
      pasteTitle = "",
      pasteText = "";
  int section = 1, pages = 2;
  ScrollView contentScroll;
  int scrollY = 0;
  boolean resetScroll = false;

  ResumeModule(MainActivity a) {
    this.a = a;
  }

  String path() {
    return "/api/resumes/" + detail.optString("id");
  }

  void show() {
    LinearLayout head = new LinearLayout(a);
    head.addView(
        a.button(
            detail == null ? "返回分析" : "简历列表",
            () -> {
              if (busy) return;
              if (detail == null) a.home(4);
              else {
                detail = null;
                load();
              }
            }),
        new LinearLayout.LayoutParams(0, a.dp(38), 1));
    head.addView(
        a.button(
            "刷新",
            () -> {
              if (detail == null) load();
              else open(detail.optString("id"));
            }),
        new LinearLayout.LayoutParams(0, a.dp(38), 1));
    if (detail != null)
      head.addView(
          a.button("保存草稿", () -> saveDraft()), new LinearLayout.LayoutParams(0, a.dp(38), 1));
    a.add(a.body, head);
    if (!error.isEmpty()) a.add(a.body, a.text(error, 14, a.ACCENT));
    if (busy) a.add(a.body, a.text("正在处理，请稍候…", 14, a.MUTED));
    ScrollView scroll = new ScrollView(a);
    contentScroll = scroll;
    scroll.post(() -> scroll.scrollTo(0, scrollY));
    LinearLayout form = a.column();
    scroll.addView(form);
    a.body.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
    if (detail == null) list(form);
    else record(form);
    if (busy) {
      enable(form, false);
      enable(head, false);
    }
  }

  void enable(android.view.View v, boolean enabled) {
    v.setEnabled(enabled);
    if (v instanceof android.view.ViewGroup) {
      android.view.ViewGroup group = (android.view.ViewGroup) v;
      for (int i = 0; i < group.getChildCount(); i++) enable(group.getChildAt(i), enabled);
    }
  }

  void redraw() {
    if (a.tab == 5) {
      if (resetScroll) {
        scrollY = 0;
        resetScroll = false;
      } else if (contentScroll != null) scrollY = contentScroll.getScrollY();
      a.home(5);
    }
  }

  void job(MainActivity.Job work, MainActivity.Success done) {
    if (busy) return;
    busy = true;
    error = "";
    final Exception[] failure = {null};
    redraw();
    a.banner.setText("正在处理简历…");
    a.request(
        () -> {
          try {
            return work.run();
          } catch (Exception ex) {
            failure[0] = ex;
            throw ex;
          }
        },
        v -> {
          done.run(v);
          a.banner.setText("");
        },
        () -> {
          busy = false;
          if (failure[0] != null) error = failure[0].getMessage();
          redraw();
        });
  }

  void load() {
    job(
        () -> a.api.request("/api/resumes"),
        v -> {
          items = v.optJSONArray("items");
          if (items == null) items = new JSONArray();
        });
  }

  void apply(JSONObject r) {
    String previous = detail == null ? "" : detail.optString("id");
    detail = r.optJSONObject("resume");
    selected.clear();
    feedback.clear();
    jobs = new JSONArray();
    if (detail == null) return;
    JSONObject preferences = detail.optJSONObject("preferences");
    JSONArray adopted =
        preferences != null && preferences.has("suggestionIds")
            ? preferences.optJSONArray("suggestionIds")
            : detail.optJSONArray("adopted");
    if (adopted != null)
      for (int i = 0; i < adopted.length(); i++) selected.add(adopted.optString(i));
    market = string(detail, "market");
    JSONObject match = detail.optJSONObject("match");
    jobTitle = match == null ? "" : string(match, "jobTitle");
    jobDescription = match == null ? "" : string(match, "jobDescription");
    targetRole = "";
    if (preferences != null) {
      market = preferences.optString("market", market);
      targetRole = preferences.optString("targetRole", "");
      jobTitle = preferences.optString("jobTitle", jobTitle);
      jobDescription = preferences.optString("jobDescription", jobDescription);
    }
    if (!previous.equals(detail.optString("id"))) {
      section = detail.optJSONObject("analysis") == null ? 0 : 1;
      resetScroll = true;
    }
  }

  static String string(JSONObject v, String key) {
    return v.isNull(key) ? "" : v.optString(key);
  }

  void open(String id) {
    job(() -> a.api.request("/api/resumes/" + id), this::apply);
  }

  void list(LinearLayout form) {
    a.add(form, a.text("与网页共用简历、分析结果和优化版本。刷新可获取最新内容。", 14, a.MUTED));
    a.add(
        form,
        a.button(
            "上传简历 · PDF / DOCX / TXT / MD",
            () -> {
              Intent i =
                  new Intent(Intent.ACTION_OPEN_DOCUMENT)
                      .addCategory(Intent.CATEGORY_OPENABLE)
                      .setType("*/*");
              a.startActivityForResult(Intent.createChooser(i, "选择简历"), 27);
            }));
    a.add(form, a.button("粘贴简历文字", this::paste));
    if (items.length() == 0 && !busy) a.add(form, a.text("暂无简历，请上传或粘贴文字", 16, a.MUTED));
    for (int i = 0; i < items.length(); i++) {
      JSONObject item = items.optJSONObject(i);
      if (item == null) continue;
      LinearLayout card = a.column();
      a.add(
          card,
          a.button(
              item.optString("title")
                  + " · "
                  + status(item.optString("status"))
                  + (item.isNull("score") ? "" : " · " + item.optInt("score") + "分"),
              () -> open(item.optString("id"))));
      a.add(
          card,
          a.button(
              "删除",
              () ->
                  new AlertDialog.Builder(a)
                      .setTitle("删除简历？")
                      .setMessage("删除「" + item.optString("title") + "」及其分析结果，会同步到网页且无法撤销。")
                      .setNegativeButton("取消", null)
                      .setPositiveButton(
                          "删除",
                          (d, w) ->
                              job(
                                  () -> {
                                    a.api.request(
                                        "/api/resumes/" + item.optString("id"), "DELETE", null);
                                    return a.api.request("/api/resumes");
                                  },
                                  v -> {
                                    items = v.optJSONArray("items");
                                  }))
                      .show()));
      a.add(form, card);
    }
  }

  String status(String status) {
    return status.equals("analyzed") ? "已分析" : status.equals("failed") ? "分析失败" : "待分析";
  }

  void paste() {
    LinearLayout form = a.column();
    EditText title = a.input("标题（最多80字）", false), text = a.input("粘贴简历内容", true);
    title.setText(pasteTitle);
    text.setText(pasteText);
    text.setMinLines(8);
    a.watch(title, v -> pasteTitle = v);
    a.watch(text, v -> pasteText = v);
    a.add(form, title);
    a.add(form, text);
    ScrollView sc = new ScrollView(a);
    sc.addView(form);
    AlertDialog dialog =
        new AlertDialog.Builder(a)
            .setTitle("粘贴简历")
            .setView(sc)
            .setNegativeButton("取消", null)
            .setPositiveButton("保存", null)
            .create();
    dialog.setOnShowListener(
        d ->
            dialog
                .getButton(AlertDialog.BUTTON_POSITIVE)
                .setOnClickListener(
                    v -> {
                      if (pasteTitle.trim().isEmpty()
                          || pasteTitle.length() > 80
                          || pasteText.trim().isEmpty()
                          || pasteText.length() > 200000) {
                        Toast.makeText(a, "请填写标题（最多80字）和正文（最多20万字）", Toast.LENGTH_LONG).show();
                        return;
                      }
                      dialog.dismiss();
                      a.hideKeyboard();
                      final String name = pasteTitle, content = pasteText;
                      job(
                          () ->
                              a.api.request(
                                  "/api/resumes",
                                  "POST",
                                  new JSONObject().put("title", name).put("content", content)),
                          r -> {
                            apply(r);
                            pasteTitle = "";
                            pasteText = "";
                          });
                    }));
    dialog.show();
  }

  void upload(Uri uri) {
    job(
        () -> {
          String name = "resume.txt";
          try (android.database.Cursor c =
              a.getContentResolver().query(uri, new String[] {"_display_name"}, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
          }
          if (!name.toLowerCase(Locale.ROOT).matches(".*\\.(pdf|docx|txt|md)$"))
            throw new IOException("简历支持 PDF、DOCX、TXT、MD");
          ByteArrayOutputStream out = new ByteArrayOutputStream();
          try (InputStream in = a.getContentResolver().openInputStream(uri)) {
            byte[] buffer = new byte[8192];
            int n;
            while ((n = in.read(buffer)) != -1) {
              if (out.size() + n > 12 * 1024 * 1024) throw new IOException("App简历上传最大12MB");
              out.write(buffer, 0, n);
            }
          }
          return a.api.uploadTo(
              "/api/resumes/upload", name, a.getContentResolver().getType(uri), out.toByteArray());
        },
        this::apply);
  }

  EditText field(
      LinearLayout form,
      String hint,
      String value,
      java.util.function.Consumer<String> changed,
      boolean multi) {
    EditText e = a.input(hint, multi);
    e.setText(value);
    a.watch(e, changed);
    a.add(form, e);
    return e;
  }

  void record(LinearLayout form) {
    a.add(form, a.text(detail.optString("title"), 22, a.TEXT));
    LinearLayout tabs = new LinearLayout(a);
    String[] labels = {"原文", "分析", "优化", "岗位"};
    for (int i = 0; i < labels.length; i++) {
      final int index = i;
      Button b =
          a.button(
              labels[i],
              () -> {
                section = index;
                resetScroll = true;
                redraw();
                if (index == 3) loadJobs();
              });
      b.setTextSize(13);
      b.setMinWidth(0);
      b.setMinimumWidth(0);
      tabs.addView(b, new LinearLayout.LayoutParams(0, a.dp(40), 1));
    }
    a.add(form, tabs);
    String error = string(detail, "error");
    if (!error.isEmpty()) a.add(form, a.text(error, 14, a.MUTED));
    JSONObject analysis = detail.optJSONObject("analysis");
    if (section == 0) {
      copyText(form, "简历原文", detail.optString("rawText"));
      a.add(form, a.button("保存 / 分享 Markdown", () -> a.download(path() + "/export", "md")));
      return;
    }
    if (section == 1) {
      field(form, "目标市场 / 岗位（可选）", market, v -> market = v, true);
      a.add(
          form,
          a.button(
              analysis == null ? "开始分析" : "重新分析（替换旧建议）",
              () -> action("analyze", json("market", market))));
      if (analysis == null) {
        a.add(form, a.text("分析后可查看评分、优势不足和改进建议", 16, a.MUTED));
        return;
      }
      a.add(form, a.text("综合评分 · " + analysis.optInt("score") + " / 100", 22, a.ACCENT));
      copyText(form, "总结", analysis.optString("summary"));
      bullets(form, "优势", analysis.optJSONArray("strengths"));
      bullets(form, "不足", analysis.optJSONArray("weaknesses"));
      bullets(form, "市场洞察", analysis.optJSONArray("marketInsights"));
      bullets(form, "关键词", analysis.optJSONArray("keywords"));
      a.add(form, a.text("选择采纳建议，可逐条评价重写", 18, a.TEXT));
      JSONArray suggestions = analysis.optJSONArray("suggestions");
      JSONObject states = detail.optJSONObject("suggestionStates");
      if (suggestions != null)
        for (int i = 0; i < suggestions.length(); i++) {
          JSONObject original = suggestions.optJSONObject(i);
          if (original == null) continue;
          String id = original.optString("id");
          JSONObject state = states == null ? null : states.optJSONObject(id),
              current = state == null ? original : state.optJSONObject("current");
          if (current == null) current = original;
          CheckBox check = new CheckBox(a);
          check.setText(current.optString("title"));
          check.setTextColor(a.TEXT);
          check.setChecked(selected.contains(id));
          check.setOnCheckedChangeListener(
              (b, on) -> {
                if (on) selected.add(id);
                else selected.remove(id);
              });
          a.add(form, check);
          copyText(form, current.optString("category"), current.optString("detail"));
          copyText(form, "示例", current.optString("example"));
          field(
              form,
              "评价此建议（2至1000字）",
              feedback.getOrDefault(id, ""),
              v -> feedback.put(id, v),
              true);
          a.add(
              form,
              a.button(
                  "根据评价重写建议",
                  () -> {
                    String text = feedback.getOrDefault(id, "");
                    if (text.trim().length() < 2 || text.length() > 1000) {
                      a.banner.setText("评价需填写2至1000字");
                      return;
                    }
                    action("suggestions/" + id + "/refine", json("feedback", text));
                  }));
          JSONArray history = state == null ? null : state.optJSONArray("history");
          if (history != null && history.length() > 0)
            a.add(form, a.button("查看重写历史 · " + history.length(), () -> history(history)));
        }
    } else if (section == 2) {
      field(form, "目标职位（可选）", targetRole, v -> targetRole = v, false);
      a.add(form, a.text("已选 " + selected.size() + " 条建议；请先勾选要采纳的建议", 14, a.MUTED));
      Button improve =
          a.button(
              "生成优化简历",
              () -> {
                if (targetRole.length() > 80) {
                  a.banner.setText("目标职位最多80字");
                  return;
                }
                action(
                    "improve",
                    json("suggestionIds", new JSONArray(selected), "targetRole", targetRole));
              });
      improve.setEnabled(analysis != null);
      a.add(form, improve);
      String improved = string(detail, "improvedText");
      if (!improved.isEmpty()) {
        copyText(form, "优化简历", improved);
        a.add(form, a.button("保存 / 分享 PDF", () -> a.download(path() + "/export.pdf")));
        a.add(form, a.button("保存 / 分享 Markdown", () -> a.download(path() + "/export", "md")));
      }
    } else jobs(form);
  }

  void copyText(LinearLayout form, String title, String value) {
    if (value.isEmpty()) return;
    a.add(form, a.text(title, 15, a.ACCENT));
    TextView t = a.text(value, 16, a.TEXT);
    t.setTextIsSelectable(true);
    a.add(form, t);
  }

  void bullets(LinearLayout form, String title, JSONArray rows) {
    if (rows == null || rows.length() == 0) return;
    a.add(form, a.text(title, 16, a.ACCENT));
    for (int i = 0; i < rows.length(); i++)
      a.add(form, a.text("• " + rows.optString(i), 15, a.TEXT));
  }

  void history(JSONArray history) {
    StringBuilder text = new StringBuilder();
    for (int i = 0; i < history.length(); i++) {
      JSONObject row = history.optJSONObject(i);
      if (row != null) {
        JSONObject suggestion = row.optJSONObject("suggestion");
        text.append(row.optString("at"))
            .append("\n评价：")
            .append(row.optString("feedback"))
            .append("\n")
            .append(suggestion == null ? "" : suggestion.optString("detail"))
            .append("\n\n");
      }
    }
    new AlertDialog.Builder(a)
        .setTitle("建议重写历史")
        .setMessage(text)
        .setPositiveButton("关闭", null)
        .show();
  }

  JSONObject json(Object... pairs) {
    JSONObject result = new JSONObject();
    try {
      for (int i = 0; i < pairs.length; i += 2) result.put(pairs[i].toString(), pairs[i + 1]);
    } catch (Exception ex) {
      throw new IllegalArgumentException(ex);
    }
    return result;
  }

  void saveDraft() {
    if (detail == null) return;
    JSONObject prefs = detail.optJSONObject("preferences");
    final JSONObject payload =
        json(
            "revision",
            prefs == null ? 0 : prefs.optInt("revision"),
            "suggestionIds",
            new JSONArray(selected),
            "market",
            market,
            "targetRole",
            targetRole,
            "jobTitle",
            jobTitle,
            "jobDescription",
            jobDescription);
    final String endpoint = path() + "/preferences";
    job(() -> a.api.request(endpoint, "POST", payload), this::apply);
  }

  void action(String name, JSONObject body) {
    if (detail == null) return;
    if (name.equals("improve") && selected.isEmpty()) {
      error = "请先勾选至少一条建议";
      redraw();
      return;
    }
    if (name.equals("analyze") && market.length() > 2000) {
      a.banner.setText("目标市场最多2000字");
      return;
    }
    final String path = path();
    final Set<String> before = new LinkedHashSet<>(selected);
    job(
        () -> {
          a.api.request(path + "/" + name, "POST", body);
          return a.api.request(path);
        },
        v -> {
          detail = v.getJSONObject("resume");
          selected.clear();
          JSONObject analysis = detail.optJSONObject("analysis");
          JSONArray suggestions = analysis == null ? null : analysis.optJSONArray("suggestions");
          if (suggestions != null)
            for (int i = 0; i < suggestions.length(); i++) {
              String id = suggestions.getJSONObject(i).optString("id");
              if (before.contains(id)) selected.add(id);
            }
          if (name.equals("analyze")) {
            section = 1;
            resetScroll = true;
            feedback.clear();
          } else if (name.equals("improve")) {
            section = 2;
            resetScroll = true;
          }
        });
  }

  void loadJobs() {
    if (detail == null) return;
    final String id = detail.optString("id");
    job(
        () -> {
          JSONObject r = a.api.request("/api/jobs?resumeId=" + id);
          try {
            r.put("boss", a.api.request("/api/jobs/boss/status"));
          } catch (Exception ignored) {
          }
          return r;
        },
        v -> {
          jobs = v.optJSONArray("items");
          if (jobs == null) jobs = new JSONArray();
          JSONObject boss = v.optJSONObject("boss");
          if (boss != null) {
            hasCookie = boss.optBoolean("hasCookie");
            cities = boss.optJSONArray("cities");
            if (cities == null) cities = new JSONArray();
          }
        });
  }

  void jobs(LinearLayout form) {
    a.add(form, a.text("岗位匹配", 20, a.TEXT));
    field(form, "目标职位（必填）", jobTitle, v -> jobTitle = v, false);
    field(form, "职位描述（10至6000字）", jobDescription, v -> jobDescription = v, true).setMinLines(4);
    a.add(
        form,
        a.button(
            "分析岗位匹配度",
            () -> {
              if (jobTitle.trim().isEmpty()
                  || jobTitle.length() > 80
                  || jobDescription.trim().length() < 10
                  || jobDescription.length() > 6000) {
                a.banner.setText("请填写职位名称及10至6000字职位描述");
                return;
              }
              action("match", json("jobTitle", jobTitle, "jobDescription", jobDescription));
            }));
    JSONObject match = detail.optJSONObject("match");
    if (match != null) {
      a.add(form, a.text("匹配度 · " + match.optInt("score") + " / 100", 20, a.ACCENT));
      copyText(form, "结论", match.optString("verdict"));
      for (String key : new String[] {"matched", "gaps", "keywords", "advice"})
        bullets(
            form,
            key.equals("matched")
                ? "匹配项"
                : key.equals("gaps") ? "差距" : key.equals("keywords") ? "关键词" : "行动建议",
            match.optJSONArray(key));
    }
    a.add(form, a.text("岗位推荐 · BOSS", 20, a.TEXT));
    a.add(form, a.button("刷新推荐与连接状态", this::loadJobs));
    a.add(form, a.text(hasCookie ? "已配置服务器 BOSS 连接" : "未配置 BOSS 连接", 14, a.MUTED));
    a.add(
        form,
        a.button(
            "配置 BOSS Cookie",
            () -> {
              EditText cookie = a.input("完整 Cookie（仅保存到服务器）", false);
              cookie.setInputType(129);
              AlertDialog dialog =
                  new AlertDialog.Builder(a)
                      .setTitle("BOSS 连接")
                      .setView(cookie)
                      .setNegativeButton("取消", null)
                      .setPositiveButton("保存", null)
                      .create();
              dialog.setOnShowListener(
                  d ->
                      dialog
                          .getButton(AlertDialog.BUTTON_POSITIVE)
                          .setOnClickListener(
                              v -> {
                                String value = cookie.getText().toString().trim();
                                if (value.length() < 20) {
                                  cookie.setError("请粘贴完整 Cookie");
                                  return;
                                }
                                cookie.setText("");
                                dialog.dismiss();
                                job(
                                    () ->
                                        a.api.request(
                                            "/api/jobs/boss/cookie", "POST", json("cookie", value)),
                                    r -> hasCookie = r.optBoolean("hasCookie"));
                              }));
              dialog.show();
            }));
    field(form, "岗位关键词", keyword, v -> keyword = v, false);
    a.add(
        form,
        a.button(
            "城市 · " + cityLabel,
            () -> {
              String[] names = new String[cities.length()];
              for (int i = 0; i < names.length; i++)
                names[i] = cities.optJSONObject(i).optString("label");
              new AlertDialog.Builder(a)
                  .setTitle("选择城市")
                  .setItems(
                      names,
                      (d, w) -> {
                        JSONObject c = cities.optJSONObject(w);
                        city = c.optString("code");
                        cityLabel = c.optString("label");
                        redraw();
                      })
                  .show();
            }));
    a.add(
        form,
        a.button(
            "薪资 · " + (salary.isEmpty() ? "不限" : salary),
            () ->
                new AlertDialog.Builder(a)
                    .setTitle("薪资")
                    .setItems(
                        new String[] {"不限", "10-20K", "20-30K", "30-50K", "50K以上"},
                        (d, w) -> {
                          salary = new String[] {"", "10-20K", "20-30K", "30-50K", "50K以上"}[w];
                          redraw();
                        })
                    .show()));
    a.add(
        form,
        a.button(
            "经验 · " + (experience.isEmpty() ? "不限" : experience),
            () ->
                new AlertDialog.Builder(a)
                    .setTitle("经验")
                    .setItems(
                        new String[] {"不限", "1-3年", "3-5年", "5-10年"},
                        (d, w) -> {
                          experience = new String[] {"", "1-3年", "3-5年", "5-10年"}[w];
                          redraw();
                        })
                    .show()));
    a.add(
        form,
        a.button(
            "搜索页数 · " + pages,
            () ->
                new AlertDialog.Builder(a)
                    .setTitle("搜索页数")
                    .setItems(
                        new String[] {"1页", "2页", "3页"},
                        (d, w) -> {
                          pages = w + 1;
                          redraw();
                        })
                    .show()));
    a.add(
        form,
        a.button(
            "搜索并按简历匹配排序",
            () -> {
              if (!hasCookie) {
                a.banner.setText("请先配置 BOSS Cookie");
                return;
              }
              if (keyword.trim().isEmpty() || keyword.length() > 40) {
                a.banner.setText("请输入40字以内的岗位关键词");
                return;
              }
              final JSONObject body =
                  json(
                      "resumeId",
                      detail.optString("id"),
                      "keyword",
                      keyword,
                      "city",
                      city,
                      "salary",
                      salary,
                      "experience",
                      experience,
                      "pages",
                      pages);
              job(
                  () -> a.api.request("/api/jobs/search", "POST", body),
                  v -> {
                    jobs = v.optJSONArray("items");
                    if (jobs == null) jobs = new JSONArray();
                  });
            }));
    for (int i = 0; i < jobs.length(); i++) {
      JSONObject row = jobs.optJSONObject(i);
      if (row == null) continue;
      copyText(
          form,
          row.optString("title") + " · " + row.optInt("score") + "分",
          row.optString("company")
              + " · "
              + row.optString("salary")
              + " · "
              + row.optString("location")
              + "\n"
              + row.optString("reason"));
      a.add(
          form,
          a.button(
              "职位详情",
              () ->
                  new AlertDialog.Builder(a)
                      .setTitle(row.optString("title"))
                      .setMessage(
                          row.optString("description")
                              + "\n优势："
                              + row.optJSONArray("strengths")
                              + "\n差距："
                              + row.optJSONArray("gaps"))
                      .setPositiveButton("关闭", null)
                      .show()));
      a.add(
          form,
          a.button(
              "查看原岗位",
              () -> {
                Uri url = Uri.parse(row.optString("url"));
                if (!"https".equals(url.getScheme()) && !"http".equals(url.getScheme())) return;
                try {
                  a.startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (ActivityNotFoundException ex) {
                  a.banner.setText("没有可打开链接的浏览器");
                }
              }));
      a.add(
          form,
          a.button(
              "移除此推荐",
              () ->
                  job(
                      () -> {
                        a.api.request("/api/jobs/" + row.optString("id"), "DELETE", null);
                        return a.api.request("/api/jobs?resumeId=" + detail.optString("id"));
                      },
                      v -> {
                        jobs = v.optJSONArray("items");
                        if (jobs == null) jobs = new JSONArray();
                      })));
    }
  }
}
