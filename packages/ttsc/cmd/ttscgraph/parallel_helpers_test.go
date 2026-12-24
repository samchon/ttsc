package main

import (
  "strings"
  "sync"
  "testing"
)

// settledTests holds each running test whose place is decided: beside the other
// parallel tests, or alone.
var settledTests sync.Map

// runBesideOthers lets the calling test run in parallel. The fixture writer
// calls it, so a test that owns only its project needs no line of its own.
//
// Go holds a parallel test back until every sequential test has ended. A test
// that swaps the command's streams or the content mapper hook, or changes the
// environment, therefore never overlaps one, provided it calls runAlone before
// it writes a file.
//
// A subtest stays in the order of its parent, whose variables it may share.
//
// Go panics when a synctest bubble asks for a place, so a test writes its
// fixture before it opens one.
func runBesideOthers(t *testing.T) {
  t.Helper()
  if !strings.Contains(t.Name(), "/") && settle(t) {
    t.Parallel()
  }
}

// runAlone keeps a test sequential although it writes a fixture.
func runAlone(t *testing.T) {
  t.Helper()
  settle(t)
}

// settle reports whether the place of the test was still open.
func settle(t *testing.T) bool {
  if _, settled := settledTests.LoadOrStore(t, struct{}{}); settled {
    return false
  }
  t.Cleanup(func() { settledTests.Delete(t) })
  return true
}
