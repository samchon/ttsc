package lspserver

import (
  "strconv"
  "testing"
)

// TestLSPWatchedSuffixAllocations verifies that a data batch can be ruled out
// without allocating one string for each uppercase extension (#3349).
//
//  1. Prepare file URIs with short and long data extensions outside the probe.
//  2. Require zero allocations for the batch and no Program classifications.
//  3. Check source, JSON, escaped and remote URI decisions separately.
//
// @evidence contracts/testing.md#behavioral-verification The unit measures the same URI classifier that assigns watched changes to resident owners.
// @evidence contracts/testing.md#independent-expectations Plain data suffixes require only string comparisons. The supported source names and JSON case policy supply the positive cases.
// @evidence contracts/testing.md#distinguishing-cases Short and long uppercase mismatches exercise each length group. Unicode long s folds for JSON alone. A URL query cannot change the path extension.
// @evidence contracts/testing.md#execution-ownership This in-package Go unit uses prepared strings and allocation counts. It starts no server or watcher.
func TestLSPWatchedSuffixAllocations(t *testing.T) {
  var data []string
  for i := range 128 {
    prefix := "file:///data/" + strconv.Itoa(i)
    data = append(data, prefix+".MD", prefix+".CSV", prefix+".DETAILED-DESCRIPTION")
  }
  allocations := testing.AllocsPerRun(20, func() {
    for _, uri := range data {
      if watchedURIHasProgramInputExtension(uri) {
        t.Fatalf("data file classified as a Program input: %s", uri)
      }
    }
  })
  if allocations != 0 {
    t.Errorf("literal data suffixes allocated %g times per batch", allocations)
  }

  for _, suffix := range []string{
    ".Ts", ".tSX", ".MtS", ".Cts", ".jS", ".JsX", ".MJS", ".cJs",
    ".JsOn", ".j\u017fon", ".%74s", "%2Ejs", ".ts?version=a.md", ".json#part.md",
  } {
    if !watchedURIHasProgramInputExtension("file:///project/a" + suffix) {
      t.Errorf("missing Program input with suffix %q", suffix)
    }
  }
  for _, uri := range []string{
    "file:///data/a.t\u017f", "file:///data/a.txt?version=a.js", "https://example.org/a.ts", "file:///data/a.%zz",
  } {
    if watchedURIHasProgramInputExtension(uri) {
      t.Errorf("unexpected Program input: %q", uri)
    }
  }
}
