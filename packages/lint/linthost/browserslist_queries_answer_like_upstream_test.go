package linthost

import (
  "slices"
  "testing"
  "time"
)

// TestBrowserslistQueriesAnswerLikeUpstream verifies the queries that the
// recorded table of Browserslist's own answers does not hold.
//
//  1. Resolve one query per row over the embedded dataset, with a clock that
//     stands where one line of Node.js is planned and not released.
//  2. Require the exact list, in order.
//  3. Require an error for each query Browserslist refuses, and for each that
//     needs data the host does not have.
//
// @evidence contracts/testing.md#behavioral-verification The query engine resolves each text, and the whole answer is compared.
// @evidence contracts/testing.md#independent-expectations Browserslist 4.28's source decides each row, over versions the dataset lists: Internet Explorer has seven, Android ten, and Opera Mobile jumps from 12.1 to 80.
// @evidence contracts/testing.md#distinguishing-cases Counts stand on both sides of a jump, at zero and beyond an integer. A version stands beside its alias, its patch form and an unknown one, and every query that names a browser also names an unknown one.
// @evidence contracts/testing.md#execution-ownership The dataset is embedded, and an empty temporary directory holds no configuration.
func TestBrowserslistQueriesAnswerLikeUpstream(t *testing.T) {
  runAlone(t)
  for _, name := range []string{"BROWSERSLIST", "BROWSERSLIST_CONFIG", "BROWSERSLIST_STATS", "BROWSERSLIST_ROOT_PATH"} {
    t.Setenv(name, "")
  }
  opts := browserslistOpts{
    now:   func() time.Time { return time.Date(2027, time.June, 1, 0, 0, 0, 0, time.UTC) },
    files: newBrowserslistFiles(ruleInputs{}, t.TempDir()),
  }
  explorer := []string{"ie 11", "ie 10", "ie 9", "ie 8", "ie 7", "ie 6", "ie 5.5"}
  android := []string{"android 150", "android 4.4.3-4.4.4", "android 4.4", "android 4.2-4.3", "android 4.1", "android 4", "android 3", "android 2.3", "android 2.2", "android 2.1"}
  for _, row := range []struct {
    query string
    want  []string
  }{
    {"", nil},
    {"last 0 ie versions", explorer},
    {"last 99999999999999999999 ie versions", explorer},
    {"last 2\u00a0ie\u3000versions", explorer[:2]},
    {"ie 10\u00a0or ie 9", explorer[1:3]},

    {"last 113 android versions", android[:1]},
    {"last 114 android versions", android[:2]},
    {"last 99999999999999999999 android versions", android},
    {"last 67 op_mob versions", []string{"op_mob 80"}},
    {"last 68 op_mob versions", []string{"op_mob 80", "op_mob 12.1"}},

    {"and_chr 5", []string{"and_chr 150"}},
    {"op_mini 5", []string{"op_mini all"}},
    {"chrome 100.0", []string{"chrome 100"}},
    {"opera 10", []string{"opera 10.0-10.1"}},
    {"firefox >= ESR and firefox < 142", []string{"firefox 141", "firefox 140"}},
    {"ie >= .", nil},
    {"chrome 1-5", []string{"chrome 5", "chrome 4"}},
    {"chrome 149-9999", []string{"chrome 150", "chrome 149"}},

    {"electron 32.0.1", []string{"chrome 128"}},
    {"electron 28.0.0 - 28.1.2", []string{"chrome 120"}},
    {"node <= 0.4", []string{"node 0.4.0", "node 0.3.0", "node 0.2.0"}},
    {"node >= 26.4.", []string{"node 26.5.0", "node 26.4.0"}},
    // Node.js 27 starts in April 2027, and the dataset ends at 26.5.
    {"maintained node versions", []string{"node 26.5.0", "node 24.18.0"}},
    {"since 99999999999999999999", nil},
  } {
    if got, err := browserslistResolve([]string{row.query}, true, opts); err != nil || !slices.Equal(got, row.want) {
      t.Errorf("%q resolves to %q (%v), want %q", row.query, got, err, row.want)
    }
  }

  for _, query := range []string{
    "last 2 unknown versions", "last 2 unknown major versions", "unreleased unknown versions",
    "unknown 1-2", "unknown >= 1", "unknown 1", "chrome >= esr",
    "electron 9999 - 9999.0", "electron 28.0 - 9999",

    "> 1% in my stats", "cover 90% in my stats",
    "> 1% in US", "> 1% in alt-as", "cover 90% in US",
    "> 1% in my-config stats", "cover 90% in my-config stats",
    "baseline 2024", "baseline widely available with downstream",
    "supports es6", "fully supports es6-module",
    "current node", "extends browserslist-config-mine",
  } {
    if got, err := browserslistResolve([]string{query}, true, opts); err == nil || err.Error() == "" {
      t.Errorf("%q resolves to %q (%v), want a named error", query, got, err)
    }
  }
}
