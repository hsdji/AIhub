// swift-tools-version: 5.9
import PackageDescription
let package = Package(name: "AIHubClient", platforms: [.iOS(.v15), .macOS(.v12)], products: [.library(name: "AIHubClient", targets: ["AIHubClient"])], targets: [.target(name: "AIHubClient")])
