package linthost

import (
  "path/filepath"
  "slices"
  "testing"
)

// TestCheckServeEditLintsOnlyFilesItAffects verifies a resident cycle runs
// type-scoped rules on the files whose types an edit can change, and nowhere
// else, also when an importer of the edited file declares a global (#2131).
//
// An edit to a file that a `declare global` module imported, directly or not,
// ran every type-scoped rule on the whole Program, whatever the edit changed.
//
//  1. Load A, its importer M, a provider P that imports M, a consumer U of P's
//     global and an unrelated X. The global names a type of A.
//  2. Apply one edit after another and record the files the rule runs on.
//  3. Require the files the edited declarations reach, and a cold check's reply.
//
// @evidence contracts/testing.md#behavioral-verification Real check-serve cycles run a registered type-scoped rule, which records every file it is asked to check.
// @evidence contracts/testing.md#independent-expectations Each list follows from the fixture's imports and the edited declaration; the reply is compared with a cold check.
// @evidence contracts/testing.md#distinguishing-cases Body, comment, private and unexported edits are told apart from written, inferred, internal and private-member type changes, for a provider that depends on the type and one that does not. One file gains and then loses its own global.
// @evidence contracts/testing.md#execution-ownership In-process resident state over temporary projects; each case closes its state and no native binary starts.
func TestCheckServeEditLintsOnlyFilesItAffects(t *testing.T) {
  runBesideOthers(t)
  everything := []string{"a.ts", "m.ts", "p.ts", "u.ts", "x.ts"}
  type shape struct{ size, body, inferred, internal, private string }
  source := func(s shape) string {
    return "export interface Shape { size: " + s.size + " }\n" +
      "function helper(): number { return 1; }\n" +
      "export function body(): number { return helper()" + s.body + "; }\n" +
      "export function inferred() { return " + s.inferred + "; }\n" +
      "/** @internal */\nexport const internal = " + s.internal + ";\n" +
      "export class Holder { private secret = local(); }\n" +
      "function local() { return " + s.private + "; }\n"
  }
  initial := shape{size: "number", inferred: "1", internal: "1", private: "1"}
  // own marks an edit that keeps every declaration.
  steps := []struct {
    name string
    next shape
    own  bool
  }{
    {"body, first edit after the load", shape{"number", " + 1", "1", "1", "1"}, true},
    {"body, second edit", shape{"number", " + 2", "1", "1", "1"}, true},
    {"written type", shape{"string", " + 2", "1", "1", "1"}, false},
    {"body after a type change", shape{"string", " + 3", "1", "1", "1"}, true},
    {"inferred type", shape{"string", " + 3", "\"1\"", "1", "1"}, false},
    {"internal type", shape{"string", " + 3", "\"1\"", "\"1\"", "1"}, false},
    {"private member's inferred type", shape{"string", " + 3", "\"1\"", "\"1\"", "\"1\""}, false},
    {"body after a private change", shape{"string", "", "\"1\"", "\"1\"", "\"1\""}, true},
  }
  for _, c := range []struct {
    name, global string
    // dependent is what a moved declaration of A affects.
    dependent []string
  }{
    {"global names the type", "Shape", everything},
    {"global names a primitive", "number", []string{"a.ts", "m.ts", "p.ts"}},
  } {
    t.Run(c.name, func(t *testing.T) {
      t.Parallel()
      provider := func(body string) string {
        return "import { Shape } from \"./m\";\nexport function unused(): number { " + body + " }\nexport type Used = Shape;\ndeclare global { var shared: " + c.global + "; }\n"
      }
      root := t.TempDir()
      writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","strict":true,"noEmit":true,"stripInternal":true,"types":[]},"include":["*.ts"]}`)
      writeFile(t, filepath.Join(root, "a.ts"), source(initial))
      writeFile(t, filepath.Join(root, "m.ts"), "export { type Shape, internal } from \"./a\";\n")
      writeFile(t, filepath.Join(root, "p.ts"), provider("return 1;"))
      writeFile(t, filepath.Join(root, "u.ts"), "export async function read() { return await shared; }\n")
      writeFile(t, filepath.Join(root, "x.ts"), "export const x: number = 1;\n")
      resident := newResidentLint(t, root)
      if got := resident.cycle("load", serveCheckRequest{}); !slices.Equal(got, everything) {
        t.Fatalf("load ran on %v", got)
      }
      edit := func(name, file, text string, want []string) {
        t.Helper()
        path := filepath.Join(root, file)
        writeFile(t, path, text)
        if got := resident.cycle(name, serveCheckRequest{Changed: []string{path}}); !slices.Equal(got, want) {
          t.Fatalf("%s: rules ran on %v, want %v", name, got, want)
        }
      }
      for _, step := range steps {
        want := c.dependent
        if step.own {
          want = []string{"a.ts"}
        }
        edit(step.name, "a.ts", source(step.next), want)
      }
      edit("provider's body", "p.ts", provider("return 2;"), []string{"p.ts"})
      edit("unrelated file", "x.ts", "export const x: string = \"x\";\n", []string{"x.ts"})
      edit("a file that gains a global", "x.ts", "export const x: string = \"x\";\ndeclare global { var extra: number; }\n", everything)
      edit("a file that loses its global", "x.ts", "export const x: string = \"x\";\n", everything)
      if got := resident.cycle("no edit", serveCheckRequest{}); len(got) != 0 {
        t.Fatalf("a cycle without changes ran rules on %v", got)
      }
    })
  }
}
