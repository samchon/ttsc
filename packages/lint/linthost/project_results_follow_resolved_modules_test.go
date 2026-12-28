//go:build !js || !wasm

package linthost

import (
  "path/filepath"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// readsModuleRule reports the Program's answer for one directory import.
type readsModuleRule struct{ readsSourcesRule }

func (r readsModuleRule) Check(ctx *publicrule.ProjectContext) {
  *r.runs++
  main := filepath.ToSlash(filepath.Join(r.root, "main.ts"))
  target, ok := ctx.ResolvedModule(main, "./dep")
  if again, found := ctx.ResolvedModule(main, "./dep"); again != target || found != ok {
    ctx.Report("conflicting answers")
  } else if ok {
    ctx.Report(filepath.Base(target))
  } else {
    ctx.Report("missing")
  }
}

// TestProjectResultsFollowResolvedModules verifies that the host confirms a
// module target before reusing a project finding (#3283).
//
//  1. Include both targets in the Program and import a directory naming one.
//  2. Repeat on shared resolutions, then reload an equivalent manifest.
//  3. Change only the manifest to redirect, lose and restore the import.
//
// @evidence contracts/testing.md#behavioral-verification The project engine runs a registered rule against the compiler's resolved modules and retains its findings between generations.
// @evidence contracts/testing.md#independent-expectations The manifest alone names the entry file. An empty package with no index resolves nothing, and neither does an importer that names no place. Repeated questions on one Program have the same answer.
// @evidence contracts/testing.md#distinguishing-cases Both targets stay selected, including during the miss. Equal reloads reuse a result and unchanged resolution maps need no lookup.
// @evidence contracts/testing.md#execution-ownership Real Programs load from a temporary directory in the unit process. The test closes each one and owns the rule registry.
func TestProjectResultsFollowResolvedModules(t *testing.T) {
  root := realProjectPath(t.TempDir())
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noLib":true,"module":"ESNext","moduleResolution":"Bundler"},"files":["main.ts","dep/one.ts","dep/two.ts"]}`)
  writeFile(t, filepath.Join(root, "main.ts"), "export { value } from './dep';\n")
  writeFile(t, filepath.Join(root, "dep", "one.ts"), "export const value = 1;\n")
  writeFile(t, filepath.Join(root, "dep", "two.ts"), "export const value = 2;\n")
  runs := 0
  rule := readsModuleRule{readsSourcesRule{root: root, runs: &runs}}
  engine := contributedRegistry(t, nil, rule).newEngine(RuleConfig{rule.Name(): SeverityError}, false)
  results := &projectResults{}
  files := shimcompiler.NewParsedFileCache()
  for i, row := range []struct {
    manifest, want string
    checks         int
  }{
    {`{"types":"./one.ts"}`, "one.ts", 1},
    {`{"types":"./one.ts","description":"same target"}`, "one.ts", 1},
    {`{"types":"./two.ts"}`, "two.ts", 2},
    {`{}`, "missing", 3},
    {`{"types":"./one.ts"}`, "one.ts", 4},
  } {
    writeFile(t, filepath.Join(root, "dep", "package.json"), row.manifest)
    prog, diagnostics, err := loadFixtureProgram(t, root, loadProgramOptions{parsedFiles: files})
    if err != nil || len(diagnostics) != 0 || prog == nil {
      t.Fatalf("load %s: %v, diagnostics: %v", row.manifest, err, diagnostics)
    }
    main := filepath.ToSlash(filepath.Join(root, "main.ts"))
    if target, found := prog.resolvedModule("main.ts", "./dep"); found {
      t.Errorf("%s: an importer without a directory resolved to %s", row.manifest, target)
    }
    target, found := prog.resolvedModule(main, "./dep")
    if found != (row.want != "missing") || found && filepath.Base(target) != row.want {
      prog.close()
      t.Fatalf("%s: compiler answered %q, %t, want %s", row.manifest, target, found, row.want)
    }
    for attempt := range 2 {
      evaluation := prog.projectEvaluation(prog.identity, prog.userSourceFiles(), results)
      resolve, calls := evaluation.modules, 0
      evaluation.modules = func(importer, specifier string) (string, bool) {
        calls++
        return resolve(importer, specifier)
      }
      findings := engine.evaluateProjectCycle(evaluation).finalize()
      if len(findings) != 1 {
        prog.close()
        t.Fatalf("%s: got %d findings, want one", row.manifest, len(findings))
      }
      if findings[0].Message != row.want {
        if i < 2 {
          prog.close()
          t.Fatalf("initial package entry: got %s, want %s", findings[0].Message, row.want)
        }
        t.Errorf("project result ignored a changed module answer: %s, want %s, got %s", row.manifest, row.want, findings[0].Message)
      }
      if runs != row.checks {
        t.Errorf("%s: %d checks, want %d", row.manifest, runs, row.checks)
      }
      if want := 1 - attempt; calls != want {
        t.Errorf("%s: %d module lookups, want %d", row.manifest, calls, want)
      }
    }
    prog.close()
  }
}
