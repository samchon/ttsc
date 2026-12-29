package main

import (
  "bytes"
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeClaimsASetWithoutArtifacts verifies the resident server says that it
// was handed an artifact set, also when the set is empty.
//
// A project whose plugins publish nothing and a server that was never pointed at
// a publisher carry the same absent nodes, and only the claim separates them. An
// empty set read as no set, while the dump command claimed it
// (samchon/ttsc#3580).
//
//  1. Start the server without a set, with an empty one and with a file nobody
//     wrote, and let one request name an empty set. Repeat each request.
//  2. Withdraw the set with the empty path.
//  3. Compare the claim of every answer, and the claim and the second producer of
//     every graph. A server that names a file at its start claims what the dump
//     command does for the same flag.
//
// @evidence contracts/testing.md#behavioral-verification The production flag parser and the request loop answer real NDJSON requests, and the production dump command prints the graph of the same arguments.
// @evidence contracts/testing.md#independent-expectations The claims are authored for each request from the rule that a named set is claimed until it is withdrawn.
// @evidence contracts/testing.md#distinguishing-cases No set, an empty set, a missing file, a set named by a request, a repeated request and a withdrawal separate a named set from a filled one.
// @evidence contracts/testing.md#execution-ownership One Go test function runs the server and the dump command in this process, without Git and without a native binary.
func TestServeClaimsASetWithoutArtifacts(t *testing.T) {
  root := graphSessionFixture(t)
  empty := filepath.Join(t.TempDir(), "empty.json")
  if err := os.WriteFile(empty, []byte("[]"), 0o644); err != nil {
    t.Fatal(err)
  }
  silent := ""
  named := `,"artifacts":` + mustJSONString(t, empty)
  withdrawn := `,"artifacts":""`

  for _, scene := range []struct {
    name     string
    flag     string
    requests []string
    claims   []bool
  }{
    {"no set", "", []string{silent, silent}, []bool{false, false}},
    {"an empty set at the start", empty, []string{silent, silent, withdrawn}, []bool{true, true, false}},
    {"a missing file at the start", empty + ".missing", []string{silent, withdrawn}, []bool{true, false}},
    {"an empty set in a request", "", []string{named, named, withdrawn, named}, []bool{true, true, false, true}},
  } {
    arguments := []string{"--cwd", root, "--tsconfig", "tsconfig.json"}
    if scene.flag != "" {
      arguments = append(arguments, "--artifacts", scene.flag)
    }
    var requests strings.Builder
    for index, stated := range scene.requests {
      fmt.Fprintf(&requests, "{\"id\":%d%s}\n", index+1, stated)
    }
    var output, diagnostics bytes.Buffer
    server := command{stdin: strings.NewReader(requests.String()), stdout: &output, stderr: &diagnostics}
    if code := server.runServe(arguments, sourceServeHost()); code != 0 {
      t.Fatalf("%s: the server exited with %d: %s", scene.name, code, diagnostics.String())
    }
    decoder := json.NewDecoder(&output)
    for index, want := range scene.claims {
      var response serveResponse
      if err := decoder.Decode(&response); err != nil {
        t.Fatalf("%s: answer %d: %v", scene.name, index+1, err)
      }
      if response.Error != "" {
        t.Fatalf("%s: answer %d: %s", scene.name, index+1, response.Error)
      }
      if claimed := slices.Contains(response.Capabilities, graph.CapabilityArtifactNodes); claimed != want {
        t.Errorf("%s: answer %d claims the set: %v, want %v", scene.name, index+1, claimed, want)
      }
      if response.Dump == nil {
        continue
      }
      claimed := slices.Contains(response.Dump.Provenance.Capabilities, graph.CapabilityArtifactNodes)
      if produced := response.Dump.Provenance.ArtifactProducer != nil; claimed != want || produced != want {
        t.Errorf("%s: graph %d claims the set: %v, names its producer: %v, want %v", scene.name, index+1, claimed, produced, want)
      }
    }

    dump := decodeArtifactDump(t, runDumpForArtifacts(t, root, scene.flag))
    if claimed := slices.Contains(dump.Provenance.Capabilities, graph.CapabilityArtifactNodes); claimed != (scene.flag != "") {
      t.Errorf("%s: the dump command claims the set: %v", scene.name, claimed)
    }
  }
}
