// [INPUT]: 宿主位置、内置扩展、系统语言和 SafariServices 状态。
// [OUTPUT]: 在主执行器提供安装快照与实际扩展路径复制结果。
// [POS]: 宿主安装窗口控制器，独立于诊断文件保存流程。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import Cocoa
import SafariServices
import Security
import WebKit

@MainActor
final class ViewController: NSViewController, WKNavigationDelegate, WKScriptMessageHandler {
    @IBOutlet private var webView: WKWebView!
    private let extensionID = Bundle.main.object(forInfoDictionaryKey: "SafariExtensionBundleIdentifier") as? String
    private let page = Bundle.main.url(forResource: "Main", withExtension: "html")
    private var revision = 0
    private var didLoadGuide = false

    override func viewDidLoad() {
        super.viewDidLoad()
        webView.navigationDelegate = self
    }

    override func viewWillAppear() {
        super.viewWillAppear()
        webView.configuration.userContentController.add(self, name: "controller")
        NotificationCenter.default.addObserver(self, selector: #selector(refresh),
            name: NSApplication.didBecomeActiveNotification, object: nil)
        if !didLoadGuide, let page, let resources = Bundle.main.resourceURL {
            webView.loadFileURL(page, allowingReadAccessTo: resources)
        }
        refresh()
    }

    override func viewDidAppear() {
        super.viewDidAppear()
        if let window = view.window {
            let available = window.screen?.visibleFrame.height ?? 828
            // The 560 pt welcome column includes 24 pt margins and unsigned setup instructions.
            window.contentMinSize = NSSize(width: 560, height: min(640, available - 64))
            window.setContentSize(NSSize(width: 608, height: min(760, available - 64)))
            window.center()
        }
    }

    override func viewWillDisappear() {
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "controller")
        NotificationCenter.default.removeObserver(self)
        super.viewWillDisappear()
    }

    private var location: String {
        let path = Bundle.main.bundleURL.resolvingSymlinksInPath().path
        if path.hasPrefix("/Volumes/") { return "image" }
        if path.contains("/AppTranslocation/") { return "translocated" }
        if path.hasPrefix("/Applications/") || path.hasPrefix(NSHomeDirectory() + "/Applications/") {
            return "installed"
        }
        return "outside"
    }

    private lazy var extensionURL: URL? = {
        guard let plugins = Bundle.main.builtInPlugInsURL,
              let extensions = try? FileManager.default.contentsOfDirectory(at: plugins, includingPropertiesForKeys: nil)
        else { return nil }
        return extensions.first { $0.pathExtension == "appex" && Bundle(url: $0)?.bundleIdentifier == extensionID }
    }()

    private lazy var extensionResources: URL? = {
        guard let extensionURL, let resources = Bundle(url: extensionURL)?.resourceURL,
              FileManager.default.fileExists(atPath: resources.appendingPathComponent("manifest.json").path)
        else { return nil }
        return resources.resolvingSymlinksInPath()
    }()

    // Inspect the nested extension, since a signed host alone does not establish its identity.
    private lazy var signature: String = {
        guard let extensionURL else { return "missing" }
        var code: SecStaticCode?
        var result: CFDictionary?
        guard SecStaticCodeCreateWithPath(extensionURL as CFURL, [], &code) == errSecSuccess, let code,
              SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &result) == errSecSuccess,
              let info = result as? [String: Any] else { return "unknown" }
        if let certificates = info[kSecCodeInfoCertificates as String] as? [SecCertificate],
           let leaf = certificates.first, let name = SecCertificateCopySubjectSummary(leaf) as String? {
            return name.hasPrefix("Apple Development:") ? "development" : "certificate"
        }
        return "adhoc"
    }()

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        let local = action.request.url?.standardizedFileURL == page?.standardizedFileURL
        decisionHandler(local && action.targetFrame?.isMainFrame == true ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        didLoadGuide = true
        refresh()
    }

    @objc private func refresh() {
        guard didLoadGuide else { return }
        revision += 1
        let current = revision
        guard location == "installed", let extensionID, !extensionID.isEmpty, signature != "missing" else {
            render("unknown")
            return
        }
        // Publish installation facts before awaiting Safari; the user can continue setup meanwhile.
        render("checking")
        Task { @MainActor [weak self] in
            let result: (status: String, error: Error?)
            do {
                let state = try await SFSafariExtensionManager.stateOfSafariExtension(withIdentifier: extensionID)
                result = (state.isEnabled ? "enabled" : "disabled", nil)
            } catch {
                result = ("unknown", error)
            }
            guard let self, current == self.revision else { return }
            self.render(result.status, error: result.error)
        }
    }

    private func render(_ status: String, error: Error? = nil) {
        let info: [String: String] = [
            "location": location, "signature": signature, "status": status,
            "build": Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "",
            "systemLanguage": Locale.preferredLanguages.first ?? "en",
            "extensionPath": location == "installed" ? extensionResources?.path ?? "" : "",
            "error": error.map { "\(($0 as NSError).domain) \(($0 as NSError).code)" } ?? "",
        ]
        webView.callAsyncJavaScript("window.installState(info)", arguments: ["info": info],
                                    in: nil, in: .page, completionHandler: nil)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.webView === webView,
              webView.url?.standardizedFileURL == page?.standardizedFileURL,
              let command = message.body as? String else { return }
        switch command {
        case "refresh":
            refresh()
        case "copy-extension-path":
            guard location == "installed", let extensionResources else { return }
            NSPasteboard.general.clearContents()
            let copied = NSPasteboard.general.setString(extensionResources.path, forType: .string)
            webView.callAsyncJavaScript("window.extensionPathCopied(copied)", arguments: ["copied": copied],
                                        in: nil, in: .page, completionHandler: nil)
        case "open-preferences":
            guard location == "installed", let extensionID, !extensionID.isEmpty, signature != "missing" else { return }
            SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionID) { [weak self] error in
                guard let error else { return }
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    self.revision += 1
                    self.render("openFailed", error: error)
                }
            }
        default:
            return
        }
    }
}
