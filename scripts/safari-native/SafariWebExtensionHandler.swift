// [INPUT]: Safari 原生消息和诊断交接合同。
// [OUTPUT]: 校验分片并向宿主提交待保存文件。
// [POS]: Safari 扩展的原生消息入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import AppKit
import SafariServices

final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    /// 分片是顺序发送的；串行队列保证 append 的落盘顺序与消息顺序一致。
    private static let ioQueue = DispatchQueue(label: "com.chinnsenn.bilayer.diagnostics-handoff")

    func beginRequest(with context: NSExtensionContext) {
        guard let message = Self.message(from: context),
              let operation = DiagnosticsSaveContract.Operation(rawValue: message["op"] as? String ?? ""),
              let filename = message["filename"] as? String,
              DiagnosticsSaveContract.isAcceptedFilename(filename) else {
            Self.respond(Self.failure(.invalidMessage), to: context)
            return
        }
        Self.ioQueue.async {
            do {
                // commit 的回复由宿主启动回调完成；其余操作在这里同步回复。
                if let reply = try Self.perform(operation, message: message, filename: filename, context: context) {
                    Self.respond(reply, to: context)
                }
            } catch let error as DiagnosticsSaveError {
                Self.respond(Self.failure(error), to: context)
            } catch {
                Self.respond(Self.failure(.unwritable), to: context)
            }
        }
    }

    private static func perform(_ operation: DiagnosticsSaveContract.Operation,
                                message: [String: Any], filename: String,
                                context: NSExtensionContext) throws -> [String: Any]? {
        guard DiagnosticsSaveContract.handoffDirectory() != nil else { throw DiagnosticsSaveError.noAppGroup }
        switch operation {
        case .begin:
            guard let partial = DiagnosticsSaveContract.partialURL(for: filename) else {
                throw DiagnosticsSaveError.invalidMessage
            }
            DiagnosticsSaveContract.pruneStaleHandoffs()
            try? FileManager.default.removeItem(at: partial)
            guard FileManager.default.createFile(atPath: partial.path, contents: nil) else {
                throw DiagnosticsSaveError.unwritable
            }
            return ["ok": true, "status": "ready"]

        case .append:
            guard let chunk = message["chunk"] as? String, !chunk.isEmpty else {
                throw DiagnosticsSaveError.emptyBody
            }
            guard let partial = DiagnosticsSaveContract.partialURL(for: filename) else {
                throw DiagnosticsSaveError.invalidMessage
            }
            let data = Data(chunk.utf8)
            let written = Self.size(of: partial)
            guard written + Int64(data.count) <= DiagnosticsSaveContract.maxFileBytes else {
                throw DiagnosticsSaveError.tooLarge
            }
            if !FileManager.default.fileExists(atPath: partial.path) {
                guard FileManager.default.createFile(atPath: partial.path, contents: nil) else {
                    throw DiagnosticsSaveError.unwritable
                }
            }
            let handle = try FileHandle(forWritingTo: partial)
            do {
                try handle.seekToEnd()
                try handle.write(contentsOf: data)
                try handle.close()
            } catch {
                try? handle.close()
                throw DiagnosticsSaveError.unwritable
            }
            return ["ok": true, "status": "appended", "bytes": written + Int64(data.count)]

        case .commit:
            guard let partial = DiagnosticsSaveContract.partialURL(for: filename),
                  let final = DiagnosticsSaveContract.finalURL(for: filename) else {
                throw DiagnosticsSaveError.invalidMessage
            }
            let written = Self.size(of: partial)
            guard written > 0 else { throw DiagnosticsSaveError.emptyBody }
            if let expected = message["totalBytes"] as? NSNumber, expected.int64Value != written {
                throw DiagnosticsSaveError.incomplete
            }
            try? FileManager.default.removeItem(at: final)
            do {
                try FileManager.default.moveItem(at: partial, to: final)
            } catch {
                throw DiagnosticsSaveError.unwritable
            }
            // 回复由宿主启动回调完成；正文已落在共享容器，宿主启动后会自己枚举。
            Self.launchHost(context: context)
            return nil
        }
    }

    private static func size(of url: URL) -> Int64 {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              let number = attributes[.size] as? NSNumber else { return 0 }
        return number.int64Value
    }

    /// 沙盒里的 .appex 用 `open([file], withApplicationAt:)` 会被 LaunchServices 判成"应用未找到"（已实测），
    /// 因此只启动宿主进程；正文留在 App Group 容器里由宿主自己枚举。
    private static func launchHost(context: NSExtensionContext) {
        let appURL: URL
        do {
            appURL = try containingAppURL()
        } catch {
            Self.respond(Self.failure(.hostUnavailable), to: context)
            return
        }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        NSWorkspace.shared.openApplication(at: appURL, configuration: configuration) { _, error in
            if let error {
                Self.respond(Self.failure(.hostUnavailable, detail: error.localizedDescription), to: context)
            } else {
                Self.respond(["ok": true, "status": "handed_off"], to: context)
            }
        }
    }

    /// converter 生成的 .appex 位于 <App>.app/Contents/PlugIns/，回退三级即宿主包。
    private static func containingAppURL() throws -> URL {
        let appURL = Bundle.main.bundleURL
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        var isDirectory: ObjCBool = false
        guard appURL.pathExtension == "app",
              FileManager.default.fileExists(atPath: appURL.path, isDirectory: &isDirectory),
              isDirectory.boolValue else {
            throw DiagnosticsSaveError.hostUnavailable
        }
        return appURL
    }

    private static func message(from context: NSExtensionContext) -> [String: Any]? {
        guard let item = context.inputItems.first as? NSExtensionItem,
              let message = item.userInfo?[SFExtensionMessageKey] as? [String: Any],
              message["action"] as? String == DiagnosticsSaveContract.action else { return nil }
        return message
    }

    private static func failure(_ error: DiagnosticsSaveError, detail: String? = nil) -> [String: Any] {
        ["ok": false, "errorCode": error.errorCode,
         "error": detail ?? error.errorDescription ?? error.errorCode]
    }

    private static func respond(_ message: [String: Any], to context: NSExtensionContext) {
        let response = NSExtensionItem()
        response.userInfo = [SFExtensionMessageKey: message]
        context.completeRequest(returningItems: [response], completionHandler: nil)
    }
}
