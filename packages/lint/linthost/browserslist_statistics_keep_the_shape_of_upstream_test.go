package linthost

import (
  "path/filepath"
  "slices"
  "testing"
)

// TestBrowserslistStatisticsKeepTheShapeOfUpstream verifies what the resolver
// reads from each shape of a `browserslist-stats.json`.
//
// A file it cannot read fails every query of the project, so one it wrongly
// refuses silences the rule, and one it wrongly accepts moves the targets.
//
//  1. Write one file per row and resolve a query over its usages.
//  2. Require the versions, no statistics at all, or a file that fails also a
//     query without statistics.
//
// @evidence contracts/testing.md#behavioral-verification The resolver finds and reads a real file, and answers two queries over it.
// @evidence contracts/testing.md#independent-expectations Browserslist 4.28 reads the file by JSON.parse, `in`, `typeof` and `Object.keys`. JavaScript defines each of them for every shape.
// @evidence contracts/testing.md#distinguishing-cases An empty object, a list and null hold no usage, a falsy scalar is no file, and a truthy one is an error. Content behind the value differs from white space.
// @evidence contracts/testing.md#execution-ownership One temporary directory per row. The test stays sequential because it sets variables.
func TestBrowserslistStatisticsKeepTheShapeOfUpstream(t *testing.T) {
  runAlone(t)
  for _, name := range []string{"BROWSERSLIST_STATS", "BROWSERSLIST_ROOT_PATH"} {
    t.Setenv(name, "")
  }
  const some, all = "> 0% in my stats", "cover 100% in my stats"
  type outcome int
  const (
    answers outcome = iota
    without
    fails
  )
  for _, row := range []struct {
    text, query string
    want        []string
    outcome     outcome
  }{
    {text: `{"chrome":{"80":1}}` + "\n", query: some, want: []string{"chrome 80"}},
    {text: `{"dataByBrowser":{"chrome":{"80":1}}}`, query: some, want: []string{"chrome 80"}},
    {text: `{"dataByBrowser":null}`, query: some},
    {text: `{"dataByBrowser":5}`, query: some, outcome: without},

    // The dataset holds one version of Chrome for Android.
    {text: `{"and_chr":{"100":3}}`, query: some, want: []string{"and_chr 150"}},
    {text: `{"and_chr":{"100":3,"101":0}}`, query: some, want: []string{"and_chr 100"}},
    // Version 0 stands for the first one.
    {text: `{"ie":{"0":2}}`, query: some, want: []string{"ie 5.5"}},
    {text: `{"unknown":{"0":2}}`, query: "> 1% in my stats", outcome: without},

    {text: `{"ie":{"11":3,"10":1,"9":null,"8":"few"}}`, query: "<= 3% in my stats", want: []string{"ie 11", "ie 10"}},
    {text: `{"ie":{"11":0,"10":2,"9":3}}`, query: all, want: []string{"ie 10", "ie 9"}},
    {text: `{"ie":{"9":0,"9":1}}`, query: some, want: []string{"ie 9"}},
    {text: `{"a b":{"c":0},"a":{"b c":2}}`, query: some, want: []string{"a b c"}},
    {text: `{"ie":[0,2]}`, query: some, want: []string{"ie 1"}},
    {text: `{"ie":5}`, query: some},
    {text: `{}`, query: some},
    {text: `[]`, query: some},
    {text: `null`, query: some},

    {text: `false`, query: some, outcome: without},
    {text: `0.0`, query: some, outcome: without},
    {text: `""`, query: some, outcome: without},

    {text: `true`, outcome: fails},
    {text: `5`, outcome: fails},
    {text: `"chrome"`, outcome: fails},
    {text: `{"ie":null}`, outcome: fails},
    {text: ``, outcome: fails},
    {text: `{`, outcome: fails},
    {text: `{"ie"`, outcome: fails},
    {text: `{"ie":`, outcome: fails},
    {text: `{"ie":{}`, outcome: fails},
    {text: `{ie:{}}`, outcome: fails},
    {text: `[`, outcome: fails},
    {text: `[1`, outcome: fails},
    {text: `[nothing]`, outcome: fails},
    {text: `{}}`, outcome: fails},
    {text: `{} {}`, outcome: fails},
  } {
    root := t.TempDir()
    writeFile(t, filepath.Join(root, "browserslist-stats.json"), row.text)
    opts := browserslistOpts{path: root, files: newBrowserslistFiles(ruleInputs{}, root)}
    if got, err := browserslistResolve([]string{"chrome 100"}, true, opts); (err != nil) != (row.outcome == fails) || err == nil && !slices.Equal(got, []string{"chrome 100"}) {
      t.Errorf("beside %s a query resolves to %q (%v)", row.text, got, err)
    }
    if row.outcome == fails {
      continue
    }
    if got, err := browserslistResolve([]string{row.query}, true, opts); (err != nil) != (row.outcome == without) || !slices.Equal(got, row.want) {
      t.Errorf("%q over %s resolves to %q (%v), want %q", row.query, row.text, got, err, row.want)
    }
  }

  root := t.TempDir()
  t.Setenv("BROWSERSLIST_STATS", "absent.json")
  if got, err := browserslistResolve([]string{"chrome 100"}, true, browserslistOpts{path: root, files: newBrowserslistFiles(ruleInputs{}, root)}); err == nil {
    t.Errorf("a query beside absent statistics resolves to %q", got)
  }
}
