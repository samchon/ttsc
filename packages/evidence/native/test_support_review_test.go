package evidence

import (
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// runReviewRule drives the review rule with no options, the only form the host
// ever delivers: the rule declares `AcceptsTtscLintOptions() false`, so a
// configured options object is refused at engine construction and Check never
// runs against one.
func runReviewRule(t *testing.T, path string, content string) []string {
  t.Helper()
  file := parseTestSourceFile(t, path, content)
  reporter := &capturedFileReporter{}
  reviewRule{}.Check(
    rule.NewContext(file, nil, rule.SeverityError, nil, reporter),
    file.AsNode(),
  )
  return reporter.messages
}

// assertReviewed requires that the reviews of source answer for exactly the
// listed acknowledgements, each spelled as a diagnostic spells it, such as
// "@evidence for 'docs/spec.md#pricing'", and leave nothing to report.
//
// A rule that reads no citation is as silent as a satisfied one. The same source
// without its review tags must therefore report each acknowledgement once.
func assertReviewed(t *testing.T, path string, source string, acknowledgements ...string) {
  t.Helper()
  if len(acknowledgements) == 0 {
    t.Fatal("a reviewed source must name the acknowledgements that its reviews answer for")
  }
  assertNoProblems(t, runReviewRule(t, path, source))

  bare := strings.NewReplacer("@evidenceExcludeReview ", "", "@evidenceReview ", "").Replace(source)
  if bare == source {
    t.Fatal("the source holds no review to take away")
  }
  messages := runReviewRule(t, path, bare)
  if len(messages) != len(acknowledgements) {
    t.Fatalf("expected %q to be unreviewed only, got:\n%s", acknowledgements, strings.Join(messages, "\n"))
  }
  for _, acknowledgement := range acknowledgements {
    if countProblemsContaining(messages, "Unreviewed "+acknowledgement) != 1 {
      t.Fatalf("%s is not unreviewed once:\n%s", acknowledgement, strings.Join(messages, "\n"))
    }
  }
}
