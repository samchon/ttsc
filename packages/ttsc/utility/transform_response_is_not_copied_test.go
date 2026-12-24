package utility

import (
  "bytes"
  "encoding/json"
  "errors"
  "io"
  "runtime"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// refusingWriter fails every write.
type refusingWriter struct{ err error }

func (w refusingWriter) Write([]byte) (int, error) { return 0, w.err }

// TestTransformResponseIsNotCopied verifies that an encoded transform response
// reaches its stream without another copy of the whole output.
//
// The response was copied out of the encoder, into a string and into the
// printer's buffer while everything it was made from was alive
// (samchon/ttsc#2792).
//
//  1. Write a large response several times: the cheapest write allocates less
//     than one copy of it.
//  2. Write one to a buffer: it is the encoded value and a line end.
//  3. Write one to a stream that fails, and one that cannot be encoded: each
//     names its own step.
//
// @evidence contracts/testing.md#behavioral-verification The production writer encodes real responses to real streams, and the runtime counts the allocated bytes.
// @evidence contracts/testing.md#independent-expectations One copy needs the length of the text, and the standard encoder states the bytes.
// @evidence contracts/testing.md#distinguishing-cases A failing stream and an unencodable value stand beside a success.
// @evidence contracts/testing.md#execution-ownership In-package sequential Go unit, so no parallel test allocates meanwhile; it starts no process.
func TestTransformResponseIsNotCopied(t *testing.T) {
  const size = 4 << 20
  large := transformResult{TypeScript: map[string]string{"main.ts": strings.Repeat("x", size)}}
  cheapest := uint64(1 << 62)
  // An early write grows the encoder's pooled buffer, and a collection can drop
  // it again.
  for range 10 {
    var before, after runtime.MemStats
    runtime.ReadMemStats(&before)
    if _, err := writeTransformResult(io.Discard, large); err != nil {
      t.Fatal(err)
    }
    runtime.ReadMemStats(&after)
    cheapest = min(cheapest, after.TotalAlloc-before.TotalAlloc)
  }
  if cheapest >= size {
    t.Errorf("a response of %d bytes allocated %d bytes", size, cheapest)
  }

  small := transformResult{TypeScript: map[string]string{"main.ts": "a < b;\n"}}
  want, err := json.Marshal(small)
  if err != nil {
    t.Fatal(err)
  }
  var written bytes.Buffer
  if _, err := writeTransformResult(&written, small); err != nil || written.String() != string(want)+"\n" {
    t.Errorf("wrote %q, %v; want %q and a line end", written.String(), err, want)
  }

  refused := errors.New("refused")
  if failure, err := writeTransformResult(refusingWriter{refused}, small); failure != "write" || !errors.Is(err, refused) {
    t.Errorf("a refused write is a failed %s: %v", failure, err)
  }
  broken := transformResult{Graph: &driver.TransformGraph{}, SourceMaps: map[string]json.RawMessage{"main.ts": json.RawMessage("{")}}
  if failure, err := writeTransformResult(io.Discard, broken); failure != "encoding" || err == nil {
    t.Errorf("a broken source map is a failed %s: %v", failure, err)
  }
}
