import ObjectiveC
import SwiftUI
import UIKit
import WebKit

/// WKWebView subclass that cleanly removes the redundant `^ v Done` gray WebKit form accessory bar
/// above the iOS keyboard, reclaiming 44pt of vertical chat space on iPhone 14/15/16.
private final class CleanDesktopWKWebView: WKWebView {
    private static var patchedContentClasses = Set<String>()

    func stripInputAccessoryBar() {
        guard let contentView = scrollView.subviews.first(where: {
            String(describing: type(of: $0)).hasPrefix("WKContent")
        }) else { return }

        let originalClass: AnyClass = type(of: contentView)
        let originalName = String(cString: class_getName(originalClass))
        let subclassName = originalName + "_DshNoAccessory"

        if let existing = objc_getClass(subclassName) as? AnyClass {
            object_setClass(contentView, existing)
            return
        }

        if let subclass = objc_allocateClassPair(originalClass, subclassName, 0) {
            let nilAccessoryBlock: @convention(block) (AnyObject) -> AnyObject? = { _ in nil }
            let imp = imp_implementationWithBlock(nilAccessoryBlock)
            class_addMethod(subclass, #selector(getter: UIResponder.inputAccessoryView), imp, "@@:")
            objc_registerClassPair(subclass)
            Self.patchedContentClasses.insert(subclassName)
            object_setClass(contentView, subclass)
        }
    }
}

@MainActor
final class WebController: ObservableObject {
    weak var webView: WKWebView?

    @Published var isLoading = true
    @Published var estimatedProgress: Double = 0
    @Published var canGoBack = false
    @Published var canGoForward = false
    @Published var pageTitle = ""
    @Published var currentUrlString = ""
    @Published var isOnline = true
    @Published var viewportWidth = 1366
    @Published var effectiveWidth = 960
    @Published var currentScale: Double = 0.44
    @Published var viewMode = "smart" // "smart" | "wide" | "desktop" | "native"
    @Published var sidebarOpen = true
    @Published var isDarkPage = false
    @Published var statusBarColor: Color = Color.white

    @Published var errorMessage: String?
    @Published var errorHint: String?
    @Published var isSslError = false
    @Published var certMismatch: CertificateMismatchEvent?
    @Published var downloadNotice: String?
    @Published var downloadIsError = false
    @Published var reconnectBanner: String?
    @Published var suggestedFallbackUrl: URL?
    @Published var suggestedFallbackLabel: String?

    private var downloadToastTask: Task<Void, Never>?

    static func detectDeviceTierLabel(width: CGFloat, height: CGFloat) -> String {
        let shortSide = min(width, height)
        if shortSide >= 436 { return "iPhone 16 Pro Max (6.9\")" }
        if shortSide >= 424 { return "iPhone Plus / Pro Max (6.7\")" }
        if shortSide >= 398 { return "iPhone 16 Pro (6.3\")" }
        return "iPhone 14/15/16 / Pro (6.1\")"
    }

    func load(url: URL, profile: ServerProfile? = nil) {
        errorMessage = nil
        errorHint = nil
        isSslError = false
        reconnectBanner = nil
        suggestedFallbackUrl = nil
        suggestedFallbackLabel = nil

        if let profile {
            Task { @MainActor in
                await ServerStore.syncSessionCookie(for: profile, targetUrl: url)
                self.webView?.load(URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 25))
            }
        } else {
            webView?.load(URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 25))
        }
    }

    func showDownloadNotice(_ text: String, isError: Bool = false, autoDismissSeconds: Double? = nil) {
        downloadToastTask?.cancel()
        downloadIsError = isError
        downloadNotice = text
        if let secs = autoDismissSeconds {
            downloadToastTask = Task { @MainActor in
                try? await Task.sleep(nanoseconds: UInt64(secs * 1_000_000_000))
                if !Task.isCancelled {
                    self.downloadNotice = nil
                }
            }
        }
    }

    func verifyAndRecoverAfterForeground(currentUrl: URL, profile: ServerProfile, store: ServerStore) async {
        let probeRes = await ServerStore.probe(urlString: currentUrl.absoluteString, allowSelfSigned: profile.allowSelfSigned)
        switch probeRes {
        case .online:
            reconnectBanner = nil
            suggestedFallbackUrl = nil
            suggestedFallbackLabel = nil
            if webView?.url == nil {
                load(url: currentUrl, profile: profile)
                return
            }
            // Probe live JS responsiveness; if iOS suspended/broke the WebSocket or JS context, reload gently
            let alive: Bool = await withCheckedContinuation { cont in
                guard let wv = webView else {
                    cont.resume(returning: false)
                    return
                }
                wv.evaluateJavaScript("typeof window.__DSH_RM_API__ !== 'undefined' && document.readyState === 'complete'") { result, err in
                    if err != nil {
                        cont.resume(returning: false)
                    } else {
                        cont.resume(returning: (result as? Bool) == true)
                    }
                }
            }
            if !alive {
                reload()
            } else {
                checkHealth()
            }
        case .offline(let reason):
            isOnline = false
            // Ping sibling endpoints in parallel to offer 1-tap seamless failover if another IP/domain is online
            await store.ping(profile)
            let currentNorm = ServerURLHelper.normalize(currentUrl.absoluteString).lowercased()
            var bestAlt: (url: URL, ms: Int)?
            for ep in profile.endpoints where ep.lowercased() != currentNorm {
                if case .online(let ms) = store.status(for: profile, endpoint: ep), let u = URL(string: ep) {
                    if bestAlt == nil || ms < bestAlt!.ms {
                        bestAlt = (u, ms)
                    }
                }
            }
            if let alt = bestAlt {
                suggestedFallbackUrl = alt.url
                suggestedFallbackLabel = "\(ServerProfile.displayHost(for: alt.url.absoluteString)) (\(alt.ms) ms)"
                reconnectBanner = "当前线路已断开（\(reason)）"
            } else {
                suggestedFallbackUrl = nil
                suggestedFallbackLabel = nil
                reconnectBanner = "当前连接已断开（\(reason)）"
            }
        default:
            checkHealth()
        }
    }

    func reload() {
        errorMessage = nil
        errorHint = nil
        isSslError = false
        if let webView {
            if webView.url != nil {
                webView.reload()
            }
        }
    }

    static func hardwareDeviceName() -> String {
        var sysinfo = utsname()
        uname(&sysinfo)
        let machine = withUnsafePointer(to: &sysinfo.machine) {
            $0.withMemoryRebound(to: CChar.self, capacity: 1) { String(validatingUTF8: $0) ?? "" }
        }
        let map: [String: String] = [
            // iPhone 14 series
            "iPhone14,7": "iPhone 14",
            "iPhone14,8": "iPhone 14 Plus",
            "iPhone15,2": "iPhone 14 Pro",
            "iPhone15,3": "iPhone 14 Pro Max",
            // iPhone 15 series
            "iPhone15,4": "iPhone 15",
            "iPhone15,5": "iPhone 15 Plus",
            "iPhone16,1": "iPhone 15 Pro",
            "iPhone16,2": "iPhone 15 Pro Max",
            // iPhone 16 series
            "iPhone17,3": "iPhone 16",
            "iPhone17,4": "iPhone 16 Plus",
            "iPhone17,1": "iPhone 16 Pro",
            "iPhone17,2": "iPhone 16 Pro Max",
            "iPhone17,5": "iPhone 16e",
            // iPhone 17 series
            "iPhone18,1": "iPhone 17 Pro",
            "iPhone18,2": "iPhone 17 Pro Max",
            "iPhone18,3": "iPhone 17",
            "iPhone18,4": "iPhone 17 Air",
        ]
        if let mapped = map[machine] {
            return mapped
        }
        let uiName = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !uiName.isEmpty && uiName != "iPhone" && uiName != "iPad" {
            return uiName
        }
        if !machine.isEmpty && machine != "arm64" && machine != "x86_64" {
            return machine
        }
        return UIDevice.current.model
    }

    static func resolvedDeviceName() -> String {
        let custom = (UserDefaults.standard.string(forKey: "dsh_rm_device_name") ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !custom.isEmpty {
            return String(custom.prefix(64))
        }
        let uiName = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !uiName.isEmpty && uiName != "iPhone" && uiName != "iPad" {
            return String(uiName.prefix(64))
        }
        let hw = hardwareDeviceName()
        let majorOS = UIDevice.current.systemVersion.split(separator: ".").first.map(String.init) ?? ""
        return majorOS.isEmpty ? hw : "\(hw) (iOS \(majorOS))"
    }

    func goBack() {
        webView?.goBack()
    }

    func goForward() {
        webView?.goForward()
    }

    func setViewportWidth(_ width: Int) {
        viewportWidth = width
        viewMode = "desktop"
        eval("window.__DSH_RM_API__?.setViewportWidth(\(width));")
        resetZoomSoon()
    }

    func setViewMode(_ mode: String) {
        viewMode = mode
        eval("window.__DSH_RM_API__?.setViewMode('\(mode)');")
        resetZoomSoon()
    }

    func setAutoCollapseOnInput(_ enabled: Bool) {
        eval("window.__DSH_RM_API__?.setAutoCollapseOnInput(\(enabled));")
    }

    func toggleSidebar() {
        eval("window.__DSH_RM_API__?.toggleSidebar();")
    }

    func syncMetrics(width: CGFloat, height: CGFloat) {
        guard width > 0, height > 0 else { return }
        eval(String(format: "window.__DSH_RM_API__?.syncMetrics(%.1f, %.1f);", Double(width), Double(height)))
        resetZoomSoon()
    }

    private func resetZoomSoon() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in
            guard let sv = self?.webView?.scrollView else { return }
            if sv.zoomScale > 1.02 {
                sv.setZoomScale(1.0, animated: true)
            }
        }
    }

    func sendKey(_ key: String, ctrl: Bool = false, meta: Bool = false, shift: Bool = false, alt: Bool = false) {
        let escaped = key.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "'", with: "\\'")
        eval("window.__DSH_RM_API__?.sendKey('\(escaped)', {ctrl:\(ctrl),meta:\(meta),shift:\(shift),alt:\(alt)});")
    }

    func setCursorVisible(_ visible: Bool) {
        eval("window.__DSH_RM_API__?.setCursorVisible(\(visible));")
    }

    func moveCursor(normX: CGFloat, normY: CGFloat) {
        eval(String(format: "window.__DSH_RM_API__?.moveCursor(%.4f, %.4f);", Double(normX), Double(normY)))
    }

    func clickAt(normX: CGFloat, normY: CGFloat, button: String = "left") {
        eval(String(format: "window.__DSH_RM_API__?.clickAt(%.4f, %.4f, '%@');", Double(normX), Double(normY), button))
    }

    func wheelAt(normX: CGFloat, normY: CGFloat, deltaX: CGFloat, deltaY: CGFloat) {
        eval(String(format: "window.__DSH_RM_API__?.wheelAt(%.4f, %.4f, %.1f, %.1f);", Double(normX), Double(normY), Double(deltaX), Double(deltaY)))
    }

    func checkHealth() {
        eval("window.__DSH_RM_API__?.checkHealth();")
    }

    func logout(profile: ServerProfile? = nil) {
        if let profile {
            Task { @MainActor in
                await ServerStore.clearSessionCookies(for: profile)
            }
        }
        eval("window.__DSH_RM_API__?.logout();")
    }

    func applyThemeColorString(_ css: String) {
        if let uiColor = Self.parseCssUIColor(css) {
            statusBarColor = Color(uiColor: uiColor)
            webView?.backgroundColor = uiColor
            webView?.scrollView.backgroundColor = uiColor
            webView?.superview?.backgroundColor = uiColor
        }
    }

    private func eval(_ js: String) {
        webView?.evaluateJavaScript(js, completionHandler: nil)
    }

    private static func parseCssUIColor(_ raw: String) -> UIColor? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if s.hasPrefix("#") {
            let hex = String(s.dropFirst())
            var val: UInt64 = 0
            guard Scanner(string: hex).scanHexInt64(&val) else { return nil }
            if hex.count == 6 {
                let r = CGFloat((val >> 16) & 0xFF) / 255.0
                let g = CGFloat((val >> 8) & 0xFF) / 255.0
                let b = CGFloat(val & 0xFF) / 255.0
                return UIColor(red: r, green: g, blue: b, alpha: 1.0)
            }
        } else if s.hasPrefix("rgb") {
            let digits = s
                .replacingOccurrences(of: "rgba(", with: "")
                .replacingOccurrences(of: "rgb(", with: "")
                .replacingOccurrences(of: ")", with: "")
                .split(separator: ",")
                .compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
            if digits.count >= 3 {
                return UIColor(red: CGFloat(digits[0] / 255.0), green: CGFloat(digits[1] / 255.0), blue: CGFloat(digits[2] / 255.0), alpha: 1.0)
            }
        }
        return nil
    }
}

/// Pure UIKit host container that synchronizes WKWebView's bottom edge directly to Apple's
/// native keyboard animation curve (curve 7 spring / interactive drag), avoiding SwiftUI
/// GeometryReader relayout storms and redundant WebKit viewport rewrites when typing.
final class KeyboardAvoidingWebContainer: UIView {
    let webView: WKWebView
    private var bottomConstraint: NSLayoutConstraint!
    private var keyboardObservers: [NSObjectProtocol] = []
    private var currentOverlap: CGFloat = 0

    init(webView: WKWebView) {
        self.webView = webView
        super.init(frame: .zero)
        backgroundColor = .systemBackground
        clipsToBounds = true
        webView.translatesAutoresizingMaskIntoConstraints = false
        addSubview(webView)
        bottomConstraint = webView.bottomAnchor.constraint(equalTo: bottomAnchor, constant: 0)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: topAnchor),
            webView.leadingAnchor.constraint(equalTo: leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: trailingAnchor),
            bottomConstraint,
        ])
        observeKeyboard()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    deinit {
        keyboardObservers.forEach { NotificationCenter.default.removeObserver($0) }
    }

    private func observeKeyboard() {
        let nc = NotificationCenter.default
        let changeObs = nc.addObserver(
            forName: UIResponder.keyboardWillChangeFrameNotification,
            object: nil,
            queue: .main
        ) { [weak self] note in
            MainActor.assumeIsolated {
                self?.handleKeyboard(note, hiding: false)
            }
        }
        let hideObs = nc.addObserver(
            forName: UIResponder.keyboardWillHideNotification,
            object: nil,
            queue: .main
        ) { [weak self] note in
            MainActor.assumeIsolated {
                self?.handleKeyboard(note, hiding: true)
            }
        }
        keyboardObservers = [changeObs, hideObs]
    }

    private func handleKeyboard(_ note: Notification, hiding: Bool) {
        guard let win = window else { return }
        let userInfo = note.userInfo ?? [:]
        let duration = (userInfo[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double) ?? 0.25
        let curveRaw = (userInfo[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt) ?? 7

        let newOverlap: CGFloat
        if hiding {
            newOverlap = 0
        } else if let endFrameScreen = userInfo[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect {
            let endFrameInWindow = win.convert(endFrameScreen, from: nil)
            let endFrameInSelf = convert(endFrameInWindow, from: win)
            newOverlap = max(0, bounds.maxY - endFrameInSelf.minY)
        } else {
            return
        }

        guard abs(newOverlap - currentOverlap) > 0.5 else { return }
        currentOverlap = newOverlap
        bottomConstraint.constant = -newOverlap

        if duration > 0.001 {
            let options = UIView.AnimationOptions(rawValue: curveRaw << 16)
                .union([.beginFromCurrentState, .allowUserInteraction])
            UIView.animate(withDuration: duration, delay: 0, options: options) {
                self.layoutIfNeeded()
            }
        } else {
            layoutIfNeeded()
        }
    }
}

struct DesktopWebView: UIViewRepresentable {
    let profile: ServerProfile
    let entryUrl: URL
    let targetHost: String?
    let allowSelfSignedForTargetHost: Bool
    let initialDesktopWidth: Int
    let initialLayoutMode: String
    let initialAutoCollapseOnInput: Bool
    let screenSizePt: CGSize
    @ObservedObject var controller: WebController
    let onOpenControls: () -> Void
    let onLogout: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(
            targetHost: targetHost?.lowercased(),
            allowSelfSignedForTargetHost: allowSelfSignedForTargetHost,
            controller: controller,
            onOpenControls: onOpenControls,
            onLogout: onLogout
        )
    }

    func makeUIView(context: Context) -> KeyboardAvoidingWebContainer {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.allowsPictureInPictureMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        // Use .mobile content mode so WKWebView honors exact tall iPhone 14/15/16/Pro/Pro Max portrait height
        // (eliminates the 4:3 desktop letterbox black bars), while Desktop UA + custom viewport deliver full PC UI!
        config.defaultWebpagePreferences.preferredContentMode = .mobile
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.websiteDataStore = .default()

        let userContent = WKUserContentController()
        userContent.add(context.coordinator, name: "dshRemote")

        let initW = max(screenSizePt.width, 390)
        let initH = max(screenSizePt.height, 760)
        let tier = WebController.detectDeviceTierLabel(width: initW, height: initH)
        let escapedTier = tier.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "'", with: "\\'")
        let deviceName = WebController.resolvedDeviceName()
        let escapedDeviceName = deviceName.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "'", with: "\\'")

        let bootJs = """
        window.__DSH_NATIVE_APP__ = {
          platform: 'ios',
          desktopWidth: \(initialDesktopWidth),
          layoutMode: '\(initialLayoutMode)',
          autoCollapseOnInput: \(initialAutoCollapseOnInput),
          screenWidthPt: \(Int(initW)),
          screenHeightPt: \(Int(initH)),
          deviceTier: '\(escapedTier)',
          deviceName: '\(escapedDeviceName)',
          version: '0.4.9'
        };
        (function () {
          if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && !CSS.__dshRmPatchedOverflowAnchor) {
            var origSupports = CSS.supports.bind(CSS);
            CSS.__dshRmPatchedOverflowAnchor = true;
            CSS.supports = function (prop, val) {
              if (typeof prop === 'string' && prop.toLowerCase().indexOf('overflow-anchor') !== -1) return false;
              return arguments.length >= 2 ? origSupports(prop, val) : origSupports(prop);
            };
          }
        })();
        """
        let bootScript = WKUserScript(source: bootJs, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        userContent.addUserScript(bootScript)
        config.userContentController = userContent

        let webView = CleanDesktopWKWebView(frame: .zero, configuration: config)
        webView.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15"
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        // Disable browser back/forward edge swipe (prevents accidental exit in SPA);
        // left-edge swipe toggles DSH sidebar, right-edge swipe opens native Control Sheet!
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsLinkPreview = false
        webView.scrollView.bouncesZoom = true
        webView.scrollView.bounces = false
        webView.scrollView.showsVerticalScrollIndicator = false
        webView.scrollView.showsHorizontalScrollIndicator = false
        webView.scrollView.keyboardDismissMode = .interactive
        webView.scrollView.minimumZoomScale = 0.22
        webView.scrollView.maximumZoomScale = 3.5
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.delegate = context.coordinator
        webView.isOpaque = true
        webView.backgroundColor = .systemBackground
        webView.scrollView.backgroundColor = .systemBackground
        webView.stripInputAccessoryBar()

        // Left-edge swipe right -> toggle DSH PC sidebar
        let leftEdgeSwipe = UIScreenEdgePanGestureRecognizer(
            target: context.coordinator,
            action: #selector(Coordinator.handleLeftEdgeSwipe(_:))
        )
        leftEdgeSwipe.edges = .left
        leftEdgeSwipe.delegate = context.coordinator
        webView.addGestureRecognizer(leftEdgeSwipe)

        // Right-edge swipe left -> open native Liquid Glass Control Sheet (allows 0 floating dots!)
        let rightEdgeSwipe = UIScreenEdgePanGestureRecognizer(
            target: context.coordinator,
            action: #selector(Coordinator.handleRightEdgeSwipe(_:))
        )
        rightEdgeSwipe.edges = .right
        rightEdgeSwipe.delegate = context.coordinator
        webView.addGestureRecognizer(rightEdgeSwipe)

        context.coordinator.attachObservers(to: webView)
        controller.webView = webView
        controller.viewportWidth = initialDesktopWidth
        controller.viewMode = initialLayoutMode
        controller.load(url: entryUrl, profile: profile)
        return KeyboardAvoidingWebContainer(webView: webView)
    }

    func updateUIView(_ container: KeyboardAvoidingWebContainer, context: Context) {
        context.coordinator.allowSelfSignedForTargetHost = allowSelfSignedForTargetHost
    }

    static func dismantleUIView(_ container: KeyboardAvoidingWebContainer, coordinator: Coordinator) {
        container.webView.scrollView.delegate = nil
        coordinator.detachObservers()
        container.webView.configuration.userContentController.removeScriptMessageHandler(forName: "dshRemote")
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate, UIGestureRecognizerDelegate, UIScrollViewDelegate {
        private let targetHost: String?
        var allowSelfSignedForTargetHost: Bool
        private let controller: WebController
        private let onOpenControls: () -> Void
        private let onLogout: () -> Void

        private var observations: [NSKeyValueObservation] = []
        private var downloadDestinations: [ObjectIdentifier: URL] = [:]
        private var keyboardHideObserver: NSObjectProtocol?
        private weak var trackedWebView: WKWebView?
        private var leftSwipeTriggered = false
        private var rightSwipeTriggered = false

        @objc func handleLeftEdgeSwipe(_ gesture: UIScreenEdgePanGestureRecognizer) {
            let tx = gesture.translation(in: gesture.view).x
            switch gesture.state {
            case .began:
                leftSwipeTriggered = false
            case .changed:
                if !leftSwipeTriggered && tx > 44 {
                    leftSwipeTriggered = true
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    controller.toggleSidebar()
                }
            case .ended, .cancelled, .failed:
                leftSwipeTriggered = false
            default:
                break
            }
        }

        @objc func handleRightEdgeSwipe(_ gesture: UIScreenEdgePanGestureRecognizer) {
            let tx = gesture.translation(in: gesture.view).x
            switch gesture.state {
            case .began:
                rightSwipeTriggered = false
            case .changed:
                if !rightSwipeTriggered && tx < -44 {
                    rightSwipeTriggered = true
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    onOpenControls()
                }
            case .ended, .cancelled, .failed:
                rightSwipeTriggered = false
            default:
                break
            }
        }

        // Prevent WebKit's keyboard scroll-to-caret from pushing the fixed top header off-screen in Smart/Fit modes
        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            guard controller.viewMode != "native" else { return }
            let atBaseZoom = scrollView.zoomScale <= max(scrollView.minimumZoomScale, 0.22) + 0.03 || scrollView.zoomScale <= 1.01
            if atBaseZoom && (abs(scrollView.contentOffset.x) > 0.5 || abs(scrollView.contentOffset.y) > 0.5) {
                scrollView.contentOffset = .zero
            }
        }

        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            true
        }

        init(
            targetHost: String?,
            allowSelfSignedForTargetHost: Bool,
            controller: WebController,
            onOpenControls: @escaping () -> Void,
            onLogout: @escaping () -> Void
        ) {
            self.targetHost = targetHost
            self.allowSelfSignedForTargetHost = allowSelfSignedForTargetHost
            self.controller = controller
            self.onOpenControls = onOpenControls
            self.onLogout = onLogout
        }

        func attachObservers(to webView: WKWebView) {
            trackedWebView = webView
            keyboardHideObserver = NotificationCenter.default.addObserver(
                forName: UIResponder.keyboardWillHideNotification,
                object: nil,
                queue: .main
            ) { [weak self] _ in
                Task { @MainActor in
                    self?.settleAfterKeyboardDismiss()
                }
            }
            observations = [
                webView.observe(\.estimatedProgress, options: [.new]) { [weak self] wv, _ in
                    Task { @MainActor in self?.controller.estimatedProgress = wv.estimatedProgress }
                },
                webView.observe(\.isLoading, options: [.new]) { [weak self] wv, _ in
                    Task { @MainActor in self?.controller.isLoading = wv.isLoading }
                },
                webView.observe(\.canGoBack, options: [.new]) { [weak self] wv, _ in
                    Task { @MainActor in self?.controller.canGoBack = wv.canGoBack }
                },
                webView.observe(\.canGoForward, options: [.new]) { [weak self] wv, _ in
                    Task { @MainActor in self?.controller.canGoForward = wv.canGoForward }
                },
                webView.observe(\.title, options: [.new]) { [weak self] wv, _ in
                    Task { @MainActor in self?.controller.pageTitle = wv.title ?? "" }
                },
                webView.observe(\.url, options: [.new]) { [weak self] wv, _ in
                    Task { @MainActor in self?.controller.currentUrlString = wv.url?.absoluteString ?? "" }
                },
            ]
        }

        func detachObservers() {
            observations.forEach { $0.invalidate() }
            observations.removeAll()
            if let obs = keyboardHideObserver {
                NotificationCenter.default.removeObserver(obs)
                keyboardHideObserver = nil
            }
        }

        private func settleAfterKeyboardDismiss() {
            guard let sv = trackedWebView?.scrollView else { return }
            if sv.zoomScale > 1.02 {
                sv.setZoomScale(1.0, animated: true)
            }
            if abs(sv.contentOffset.y) > 0.5 || abs(sv.contentOffset.x) > 0.5 {
                sv.setContentOffset(.zero, animated: false)
            }
        }

        // MARK: - WKScriptMessageHandler
        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "dshRemote",
                  let dict = message.body as? [String: Any],
                  let type = dict["type"] as? String else { return }

            let payload = dict["payload"] as? [String: Any]
            switch type {
            case "logout":
                onLogout()
            case "keyboardDismissed":
                settleAfterKeyboardDismiss()
            case "ready", "state":
                if let w = payload?["viewportWidth"] as? Int {
                    controller.viewportWidth = w
                }
                if let ew = payload?["effectiveWidth"] as? Int {
                    controller.effectiveWidth = ew
                }
                if let sc = payload?["scale"] as? Double {
                    controller.currentScale = sc
                }
                if let mode = payload?["viewMode"] as? String {
                    controller.viewMode = mode
                }
                if let open = payload?["sidebarOpen"] as? Bool {
                    controller.sidebarOpen = open
                }
                if let dark = payload?["isDark"] as? Bool {
                    controller.isDarkPage = dark
                }
                if let theme = payload?["themeColor"] as? String {
                    controller.applyThemeColorString(theme)
                }
            case "sidebarChanged":
                if let open = payload?["sidebarOpen"] as? Bool {
                    controller.sidebarOpen = open
                }
            case "health":
                if let online = payload?["online"] as? Bool {
                    controller.isOnline = online
                }
                if let dark = payload?["isDark"] as? Bool {
                    controller.isDarkPage = dark
                }
                if let theme = payload?["themeColor"] as? String {
                    controller.applyThemeColorString(theme)
                }
            default:
                break
            }
        }

        // MARK: - WKNavigationDelegate (with TOFU Certificate Pinning)
        private func handleTrustChallenge(
            _ challenge: URLAuthenticationChallenge,
            completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
        ) {
            let space = challenge.protectionSpace
            if allowSelfSignedForTargetHost,
               space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
               let host = targetHost,
               space.host.lowercased() == host,
               let trust = space.serverTrust {
                switch CertificatePinStore.shared.evaluateAndPin(trust: trust, host: space.host, port: space.port) {
                case .trusted:
                    completionHandler(.useCredential, URLCredential(trust: trust))
                case .mismatch(let event):
                    controller.certMismatch = event
                    controller.isSslError = true
                    controller.errorMessage = "检测到主机证书指纹变化（已拦截连接）"
                    controller.errorHint = "该主机自签证书与首次连接时固定的 SHA-256 指纹不一致，可能是公共网络中间人攻击或 PC 端重建了证书。"
                    completionHandler(.cancelAuthenticationChallenge, nil)
                case .unavailable:
                    completionHandler(.performDefaultHandling, nil)
                }
                return
            }
            completionHandler(.performDefaultHandling, nil)
        }

        func webView(
            _ webView: WKWebView,
            didReceive challenge: URLAuthenticationChallenge,
            completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
        ) {
            handleTrustChallenge(challenge, completionHandler: completionHandler)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            // Auto-recover when iOS terminates the WebContent process in background
            webView.reload()
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            controller.errorMessage = nil
            controller.errorHint = nil
            controller.isSslError = false
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            controller.isOnline = true
            controller.errorMessage = nil
            controller.reconnectBanner = nil
            controller.suggestedFallbackUrl = nil
            controller.suggestedFallbackLabel = nil
            (webView as? CleanDesktopWKWebView)?.stripInputAccessoryBar()
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            handleNavigationError(error)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            handleNavigationError(error)
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
        ) {
            if navigationAction.shouldPerformDownload {
                decisionHandler(.download)
                return
            }
            decisionHandler(.allow)
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationResponse: WKNavigationResponse,
            decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
        ) {
            if let httpRes = navigationResponse.response as? HTTPURLResponse {
                let disp = (httpRes.value(forHTTPHeaderField: "Content-Disposition") ?? "").lowercased()
                if disp.contains("attachment") {
                    decisionHandler(.download)
                    return
                }
            }
            if !navigationResponse.canShowMIMEType {
                decisionHandler(.download)
                return
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = self
        }

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            download.delegate = self
        }

        private func handleNavigationError(_ error: Error) {
            let nsErr = error as NSError
            // Ignore benign user-cancelled navigation (-999) or frame load interrupted by download (102)
            if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled { return }
            if nsErr.domain == "WebKitErrorDomain" && nsErr.code == 102 { return }

            controller.isOnline = false
            controller.errorMessage = nsErr.localizedDescription

            if nsErr.domain == NSURLErrorDomain {
                switch nsErr.code {
                case NSURLErrorServerCertificateUntrusted,
                     NSURLErrorServerCertificateHasUnknownRoot,
                     NSURLErrorSecureConnectionFailed:
                    controller.isSslError = true
                    controller.errorHint = "该主机的 HTTPS 证书未被系统信任。如果是局域网 IP / 自签证书，请在主机设置中开启「信任目标主机的自签名本地证书」。"
                case NSURLErrorCannotConnectToHost, NSURLErrorCannotFindHost:
                    controller.errorHint = "无法连接到 PC 端单端口网关，请确认 PC 上的 DeepSeek Harness 正在运行、端口已放行防火墙且网络可达。"
                case NSURLErrorTimedOut:
                    controller.errorHint = "连接超时，请检查路由器端口映射、公网域名解析或 Wi-Fi 局域网连通性。"
                case NSURLErrorNotConnectedToInternet:
                    controller.errorHint = "当前 iPhone 似乎处于离线状态，请检查网络后重试。"
                default:
                    controller.errorHint = "请检查服务器地址、端口及 TLS 模式设置。"
                }
            }
        }

        // MARK: - WKUIDelegate (Alerts, Confirm, Prompt, target="_blank")
        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if let url = navigationAction.request.url {
                if let host = url.host?.lowercased(), host == targetHost {
                    webView.load(navigationAction.request)
                } else {
                    UIApplication.shared.open(url)
                }
            }
            return nil
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptAlertPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping () -> Void
        ) {
            let alert = UIAlertController(title: "DSH 提示", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "好", style: .default) { _ in completionHandler() })
            presentOnTop(alert) { completionHandler() }
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptConfirmPanelWithMessage message: String,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping (Bool) -> Void
        ) {
            let alert = UIAlertController(title: "DSH 确认", message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: "确认", style: .default) { _ in completionHandler(true) })
            presentOnTop(alert) { completionHandler(false) }
        }

        func webView(
            _ webView: WKWebView,
            runJavaScriptTextInputPanelWithPrompt prompt: String,
            defaultText: String?,
            initiatedByFrame frame: WKFrameInfo,
            completionHandler: @escaping (String?) -> Void
        ) {
            let alert = UIAlertController(title: "DSH 输入", message: prompt, preferredStyle: .alert)
            alert.addTextField { $0.text = defaultText }
            alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(nil) })
            alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in
                completionHandler(alert.textFields?.first?.text)
            })
            presentOnTop(alert) { completionHandler(nil) }
        }

        // MARK: - WKDownloadDelegate
        func download(
            _ download: WKDownload,
            didReceive challenge: URLAuthenticationChallenge,
            completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
        ) {
            handleTrustChallenge(challenge, completionHandler: completionHandler)
        }

        func download(
            _ download: WKDownload,
            decideDestinationUsing response: URLResponse,
            suggestedFilename: String,
            completionHandler: @escaping (URL?) -> Void
        ) {
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("DSHDownloads", isDirectory: true)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let safeName = suggestedFilename.isEmpty ? "download.bin" : suggestedFilename
            let subDir = dir.appendingPathComponent(UUID().uuidString, isDirectory: true)
            try? FileManager.default.createDirectory(at: subDir, withIntermediateDirectories: true)
            let dest = subDir.appendingPathComponent(safeName)
            downloadDestinations[ObjectIdentifier(download)] = dest
            controller.showDownloadNotice("正在下载 \(safeName)…")
            completionHandler(dest)
        }

        func downloadDidFinish(_ download: WKDownload) {
            let key = ObjectIdentifier(download)
            guard let fileUrl = downloadDestinations.removeValue(forKey: key) else { return }
            controller.showDownloadNotice("已下载：\(fileUrl.lastPathComponent)", isError: false, autoDismissSeconds: 3.0)
            let activity = UIActivityViewController(activityItems: [fileUrl], applicationActivities: nil)
            presentOnTop(activity, fallback: nil)
        }

        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            downloadDestinations.removeValue(forKey: ObjectIdentifier(download))
            controller.showDownloadNotice("下载失败：\(error.localizedDescription)", isError: true, autoDismissSeconds: 4.0)
        }

        private func presentOnTop(_ vc: UIViewController, fallback: (() -> Void)?) {
            guard let root = Self.topViewController() else {
                fallback?()
                return
            }
            if let pop = vc.popoverPresentationController {
                pop.sourceView = root.view
                pop.sourceRect = CGRect(x: root.view.bounds.midX, y: root.view.bounds.midY, width: 1, height: 1)
                pop.permittedArrowDirections = []
            }
            root.present(vc, animated: true)
        }

        private static func topViewController() -> UIViewController? {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            let window = scenes.flatMap(\.windows).first(where: \.isKeyWindow)
            var top = window?.rootViewController
            while let presented = top?.presentedViewController {
                top = presented
            }
            return top
        }
    }
}
