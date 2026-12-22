package linthost

import (
  "path/filepath"
  "testing"
)

// TestResidentUnchangedSaveKeepsItsGeneration verifies a save that leaves a
// file's text as parsed keeps the resident Program generation, while an edit
// replaces it (#2011).
//
// A new generation re-parses the saved file, and upstream then withdraws the
// diagnostics it would carry to the next generation, so an editor's save
// without changes re-checked the whole Program. The parsed text has no UTF-8
// byte order mark, which the disk bytes of the second file keep.
//
//  1. Load a project whose second file starts with a byte order mark; applying
//     an unchanged save of either file must report success and keep the same
//     Program.
//  2. Append a statement and apply it; the Program must be replaced.
//
// @evidence contracts/testing.md#behavioral-verification Calls program.applyChange over files on disk and compares the resident tsProgram pointer before and after.
// @evidence contracts/testing.md#independent-expectations Same versus replaced generation follows from whether the authored disk text changed, independently of the compiler.
// @evidence contracts/testing.md#distinguishing-cases An unchanged save keeps the pointer, also for a file with a byte order mark the parsed text lacks; an appended statement replaces it, so an implementation that always or never rebuilds fails.
// @evidence contracts/testing.md#execution-ownership Loads one Program with loadProgram over temporary files in one process; no subprocess or watcher starts.
func TestResidentUnchangedSaveKeepsItsGeneration(t *testing.T) {
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "skipDefaultLibCheck": true, "target": "ES2022", "module": "commonjs", "strict": true },
  "files": ["a.ts", "b.ts"]
}
`)
  a := filepath.Join(root, "a.ts")
  b := filepath.Join(root, "b.ts")
  writeFile(t, a, "export const a = 1;\n")
  writeFile(t, b, "\ufeffexport const b = 2;\n")

  prog, diags, err := loadProgram(root, "tsconfig.json", loadProgramOptions{forceNoEmit: true})
  if err != nil {
    t.Fatalf("loadProgram: %v", err)
  }
  if len(diags) != 0 {
    t.Fatalf("loadProgram diagnostics: %+v", diags)
  }
  t.Cleanup(prog.close)

  // 1. Unchanged saves keep the generation.
  generation := prog.tsProgram
  for _, file := range []string{a, b} {
    if !prog.applyChange(file) {
      t.Fatalf("applyChange(%s) reported a reconstruction for an unchanged save", file)
    }
    if prog.tsProgram != generation {
      t.Fatalf("applyChange(%s) replaced the generation for an unchanged save", file)
    }
  }

  // 2. An edit replaces it.
  writeFile(t, a, "export const a = 1;\nexport const more = 2;\n")
  prog.applyChange(a)
  if prog.tsProgram == generation {
    t.Fatal("applyChange kept the generation for an edited file")
  }
}
