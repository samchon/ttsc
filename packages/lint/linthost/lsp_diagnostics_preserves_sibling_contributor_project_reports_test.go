package linthost

import (
  "path/filepath"
  "strings"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestLSPDiagnosticsPreservesSiblingContributorProjectReports verifies that
// computeLSPDiagnostics preserves live ProjectRuleResult.Report and Fail
// contributions emitted by a contributor file rule while visiting a sibling
// source file, while keeping document-scoped walking when no active project
// rule is configured.
//
//  1. Register a passing project rule and a contributor file rule that calls
//     ProjectResult(...).Fail() and Report(...) when visiting sibling.ts and
//     emits distinct file diagnostics on both main.ts and sibling.ts.
//  2. Run computeLSPDiagnostics for main.ts with both rules enabled and assert
//     result.Document contains only main.ts's finding while result.Project
//     carries sibling.ts's contributed project diagnostic.
//  3. Turn the project rule off and run computeLSPDiagnostics for main.ts
//     again, asserting sibling.ts is no longer visited by the file walk.
//
// @evidence contracts/testing.md#behavioral-verification Exercises computeLSPDiagnostics over a two-file TypeScript project with a registered project rule and contributor file rule, asserting result.Document filtering, result.Project publication of sibling-contributed live reports, and restoration of target-only file walks when the project rule is off.
// @evidence contracts/testing.md#independent-expectations Authored main.ts and sibling.ts sources plus literal contributor report messages and visited-file counters independently define expected document findings, project diagnostics, and walk scope without reading engine internals as the oracle.
// @evidence contracts/testing.md#distinguishing-cases Contrasts an active project rule alongside a contributor file rule (where sibling.ts must run so its live ProjectRuleResult.Report/Fail reaches result.Project without leaking its file finding into result.Document) against the same contributor file rule with the project rule off (where sibling.ts is skipped).
// @evidence contracts/testing.md#execution-ownership Invokes computeLSPDiagnostics in process against a real temporary TypeScript project with restored test-double rule registrations.
func TestLSPDiagnosticsPreservesSiblingContributorProjectReports(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")

  const (
    projectRuleName     = "lsp-sibling-live/project"
    contributorRuleName = "lsp-sibling-live/contributor"
    projectFailureMsg   = "sibling contributed live project failure"
    mainFileMsg         = "main contributor diagnostic"
    siblingFileMsg      = "sibling contributor diagnostic"
  )

  installProjectRuleTestDouble(t, projectRuleTestDouble{
    name: projectRuleName,
  })
  invalidateRuntimeRuleCodes()
  t.Cleanup(invalidateRuntimeRuleCodes)

  visitedSibling := 0
  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{
    name: contributorRuleName,
    check: func(ctx *publicrule.Context) {
      fileName := filepath.Base(string(ctx.File.FileName()))
      if strings.EqualFold(fileName, "sibling.ts") {
        visitedSibling++
        res := ctx.ProjectResult(projectRuleName)
        res.Fail()
        res.Report(projectFailureMsg)
        ctx.Report(ctx.File.AsNode(), siblingFileMsg)
        return
      }
      if strings.EqualFold(fileName, "main.ts") {
        ctx.Report(ctx.File.AsNode(), mainFileMsg)
      }
    },
  })
  invalidateRuntimeRuleCodes()

  root := seedLintProject(t, "import { sibling } from \"./sibling\";\nexport const value = sibling;\n")
  mainFile := filepath.Join(root, "src", "main.ts")
  siblingFile := filepath.Join(root, "src", "sibling.ts")
  writeFile(t, siblingFile, "export const sibling = 1;\n")
  seedLintRules(t, root, map[string]string{
    projectRuleName:     "error",
    contributorRuleName: "error",
  })

  opts := &lspCommandOptions{
    cwd:         root,
    tsconfig:    "tsconfig.json",
    pluginsJSON: lintManifest(t),
    uri:         lintTestFileURI(t, mainFile),
  }

  result, code := computeLSPDiagnostics(opts)
  if code != 0 {
    t.Fatalf("computeLSPDiagnostics returned code %d, want 0", code)
  }
  if visitedSibling != 1 {
    t.Fatalf("sibling.ts visits with active project + contributor rules = %d, want 1", visitedSibling)
  }
  if len(result.Document) != 1 || result.Document[0].Code != contributorRuleName || result.Document[0].Message != mainFileMsg {
    t.Fatalf("result.Document = %#v, want only main.ts finding %q", result.Document, mainFileMsg)
  }
  if result.Project == nil || len(result.Project.Diagnostics) != 1 {
    t.Fatalf("result.Project = %#v, want 1 sibling-contributed project diagnostic", result.Project)
  }
  projDiag := result.Project.Diagnostics[0]
  if projDiag.Code != projectRuleName || projDiag.Message != projectFailureMsg || projDiag.Severity != 1 {
    t.Fatalf("result.Project.Diagnostics[0] = %#v, want code=%q message=%q severity=1", projDiag, projectRuleName, projectFailureMsg)
  }

  // With the project rule disabled ("off"), no active project-rule reporter
  // exists, so runDocumentLintCycle must keep scoping file rules to main.ts.
  visitedSibling = 0
  seedLintRules(t, root, map[string]string{
    projectRuleName:     "off",
    contributorRuleName: "error",
  })
  offResult, offCode := computeLSPDiagnostics(opts)
  if offCode != 0 {
    t.Fatalf("computeLSPDiagnostics (project off) returned code %d, want 0", offCode)
  }
  if visitedSibling != 0 {
    t.Fatalf("sibling.ts visits with project rule off = %d, want 0", visitedSibling)
  }
  if len(offResult.Document) != 1 || offResult.Document[0].Message != mainFileMsg {
    t.Fatalf("offResult.Document = %#v, want only main.ts finding", offResult.Document)
  }
  if offResult.Project == nil || len(offResult.Project.Diagnostics) != 0 {
    t.Fatalf("offResult.Project = %#v, want empty project diagnostics when project rule is off", offResult.Project)
  }
}
