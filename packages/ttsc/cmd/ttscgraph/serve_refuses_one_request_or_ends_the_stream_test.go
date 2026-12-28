package main

import (
  "bytes"
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "path/filepath"
  "strings"
  "testing"
  "testing/iotest"
)

// TestServeRefusesOneRequestOrEndsTheStream verifies a request the server
// cannot serve is refused by its id while the session goes on, and a line that
// is no request ends the stream.
//
// The client waits for the reply that carries its id. A refusal without an id
// would leave it waiting, and ending the stream for an addressed one would
// throw the warm program away.
//
//  1. Name an unknown protocol, unreadable artifacts, another protocol and a
//     name of 1 MiB within one stream, with served requests between them and
//     no line break after the last one.
//  2. Send a line that is not JSON before a request that must not be served, and
//     lose the stream.
//  3. Start the server with artifacts it cannot decode.
//
// @evidence contracts/testing.md#behavioral-verification The request loop and the serve command run whole over supplied streams; every reply, the exit status and the diagnostics are read.
// @evidence contracts/testing.md#independent-expectations Ids, modes and messages are written out. A line without an id has nobody to answer, so its expected output is empty.
// @evidence contracts/testing.md#distinguishing-cases A missing file, a malformed one, an unknown protocol, a changed one and a very long line contrast with served requests before and after them, and with the line and the read error that end the stream.
// @evidence contracts/testing.md#execution-ownership Runs in this process without Git. Each command has streams of its own, and the files belong to the test's temporary directory.
func TestServeRefusesOneRequestOrEndsTheStream(t *testing.T) {
  root := graphSessionFixture(t)
  malformed := filepath.Join(root, "artifacts.json")
  writeGraphFile(t, malformed, `[{"address":`)
  var output, diagnostics bytes.Buffer
  reading := func(requests string) command {
    return command{stdin: strings.NewReader(requests), stdout: &output, stderr: &diagnostics}
  }

  naming := func(id int, file string) string {
    name, err := json.Marshal(file)
    if err != nil {
      t.Fatal(err)
    }
    return fmt.Sprintf(`{"id":%d,"graphSnapshotVersion":1,"artifacts":%s}`, id, name)
  }
  exchange := []struct{ request, mode, message string }{
    {`{"id":1,"graphSnapshotVersion":99}`, serveModeError, "ttscgraph: unsupported graph snapshot protocol v99 (supported: v1)"},
    {naming(2, filepath.Join(root, "absent.json")), serveModeError, "ttscgraph: could not read the published artifacts: "},
    {naming(3, malformed), serveModeError, "ttscgraph: could not read the published artifacts: "},
    {`{"id":4,"graphSnapshotVersion":1}`, serveModeInitial, ""},
    {`{"id":5}`, serveModeError, "ttscgraph: graphSnapshotVersion cannot change within one resident session"},
    {`{"id":6,"graphSnapshotVersion":1}`, serveModeUnchanged, ""},
    {naming(7, strings.Repeat("a", 1024*1024)), serveModeError, "ttscgraph: could not read the published artifacts: "},
    {`{"id":8,"graphSnapshotVersion":1}`, serveModeUnchanged, ""},
  }
  requests := ""
  for _, step := range exchange {
    // A blank line asks nothing.
    requests += "\n\n" + step.request
  }
  if code := serveSourceCommand(reading(requests), root, "tsconfig.json", nil); code != 0 || diagnostics.Len() != 0 {
    t.Fatalf("refusals ended the stream with %d: %s", code, diagnostics.String())
  }
  replies := strings.Split(strings.TrimSpace(output.String()), "\n")
  if len(replies) != len(exchange) {
    t.Fatalf("%d replies to %d requests", len(replies), len(exchange))
  }
  for index, step := range exchange {
    var reply serveResponse
    if err := json.Unmarshal([]byte(replies[index]), &reply); err != nil {
      t.Fatal(err)
    }
    if reply.ID != index+1 || reply.Mode != step.mode ||
      !strings.HasPrefix(reply.Error, step.message) || (reply.Error == "") != (step.message == "") ||
      (reply.Snapshot != nil) != (step.mode == serveModeInitial) {
      t.Errorf("%.80s was answered id=%d mode=%s error=%.80q", step.request, reply.ID, reply.Mode, reply.Error)
    }
  }

  for _, scene := range []struct {
    name    string
    stream  io.Reader
    message string
  }{
    {"a line that is not JSON", strings.NewReader("not-json\n" + `{"id":1}` + "\n"), "ttscgraph: unaddressable serve request: "},
    {"a lost stream", iotest.ErrReader(errors.New("lost")), "ttscgraph: read serve request: lost"},
  } {
    output.Reset()
    diagnostics.Reset()
    server := command{stdin: scene.stream, stdout: &output, stderr: &diagnostics}
    code := serveSourceCommand(server, root, "tsconfig.json", nil)
    if code != 1 || output.Len() != 0 || !strings.HasPrefix(diagnostics.String(), scene.message) {
      t.Errorf("%s ended with %d, %q and %q", scene.name, code, output.String(), diagnostics.String())
    }
  }

  output.Reset()
  diagnostics.Reset()
  code := reading(`{"id":1}`+"\n").runServe([]string{"--cwd", root, "--artifacts", malformed}, sourceServeHost())
  if code != 1 || output.Len() != 0 || !strings.HasPrefix(diagnostics.String(), "ttscgraph: could not read the published artifacts: ") {
    t.Errorf("malformed startup artifacts ended with %d, %q and %q", code, output.String(), diagnostics.String())
  }
}
