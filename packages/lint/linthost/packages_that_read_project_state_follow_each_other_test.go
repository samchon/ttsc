//go:build !js || !wasm

package linthost

import (
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestPackagesThatReadProjectStateFollowEachOther verifies that no other
// package's project rule runs between a package's project rules and the file
// rules that read what they published.
//
//  1. Let one project rule keep the package it checked last in itself, as a
//     contributor may, and publish the same package.
//  2. Run two packages whose file rule compares both, in one call.
//  3. Require both file rules to meet their own package.
//
// @evidence contracts/testing.md#behavioral-verification runPackages runs project and file rules of two packages through the real engine.
// @evidence contracts/testing.md#independent-expectations The published state names the package, so the rule's own memory must name the same one.
// @evidence contracts/testing.md#distinguishing-cases Two packages are needed: running both project rules first leaves the first package with the memory of the second.
// @evidence contracts/testing.md#execution-ownership Doubles in a registry of the test over parsed files.
func TestPackagesThatReadProjectStateFollowEachOther(t *testing.T) {
  const projectName, fileName = "project-test/remembers", "project-test/compares"
  last := ""
  remembers := projectRuleTestDouble{name: projectName, check: func(ctx *publicrule.ProjectContext) {
    last = ctx.Identity.PhysicalProjectRoot
    ctx.SetState(last)
  }}
  met := map[string]string{}
  compares := projectResultFileRuleTestDouble{name: fileName, check: func(ctx *publicrule.Context) {
    published, _ := ctx.ProjectResult(projectName).State.(string)
    met[published] = last
  }}
  registry := contributedRegistry(t, []publicrule.Rule{compares}, remembers)

  var runs []*packageRun
  for _, root := range []string{"/app", "/api"} {
    files := []*shimast.SourceFile{parseTSFile(t, root+"/src/index.ts", "export {};\n")}
    runs = append(runs, &packageRun{
      engine:           registry.newEngine(RuleConfig{projectName: SeverityError, fileName: SeverityError}, false),
      files:            files,
      currentDirectory: root,
      affected:         allFilesAffected(),
      evaluation: &projectEvaluation{
        identity: publicrule.ProjectIdentity{PhysicalProjectRoot: root},
        files:    files,
      },
    })
  }
  (&program{}).runPackages(runs)
  if len(met) != 2 || met["/app"] != "/app" || met["/api"] != "/api" {
    t.Fatalf("file rules met another package's project rule: %v", met)
  }
}
