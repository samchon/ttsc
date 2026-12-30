package residenthost

import (
  "errors"
  "io"
  "slices"
  "strings"
  "testing"
  "testing/iotest"
)

// journal records the calls of one loop in their order.
type journal []string

func (j *journal) BeforeRequest() { *j = append(*j, "before") }
func (j *journal) AfterAnswer()   { *j = append(*j, "after") }

// TestEachLineIsOneRequestUntilTheStreamEnds verifies which lines a host is
// asked to answer, what its memory hears, and how the loop ends.
//
// Every resident host reads through this loop. A limit on a line once ended the
// graph server with its loaded Program, and a blank line that counts as an
// answer would release memory for work that nobody asked for.
//
//  1. Send blank lines, a carriage return, a line of 1 MiB and a last line
//     without a break.
//  2. Refuse the second of three answers.
//  3. Lose the stream after a whole line, and within one.
//  4. Compare every call in its order, and the error with its cause.
//
// @evidence contracts/testing.md#behavioral-verification The loop runs over authored streams and records each call that it makes.
// @evidence contracts/testing.md#independent-expectations The order of the calls and the text of each error are written out for each stream.
// @evidence contracts/testing.md#distinguishing-cases An empty stream, a blank line and a request differ in their calls; a refused answer, a lost stream and a clean end differ in their error.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over readers in memory. Each host's unit owns its message and status.
func TestEachLineIsOneRequestUntilTheStreamEnds(t *testing.T) {
  refused, lost := errors.New("refused"), errors.New("lost")
  long := strings.Repeat("a", 1024*1024)
  losing := func(text string) io.Reader {
    return io.MultiReader(strings.NewReader(text), iotest.ErrReader(lost))
  }
  for _, c := range []struct {
    name  string
    in    io.Reader
    calls []string
    cause error
    text  string
  }{
    {name: "no line", in: strings.NewReader(""), calls: []string{"before"}},
    {name: "blank lines", in: strings.NewReader("\n \r\n\t"), calls: []string{"before"}},
    {
      name: "requests between blank lines",
      in:   strings.NewReader("\n one \r\n\n" + long + "\ntwo"),
      calls: []string{
        "before", "one", "after",
        "before", long, "after",
        "before", "two", "after",
        "before",
      },
    },
    {
      name:  "a refused answer",
      in:    strings.NewReader("one\nrefuse\ntwo\n"),
      calls: []string{"before", "one", "after", "before", "refuse", "before"},
      cause: refused,
      text:  "refused",
    },
    {
      name:  "a stream lost between two lines",
      in:    losing("one\n"),
      calls: []string{"before", "one", "after", "before"},
      cause: lost,
      text:  "no more input: lost",
    },
    {
      name:  "a stream lost within a line",
      in:    losing("one\ntw"),
      calls: []string{"before", "one", "after", "before", "tw", "after", "before"},
      cause: lost,
      text:  "no more input: lost",
    },
  } {
    t.Run(c.name, func(t *testing.T) {
      var calls journal
      err := Serve(c.in, "no more input", &calls, func(line string) error {
        calls = append(calls, line)
        if line == "refuse" {
          return refused
        }
        return nil
      })
      if !slices.Equal(calls, c.calls) {
        t.Errorf("%d calls, want %d: %.200q", len(calls), len(c.calls), calls)
      }
      if !errors.Is(err, c.cause) || err != nil && err.Error() != c.text {
        t.Errorf("the loop ended with %v, want %q", err, c.text)
      }
    })
  }
}
