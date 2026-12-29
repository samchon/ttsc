package driver_test

import (
  "context"
  "errors"
  "io"
  "sync"
  "testing"
  "testing/synctest"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestLSPProxyEndsWhenAStreamBreaks verifies that a session whose editor or
// server no longer reads ends with the error of that stream.
//
// The proxy writes from its two pumps and from the answers of plugins. A failed
// write that one of them keeps to itself leaves an editor waiting for good, and
// so does an ended pump that leaves the other one reading.
//
// Each row is a list of steps, and every step starts with what happens:
//
//   - `>` the editor sends a message;
//   - `<` the server sends a message;
//   - `^` the server reads one;
//   - `=` the editor reads one;
//   - `#` the server stops reading;
//   - `!` the editor stops reading;
//   - `~` the plugin, which was held until then, gives its answer.
//
// The last step of each row breaks a stream or writes to a broken one.
//
//  1. Play the steps and leave every other stream open.
//  2. Require that Run returns, with io.ErrClosedPipe.
//
// @evidence contracts/testing.md#behavioral-verification The real Proxy.Run returns the error of the write that failed.
// @evidence contracts/testing.md#independent-expectations A closed io.Pipe reader fails each write with io.ErrClosedPipe, whatever the proxy does.
// @evidence contracts/testing.md#distinguishing-cases Each writer of the proxy fails alone: both pumps with a message they can and one they cannot read, a withdrawal, and every late answer.
// @evidence contracts/testing.md#execution-ownership This Go unit runs the proxy over in-memory pipes with an authored source and a clock of its own; no editor, server or plugin process starts.
func TestLSPProxyEndsWhenAStreamBreaks(t *testing.T) {
  const (
    document  = `"textDocument":{"uri":"file:///ttsc-no-such-folder/a.ts"`
    findings  = `<{"jsonrpc":"2.0","method":"textDocument/publishDiagnostics","params":{"uri":"file:///ttsc-no-such-folder/a.ts","diagnostics":[]}}`
    change    = `>{"jsonrpc":"2.0","method":"textDocument/didChange","params":{` + document + `,"version":2},"contentChanges":[{"text":"x"}]}}`
    command   = `>{"jsonrpc":"2.0","id":1,"method":"workspace/executeCommand","params":{"command":"ttsc.none"}}`
    format    = `>{"jsonrpc":"2.0","id":1,"method":"textDocument/formatting","params":{` + document + `}}}`
    actions   = `>{"jsonrpc":"2.0","id":1,"method":"textDocument/codeAction","params":{` + document + `},"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":1}},"context":{"diagnostics":[]`
    fixes     = actions + `,"only":["source.fixAll.ttsc"]}}}`
    noActions = `<{"jsonrpc":"2.0","id":1,"result":[]}`
  )
  for _, row := range []struct {
    name  string
    steps []string
  }{
    {"a message to the server", []string{"#", `>{"jsonrpc":"2.0","method":"ping"}`}},
    {"an unreadable message to the server", []string{"#", ">not json"}},
    {"a message to the editor", []string{"!", `<{"jsonrpc":"2.0","method":"window/logMessage","params":{}}`}},
    {"an unreadable message to the editor", []string{"!", "<not json"}},
    {"the server's findings", []string{"!", findings}},
    {"the withdrawal of findings", []string{"~", findings, "=", "=", "!", change}},
    {"late findings", []string{findings, "=", "!", "~"}},
    {"late actions", []string{fixes, "!", "~"}},
    {"late actions beside the server's", []string{actions + "}}}", "^", noActions, "!", "~"}},
    {"a late answer to a command", []string{command, "!", "~"}},
    {"late formatting", []string{format, "!", "~"}},
  } {
    t.Run(row.name, func(t *testing.T) {
      synctest.Test(t, func(t *testing.T) {
        release := make(chan struct{})
        answer := sync.OnceFunc(func() { close(release) })
        source := ownedAnswers(t, release)
        source.diagnosticsFor = func(driver.LSPDocumentVersion) []driver.LSPDiagnostic {
          <-release
          return []driver.LSPDiagnostic{{Message: "own"}}
        }
        editorIn, editorSends := io.Pipe()
        editorReads, editorOut := io.Pipe()
        serverReads, serverIn := io.Pipe()
        serverOut, serverSends := io.Pipe()
        done := make(chan error, 1)
        t.Cleanup(func() {
          answer()
          for _, stream := range []io.Closer{editorIn, editorReads, serverReads, serverOut} {
            _ = stream.Close()
          }
        })
        proxy := driver.NewProxy(driver.ProxyOptions{EditorIn: editorIn, EditorOut: editorOut, UpstreamIn: serverIn, UpstreamOut: serverOut, Source: source})
        go func() { done <- proxy.Run(context.Background()) }()

        editor, server := driver.NewFrameReader(editorReads), driver.NewFrameReader(serverReads)
        for index, step := range row.steps {
          var err error
          switch step[0] {
          case '>':
            err = driver.WriteFrame(editorSends, []byte(step[1:]))
          case '<':
            err = driver.WriteFrame(serverSends, []byte(step[1:]))
          case '^':
            _, _, err = server.Read()
          case '=':
            _, _, err = editor.Read()
          case '#':
            err = serverReads.Close()
          case '!':
            err = editorReads.Close()
          case '~':
            answer()
          }
          if err != nil {
            t.Fatalf("step %d, %s: %v", index+1, step, err)
          }
          synctest.Wait()
        }
        select {
        case err := <-done:
          if !errors.Is(err, io.ErrClosedPipe) {
            t.Fatalf("the session ended with %v, want %v", err, io.ErrClosedPipe)
          }
        default:
          t.Fatal("the session goes on without its stream")
        }
      })
    })
  }
}
