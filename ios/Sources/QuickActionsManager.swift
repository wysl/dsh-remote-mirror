import SwiftUI
import UIKit

enum QuickActionTarget: Equatable {
    case connect(profileId: UUID)
    case scanQR
}

/// Manages iOS Home Screen long-press Quick Actions (up to 3 recent PCs + 1-tap QR pairing)
/// for both cold launches and warm resumes.
@MainActor
final class QuickActionsManager: ObservableObject {
    static let shared = QuickActionsManager()

    static let connectType = "com.wysl.dsh-remote-mirror.connect"
    static let scanType = "com.wysl.dsh-remote-mirror.scan"

    @Published var pendingAction: QuickActionTarget?

    private init() {}

    func syncShortcuts(from profiles: [ServerProfile]) {
        let sorted = profiles.sorted {
            ($0.lastConnectedAt ?? .distantPast) > ($1.lastConnectedAt ?? .distantPast)
        }
        var items: [UIApplicationShortcutItem] = []

        for profile in sorted.prefix(3) {
            let sub = profile.endpoints.count > 1
                ? "\(profile.displayHost) 等 \(profile.endpoints.count) 条线路"
                : profile.displayHost
            items.append(
                UIApplicationShortcutItem(
                    type: Self.connectType,
                    localizedTitle: "直连 \(profile.name)",
                    localizedSubtitle: sub,
                    icon: UIApplicationShortcutIcon(systemImageName: "desktopcomputer"),
                    userInfo: ["profileId": profile.id.uuidString as NSSecureCoding]
                )
            )
        }

        items.append(
            UIApplicationShortcutItem(
                type: Self.scanType,
                localizedTitle: "扫码一键配对",
                localizedSubtitle: "扫描 PC 端 5 分钟配对二维码",
                icon: UIApplicationShortcutIcon(systemImageName: "qrcode.viewfinder")
            )
        )

        UIApplication.shared.shortcutItems = items
    }

    @discardableResult
    func handle(shortcutItem: UIApplicationShortcutItem) -> Bool {
        if shortcutItem.type == Self.scanType {
            pendingAction = .scanQR
            return true
        }
        if shortcutItem.type == Self.connectType,
           let idStr = shortcutItem.userInfo?["profileId"] as? String,
           let uuid = UUID(uuidString: idStr) {
            pendingAction = .connect(profileId: uuid)
            return true
        }
        return false
    }
}

final class DshSceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        if let item = connectionOptions.shortcutItem {
            Task { @MainActor in
                QuickActionsManager.shared.handle(shortcutItem: item)
            }
        }
    }

    func windowScene(
        _ windowScene: UIWindowScene,
        performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        Task { @MainActor in
            let handled = QuickActionsManager.shared.handle(shortcutItem: shortcutItem)
            completionHandler(handled)
        }
    }
}

final class DshAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        if let item = options.shortcutItem {
            Task { @MainActor in
                QuickActionsManager.shared.handle(shortcutItem: item)
            }
        }
        let cfg = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
        cfg.delegateClass = DshSceneDelegate.self
        return cfg
    }
}
