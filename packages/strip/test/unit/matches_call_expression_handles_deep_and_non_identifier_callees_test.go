package strip_test

import (
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"

  "github.com/samchon/ttsc/packages/strip/test/internal/shared"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestMatchesCallExpressionHandlesDeepAndNonIdentifierCallees verifies direct
// AST callee matching strips dotted call chains deeper than the stack buffer
// while preserving non-identifier callees and nested statements.
//
//  1. Seed a project with a strip config matching a 10-segment dotted call and a
//     wildcard prefix.
//  2. Include matching deep calls, wildcard calls, a call on a call result, and
//     an element-access call in both block and single-statement if bodies.
//  3. Apply linked strip and assert only matching identifier chains are removed.
//
// @evidence contracts/testing.md#behavioral-verification Loads a real Program, runs ApplyLinkedPlugins, and asserts printed AST output strips the 10-segment exact call and wildcard call while preserving non-identifier callees.
// @evidence contracts/testing.md#independent-expectations Expected retained and removed statements follow directly from the configured exact 10-segment pattern and wildcard prefix against the authored fixture source.
// @evidence contracts/testing.md#distinguishing-cases Owns deep (>8 segment) stack-spill chains and non-identifier callees in direct AST matching; default console/debugger behavior is owned by the existing unit tests.
// @evidence contracts/testing.md#execution-ownership Go unit test in packages/strip/test/unit running in-process driver.LoadProgram and ApplyLinkedPlugins with no host binary.
func TestMatchesCallExpressionHandlesDeepAndNonIdentifierCallees(t *testing.T) {
  t.Setenv("TTSC_PLUGIN_CONFIG_DIR", "")
  root := t.TempDir()
  shared.WriteFile(t, filepath.Join(root, "tsconfig.json"), `{
    "compilerOptions": { "target": "ES2022", "module": "ESNext", "strict": false },
    "include": ["src/**/*.ts"]
  }`)
  shared.WriteFile(t, filepath.Join(root, "strip.config.json"), `{
    "calls": ["a.b.c.d.e.f.g.h.i.j", "trace.*"],
    "statements": []
  }`)
  shared.WriteFile(t, filepath.Join(root, "src/main.ts"), `declare const a: any;
declare const trace: any;
declare function getLogger(): { log: (x: string) => void };
declare const list: Array<{ log: (x: string) => void }>;
export function run(flag: boolean): void {
  a.b.c.d.e.f.g.h.i.j("deep-removed");
  if (flag) trace.step.nested("wildcard-removed");
  getLogger().log("keep-call-callee");
  list[0].log("keep-element-callee");
  a.b.c.d.e.f.g.h.i.k("keep-different-leaf");
}
`)

  t.Setenv(driver.LinkedPluginsEnv, stripManifest(t))
  prog, diags, err := driver.LoadProgram(root, filepath.Join(root, "tsconfig.json"), driver.LoadProgramOptions{ForceNoEmit: true})
  if err != nil || len(diags) != 0 || prog == nil {
    t.Fatalf("load: %v %v", err, diags)
  }
  t.Cleanup(func() { _ = prog.Close() })
  if err := prog.ApplyLinkedPlugins(); err != nil {
    t.Fatalf("ApplyLinkedPlugins: %v", err)
  }

  var source *shimast.SourceFile
  for _, file := range prog.TSProgram.SourceFiles() {
    if strings.HasSuffix(filepath.ToSlash(string(file.FileName())), "/src/main.ts") {
      source = file
    }
  }
  if source == nil {
    t.Fatal("main.ts missing from Program")
  }
  printed := shimprinter.EmitSourceFile(shimprinter.NewPrinter(shimprinter.PrinterOptions{}, shimprinter.PrintHandlers{}, nil), source)
  for _, forbidden := range []string{"deep-removed", "wildcard-removed"} {
    if strings.Contains(printed, forbidden) {
      t.Fatalf("expected %q to be stripped:\n%s", forbidden, printed)
    }
  }
  for _, required := range []string{"keep-call-callee", "keep-element-callee", "keep-different-leaf"} {
    if !strings.Contains(printed, required) {
      t.Fatalf("expected %q to be preserved:\n%s", required, printed)
    }
  }
}
