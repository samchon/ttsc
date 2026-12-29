package lspserver

import (
  "bytes"
  "context"
  "errors"
  "io"
  "os"
  "os/exec"
  "path/filepath"
  "reflect"
  "strconv"
  "strings"
  "testing"
  "time"
)

// TestNativeUpstreamRunsTsgoOverStdio verifies the command that serves a session
// by default and how the session reads its end.
//
// Every other LSP case supplies its own runner, so a wrong argument here would
// leave them all green while no editor could connect.
//
//  1. Serve a whole session through a supplied process that echoes one frame,
//     and require the literal command, its directory and its three streams.
//  2. End the process with a failure, with a cancelled session, and after the
//     editor's exit, and require the error each one means.
//     Require an input of the process that os/exec does not copy, because its
//     wait would join that copy until an idle editor writes.
//  3. Require the default options to select this runner, and a missing and a
//     relative binary to be rejected before it.
//  4. Give the native start a command that cannot start, and require its error
//     and the bound of the wait for its streams.
//
// @evidence contracts/testing.md#behavioral-verification RunLSPServer and the real runner carry the frames and choose the error; only the start of the process is supplied.
// @evidence contracts/testing.md#independent-expectations The arguments are tsgo's documented LSP command line and the frames are authored bytes.
// @evidence contracts/testing.md#distinguishing-cases One process error is a failure, a cancellation or the expected end, by the state of the session around it.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; it starts no process.
func TestNativeUpstreamRunsTsgoOverStdio(t *testing.T) {
  binary := filepath.Join(t.TempDir(), "tsgo")
  cwd := t.TempDir()
  frame := func(body string) string {
    return "Content-Length: " + strconv.Itoa(len(body)) + "\r\n\r\n" + body
  }
  request := frame(`{"jsonrpc":"2.0","id":7,"method":"workspace/symbol","params":{"query":"a"}}`)
  response := frame(`{"jsonrpc":"2.0","id":7,"result":[]}`)
  crashed := errors.New("exit status 2")

  serve := func(ctx context.Context, input io.Reader, run func(*exec.Cmd) error) (string, string, error) {
    var out, stderr bytes.Buffer
    err := RunLSPServer(ctx, LSPServerOptions{
      In: input, Out: &out, Err: &stderr, Cwd: cwd, TsgoBinary: binary,
      Upstream: LSPUpstream{Runner: nativeUpstreamRunner(run), Validator: validateDefaultUpstreamOptions},
    })
    return out.String(), stderr.String(), err
  }

  reader, writer := io.Pipe()
  defer writer.Close()
  go func() { _, _ = io.WriteString(writer, request) }()
  out, stderr, err := serve(t.Context(), reader, func(cmd *exec.Cmd) error {
    if !reflect.DeepEqual(cmd.Args, []string{binary, "--lsp", "--stdio"}) || cmd.Dir != cwd || cmd.Cancel == nil {
      t.Errorf("command = %q in %q", cmd.Args, cmd.Dir)
    }
    received := make([]byte, len(request))
    if _, err := io.ReadFull(cmd.Stdin, received); err != nil || string(received) != request {
      t.Errorf("the server received %q, %v", received, err)
    }
    _, _ = io.WriteString(cmd.Stderr, "tsgo log")
    _, _ = io.WriteString(cmd.Stdout, response)
    return crashed
  })
  if !errors.Is(err, crashed) || !strings.HasPrefix(err.Error(), "tsgo --lsp --stdio: ") {
    t.Fatalf("a crashed server returned %v", err)
  }
  if !strings.Contains(out, `"id":7`) || stderr != "tsgo log" {
    t.Fatalf("editor received %q and %q", out, stderr)
  }

  // The editor of an idle session writes nothing and leaves its end open.
  silent, silentWriter := io.Pipe()
  defer silentWriter.Close()
  if _, _, err := serve(t.Context(), silent, func(cmd *exec.Cmd) error {
    if _, handed := cmd.Stdin.(*os.File); !handed {
      t.Errorf("the wait for tsgo joins the copy of its input from a %T", cmd.Stdin)
    }
    return crashed
  }); !errors.Is(err, crashed) {
    t.Fatalf("a server that crashed in an idle session returned %v", err)
  }

  ctx, cancel := context.WithCancel(t.Context())
  idle, idleWriter := io.Pipe()
  defer idleWriter.Close()
  if _, _, err := serve(ctx, idle, func(*exec.Cmd) error { cancel(); return errors.New("signal: killed") }); err != nil {
    t.Fatalf("a cancelled session returned %v", err)
  }
  runner := nativeUpstreamRunner(func(*exec.Cmd) error { return errors.New("signal: killed") })
  if err := runner(ctx, strings.NewReader(""), nil, LSPServerOptions{TsgoBinary: binary}); err != context.Canceled {
    t.Fatalf("a cancelled runner returned %v", err)
  }

  runner = nativeUpstreamRunner(func(*exec.Cmd) error { return nil })
  if err := runner(t.Context(), strings.NewReader(""), nil, LSPServerOptions{TsgoBinary: binary}); err != nil {
    t.Fatalf("a runner that ended well returned %v", err)
  }

  goodbye := strings.NewReader(frame(`{"jsonrpc":"2.0","id":8,"method":"shutdown"}`) + frame(`{"jsonrpc":"2.0","method":"exit"}`))
  if _, _, err := serve(t.Context(), goodbye, func(cmd *exec.Cmd) error {
    _, _ = io.Copy(io.Discard, cmd.Stdin)
    return crashed
  }); err != nil {
    t.Fatalf("a server that ends after exit returned %v", err)
  }

  // The zero Upstream is the real runner: a directory that does not exist is
  // refused by the process start itself, before anything runs.
  err = RunLSPServer(t.Context(), LSPServerOptions{In: strings.NewReader(""), Out: io.Discard, Err: io.Discard, Cwd: filepath.Join(cwd, "missing"), TsgoBinary: binary})
  if err == nil || !strings.HasPrefix(err.Error(), "tsgo --lsp --stdio: ") {
    t.Fatalf("the default server in a missing directory returned %v", err)
  }

  for _, refused := range []string{"", "tsgo"} {
    err := RunLSPServer(t.Context(), LSPServerOptions{In: strings.NewReader(""), Out: io.Discard, Err: io.Discard, Cwd: cwd, TsgoBinary: refused})
    if err == nil || (refused == "") != errors.Is(err, ErrLSPTsgoBinaryRequired) {
      t.Fatalf("binary %q returned %v", refused, err)
    }
  }

  // The error of the command keeps os/exec from starting anything.
  absent := errors.New("no such program")
  unstarted := &exec.Cmd{Path: "absent", Err: absent}
  if err := runUpstreamProcess(unstarted); err != absent {
    t.Errorf("a program that cannot start returned %v", err)
  }
  if unstarted.WaitDelay != time.Second {
    t.Errorf("a server that has ended is waited for %v, want one second", unstarted.WaitDelay)
  }
}
