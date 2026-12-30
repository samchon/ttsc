package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestDotNotationFollowsTheOptionAndTheTypesOfAnotherFile verifies a resident
// check judges an unchanged file again when its answer moves elsewhere
// (samchon/ttsc#2966).
//
// The finding depends on a compiler option and on declarations of other files.
// Neither shows in the text of the reported file, so a result kept by that text
// alone would outlive both.
//
//  1. Check a file that reads a member and an index signature in brackets.
//  2. Turn the option on, make the member private, and turn the option off.
//  3. Require the count of findings after each step, and a cold check's reply.
//
// @evidence contracts/testing.md#behavioral-verification Real check-serve cycles answer an edit of the configuration and of an imported file; each reply is what an editor or a watch shows.
// @evidence contracts/testing.md#independent-expectations Each count follows from what TypeScript accepts behind a dot, and every reply is compared with a cold check.
// @evidence contracts/testing.md#distinguishing-cases The option turns on and off, and the member turns private under the same option; each step moves one of the two findings.
// @evidence contracts/testing.md#execution-ownership In-process resident state over one temporary project; no native binary starts.
func TestDotNotationFollowsTheOptionAndTheTypesOfAnotherFile(t *testing.T) {
  runBesideOthers(t)

  root := t.TempDir()
  config := func(option string) string {
    return `{"compilerOptions":{"noPropertyAccessFromIndexSignature":` + option + `,"checkers":1,"skipDefaultLibCheck":true,"target":"ES2022","lib":["ES2022"],"module":"ESNext","moduleResolution":"Bundler","strict":true,"noEmit":true,"types":[]},"include":["src"]}`
  }
  box := func(modifier string) string {
    return "export class Box { " + modifier + " open = 1; }\nexport const loose: { [key: string]: string } = {};\n"
  }
  tsconfig, provider := filepath.Join(root, "tsconfig.json"), filepath.Join(root, "src", "box.ts")
  writeFile(t, tsconfig, config("false"))
  writeFile(t, provider, box("public"))
  writeFile(t, filepath.Join(root, "src", "user.ts"), "import { Box, loose } from \"./box\";\nexport const open = new Box()[\"open\"];\nexport const free = loose[\"free\"];\n")
  resident := newResidentLint(t, root)
  writeFile(t, filepath.Join(root, "lint.config.json"), `{"rules":{"dot-notation":"error"}}`)

  for _, step := range []struct {
    name, path, text string
    want             int
  }{
    {name: "load", want: 2},
    {"the option turns on", tsconfig, config("true"), 1},
    {"the member turns private", provider, box("private"), 0},
    {"the option turns off", tsconfig, config("false"), 1},
  } {
    request := serveCheckRequest{}
    if step.path != "" {
      writeFile(t, step.path, step.text)
      request = serveCheckRequest{Changed: []string{step.path}, Invalidate: step.path == tsconfig}
    }
    resident.cycle(step.name, request)
    reply := resident.state.run(resident.base, resident.state.apply(serveCheckRequest{}))
    if got := strings.Count(reply.Stdout+reply.Stderr, "[dot-notation]"); got != step.want {
      t.Fatalf("%s: %d findings, want %d\n%s%s", step.name, got, step.want, reply.Stdout, reply.Stderr)
    }
  }
}
