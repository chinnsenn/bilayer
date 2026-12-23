// [INPUT]: Production SafariWebExtensionHandler and DiagnosticsSaveContract.
// [OUTPUT]: Real native reply envelopes for malformed requests before any App Group access.
// [POS]: D093 explicit unsigned macOS probe.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

final class InvalidRequest: NSExtensionContext, @unchecked Sendable {
    let items: [Any]
    var response: [String: Any]?

    init(_ message: [String: Any]?) {
        let input = NSExtensionItem()
        if let message { input.userInfo = [SFExtensionMessageKey: message] }
        items = [input]
        super.init()
    }

    override var inputItems: [Any] { items }

    override func completeRequest(returningItems items: [Any]?, completionHandler: ((Bool) -> Void)? = nil) {
        response = (items?.first as? NSExtensionItem)?.userInfo?[SFExtensionMessageKey] as? [String: Any]
    }
}

let validName = "bilayer-diagnostics-shareable-2026-12-17-00-00-00.json"
let handlerCases: [[String: Any]?] = [nil, [:], ["action": "wrong", "op": "begin", "filename": validName],
    ["action": "saveDiagnostics", "op": "unknown", "filename": validName]] +
    ["begin", "append", "commit"].flatMap { operation in
        ["../\(validName)", "\(validName).partial", "bilayer-settings-2026-12-17-00-00-00.json", "😀"].map { name in
            ["action": "saveDiagnostics", "op": operation, "filename": name]
        }
    }
for message in handlerCases {
    let context = InvalidRequest(message)
    SafariWebExtensionHandler().beginRequest(with: context)
    precondition(context.response?["ok"] as? Bool == false)
    precondition(context.response?["errorCode"] as? String == "invalid_message")
}
print("D093: \(handlerCases.count) malformed NSExtension requests rejected synchronously")
