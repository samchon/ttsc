package compiler_test

import (
  "fmt"
  "runtime"
  "slices"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationBoundsBatchCopies verifies that a burst costs at most
// twice the allocation of loading the same changes once (samchon/ttsc#3066).
//
//  1. Send one edit repeatedly, then name every file with only two texts changed.
//     Require one parse per changed file and no load. Cross the replacement
//     limit by one edit and change a source again during the read.
//  2. Change every body after the same edits and recovery. Compare a complete
//     batch with a forced load. Require one read per edited source.
//  3. Break every file, repair them and change the last import. Compare each
//     answer with the compiler and check a single edit after the burst.
//
// @evidence contracts/testing.md#behavioral-verification The resident compiler reports parses and loads, the disk records reads and the runtime counts process-wide allocated bytes after the fixture collects setup garbage.
// @evidence contracts/testing.md#independent-expectations A forced load after the same edits and recovery supplies the allowance. Both commands must report a reload. The upstream command checks diagnostics and membership on a copy of the disk.
// @evidence contracts/testing.md#distinguishing-cases Repeated names and equal saves separate notifications from changed texts. Body edits, errors, repairs and an import change exercise both update and load.
// @evidence contracts/testing.md#execution-ownership Go unit over two in-memory disks with no process or real clock dependency.
func TestResidentCompilationBoundsBatchCopies(t *testing.T) {
  paths := make([]string, 1024)
  for i := range paths {
    paths[i] = fmt.Sprintf("/project/src/member%d.ts", i)
  }
  const initial = "export const value: number = 0;\n"
  const changed = "export const value: number = 1;\n"
  repeated := ResidentChange{Complete: true, Paths: slices.Repeat(paths[:1], 64)}
  change := ResidentChange{Complete: true, Paths: paths}
  // A compile can retain trees, diagnostics and pending declarations even
  // after the disk returns to its initial text. Give both hosts the same
  // history up to the command whose allocation we compare (#3066).
  open := func() *residentProject {
    project := newResidentProject(t, []string{"--noEmit"})
    project.configure(`"strict":true`)
    for _, path := range paths {
      project.disk.write(path, initial)
    }
    project.compile("first", ResidentChange{})
    project.disk.write(paths[0], changed)
    if result := project.compile("repeated", repeated); result.Loaded || result.Parsed != 1 {
      t.Errorf("repeated edit loaded=%v parsed=%d, want one parse without loading", result.Loaded, result.Parsed)
    }
    project.disk.write(paths[1], changed)
    project.disk.write(paths[2], changed)
    if result := project.compile("mostly equal", change); result.Loaded || result.Parsed != 2 {
      t.Errorf("mostly equal loaded=%v parsed=%d", result.Loaded, result.Parsed)
    }
    project.disk.write(paths[0], initial)
    project.disk.write(paths[1], initial)
    project.disk.write(paths[2], initial)
    project.compile("reset", change)
    for _, path := range paths[:32] {
      project.disk.write(path, changed)
    }
    if result := project.compile("limit", change); result.Loaded || result.Parsed != 32 {
      t.Errorf("limit loaded=%v parsed=%d", result.Loaded, result.Parsed)
    }
    for _, path := range paths[:33] {
      project.disk.write(path, "export const value: number = 2;\n")
    }
    project.disk.overtaken = map[string]string{paths[0]: "export const value: number = false;\n"}
    burst := project.host.Compile(ResidentChange{Complete: true, Paths: paths[:33]})
    project.disk.overtaken = nil
    if !burst.Loaded || burst.Status != 0 || burst.Parsed != 33 {
      t.Errorf("over limit loaded=%v status=%d parsed=%d", burst.Loaded, burst.Status, burst.Parsed)
    }
    if result := project.compile("next save", repeated); result.Status == 0 || result.Parsed != 1 {
      t.Errorf("next save status=%d parsed=%d", result.Status, result.Parsed)
    }
    for _, path := range paths[:33] {
      project.disk.write(path, initial)
    }
    project.compile("restore", change)
    return project
  }

  measure := func(p *residentProject, batch ResidentChange) uint64 {
    for _, path := range paths {
      p.disk.write(path, changed)
    }
    p.disk.asked = nil
    var before, after runtime.MemStats
    // Collect setup garbage outside both intervals. TotalAlloc counts all
    // process allocations during Compile, including parallel compiler work.
    runtime.GC()
    runtime.ReadMemStats(&before)
    result := p.host.Compile(batch)
    runtime.ReadMemStats(&after)
    if result.Declined || result.Status != 0 || result.Parsed != len(paths) {
      t.Fatalf("batch declined=%v status=%d parsed=%d", result.Declined, result.Status, result.Parsed)
    }
    t.Logf("forced=%v collections=%d", batch.Invalidate, after.NumGC-before.NumGC)
    if !result.Loaded {
      t.Errorf("expected a reload for %d changed bodies", len(paths))
    }
    return after.TotalAlloc - before.TotalAlloc
  }
  baseline := measure(open(), ResidentChange{Invalidate: true})
  project := open()
  used := measure(project, change)
  t.Logf("allocated bytes for %d edits = %d, forced load = %d", len(paths), used, baseline)
  if used > 2*baseline {
    t.Errorf("batch allocated %d bytes, limit %d", used, 2*baseline)
  }
  reads := make(map[string]int)
  for _, action := range project.disk.asked {
    if name, ok := strings.CutPrefix(action, "read "); ok {
      reads[name]++
    }
  }
  for _, path := range paths {
    if reads[path] != 1 {
      t.Fatalf("read %s %d times", path, reads[path])
    }
  }
  if reads["/project/tsconfig.json"] != 0 {
    t.Error("read the unchanged config")
  }
  for _, path := range paths {
    project.disk.write(path, "export const value: number = false;\n")
  }
  if result := project.compile("errors", change); strings.Count(result.Output, "TS2322") != len(paths) {
    t.Errorf("expected one error per member, got %d", strings.Count(result.Output, "TS2322"))
  }
  for _, path := range paths {
    project.disk.write(path, initial)
  }
  last := paths[len(paths)-1]
  project.disk.write(last, "export { value } from './member0';\n")
  if result := project.compile("repair and import", change); result.Status != 0 || result.Parsed != len(paths) {
    t.Errorf("repair status=%d parsed=%d", result.Status, result.Parsed)
  }
  project.disk.write(paths[0], changed)
  if result := project.compile("one more", ResidentChange{Complete: true, Paths: paths[:1]}); result.Loaded || result.Parsed != 1 {
    t.Errorf("next edit loaded=%v parsed=%d", result.Loaded, result.Parsed)
  }
}
