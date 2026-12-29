import SwiftUI
import WebKit

struct DesktopWebView: UIViewRepresentable {
    let url: URL
    let allowSelfSignedForTargetHost: Bool
    let reloadToken: UUID
    let onLogout: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(
            targetHost: url.host?.lowercased(),
            allowSelfSignedForTargetHost: allowSelfSignedForTargetHost,
            onLogout: onLogout
        )
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.defaultWebpagePreferences.preferredContentMode = .desktop
        config.websiteDataStore = .default()

        let controller = WKUserContentController()
        controller.add(context.coordinator, name: "dshRemote")
        config.userContentController = controller

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.allowsBackForwardNavigationGestures = true
        webView.scrollView.bouncesZoom = true
        webView.scrollView.minimumZoomScale = 0.2
        webView.scrollView.maximumZoomScale = 3.0
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 0.03, green: 0.05, blue: 0.10, alpha: 1.0)
        webView.load(URLRequest(url: url))
        context.coordinator.lastReloadToken = reloadToken
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        if context.coordinator.lastReloadToken != reloadToken {
            context.coordinator.lastReloadToken = reloadToken
            webView.reload()
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        private let targetHost: String?
        private let allowSelfSignedForTargetHost: Bool
        private let onLogout: () -> Void
        var lastReloadToken: UUID?

        init(targetHost: String?, allowSelfSignedForTargetHost: Bool, onLogout: @escaping () -> Void) {
            self.targetHost = targetHost
            self.allowSelfSignedForTargetHost = allowSelfSignedForTargetHost
            self.onLogout = onLogout
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "dshRemote",
                  let dict = message.body as? [String: Any],
                  let type = dict["type"] as? String else { return }
            if type == "logout" {
                DispatchQueue.main.async { [onLogout] in
                    onLogout()
                }
            }
        }

        func webView(
            _ webView: WKWebView,
            didReceive challenge: URLAuthenticationChallenge,
            completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
        ) {
            let space = challenge.protectionSpace
            if allowSelfSignedForTargetHost,
               space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
               let host = targetHost,
               space.host.lowercased() == host,
               let trust = space.serverTrust {
                completionHandler(.useCredential, URLCredential(trust: trust))
                return
            }
            completionHandler(.performDefaultHandling, nil)
        }
    }
}
