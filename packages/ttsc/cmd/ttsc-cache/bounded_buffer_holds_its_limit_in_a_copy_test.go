package main

import (
  "io"
  "strings"
  "testing"
)

// TestBoundedBufferHoldsItsLimitInACopy verifies the limit of a probe's output
// through the copy that a process's stream takes.
//
//  1. Copy texts below, at and above the limit from a source that only reads.
//  2. Require what fits unchanged, and a refusal for the rest.
//
// @evidence contracts/testing.md#behavioral-verification io.Copy, which os/exec uses for a stream, writes to the production buffer.
// @evidence contracts/testing.md#independent-expectations The limit and the lengths of the texts are literals.
// @evidence contracts/testing.md#distinguishing-cases One byte divides the accepted text from the refused one; the long text exceeds one chunk of the copy.
// @evidence contracts/testing.md#execution-ownership The test holds its bytes in memory and starts no process.
func TestBoundedBufferHoldsItsLimitInACopy(t *testing.T) {
  for _, length := range []int{0, 15, 16, 17, 100_000} {
    text := strings.Repeat("a", length)
    bounded := boundedBuffer{limit: 16}
    _, err := io.Copy(&bounded, struct{ io.Reader }{strings.NewReader(text)})
    if length <= 16 {
      if err != nil || bounded.buffer.String() != text {
        t.Errorf("%d bytes became %q with %v", length, bounded.buffer.String(), err)
      }
    } else if err == nil || bounded.buffer.Len() > 16 {
      t.Errorf("%d bytes left %d with %v", length, bounded.buffer.Len(), err)
    }
  }
}
