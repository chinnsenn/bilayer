// [INPUT]: App Group 文件事件与诊断交接合同。
// [OUTPUT]: 在系统保存面板中串行导出诊断文件。
// [POS]: 宿主应用的诊断文件接收端。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import AppKit
import Darwin
import UniformTypeIdentifiers

@main
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    /// 待保存交接文件；一次只显示一个面板，关闭后继续下一个。
    private var pending: [URL] = []
    private var presenting: URL?
    private var handoffWatcher: DispatchSourceFileSystemObject?

    func applicationDidFinishLaunching(_ notification: Notification) {
        watchHandoffDirectory()
        enqueuePendingHandoffs()
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        watchHandoffDirectory()
        enqueuePendingHandoffs()
    }

    func applicationWillTerminate(_ notification: Notification) {
        handoffWatcher?.cancel()
    }

    private func watchHandoffDirectory() {
        guard handoffWatcher == nil, let directory = DiagnosticsSaveContract.handoffDirectory() else { return }
        let descriptor = open(directory.path, O_EVTONLY)
        guard descriptor >= 0 else { return }
        let watcher = DispatchSource.makeFileSystemObjectSource(fileDescriptor: descriptor, eventMask: .write, queue: .main)
        watcher.setEventHandler { [weak self] in self?.enqueuePendingHandoffs() }
        watcher.setCancelHandler { close(descriptor) }
        handoffWatcher = watcher
        watcher.resume()
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        // 打开事件可能早于启动完成；下一轮主线程事件再处理。
        DispatchQueue.main.async {
            for url in urls where DiagnosticsSaveContract.isAcceptedFilename(url.lastPathComponent) {
                self.enqueue(url)
            }
            self.presentNext()
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    private func enqueuePendingHandoffs() {
        for url in DiagnosticsSaveContract.pendingHandoffs() { enqueue(url) }
        presentNext()
    }

    private func enqueue(_ url: URL) {
        guard url != presenting, !pending.contains(url) else { return }
        pending.append(url)
    }

    private func presentNext() {
        guard presenting == nil else { return }
        while !pending.isEmpty {
            let url = pending.removeFirst()
            guard FileManager.default.fileExists(atPath: url.path) else { continue }
            presenting = url
            presentSavePanel(for: url) { [weak self] in
                self?.presenting = nil
                self?.presentNext()
            }
            return
        }
    }

    private func presentSavePanel(for url: URL, completion: @escaping () -> Void) {
        // 宿主侧二次校验：共享容器里的文件也必须符合 bilayer-diagnostics-*.json，拒绝任意路径与扩展名。
        guard DiagnosticsSaveContract.isAcceptedFilename(url.lastPathComponent) else {
            report(DiagnosticsSaveStrings.ignoredTitle(), detail: url.lastPathComponent, style: .warning)
            completion()
            return
        }
        let scoped = url.startAccessingSecurityScopedResource()
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch {
            if scoped { url.stopAccessingSecurityScopedResource() }
            report(DiagnosticsSaveStrings.unreadableTitle(), detail: error.localizedDescription, style: .warning)
            completion()
            return
        }
        // 正文已在内存中，读取扩展可以立即归还；保存面板另行授权用户所选路径。
        if scoped { url.stopAccessingSecurityScopedResource() }

        NSApplication.shared.activate(ignoringOtherApps: true)
        let panel = NSSavePanel()
        panel.title = DiagnosticsSaveStrings.savePanelTitle()
        panel.nameFieldStringValue = url.lastPathComponent
        panel.allowedContentTypes = [.json]
        panel.isExtensionHidden = false
        panel.canCreateDirectories = true
        // 不在主队列回调中嵌套 runModal，避免阻塞沙盒面板的 XPC 初始化。
        panel.begin { response in
            guard response == .OK, let destination = panel.url else {
                try? FileManager.default.removeItem(at: url)
                self.report(DiagnosticsSaveStrings.cancelledTitle(), detail: url.lastPathComponent, style: .informational)
                completion()
                return
            }
            do {
                try data.write(to: destination, options: .atomic)
                try? FileManager.default.removeItem(at: url)
                self.report(DiagnosticsSaveStrings.savedTitle(), detail: destination.path, style: .informational)
            } catch {
                // 写盘失败保留交接文件，交给下一次启动或保留窗口回收，避免丢失用户导出内容。
                NSAlert(error: error).runModal()
            }
            completion()
        }
    }

    private func report(_ title: String, detail: String, style: NSAlert.Style) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = detail
        alert.alertStyle = style
        alert.runModal()
    }
}
