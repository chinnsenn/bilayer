let stamp = "2026-06-17-01-02-03"
let modes = ["", "shareable-", "raw-", "unknown-"]
let suffixes = [".json", ".json.partial", ".txt", ""]
let bases = ["bilayer-diagnostics-", "diagnostics-"]

for base in bases {
    for mode in modes {
        for suffix in suffixes {
            let name = base + mode + stamp + suffix
            let expected = base == "bilayer-diagnostics-" && mode != "unknown-" && suffix == ".json"
            precondition(DiagnosticsSaveContract.isAcceptedFilename(name) == expected, "filename contract: \(name)")
        }
    }
}

let cases = bases.count * modes.count * suffixes.count
print("E33 \(cases) native filename cases passed")
