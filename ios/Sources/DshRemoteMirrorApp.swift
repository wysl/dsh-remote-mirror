import SwiftUI

struct ActiveSession: Identifiable {
    let id = UUID()
    let profile: ServerProfile
    let entryUrl: URL
}

@main
struct DshRemoteMirrorApp: App {
    @AppStorage("dsh_rm_auto_connect_last") private var autoConnectLast: Bool = false
    @StateObject private var store = ServerStore()
    @State private var activeSession: ActiveSession?
    @State private var didCheckAutoConnect = false

    var body: some Scene {
        WindowGroup {
            ZStack {
                if let session = activeSession {
                    WorkspaceView(
                        profile: session.profile,
                        entryUrl: session.entryUrl,
                        onUpdateProfile: { updated in
                            store.upsert(updated)
                            activeSession = ActiveSession(profile: updated, entryUrl: session.entryUrl)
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
                    HomeView(store: store) { profile, url in
                        withAnimation(.easeInOut(duration: 0.22)) {
                            activeSession = ActiveSession(profile: profile, entryUrl: url)
                        }
                    }
                    .transition(.opacity)
                }
            }
            .onAppear {
                guard !didCheckAutoConnect else { return }
                didCheckAutoConnect = true
                if autoConnectLast,
                   let recent = store.profiles.sorted(by: { ($0.lastConnectedAt ?? .distantPast) > ($1.lastConnectedAt ?? .distantPast) }).first,
                   let url = recent.baseURL {
                    store.markConnected(recent)
                    activeSession = ActiveSession(profile: recent, entryUrl: url)
                }
            }
        }
    }
}
