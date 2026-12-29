package utility

import (
  "runtime"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestTransformAnswersKeepNoPrintedTree verifies that the record of a delivered
// answer recognizes a tree it was printed from without keeping it.
//
// The record held each tree, so an idle host kept the projected trees of its
// whole last answer (samchon/ttsc#2789).
//
//  1. Print a tree and deliver it, then ask for the same tree again: it is
//     neither printed nor sent.
//  2. Ask for another tree of the same text: it is printed and not sent.
//  3. Drop the first tree: the record does not hold it, and takes no later tree
//     for it.
//
// @evidence contracts/testing.md#behavioral-verification The production print step runs over records of two answers.
// @evidence contracts/testing.md#independent-expectations The print count follows from the trees asked for, and reachability is the collector's own answer.
// @evidence contracts/testing.md#distinguishing-cases The same tree and an equal one differ in the print and agree in the answer.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over trees without a Program; it starts no process. It runs alone, because the collector scans a preempted goroutine of another test without a stack map and can find a stale pointer there.
func TestTransformAnswersKeepNoPrintedTree(t *testing.T) {
  answer := func(base *transformAnswer) *transformRun {
    return &transformRun{base: base, next: transformAnswer{prints: map[string]printedSource{}}}
  }
  ask := func(run *transformRun, tree *shimast.SourceFile) (published bool) {
    return len(run.printSources([]transformOutput{{key: "main.ts", file: tree}}, 1, func(*transformOutput) {})) != 0
  }
  tree := &shimast.SourceFile{}
  first := answer(nil)
  if !ask(first, tree) || first.telemetry.Prints != 1 {
    t.Errorf("a first answer printed %d trees", first.telemetry.Prints)
  }
  if again := answer(&first.next); ask(again, tree) || again.telemetry.Prints != 0 {
    t.Errorf("a held tree was sent, or printed %d times", again.telemetry.Prints)
  }
  if equal := answer(&first.next); ask(equal, &shimast.SourceFile{}) || equal.telemetry.Prints != 1 {
    t.Errorf("a tree of the same text was sent, or printed %d times", equal.telemetry.Prints)
  }
  runtime.KeepAlive(tree)
  tree = nil
  runtime.GC()
  if first.next.prints["main.ts"].file.Value() != nil {
    t.Error("the record of an answer keeps its tree")
  }
  if later := answer(&first.next); ask(later, &shimast.SourceFile{}) || later.telemetry.Prints != 1 {
    t.Errorf("a tree made after the record's was collected was sent, or printed %d times", later.telemetry.Prints)
  }
  runtime.KeepAlive(first)
}
