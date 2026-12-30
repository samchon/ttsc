package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestKeptFindingsFollowTheCompilerOptionTheyRestOn verifies that a finding of a
// rule without a checker falls when the compiler option it asked for changes, in
// every host that keeps findings.
//
// `consistent-generic-constructors` accepts an annotation under
// `isolatedDeclarations`, because the compiler demands one. The rule asks for no
// type and the source stays the same, so only the kept answer tells that a finding
// is old.
//
//  1. Check an annotated variable without the option, then again without a change.
//     Require the finding, and no run in the second check.
//  2. Turn the option on, off and on, and require the finding only while it is off.
//
// @evidence contracts/testing.md#behavioral-verification Real cycles of a resident project, of a resident workspace package and of one-shot checks over kept state print their reports.
// @evidence contracts/testing.md#independent-expectations The rule of typescript-eslint reports nothing in favor of the constructor under this option.
// @evidence contracts/testing.md#distinguishing-cases The option takes both values twice, and a check without a change stands beside them.
// @evidence contracts/testing.md#execution-ownership The cycles run in process over a temporary project, and each cache belongs to the state under test.
func TestKeptFindingsFollowTheCompilerOptionTheyRestOn(t *testing.T) {
  runBesideOthers(t)
  options := func(isolated string) string {
    return `"skipDefaultLibCheck":true,"lib":["ES5"],"types":[],"noEmit":true,"declaration":true,"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","isolatedDeclarations":` + isolated
  }
  configuration := func(isolated string) string {
    return `{"compilerOptions":{` + options(isolated) + `},"include":["src"]}`
  }
  for name, host := range keptFindingsHosts(keptFindingsConsumer{options: options("false"), main: "import \"../../project/src/box\";\n"}) {
    t.Run(name, func(t *testing.T) {
      t.Parallel()
      root := realProjectPath(t.TempDir())
      project, settings := filepath.Join(root, "project"), filepath.Join(root, "project", "tsconfig.json")
      writeFile(t, filepath.Join(project, "package.json"), `{"name":"project","devDependencies":{"@ttsc/lint":"*"}}`)
      writeFile(t, filepath.Join(project, "lint.config.json"), `{"rules":{"typescript/consistent-generic-constructors":"error"}}`)
      writeFile(t, filepath.Join(project, "src", "box.ts"), "export class Box<T> {\n  value?: T;\n}\nexport const box: Box<1> = new Box();\n")
      writeFile(t, settings, configuration("false"))
      check := host(t, root)
      // The Program of a workspace package has the options of its consumer.
      if name == "resident workspace package" {
        settings = filepath.Join(root, "consumer", "tsconfig.json")
      }
      for _, step := range []struct {
        name, isolated string
        reports, runs  int
      }{
        {"without the option", "", 1, -1},
        {"without a change", "", 1, 0},
        {"with the option", "true", 0, -1},
        {"without it again", "false", 1, -1},
        {"with it again", "true", 0, -1},
      } {
        var changed []string
        if step.isolated != "" {
          writeFile(t, settings, configuration(step.isolated))
          changed = []string{settings}
        }
        report, runs := check(t, changed...)
        if reports := strings.Count(report, "[typescript/consistent-generic-constructors]"); reports != step.reports || step.runs >= 0 && runs != step.runs {
          t.Fatalf("%s: %d reports and %d files run, want %d and %d\n%s", step.name, reports, runs, step.reports, step.runs, report)
        }
      }
    })
  }
}
