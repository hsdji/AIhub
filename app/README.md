# AI Hub 三端

Web 主程序在 web/。Android、iOS 现提供独立原生 App，打开就是账号密码登录，固定连接 http://123.57.62.152:3001。

- mobile/android：原生 Java 页面和接口层，Android 8+。
- mobile/ios：SwiftUI 原生页面和 Xcode 工程，iOS 15+。
- android/AIHubClient.kt、ios/Sources/AIHubClient：早期可独立使用的 API 适配器，仍要求 HTTPS；它们不是当前 App 的界面或构建入口。

功能、验证范围、签名和安装说明在 docs/mobile/安装与交付.md，安装文件在 outputs/mobile。当前版本 0.7.0，已加入独立分析页、技能选择、紧凑聊天与键盘收起，详见 docs/mobile/改版说明-0.7.0.md。

原生 0.7.0 已加入与网页版共用数据的简历分析工作区：导入、评分、逐条建议反馈、优化、岗位匹配/推荐及导出。
