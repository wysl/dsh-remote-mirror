import Foundation
import SwiftUI
import WebKit

struct ServerProfile: Identifiable, Codable, Hashable {
    var id: UUID = UUID()
    var name: String
    var urlString: String
    var extraUrls: [String] = []
    var allowSelfSigned: Bool
    var desktopWidth: Int = 1366
    var layoutMode: String = "smart" // "smart" | "wide" | "desktop" | "native"
    var keepScreenAwake: Bool = true
    var lastConnectedAt: Date?

    enum CodingKeys: String, CodingKey {
        case id, name, urlString, extraUrls, allowSelfSigned, desktopWidth, layoutMode, keepScreenAwake, lastConnectedAt
    }

    init(
        id: UUID = UUID(),
        name: String,
        urlString: String,
        extraUrls: [String] = [],
        allowSelfSigned: Bool,
        desktopWidth: Int = 1366,
        layoutMode: String = "smart",
        keepScreenAwake: Bool = true,
        lastConnectedAt: Date? = nil
    ) {
        self.id = id
        self.name = name
        self.urlString = urlString
        self.extraUrls = Array(extraUrls.prefix(2))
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
        extraUrls = Array((try c.decodeIfPresent([String].self, forKey: .extraUrls) ?? []).prefix(2))
        allowSelfSigned = try c.decodeIfPresent(Bool.self, forKey: .allowSelfSigned) ?? false
        desktopWidth = try c.decodeIfPresent(Int.self, forKey: .desktopWidth) ?? 1366
        layoutMode = try c.decodeIfPresent(String.self, forKey: .layoutMode) ?? "smart"
        keepScreenAwake = try c.decodeIfPresent(Bool.self, forKey: .keepScreenAwake) ?? true
        lastConnectedAt = try c.decodeIfPresent(Date.self, forKey: .lastConnectedAt)
    }

    /// Up to 3 deduplicated normalized endpoint URLs (primary first, then backup endpoints).
    var endpoints: [String] {
        var seen = Set<String>()
        var out: [String] = []
        for raw in ([urlString] + extraUrls) {
            let norm = ServerURLHelper.normalize(raw)
            guard !norm.isEmpty else { continue }
            let key = norm.lowercased()
            if !seen.contains(key) {
                seen.insert(key)
                out.append(norm)
            }
            if out.count >= 3 { break }
        }
        return out
    }

    var baseURL: URL? {
        URL(string: urlString)
    }

    var displayHost: String {
        Self.displayHost(for: urlString)
    }

    static func displayHost(for urlStr: String) -> String {
        guard let u = URL(string: urlStr), let host = u.host else { return urlStr }
        if let port = u.port {
            return "\(host):\(port)"
        }
        return host
    }

    var isHttps: Bool {
        baseURL?.scheme?.lowercased() == "https"
    }
}

enum HostReachability: Equatable, Sendable {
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

private final class PingSessionDelegate: NSObject, URLSessionDelegate, @unchecked Sendable {
    private let targetHost: String?
    private let allowSelfSigned: Bool
    private let lock = NSLock()
    private var _certMismatch = false

    var didDetectCertMismatch: Bool {
        lock.lock()
        defer { lock.unlock() }
        return _certMismatch
    }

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
            switch CertificatePinStore.shared.evaluateAndPin(trust: trust, host: space.host, port: space.port) {
            case .trusted:
                completionHandler(.useCredential, URLCredential(trust: trust))
            case .mismatch:
                lock.lock()
                _certMismatch = true
                lock.unlock()
                completionHandler(.cancelAuthenticationChallenge, nil)
            case .unavailable:
                completionHandler(.performDefaultHandling, nil)
            }
            return
        }
        completionHandler(.performDefaultHandling, nil)
    }
}

@MainActor
final class ServerStore: ObservableObject {
    @Published var profiles: [ServerProfile] = []
    @Published var reachability: [UUID: HostReachability] = [:]
    @Published var endpointReachability: [UUID: [String: HostReachability]] = [:]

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

    func upsertFromQR(baseUrl: String, extraUrls: [String] = [], suggestedName: String, isLocal: Bool) -> ServerProfile {
        let normalized = ServerURLHelper.normalize(baseUrl)
        let normalizedExtras = extraUrls
            .map { ServerURLHelper.normalize($0) }
            .filter { !$0.isEmpty && $0.caseInsensitiveCompare(normalized) != .orderedSame }
        let incomingAll = [normalized] + normalizedExtras

        if var existing = profiles.first(where: { profile in
            profile.endpoints.contains { ep in
                incomingAll.contains { $0.caseInsensitiveCompare(ep) == .orderedSame }
            }
        }) {
            // Merge any newly discovered addresses up to 3 total endpoints
            var merged = existing.endpoints
            var seen = Set(merged.map { $0.lowercased() })
            for ep in incomingAll where merged.count < 3 {
                if !seen.contains(ep.lowercased()) {
                    seen.insert(ep.lowercased())
                    merged.append(ep)
                }
            }
            if let first = merged.first {
                existing.urlString = first
                existing.extraUrls = Array(merged.dropFirst().prefix(2))
            }
            existing.lastConnectedAt = Date()
            upsert(existing)
            return existing
        }

        var dedupExtras: [String] = []
        var seen = Set<String>([normalized.lowercased()])
        for ep in normalizedExtras where dedupExtras.count < 2 {
            if !seen.contains(ep.lowercased()) {
                seen.insert(ep.lowercased())
                dedupExtras.append(ep)
            }
        }

        let anyLocal = isLocal || dedupExtras.contains { ServerURLHelper.isLikelyLocalHost(URL(string: $0)?.host) }
        let created = ServerProfile(
            name: suggestedName,
            urlString: normalized,
            extraUrls: dedupExtras,
            allowSelfSigned: anyLocal,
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
        endpointReachability.removeValue(forKey: profile.id)
        CertificatePinStore.shared.clearPins(for: profile)
        save()
    }

    func markConnected(_ profile: ServerProfile) {
        guard let idx = profiles.firstIndex(where: { $0.id == profile.id }) else { return }
        profiles[idx].lastConnectedAt = Date()
        save()
    }

    func status(for profile: ServerProfile, endpoint: String) -> HostReachability {
        endpointReachability[profile.id]?[endpoint] ?? .unknown
    }

    func bestOnlineURL(for profile: ServerProfile) -> URL? {
        let map = endpointReachability[profile.id] ?? [:]
        var best: (url: URL, ms: Int)?
        for ep in profile.endpoints {
            if case .online(let ms) = map[ep], let url = URL(string: ep) {
                if best == nil || ms < best!.ms {
                    best = (url, ms)
                }
            }
        }
        return best?.url ?? profile.baseURL
    }

    func pingAll() {
        for profile in profiles {
            Task { await ping(profile) }
        }
    }

    func ping(_ profile: ServerProfile) async {
        let eps = profile.endpoints
        guard !eps.isEmpty else {
            reachability[profile.id] = .offline(reason: "无有效地址")
            return
        }
        reachability[profile.id] = .checking
        var initialMap: [String: HostReachability] = [:]
        for ep in eps {
            initialMap[ep] = .checking
        }
        endpointReachability[profile.id] = initialMap

        let allowSelfSigned = profile.allowSelfSigned
        var bestLatency: Int?
        var firstOfflineReason: String?

        await withTaskGroup(of: (String, HostReachability).self) { group in
            for ep in eps {
                group.addTask {
                    let res = await Self.probe(urlString: ep, allowSelfSigned: allowSelfSigned)
                    return (ep, res)
                }
            }
            for await (ep, res) in group {
                var current = endpointReachability[profile.id] ?? [:]
                current[ep] = res
                endpointReachability[profile.id] = current

                switch res {
                case .online(let ms):
                    if bestLatency == nil || ms < bestLatency! {
                        bestLatency = ms
                    }
                    // Immediately surface PASS as soon as any endpoint succeeds
                    reachability[profile.id] = .online(latencyMs: bestLatency!)
                case .offline(let reason):
                    if firstOfflineReason == nil {
                        firstOfflineReason = reason
                    }
                default:
                    break
                }
            }
        }

        if let ms = bestLatency {
            reachability[profile.id] = .online(latencyMs: ms)
        } else {
            reachability[profile.id] = .offline(reason: firstOfflineReason ?? "超时")
        }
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
            if delegate.didDetectCertMismatch {
                return .offline(reason: "证书指纹变化")
            }
            switch err.code {
            case .serverCertificateUntrusted, .secureConnectionFailed, .serverCertificateHasUnknownRoot:
                return .offline(reason: "证书未信任")
            case .timedOut:
                return .offline(reason: "超时")
            case .cannotConnectToHost, .cannotFindHost:
                return .offline(reason: "超时")
            default:
                return .offline(reason: err.localizedDescription)
            }
        } catch {
            if delegate.didDetectCertMismatch {
                return .offline(reason: "证书指纹变化")
            }
            return .offline(reason: error.localizedDescription)
        }
    }

    /// Replicates an existing valid `__dsh_rm_sess` cookie from another endpoint of the SAME host profile
    /// onto `targetUrl` so switching between LAN IP, VPN IP, and public domain on the same PC requires
    /// zero re-login (even when the original LAN IP is no longer reachable).
    @MainActor
    static func syncSessionCookie(for profile: ServerProfile, targetUrl: URL) async {
        guard let targetHost = targetUrl.host?.lowercased(), !targetHost.isEmpty else { return }
        let cookieStore = WKWebsiteDataStore.default().httpCookieStore
        let cookies: [HTTPCookie] = await withCheckedContinuation { cont in
            cookieStore.getAllCookies { list in
                cont.resume(returning: list)
            }
        }
        let now = Date()

        // Already has a non-expired session cookie on the target host
        let alreadyPresent = cookies.contains { c in
            c.name == "__dsh_rm_sess" &&
            !c.value.isEmpty &&
            c.domain.trimmingCharacters(in: CharacterSet(charactersIn: ".")).lowercased() == targetHost &&
            (c.expiresDate == nil || c.expiresDate! > now)
        }
        if alreadyPresent { return }

        // Look for an unexpired session cookie from any sibling endpoint configured on the SAME host card
        let siblingHosts = Set(profile.endpoints.compactMap { URL(string: $0)?.host?.lowercased() })
        guard let donor = cookies.first(where: { c in
            c.name == "__dsh_rm_sess" &&
            !c.value.isEmpty &&
            siblingHosts.contains(c.domain.trimmingCharacters(in: CharacterSet(charactersIn: ".")).lowercased()) &&
            (c.expiresDate == nil || c.expiresDate! > now)
        }) else {
            return
        }

        var props: [HTTPCookiePropertyKey: Any] = [
            .name: "__dsh_rm_sess",
            .value: donor.value,
            .domain: targetHost,
            .path: "/",
            HTTPCookiePropertyKey("HttpOnly"): "TRUE",
            .sameSitePolicy: HTTPCookieStringPolicy.sameSiteLax,
        ]
        if targetUrl.scheme?.lowercased() == "https" {
            props[.secure] = "TRUE"
        }
        if let exp = donor.expiresDate {
            props[.expires] = exp
        }
        if let cloned = HTTPCookie(properties: props) {
            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                cookieStore.setCookie(cloned) {
                    cont.resume()
                }
            }
        }
    }

    /// Removes `__dsh_rm_sess` cookies across ALL endpoints of `profile` on explicit logout.
    @MainActor
    static func clearSessionCookies(for profile: ServerProfile) async {
        let hosts = Set(profile.endpoints.compactMap { URL(string: $0)?.host?.lowercased() })
        guard !hosts.isEmpty else { return }
        let cookieStore = WKWebsiteDataStore.default().httpCookieStore
        let cookies: [HTTPCookie] = await withCheckedContinuation { cont in
            cookieStore.getAllCookies { list in
                cont.resume(returning: list)
            }
        }
        for c in cookies where c.name == "__dsh_rm_sess" {
            let domain = c.domain.trimmingCharacters(in: CharacterSet(charactersIn: ".")).lowercased()
            if hosts.contains(domain) {
                await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                    cookieStore.delete(c) {
                        cont.resume()
                    }
                }
            }
        }
    }
}
