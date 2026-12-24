package linthost

import (
  "strings"
  "sync"
  "testing"
)

// settledTests holds each running test whose place is decided: beside the other
// parallel tests, or alone.
var settledTests sync.Map

// contributedRules is the size of both rule registries after the contributor
// bootstrap. TestMain sets it before the first test.
var contributedRules int

// runBesideOthers lets the calling test run in parallel. The shared fixture
// helpers call it, so a test that owns only its fixture needs no line of its
// own, and further calls of the same test change nothing.
//
// Go holds a parallel test back until every sequential test has ended. A test
// that changes the environment, the working directory or a rule registry
// therefore never overlaps one, provided it stays sequential itself: runAlone
// says so, and a changed registry is noticed here.
//
// A subtest stays in the order of its parent, whose variables it may share.
//
// Go panics when a synctest bubble asks for a place, so a test writes its
// fixture before it opens one.
func runBesideOthers(t *testing.T) {
  t.Helper()
  if strings.Contains(t.Name(), "/") || !settle(t) {
    return
  }
  if len(registered.rules)+len(registeredProjectRules) != contributedRules {
    return
  }
  t.Parallel()
}

// runAlone keeps a test sequential whose fixture helpers would let it run in
// parallel. t.Setenv and t.Chdir require it, and Go panics without it.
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
