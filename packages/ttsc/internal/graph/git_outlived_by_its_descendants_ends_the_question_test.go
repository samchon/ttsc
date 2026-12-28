package graph

import (
  "errors"
  "testing"
  "time"
)

// TestGitOutlivedByItsDescendantsEndsTheQuestion verifies that a Git command is
// started with a bound for its streams.
//
// A hook or a daemon can outlive Git and hold the inherited output open. Without
// the bound the graph waited until that process ended as well
// (samchon/ttsc#3834).
//
//  1. Run a prepared command that cannot start, and require its own error and no
//     answer.
//  2. Require the bound that os/exec received for the streams.
//
// @evidence contracts/testing.md#behavioral-verification The production runner takes the command that the production builder prepared, and the bound is read from it afterwards.
// @evidence contracts/testing.md#independent-expectations One second is a literal, and the error is the test's own.
// @evidence contracts/testing.md#distinguishing-cases A runner that hands the command straight to os/exec returns the same error and leaves the bound at zero.
// @evidence contracts/testing.md#execution-ownership The command carries an error that os/exec returns before it starts anything. What the bound does to a run is held by the units of driver/childprocess.
func TestGitOutlivedByItsDescendantsEndsTheQuestion(t *testing.T) {
  absent := errors.New("no such program")
  command := gitProcess([]string{"check-ignore"}, "", nil)
  command.Err = absent
  if output, err := runGitProcess(command); len(output) != 0 || !errors.Is(err, absent) {
    t.Errorf("a program that cannot start answered %q with %v", output, err)
  }
  if command.WaitDelay != time.Second {
    t.Errorf("a Git command that has ended is waited for %v, want one second", command.WaitDelay)
  }
}
