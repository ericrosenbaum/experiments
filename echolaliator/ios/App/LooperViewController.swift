import UIKit
import WebKit

/// One full-screen web view showing the looper.
final class LooperViewController: UIViewController, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    private var webView: WKWebView!
    private var triedOnline = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Looper.background

        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.setURLSchemeHandler(BundleSchemeHandler(), forURLScheme: BundleSchemeHandler.scheme)
        // The page needs the microphone, which browsers only give to pages they count as secure.
        // If the copy in the app is not counted as one, it says so and the online one is loaded instead.
        let check = "if (!window.isSecureContext || !navigator.mediaDevices) window.webkit.messageHandlers.native.postMessage('no-microphone');"
        config.userContentController.addUserScript(WKUserScript(source: check, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController.add(self, name: "native")

        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.isOpaque = false
        webView.backgroundColor = Looper.background
        webView.scrollView.backgroundColor = Looper.background
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        webView.allowsLinkPreview = false
        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.isInspectable = true // Safari on a Mac can open its Web Inspector on the app
        view.addSubview(webView)
        webView.load(URLRequest(url: Looper.bundled))
    }

    // MARK: messages from the page

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.body as? String == "no-microphone", !triedOnline else { return }
        triedOnline = true
        webView.load(URLRequest(url: Looper.online))
    }

    // MARK: the microphone

    /// The app has already asked for the microphone (iOS shows its own prompt once); do not ask again per page.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(type == .microphone ? .grant : .deny)
    }

    // MARK: links

    /// The looper's own pages stay in the app; anything else opens in the browser.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, action.targetFrame?.isMainFrame ?? true else { decisionHandler(.allow); return }
        let ours = url.scheme == BundleSchemeHandler.scheme || url.host == Looper.online.host || url.scheme == "about" || url.scheme == "blob"
        if ours { decisionHandler(.allow); return }
        decisionHandler(.cancel)
        if url.scheme == "https" || url.scheme == "http" { UIApplication.shared.open(url) }
    }

    /// If the web view's process is killed (low memory), start the page again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }
}
