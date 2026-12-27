package rule

import "testing"

// TestProjectInputTracePreservesUnavailableProofs verifies that reusing a
// result cannot certify an input that the rule could not record (#3207).
//
//  1. Withdraw a native proof before a recorder is present.
//  2. Replay an equal answer twice and reject a different answer in between.
//  3. Reuse another trace that never withdrew its proof.
//
// @evidence contracts/testing.md#behavioral-verification The trace switches readers by comparing their actual answers and publishes withdrawals to the accepted readers.
// @evidence contracts/testing.md#independent-expectations Every recorder taking the incomplete result must lose authority. No other recorder does.
// @evidence contracts/testing.md#distinguishing-cases A result can stand without a complete proof. A mismatch cannot transfer ownership. A clean trace stays complete.
// @evidence contracts/testing.md#execution-ownership The native reader handles only a withdrawal. All reads and counters belong to the test.
func TestProjectInputTracePreservesUnavailableProofs(t *testing.T) {
  native := NewProjectInputTrace(nil)
  native.Unavailable()
  later := &authoredInputs{}
  if !native.Stands(later) || later.dropped != 1 {
    t.Error("a late recorder certified an unavailable observation")
  }

  for _, unavailable := range []bool{false, true} {
    original := &authoredInputs{content: "same"}
    trace := NewProjectInputTrace(original)
    if _, err := trace.ReadFile("source"); err != nil {
      t.Fatal(err)
    }
    want := 0
    if unavailable {
      trace.Unavailable()
      want = 1
    }
    first := &authoredInputs{content: "same"}
    wrong := &authoredInputs{content: "changed"}
    next := &authoredInputs{content: "same"}
    if !trace.Stands(first) || trace.Stands(wrong) || !trace.Stands(next) {
      t.Fatal("proof status changed the answer comparison")
    }
    if original.dropped != want || first.dropped != want || wrong.dropped != 0 || next.dropped != want {
      t.Errorf("unavailable=%t withdrawals=%d,%d,%d,%d", unavailable, original.dropped, first.dropped, wrong.dropped, next.dropped)
    }
    if original.reads != 1 || first.reads != 1 || wrong.reads != 1 || next.reads != 1 {
      t.Error("a proof replay skipped or repeated a read")
    }
  }
}
