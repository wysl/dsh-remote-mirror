import Foundation
import SwiftUI

struct ServerProfile: Identifiable, Codable, Hashable {
    var id: UUID = UUID()
    var name: String
    var urlString: String
    var allowSelfSigned: Bool
    var desktopWidth: Int = 1366
    var layoutMode: String = "smart" // "smart" | "wide" | "desktop" | "native"
    var keepScreenAwake: Bool = true
    var lastConnectedAt: Date?

    enum CodingKeys: String, CodingKey {
        case id, name, urlString, allowSelfSigned, desktopWidth, layoutMode, keepScreenAwake, lastConnectedAt
    }

    init(
        id: UUID = UUID(),
        name: String,
        urlString: String,
        allowSelfSigned: Bool,
        desktopWidth: Int = 1366,
        layoutMode: String = "smart",
        keepScreenAwake: Bool = true,
        lastConnectedAt: Date? = nil
    ) {
        self.id = id
        self.name = name
        self.urlString = urlString
        self.allowSelfSigned = allowSelfSigned
        self.desktopWidth = desktopWidth
        self.layoutMode = layoutMode
        self.keepScreenAwake = keepScreenAwake
        self.lastConnectedAt = lastConnectedAt
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(UUID.self, forKey: .id) ?? UUID()
        name = try c.decode(String.self, forKey: .name)
        urlString = try c.decode(String.self, forKey: .urlString)
        allowSelfSigned = try c.decodeIfPresent(Bool.self, forKey: .allowSelfSigned) ?? false
        desktopWidth = try c.decodeIfPresent(Int.self, forKey: .desktopWidth) ?? 1366
        layoutMode = try c.decodeIfPresent(String.self, forKey: .layoutMode) ?? "smart"
        keepScreenAwake = try c.decodeIfPresent(Bool.self, forKey: .keepScreenAwake) ?? true
        lastConnectedAt = try c.decodeIfPresent(Date.self, forKey: .lastConnectedAt)
    }

    var baseURL: URL? {
        URL(string: urlString)
    }

    var displayHost: String {
        guard let u = baseURL, let host = u.host else { return urlString }
        if let port = u.port {
            return "\(host):\(port)"
        }
        return host
    }

    var isHttps: Bool {
        baseURL?.scheme?.lowercased() == "https"
    }
}

enum HostReachability: Equatable {
    case unknown
    case checking
    case online(latencyMs: Int)
    case offline(reason: String)
}

enum ServerURLHelper {
    static func normalize(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return "" }
        if !s.contains("://") {
            s = "https://" + s
        }
        while s.hasSuffix("/") {
            s.removeLast()
        }
        return s
    }

    static func extractBaseURL(from url: URL) -> String {
        var components = URLComponents()
        components.scheme = url.scheme ?? "https"
        components.host = url.host
        components.port = url.port
        return components.url?.absoluteString ?? url.absoluteString
    }

    static func isLikelyLocalHost(_ host: String?) -> Bool {
        guard let h = host?.lowercased() else { return false }
        if h == "localhost" || h == "127.0.0.1" || h.hasSuffix(".local") || h.hasSuffix(".lan") {
            return true
        }
        if h.hasPrefix("192.168.") || h.hasPrefix("10.") {
            return true
        }
        if h.hasPrefix("172.") {
            let parts = h.split(separator: ".")
            if parts.count >= 2, let second = Int(parts[1]), (16...31).contains(second) {
                return true
            }
        }
        return false
    }
}

private final class PingSessionDelegate: NSObject, URLSessionDelegate {
    private let targetHost: String?
    private let allowSelfSigned: Bool

    init(targetHost: String?, allowSelfSigned: Bool) {
        self.targetHost = targetHost?.lowercased()
        self.allowSelfSigned = allowSelfSigned
    }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        let space = challenge.protectionSpace
        if allowSelfSigned,
           space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
           let host = targetHost,
           space.host.lowercased() == host,
           let trust = space.serverTrust {
            completionHandler(.useCredential, URLCredential(trust: trust))
            return
        }
        completionHandler(.performDefaultHandling, nil)
    }
}

@MainActor
final class ServerStore: ObservableObject {
    @Published var profiles: [ServerProfile] = []
    @Published var reachability: [UUID: HostReachability] = [:]

    private let storageKey = "dsh_rm_profiles_v2"
    private let legacyUrlKey = "dsh_server_url"
    private let legacySelfSignedKey = "dsh_allow_self_signed"

    init() {
        load()
    }

    func load() {
        if let data = UserDefaults.standard.data(forKey: storageKey),
           let decoded = try? JSONDecoder().decode([ServerProfile].self, from: data) {
            profiles = decoded
            return
        }
        // Migrate legacy v0.1 single-server storage if present
        if let legacyUrl = UserDefaults.standard.string(forKey: legacyUrlKey), !legacyUrl.isEmpty {
            let normalized = ServerURLHelper.normalize(legacyUrl)
            let selfSigned = UserDefaults.standard.bool(forKey: legacySelfSignedKey)
            let hostName = URL(string: normalized)?.host ?? "我的 PC"
            profiles = [
                ServerProfile(
                    name: hostName,
                    urlString: normalized,
                    allowSelfSigned: selfSigned,
                    desktopWidth: 1366,
                    keepScreenAwake: true
                )
            ]
            save()
        }
    }

    func save() {
        if let data = try? JSONEncoder().encode(profiles) {
            UserDefaults.standard.set(data, forKey: storageKey)
        }
    }

    func upsert(_ profile: ServerProfile) {
        if let idx = profiles.firstIndex(where: { $0.id == profile.id }) {
            profiles[idx] = profile
        } else {
            profiles.insert(profile, at: 0)
        }
        save()
    }

    func upsertFromQR(baseUrl: String, suggestedName: String, isLocal: Bool) -> ServerProfile {
        let normalized = ServerURLHelper.normalize(baseUrl)
        if var existing = profiles.first(where: { $0.urlString.caseInsensitiveCompare(normalized) == .orderedSame }) {
            existing.lastConnectedAt = Date()
            upsert(existing)
            return existing
        }
        let created = ServerProfile(
            name: suggestedName,
            urlString: normalized,
            allowSelfSigned: isLocal,
            desktopWidth: 1366,
            keepScreenAwake: true,
            lastConnectedAt: Date()
        )
        upsert(created)
        return created
    }

    func delete(_ profile: ServerProfile) {
        profiles.removeAll { $0.id == profile.id }
        reachability.removeValue(forKey: profile.id)
        save()
    }

    func markConnected(_ profile: ServerProfile) {
        guard let idx = profiles.firstIndex(where: { $0.id == profile.id }) else { return }
        profiles[idx].lastConnectedAt = Date()
        save()
    }

    func pingAll() {
        for profile in profiles {
            Task { await ping(profile) }
        }
    }

    func ping(_ profile: ServerProfile) async {
        reachability[profile.id] = .checking
        let result = await Self.probe(urlString: profile.urlString, allowSelfSigned: profile.allowSelfSigned)
        reachability[profile.id] = result
    }

    nonisolated static func probe(urlString: String, allowSelfSigned: Bool) async -> HostReachability {
        let normalized = ServerURLHelper.normalize(urlString)
        guard let base = URL(string: normalized),
              let probeUrl = URL(string: "/__dsh_remote/manifest.webmanifest", relativeTo: base) else {
            return .offline(reason: "无效 URL")
        }

        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 4.5
        config.timeoutIntervalForResource = 5.0
        let delegate = PingSessionDelegate(targetHost: base.host, allowSelfSigned: allowSelfSigned)
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }

        let started = Date()
        do {
            var req = URLRequest(url: probeUrl)
            req.httpMethod = "GET"
            req.cachePolicy = .reloadIgnoringLocalCacheData
            let (_, response) = try await session.data(for: req)
            let elapsed = max(1, Int(Date().timeIntervalSince(started) * 1000))
            if let http = response as? HTTPURLResponse, (200..<500).contains(http.statusCode) {
                return .online(latencyMs: elapsed)
            }
            return .offline(reason: "响应异常")
        } catch let err as URLError {
            switch err.code {
            case .serverCertificateUntrusted, .secureConnectionFailed, .serverCertificateHasUnknownRoot:
                return .offline(reason: "证书未信任")
            case .timedOut:
                return .offline(reason: "连接超时")
            case .cannotConnectToHost, .cannotFindHost:
                return .offline(reason: "无法连通端口")
            default:
                return .offline(reason: err.localizedDescription)
            }
        } catch {
            return .offline(reason: error.localizedDescription)
        }
    }
}
