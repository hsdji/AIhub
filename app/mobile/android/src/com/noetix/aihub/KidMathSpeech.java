package com.noetix.aihub;

import java.text.Normalizer;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class KidMathSpeech {
  private static final String[][] RULES = {
    {"\\\\(?:\\(|\\)|\\[|\\])", ""},
    {"(?m)^\\s{0,3}(?:#{1,6}|[-*])\\s+", ""},
    {"\\*\\*([^*]+)\\*\\*", "$1"},
    {"([\\d)])\\s*[○◯]\\s*(?=[\\d(])", "$1 空格 "},
    {"\\\\frac\\s*\\{([^{}]+)\\}\\s*\\{([^{}]+)\\}", "$2分之$1"},
    {"(\\d+)\\s*⁄\\s*(\\d+)", "$2分之$1"},
    {"(\\d+(?:\\.\\d+)?)\\s*%", "百分之$1"},
    {"(\\d)\\.(?=\\d)", "$1点"},
    {"(?m)(^|[=+×÷(：:，,；;<>≤≥])\\s*[-−]\\s*(?=\\d)", "$1负"},
    {"([\\d)格几])\\s*[-−]\\s*(?=[\\d(空几])", "$1 减 "},
    {"([\\d)格几])\\s*[xX*]\\s*(?=[\\d(空几])", "$1 乘 "},
    {"([\\d)格几])\\s*/\\s*(?=[\\d(空几])", "$1 除以 "},
    {"\\^2\\b", "的平方"}, {"\\^3\\b", "的立方"},
    {"\\((?=\\s*(?:[\\d(]|负))", "左括号 "},
    {"([\\d格几])\\s*\\)", "$1 右括号 "},
    {"\\\\(?:leq|le)\\b|<=|≤", " 小于等于 "},
    {"\\\\(?:geq|ge)\\b|>=|≥", " 大于等于 "},
    {"\\\\(?:neq|ne)\\b|!=|≠", " 不等于 "},
    {"\\\\times\\b|×|⋅", " 乘 "},
    {"\\\\div\\b|÷", " 除以 "},
    {"\\\\approx\\b|≈", " 约等于 "},
    {"\\\\sqrt\\b|√", " 根号 "},
    {"±", " 正负 "}, {"\\+", " 加 "}, {"={1,2}", " 等于 "},
    {">", " 大于 "}, {"<", " 小于 "}, {"[ \\t]+", " "}
  };

  private static final Pattern PLACEHOLDER = Pattern.compile("\\([\\s_]*\\)|_{2,}|[□▢▭]");
  private static final Pattern NUMBER_BEFORE = Pattern.compile("[\\d第+×÷*/=<>≤≥−-]$");
  private static final Pattern NUMBER_AFTER = Pattern.compile("^(?:[+×÷*/=<>≤≥−-]|[个只条本张支朵颗道件次人岁秒天页元角分]|分钟|小时|厘米|千米|公斤|平方米)");
  private static final Pattern PERSON_BEFORE = Pattern.compile("(?:谁|哪位|送给|交给|告诉了|采访了|遇到了|帮助了|由)$");
  private static final Pattern PERSON_AFTER = Pattern.compile("^(?:一起|一同|说[：:“\"]|回答|帮助|负责|(?:和|跟|与).{1,8}(?:一起|一同)|是.{0,8}(?:同桌|同学|老师|朋友|队长|作者|主角))");

  private static String readPlaceholders(String text) {
    Matcher matcher = PLACEHOLDER.matcher(text);
    StringBuffer result = new StringBuffer();
    while (matcher.find()) {
      String[] before = text.substring(Math.max(0, matcher.start() - 24), matcher.start()).split("[。！？!?；;，,\\n]", -1);
      String left = before[before.length - 1].trim();
      String right = text.substring(matcher.end(), Math.min(text.length(), matcher.end() + 24)).split("[。！？!?；;，,\\n]", -1)[0].trim();
      boolean numeric = NUMBER_BEFORE.matcher(left).find() || NUMBER_AFTER.matcher(right).find();
      boolean personal = PERSON_BEFORE.matcher(left).find() || PERSON_AFTER.matcher(right).find();
      matcher.appendReplacement(result, !numeric && personal ? "谁" : "几");
    }
    matcher.appendTail(result);
    return result.toString();
  }

  private KidMathSpeech() {}

  static String text(String raw) {
    String spoken = Normalizer.normalize(raw.replace("²", "的平方").replace("³", "的立方"),
      Normalizer.Form.NFKC);
    spoken = readPlaceholders(spoken);
    for (String[] rule : RULES) spoken = spoken.replaceAll(rule[0], rule[1]);
    return spoken.trim();
  }

  static List<String> chunks(String spoken, int maxLength) {
    List<String> chunks = new ArrayList<>();
    int start = 0;
    while (start < spoken.length()) {
      int end = Math.min(start + maxLength, spoken.length());
      if (end < spoken.length() && Character.isHighSurrogate(spoken.charAt(end - 1))) end--;
      if (end < spoken.length()) {
        for (int index = end - 1; index >= start + maxLength / 2; index--) {
          if ("。！？；\n".indexOf(spoken.charAt(index)) >= 0) {
            end = index + 1;
            break;
          }
        }
      }
      chunks.add(spoken.substring(start, end));
      start = end;
    }
    return chunks;
  }
}
