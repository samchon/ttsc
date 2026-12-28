package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestKeptFindingsFollowTheNameOfAPackage verifies that a finding of a type rule
// falls when the package it rests on gets another name, in every host that keeps
// findings.
//
// The specifiers of a rule name a package by its manifest. A new name there
// changes no type and no source, so only the kept answer tells that a finding is
// old.
//
//  1. Check a spread of a class from a package that the option allows, beside a
//     file that asks for no package. Check again without a change, and require that
//     a one-shot check runs no file.
//  2. Rename the package, rename it back and take the name away. Require the
//     finding under every other name, and a run of the asking file alone.
//
// @evidence contracts/testing.md#behavioral-verification Real cycles of a resident project, of a resident workspace package and of one-shot checks over kept state print their reports.
// @evidence contracts/testing.md#independent-expectations The option names one package, and the manifest on disk says which one the class belongs to.
// @evidence contracts/testing.md#distinguishing-cases The allowed name stands beside another one, a manifest without a name and an unchanged one, and the asking file beside one that asks nothing.
// @evidence contracts/testing.md#execution-ownership The cycles run in process over a temporary project, and each cache belongs to the state under test.
func TestKeptFindingsFollowTheNameOfAPackage(t *testing.T) {
  runBesideOthers(t)
  const compiler = `"skipDefaultLibCheck":true,"lib":["ES2015"],"types":[],"noEmit":true,"target":"ES2022","module":"ESNext","moduleResolution":"Bundler"`
  const rules = `{"rules":{"typescript/no-misused-spread":["error",{"allow":[{"from":"package","name":"Shared","package":"real"}]}]}}`
  for name, host := range keptFindingsHosts(keptFindingsConsumer{
    options: compiler,
    main:    "import \"../../project/src/asking\";\nimport \"../../project/src/plain\";\n",
  }) {
    t.Run(name, func(t *testing.T) {
      t.Parallel()
      root := realProjectPath(t.TempDir())
      project := filepath.Join(root, "project")
      folder := filepath.Join(project, "node_modules", "alias")
      manifest := filepath.Join(folder, "package.json")
      writeFile(t, filepath.Join(project, "package.json"), `{"name":"project","devDependencies":{"@ttsc/lint":"*"}}`)
      writeFile(t, filepath.Join(project, "tsconfig.json"), `{"compilerOptions":{`+compiler+`},"include":["src"]}`)
      writeFile(t, filepath.Join(project, "lint.config.json"), rules)
      writeFile(t, filepath.Join(project, "src", "asking.ts"), "import { Shared } from \"alias\";\ndeclare const shared: Shared;\nexport const copy = { ...shared };\n")
      writeFile(t, filepath.Join(project, "src", "plain.ts"), "export const plain = { ...{ a: 1 } };\n")
      writeFile(t, filepath.Join(folder, "index.d.ts"), "export declare class Shared {\n  a: number;\n}\n")
      writeFile(t, manifest, `{"name":"real","types":"index.d.ts"}`)
      check := host(t, root)
      for _, step := range []struct {
        name, manifest string
        reports, runs  int
      }{
        {"the allowed name", "", 0, 2},
        {"no change", "", 0, 0},
        {"another name", `{"name":"other","types":"index.d.ts"}`, 1, 1},
        {"the allowed name again", `{"name":"real","types":"index.d.ts"}`, 0, 1},
        {"no name", `{"types":"index.d.ts"}`, 1, 1},
      } {
        var changed []string
        if step.manifest != "" {
          writeFile(t, manifest, step.manifest)
          changed = []string{manifest}
        }
        report, runs := check(t, changed...)
        // The resident hosts count the runs of another kind of rule.
        if reports := strings.Count(report, "[typescript/no-misused-spread]"); reports != step.reports || name == "one-shot checks" && runs != step.runs {
          t.Fatalf("%s: %d reports and %d files run, want %d and %d\n%s", step.name, reports, runs, step.reports, step.runs, report)
        }
      }
    })
  }
}
