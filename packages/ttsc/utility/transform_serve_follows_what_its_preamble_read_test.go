package utility

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"
)

// TestTransformServeFollowsWhatItsPreambleRead verifies that a resident
// transform host never answers with a source preamble older than the source it
// was made from.
//
// A client certifies an edit of a banner configuration inside the project like
// any other source edit, and does not see one above the project at all. A host
// that advanced its Program answered with the old banner, and the bundler
// discarded that whole answer.
//
//  1. Transform with a preamble from a source of the project, and from a
//     document outside the Program.
//  2. Certify an edit of another source: no load, and the same preamble.
//  3. Edit the document, named by the certificate only where it is a source: one
//     load, and its new text.
//  4. Certify an edit of the other source again: no load, and the new text.
//
// @evidence contracts/testing.md#behavioral-verification The real host state answers certified requests with a linked preamble.
// @evidence contracts/testing.md#independent-expectations The preamble of each step is the document's own text, and a load is expected exactly where the document changed.
// @evidence contracts/testing.md#distinguishing-cases The document's edit stands between two ordinary edits that must keep the Program. A certificate names the member document and leaves the outside one out.
// @evidence contracts/testing.md#execution-ownership The Go utility unit owns the temporary project, the plan its environment names and the host state it closes. It starts no process.
func TestTransformServeFollowsWhatItsPreambleRead(t *testing.T) {
  for _, name := range []string{"src/banner.ts", "banner.txt"} {
    t.Run(name, func(t *testing.T) {
      root := t.TempDir()
      main, document := filepath.Join(root, "src", "main.ts"), filepath.Join(root, filepath.FromSlash(name))
      writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"types":[],"skipDefaultLibCheck":true,"target":"es2020","module":"commonjs","rootDir":"src","outDir":"dist"},"include":["src"]}`)
      writeCheckServeFile(t, main, "export const value = 1;\n")
      writeCheckServeFile(t, document, "// one\n")
      plan := filepath.Join(t.TempDir(), "plan.json")
      writeCheckServeFile(t, plan, `{"projects":[],"entries":[-1],"registrations":[5]}`)
      t.Setenv("TTSC_LINKED_TRANSFORM_PROJECTS", plan)
      t.Setenv("TTSC_COMPILATION_SNAPSHOT", "")
      args := []string{"--cwd", root, "--plugins-json", `[{"name":"probe","stage":"transform","config":{"document":"` + name + `"}}]`}
      state := &transformServeState{}
      defer state.close()

      generation := ""
      for _, step := range []struct {
        name, file, text, want string
        loads                  int
      }{
        {name: "first answer", want: "one", loads: 1},
        {name: "body edit", file: main, text: "export const value = 2;\n", want: "one"},
        {name: "document edit", file: document, text: "// two\n", want: "two", loads: 1},
        {name: "body edit after it", file: main, text: "export const value = 3;\n", want: "two"},
      } {
        request := transformServeRequest{Nonce: step.name, Args: args}
        if step.file != "" {
          writeCheckServeFile(t, step.file, step.text)
          request.Generation, request.Complete = generation, true
          if filepath.Dir(step.file) != root {
            request.Changed = []string{step.file}
          }
        }
        answer, stderr := askTransformServe(t, state, request)
        var result transformResult
        if err := json.Unmarshal([]byte(answer.Stdout), &result); err != nil {
          t.Fatalf("%s: envelope %q: %v\n%s", step.name, answer.Stdout, err, stderr)
        }
        text := result.TypeScript["src/main.ts"]
        if answer.Status != 0 || answer.Generation == "" || strings.Count(text, "// ") != 1 || !strings.Contains(text, "// "+step.want+"\n") {
          t.Errorf("%s: status %d, answered %q, want the text %q\n%s", step.name, answer.Status, text, step.want, stderr)
        }
        if answer.Telemetry == nil || answer.Telemetry.ProgramLoads != step.loads {
          t.Errorf("%s: %+v, want %d loads", step.name, answer.Telemetry, step.loads)
        }
        generation = answer.Generation
      }
    })
  }
}
