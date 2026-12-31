import SwiftUI

struct ActiveSession: Identifiable {
    let id = UUID()
    let profile: ServerProfile
    let entryUrl: URL
}

@main
struct DshRemoteMirrorApp: App {
    @UIApplicationDelegateAdaptor(DshAppDelegate.self) private var appDelegate
    @AppStorage("dsh_rm_auto_connect_last") private var autoConnectLast: Bool = false
    @StateObject private var store = ServerStore()
    @ObservedObject private var quickActions = QuickActionsManager.shared
    @State private var activeSession: ActiveSession?
    @State private var didCheckAutoConnect = false
    @State private var openScannerRequest = false

    var body: some Scene {
        WindowGroup {
            ZStack {
                if let session = activeSession {
                    WorkspaceView(
                        store: store,
                        profile: session.profile,
                        entryUrl: session.entryUrl,
                        onUpdateProfile: { updated in
                            store.upsert(updated)
                            activeSession = ActiveSession(profile: updated, entryUrl: session.entryUrl)
                        },
                        onSwitchEndpoint: { newUrl in
                            store.markConnected(session.profile)
                            activeSession = ActiveSession(profile: session.profile, entryUrl: newUrl)
                        },
                        onSwitchHost: { nextProfile, nextUrl in
                            store.markConnected(nextProfile)
                            withAnimation(.easeInOut(duration: 0.2)) {
                                activeSession = ActiveSession(profile: nextProfile, entryUrl: nextUrl)
                            }
                        },
                        onExit: {
                            withAnimation(.easeInOut(duration: 0.22)) {
                                activeSession = nil
                            }
                        }
                    )
                    .id("\(session.profile.id.uuidString)|\(session.entryUrl.absoluteString)")
                    .transition(.opacity)
                } else {
                    HomeView(store: store, openScannerRequest: $openScannerRequest) { profile, url in
                        withAnimation(.easeInOut(duration: 0.22)) {
                            activeSession = ActiveSession(profile: profile, entryUrl: url)
                        }
                    }
                    .transition(.opacity)
                }
            }
            .onAppear {
                QuickActionsManager.shared.syncShortcuts(from: store.profiles)
                if let pending = quickActions.pendingAction {
                    consumeQuickAction(pending)
                    return
                }
                guard !didCheckAutoConnect else { return }
                didCheckAutoConnect = true
                if autoConnectLast,
                   let recent = store.profiles.sorted(by: { ($0.lastConnectedAt ?? .distantPast) > ($1.lastConnectedAt ?? .distantPast) }).first,
                   let url = store.bestOnlineURL(for: recent) {
                    store.markConnected(recent)
                    activeSession = ActiveSession(profile: recent, entryUrl: url)
                }
            }
            .onChange(of: store.profiles) { _, newProfiles in
                QuickActionsManager.shared.syncShortcuts(from: newProfiles)
            }
            .onChange(of: quickActions.pendingAction) { _, action in
                if let action {
                    consumeQuickAction(action)
                }
            }
        }
    }

    private func consumeQuickAction(_ action: QuickActionTarget) {
        quickActions.pendingAction = nil
        didCheckAutoConnect = true
        switch action {
        case .scanQR:
            activeSession = nil
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                openScannerRequest = true
            }
        case .connect(let profileId):
            guard let target = store.profiles.first(where: { $0.id == profileId }) else { return }
            Task {
                await store.ping(target)
                guard let url = store.bestOnlineURL(for: target) else { return }
                store.markConnected(target)
                withAnimation(.easeInOut(duration: 0.2)) {
                    activeSession = ActiveSession(profile: target, entryUrl: url)
                }
            }
        }
    }
}
