package ttsc_test

import (
  "os"
  "path/filepath"
  "testing"
)

// TestResidentTransformDifferenceEqualsOneShot verifies that a client which
// folds each difference into the answer it holds always has the answer a
// one-shot transform would give, and that an edit costs only its own file.
//
// A resident host used to answer with every module, graph entry and map again
// (samchon/ttsc#2162) after loading the project again (samchon/ttsc#2164). A
// difference is only safe when nothing it leaves out has changed, so every
// step compares the folded envelope with a one-shot run over the same disk.
//
//  1. Answer four sources under a preamble plugin and a projecting plugin that
//     declares its dependencies.
//  2. Certify a body edit. Require one read, one replay, one projection, one
//     print, one `typescript` entry, no load and no snapshot write, and that
//     the projected file belongs to the Program its transform was created for.
//  3. Move an import, batch two edits, edit a global declaration, introduce a
//     type error and repair it, each certified from the last good answer. Undo
//     a second type error and certify only another file.
//     Add, then remove, a source without a certificate, and certify a file the
//     Program does not hold.
//  4. Name an answer the host does not hold and require a full envelope.
//
// @evidence contracts/testing.md#behavioral-verification The public RunTransformServe loop answers real requests over pipes, and the client's folded envelope is compared entry by entry.
// @evidence contracts/testing.md#independent-expectations A one-shot RunTransformWithIO over the same files is the oracle for every envelope, the folding is written in the test from the protocol, and the counts follow from which files the edit touches.
// @evidence contracts/testing.md#distinguishing-cases Content edits, a transform bound to the replaced Program, a moved import, a batch, a global declaration, a failed and a repaired generation, an undone failed edit the certificate omits, an added and a removed file and an unknown answer each reach another reuse decision.
// @evidence contracts/testing.md#execution-ownership In-package Go test over temporary files with plugins of its own. It starts no process.
func TestResidentTransformDifferenceEqualsOneShot(t *testing.T) {
  resetLinkedPluginRegistry()
  t.Cleanup(resetLinkedPluginRegistry)
  projected, stale := 0, 0
  registerResidentPlugins(residentStripPlugin{projected: &projected, stale: &stale})
  root := residentTransformProject(t)
  path := func(name string) string { return filepath.Join(root, "src", name) }
  write := func(name, text string) string {
    writeProjectFile(t, root, "src/"+name, text)
    return path(name)
  }
  host := startResidentTransform(t, root, residentPluginManifest)
  edit := func(label string, files ...string) residentTransformReply {
    t.Helper()
    return host.ask(label, residentTransformRequest{Generation: host.generation, Changed: files, Complete: true})
  }
  counts := func(label string, reply residentTransformReply, expected map[string]int) {
    t.Helper()
    for name, count := range expected {
      if reply.Telemetry[name] != count {
        t.Fatalf("%s: %s is %d, want %d (%v)", label, name, reply.Telemetry[name], count, reply.Telemetry)
      }
    }
  }
  entries := func(reply residentTransformReply) int {
    modules, _ := reply.raw["typescript"].(map[string]any)
    return len(modules)
  }

  first := host.ask("initial", residentTransformRequest{})
  counts("initial", first, map[string]int{"programLoads": 1, "prints": 4, "snapshotWrites": 0})
  if first.raw["delta"] != nil || entries(first) != 4 {
    t.Fatalf("the first answer is partial: %v", first.raw["delta"])
  }

  for _, value := range []string{"2", "3", "1"} {
    file := write("a.ts", "export const a = "+value+";\n")
    worker := host.ask("new worker", residentTransformRequest{
      ProgramGeneration: host.generation, Complete: true, Changed: []string{file},
    })
    counts("new worker", worker, map[string]int{"programLoads": 0, "programUpdates": 1, "sourceReads": 1})
    if worker.raw["delta"] != nil || entries(worker) != 4 {
      t.Fatal("a worker without the previous output needs the entire answer")
    }
  }

  projected = 0
  body := edit("body", write("c.ts", "import { a } from \"./a\";\ndebugger;\nexport function c(): number {\n  return a + 1;\n}\n"))
  counts("body", body, map[string]int{
    "programLoads": 0, "programUpdates": 1, "sourceReads": 1, "resolutionReplays": 1,
    "prints": 1, "parsedFiles": 1, "checkedFiles": 1, "snapshotWrites": 0,
  })
  if entries(body) != 1 || projected != 1 {
    t.Fatalf("a body edit sent %d modules and projected %d files", entries(body), projected)
  }
  if stale != 0 {
    t.Fatalf("a body edit projected %d files with a transform of an earlier Program", stale)
  }

  moved := edit("moved import", write("c.ts", "import { b } from \"./b\";\nexport const c: number = b;\n"))
  counts("moved import", moved, map[string]int{"sourceReads": 1, "prints": 1})
  batch := edit("batch",
    write("a.ts", "export const a = 2;\n"),
    write("b.ts", "import { a } from \"./a\";\ndebugger;\nexport const b = a;\n"),
  )
  if batch.Telemetry["programLoads"] > 1 || entries(batch) != 2 {
    t.Fatalf("a batch made %d loads and sent %d modules", batch.Telemetry["programLoads"], entries(batch))
  }
  edit("global", write("global.ts", "export {};\ndeclare global {\n  interface Shared {\n    size: number;\n    name?: string;\n  }\n}\n"))

  broken := write("a.ts", "export const a: string = 3;\n")
  if failed := edit("type error", broken); failed.Status != 2 || failed.raw["delta"] != nil {
    t.Fatalf("a type error answered %d %v", failed.Status, failed.raw["delta"])
  }
  repaired := edit("repair", write("a.ts", "export const a = 4;\n"))
  // The repaired file is both named and moved; it is read once.
  counts("repair", repaired, map[string]int{"programLoads": 0, "sourceReads": 1})
  // A failed edit that is undone leaves the client's file as its answer saw
  // it, so the next certificate omits that file; the host must read it again.
  if failed := edit("type error again", write("a.ts", "export const a: string = 5;\n")); failed.Status != 2 {
    t.Fatalf("a type error answered %d", failed.Status)
  }
  write("a.ts", "export const a = 4;\n")
  undone := edit("undone", write("b.ts", "import { a } from \"./a\";\nexport const b = a + 1;\n"))
  counts("undone", undone, map[string]int{"programLoads": 0, "sourceReads": 2})

  write("added.ts", "export const added = 1;\n")
  added := host.ask("added", residentTransformRequest{Generation: host.generation, Invalidate: true})
  counts("added", added, map[string]int{"programLoads": 1, "parsedFiles": 1, "checkedFiles": 1})
  if entries(added) != 1 {
    t.Fatalf("an added file sent %d modules", entries(added))
  }
  if err := os.Remove(path("added.ts")); err != nil {
    t.Fatal(err)
  }
  removed := host.ask("removed", residentTransformRequest{Generation: host.generation, Invalidate: true})
  if entries(removed) != 0 {
    t.Fatalf("a removed file sent %d modules", entries(removed))
  }
  counts("outside", edit("outside", write("late.ts", "export const late = 1;\n")), map[string]int{"programLoads": 1})

  unknown := host.ask("unknown", residentTransformRequest{Generation: "another-host-1", Complete: true})
  if unknown.raw["delta"] != nil || entries(unknown) != 5 {
    t.Fatalf("an unknown answer was given a difference: %v", unknown.raw["delta"])
  }
}
