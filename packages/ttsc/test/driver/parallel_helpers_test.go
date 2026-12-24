package driver_test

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
// that changes the environment, the working directory, the plugin registry or
// the content mapper hook therefore never overlaps one, provided it stays
// sequential: by calling t.Setenv before its first file, or runAlone.
//
// A subtest stays in the order of its parent, whose variables it may share.
func runBesideOthers(t *testing.T) {
  t.Helper()
  if strings.Contains(t.Name(), "/") || !settle(t) {
    return
  }
  // t.Parallel refuses a test that called t.Setenv, by a panic that changes
  // nothing. Such a test stays sequential.
  defer func() { _ = recover() }()
  t.Parallel()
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
