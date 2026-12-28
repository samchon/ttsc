package childprocess

import (
  "errors"
  "io"
  "strings"
  "testing"
)

// TestABufferKeepsTheFirstBytesOfAStream verifies the limit of a program's
// output in single writes and in the copy that os/exec makes of a stream.
//
// io.Copy and io.WriteString prefer methods that a plain bytes.Buffer has and
// that know no limit.
//
//  1. Give each policy texts below, at and above the limit as one write, as
//     single bytes and as a copy.
//  2. Require the first sixteen bytes and the mark of a longer text.
//  3. Require the refusal from the policy that has one, and none from the other.
//
// @evidence contracts/testing.md#behavioral-verification io.Copy, io.WriteString and Write fill the production buffer, and its bytes, mark and error are read.
// @evidence contracts/testing.md#independent-expectations The limit, the lengths and the refusal are literals, and the kept text is cut by hand.
// @evidence contracts/testing.md#distinguishing-cases One byte divides the whole text from the cut one, and the long text exceeds one chunk of the copy.
// @evidence contracts/testing.md#execution-ownership The test holds its bytes in memory and starts no process.
func TestABufferKeepsTheFirstBytesOfAStream(t *testing.T) {
  refusal := errors.New("too large")
  for name, fill := range map[string]func(*Buffer, string) error{
    "one write": func(buffer *Buffer, text string) error {
      count, err := buffer.Write([]byte(text))
      if count != len(text) {
        t.Errorf("a write of %d bytes took %d", len(text), count)
      }
      return err
    },
    "a text": func(buffer *Buffer, text string) error {
      _, err := io.WriteString(buffer, text)
      return err
    },
    "single bytes": func(buffer *Buffer, text string) error {
      for index := range len(text) {
        if _, err := buffer.Write([]byte{text[index]}); err != nil {
          return err
        }
      }
      return nil
    },
    "a copy": func(buffer *Buffer, text string) error {
      _, err := io.Copy(buffer, struct{ io.Reader }{strings.NewReader(text)})
      return err
    },
  } {
    for _, policy := range []error{nil, refusal} {
      for _, length := range []int{0, 15, 16, 17, 100_000} {
        text := strings.Repeat("ab", length/2+1)[:length]
        buffer := Buffer{Limit: 16, Refusal: policy}
        err := fill(&buffer, text)
        kept, longer := text[:min(length, 16)], length > 16
        if buffer.String() != kept || string(buffer.Bytes()) != kept || buffer.Len() != len(kept) || buffer.Exceeded != longer {
          t.Errorf("%s of %d bytes kept %q, exceeded %t", name, length, buffer.String(), buffer.Exceeded)
        }
        if want := policy; longer && err != want || !longer && err != nil {
          t.Errorf("%s of %d bytes with the refusal %v returned %v", name, length, policy, err)
        }
      }
    }
  }
}
