package main

import (
  "bytes"
  "encoding/json"
  "strings"
  "testing"
)

// TestServeStartsInItsOwnFolder verifies the server answers for the folder it
// was started in when no other one is named.
//
//  1. Start it without arguments and ask for a snapshot.
//  2. Require the project of the snapshot to be that folder.
//
// @evidence contracts/testing.md#behavioral-verification The real command reads one request line, and its exit code and its answer are read.
// @evidence contracts/testing.md#independent-expectations The folder is the one the test wrote, compared by its place on the disk.
// @evidence contracts/testing.md#distinguishing-cases Every other unit of the server names the folder or fails to find it, so only this one uses the answer of the process.
// @evidence contracts/testing.md#execution-ownership The command runs in this process over a temporary project, without a Git command and without storage.
func TestServeStartsInItsOwnFolder(t *testing.T) {
  root := graphSessionFixture(t)
  var output, diagnostics bytes.Buffer
  c := command{
    stdin:  strings.NewReader("{\"id\":1,\"graphSnapshotVersion\":1}\n"),
    stdout: &output,
    stderr: &diagnostics,
    getwd:  func() (string, error) { return root, nil },
  }
  if code := c.runServe(nil, sourceServeHost()); code != 0 {
    t.Fatalf("the server ended with %d: %s", code, diagnostics.String())
  }
  var response serveResponse
  if err := json.Unmarshal(output.Bytes(), &response); err != nil {
    t.Fatal(err)
  }
  if response.Snapshot == nil || !sameDirectory(response.Snapshot.Project, root) {
    t.Fatalf("the server answered %+v for %s", response, root)
  }
}
