package linthost

import (
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimdw "github.com/microsoft/typescript-go/shim/diagnosticwriter"

  "github.com/samchon/ttsc/packages/ttsc/test/contentmapper"
)

// TestLSPMapperPermissionReachesDirectAndResidentLoads verifies the secondary
// compiler bootstrap honors inherited permission and explicit suppression.
//
// A mapper is a program of the project, so it may run only where the caller
// allowed it. Allowed loads must reach it, and denied loads must report TS18068
// without starting it.
//
//  1. Load a project with one mapped file, and serve its mapper in this process.
//  2. Require an inherited grant to start it once and to map the file without a
//     diagnostic. Require an empty and a withdrawn permission to start nothing.
//  3. Reuse a resident Program under an unchanged grant, and load again after a
//     response file changed.
//  4. Withdraw the permission, and require the resident load to be denied too.
//
// @evidence contracts/testing.md#behavioral-verification The real upstream 7.1 compiler loader and the direct and resident wrappers map the file through the served mapper under an inherited permission. Explicit empty and last-false assignments answer TS18068 in Program diagnostics, and a changed response file rebuilds the authorized Program.
// @evidence contracts/testing.md#independent-expectations Literal true and false arguments define authorization and TS18068 defines denial. The mapper returns a declaration that the source text does not hold, so only a mapped file type-checks. Pointer identity defines unchanged reuse.
// @evidence contracts/testing.md#distinguishing-cases Covers inherited grant, explicit empty suppression, last-assignment withdrawal, unchanged resident reuse, a same-length response edit and a separate withdrawn permission. A grant that did not arrive starts no mapper and fails, as does a denied load that starts one.
// @evidence contracts/testing.md#execution-ownership The Go unit owns temporary config, response and package files and the direct and resident Programs; restored environment channels select real upstream parsing. The mapper answers on goroutines of the test through the connection of its lintProcess, so no process starts. This case does not certify external process startup or an installed consumer.
func TestLSPMapperPermissionReachesDirectAndResidentLoads(t *testing.T) {
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"noEmit":true,"target":"ESNext","module":"Preserve","moduleResolution":"bundler"},"contentMappers":[{"package":"unused-mapper","extensions":[".data"]}],"files":["main.ts","query.data"]}`)
  writeFile(t, filepath.Join(root, "main.ts"), "import { mapped } from \"./query.data\";\nexport const value: 42 = mapped;\n")
  writeFile(t, filepath.Join(root, "query.data"), "forty-two\n")
  writeFile(t, filepath.Join(root, "node_modules", "unused-mapper", "package.json"), `{"name":"unused-mapper","version":"1.0.0","typescript":{"contentMapper":{"exec":["mapper"]}}}`)
  mapper := contentmapper.Serve(contentmapper.Mapper{Transform: func(string, string) string {
    return "export declare const mapped: 42;\n"
  }})
  process := &lintProcess{wrapHost: shareFixtureLibraries, startMapper: mapper.Start}
  // allowed requires one mapper more, and a Program that holds the mapped text.
  started := 0
  allowed := func(name string, prog *program, diagnostics []*shimast.Diagnostic, err error) {
    t.Helper()
    if err != nil || prog == nil {
      t.Fatalf("%s: %v / %v", name, err, diagnostics)
    }
    started++
    text := formatMapperDiagnostics(root, append(diagnostics, prog.programDiagnostics()...))
    if text != "" || len(mapper.Starts()) != started {
      t.Fatalf("%s started %v and reported %q, want %d starts and no report", name, mapper.Starts(), text, started)
    }
  }
  denied := func(name string, prog *program, diagnostics []*shimast.Diagnostic, err error) {
    t.Helper()
    if prog != nil {
      diagnostics = append(diagnostics, prog.programDiagnostics()...)
    }
    text := formatMapperDiagnostics(root, diagnostics)
    if err != nil || !strings.Contains(text, "TS18068") || len(mapper.Starts()) != started {
      t.Fatalf("%s started %v and reported %v / %q, want %d starts and TS18068", name, mapper.Starts(), err, text, started)
    }
  }

  t.Setenv(tsgoArgsEnv, `["--runExternalCode","true"]`)
  t.Setenv(tsgoArgsCwdEnv, root)
  prog, diagnostics, err := loadProgram(root, "tsconfig.json", loadProgramOptions{process: process})
  allowed("an inherited grant", prog, diagnostics, err)
  prog.close()
  prog, diagnostics, err = loadProgram(root, "tsconfig.json", loadProgramOptions{process: process, tsgoArgs: []string{}})
  denied("an empty argument list", prog, diagnostics, err)
  if prog != nil {
    prog.close()
  }
  t.Setenv(tsgoArgsEnv, `["--runExternalCode","true","--runExternalCode","false"]`)
  prog, diagnostics, err = loadProgram(root, "tsconfig.json", loadProgramOptions{process: process})
  denied("a permission withdrawn by the last argument", prog, diagnostics, err)
  if prog != nil {
    prog.close()
  }

  writeFile(t, filepath.Join(root, "args.rsp"), "--strict true \n")
  t.Setenv(tsgoArgsEnv, `["--runExternalCode","true","@args.rsp"]`)
  cache := newResidentProgramCache()
  defer cache.invalidate()
  opts := &lspCommandOptions{cwd: root, tsconfig: "tsconfig.json", process: process}
  first, diagnostics, _, err := cache.acquire(opts)
  allowed("a resident grant", first, diagnostics, err)
  again, _, _, err := cache.acquire(opts)
  if err != nil || again != first || len(mapper.Starts()) != started {
    t.Fatalf("an unchanged permission did not reuse its Program: %v after %v", err, mapper.Starts())
  }
  writeFile(t, filepath.Join(root, "args.rsp"), "--strict false\n")
  changed, diagnostics, _, err := cache.acquire(opts)
  if changed == first {
    t.Fatal("a changed response file reused its Program")
  }
  allowed("a changed response file", changed, diagnostics, err)
  t.Setenv(tsgoArgsEnv, `["--runExternalCode","false","@args.rsp"]`)
  withdrawn, diagnostics, _, err := cache.acquire(opts)
  if withdrawn == changed {
    t.Fatal("a withdrawn permission reused an authorized Program")
  }
  denied("a withdrawn resident permission", withdrawn, diagnostics, err)
}

func formatMapperDiagnostics(root string, diagnostics []*shimast.Diagnostic) string {
  var text strings.Builder
  shimdw.FormatASTDiagnosticsWithColorAndContext(&text, diagnostics, root)
  return text.String()
}
