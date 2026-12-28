//go:build linux

package watchhelper

import (
  "bytes"
  "testing"

  "golang.org/x/sys/unix"
)

// TestAnUnreadableInstanceIsAnError verifies a sync over an event queue that
// cannot be read.
//
// A client takes the answer to a sync as proof that it heard every event before
// it. An answer after a failed read would hide lost events.
//
//  1. Ask for a sync over a descriptor that is not open, and require an error and
//     no answer.
//  2. Ask for one over a queue that has ended, and require the answer.
//
// @evidence contracts/testing.md#behavioral-verification The returned error and the bytes that the client would receive.
// @evidence contracts/testing.md#independent-expectations The kernel names the closed descriptor, and the answer is a literal of the protocol.
// @evidence contracts/testing.md#distinguishing-cases A failed read and an empty one differ only in what the kernel returned.
// @evidence contracts/testing.md#execution-ownership The unit calls the real request handler over an invalid descriptor and over an owned pipe. The Linux run executes it.
func TestAnUnreadableInstanceIsAnError(t *testing.T) {
  var out bytes.Buffer
  h := newHelper(-1, &out)
  if err := h.handle(Request{Op: "sync", ID: 5}); err != unix.EBADF {
    t.Errorf("a closed instance returned %v", err)
  }
  h.out.Flush()
  if out.Len() != 0 {
    t.Errorf("the client was told %q", out.String())
  }

  var ends [2]int
  if err := unix.Pipe2(ends[:], unix.O_NONBLOCK|unix.O_CLOEXEC); err != nil {
    t.Fatal(err)
  }
  defer unix.Close(ends[0])
  if err := unix.Close(ends[1]); err != nil {
    t.Fatal(err)
  }
  h = newHelper(ends[0], &out)
  if err := h.handle(Request{Op: "sync", ID: 6}); err != nil {
    t.Errorf("an ended queue returned %v", err)
  }
  h.out.Flush()
  if got := out.String(); got != "{\"id\":6,\"synced\":true}\n" {
    t.Errorf("the client was told %q", got)
  }
}
