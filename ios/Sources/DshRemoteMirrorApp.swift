import SwiftUI

struct ActiveSession: Identifiable {
    let id = UUID()
    let profile: ServerProfile
    let entryUrl: URL
}

@main
struct DshRemoteMirrorApp: App {
    @StateObject private var store = ServerStore()
    @State private var activeSession: ActiveSession?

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
                    .id(session.profile.id)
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
        }
    }
}
