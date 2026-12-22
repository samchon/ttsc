package sourceprocess

import (
  "errors"
  "fmt"
  "syscall"
  "testing"
)

// TestNativeAnswersDecideWhatAChildDid verifies how the answers of the exit and
// reaping calls are read, for the calls of every POSIX system.
//
// An interrupted call that counts as an exit would kill a build that still runs,
// and one that ends the reaping would leave zombies.
//
//  1. Give the exit observation and the reaper sequences of answers.
//  2. Require the decision of the last one and that no further call is made.
//
// @evidence contracts/testing.md#behavioral-verification The real loops consume authored answers; an extra call fails the case.
// @evidence contracts/testing.md#independent-expectations The errno meanings are those of kevent, waitid and wait4.
// @evidence contracts/testing.md#distinguishing-cases Interruption, an empty answer, an event, a failed event and a failed call are separate answers.
// @evidence contracts/testing.md#execution-ownership In-package Go unit for every system; it starts no process.
func TestNativeAnswersDecideWhatAChildDid(t *testing.T) {
  type answer struct {
    count        int
    failure, err error
  }
  refused := errors.New("refused")
  interrupted := answer{err: fmt.Errorf("wrapped: %w", syscall.EINTR)}
  next := func(answers []answer) (func() answer, func() bool) {
    calls := 0
    return func() answer {
      if calls >= len(answers) {
        t.Fatal("a call followed the decision")
      }
      calls++
      return answers[calls-1]
    }, func() bool { return calls == len(answers) }
  }
  for name, row := range map[string]struct {
    answers []answer
    want    error
  }{
    "exit":                      {[]answer{{count: 1}}, nil},
    "interrupted, empty, exit":  {[]answer{interrupted, {}, interrupted, {count: 1}}, nil},
    "failed event":              {[]answer{{count: 1, failure: refused}}, refused},
    "failed call":               {[]answer{{}, {err: refused}}, refused},
    "failed call beats a count": {[]answer{{count: 1, err: refused}}, refused},
  } {
    call, exhausted := next(row.answers)
    if got := awaitExitEvent(func() (int, error, error) { a := call(); return a.count, a.failure, a.err }); got != row.want || !exhausted() {
      t.Errorf("%s: observation returned %v", name, got)
    }
  }
  for name, row := range map[string]struct {
    answers []answer
    want    error
  }{
    "none left":           {[]answer{{err: syscall.ECHILD}}, nil},
    "others still run":    {[]answer{{count: 5}, {}}, nil},
    "several, then none":  {[]answer{{count: 5}, interrupted, {count: 6}, {err: syscall.ECHILD}}, nil},
    "refused after a few": {[]answer{{count: 5}, {err: refused}}, refused},
  } {
    call, exhausted := next(row.answers)
    if got := reapExited(func() (int, error) { a := call(); return a.count, a.err }); got != row.want || !exhausted() {
      t.Errorf("%s: reaping returned %v", name, got)
    }
  }
  for _, row := range []struct{ err, want error }{{nil, nil}, {syscall.ESRCH, nil}, {syscall.EPERM, syscall.EPERM}} {
    if got := exitRegistrationError(row.err); got != row.want {
      t.Errorf("registration %v returned %v", row.err, got)
    }
  }
}
