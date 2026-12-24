package utility

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "testing"
)

// TestServePrintsOneFileAfterABatch verifies one body update checks one file
// and the following request prints one file.
//
//  1. Serve three sources.
//  2. Update one body and require no new program load and one checked file.
//  3. Request that file and require one print.
//
// @evidence contracts/testing.md#behavioral-verification The serve handler applies the update and answers the file request. The response counts and the state's print count are the observations.
// @evidence contracts/testing.md#independent-expectations A body edit checks the file it affects. One requested path is one print.
// @evidence contracts/testing.md#distinguishing-cases The update names one of three files. The request names that same file.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project. It starts no separate host process.
func TestServePrintsOneFileAfterABatch(t *testing.T) {
  root := t.TempDir()
  write := func(name, text string) {
    t.Helper()
    writeCheckServeFile(t, filepath.Join(root, name), text)
  }
  write("tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"target":"ES2022","module":"esnext","moduleResolution":"bundler"},"include":["src"]}`)
  write("src/a.ts", "export const a = 1;\n")
  write("src/b.ts", "export const b = 1;\n")
  write("src/c.ts", "import { a } from \"./a\";\nexport const c = a;\n")
  state := newTestServeState(t, root)
  defer state.close()
  line, err := json.Marshal(serveRequest{Update: filepath.Join(root, "src", "b.ts"), Content: "export const b = 2;\n"})
  if err != nil {
    t.Fatal(err)
  }
  var out bytes.Buffer
  if err := state.handle(string(line), json.NewEncoder(&out)); err != nil {
    t.Fatal(err)
  }
  var updated serveUpdateResponse
  if err := json.Unmarshal(out.Bytes(), &updated); err != nil || !updated.Updated {
    t.Fatalf("update %s: %v", out.String(), err)
  }
  if updated.ProgramLoads != 1 || updated.CheckedFiles != 1 {
    t.Fatalf("loads %d checked %d", updated.ProgramLoads, updated.CheckedFiles)
  }
  before := state.prints
  if !serveFile(t, state, filepath.Join(root, "src", "b.ts")) {
    t.Fatal("missing file")
  }
  if state.prints-before != 1 {
    t.Fatalf("prints %d", state.prints-before)
  }
}
