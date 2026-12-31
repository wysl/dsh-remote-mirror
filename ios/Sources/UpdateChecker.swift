import Foundation
import SwiftUI

private struct GitHubLatestRelease: Decodable {
    let tagName: String
    let htmlUrl: String
    let name: String?
    let body: String?

    enum CodingKeys: String, CodingKey {
        case tagName = "tag_name"
        case htmlUrl = "html_url"
        case name
        case body
    }
}

@MainActor
final class UpdateChecker: ObservableObject {
    @Published var latestVersion: String?
    @Published var releaseUrl: URL?
    @Published var releaseNotes: String?
    @Published var isChecking = false
    @Published var statusText: String?

    private var didAutoCheck = false
    private let releasesApiUrl = URL(string: "https://api.github.com/repos/wysl/dsh-remote-mirror/releases/latest")!
    let fallbackReleasesPage = URL(string: "https://github.com/wysl/dsh-remote-mirror/releases")!

    var currentVersion: String {
        (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0.4.8"
    }

    var currentBuild: String {
        (Bundle.main.infoDictionary?["CFBundleVersion"] as? String) ?? ""
    }

    var hasUpdate: Bool {
        guard let latest = latestVersion else { return false }
        return Self.compareSemver(latest, currentVersion) > 0
    }

    func autoCheckOnce() async {
        guard !didAutoCheck else { return }
        didAutoCheck = true
        await check(silent: true)
    }

    func check(silent: Bool = false) async {
        guard !isChecking else { return }
        isChecking = true
        if !silent {
            statusText = "正在检查…"
        }
        defer { isChecking = false }

        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 8
        config.timeoutIntervalForResource = 10
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }

        var req = URLRequest(url: releasesApiUrl)
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        req.setValue("DshRemoteMirror-iOS/\(currentVersion)", forHTTPHeaderField: "User-Agent")
        req.cachePolicy = .reloadIgnoringLocalCacheData

        do {
            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                if !silent { statusText = "检查失败，稍后重试" }
                return
            }
            let release = try JSONDecoder().decode(GitHubLatestRelease.self, from: data)
            let cleaned = release.tagName.trimmingCharacters(in: .whitespacesAndNewlines)
                .replacingOccurrences(of: "^v", with: "", options: .regularExpression)
            latestVersion = cleaned
            releaseUrl = URL(string: release.htmlUrl) ?? fallbackReleasesPage
            releaseNotes = release.body

            if Self.compareSemver(cleaned, currentVersion) > 0 {
                statusText = "发现新版本 v\(cleaned)"
            } else if !silent {
                statusText = "已是最新版 (v\(currentVersion))"
            }
        } catch {
            if !silent {
                statusText = "网络不可用，无法连接 GitHub"
            }
        }
    }

    nonisolated static func compareSemver(_ a: String, _ b: String) -> Int {
        let pa = a.split(separator: ".").map { Int($0.prefix(while: { $0.isNumber })) ?? 0 }
        let pb = b.split(separator: ".").map { Int($0.prefix(while: { $0.isNumber })) ?? 0 }
        let count = max(pa.count, pb.count)
        for i in 0..<count {
            let va = i < pa.count ? pa[i] : 0
            let vb = i < pb.count ? pb[i] : 0
            if va != vb { return va > vb ? 1 : -1 }
        }
        return 0
    }
}
