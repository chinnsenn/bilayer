// [INPUT]: Production DiagnosticsSaveContract from the read-only tree.
// [OUTPUT]: Generated filename acceptance and rejection properties.
// [POS]: D093 8895a2af f3fbbd3a. Run only by piping the production Swift contract followed by this file to swift.
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
var checked = 0
func expectFilename(_ name: String, _ accepted: Bool) {
    precondition(DiagnosticsSaveContract.isAcceptedFilename(name) == accepted, name)
    checked += 1
}
let stamp = "2026-01-02-03-04-05"
for mode in ["", "raw-", "shareable-"] {
    let valid = "bilayer-diagnostics-" + mode + stamp + ".json"
    expectFilename(valid, true)
    for insertion in ["/", "\\", "..", ".partial", "\n", "😀"] {
        for boundary in [0, 1, valid.count / 2, valid.count] {
            var changed = valid
            changed.insert(contentsOf: insertion, at: changed.index(changed.startIndex, offsetBy: boundary))
            expectFilename(changed, false)
        }
    }
    for tail in [".partial", ".txt", ".json", "/extra"] {
        expectFilename(valid + tail, false)
    }
}
for mode in ["unknown-", "RAW-", "SHAREABLE-", "raw-raw-"] {
    expectFilename("bilayer-diagnostics-" + mode + stamp + ".json", false)
}
for length in [0, 1, 16, 18, 20, 33, 64] {
    expectFilename("bilayer-diagnostics-" + String(repeating: "0", count: length) + ".json", false)
}
for (index, date) in ["2000-02-29-01-02-03", "2026-12-17-00-00-00", "2026-12-17-00-00", "２０２６-12-17-00-00-00"].enumerated() {
    for mode in ["", "shareable-", "raw-", "other-"] {
        for ending in [".json", ".json.partial", ".JSON", ".json.bak"] {
            expectFilename("bilayer-diagnostics-" + mode + date + ending, index < 2 && mode != "other-" && ending == ".json")
        }
    }
}
print("D093 8895a2af f3fbbd3a: \(checked) native filename checks passed")
