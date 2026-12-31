import CryptoKit
import Foundation
import Security

struct CertificatePinRecord: Codable, Equatable, Sendable, Identifiable {
    var id: String { hostKey }
    let hostKey: String
    let sha256: String
    let subject: String
    let firstSeenAt: Date
}

struct CertificateMismatchEvent: Identifiable, Equatable, Sendable {
    let id = UUID()
    let hostKey: String
    let expectedSha256: String
    let receivedSha256: String
    let subject: String
}

enum TrustEvaluationResult: Sendable {
    case trusted(sha256: String, newlyPinned: Bool)
    case mismatch(CertificateMismatchEvent)
    case unavailable
}

/// Trust-On-First-Use (TOFU) certificate fingerprint store for self-signed LAN / VPN hosts.
/// Prevents silent MITM interception on public Wi-Fi by pinning the SHA-256 leaf cert fingerprint
/// on first connection and alerting immediately if the server certificate changes unexpectedly.
final class CertificatePinStore: @unchecked Sendable {
    static let shared = CertificatePinStore()

    private let lock = NSLock()
    private let storageKey = "dsh_rm_tofu_pins_v1"
    private var pins: [String: CertificatePinRecord] = [:]

    private init() {
        loadLocked()
    }

    static func makeHostKey(host: String, port: Int) -> String {
        let h = host.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return port > 0 ? "\(h):\(port)" : h
    }

    static func shortFingerprint(_ sha256: String) -> String {
        let parts = sha256.split(separator: ":")
        guard parts.count >= 8 else { return sha256 }
        let head = parts.prefix(4).joined(separator: ":")
        let tail = parts.suffix(4).joined(separator: ":")
        return "\(head) : … : \(tail)"
    }

    static func extractLeafCertificateInfo(from trust: SecTrust) -> (sha256: String, subject: String)? {
        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first else {
            return nil
        }
        let der = SecCertificateCopyData(leaf) as Data
        let digest = SHA256.hash(data: der)
        let hex = digest.map { String(format: "%02X", $0) }.joined(separator: ":")
        let subject = (SecCertificateCopySubjectSummary(leaf) as String?) ?? "Self-Signed Certificate"
        return (hex, subject)
    }

    func evaluateAndPin(trust: SecTrust, host: String, port: Int) -> TrustEvaluationResult {
        guard let info = Self.extractLeafCertificateInfo(from: trust) else {
            return .unavailable
        }
        let key = Self.makeHostKey(host: host, port: port)

        lock.lock()
        defer { lock.unlock() }

        if let existing = pins[key] {
            if existing.sha256 == info.sha256 {
                return .trusted(sha256: info.sha256, newlyPinned: false)
            }
            return .mismatch(
                CertificateMismatchEvent(
                    hostKey: key,
                    expectedSha256: existing.sha256,
                    receivedSha256: info.sha256,
                    subject: info.subject
                )
            )
        }

        // First connection (TOFU): pin and trust
        let record = CertificatePinRecord(
            hostKey: key,
            sha256: info.sha256,
            subject: info.subject,
            firstSeenAt: Date()
        )
        pins[key] = record
        saveLocked()
        return .trusted(sha256: info.sha256, newlyPinned: true)
    }

    func acceptNewPin(hostKey: String, sha256: String, subject: String) {
        lock.lock()
        defer { lock.unlock() }
        pins[hostKey] = CertificatePinRecord(
            hostKey: hostKey,
            sha256: sha256,
            subject: subject,
            firstSeenAt: Date()
        )
        saveLocked()
    }

    func removePin(hostKey: String) {
        lock.lock()
        defer { lock.unlock() }
        pins.removeValue(forKey: hostKey)
        saveLocked()
    }

    func allPins(for profile: ServerProfile) -> [CertificatePinRecord] {
        let keys = Set(profile.endpoints.compactMap { ep -> String? in
            guard let u = URL(string: ep), let h = u.host else { return nil }
            let p = u.port ?? (u.scheme?.lowercased() == "https" ? 443 : 80)
            return Self.makeHostKey(host: h, port: p)
        })
        lock.lock()
        defer { lock.unlock() }
        return keys.compactMap { pins[$0] }.sorted { $0.hostKey < $1.hostKey }
    }

    func clearPins(for profile: ServerProfile) {
        let keys = profile.endpoints.compactMap { ep -> String? in
            guard let u = URL(string: ep), let h = u.host else { return nil }
            let p = u.port ?? (u.scheme?.lowercased() == "https" ? 443 : 80)
            return Self.makeHostKey(host: h, port: p)
        }
        lock.lock()
        defer { lock.unlock() }
        for k in keys {
            pins.removeValue(forKey: k)
        }
        saveLocked()
    }

    private func loadLocked() {
        guard let data = UserDefaults.standard.data(forKey: storageKey),
              let decoded = try? JSONDecoder().decode([String: CertificatePinRecord].self, from: data) else {
            return
        }
        pins = decoded
    }

    private func saveLocked() {
        if let data = try? JSONEncoder().encode(pins) {
            UserDefaults.standard.set(data, forKey: storageKey)
        }
    }
}
