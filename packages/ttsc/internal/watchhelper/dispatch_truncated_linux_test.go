package watchhelper

import (
  "bytes"
  "encoding/binary"
  "testing"

  "golang.org/x/sys/unix"
)

// TestDispatchIgnoresTruncatedInotifyEvent verifies that Linux inotify event
// decoding stops cleanly when a buffered event header claims a name length
// extending past the received byte slice, without panicking or emitting a
// malformed event.
//
//  1. Build a helper backed by a bytes.Buffer and construct an inotify event
//     slice whose header Len exceeds the remaining bytes.
//  2. Call dispatch, flush output and assert zero events were emitted.
func TestDispatchIgnoresTruncatedInotifyEvent(t *testing.T) {
  var out bytes.Buffer
  h := newHelper(-1, &out)
  h.watches[1] = map[int64]struct{}{10: {}}
  h.descriptors[10] = 1

  buf := make([]byte, unix.SizeofInotifyEvent+4)
  binary.NativeEndian.PutUint32(buf[0:], 1)
  binary.NativeEndian.PutUint32(buf[4:], unix.IN_MODIFY)
  binary.NativeEndian.PutUint32(buf[12:], 64)
  h.dispatch(buf)
  if err := h.out.Flush(); err != nil {
    t.Fatalf("flush: %v", err)
  }
  if out.Len() != 0 {
    t.Errorf("expected zero emitted events for truncated buffer, got %q", out.String())
  }
}
