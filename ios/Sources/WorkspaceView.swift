import SwiftUI

struct WorkspaceView: View {
    let profile: ServerProfile
    let entryUrl: URL
    let onUpdateProfile: (ServerProfile) -> Void
    let onExit: () -> Void

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @StateObject private var webController = WebController()

    @State private var showControlsSheet = false
    @State private var showTrackpad = false
    @State private var keepScreenAwake: Bool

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
            if phase == .active {
                webController.checkHealth()
            }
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

    // MARK: - Native iOS 26/27 Half-Screen Sheet Control Console
    private func controlsSheet(deviceLabel: String, isLandscape: Bool) -> some View {
        let pct = Int((webController.currentScale * 100).rounded())

        return NavigationStack {
            List {
                // Quick Actions (Thumb-friendly 44pt native rows)
                Section {
                    Button {
                        hapticLight.impactOccurred()
                        webController.toggleSidebar()
                        showControlsSheet = false
                    } label: {
                        Label("收起 / 展开 DSH 侧边栏", systemImage: "sidebar.left")
                    }

                    Toggle(isOn: Binding(
                        get: { showTrackpad },
                        set: { newVal in
                            hapticLight.impactOccurred()
                            showTrackpad = newVal
                            if newVal { showControlsSheet = false }
                        }
                    )) {
                        Label("虚拟触控板（指针 · 悬停 · 右键 · 滚轮）", systemImage: "cursorarrow.motionlines")
                    }

                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            shortcutButton("Esc") { webController.sendKey("Escape") }
                            shortcutButton("Tab") { webController.sendKey("Tab") }
                            shortcutButton("Enter") { webController.sendKey("Enter") }
                            shortcutButton("⌘C") { webController.sendKey("c", ctrl: true, meta: true) }
                            shortcutButton("⌘V") { webController.sendKey("v", ctrl: true, meta: true) }
                            shortcutButton("⌘K") { webController.sendKey("k", ctrl: true, meta: true) }
                        }
                        .padding(.vertical, 4)
                    }
                } header: {
                    Text("快捷操控")
                }

                // Adaptive iPhone Layout Modes
                Section {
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
                        Text("智能并排").tag("smart")
                        Text("宽屏").tag("wide")
                        Text("完整 PC").tag("desktop")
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
                } header: {
                    Text("视图比例")
                } footer: {
                    Text("\(deviceLabel) · \(isLandscape ? "横屏双栏" : "竖屏抽屉") \(webController.effectiveWidth)px (\(pct)%)。左边缘右滑呼出侧栏，右边缘左滑呼出本面板。")
                }

                // Control Handle & Display Settings
                Section("控制钮与体验") {
                    Toggle(isOn: $autoCollapseOnInput) {
                        Label("打字时自动收起侧栏（放大阅读）", systemImage: "keyboard.chevron.compact.down")
                    }

                    Picker("悬浮控制钮", selection: $handleStyle) {
                        Text("隐藏(右滑呼出)").tag("hidden")
                        Text("贴边拉耳").tag("edge")
                        Text("悬浮圆点").tag("dot")
                    }
                    .pickerStyle(.segmented)

                    if handleStyle != "hidden" {
                        Picker("停靠角落", selection: Binding(
                            get: { currentCornerTag() },
                            set: { applyCornerTag($0) }
                        )) {
                            Text("左上").tag("tl")
                            Text("右上").tag("tr")
                            Text("左下").tag("bl")
                            Text("右下").tag("br")
                        }
                        .pickerStyle(.segmented)
                    }

                    Toggle(isOn: $keepScreenAwake) {
                        Label("保持屏幕常亮", systemImage: "sun.max")
                    }
                }

                // Host & Session Actions
                Section {
                    Button {
                        showControlsSheet = false
                        onExit()
                    } label: {
                        Label("切换 PC 主机", systemImage: "rectangle.stack")
                    }

                    Button(role: .destructive) {
                        showControlsSheet = false
                        webController.logout()
                    } label: {
                        Label("退出当前登录", systemImage: "rectangle.portrait.and.arrow.right")
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle(profile.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .topBarLeading) {
                    Button {
                        webController.goBack()
                    } label: {
                        Image(systemName: "chevron.left")
                    }
                    .disabled(!webController.canGoBack)

                    Button {
                        webController.goForward()
                    } label: {
                        Image(systemName: "chevron.right")
                    }
                    .disabled(!webController.canGoForward)

                    Button {
                        webController.reload()
                        showControlsSheet = false
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                }

                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") {
                        showControlsSheet = false
                    }
                }
            }
        }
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
