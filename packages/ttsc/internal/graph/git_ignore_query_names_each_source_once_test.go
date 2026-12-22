package graph

import (
  "reflect"
  "testing"
)

// TestGitIgnoreQueryNamesEachSourceOnce verifies what Git is asked about a
// graph and how its answer is read, without starting Git.
//
//  1. Ask about a graph with two nodes in one file, a path holding a space and a
//     newline, a node without a file and a bundled library node.
//  2. Read answers that ignore several paths, one path and none.
//
// @evidence contracts/testing.md#behavioral-verification The production query and answer functions are called directly with authored graphs and answers.
// @evidence contracts/testing.md#independent-expectations Git's documented -z protocol ends each path with a NUL byte in both directions and quotes nothing, so the expected text and sets are written out by hand.
// @evidence contracts/testing.md#distinguishing-cases A repeated file, unusual path characters, two kinds of node no path stands for, an empty graph and an empty answer each separate one decision.
// @evidence contracts/testing.md#execution-ownership Pure in-process calls; nothing is started or written.
func TestGitIgnoreQueryNamesEachSourceOnce(t *testing.T) {
  odd := "/work/src/two words\nand a line.ts"
  query := gitIgnoreQuery(&Graph{Nodes: map[string]*Node{
    "a": {File: "/work/src/a.ts"},
    "b": {File: "/work/src/a.ts"},
    "c": {File: odd},
    "d": {},
    "e": {File: "bundled:///libs/lib.es5.d.ts"},
  }})
  if first, second := "/work/src/a.ts\x00", odd+"\x00"; query != first+second && query != second+first {
    t.Errorf("query=%q", query)
  }
  if query := gitIgnoreQuery(&Graph{Nodes: map[string]*Node{"d": {}}}); query != "" {
    t.Errorf("a graph without sources asked %q", query)
  }

  for answer, want := range map[string]map[string]bool{
    "/work/src/a.ts\x00" + odd + "\x00": {"/work/src/a.ts": true, odd: true},
    odd + "\x00":                        {odd: true},
    "":                                  nil,
  } {
    if got := gitIgnoredAnswer(answer); !reflect.DeepEqual(got, want) {
      t.Errorf("answer %q read as %v", answer, got)
    }
  }
}
