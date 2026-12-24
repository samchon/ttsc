package linthost

import (
  "fmt"
  "testing"
)

// TestBoundaryPatternsOfOldConfigurationsLeaveTheCache verifies the compiled
// boundary patterns of a process stay within their limit.
//
// The cache belongs to the process and not to a configuration. Without a limit
// a resident host kept every pattern that the user ever wrote in one.
//
//  1. Ask for one pattern more than the limit, twice each.
//  2. Assert each still matches its own name, and the second answer is the first.
//  3. Assert the cache holds no more entries than the limit.
//
// @evidence contracts/testing.md#behavioral-verification boundaryPatternRegexp compiles every pattern, returns the kept value for a repeated one, and its cache drops entries at the limit.
// @evidence contracts/testing.md#independent-expectations Each pattern spells its own number, so it matches that directory and not the next one.
// @evidence contracts/testing.md#distinguishing-cases A repeated pattern must be reused while one more distinct pattern than the limit must not grow the cache.
// @evidence contracts/testing.md#execution-ownership Direct calls in one Go test process; other tests that share the cache can only make it compile a pattern again.
func TestBoundaryPatternsOfOldConfigurationsLeaveTheCache(t *testing.T) {
  for index := range boundaryPatternLimit + 1 {
    pattern := fmt.Sprintf("old/%d/*", index)
    first := boundaryPatternRegexp(pattern)
    if first == nil || !first.MatchString(fmt.Sprintf("old/%d/a", index)) || first.MatchString(fmt.Sprintf("old/%d/a", index+1)) {
      t.Fatalf("%s does not match its own directory alone", pattern)
    }
    if boundaryPatternRegexp(pattern) != first {
      t.Fatalf("%s was compiled again", pattern)
    }
  }
  boundaryPatterns.mu.RLock()
  defer boundaryPatterns.mu.RUnlock()
  if kept := len(boundaryPatterns.entries); kept > boundaryPatternLimit {
    t.Fatalf("the cache keeps %d patterns, want at most %d", kept, boundaryPatternLimit)
  }
}
