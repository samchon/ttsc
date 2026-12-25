package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimdw "github.com/microsoft/typescript-go/shim/diagnosticwriter"
)

// TestLSPMapperPermissionReachesDirectAndResidentLoads verifies the secondary
// compiler bootstrap honors inherited permission and explicit suppression.
// The project selects a mapped extension so upstream's permission gate observes
// it; denied loads must report TS18068 without executing the mapper.
//
// 1. Load a valid project declaring a real protocol mapper.
// 2. Accept inherited permission and reject empty or withdrawn permission.
// 3. Reuse a resident Program, then invalidate it after response-file changes.
//
// @evidence contracts/testing.md#behavioral-verification The real upstream 7.1 compiler loader and direct/resident wrappers accept inherited permission, reject explicit empty and last-false assignments with TS18068 in Program diagnostics, and rebuild on a changed response file without reusing the authorized Program.
// @evidence contracts/testing.md#independent-expectations Literal true/false arguments define authorization, TS18068 defines denial, and pointer identity defines unchanged reuse independently of the new argument fingerprint.
// @evidence contracts/testing.md#distinguishing-cases Covers inherited grant, explicit empty suppression, last-assignment withdrawal, unchanged resident reuse, a same-length response edit and a separate withdrawn permission. A mapper-use marker verifies no mapper process ran for any denied load.
// @evidence contracts/testing.md#execution-ownership The Go unit owns temporary config/response/package files and direct/resident Programs; restored environment channels select real upstream parsing. A marker checks that no mapper protocol method ran; this case does not certify external process startup/joins or an installed consumer.
func TestLSPMapperPermissionReachesDirectAndResidentLoads(t *testing.T) {
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"noEmit":true,"target":"ESNext","module":"Preserve","moduleResolution":"bundler"},"contentMappers":[{"package":"unused-mapper","extensions":[".data"]}],"files":["main.ts","query.data"]}`)
  writeFile(t, filepath.Join(root, "main.ts"), "export const value = 1;\n")
  writeFile(t, filepath.Join(root, "query.data"), "export const mapped: number = 1;\n")
  marker := filepath.Join(root, "node_modules", "unused-mapper", "mapper-used")
  for _, name := range []string{"package.json", "mapper.cjs"} {
    text, err := os.ReadFile(filepath.Join("testdata", "unused-mapper", name))
    if err != nil {
      t.Fatal(err)
    }
    writeFile(t, filepath.Join(root, "node_modules", "unused-mapper", name), string(text))
  }
  t.Setenv(tsgoArgsEnv, `["--runExternalCode","true"]`)
  t.Setenv(tsgoArgsCwdEnv, root)
  granted, diagnostics, err := loadProgram(root, "tsconfig.json", loadProgramOptions{process: fixtureProcess})
  if err != nil || len(diagnostics) != 0 || granted == nil {
    t.Fatalf("inherited grant: %v / %v", err, diagnostics)
  }
  granted.close()
  _ = os.Remove(marker)
  deny := func(options loadProgramOptions) {
    t.Helper()
    prog, diagnostics, err := loadProgram(root, "tsconfig.json", options)
    if prog != nil {
      diagnostics = append(diagnostics, prog.programDiagnostics()...)
      prog.close()
    }
    var text strings.Builder
    shimdw.FormatASTDiagnosticsWithColorAndContext(&text, diagnostics, root)
    if err != nil || !strings.Contains(text.String(), "TS18068") {
      t.Fatalf("missing permission diagnostic: %v / %s", err, text.String())
    }
    if _, statErr := os.Stat(marker); !os.IsNotExist(statErr) {
      t.Fatalf("denied mapper executed: %v", statErr)
    }
  }
  deny(loadProgramOptions{tsgoArgs: []string{}})
  t.Setenv(tsgoArgsEnv, `["--runExternalCode","true","--runExternalCode","false"]`)
  deny(loadProgramOptions{})
  writeFile(t, filepath.Join(root, "args.rsp"), "--strict true \n")
  t.Setenv(tsgoArgsEnv, `["--runExternalCode","true","@args.rsp"]`)
  cache := newResidentProgramCache()
  defer cache.invalidate()
  opts := &lspCommandOptions{cwd: root, tsconfig: "tsconfig.json", process: fixtureProcess}
  first, diagnostics, _, err := cache.acquire(opts)
  if err != nil || len(diagnostics) != 0 || first == nil {
    t.Fatalf("resident grant: %v / %v", err, diagnostics)
  }
  _ = os.Remove(marker)
  again, _, _, err := cache.acquire(opts)
  if err != nil || again != first {
    t.Fatal("unchanged permission did not reuse its Program")
  }
  writeFile(t, filepath.Join(root, "args.rsp"), "--strict false\n")
  changed, diagnostics, _, err := cache.acquire(opts)
  if err != nil || len(diagnostics) != 0 || changed == nil || changed == first {
    t.Fatalf("changed response file reused its Program: %v / %v", err, diagnostics)
  }
  _ = os.Remove(marker)
  t.Setenv(tsgoArgsEnv, `["--runExternalCode","false","@args.rsp"]`)
  denied, diagnostics, _, err := cache.acquire(opts)
  if denied != nil {
    diagnostics = append(diagnostics, denied.programDiagnostics()...)
  }
  if err != nil || denied == changed {
    t.Fatal("withdrawn permission reused an authorized Program")
  }
  var deniedText strings.Builder
  shimdw.FormatASTDiagnosticsWithColorAndContext(&deniedText, diagnostics, root)
  if !strings.Contains(deniedText.String(), "TS18068") {
    t.Fatalf("missing resident permission diagnostic: %v / %s", err, deniedText.String())
  }
  if content, readErr := os.ReadFile(marker); readErr == nil &&
    (strings.Contains(string(content), "initialize") || strings.Contains(string(content), "transform")) {
    t.Fatalf("withdrawn mapper executed: %s", content)
  }
}
