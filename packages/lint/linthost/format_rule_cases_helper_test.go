package linthost

import (
  "encoding/json"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// formatRuleCase is one source that a single format rule decides.
type formatRuleCase struct {
  name string
  // ext is the source extension, ".ts" when empty.
  ext string
  // options is the rule's option object as JSON, absent when empty.
  options string
  src     string
  // want is the text after the rule's edits. Empty means the rule reports
  // nothing.
  want string
}

// assertFormatRuleCases runs one syntax-only format rule over each source alone
// and applies its edits once, in memory. An edit that changes nothing, an edit
// reported twice and a finding on the settled text each fail the case. A case
// that passes with an edit is the rule's witness for the package's audit. Use
// assertFormatCases when the layout takes several rules or passes.
func assertFormatRuleCases(t *testing.T, rule string, cases []formatRuleCase) {
  t.Helper()
  runBesideOthers(t)
  for _, c := range cases {
    t.Run(c.name, func(t *testing.T) {
      var options json.RawMessage
      if c.options != "" {
        options = json.RawMessage(c.options)
      }
      engine, err := newRuleSnapshotEngine(rule, options)
      if err != nil {
        t.Fatalf("%s: %v", rule, err)
      }
      if engine.NeedsTypeChecker() {
        t.Fatalf("%s needs a checker, which this helper does not provide", rule)
      }
      path := "/src/main" + c.ext
      if c.ext == "" {
        path += ".ts"
      }
      run := func(text string) []*Finding {
        parse := parseTSFile
        if strings.HasSuffix(path, ".tsx") {
          parse = parseTSXFile
        }
        return engine.Run([]*shimast.SourceFile{parse(t, path, text)}, nil)
      }
      findings := run(c.src)
      if c.want == "" {
        if len(findings) != 0 {
          t.Fatalf("%s: want no finding, got %d: %+v", rule, len(findings), findings)
        }
        return
      }
      if c.want == c.src {
        t.Fatal("an unchanged source takes no want")
      }
      seen := map[TextEdit]bool{}
      for _, finding := range findings {
        if finding.Rule != rule || !finding.IsFormat {
          t.Fatalf("%s: not a finding of this format rule: %+v", rule, finding)
        }
        for _, edit := range finding.Fix {
          if c.src[edit.Pos:edit.End] == edit.Text || seen[edit] {
            t.Fatalf("%s: edit changes nothing or repeats another: %+v", rule, edit)
          }
          seen[edit] = true
        }
      }
      edits := selectTextEditGroups(c.src, findings, nil)
      if got := applySelectedTextEdits(c.src, edits); got != c.want {
        t.Fatalf("%s: text mismatch:\nwant %q\ngot  %q", rule, c.want, got)
      }
      if again := run(c.want); len(again) != 0 {
        t.Fatalf("%s: the settled text is reported again: %+v", rule, again)
      }
      kind := behavioralWitnessEngine
      if options != nil {
        kind = behavioralWitnessOptions
      }
      recordFindingBehavioralWitnesses(t, findings, kind)
    })
  }
}
