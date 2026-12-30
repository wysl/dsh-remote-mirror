import SwiftUI

struct WorkspaceView: View {
    let profile: ServerProfile
    let entryUrl: URL
    let onUpdateProfile: (ServerProfile) -> Void
    let onExit: () -> Void

    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var webController = WebController()

    @State private var showHud = false
    @State private var showTrackpad = false
    @State private var keepScreenAwake: Bool

    // Edge-docked draggable floating capsule position
    @State private var capsuleOnRight = true
    @State private var capsuleYFraction: CGFloat = 0.62
    @State private var dragOffset: CGSize = .zero
    @State private var isDragging = false

    private let widthPresets = [1180, 1280, 1366, 1440, 1680]
    private let hapticLight = UIImpactFeedbackGenerator(style: .light)

    init(
        profile: ServerProfile,
        entryUrl: URL,
        onUpdateProfile: @escaping (ServerProfile) -> Void,
        onExit: @escaping () -> Void
    ) {
        self.profile = profile
        self.entryUrl = entryUrl
        self.onUpdateProfile = onUpdateProfile
        self.onExit = onExit
        _keepScreenAwake = State(initialValue: profile.keepScreenAwake)
    }

    var body: some View {
        GeometryReader { geo in
            ZStack {
                // Background matched seamlessly to DSH's active theme color (clean status bar + home indicator)
                webController.statusBarColor
                    .ignoresSafeArea()

                // Main full-PC WebView filling safe area cleanly
                DesktopWebView(
                    entryUrl: entryUrl,
                    targetHost: profile.baseURL?.host,
                    allowSelfSignedForTargetHost: profile.allowSelfSigned,
                    initialDesktopWidth: profile.desktopWidth,
                    controller: webController,
                    onLogout: onExit
                )
                .ignoresSafeArea(.container, edges: [.bottom])

                // Top hairline loading progress bar
                if webController.isLoading && webController.estimatedProgress < 0.98 {
                    VStack(spacing: 0) {
                        ProgressView(value: max(0.08, webController.estimatedProgress))
                            .progressViewStyle(.linear)
                            .tint(.cyan)
                            .scaleEffect(x: 1, y: 0.75, anchor: .top)
                        Spacer()
                    }
                    .allowsHitTesting(false)
                }

                // Native Error Recovery Overlay (never black screen)
                if let errorMsg = webController.errorMessage {
                    errorOverlay(message: errorMsg, hint: webController.errorHint)
                        .transition(.opacity.combined(with: .scale(scale: 0.96)))
                }

                // Virtual Mac-style Trackpad docked cleanly at bottom
                if showTrackpad {
                    VStack {
                        Spacer()
                        VirtualTrackpadView(webController: webController) {
                            withAnimation(.spring(response: 0.3, dampingFraction: 0.85)) {
                                showTrackpad = false
                            }
                        }
                    }
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                }

                // Dismiss backdrop when HUD is open
                if showHud {
                    Color.black.opacity(0.28)
                        .ignoresSafeArea()
                        .onTapGesture {
                            withAnimation(.spring(response: 0.28, dampingFraction: 0.85)) {
                                showHud = false
                            }
                        }
                        .transition(.opacity)
                }

                // Expanded Liquid Glass Control HUD
                if showHud {
                    controlHudCard
                        .transition(.scale(scale: 0.92).combined(with: .opacity))
                        .zIndex(20)
                }

                // Edge-collapsible draggable Liquid Glass Capsule
                edgeCapsule(in: geo.size)
                    .zIndex(15)
            }
        }
        .onAppear {
            UIApplication.shared.isIdleTimerDisabled = keepScreenAwake
        }
        .onDisappear {
            UIApplication.shared.isIdleTimerDisabled = false
        }
        .onChange(of: keepScreenAwake) { _, newValue in
            UIApplication.shared.isIdleTimerDisabled = newValue
            var updated = profile
            updated.keepScreenAwake = newValue
            onUpdateProfile(updated)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                webController.checkHealth()
            }
        }
    }

    // MARK: - Edge-Collapsible Floating Capsule
    private func edgeCapsule(in size: CGSize) -> some View {
        let safeWidth = max(size.width, 320)
        let safeHeight = max(size.height, 480)
        let baseX: CGFloat = capsuleOnRight ? (safeWidth - 22) : 22
        let baseY: CGFloat = max(90, min(safeHeight - 130, safeHeight * capsuleYFraction))

        return Button {
            hapticLight.impactOccurred()
            withAnimation(.spring(response: 0.28, dampingFraction: 0.82)) {
                showHud.toggle()
            }
        } label: {
            VStack(spacing: 5) {
                Circle()
                    .fill(webController.isOnline ? Color.green : Color.pink)
                    .frame(width: 7, height: 7)
                    .shadow(color: (webController.isOnline ? Color.green : Color.pink).opacity(0.8), radius: 4)
                Image(systemName: showTrackpad ? "cursorarrow.motionlines" : "slider.horizontal.3")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.white)
            }
            .frame(width: 34, height: 54)
            .background(.ultraThinMaterial, in: Capsule())
            .overlay(
                Capsule()
                    .strokeBorder(Color.white.opacity(0.28), lineWidth: 1)
            )
            .shadow(color: .black.opacity(0.35), radius: 12, y: 4)
            .opacity(showHud || isDragging ? 0.98 : 0.72)
        }
        .buttonStyle(.plain)
        .position(x: baseX + dragOffset.width, y: baseY + dragOffset.height)
        .gesture(
            DragGesture(minimumDistance: 6)
                .onChanged { value in
                    isDragging = true
                    dragOffset = value.translation
                }
                .onEnded { value in
                    let finalX = baseX + value.translation.width
                    let finalY = baseY + value.translation.height
                    withAnimation(.spring(response: 0.34, dampingFraction: 0.78)) {
                        capsuleOnRight = finalX >= safeWidth / 2
                        capsuleYFraction = max(0.16, min(0.82, finalY / safeHeight))
                        dragOffset = .zero
                        isDragging = false
                    }
                    hapticLight.impactOccurred()
                }
        )
    }

    // MARK: - Compact Liquid Glass Control HUD
    private var controlHudCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            // Header
            HStack(spacing: 10) {
                Circle()
                    .fill(webController.isOnline ? Color.green : Color.pink)
                    .frame(width: 9, height: 9)
                VStack(alignment: .leading, spacing: 2) {
                    Text(profile.name)
                        .font(.headline)
                        .foregroundStyle(.white)
                        .lineLimit(1)
                    Text(profile.displayHost)
                        .font(.caption)
                        .foregroundStyle(.white.opacity(0.65))
                        .lineLimit(1)
                }
                Spacer()

                HStack(spacing: 6) {
                    hudIconBtn("chevron.left", disabled: !webController.canGoBack) { webController.goBack() }
                    hudIconBtn("chevron.right", disabled: !webController.canGoForward) { webController.goForward() }
                    hudIconBtn("arrow.clockwise", disabled: false) { webController.reload() }
                }
            }

            Divider().overlay(Color.white.opacity(0.16))

            // View Modes
            VStack(alignment: .leading, spacing: 7) {
                Text("视口缩放模式")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white.opacity(0.7))
                HStack(spacing: 8) {
                    viewModeBtn("全览", mode: "fit", icon: "aspectratio")
                    viewModeBtn("舒适", mode: "readable", icon: "textformat.size.larger")
                    viewModeBtn("1:1 像素", mode: "native", icon: "1.square")
                }
            }

            // Desktop Logical Width Presets
            VStack(alignment: .leading, spacing: 7) {
                Text("PC 逻辑宽度 (px)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white.opacity(0.7))
                HStack(spacing: 6) {
                    ForEach(widthPresets, id: \.self) { w in
                        Button {
                            hapticLight.impactOccurred()
                            webController.setViewportWidth(w)
                            var updated = profile
                            updated.desktopWidth = w
                            onUpdateProfile(updated)
                        } label: {
                            Text("\(w)")
                                .font(.caption.weight(.semibold))
                                .frame(maxWidth: .infinity)
                                .frame(height: 32)
                                .background(
                                    webController.viewportWidth == w ? Color.cyan.opacity(0.32) : Color.white.opacity(0.1),
                                    in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .strokeBorder(webController.viewportWidth == w ? Color.cyan.opacity(0.8) : Color.clear, lineWidth: 1)
                                )
                                .foregroundStyle(.white)
                        }
                    }
                }
            }

            // Precision Trackpad + Shortcuts
            VStack(alignment: .leading, spacing: 7) {
                Text("PC 精准操控与快捷键")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white.opacity(0.7))

                Button {
                    hapticLight.impactOccurred()
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.85)) {
                        showTrackpad.toggle()
                        showHud = false
                    }
                } label: {
                    HStack {
                        Image(systemName: "cursorarrow.motionlines")
                        Text(showTrackpad ? "关闭虚拟触控板" : "开启虚拟触控板（指针 · 悬停 · 右键 · 滚轮）")
                            .font(.subheadline.weight(.semibold))
                        Spacer()
                        Image(systemName: showTrackpad ? "checkmark.circle.fill" : "chevron.right")
                    }
                    .padding(.horizontal, 12)
                    .frame(height: 40)
                    .background(
                        showTrackpad ? Color.cyan.opacity(0.32) : Color.white.opacity(0.14),
                        in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                    )
                    .foregroundStyle(.white)
                }

                HStack(spacing: 6) {
                    keyChip("Esc") { webController.sendKey("Escape") }
                    keyChip("Tab") { webController.sendKey("Tab") }
                    keyChip("Enter") { webController.sendKey("Enter") }
                    keyChip("⌘C") { webController.sendKey("c", ctrl: true, meta: true) }
                    keyChip("⌘V") { webController.sendKey("v", ctrl: true, meta: true) }
                    keyChip("⌘K") { webController.sendKey("k", ctrl: true, meta: true) }
                }
            }

            Divider().overlay(Color.white.opacity(0.16))

            // Footer options
            HStack(spacing: 10) {
                Toggle(isOn: $keepScreenAwake) {
                    Label("常亮", systemImage: "sun.max.fill")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.white)
                }
                .toggleStyle(.button)
                .tint(.cyan)

                Spacer()

                Button {
                    showHud = false
                    onExit()
                } label: {
                    Label("主机列表", systemImage: "rectangle.stack")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 12)
                        .frame(height: 34)
                        .background(Color.white.opacity(0.14), in: Capsule())
                        .foregroundStyle(.white)
                }

                Button {
                    showHud = false
                    webController.logout()
                } label: {
                    Image(systemName: "rectangle.portrait.and.arrow.right")
                        .font(.caption.bold())
                        .frame(width: 34, height: 34)
                        .background(Color.pink.opacity(0.24), in: Circle())
                        .foregroundStyle(Color.pink.opacity(0.95))
                }
            }
        }
        .padding(18)
        .frame(maxWidth: 360)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 26, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 26, style: .continuous)
                .strokeBorder(Color.white.opacity(0.24), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.45), radius: 28, y: 12)
        .padding(.horizontal, 16)
    }

    private func hudIconBtn(_ icon: String, disabled: Bool, action: @escaping () -> Void) -> some View {
        Button {
            hapticLight.impactOccurred()
            action()
        } label: {
            Image(systemName: icon)
                .font(.system(size: 13, weight: .semibold))
                .frame(width: 32, height: 32)
                .background(Color.white.opacity(0.12), in: Circle())
                .foregroundStyle(.white.opacity(disabled ? 0.35 : 0.95))
        }
        .disabled(disabled)
    }

    private func viewModeBtn(_ title: String, mode: String, icon: String) -> some View {
        let active = webController.viewMode == mode
        return Button {
            hapticLight.impactOccurred()
            webController.setViewMode(mode)
        } label: {
            Label(title, systemImage: icon)
                .font(.caption.weight(.semibold))
                .frame(maxWidth: .infinity)
                .frame(height: 36)
                .background(active ? Color.cyan.opacity(0.32) : Color.white.opacity(0.1), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                        .strokeBorder(active ? Color.cyan.opacity(0.8) : Color.clear, lineWidth: 1)
                )
                .foregroundStyle(.white)
        }
    }

    private func keyChip(_ title: String, action: @escaping () -> Void) -> some View {
        Button {
            hapticLight.impactOccurred()
            action()
        } label: {
            Text(title)
                .font(.caption2.weight(.bold))
                .frame(maxWidth: .infinity)
                .frame(height: 32)
                .background(Color.white.opacity(0.11), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                .foregroundStyle(.white)
        }
    }

    // MARK: - Error Recovery Card
    private func errorOverlay(message: String, hint: String?) -> some View {
        VStack(spacing: 16) {
            Image(systemName: webController.isSslError ? "lock.trianglebadge.exclamationmark.fill" : "wifi.exclamationmark")
                .font(.system(size: 40))
                .foregroundStyle(webController.isSslError ? .orange : .pink)

            Text("无法连接到 PC 端 DSH")
                .font(.title3.bold())
                .foregroundStyle(.white)

            Text(message)
                .font(.caption)
                .foregroundStyle(.white.opacity(0.75))
                .multilineTextAlignment(.center)

            if let hint {
                Text(hint)
                    .font(.footnote)
                    .foregroundStyle(.cyan.opacity(0.95))
                    .multilineTextAlignment(.center)
                    .padding(12)
                    .background(Color.cyan.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }

            HStack(spacing: 10) {
                Button {
                    onExit()
                } label: {
                    Text("返回主机列表")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .frame(height: 44)
                        .background(Color.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .foregroundStyle(.white)
                }

                Button {
                    webController.load(url: entryUrl)
                } label: {
                    Text("重新连接")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .frame(height: 44)
                        .background(
                            LinearGradient(colors: [.cyan, .indigo], startPoint: .leading, endPoint: .trailing),
                            in: RoundedRectangle(cornerRadius: 14, style: .continuous)
                        )
                        .foregroundStyle(.black)
                }
            }
        }
        .padding(22)
        .frame(maxWidth: 360)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 26, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 26, style: .continuous)
                .strokeBorder(Color.white.opacity(0.22), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.5), radius: 24)
        .padding(20)
    }
}
