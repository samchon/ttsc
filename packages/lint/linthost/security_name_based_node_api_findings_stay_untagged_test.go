package linthost

import (
  "strings"
  "testing"
)

// TestSecurityNameBasedNodeApiFindingsStayUntagged verifies the security rules
// that report a global by its name do not stamp the finding with a Node
// deprecation tag.
//
// `detect-new-buffer` and `detect-pseudoRandomBytes` report a `Buffer` or a
// `crypto` that the file does not declare. Another script or a runtime other
// than Node can define that global, so it is not necessarily the DEP0005 /
// DEP0115 API. The rule-level tag grain cannot distinguish those findings, so
// leaving the rules untagged is the sound classification.
//
//  1. Report an undeclared `Buffer` and `crypto` and assert no tags.
//  2. Assert each range remains the exact construct the diagnostic names.
//  3. Keep `detect-buffer-noassert` untagged over its existing whole-call range.
//
// @evidence contracts/testing.md#behavioral-verification Security findings on an undeclared Buffer and crypto have no Node deprecation tags, and their spans cover exactly the named construction/property; the noAssert call also has no tags and a whole-call span.
// @evidence contracts/testing.md#independent-expectations DEP0005 and DEP0115 classify actual Node APIs, not merely the same lexical names. Expected spans come from authored marker strings and literal source offsets, not findings.
// @evidence contracts/testing.md#distinguishing-cases Undeclared names distinguish detection by name from proven Node identity; the Buffer noAssert call pins the separate whole-call range and empty-tag classification.
// @evidence contracts/testing.md#execution-ownership runRuleFindingsSnapshot executes each local Buffer/crypto fixture and the separate noAssert fixture through the engine, loading a Program/checker if the rule requests one. This Test owns all tag and literal-marker range checks in the Go process.
func TestSecurityNameBasedNodeApiFindingsStayUntagged(t *testing.T) {
  cases := []struct {
    rule   string
    source string
    marker string
  }{
    {
      rule:   "security/detect-new-buffer",
      source: "const buffer = new Buffer(input);\nconsole.log(buffer);\n",
      marker: "new Buffer(input)",
    },
    {
      rule:   "security/detect-pseudoRandomBytes",
      source: "const bytes = crypto.pseudoRandomBytes(16);\nconsole.log(bytes);\n",
      marker: "crypto.pseudoRandomBytes",
    },
  }
  for _, testCase := range cases {
    _, _, findings := runRuleFindingsSnapshot(t, testCase.rule, testCase.source, nil)
    if len(findings) != 1 {
      t.Fatalf("%s: findings = %d, want 1 (%+v)", testCase.rule, len(findings), findings)
    }
    finding := findings[0]
    if len(finding.Tags) != 0 {
      t.Fatalf("%s: tags = %v, want none", testCase.rule, finding.Tags)
    }
    start := strings.LastIndex(testCase.source, testCase.marker)
    if finding.Pos != start || finding.End != start+len(testCase.marker) {
      t.Fatalf(
        "%s: range = [%d,%d), want [%d,%d) covering %q",
        testCase.rule,
        finding.Pos,
        finding.End,
        start,
        start+len(testCase.marker),
        testCase.marker,
      )
    }
  }

  noassert := "const value = buffer.readUInt8(0, true);\nconsole.log(value);\n"
  _, _, findings := runRuleFindingsSnapshot(t, "security/detect-buffer-noassert", noassert, nil)
  if len(findings) != 1 {
    t.Fatalf("detect-buffer-noassert findings = %d, want 1 (%+v)", len(findings), findings)
  }
  finding := findings[0]
  if len(finding.Tags) != 0 {
    t.Fatalf("detect-buffer-noassert tags = %v, want none", finding.Tags)
  }
  call := "buffer.readUInt8(0, true)"
  start := strings.Index(noassert, call)
  if finding.Pos != start || finding.End != start+len(call) {
    t.Fatalf(
      "detect-buffer-noassert range = [%d,%d), want [%d,%d) covering the whole call %q",
      finding.Pos,
      finding.End,
      start,
      start+len(call),
      call,
    )
  }
}
