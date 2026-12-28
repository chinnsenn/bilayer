// [INPUT]: 系统共享容器、诊断分片和文件名。
// [OUTPUT]: 提供共享组标识、交接路径与数据校验。
// [POS]: 宿主和扩展共用的诊断交接合同。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import Foundation

enum DiagnosticsSaveContract {
    static let action = "saveDiagnostics"
    enum Operation: String {
        case begin
        case append
        case commit
    }
    static let filenamePrefix = "bilayer-diagnostics-"
    static let filenameSuffix = ".json"
    /// 宿主与 .appex 的共享容器；两侧 entitlements 都必须声明同一组，否则 begin 直接失败并回 no_app_group。
    static let appGroupIdentifier = "8QJCGXA7JR.com.chinnsenn.bilayer"
    static let handoffDirectoryName = "diagnostics-handoff"
    /// 写入中的文件名后缀；宿主只保存没有该后缀的完成文件，半截文件永远不会弹出保存面板。
    static let partialSuffix = ".partial"
    /// 交接文件保留窗口：无人确认时由下一次请求或宿主启动时回收。
    static let handoffFileLifetime: TimeInterval = 3600
    /// 单次导出上限：与扩展侧分片循环共用同一语义，超限回 too_large，而不是把磁盘写满。
    static let maxFileBytes: Int64 = 256 * 1024 * 1024

    /// 扩展与宿主共用同一判定，宿主写盘前必须再次校验：
    /// 只接受 bilayer-diagnostics-[shareable-|raw-]<YYYY-MM-DD-HH-MM-SS>.json；
    /// 旧版本的无模式文件名继续接受，任何路径分隔符、点段或其他扩展名都拒绝。
    static func isAcceptedFilename(_ name: String) -> Bool {
        guard name.hasPrefix(filenamePrefix), name.hasSuffix(filenameSuffix) else { return false }
        let stem = String(name.dropFirst(filenamePrefix.count).dropLast(filenameSuffix.count))
        guard !stem.isEmpty, stem.count <= 32 else { return false }
        let pattern = "^(?:(?:shareable|raw)-)?[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{2}$"
        return stem.range(of: pattern, options: .regularExpression) != nil
    }

    /// 只有 App Group 可用时才能交接；nil 表示两侧没有共享容器，调用方必须如实失败。
    static func handoffDirectory() -> URL? {
        guard let base = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: appGroupIdentifier
        ) else { return nil }
        let directory = base.appendingPathComponent(handoffDirectoryName, isDirectory: true)
        if !FileManager.default.fileExists(atPath: directory.path) {
            do {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            } catch { return nil }
        }
        return directory
    }

    static func finalURL(for filename: String) -> URL? {
        guard isAcceptedFilename(filename), let directory = handoffDirectory() else { return nil }
        return directory.appendingPathComponent(filename, isDirectory: false)
    }

    static func partialURL(for filename: String) -> URL? {
        guard isAcceptedFilename(filename), let directory = handoffDirectory() else { return nil }
        return directory.appendingPathComponent(filename + partialSuffix, isDirectory: false)
    }

    /// 宿主启动或激活时枚举待保存的完成文件：只认白名单文件名，按修改时间从旧到新，
    /// 同时回收超过保留窗口的完成文件与半截文件。读取失败当作没有待保存文件。
    static func pendingHandoffs(now: Date = Date()) -> [URL] {
        guard let directory = handoffDirectory() else { return [] }
        let manager = FileManager.default
        let keys: Set<URLResourceKey> = [.contentModificationDateKey]
        guard let entries = try? manager.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: Array(keys), options: [.skipsHiddenFiles]
        ) else { return [] }

        func modified(_ url: URL) -> Date {
            (try? url.resourceValues(forKeys: keys).contentModificationDate) ?? now
        }

        var pending: [URL] = []
        for entry in entries {
            let name = entry.lastPathComponent
            let stale = now.timeIntervalSince(modified(entry)) > handoffFileLifetime
            if name.hasSuffix(partialSuffix) {
                if stale { try? manager.removeItem(at: entry) }
                continue
            }
            guard isAcceptedFilename(name) else { continue }
            if stale { try? manager.removeItem(at: entry); continue }
            pending.append(entry)
        }
        return pending.sorted { modified($0) < modified($1) }
    }

    /// 回收超过保留窗口的交接文件；失败静默，绝不阻断新的保存请求。
    /// 同时清理旧协议留在扩展容器临时目录里的同名文件（正文不再经过那里，但老版本写下的 20 MB 级副本不该常驻）。
    static func pruneStaleHandoffs(now: Date = Date()) {
        _ = pendingHandoffs(now: now)
        let manager = FileManager.default
        let keys: Set<URLResourceKey> = [.contentModificationDateKey]
        guard let entries = try? manager.contentsOfDirectory(
            at: manager.temporaryDirectory, includingPropertiesForKeys: Array(keys), options: [.skipsHiddenFiles]
        ) else { return }
        for entry in entries {
            let name = entry.lastPathComponent.hasSuffix(partialSuffix)
                ? String(entry.lastPathComponent.dropLast(partialSuffix.count))
                : entry.lastPathComponent
            guard isAcceptedFilename(name) else { continue }
            let modified = (try? entry.resourceValues(forKeys: keys).contentModificationDate) ?? now
            if now.timeIntervalSince(modified) > handoffFileLifetime { try? manager.removeItem(at: entry) }
        }
    }
}

enum DiagnosticsSaveStrings {
    static func prefersChinese(_ preferredLanguages: [String] = Locale.preferredLanguages) -> Bool {
        for tag in preferredLanguages {
            let primary = tag
                .lowercased()
                .split(whereSeparator: { $0 == "-" || $0 == "_" })
                .first
            if primary == "zh" { return true }
            if primary == "en" { return false }
        }
        return false
    }

    static func ignoredTitle(_ preferredLanguages: [String] = Locale.preferredLanguages) -> String {
        prefersChinese(preferredLanguages) ? "已忽略无法识别的文件" : "Unrecognized file ignored"
    }

    static func unreadableTitle(_ preferredLanguages: [String] = Locale.preferredLanguages) -> String {
        prefersChinese(preferredLanguages) ? "无法读取诊断导出" : "Could not read diagnostics export"
    }

    static func savePanelTitle(_ preferredLanguages: [String] = Locale.preferredLanguages) -> String {
        prefersChinese(preferredLanguages) ? "保存 Bilayer 诊断" : "Save Bilayer diagnostics"
    }

    static func cancelledTitle(_ preferredLanguages: [String] = Locale.preferredLanguages) -> String {
        prefersChinese(preferredLanguages) ? "已取消保存" : "Save cancelled"
    }

    static func savedTitle(_ preferredLanguages: [String] = Locale.preferredLanguages) -> String {
        prefersChinese(preferredLanguages) ? "诊断已保存" : "Diagnostics saved"
    }

    static func errorDescription(
        for error: DiagnosticsSaveError,
        preferredLanguages: [String] = Locale.preferredLanguages
    ) -> String {
        let zh = prefersChinese(preferredLanguages)
        switch error {
        case .invalidMessage:
            return zh
                ? "只接受 saveDiagnostics 的 begin/append/commit 与 bilayer-diagnostics-*.json 文件名"
                : "Only saveDiagnostics begin/append/commit operations with bilayer-diagnostics-*.json filenames are accepted."
        case .emptyBody:
            return zh ? "诊断导出内容为空" : "Diagnostics export is empty."
        case .noAppGroup:
            return zh
                ? "Bilayer 宿主与扩展没有共享保存容器（App Group 缺失），请重新安装当前版本的 Bilayer.app"
                : "The Bilayer app and extension do not share a save container (missing App Group). Reinstall the current version of Bilayer.app."
        case .tooLarge:
            return zh ? "诊断导出超过单次交接上限" : "Diagnostics export exceeds the handoff size limit."
        case .incomplete:
            return zh ? "诊断导出内容不完整，请重试" : "Diagnostics export is incomplete. Try again."
        case .unwritable:
            return zh ? "无法在共享保存容器写出交接文件" : "Could not write the handoff file to the shared save container."
        case .hostUnavailable:
            return zh ? "未找到包含本扩展的 Bilayer 宿主 App" : "Could not find the containing Bilayer host app."
        }
    }
}

enum DiagnosticsSaveError: LocalizedError {
    case invalidMessage
    case emptyBody
    case noAppGroup
    case tooLarge
    case incomplete
    case unwritable
    case hostUnavailable

    /// 稳定错误码随回复一起回到扩展，界面据此区分未授权 / 宿主缺失 / 超限 / 写入失败。
    var errorCode: String {
        switch self {
        case .invalidMessage: return "invalid_message"
        case .emptyBody: return "empty_body"
        case .noAppGroup: return "no_app_group"
        case .tooLarge: return "too_large"
        case .incomplete: return "incomplete"
        case .unwritable: return "unwritable"
        case .hostUnavailable: return "host_unavailable"
        }
    }

    var errorDescription: String? {
        DiagnosticsSaveStrings.errorDescription(for: self)
    }
}
