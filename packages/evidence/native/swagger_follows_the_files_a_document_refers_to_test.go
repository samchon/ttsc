package evidence

import (
  "encoding/json"
  "os/exec"
  "strings"
  "testing"
)

// TestSwaggerFollowsTheFilesADocumentRefersTo verifies operations read from
// another file are kept exactly while that file stays the same.
//
// The configured document does not change when the file behind one of its path
// items does, so its bytes alone cannot decide whether the answer still holds.
//
//  1. Refer to a missing file, and require the refusal once and then from memory.
//  2. Write the file, edit it, and require one process for each.
//  3. Ask for the same bytes in another directory.
//  4. Refer to a URL too, and require that no cycle stands for the next.
//  5. Refuse what the URL serves, and require one process for each cycle until it is repaired.
//
// @evidence contracts/testing.md#behavioral-verification graphRule.Check and ReuseProjectState run over files in memory with a supplied bridge that reports the bytes it read. Each step counts the Checks and the processes.
// @evidence contracts/testing.md#independent-expectations The step says whether the referred file moved, and that alone decides whether a process is due.
// @evidence contracts/testing.md#distinguishing-cases A file that stays missing, appears, stays and changes are separate. Equal bytes elsewhere refer to other files and must miss. A URL answers from memory and still leaves the question open. A refusal that rests on a file alone is remembered, and one that read a URL is not.
// @evidence contracts/testing.md#execution-ownership In-process rule that writes nothing to the disk. The process is a function of the case.
func TestSwaggerFollowsTheFilesADocumentRefersTo(t *testing.T) {
  isolateSwaggerCache(t)
  g := newResidentGraph(t)
  g.options = json.RawMessage(`{"claims":[{"type":"typescript","files":["src/*.ts"],"symbol":"function","reference":{"type":"swagger","file":"api/main.yaml"}}]}`)
  g.source("src/run.ts", "/** @evidence GET:/orders Calls it. */\nexport function run(): void {}\n")
  g.write("api/main.yaml", "paths: { /orders: { $ref: orders.yaml } }\n")

  const remote = "https://example.com/items.yaml"
  processes, served, refused := 0, false, false
  g.bridge = evidenceBridgeEdge{lookPath: noProcess.lookPath, run: func(command *exec.Cmd) error {
    processes++
    digest := g.documentDigest("api/main.yaml")
    referred := swaggerReference{Location: g.path("api/orders.yaml"), Digest: g.documentDigest("api/orders.yaml")}
    result := swaggerNormalizationResult{}
    if referred.Digest == "" {
      result.Problems = []swaggerDocumentProblem{{Source: "api/main.yaml", Message: "no such file", Digest: digest, References: []swaggerReference{referred}}}
    } else if refused {
      result.Problems = []swaggerDocumentProblem{{Source: "api/main.yaml", Message: "no path item", Digest: digest, References: []swaggerReference{{Location: remote}, referred}}}
    } else {
      references := []swaggerReference{referred}
      if served {
        references = append(references, swaggerReference{Location: remote})
      }
      result.Documents = []swaggerDocumentInventory{{
        Source: "api/main.yaml", Digest: digest, References: references,
        Operations: []swaggerOperation{{Method: "get", Path: "/orders", Digest: referred.Digest}},
      }}
    }
    return json.NewEncoder(command.Stdout).Encode(result)
  }}
  expect := func(step, finding string, checks, asked int) {
    t.Helper()
    processes = 0
    messages, gotChecks, _ := g.cycle(step)
    if gotChecks != checks || processes != asked {
      t.Fatalf("%s: %d checks and %d processes, want %d and %d\n%s", step, gotChecks, processes, checks, asked, messages)
    }
    if (finding == "") != (messages == "") || !strings.Contains(messages, finding) {
      t.Fatalf("%s: want a finding with %q, got %s", step, finding, messages)
    }
  }

  expect("a missing file", "no such file", 1, 1)
  expect("the refusal from memory", "no such file", 1, 0)
  expect("the file still missing", "no such file", 0, 0)
  g.write("api/orders.yaml", "get: {}\n")
  expect("the file written", "", 1, 1)
  expect("the operations from memory", "", 1, 0)
  expect("no change", "", 0, 0)
  g.write("api/orders.yaml", "get: { summary: Lists. }\n")
  expect("the file edited", "", 1, 1)
  expect("the edited operations from memory", "", 1, 0)

  digest := g.documentDigest("api/main.yaml")
  for source, want := range map[string]bool{"api/main.yaml": true, "copy/main.yaml": false} {
    if _, hit := lookupSwaggerDocument(g.root, source, digest, g.reader()); hit != want {
      t.Errorf("%s was answered from memory = %t, want %t", source, hit, want)
    }
  }

  served = true
  g.write("api/main.yaml", "paths: { /orders: { $ref: orders.yaml }, /items: { $ref: '"+remote+"' } }\n")
  expect("a URL beside the file", "", 1, 1)
  for range 2 {
    expect("the URL from memory", "", 1, 0)
  }

  refused = true
  g.write("api/main.yaml", "paths: { /orders: { $ref: orders.yaml }, /item: { $ref: '"+remote+"' } }\n")
  // The cold Check with which cycle compares the findings asks again as well.
  for range 2 {
    expect("a served document without the path item", "no path item", 1, 2)
  }
  refused = false
  expect("the served document repaired", "", 1, 1)
}
