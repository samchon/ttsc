package linthost

import (
  "path/filepath"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestProgramContributorsShareStandaloneChecker verifies both public file rule
// adapters and a directly registered rule use the standalone checker.
//
//  1. Enable a contributor, a formatter and a raw rule in separate lint cycles.
//  2. Load a multi-file program with four compiler checkers.
//  3. Compare each observed checker with the standalone checker.
//
// @evidence contracts/testing.md#behavioral-verification The registered contributor adapters run over the actual lint program with its real checker allocation.
// @evidence contracts/testing.md#independent-expectations Each checker pointer must be the standalone checker owned by the program, and all four authored source files must be visited.
// @evidence contracts/testing.md#distinguishing-cases The two adapters and a directly registered rule each run in isolation, so one rule cannot enable the standalone path on behalf of another.
// @evidence contracts/testing.md#execution-ownership The Go unit owns its temporary source files and a registry for each rule.
func TestProgramContributorsShareStandaloneChecker(t *testing.T) {
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"]},"include":["*.ts"]}`)
  files := []string{"a.ts", "b.ts", "c.ts", "d.ts"}
  for _, file := range files {
    writeFile(t, filepath.Join(root, file), "export const value = 1;\n")
  }
  verify := func(name string, registry *ruleRegistry, observer *standaloneCheckerObserver) {
    t.Run(name, func(t *testing.T) {
      engine := registry.newEngine(RuleConfig{name: SeverityWarn}, false)
      prog, diags, err := loadProgram(root, "tsconfig.json", loadProgramOptions{
        checkers: 4, needsRuleChecker: engine.needsStandalone, process: fixtureProcess,
      })
      if err != nil || len(diags) != 0 || prog == nil {
        t.Fatalf("load: program=%v diagnostics=%v error=%v", prog, diags, err)
      }
      defer prog.close()
      prog.runLintCycle(engine)
      if prog.checker == nil || len(observer.seen) != len(files) {
        t.Fatalf("standalone=%p, visits=%d", prog.checker, len(observer.seen))
      }
      for _, checker := range observer.seen {
        if checker != prog.checker {
          t.Errorf("got checker %p, want %p", checker, prog.checker)
        }
      }
    })
  }
  for _, format := range []bool{false, true} {
    contributor := &standaloneCheckerObserver{format: format}
    verify(contributor.Name(), contributedRegistry(t, []publicrule.Rule{contributor}), contributor)
  }
  direct := &directCheckerObserver{}
  verify(direct.Name(), fixtureRegistry(direct), &direct.standaloneCheckerObserver)
  retired := &standaloneCheckerObserver{name: "solid/jsx-uses-vars"}
  verify(retired.Name(), contributedRegistry(t, []publicrule.Rule{retired}), retired)
}
