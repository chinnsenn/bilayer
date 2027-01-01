// [INPUT]: 宿主位置、内置扩展、系统语言、Safari 进程状态和 SafariServices 状态。
// [OUTPUT]: 在主执行器提供安装快照、Safari 运行态退出/切换结果与实际扩展路径复制结果。
// [POS]: 宿主安装窗口控制器，独立于诊断文件保存流程。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import Cocoa
import SafariServices
import Security
import WebKit

@MainActor
final class ViewController: NSViewController, WKNavigationDelegate, WKScriptMessageHandler {
    @IBOutlet private var webView: WKWebView!
    private static let safariBundleID = "com.apple.Safari"
    private let extensionID = Bundle.main.object(forInfoDictionaryKey: "SafariExtensionBundleIdentifier") as? String
    private let page = Bundle.main.url(forResource: "Main", withExtension: "html")
    private var revision = 0
    private var didLoadGuide = false
    private var pollTimer: Timer?
    private var polling = false
    private var lastStatus = ""
    private var lastError = ""
    private var lastSafariRunning = false

    private var isSafariRunning: Bool {
        !NSRunningApplication.runningApplications(withBundleIdentifier: Self.safariBundleID).isEmpty
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        webView.navigationDelegate = self
    }

    override func viewWillAppear() {
        super.viewWillAppear()
        webView.configuration.userContentController.add(self, name: "controller")
        NotificationCenter.default.addObserver(self, selector: #selector(refresh),
            name: NSApplication.didBecomeActiveNotification, object: nil)
        let workspace = NSWorkspace.shared.notificationCenter
        workspace.addObserver(self, selector: #selector(workspaceAppChanged(_:)),
            name: NSWorkspace.didLaunchApplicationNotification, object: nil)
        workspace.addObserver(self, selector: #selector(workspaceAppChanged(_:)),
            name: NSWorkspace.didTerminateApplicationNotification, object: nil)
        if !didLoadGuide, let page, let resources = Bundle.main.resourceURL {
            webView.loadFileURL(page, allowingReadAccessTo: resources)
        }
        startPolling()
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
        stopPolling()
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "controller")
        NotificationCenter.default.removeObserver(self)
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        super.viewWillDisappear()
    }

    private func startPolling() {
        stopPolling()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.pollStatus()
            }
        }
    }

    private func stopPolling() {
        pollTimer?.invalidate()
        pollTimer = nil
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

    @objc private func workspaceAppChanged(_ notification: Notification) {
        guard didLoadGuide,
              let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
              app.bundleIdentifier == Self.safariBundleID,
              isSafariRunning != lastSafariRunning else { return }
        pushState()
    }

    private func pollStatus() {
        guard didLoadGuide, !polling, location == "installed",
              let extensionID, !extensionID.isEmpty, signature != "missing" else { return }
        let current = revision
        polling = true
        Task { @MainActor [weak self] in
            let result: (status: String, error: Error?)
            do {
                let state = try await SFSafariExtensionManager.stateOfSafariExtension(withIdentifier: extensionID)
                result = (state.isEnabled ? "enabled" : "disabled", nil)
            } catch {
                result = ("unknown", error)
            }
            guard let self else { return }
            self.polling = false
            guard current == self.revision else { return }
            let errorText = result.error.map { "\(($0 as NSError).domain) \(($0 as NSError).code)" } ?? ""
            if result.status != self.lastStatus || errorText != self.lastError || self.isSafariRunning != self.lastSafariRunning {
                self.render(result.status, error: result.error)
            }
        }
    }

    private func render(_ status: String, error: Error? = nil) {
        lastStatus = status
        lastError = error.map { "\(($0 as NSError).domain) \(($0 as NSError).code)" } ?? ""
        pushState()
    }

    private func pushState() {
        let safariRunning = isSafariRunning
        lastSafariRunning = safariRunning
        let info: [String: String] = [
            "location": location, "signature": signature, "status": lastStatus,
            "build": Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "",
            "systemLanguage": Locale.preferredLanguages.first ?? "en",
            "extensionPath": location == "installed" ? extensionResources?.path ?? "" : "",
            "safariRunning": safariRunning ? "true" : "false",
            "error": lastError,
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
            copyExtensionPath()
        case "copy-and-open-preferences":
            guard copyExtensionPath() else { return }
            openPreferences()
        case "open-preferences":
            openPreferences()
        case "quit-safari":
            quitSafari()
        case "close-window":
            view.window?.performClose(nil)
        default:
            return
        }
    }

    private func quitSafari() {
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: Self.safariBundleID)
        if apps.isEmpty {
            pushState()
            webView.callAsyncJavaScript("window.safariQuitResult(terminated)", arguments: ["terminated": true],
                                        in: nil, in: .page, completionHandler: nil)
            return
        }
        var allRequested = true
        for app in apps {
            if !app.terminate() {
                allRequested = false
            }
        }
        if !allRequested {
            apps.first?.activate(options: .activateIgnoringOtherApps)
        }
        webView.callAsyncJavaScript("window.safariQuitResult(terminated)", arguments: ["terminated": allRequested],
                                    in: nil, in: .page, completionHandler: nil)
    }

    @discardableResult
    private func copyExtensionPath() -> Bool {
        guard location == "installed", let extensionResources else { return false }
        NSPasteboard.general.clearContents()
        let copied = NSPasteboard.general.setString(extensionResources.path, forType: .string)
        webView.callAsyncJavaScript("window.extensionPathCopied(copied)", arguments: ["copied": copied],
                                    in: nil, in: .page, completionHandler: nil)
        return copied
    }

    private func openPreferences() {
        guard location == "installed", let extensionID, !extensionID.isEmpty, signature != "missing" else { return }
        SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionID) { [weak self] error in
            guard let error else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.revision += 1
                self.render("openFailed", error: error)
            }
        }
    }
}
