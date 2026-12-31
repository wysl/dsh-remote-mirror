import SwiftUI

private enum ControlSheetTab: String, CaseIterable {
    case controls = "操控"
    case network = "线路"
    case settings = "设置"
}

struct WorkspaceView: View {
    @ObservedObject var store: ServerStore
    let profile: ServerProfile
    let entryUrl: URL
    let onUpdateProfile: (ServerProfile) -> Void
    let onSwitchEndpoint: (URL) -> Void
    let onSwitchHost: (ServerProfile, URL) -> Void
    let onExit: () -> Void

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @StateObject private var webController = WebController()

    @State private var showControlsSheet = false
    @State private var controlTab: ControlSheetTab = .controls
    @State private var showTrackpad = false
    @State private var keepScreenAwake: Bool
    @State private var lastBackgroundAt: Date?

    // Handle style: "hidden" (default — zero extra bars, right-edge swipe left opens console),
    // "edge" (distinct frosted chevron pull-tab, never mistaken for a scrollbar), "dot" (28x28)
    @AppStorage("dsh_rm_handle_style_v2") private var handleStyle: String = "hidden"
    @AppStorage("dsh_rm_handle_x") private var handleXFraction: Double = 0.99
    @AppStorage("dsh_rm_handle_y") private var handleYFraction: Double = 0.78
    @AppStorage("dsh_rm_auto_collapse_input") private var autoCollapseOnInput: Bool = true

    @State private var dragOffset: CGSize = .zero
    @State private var isDragging = false

    private let widthPresets = [1180, 1280, 1366, 1440, 1680]
    private let hapticLight = UIImpactFeedbackGenerator(style: .light)

    init(
        store: ServerStore,
        profile: ServerProfile,
        entryUrl: URL,
        onUpdateProfile: @escaping (ServerProfile) -> Void,
        onSwitchEndpoint: @escaping (URL) -> Void,
        onSwitchHost: @escaping (ServerProfile, URL) -> Void,
        onExit: @escaping () -> Void
    ) {
        self.store = store
        self.profile = profile
        self.entryUrl = entryUrl
        self.onUpdateProfile = onUpdateProfile
        self.onSwitchEndpoint = onSwitchEndpoint
        self.onSwitchHost = onSwitchHost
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
                    profile: profile,
                    entryUrl: entryUrl,
                    targetHost: entryUrl.host ?? profile.baseURL?.host,
                    allowSelfSignedForTargetHost: profile.allowSelfSigned,
                    initialDesktopWidth: profile.desktopWidth,
                    initialLayoutMode: profile.layoutMode,
                    initialAutoCollapseOnInput: autoCollapseOnInput,
                    screenSizePt: geo.size,
                    controller: webController,
                    onOpenControls: { showControlsSheet = true },
                    onLogout: onExit
                )

                // Top non-blocking banners (foreground reconnect / failover + download toast)
                VStack(spacing: 8) {
                    if let notice = webController.downloadNotice {
                        HStack(spacing: 8) {
                            Image(systemName: webController.downloadIsError ? "exclamationmark.triangle.fill" : "arrow.down.circle.fill")
                                .foregroundStyle(webController.downloadIsError ? .red : .accentColor)
                            Text(notice)
                                .font(.caption.weight(.medium))
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .background(.ultraThinMaterial, in: Capsule())
                        .shadow(color: .black.opacity(0.14), radius: 8, y: 2)
                        .transition(.move(edge: .top).combined(with: .opacity))
                    }

                    if let banner = webController.reconnectBanner {
                        HStack(spacing: 10) {
                            Image(systemName: "wifi.exclamationmark")
                                .foregroundStyle(.orange)
                            Text(banner)
                                .font(.caption.weight(.medium))
                                .lineLimit(1)
                            Spacer(minLength: 4)
                            if let altUrl = webController.suggestedFallbackUrl {
                                Button("切至 \(webController.suggestedFallbackLabel ?? "备用线路")") {
                                    hapticLight.impactOccurred()
                                    onSwitchEndpoint(altUrl)
                                }
                                .font(.caption.weight(.semibold))
                                .buttonStyle(.borderedProminent)
                                .controlSize(.mini)
                            } else {
                                Button("重连") {
                                    hapticLight.impactOccurred()
                                    webController.reload()
                                }
                                .font(.caption.weight(.semibold))
                                .buttonStyle(.borderedProminent)
                                .controlSize(.mini)
                            }
                            Button {
                                webController.reconnectBanner = nil
                            } label: {
                                Image(systemName: "xmark")
                                    .font(.caption2.weight(.bold))
                                    .foregroundStyle(.secondary)
                            }
                            .buttonStyle(.plain)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .shadow(color: .black.opacity(0.16), radius: 10, y: 3)
                        .padding(.horizontal, 12)
                        .transition(.move(edge: .top).combined(with: .opacity))
                    }

                    Spacer()
                }
                .padding(.top, 8)
                .zIndex(20)

                // Top hairline loading progress bar
                if webController.isLoading && webController.estimatedProgress < 0.98 {
                    VStack(spacing: 0) {
                        ProgressView(value: max(0.08, webController.estimatedProgress))
                            .progressViewStyle(.linear)
                            .scaleEffect(x: 1, y: 0.75, anchor: .top)
                        Spacer()
                    }
                    .allowsHitTesting(false)
                }

                // Native HIG Error Recovery Surface
                if let errorMsg = webController.errorMessage {
                    errorOverlay(message: errorMsg, hint: webController.errorHint)
                        .transition(.opacity)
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

                // Subtle mini edge control handle (can be hidden completely — right-edge swipe left always opens sheet!)
                if handleStyle != "hidden" {
                    miniHandle(in: geo.size)
                        .zIndex(15)
                }
            }
            // Only re-sync viewport metrics on true orientation / width changes, NEVER on keyboard show/hide
            .onChange(of: geo.size.width) { _, _ in
                webController.syncMetrics(width: geo.size.width, height: geo.size.height)
            }
            .sheet(isPresented: $showControlsSheet) {
                controlsSheet(deviceLabel: deviceLabel, isLandscape: isLandscape)
                    .presentationDetents([.medium, .large])
                    .presentationDragIndicator(.visible)
            }
        }
        // Keyboard avoidance is handled smoothly inside UIKit's KeyboardAvoidingWebContainer
        // using Apple's exact keyboard animation curve so SwiftUI never thrashes WKWebView layout.
        .ignoresSafeArea(.keyboard)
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
        .onChange(of: autoCollapseOnInput) { _, newValue in
            webController.setAutoCollapseOnInput(newValue)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background {
                lastBackgroundAt = Date()
            } else if phase == .active {
                let wasBackgrounded = lastBackgroundAt != nil
                lastBackgroundAt = nil
                if wasBackgrounded {
                    Task {
                        await webController.verifyAndRecoverAfterForeground(
                            currentUrl: entryUrl,
                            profile: profile,
                            store: store
                        )
                    }
                } else {
                    webController.checkHealth()
                }
            }
        }
        .alert(item: $webController.certMismatch) { event in
            Alert(
                title: Text("安全警告：证书指纹已变化"),
                message: Text(
                    "主机 \(event.hostKey) 返回的自签证书与首次固定指纹不一致！\n\n" +
                    "已固定指纹：\n\(CertificatePinStore.shortFingerprint(event.expectedSha256))\n\n" +
                    "新收到指纹：\n\(CertificatePinStore.shortFingerprint(event.receivedSha256))\n\n" +
                    "若非你本人在 PC 端重新生成过证书，请立即取消以防范公共网络中间人攻击。"
                ),
                primaryButton: .destructive(Text("确认更新指纹并重连")) {
                    CertificatePinStore.shared.acceptNewPin(
                        hostKey: event.hostKey,
                        sha256: event.receivedSha256,
                        subject: event.subject
                    )
                    webController.load(url: entryUrl, profile: profile)
                },
                secondaryButton: .cancel(Text("保持拦截（推荐）"))
            )
        }
    }

    // MARK: - Subtle Floating Handle (Visual: compact; Hit Target: guaranteed 44x44pt per Apple HIG)
    private func miniHandle(in size: CGSize) -> some View {
        let safeW = max(size.width, 320)
        let safeH = max(size.height, 320)
        let isEdgeGrip = handleStyle == "edge"
        let marginX: CGFloat = isEdgeGrip ? 9 : 22
        let marginY: CGFloat = 22

        let clampedX = max(marginX, min(safeW - marginX, safeW * CGFloat(handleXFraction)))
        let clampedY = max(marginY, min(safeH - marginY, safeH * CGFloat(handleYFraction)))
        let isDark = webController.isDarkPage
        let onLeftEdge = clampedX < safeW * 0.5

        return Button {
            hapticLight.impactOccurred()
            showControlsSheet = true
        } label: {
            Group {
                if isEdgeGrip {
                    ZStack {
                        Group {
                            if reduceTransparency {
                                UnevenRoundedRectangle(
                                    topLeadingRadius: onLeftEdge ? 0 : 9,
                                    bottomLeadingRadius: onLeftEdge ? 0 : 9,
                                    bottomTrailingRadius: onLeftEdge ? 9 : 0,
                                    topTrailingRadius: onLeftEdge ? 9 : 0
                                )
                                .fill(Color(.secondarySystemBackground))
                            } else {
                                UnevenRoundedRectangle(
                                    topLeadingRadius: onLeftEdge ? 0 : 9,
                                    bottomLeadingRadius: onLeftEdge ? 0 : 9,
                                    bottomTrailingRadius: onLeftEdge ? 9 : 0,
                                    topTrailingRadius: onLeftEdge ? 9 : 0
                                )
                                .fill(.regularMaterial)
                            }
                        }
                        .frame(width: 18, height: 36)
                        .overlay(
                            UnevenRoundedRectangle(
                                topLeadingRadius: onLeftEdge ? 0 : 9,
                                bottomLeadingRadius: onLeftEdge ? 0 : 9,
                                bottomTrailingRadius: onLeftEdge ? 9 : 0,
                                topTrailingRadius: onLeftEdge ? 9 : 0
                            )
                            .stroke(Color.primary.opacity(0.14), lineWidth: 0.5)
                        )
                        .shadow(color: .black.opacity(isDark ? 0.28 : 0.1), radius: 4, y: 1)

                        Image(systemName: onLeftEdge ? "chevron.compact.right" : "chevron.compact.left")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.secondary)
                    }
                    .opacity(showControlsSheet || isDragging ? 0.96 : 0.72)
                } else {
                    ZStack {
                        Group {
                            if reduceTransparency {
                                Circle()
                                    .fill(Color(.secondarySystemBackground))
                            } else {
                                Circle()
                                    .fill(.regularMaterial)
                            }
                        }
                        .frame(width: 28, height: 28)
                        .overlay(
                            Circle()
                                .strokeBorder(Color.primary.opacity(0.14), lineWidth: 0.75)
                        )
                        .shadow(color: .black.opacity(isDark ? 0.32 : 0.12), radius: 5, y: 2)

                        Image(systemName: showTrackpad ? "cursorarrow.motionlines" : "ellipsis")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.primary)

                        Circle()
                            .fill(webController.isOnline ? Color.green : Color.red)
                            .frame(width: 6, height: 6)
                            .offset(x: 10, y: -10)
                    }
                    .opacity(showControlsSheet || isDragging ? 0.98 : 0.72)
                }
            }
            // Apple HIG accessibility minimum 44x44pt hit target even when visual glyph is compact
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("打开远程控制面板")
        .position(x: clampedX + dragOffset.width, y: clampedY + dragOffset.height)
        .gesture(
            DragGesture(minimumDistance: 6)
                .onChanged { value in
                    isDragging = true
                    dragOffset = value.translation
                }
                .onEnded { value in
                    let finalX = max(marginX, min(safeW - marginX, clampedX + value.translation.width))
                    let finalY = max(marginY, min(safeH - marginY, clampedY + value.translation.height))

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

    // MARK: - Native iOS 26/27 3-Tab Control Console (Option A: 操控 | 线路 | 设置)
    private func controlsSheet(deviceLabel: String, isLandscape: Bool) -> some View {
        let pct = Int((webController.currentScale * 100).rounded())

        return NavigationStack {
            VStack(spacing: 0) {
                Picker("面板分页", selection: $controlTab) {
                    ForEach(ControlSheetTab.allCases, id: \.self) { tab in
                        Text(tab.rawValue).tag(tab)
                    }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                .padding(.top, 4)
                .padding(.bottom, 10)

                List {
                    switch controlTab {
                    case .controls:
                        // 2x2 Control Center Quick Action Tiles
                        Section {
                            LazyVGrid(
                                columns: [
                                    GridItem(.flexible(), spacing: 10),
                                    GridItem(.flexible(), spacing: 10),
                                ],
                                spacing: 10
                            ) {
                                controlTile(
                                    title: "侧边栏",
                                    subtitle: webController.sidebarOpen ? "点击收起" : "点击展开",
                                    icon: "sidebar.left",
                                    isActive: webController.sidebarOpen
                                ) {
                                    hapticLight.impactOccurred()
                                    webController.toggleSidebar()
                                    showControlsSheet = false
                                }

                                controlTile(
                                    title: "虚拟触控板",
                                    subtitle: showTrackpad ? "已开启" : "指针 · 右键",
                                    icon: "cursorarrow.motionlines",
                                    isActive: showTrackpad
                                ) {
                                    hapticLight.impactOccurred()
                                    showTrackpad.toggle()
                                    if showTrackpad { showControlsSheet = false }
                                }

                                controlTile(
                                    title: "刷新页面",
                                    subtitle: "重新加载",
                                    icon: "arrow.clockwise",
                                    isActive: false
                                ) {
                                    hapticLight.impactOccurred()
                                    webController.reload()
                                    showControlsSheet = false
                                }

                                controlTile(
                                    title: "主机列表",
                                    subtitle: "返回首页",
                                    icon: "rectangle.stack",
                                    isActive: false
                                ) {
                                    hapticLight.impactOccurred()
                                    showControlsSheet = false
                                    onExit()
                                }
                            }
                            .listRowInsets(EdgeInsets(top: 2, leading: 0, bottom: 2, trailing: 0))
                            .listRowBackground(Color.clear)
                        }

                        // Compact Shortcut Keys
                        Section("快捷键") {
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 8) {
                                    shortcutButton("Esc") { webController.sendKey("Escape") }
                                    shortcutButton("Tab") { webController.sendKey("Tab") }
                                    shortcutButton("Enter") { webController.sendKey("Enter") }
                                    shortcutButton("⌘C") { webController.sendKey("c", ctrl: true, meta: true) }
                                    shortcutButton("⌘V") { webController.sendKey("v", ctrl: true, meta: true) }
                                    shortcutButton("⌘K") { webController.sendKey("k", ctrl: true, meta: true) }
                                    if webController.canGoBack {
                                        shortcutButton("←") { webController.goBack() }
                                    }
                                    if webController.canGoForward {
                                        shortcutButton("→") { webController.goForward() }
                                    }
                                }
                                .padding(.vertical, 2)
                            }
                        }

                        // Compact View Scale Picker
                        Section("视图比例") {
                            Picker("布局模式", selection: Binding(
                                get: { webController.viewMode },
                                set: { mode in
                                    hapticLight.impactOccurred()
                                    webController.setViewMode(mode)
                                    var updated = profile
                                    updated.layoutMode = mode
                                    onUpdateProfile(updated)
                                }
                            )) {
                                Text("智能").tag("smart")
                                Text("宽屏").tag("wide")
                                Text("PC").tag("desktop")
                                Text("1:1").tag("native")
                            }
                            .pickerStyle(.segmented)

                            if webController.viewMode == "desktop" || webController.viewMode == "native" {
                                Picker("PC 宽度", selection: Binding(
                                    get: { webController.viewportWidth },
                                    set: { w in
                                        hapticLight.impactOccurred()
                                        webController.setViewportWidth(w)
                                        var updated = profile
                                        updated.desktopWidth = w
                                        updated.layoutMode = "desktop"
                                        onUpdateProfile(updated)
                                    }
                                )) {
                                    ForEach(widthPresets, id: \.self) { w in
                                        Text("\(w)").tag(w)
                                    }
                                }
                                .pickerStyle(.segmented)
                            }
                        }

                    case .network:
                        // Current Host Endpoints (1-tap live switching with automatic cookie sync)
                        if !profile.endpoints.isEmpty {
                            Section {
                                let currentNorm = ServerURLHelper.normalize(entryUrl.absoluteString).lowercased()
                                ForEach(Array(profile.endpoints.enumerated()), id: \.offset) { idx, ep in
                                    let isCurrent = ep.lowercased() == currentNorm
                                    let epStatus = store.status(for: profile, endpoint: ep)
                                    Button {
                                        guard !isCurrent, let targetUrl = URL(string: ep) else { return }
                                        hapticLight.impactOccurred()
                                        showControlsSheet = false
                                        onSwitchEndpoint(targetUrl)
                                    } label: {
                                        HStack(spacing: 10) {
                                            Image(systemName: isCurrent ? "checkmark.circle.fill" : "circle")
                                                .foregroundStyle(isCurrent ? Color.accentColor : Color.secondary.opacity(0.45))
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(ServerProfile.displayHost(for: ep))
                                                    .font(.subheadline.monospaced().weight(isCurrent ? .semibold : .regular))
                                                    .foregroundStyle(.primary)
                                                    .lineLimit(1)
                                                    .truncationMode(.middle)
                                                Text(idx == 0 ? "主地址" : "备用地址 \(idx)")
                                                    .font(.caption2)
                                                    .foregroundStyle(.secondary)
                                            }
                                            Spacer()
                                            switch epStatus {
                                            case .online(let ms):
                                                Text("\(ms) ms")
                                                    .font(.caption2.monospacedDigit().weight(.semibold))
                                                    .foregroundStyle(.green)
                                            case .checking:
                                                ProgressView().controlSize(.mini)
                                            case .offline(let reason):
                                                Text(reason)
                                                    .font(.caption2)
                                                    .foregroundStyle(.red)
                                            case .unknown:
                                                EmptyView()
                                            }
                                        }
                                    }
                                }
                            } header: {
                                HStack {
                                    Text("当前主机线路（免重登）")
                                    Spacer()
                                    Button("测速") {
                                        Task { await store.ping(profile) }
                                    }
                                    .font(.caption.weight(.medium))
                                    .textCase(nil)
                                }
                            }
                        }

                        // Quick Switch to Other PCs without returning home
                        let otherHosts = store.profiles.filter { $0.id != profile.id }
                        if !otherHosts.isEmpty {
                            Section("切换其他主机") {
                                ForEach(otherHosts) { other in
                                    let st = store.reachability[other.id] ?? .unknown
                                    Button {
                                        guard let targetUrl = store.bestOnlineURL(for: other) else { return }
                                        hapticLight.impactOccurred()
                                        showControlsSheet = false
                                        onSwitchHost(other, targetUrl)
                                    } label: {
                                        HStack {
                                            Label(other.name, systemImage: "desktopcomputer")
                                                .foregroundStyle(.primary)
                                            Spacer()
                                            switch st {
                                            case .online:
                                                Text("PASS")
                                                    .font(.caption2.weight(.bold))
                                                    .foregroundStyle(.green)
                                            case .checking:
                                                ProgressView().controlSize(.mini)
                                            case .offline(let r):
                                                Text(r)
                                                    .font(.caption2)
                                                    .foregroundStyle(.red)
                                            case .unknown:
                                                EmptyView()
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        Section {
                            Button(role: .destructive) {
                                showControlsSheet = false
                                webController.logout(profile: profile)
                            } label: {
                                Label("退出当前登录", systemImage: "rectangle.portrait.and.arrow.right")
                            }
                        }

                    case .settings:
                        Section {
                            Toggle(isOn: $autoCollapseOnInput) {
                                Label("打字自动收起侧栏", systemImage: "keyboard.chevron.compact.down")
                            }

                            Toggle(isOn: $keepScreenAwake) {
                                Label("保持屏幕常亮", systemImage: "sun.max")
                            }

                            Picker(selection: $handleStyle) {
                                Text("隐藏（右边缘左滑）").tag("hidden")
                                Text("贴边拉耳").tag("edge")
                                Text("悬浮圆点").tag("dot")
                            } label: {
                                Label("悬浮控制钮", systemImage: "circle.circle")
                            }

                            if handleStyle != "hidden" {
                                Picker(selection: Binding(
                                    get: { currentCornerTag() },
                                    set: { applyCornerTag($0) }
                                )) {
                                    Text("左上").tag("tl")
                                    Text("右上").tag("tr")
                                    Text("左下").tag("bl")
                                    Text("右下").tag("br")
                                } label: {
                                    Label("停靠角落", systemImage: "rectangle.inset.topright.filled")
                                }
                            }
                        } header: {
                            Text("体验与显示")
                        } footer: {
                            Text("\(deviceLabel) · \(isLandscape ? "横屏双栏" : "竖屏抽屉") · \(webController.effectiveWidth)px (\(pct)%)")
                        }
                    }
                }
                .listStyle(.insetGrouped)
            }
            .background(Color(.systemGroupedBackground))
            .navigationTitle(profile.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") {
                        showControlsSheet = false
                    }
                }
            }
        }
    }

    private func controlTile(
        title: String,
        subtitle: String,
        icon: String,
        isActive: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: icon)
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(isActive ? Color.accentColor : Color.primary)
                    .frame(width: 28)

                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Text(subtitle)
                        .font(.caption2)
                        .foregroundStyle(isActive ? Color.accentColor : Color.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 58)
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(isActive ? Color.accentColor.opacity(0.14) : Color(.secondarySystemGroupedBackground))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(isActive ? Color.accentColor.opacity(0.35) : Color.primary.opacity(0.06), lineWidth: 0.75)
            )
        }
        .buttonStyle(.plain)
    }

    private func shortcutButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button {
            hapticLight.impactOccurred()
            action()
        } label: {
            Text(title)
                .font(.subheadline.weight(.medium))
                .frame(minWidth: 46, minHeight: 34)
        }
        .buttonStyle(.bordered)
        .controlSize(.regular)
    }

    private func currentCornerTag() -> String {
        let right = handleXFraction >= 0.5
        let bottom = handleYFraction >= 0.5
        switch (right, bottom) {
        case (false, false): return "tl"
        case (true, false): return "tr"
        case (false, true): return "bl"
        case (true, true): return "br"
        }
    }

    private func applyCornerTag(_ tag: String) {
        hapticLight.impactOccurred()
        switch tag {
        case "tl":
            handleXFraction = 0.04
            handleYFraction = 0.06
        case "tr":
            handleXFraction = 0.96
            handleYFraction = 0.06
        case "bl":
            handleXFraction = 0.04
            handleYFraction = 0.94
        default:
            handleXFraction = 0.96
            handleYFraction = 0.94
        }
    }

    // MARK: - Native ContentUnavailableView Error Surface
    private func errorOverlay(message: String, hint: String?) -> some View {
        ContentUnavailableView {
            Label(
                "无法连接到 PC 端 DSH",
                systemImage: webController.isSslError ? "lock.trianglebadge.exclamationmark" : "wifi.exclamationmark"
            )
        } description: {
            VStack(spacing: 8) {
                Text(message)
                if let hint {
                    Text(hint)
                        .foregroundStyle(.secondary)
                }
            }
        } actions: {
            HStack(spacing: 12) {
                Button("返回主机列表") {
                    onExit()
                }
                .buttonStyle(.bordered)
                .controlSize(.large)

                Button("重新连接") {
                    webController.load(url: entryUrl)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(.systemBackground))
    }
}
