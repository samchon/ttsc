package driver

import "testing"

// TestAuthoredSourceMapFollowsEverySourceOfItsMap verifies a printer map that
// names more than the printed file.
//
// A transform can place a node of another file into the printed one, so a map
// can name several sources. Each of the Program's own files carries the preamble
// and has to lose it, while a name that the Program does not hold carries none.
//
//  1. Load two files under a preamble of one line.
//  2. Correct a map of the first file that names both and one unknown file.
//  3. Require both lines moved up, the unknown line kept, and the authored text.
//  4. Correct no JSON, and ask a Program without a preamble.
//
// @evidence contracts/testing.md#behavioral-verification The production method corrects an authored map with the texts of a loaded Program.
// @evidence contracts/testing.md#independent-expectations Both mapping strings are written by hand from the absolute lines beside them.
// @evidence contracts/testing.md#distinguishing-cases The printed file, another file of the Program and an unknown file stand in one map.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one project in memory.
func TestAuthoredSourceMapFollowsEverySourceOfItsMap(t *testing.T) {
  t.Parallel()
  const code = "export const one = 1;\n"
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  path := write("src/one.ts", code)
  write("src/two.ts", "export const two = 2;\nexport const three = 3;\n")
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: residentDisk(root), LinkedPlugins: &[]PluginEntry{}, SourcePreamble: "// banner\n"})
  if err != nil || program == nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  defer program.Close()
  file := program.SourceFile(path)
  if file == nil {
    t.Fatal("missing one.ts")
  }

  const (
    // Line 1 of one.ts, then line 2 of two.ts and line 2 of gone.ts.
    parsed = `{"mappings":"AACA;ACCA;ACAA","sources":["one.ts","two.ts","gone.ts"]}`
    // Line 0 of one.ts, then line 1 of two.ts and line 2 of gone.ts.
    want = `{"mappings":"AAAA;ACCA;ACCA","sources":["one.ts","two.ts","gone.ts"]}`
  )
  authored, corrected, ok := program.AuthoredSourceMap(file, parsed)
  if !ok || authored != code || corrected != want {
    t.Errorf("the map became %q over %q, %v", corrected, authored, ok)
  }
  if _, _, ok := program.AuthoredSourceMap(file, "{"); ok {
    t.Error("a text that is no map was corrected")
  }
  if text, unchanged, ok := (&Program{}).AuthoredSourceMap(file, parsed); !ok || text != file.Text() || unchanged != parsed {
    t.Errorf("without a preamble the map became %q over %q, %v", unchanged, text, ok)
  }
}
