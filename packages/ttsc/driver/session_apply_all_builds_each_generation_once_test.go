package driver

import "testing"

// TestSessionApplyAllBuildsEachGenerationOnce verifies a batch of changed files
// reconstructs the Program at most once and acquires one checker, whatever its
// size and order (#2133).
//
// Each file used to be applied before the next one's text reached the overlay.
// A file edited in an earlier cycle therefore still read as its old text, so
// every file whose imports moved rebuilt the whole Program, and every changed
// file created a checker that nothing used.
//
//  1. Load three modules and one untouched erroneous file, and apply a first
//     batch, so every later read of the three comes from the overlay.
//  2. Apply each case's batch in one call.
//  3. Require the exact numbers of reconstructions, updates and checkers.
//  4. Require a cold load's report and the untouched file's stored diagnostic.
//
// @evidence contracts/testing.md#behavioral-verification A real Session applies each batch; the counts come from the operation and the report from the resulting Program.
// @evidence contracts/testing.md#independent-expectations One reconstruction and one checker per changed batch follow from the batch having one final state; a cold load supplies the report.
// @evidence contracts/testing.md#distinguishing-cases Import-moving batches in both orders, bodies only, unchanged saves, a mixed batch, a member the batch drops and edits that are errors alone.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over in-memory projects with in-process Sessions that each case closes; no native binary starts.
func TestSessionApplyAllBuildsEachGenerationOnce(t *testing.T) {
  t.Parallel()
  body := func(name, value string) string { return "export const " + name + " = " + value + ";\n" }
  for _, c := range []struct {
    name                    string
    batch                   [][2]string
    updates, loads, checker int
  }{
    {"three moved imports", [][2]string{
      {"a", "import \"./kept\";\n" + body("a", "2")}, {"b", "import \"./kept\";\n" + body("b", "2")}, {"c", "import \"./kept\";\n" + body("c", "2")},
    }, 2, 1, 1},
    {"three moved imports reversed", [][2]string{
      {"c", "import \"./kept\";\n" + body("c", "2")}, {"b", "import \"./kept\";\n" + body("b", "2")}, {"a", "import \"./kept\";\n" + body("a", "2")},
    }, 2, 1, 1},
    {"three bodies", [][2]string{{"a", body("a", "2")}, {"b", body("b", "2")}, {"c", body("c", "2")}}, 3, 0, 1},
    {"three unchanged saves", [][2]string{{"a", body("a", "1")}, {"b", body("b", "1")}, {"c", body("c", "1")}}, 3, 0, 0},
    {"mixed with the import last", [][2]string{{"a", body("a", "2")}, {"b", body("b", "1")}, {"c", "import \"./kept\";\n" + body("c", "2")}}, 2, 1, 1},
    {"edits that are errors alone", [][2]string{
      {"a", "import { renamed } from \"./b\";\nexport const a: string = renamed;\n"}, {"b", "export const renamed = \"b\";\n"},
    }, 1, 1, 1},
  } {
    t.Run(c.name, func(t *testing.T) {
      t.Parallel()
      root := newMemoryProject(t)
      write := residentFixtureWriter(t, root)
      write("tsconfig.json", memoryConfig)
      write("src/kept.ts", "export const kept: number = \"kept\";\n")
      for _, name := range []string{"a", "b", "c"} {
        write("src/"+name+".ts", body(name, "0"))
      }
      session := newIncrementalSession(t, root)
      defer session.Close()
      edits := func(batch [][2]string) []SessionEdit {
        out := make([]SessionEdit, 0, len(batch))
        for _, edit := range batch {
          out = append(out, SessionEdit{Path: write("src/"+edit[0]+".ts", edit[1]), Content: edit[1]})
        }
        return out
      }
      session.ApplyAll(edits([][2]string{{"a", body("a", "1")}, {"b", body("b", "1")}, {"c", body("c", "1")}}))
      before := session.Program().Diagnostics()
      leases := session.checkerLeases
      updates, loads := session.ApplyAll(edits(c.batch))
      if updates != c.updates || loads != c.loads || session.checkerLeases-leases != c.checker {
        t.Fatalf("updates=%d loads=%d checkers=%d, want %d %d %d", updates, loads, session.checkerLeases-leases, c.updates, c.loads, c.checker)
      }
      if session.Program().Checker == nil {
        t.Fatal("the session has no checker after its batch")
      }
      after := session.Program().Diagnostics()
      assertMatchesCold(t, root, c.name, session.Program(), after)
      if len(before) != 1 || len(after) != 1 || before[0].raw != after[0].raw {
        t.Fatalf("the untouched file's diagnostic was not reused: %v %v", before, after)
      }
    })
  }

  t.Run("dropped member", func(t *testing.T) {
    t.Parallel()
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"files":["src/main.ts"]}`)
    write("src/main.ts", "import \"./dropped\";\n")
    write("src/dropped.ts", "export const dropped = 1;\n")
    session := newIncrementalSession(t, root)
    defer session.Close()
    updates, loads := session.ApplyAll([]SessionEdit{
      {Path: write("src/main.ts", "export {};\n"), Content: "export {};\n"},
      {Path: write("src/dropped.ts", "export const dropped = 2;\n"), Content: "export const dropped = 2;\n"},
    })
    if updates != 0 || loads != 1 || session.checkerLeases != 1 {
      t.Fatalf("updates=%d loads=%d checkers=%d, want 0 1 1", updates, loads, session.checkerLeases)
    }
    assertMatchesCold(t, root, "dropped member", session.Program(), session.Program().Diagnostics())
  })
}
