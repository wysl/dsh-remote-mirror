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

    // Freely placeable & persisted mini control handle (defaults to top-right edge, out of composer/sidebar way)
    @AppStorage("dsh_rm_handle_x") private var handleXFraction: Double = 0.96
    @AppStorage("dsh_rm_handle_y") private var handleYFraction: Double = 0.08
    @AppStorage("dsh_rm_handle_stealth") private var stealthHandle: Bool = false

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
            let isLandscape = geo.size.width > geo.size.height
            let deviceLabel = WebController.detectDeviceTierLabel(width: geo.size.width, height: geo.size.height)

            ZStack {
                // Background matched seamlessly to DSH's live theme color
                webController.statusBarColor
                    .ignoresSafeArea()

                // Main full-PC WebView filling safe area cleanly & shrinking automatically above keyboard
                DesktopWebView(
                    entryUrl: entryUrl,
                    targetHost: profile.baseURL?.host,
                    allowSelfSignedForTargetHost: profile.allowSelfSigned,
                    initialDesktopWidth: profile.desktopWidth,
                    initialLayoutMode: profile.layoutMode,
                    screenSizePt: geo.size,
                    controller: webController,
                    onLogout: onExit
                )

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

                // Native Error Recovery Overlay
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
                    Color.black.opacity(0.32)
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
                    controlHudCard(deviceLabel: deviceLabel, isLandscape: isLandscape)
                        .transition(.scale(scale: 0.92).combined(with: .opacity))
                        .zIndex(20)
                }

                // Ultra-compact freely placeable mini control handle (snaps cleanly to any edge/corner)
                miniHandle(in: geo.size)
                    .zIndex(15)
            }
            .onChange(of: geo.size) { _, newSize in
                webController.syncMetrics(width: newSize.width, height: newSize.height)
            }
        }
        .preferredColorScheme(webController.isDarkPage ? .dark : .light)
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

    // MARK: - Ultra-Compact Freely-Placeable Mini Handle
    private func miniHandle(in size: CGSize) -> some View {
        let safeW = max(size.width, 320)
        let safeH = max(size.height, 320)
        let marginX: CGFloat = stealthHandle ? 6 : 16
        let marginY: CGFloat = 18

        let clampedX = max(marginX, min(safeW - marginX, safeW * CGFloat(handleXFraction)))
        let clampedY = max(marginY, min(safeH - marginY, safeH * CGFloat(handleYFraction)))
        let isDark = webController.isDarkPage

        return Button {
            hapticLight.impactOccurred()
            withAnimation(.spring(response: 0.26, dampingFraction: 0.84)) {
                showHud.toggle()
            }
        } label: {
            if stealthHandle {
                // Ultra-thin edge grip bar (virtually zero visual footprint)
                Capsule()
                    .fill(isDark ? Color.white.opacity(0.45) : Color.black.opacity(0.28))
                    .frame(width: 6, height: 34)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 6)
                    .contentShape(Rectangle())
            } else {
                // Compact 26x26 translucent dot button
                ZStack {
                    Circle()
                        .fill(isDark ? Color(red: 0.09, green: 0.13, blue: 0.24).opacity(0.78) : Color.white.opacity(0.84))
                        .frame(width: 26, height: 26)
                        .overlay(
                            Circle()
                                .strokeBorder(isDark ? Color.white.opacity(0.28) : Color.black.opacity(0.16), lineWidth: 0.8)
                        )
                        .shadow(color: .black.opacity(isDark ? 0.35 : 0.14), radius: 5, y: 2)

                    Image(systemName: showTrackpad ? "cursorarrow.motionlines" : "ellipsis")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(isDark ? Color.white : Color(red: 0.1, green: 0.14, blue: 0.24))

                    // Tiny status indicator dot on corner
                    Circle()
                        .fill(webController.isOnline ? Color.green : Color.pink)
                        .frame(width: 5.5, height: 5.5)
                        .offset(x: 9, y: -9)
                }
                .opacity(showHud || isDragging ? 0.98 : 0.62)
            }
        }
        .buttonStyle(.plain)
        .position(x: clampedX + dragOffset.width, y: clampedY + dragOffset.height)
        .gesture(
            DragGesture(minimumDistance: 5)
                .onChanged { value in
                    isDragging = true
                    dragOffset = value.translation
                }
                .onEnded { value in
                    let finalX = max(marginX, min(safeW - marginX, clampedX + value.translation.width))
                    let finalY = max(marginY, min(safeH - marginY, clampedY + value.translation.height))

                    // Snap cleanly to the nearest of the 4 edges (left / right / top / bottom)
                    let distLeft = finalX
                    let distRight = safeW - finalX
                    let distTop = finalY
                    let distBottom = safeH - finalY
                    let minEdge = min(distLeft, distRight, distTop, distBottom)

                    var snappedX = finalX
                    var snappedY = finalY
                    if minEdge == distLeft {
                        snappedX = marginX
                    } else if minEdge == distRight {
                        snappedX = safeW - marginX
                    } else if minEdge == distTop {
                        snappedY = marginY
                    } else {
                        snappedY = safeH - marginY
                    }

                    withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
                        handleXFraction = Double(snappedX / safeW)
                        handleYFraction = Double(snappedY / safeH)
                        dragOffset = .zero
                        isDragging = false
                    }
                    hapticLight.impactOccurred()
                }
        )
    }

    // MARK: - Compact Liquid Glass Control HUD
    private func controlHudCard(deviceLabel: String, isLandscape: Bool) -> some View {
        let pct = Int((webController.currentScale * 100).rounded())

        return VStack(alignment: .leading, spacing: 12) {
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
                    Text("\(deviceLabel) · \(isLandscape ? "横屏" : "竖屏") \(webController.effectiveWidth)px (\(pct)%)")
                        .font(.caption2)
                        .foregroundStyle(.cyan.opacity(0.9))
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

            // Quick 1-tap Sidebar & Trackpad Row
            HStack(spacing: 8) {
                Button {
                    hapticLight.impactOccurred()
                    webController.toggleSidebar()
                    withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                        showHud = false
                    }
                } label: {
                    Label("收起/展开侧栏", systemImage: "sidebar.left")
                        .font(.caption.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .frame(height: 36)
                        .background(Color.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                        .foregroundStyle(.white)
                }

                Button {
                    hapticLight.impactOccurred()
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.85)) {
                        showTrackpad.toggle()
                        showHud = false
                    }
                } label: {
                    Label(showTrackpad ? "关触控板" : "虚拟触控板", systemImage: "cursorarrow.motionlines")
                        .font(.caption.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .frame(height: 36)
                        .background(
                            showTrackpad ? Color.cyan.opacity(0.36) : Color.cyan.opacity(0.22),
                            in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                        )
                        .foregroundStyle(.white)
                }
            }

            // Adaptive iPhone 14/15/16 Layout Modes
            VStack(alignment: .leading, spacing: 6) {
                Text("iPhone 布局模式")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white.opacity(0.72))
                HStack(spacing: 6) {
                    viewModeBtn("智能并排", mode: "smart", icon: "sparkles")
                    viewModeBtn("宽屏", mode: "wide", icon: "rectangle.split.2x1")
                    viewModeBtn("完整 PC", mode: "desktop", icon: "desktopcomputer")
                    viewModeBtn("1:1", mode: "native", icon: "1.square")
                }
            }

            // Control button placement presets + stealth mode
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text("控制钮位置（也可直接拖到四边任意处）")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.white.opacity(0.72))
                    Spacer()
                }
                HStack(spacing: 6) {
                    posPresetBtn("左上", x: 0.04, y: 0.06)
                    posPresetBtn("右上", x: 0.96, y: 0.06)
                    posPresetBtn("左下", x: 0.04, y: 0.94)
                    posPresetBtn("右下", x: 0.96, y: 0.94)
                    Button {
                        hapticLight.impactOccurred()
                        stealthHandle.toggle()
                    } label: {
                        Text(stealthHandle ? "圆点" : "极简条")
                            .font(.caption2.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .frame(height: 30)
                            .background(stealthHandle ? Color.cyan.opacity(0.34) : Color.white.opacity(0.1), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                            .foregroundStyle(.white)
                    }
                }
            }

            // Shortcuts
            VStack(alignment: .leading, spacing: 6) {
                Text("PC 快捷键")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white.opacity(0.72))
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
        .frame(maxWidth: 368)
        .background(Color(red: 0.07, green: 0.10, blue: 0.18).opacity(0.93), in: RoundedRectangle(cornerRadius: 26, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 26, style: .continuous)
                .strokeBorder(Color.white.opacity(0.22), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.45), radius: 28, y: 12)
        .padding(.horizontal, 16)
    }

    private func posPresetBtn(_ title: String, x: Double, y: Double) -> some View {
        Button {
            hapticLight.impactOccurred()
            withAnimation(.spring(response: 0.28, dampingFraction: 0.8)) {
                handleXFraction = x
                handleYFraction = y
            }
        } label: {
            Text(title)
                .font(.caption2.weight(.semibold))
                .frame(maxWidth: .infinity)
                .frame(height: 30)
                .background(Color.white.opacity(0.11), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                .foregroundStyle(.white)
        }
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
            var updated = profile
            updated.layoutMode = mode
            onUpdateProfile(updated)
        } label: {
            VStack(spacing: 3) {
                Image(systemName: icon)
                    .font(.system(size: 13, weight: .semibold))
                Text(title)
                    .font(.caption2.weight(.semibold))
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            .frame(height: 44)
            .background(active ? Color.cyan.opacity(0.34) : Color.white.opacity(0.1), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .strokeBorder(active ? Color.cyan.opacity(0.85) : Color.clear, lineWidth: 1)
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
        .background(Color(red: 0.07, green: 0.10, blue: 0.18).opacity(0.94), in: RoundedRectangle(cornerRadius: 26, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 26, style: .continuous)
                .strokeBorder(Color.white.opacity(0.22), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.5), radius: 24)
        .padding(20)
    }
}
