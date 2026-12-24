package utility

import (
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// buildServePreambleMoves, once set, is what the document holds after the next
// preamble hook has read it.
var buildServePreambleMoves string

// buildServePreambleProbe takes its preamble from the configured document, as
// the banner plugin does, and reads the document again for each emit.
type buildServePreambleProbe struct{}

func (probe buildServePreambleProbe) SourcePreamble(ctx driver.PluginContext) (string, error) {
  text, err := probe.read(ctx)
  if err == nil && buildServePreambleMoves != "" {
    err = os.WriteFile(probe.document(ctx), []byte(buildServePreambleMoves), 0o644)
    buildServePreambleMoves = ""
  }
  return text, err
}

func (probe buildServePreambleProbe) EmitTransform(ctx driver.PluginContext) (driver.PluginTransform, error) {
  if _, err := probe.read(ctx); err != nil {
    return nil, err
  }
  return func(_ *shimprinter.EmitContext, source *shimast.SourceFile) *shimast.SourceFile { return source }, nil
}

func (buildServePreambleProbe) document(ctx driver.PluginContext) string {
  name, _ := ctx.Entry.Config["document"].(string)
  return filepath.Join(ctx.Cwd, filepath.FromSlash(name))
}

func (probe buildServePreambleProbe) read(ctx driver.PluginContext) (string, error) {
  file := probe.document(ctx)
  text, err := os.ReadFile(file)
  if err != nil {
    return "", err
  }
  physical, err := filepath.EvalSymlinks(file)
  if err != nil {
    return "", err
  }
  sum := sha256.Sum256(text)
  hash := hex.EncodeToString(sum[:])
  ctx.ReportHostInputHash(file, &hash)
  ctx.ReportHostInputRealpath(file, &physical)
  return string(text), nil
}

// TestBuildServeFollowsWhatItsPreambleRead verifies that a resident build never
// writes a source preamble older than the document it was made from.
//
// The preamble is computed when the Program is loaded, and each emit copies it.
// A host that kept its Program after the document changed wrote the old banner
// for the rest of the watch (samchon/ttsc#2474).
//
//  1. Build with a preamble from a document beside the project, and from one
//     that is itself a source of the project.
//  2. Change the document, a source and an unrelated file, by name and without
//     one, and compare the written text and the number of loads.
//  3. Change the document between the two reads of one cycle: the reply names
//     what the first read met, and the next cycle writes the new text.
//
// @evidence contracts/testing.md#behavioral-verification The real host state builds to disk with a linked preamble, and every step reads the emitted file.
// @evidence contracts/testing.md#independent-expectations The text of each step is the document's own, and a load is expected exactly where the document changed.
// @evidence contracts/testing.md#distinguishing-cases An external and a member document; named, unnamed and mid-cycle changes; a body edit and an unrelated input that must keep the Program.
// @evidence contracts/testing.md#execution-ownership The Go utility unit owns the temporary project, the plan its environment names and the host state it closes.
func TestBuildServeFollowsWhatItsPreambleRead(t *testing.T) {
  for _, document := range []string{"banner.txt", "src/banner.ts"} {
    t.Run(document, func(t *testing.T) {
      root := t.TempDir()
      file := filepath.Join(root, filepath.FromSlash(document))
      main, other := filepath.Join(root, "src", "main.ts"), filepath.Join(root, "other.txt")
      writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"target":"es2020","module":"commonjs","rootDir":"src","outDir":"dist"},"include":["src"]}`)
      writeCheckServeFile(t, main, "export const value = 1;\n")
      writeCheckServeFile(t, file, "// one\n")
      plan := filepath.Join(t.TempDir(), "plan.json")
      writeCheckServeFile(t, plan, `{"projects":[],"entries":[-1],"registrations":[5]}`)
      t.Setenv("TTSC_LINKED_TRANSFORM_PROJECTS", plan)
      entries, err := json.Marshal([]any{map[string]any{"name": "probe", "stage": "transform", "config": map[string]any{"document": document}}})
      if err != nil {
        t.Fatal(err)
      }
      base, ok := parseHostOptions("build-serve", []string{"--cwd", root, "--plugins-json", string(entries)}, nil, nil)
      if !ok {
        t.Fatal("build-serve options rejected")
      }
      state := &checkServeState{command: "build-serve", base: base}
      defer state.close()

      named := func(changed string) checkServeRequest {
        request := checkServeRequest{Changed: []string{changed}, Complete: true}
        if filepath.Dir(changed) == root {
          request.External = request.Changed
        }
        return request
      }
      for _, step := range []struct {
        name, file, text string
        moves            string
        request          checkServeRequest
        want             string
        loads            int
      }{
        {name: "first build", want: "one", loads: 1},
        {name: "named change", file: file, text: "// two\n", request: named(file), want: "two", loads: 2},
        {name: "body edit", file: main, text: "export const value = 2;\n", request: named(main), want: "two", loads: 2},
        {name: "unrelated input", file: other, text: "other", request: named(other), want: "two", loads: 2},
        {name: "unnamed change", file: file, text: "// three\n", want: "three", loads: 3},
        {name: "nothing changed", want: "three", loads: 3},
        {name: "moved within the cycle", file: file, text: "// four\n", moves: "// five\n", request: named(file), want: "four", loads: 4},
        {name: "cycle the launcher then asks for", want: "five", loads: 5},
      } {
        if step.file != "" {
          writeCheckServeFile(t, step.file, step.text)
        }
        buildServePreambleMoves = step.moves
        response := serveCheckLine(t, state, step.request)
        written := takeBuildOutput(t, root)["main.js"]
        if response.Status != 0 || strings.Count(written, "// ") != 1 || !strings.Contains(written, "// "+step.want+"\n") {
          t.Errorf("%s: status %d, wrote %q, want the text %q\n%s", step.name, response.Status, written, step.want, response.Stderr)
        }
        if response.Telemetry.ProgramLoads != step.loads {
          t.Errorf("%s: %d loads, want %d", step.name, response.Telemetry.ProgramLoads, step.loads)
        }
        sum := sha256.Sum256([]byte("// " + step.want + "\n"))
        if hash := response.HostInputHashes[file]; hash == nil || *hash != hex.EncodeToString(sum[:]) {
          t.Errorf("%s: the document is not reported as its first reader met it: %v", step.name, hash)
        }
      }
    })
  }
}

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
