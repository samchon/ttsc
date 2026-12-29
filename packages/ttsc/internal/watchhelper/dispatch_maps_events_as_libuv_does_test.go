//go:build linux

package watchhelper

import (
  "bytes"
  "encoding/binary"
  "encoding/json"
  "testing"

  "golang.org/x/sys/unix"
)

// The event decoder: an overflow produces one unscoped overflow response, a
// directory entry's attribute change produces a rename response, a
// nameless event and an unknown descriptor are dropped, and the end of a watch
// is reported once.
//
// @evidence contracts/testing.md#behavioral-verification Actual dispatch emits ordered change/rename responses for two subscribers, one unscoped overflow response, and one gone response per subscriber, then forgets both subscription maps. A nameless attribute, unknown descriptor and post-ignored event emit nothing. Actual kernel generation, libuv execution and downstream overflow fan-out are not observed.
// @evidence contracts/testing.md#independent-expectations Seven complete Response values and empty subscription maps are authored expectations. Input headers are independently hand-encoded with native byte order and declared inotify masks; actual JSON output is decoded before comparing semantic values rather than byte formatting.
// @evidence contracts/testing.md#distinguishing-cases Modify, directory-attribute, nameless attribute, unknown descriptor, queue overflow, ignored-watch and post-ignored create events cover distinct branches. Two out-of-order inserted subscriber IDs require ascending response order. Truncated headers/payloads and native descriptor removal are not exercised.
// @evidence contracts/testing.md#execution-ownership TestDispatchMapsEventsAsLibuvDoes is a Go unit test built only on Linux: it feeds hand-encoded inotify event bytes to the decoder of an in-process helper and starts no process.
func TestDispatchMapsEventsAsLibuvDoes(t *testing.T) {
  var out bytes.Buffer
  h := newHelper(-1, &out)
  h.watches[7] = map[int64]struct{}{3: {}, 1: {}}
  h.descriptors[1] = 7
  h.descriptors[3] = 7

  var data []byte
  add := func(wd int32, mask uint32, name string) {
    padded := []byte(name)
    if len(padded) != 0 {
      padded = append(padded, make([]byte, 16-len(padded)%16)...)
    }
    header := make([]byte, unix.SizeofInotifyEvent)
    binary.NativeEndian.PutUint32(header[0:], uint32(wd))
    binary.NativeEndian.PutUint32(header[4:], mask)
    binary.NativeEndian.PutUint32(header[12:], uint32(len(padded)))
    data = append(append(data, header...), padded...)
  }
  add(7, unix.IN_MODIFY, "a.ts")
  add(7, unix.IN_ATTRIB|unix.IN_ISDIR, "sub")
  add(7, unix.IN_ATTRIB, "")
  add(9, unix.IN_CREATE, "elsewhere.ts")
  add(-1, unix.IN_Q_OVERFLOW, "")
  add(7, unix.IN_IGNORED, "")
  add(7, unix.IN_CREATE, "after.ts")
  h.dispatch(data)
  h.out.Flush()

  var lines []Response
  for _, line := range bytes.Split(bytes.TrimSpace(out.Bytes()), []byte("\n")) {
    var response Response
    if err := json.Unmarshal(line, &response); err != nil {
      t.Fatal(err)
    }
    lines = append(lines, response)
  }
  want := []Response{
    {ID: 1, Type: "change", Name: "a.ts"},
    {ID: 3, Type: "change", Name: "a.ts"},
    {ID: 1, Type: "rename", Name: "sub"},
    {ID: 3, Type: "rename", Name: "sub"},
    {Overflow: true},
    {ID: 1, Gone: true},
    {ID: 3, Gone: true},
  }
  if len(lines) != len(want) {
    t.Fatalf("lines %+v, want %+v", lines, want)
  }
  for index := range want {
    if lines[index] != want[index] {
      t.Fatalf("line %d: %+v, want %+v", index, lines[index], want[index])
    }
  }
  if len(h.watches) != 0 || len(h.descriptors) != 0 {
    t.Fatalf("an ended watch is forgotten: %v %v", h.watches, h.descriptors)
  }

  // An event whose name is cut off is not reported under half a name.
  out.Reset()
  data = nil
  h.watches[7] = map[int64]struct{}{1: {}}
  add(7, unix.IN_MODIFY, "whole.ts")
  add(7, unix.IN_MODIFY, "cut.ts")
  h.dispatch(data[:len(data)-1])
  h.out.Flush()
  if got := out.String(); got != "{\"id\":1,\"type\":\"change\",\"name\":\"whole.ts\"}\n" {
    t.Fatalf("a cut read was reported as %q", got)
  }
}
