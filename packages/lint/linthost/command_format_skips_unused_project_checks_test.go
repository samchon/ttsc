package linthost

import (
  "bytes"
  "os"
  "path/filepath"
  "slices"
  "testing"
  "time"
)

// TestCommandFormatSkipsUnusedProjectChecks verifies builtin-only formatting
// writes the needed edits without running an unrelated project rule or loading
// a file the project did not select.
//
//  1. Format an unterminated statement with an ordinary project rule enabled, an
//     import that leaves the project, two neighbors with a syntax error and a
//     script that uses `await` as a name. The project also lists a missing file
//     and a JavaScript file it does not allow.
//  2. Require the authored edits, zero project callbacks, no Program, four
//     loaded files, one parse for each second pass and one for each text that is no valid module.
//     The imported, the broken and the JavaScript file keep their text, and the
//     errors come in path order.
//  3. Format the settled project and require the same bytes, the same write
//     timestamp and a single walk for each valid file.
//
// @evidence contracts/testing.md#behavioral-verification The project loop of the format command edits each file once, never runs the registered unrelated project callback, then preserves settled bytes and timestamp on a second call. Its work counters cover loaded files, walks, parses and writes.
// @evidence contracts/testing.md#independent-expectations The authored semicolons, unchanged project callback counter and pinned old mtime distinguish useful writes from redundant checking and rewriting. Four readable selected files need four loads, and the project names them out of order; one edit needs one parse and a walk that confirms it. ECMAScript reserves `await` in a module and not in a script. The custom formatter test independently requires the same producer's actual project result.
// @evidence contracts/testing.md#distinguishing-cases The dirty file requires an edit; the imported file lacks the same semicolon and must not get it, because the project does not select it, and neither must the listed JavaScript file. The import and the default libraries would raise the load count. The broken files are invalid in both readings and are reported without a walk, while the script is valid in one.
// @evidence contracts/testing.md#execution-ownership Selecting, loading and writing files is the subject, so six small files stand in a folder the test removes. No command, build or process runs.
func TestCommandFormatSkipsUnusedProjectChecks(t *testing.T) {
  const outsideText = "export const outside = 1\n"
  const brokenText = "const broken = [1,2\n"
  root := t.TempDir()
  file := filepath.Join(root, "src", "main.ts")
  outside := filepath.Join(root, "outside.ts")
  broken := filepath.Join(root, "src", "broken.ts")
  writeFile(t, file, "import \"../outside\";\nconst value = 1\n")
  writeFile(t, outside, outsideText)
  writeFile(t, broken, brokenText)
  writeFile(t, filepath.Join(root, "src", "unclosed.ts"), brokenText)
  script := filepath.Join(root, "src", "script.ts")
  legacy := filepath.Join(root, "src", "legacy.js")
  writeFile(t, script, "run(await)\n")
  writeFile(t, legacy, outsideText)
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"files":["src/unclosed.ts","src/script.ts","src/main.ts","src/legacy.js","src/missing.ts","src/broken.ts"]}`)
  var work formatWork
  formatObserved = &work
  t.Cleanup(func() { formatObserved = nil })
  rules, err := collectConfigStore(map[string]any{
    "format": map[string]any{"semi": true},
    "rules":  map[string]any{dirtyBufferFormatProjectName: "error"},
  }, root, "")
  if err != nil {
    t.Fatal(err)
  }
  engine, err := newFormatEngine(rules, root)
  if err != nil {
    t.Fatal(err)
  }
  if !engine.formatsAlone() {
    t.Fatal("an ordinary project rule must not make builtin formatting load the project")
  }
  beforeCalls := dirtyBufferFormatProjectCalls.Load()
  format := func(want formatWork) {
    t.Helper()
    work = formatWork{}
    var stderr bytes.Buffer
    outcome, code := formatProject(&subcommandOpts{cwd: root, tsconfig: "tsconfig.json"}, engine, &stderr)
    if code != 0 || stderr.Len() != 0 || len(outcome.unsettled) != 0 || len(outcome.corrupted) != 0 {
      t.Fatalf("format project: code=%d stderr=%q outcome=%+v", code, stderr.String(), outcome)
    }
    var unparsed []string
    for _, diagnostic := range outcome.unparsed {
      unparsed = append(unparsed, filepath.Base(string(diagnostic.File().FileName())))
    }
    if unparsed = slices.Compact(unparsed); !slices.Equal(unparsed, []string{"broken.ts", "unclosed.ts"}) {
      t.Fatalf("syntax errors of %v, want both broken files in path order", unparsed)
    }
    assertFileText(t, file, "import \"../outside\";\nconst value = 1;\n")
    assertFileText(t, outside, outsideText)
    assertFileText(t, broken, brokenText)
    assertFileText(t, script, "run(await);\n")
    assertFileText(t, legacy, outsideText)
    if work != want {
      t.Fatalf("format work = %+v, want %+v", work, want)
    }
  }
  format(formatWork{Loaded: 4, Walks: 4, Parsed: 5, Written: 2})

  stamp := time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)
  if err := os.Chtimes(file, stamp, stamp); err != nil {
    t.Fatal(err)
  }
  before, err := os.Stat(file)
  if err != nil {
    t.Fatal(err)
  }
  format(formatWork{Loaded: 4, Walks: 2, Parsed: 3})
  after, err := os.Stat(file)
  if err != nil {
    t.Fatal(err)
  }
  if !after.ModTime().Equal(before.ModTime()) {
    t.Fatalf("settled file was rewritten: %s to %s", before.ModTime(), after.ModTime())
  }
  if calls := dirtyBufferFormatProjectCalls.Load() - beforeCalls; calls != 0 {
    t.Fatalf("builtin format ran an unrelated project rule %d times", calls)
  }
}
