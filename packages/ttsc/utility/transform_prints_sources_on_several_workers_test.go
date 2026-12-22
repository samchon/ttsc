package utility

import (
  "encoding/json"
  "slices"
  "sync"
  "testing"
  "time"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestTransformPrintsSourcesOnSeveralWorkers verifies that an answer prints its
// sources beside each other and equals the one printed in turn.
//
// A bundler's compile printed every source of the project on one core.
//
//  1. Print four sources with two workers, the first of which ends only while
//     another one prints: the answer lists all in order, each with its own text
//     and source map.
//  2. Print them again after two trees changed, one of them to the same output:
//     only the changed output is listed, and both changed trees were printed.
//  3. Print without a resident generation: every source is listed.
//
// @evidence contracts/testing.md#behavioral-verification The production print step runs with a print function that names its source.
// @evidence contracts/testing.md#independent-expectations The expected lists are written out, and the first print can end only if a second one runs.
// @evidence contracts/testing.md#distinguishing-cases A held tree, a new tree of the held output, a new output and a one-shot answer take each branch.
// @evidence contracts/testing.md#execution-ownership In-package Go unit without a Program; it starts no process.
func TestTransformPrintsSourcesOnSeveralWorkers(t *testing.T) {
  t.Parallel()
  names := []string{"a.ts", "b.ts", "c.ts", "d.ts"}
  sources := make([]transformOutput, len(names))
  for index, name := range names {
    sources[index] = transformOutput{key: name, file: &shimast.SourceFile{}}
  }
  render := func(output *transformOutput, version string) {
    output.text = output.key + version
    output.sourceMap = json.RawMessage(`"` + output.key + version + `"`)
  }
  expect := func(step string, outputs []transformOutput, want ...string) {
    t.Helper()
    var got []string
    for _, output := range outputs {
      got = append(got, output.text)
      if string(output.sourceMap) != `"`+output.text+`"` || output.text[:4] != output.key {
        t.Errorf("%s: %s has the text %q and the map %s", step, output.key, output.text, output.sourceMap)
      }
    }
    if !slices.Equal(got, want) {
      t.Errorf("%s: the answer lists %q instead of %q", step, got, want)
    }
  }

  second := make(chan struct{})
  var once sync.Once
  first := &transformRun{next: transformAnswer{prints: map[string]printedSource{}}}
  expect("two workers", first.printSources(slices.Clone(sources), 2, func(output *transformOutput) {
    if output.key == "a.ts" {
      select {
      case <-second:
      case <-time.After(10 * time.Second):
        t.Error("no source was printed beside the first one")
      }
    } else {
      once.Do(func() { close(second) })
    }
    render(output, "")
  }), "a.ts", "b.ts", "c.ts", "d.ts")

  edited := slices.Clone(sources)
  edited[1].file, edited[2].file = &shimast.SourceFile{}, &shimast.SourceFile{}
  next := &transformRun{base: &first.next, next: transformAnswer{prints: map[string]printedSource{}}}
  expect("an edit", next.printSources(slices.Clone(edited), 2, func(output *transformOutput) {
    if output.key == "c.ts" {
      render(output, " edited")
    } else {
      render(output, "")
    }
  }), "c.ts edited")
  if next.telemetry.Prints != 2 || len(next.next.prints) != len(names) {
    t.Errorf("an edit printed %d trees and recorded %d", next.telemetry.Prints, len(next.next.prints))
  }

  var oneShot *transformRun
  expect("one shot", oneShot.printSources(slices.Clone(sources), 1, func(output *transformOutput) {
    render(output, "")
  }), "a.ts", "b.ts", "c.ts", "d.ts")
}
