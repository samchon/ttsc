//go:build linux

package watchhelper

import (
  "strings"
  "testing"

  "golang.org/x/sys/unix"
)

// TestRequestsAfterTheEndWakeNothing verifies the reader of stdin on both sides
// of the end of the poll loop.
//
// The reader blocks in a read that nothing can interrupt, so it outlives the
// loop. A wake-up that it wrote then would go to whichever file has taken over
// the descriptor.
//
//  1. Read a broken line and a request: only the request arrives, and the loop
//     is woken for it and for the end of the input.
//  2. Read a request after the loop has ended and nobody receives: the reader
//     ends as well.
//  3. Wake an open pipe, an ended one whose descriptor lives on, and close one.
//
// @evidence contracts/testing.md#behavioral-verification The requests that arrive, the number of wake-ups and the bytes that each pipe holds.
// @evidence contracts/testing.md#independent-expectations One byte per wake-up and an empty pipe follow from the authored calls. The kernel reports them.
// @evidence contracts/testing.md#distinguishing-cases The same request meets a running and an ended loop, and the same pipe an open and an ended waker.
// @evidence contracts/testing.md#execution-ownership The unit calls the real reader over authored text and the waker over kernel pipes that it owns. The Linux run executes it.
func TestRequestsAfterTheEndWakeNothing(t *testing.T) {
  const input = "broken\n{\"op\":\"sync\",\"id\":7}\n"
  requests, scanErr, wakes := make(chan Request, 2), make(chan error, 1), 0
  readRequests(strings.NewReader(input), requests, scanErr, make(chan struct{}), func() { wakes++ })
  if first, open := <-requests; !open || first != (Request{Op: "sync", ID: 7}) || wakes != 2 {
    t.Errorf("the request arrived as %+v after %d wake-ups", first, wakes)
  }
  if extra, open := <-requests; open {
    t.Errorf("a broken line arrived as %+v", extra)
  }
  select {
  case err := <-scanErr:
    t.Errorf("clean EOF reported scan error: %v", err)
  default:
  }
  ended := make(chan struct{})
  close(ended)
  requests, scanErr, wakes = make(chan Request), make(chan error, 1), 0
  readRequests(strings.NewReader(input), requests, scanErr, ended, func() { wakes++ })
  if _, open := <-requests; open || wakes != 1 {
    t.Errorf("a late request arrived, or woke the loop %d times", wakes)
  }

  pipe := func() (int, int) {
    t.Helper()
    var ends [2]int
    if err := unix.Pipe2(ends[:], unix.O_NONBLOCK|unix.O_CLOEXEC); err != nil {
      t.Fatal(err)
    }
    t.Cleanup(func() { _ = unix.Close(ends[0]) })
    return ends[0], ends[1]
  }
  read := func(fd int) (int, error) { return unix.Read(fd, make([]byte, 8)) }
  output, wake := pipe()
  open := &waker{fd: wake}
  open.wake()
  open.wake()
  if count, err := read(output); count != 2 || err != nil {
    t.Errorf("two wake-ups wrote %d bytes, %v", count, err)
  }
  (&waker{fd: wake, closed: true}).wake()
  if count, err := read(output); err != unix.EAGAIN {
    t.Errorf("an ended waker wrote %d bytes, %v", count, err)
  }
  open.close()
  if count, err := read(output); count != 0 || err != nil {
    t.Errorf("the pipe stayed open: %d, %v", count, err)
  }
}
