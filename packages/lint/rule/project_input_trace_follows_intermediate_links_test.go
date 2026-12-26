package rule

import (
  "os"
  "path/filepath"
  "runtime"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestProjectInputTraceFollowsIntermediateLinks verifies that dependency
// lookup includes the links between a read and its terminal path (#3238).
//
//  1. Read through two links and ask about a sibling to build the index.
//  2. Redirect the intermediate link to a directory with other content.
//  3. Report the intermediate name alone and reject the previous read.
//
// @evidence contracts/testing.md#behavioral-verification Touches selects a real edit before Stands rereads the changed bytes.
// @evidence contracts/testing.md#independent-expectations Redirecting the middle link changes the read even though neither endpoint was reported.
// @evidence contracts/testing.md#distinguishing-cases A similarly named sibling stays independent. Both directory traversal and an intermediate file link must reach the trace.
// @evidence contracts/testing.md#execution-ownership The case uses temporary links and native file operations. Windows uses directory junctions without file link privileges.
func TestProjectInputTraceFollowsIntermediateLinks(t *testing.T) {
  check := func(t *testing.T, file, linkedLeaf bool) {
    root := t.TempDir()
    target := func(value string) string {
      dir := filepath.Join(root, value)
      if err := os.Mkdir(dir, 0o755); err != nil {
        t.Fatal(err)
      }
      name := filepath.Join(dir, "input.ts")
      data := name
      if linkedLeaf {
        data = filepath.Join(dir, "data.ts")
        if err := os.Symlink(data, name); err != nil {
          t.Fatal(err)
        }
      }
      if err := os.WriteFile(data, []byte(value), 0o644); err != nil {
        t.Fatal(err)
      }
      if file {
        return name
      }
      return dir
    }
    link := func(name, to string) {
      var err error
      if runtime.GOOS == "windows" {
        err = windowsjunction.Create(name, to)
      } else {
        err = os.Symlink(to, name)
      }
      if err != nil {
        t.Fatal(err)
      }
    }
    first, second := target("first"), target("second")
    outer, middle := filepath.Join(root, "outer.ts"), filepath.Join(root, "middle.ts")
    link(middle, first)
    link(outer, middle)
    t.Cleanup(func() {
      _ = os.Remove(outer)
      _ = os.Remove(middle)
    })
    name := outer
    if !file {
      name = filepath.Join(outer, "input.ts")
    }
    trace := NewProjectInputTrace(nil)
    if data, err := trace.ReadFile(name); err != nil || string(data) != "first" {
      t.Fatalf("initial read: %q, %v", data, err)
    }
    if trace.Touches(middle + "-other.ts") {
      t.Fatal("claimed a similarly named sibling")
    }
    if err := os.Remove(middle); err != nil {
      t.Fatal(err)
    }
    link(middle, second)
    if !trace.Touches(middle) || trace.Stands(nil) {
      t.Fatal("missed an intermediate link")
    }
  }
  t.Run("directory", func(t *testing.T) { check(t, false, false) })
  if runtime.GOOS != "windows" {
    t.Run("file", func(t *testing.T) { check(t, true, false) })
    t.Run("directory and file", func(t *testing.T) { check(t, false, true) })
  }
}
