package linthost

import (
  "path/filepath"
  "testing"
)

// TestResidentCacheSkipsSourcesDroppedByEarlierUpdates verifies that the
// editor's warm Program survives a notification whose earlier change removes
// a later changed source from the Program.
//
//  1. Acquire a Program whose only path to `b.ts` is an import inside `a.ts`.
//  2. Drop that import, edit `b.ts` and notify both, `a.ts` first.
//  3. Require the current Program to hold the edited `a.ts` and no `b.ts`.
//
// @evidence contracts/testing.md#behavioral-verification The actual LSP cache processes one notification naming two changed sources. Asserts the next acquisition's error, diagnostics and compiler sources rather than the update loop's internals.
// @evidence contracts/testing.md#independent-expectations The tsconfig lists only main.ts, so b.ts enters the Program through a.ts alone. After a.ts stops importing it, TypeScript no longer selects b.ts. The edited a.ts bytes are the authored literal.
// @evidence contracts/testing.md#distinguishing-cases The notification names the import edit before the dropped source, the order that reached the Program update with a source the new Program no longer contains. TestResidentCacheResolvesChangedSourceAliases covers a single retained source.
// @evidence contracts/testing.md#execution-ownership Exercises residentProgramCache in the package Go test process with a real temporary project and compiler Program, without a launched editor or daemon.
func TestResidentCacheSkipsSourcesDroppedByEarlierUpdates(t *testing.T) {
  runBesideOthers(t)
  root := seedLintProject(t, "import \"./a\";\nexport const main = 1;\n")
  a := filepath.Join(root, "src", "a.ts")
  b := filepath.Join(root, "src", "b.ts")
  writeFile(t, a, "import \"./b\";\nexport const a = 1;\n")
  writeFile(t, b, "export const b = 1;\n")
  opts := &lspCommandOptions{cwd: root, tsconfig: filepath.Join(root, "tsconfig.json"), process: fixtureProcess}
  cache := newResidentProgramCache()
  defer cache.invalidate()
  warm, diags, _, err := cache.acquire(opts)
  if err != nil || warm == nil || len(diags) != 0 || warm.sourceFileByPath(b) == nil {
    t.Fatalf("initial Program: program=%v, diagnostics=%v, error=%v", warm != nil, diags, err)
  }

  const edited = "export const a = 2;\n"
  writeFile(t, a, edited)
  writeFile(t, b, "export const b = 2;\n")
  cache.applyChanges([]string{a, b}, nil)
  current, diags, _, err := cache.acquire(opts)
  if err != nil || current == nil || len(diags) != 0 {
    t.Fatalf("current Program: program=%v, diagnostics=%v, error=%v", current != nil, diags, err)
  }
  if file := current.sourceFileByPath(a); file == nil || file.Text() != edited {
    t.Fatal("current Program is missing the edited a.ts")
  }
  if current.sourceFileByPath(b) != nil {
    t.Fatal("current Program still selects b.ts after its only import was removed")
  }
}
