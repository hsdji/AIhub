import SwiftUI

/* 仅用于本地模拟器走查：通过启动参数直接打开孩子模块的某一页。
   这个文件只在 app/mobile/tests/build-kids-fixture.sh 的演示构建里编译，
   正式 App（app/mobile/ios/build.sh）不含这份代码，也不会读这些参数。

   用法（模拟器）：
     xcrun simctl launch booted com.noetix.aihub.kidsfixture \
       -kidsDemo 1 -kidsPage fill -kidsPractice pdemo-fill
   -kidsPage: list | home | center | practice | stars | mistakes |
              knowledge | library | material | dashboard | photoAsk | bank（手机知识库 × 孩子资料库）
   -kidsPractice: 演示练习 id（见 kids_fixture.py 的 pdemo-*）
   -kidsChild / -kidsName: 默认 c1 / 小满
   -kidsCustomCount 7: 练习中心预置「自定义题量」并填好数字
*/

enum KidsDemoArgs {
  static private var arguments: [String] { ProcessInfo.processInfo.arguments }

  static func value(_ key: String) -> String? {
    guard let index = arguments.firstIndex(of: key), index + 1 < arguments.count else {
      return nil
    }
    return arguments[index + 1]
  }

  static func present(_ key: String) -> Bool { arguments.contains(key) }

  static var customCount: Int? { value("-kidsCustomCount").flatMap(Int.init) }
}

struct KidsDemoRoot: View {
  let page: String
  let practiceId: String
  let childId: String
  let childName: String

  static func requested() -> KidsDemoRoot? {
    guard KidsDemoArgs.present("-kidsDemo") else { return nil }
    return KidsDemoRoot(
      page: KidsDemoArgs.value("-kidsPage") ?? "list",
      practiceId: KidsDemoArgs.value("-kidsPractice") ?? "pdemo-choice",
      childId: KidsDemoArgs.value("-kidsChild") ?? "c1",
      childName: KidsDemoArgs.value("-kidsName") ?? "小满")
  }

  /// 与 kids_fixture.py 的 /api/children/c1/library 一致，仅用于直达页截图
  static let demoChild = KidChild(
    id: "c1", name: "小满", grade: "二年级", avatar: "🐰", color: "#FFC94A",
    hasPin: false, materialCount: 6, readyCount: 5, subjectCount: 3,
    unresolvedMistakes: 2, stars: 23, dictLists: 2, pendingRewards: 0)

  static let demoMaterial = KidMaterial(
    id: "m4", kbId: "kb-cn", subject: "语文", title: "第一单元复习提纲.pdf",
    sourceType: "pdf", sourceName: "第一单元复习提纲.pdf", charCount: 1842, chunkCount: 6,
    status: "ready", error: "", materialType: "教辅", allowCitation: true, mediaKind: "",
    note: "", unitId: "c-u1", unitName: "识字与写字", createdAt: "2026-11-29")

  var body: some View {
    Group {
      if page == "knowledge" {
        // KnowledgePage 自带 NavigationView，不能重复包
        content
      } else {
        NavigationView { content }
          .navigationViewStyle(.stack)
      }
    }
    .preferredColorScheme(.light)
  }

  @ViewBuilder private var content: some View {
    switch page {
    case "knowledge":
      KnowledgePage()
    case "library":
      KidsLibraryPage(child: KidsDemoRoot.demoChild)
    case "material":
      KidsMaterialPage(material: KidsDemoRoot.demoMaterial, childName: "小满")
    case "home":
      KidsChildHomePage(childId: childId)
    case "photoAsk":
      KidsPhotoAskPage(childId: childId)
    case "bank":
      KidsQuestionBankHub(childId: childId, initialSubject: KidsDemoArgs.value("-kidsReportSubject") ?? "")
    case "dashboard":
      KidsDashboardPage(childId: childId)
    case "center":
      KidsPracticeCenterPage(childId: childId)
    case "practice":
      KidsPracticePage(childId: childId, practiceId: practiceId)
    case "stars":
      KidsStarsPage(childId: childId)
    case "mistakes":
      KidsMistakesPage(childId: childId, childName: childName)
    default:
      KidsChildrenPage()
    }
  }
}
