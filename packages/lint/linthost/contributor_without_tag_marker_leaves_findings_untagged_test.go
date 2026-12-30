package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/samchon/ttsc/packages/lint/rule"
  "testing"
)

// TestContributorWithoutTagMarkerLeavesFindingsUntagged verifies a rule that
// supplies no tags, or does not implement TaggedRule, produces untagged
// findings. It is the negative twin of TestContributorTaggedRuleMarksFindings.
//
// Most findings are neither unnecessary nor deprecated, so untagged is the
// default and must survive. If the plumbing tagged everything, a plain rule's
// findings could be greyed out, telling authors correct code is
// unnecessary.
//
//  1. Run both a contributor returning nil tags and one lacking the optional tag marker on the same source.
//  2. Require one original-message untagged warning finding from each adapter.
//
// @evidence contracts/testing.md#behavioral-verification Both a contributor returning nil tags and a separate contributor that has no DiagnosticTags method produce one untagged warning finding with original flagged message.
// @evidence contracts/testing.md#independent-expectations Literal nil tag identity and successful warning finding are the independently required default; a nonnil empty classification or recovered error cannot satisfy the observation.
// @evidence contracts/testing.md#distinguishing-cases Original nil marker result is retained and contrasted with genuine marker absence on the same source and rule identity; the sibling nonempty-tag test provides the positive stamping control.
// @evidence contracts/testing.md#execution-ownership Real contributor inspections and Engine dispatch execute directly in-process with one registry for each contributor; no structural source inspection, native artifact, consumer install or editor is used.
func TestContributorWithoutTagMarkerLeavesFindingsUntagged(t *testing.T) {
  file := parseTS(t, "const x = 1;\n")
  config := RuleConfig{"demo/tagged": SeverityWarn}
  for _, contributor := range []rule.Rule{taggedContributor{tags: nil}, untaggedContributor{}} {
    findings := contributedRegistry(t, []rule.Rule{contributor}).
      newEngine(config, false).
      Run([]*shimast.SourceFile{file}, nil)
    if err := validateSemanticRuleFindings(config, findings); err != nil {
      t.Errorf("%T: %v", contributor, err)
    }
    if len(findings) != 1 || findings[0].Tags != nil || findings[0].Message != "flagged" {
      t.Errorf("%T: want one finding without a tag, got %+v", contributor, findings)
    }
  }
}
