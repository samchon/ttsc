package driver_test

import (
  "errors"
  "fmt"
  "io"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestLSPFramesKeepTheirBounds Verifies each message ends where its header
// says, and a stream that breaks that rule ends with the reason.
//
// One byte too many or too few shifts every later message. A closed stream
// between messages is the normal end of a session, but inside one it is a
// failure, and a peer must not make the reader hold any amount of memory.
//
//  1. Read a stream of four messages, the last with the longest header block
//     the cap admits, then its end.
//  2. Read each broken stream once, and require its error.
//  3. Write one message, whole and with a writer that fails in each part.
//
// @evidence contracts/testing.md#behavioral-verification FrameReader.Read returns the header block and body of each message, and one error per broken stream; WriteFrame's bytes and errors are compared.
// @evidence contracts/testing.md#independent-expectations The streams and the written bytes are literal, with lengths counted by hand; the caps are the public limits.
// @evidence contracts/testing.md#distinguishing-cases A vendor header, a lowercase name, an empty body and a header block at its cap are valid; a missing, malformed or negative length, a cut header, a cut body, one long header and many short ones above the cap, a length above its cap, and the clean end each have their own error.
// @evidence contracts/testing.md#execution-ownership This Go unit reads and writes strings in process, without a transport.
func TestLSPFramesKeepTheirBounds(t *testing.T) {
  // With the blank line, this header block is exactly as long as the cap.
  fullHeader := "Content-Length: 2\r\nX: "
  fullHeader += strings.Repeat("x", driver.MaxHeaderBytes-len(fullHeader)-len("\r\n\r\n")) + "\r\n"
  stream := driver.NewFrameReader(strings.NewReader("Content-Length: 7\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n{\"a\":1}" +
    "content-length: 7\r\n\r\n{\"b\":2}" +
    "Content-Length: 0\r\n\r\n" +
    fullHeader + "\r\nok"))
  for index, want := range []struct{ headers, body string }{
    {"Content-Length: 7\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\n", `{"a":1}`},
    {"content-length: 7\r\n", `{"b":2}`},
    {"Content-Length: 0\r\n", ""},
    {fullHeader, "ok"},
  } {
    headers, body, err := stream.Read()
    if err != nil || headers != want.headers || string(body) != want.body {
      t.Fatalf("message %d: headers=%q body=%q err=%v", index, headers, body, err)
    }
  }
  if _, _, err := stream.Read(); !errors.Is(err, driver.ErrFrameClosed) {
    t.Fatalf("the end of the stream: %v", err)
  }

  for _, test := range []struct {
    name, stream string
    cause        error
    text         string
  }{
    {"no length", "NoColonHeaderLine\r\nContent-Type: application/json\r\n\r\n{}", nil, "Content-Length"},
    {"a length that is no number", "Content-Length: nope\r\n\r\n", nil, "Content-Length"},
    {"a negative length", "Content-Length: -3\r\n\r\n", nil, "Content-Length"},
    {"a cut header", "Content-Length: 4\r", io.EOF, "header"},
    {"a cut body", "Content-Length: 50\r\n\r\nabcd", io.ErrUnexpectedEOF, "body"},
    {"a header above the cap", "X-Long: " + strings.Repeat("x", driver.MaxHeaderBytes), driver.ErrFrameTooLarge, "header"},
    {"many short headers above the cap", strings.Repeat("X-Long: x\r\n", driver.MaxHeaderBytes/11+1), driver.ErrFrameTooLarge, "header"},
    {"a length above the cap", fmt.Sprintf("Content-Length: %d\r\n\r\n", driver.MaxFrameBytes+1), driver.ErrFrameTooLarge, "max"},
  } {
    t.Run(test.name, func(t *testing.T) {
      _, _, err := driver.NewFrameReader(strings.NewReader(test.stream)).Read()
      if err == nil || errors.Is(err, driver.ErrFrameClosed) || test.cause != nil && !errors.Is(err, test.cause) || !strings.Contains(err.Error(), test.text) {
        t.Fatalf("error %v, want %v and %q", err, test.cause, test.text)
      }
    })
  }

  var written strings.Builder
  if err := driver.WriteFrame(&written, []byte("한!")); err != nil || written.String() != "Content-Length: 4\r\n\r\n한!" {
    t.Fatalf("written %q, %v", written.String(), err)
  }
  broken := errors.New("broken")
  // The header "Content-Length: 4\r\n\r\n" is 21 bytes long.
  for failAfter, part := range map[int]string{0: "header", 21: "body"} {
    if err := driver.WriteFrame(newFlakyWriter(failAfter, broken), []byte("data")); !errors.Is(err, broken) || !strings.Contains(err.Error(), part) {
      t.Errorf("a writer that fails after %d bytes: %v, want the %s", failAfter, err, part)
    }
  }
}
