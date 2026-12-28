package host_test

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/wasm/host"
)

// TestSnapshotAnswersStayBoundedAndFiltered verifies the cap of a symbol with
// many declarations, and the file filter beside findings that have no file.
//
//  1. Declare one interface 16 and one 17 times without a default library.
//  2. Require at most 16 declaration sites, and the real count beside them.
//  3. Read the findings of the project and of one file. Require the missing
//     global types in the first answer alone.
//
// @evidence contracts/testing.md#behavioral-verification Calls getSymbolAtPosition and getDiagnostics of host.API on a real Program and compares counts, positions and files.
// @evidence contracts/testing.md#independent-expectations The authored source has a known number of declarations; SymbolInfo documents the cap of 16 and the uncapped count, and TypeScript reports 2318 without a file when a global type is absent.
// @evidence contracts/testing.md#distinguishing-cases A symbol at the cap differs from one above it, and a finding of the whole project from a finding of a file.
// @evidence contracts/testing.md#execution-ownership Runs the compiler as a library in the native test process on a temporary project.
func TestSnapshotAnswersStayBoundedAndFiltered(t *testing.T) {
  api, err := host.NewAPI(host.Config{})
  if err != nil {
    t.Fatal(err)
  }
  source := strings.Repeat("interface Full {}\n", 16) + strings.Repeat("interface Over {}\n", 17)
  root := writeProject(t, source)
  if err := os.WriteFile(filepath.Join(root, "bare.json"), []byte(`{"compilerOptions":{"noLib":true,"types":[]},"files":["src/index.ts"]}`), 0o644); err != nil {
    t.Fatal(err)
  }
  handle := payload[host.SnapshotResult](t, api, "snapshot", map[string]any{"cwd": root, "tsconfig": "bare.json"}).Handle

  for name, count := range map[string]int{"Full": 16, "Over": 17} {
    symbol := payload[host.GetSymbolAtPositionResult](t, api, "getSymbolAtPosition", map[string]any{
      "handle": handle, "path": "src/index.ts", "position": float64(strings.Index(source, name)),
    }).Symbol
    if symbol == nil || symbol.DeclarationCount != count || len(symbol.Declarations) != 16 ||
      symbol.Declarations[0].Pos != strings.Index(source, "interface "+name) {
      t.Errorf("symbol %s = %#v, want 16 sites of %d", name, symbol, count)
    }
  }

  whole := payload[host.GetDiagnosticsResult](t, api, "getDiagnostics", map[string]any{"handle": handle}).Diagnostics
  if len(whole) == 0 {
    t.Error("a project without a library has no finding")
  }
  for _, found := range whole {
    if found.File != nil || found.Code != 2318 {
      t.Errorf("finding = %#v, want a missing global type without a file", found)
    }
  }
  one := payload[host.GetDiagnosticsResult](t, api, "getDiagnostics", map[string]any{"handle": handle, "file": "src/index.ts"}).Diagnostics
  if len(one) != 0 {
    t.Errorf("findings of the clean file = %#v", one)
  }
}
