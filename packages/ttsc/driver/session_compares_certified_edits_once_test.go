package driver

import (
  "fmt"
  "sync/atomic"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// comparisonReads counts reads through the compiler view after admission.
// The input observer refreshes its own records below this view.
type comparisonReads struct {
  vfs.FS
  calls atomic.Int64
}

func (fs *comparisonReads) ReadFile(file tspath.RootedFilePath) (string, bool) {
  fs.calls.Add(1)
  return fs.FS.ReadFile(file)
}

// TestSessionComparesCertifiedEditsOnce verifies that a resident session
// compares the admitted texts without asking the compiler host to supply them
// again (samchon/ttsc#3155).
//
//  1. Load 65 sources with a hashbang and a generated preamble.
//  2. Submit equal saves on both sides of the replacement limit, repeating
//     the first path each time. Count reads above the observation layer.
//  3. Change the first source and verify its new text and preamble.
//
// @evidence contracts/testing.md#behavioral-verification AdvanceContent runs against a private project. The counter observes compiler reads separately from the mandatory input refresh.
// @evidence contracts/testing.md#independent-expectations One certified text per distinct path suffices for equality. The authored hashbang precedes exactly one generated line.
// @evidence contracts/testing.md#distinguishing-cases Equal edits exercise both comparison paths. A changed source rules out accepting all saves as equal.
// @evidence contracts/testing.md#execution-ownership The test owns the temporary source tree and releases the session. No subprocess runs.
func TestSessionComparesCertifiedEditsOnce(t *testing.T) {
  t.Parallel()
  root := t.TempDir()
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  const prefix = "#!/usr/bin/env node\n"
  const preamble = "// generated\n"
  paths := make([]string, 65)
  for i := range paths {
    paths[i] = write(fmt.Sprintf("src/member%d.ts", i), prefix+"export const value = 0;\n")
  }
  session := openResidentSession(t, root, LoadProgramOptions{SourcePreamble: preamble, LinkedPlugins: &[]PluginEntry{}})
  defer session.Close()
  program := session.Program()
  counter := &comparisonReads{FS: program.FS}
  program.FS = counter
  original := program.TSProgram
  for _, size := range []int{1, 65} {
    batch := append([]string{paths[0]}, paths[:size]...)
    moved, updates, loads, reads, ok := session.AdvanceContent(batch, "")
    if !ok || len(moved) != size || updates != size || loads != 0 || reads != size || program.TSProgram != original {
      t.Fatalf("%d equal saves moved %v with %d updates, %d loads and %d reads, accepted %t", size, moved, updates, loads, reads, ok)
    }
    if calls := counter.calls.Swap(0); calls != 0 {
      t.Errorf("unchanged batch size=%d extra compiler reads=%d", size, calls)
    }
  }
  const changed = "export const value = 1;\n"
  write("src/member0.ts", prefix+changed)
  if _, _, _, _, ok := session.AdvanceContent(paths[:1], ""); !ok {
    t.Fatal("changed source was refused")
  }
  if got, ok := session.SourceText(paths[0]); !ok || got != prefix+preamble+changed {
    t.Errorf("changed source has text %q, present %t", got, ok)
  }
}
