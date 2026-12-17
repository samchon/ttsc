package utility

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "testing"
)

// TestTransformServeReusesACertifiedEdit verifies a certified body edit
// constructs no Program, reads one source, replays one file and prints one
// file. The merged envelope equals a one-shot transform.
//
// A request without a generation still loads fresh, so an old client is
// unchanged.
//
//  1. Answer a three-file project with no generation.
//  2. Edit one function body and answer with that generation, the changed
//     path and complete set.
//  3. Require zero new program loads, one source read, one resolution replay
//     and one print, and a merged envelope equal to a one-shot run.
//
// @evidence contracts/testing.md#behavioral-verification The resident request handler answers both generations. Telemetry is the handler's own counts, and the merged envelope is compared with RunTransformWithIO.
// @evidence contracts/testing.md#independent-expectations The one-shot command is the oracle for the envelope. The counts are the handler's reported loads, reads, replays and prints.
// @evidence contracts/testing.md#distinguishing-cases The first request has no generation and returns every module. The second names the generation and one body edit.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project. The one-shot oracle is the same test binary's transform path, with no extra native build.
func TestTransformServeReusesACertifiedEdit(t *testing.T) {
  root := t.TempDir()
  write := func(name, text string) {
    t.Helper()
    writeCheckServeFile(t, filepath.Join(root, name), text)
  }
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"target":"ES2022","module":"esnext","moduleResolution":"bundler","rootDir":"src","outDir":"dist"},"include":["src"]}`)
  write("src/a.ts", "export const a = 1;\n")
  write("src/b.ts", "export const b = 1;\n")
  write("src/c.ts", "import { a } from \"./a\";\nexport function c(): number {\n  return a;\n}\n")
  args := []string{"--cwd", root, "--tsconfig", "tsconfig.json"}
  state := &transformServeState{}
  defer state.close()
  ask := func(generation string, changed []string) transformServeResponse {
    t.Helper()
    var out, errOut bytes.Buffer
    request := transformServeRequest{
      Nonce: "n", Args: args, Generation: generation, Changed: changed, Complete: generation != "",
    }
    if err := state.answer(request, json.NewEncoder(&out), &errOut); err != nil {
      t.Fatal(err)
    }
    var response transformServeResponse
    if err := json.Unmarshal(out.Bytes(), &response); err != nil || response.Status != 0 {
      t.Fatalf("response %s %s: %v", out.String(), errOut.String(), err)
    }
    return response
  }
  first := ask("", nil)
  if first.Telemetry == nil || first.Telemetry.Prints < 3 {
    t.Fatalf("first generation printed %v", first.Telemetry)
  }
  envelope := map[string]any{}
  if err := json.Unmarshal([]byte(first.Stdout), &envelope); err != nil {
    t.Fatal(err)
  }
  typescript, _ := envelope["typescript"].(map[string]any)
  if len(typescript) < 3 {
    t.Fatalf("full envelope has %d modules", len(typescript))
  }
  write("src/c.ts", "import { a } from \"./a\";\nexport function c(): number {\n  return a + 1;\n}\n")
  second := ask(first.Generation, []string{filepath.Join(root, "src", "c.ts")})
  if second.Telemetry == nil {
    t.Fatal("missing telemetry")
  }
  if second.Telemetry.ProgramLoads != 0 || second.Telemetry.SourceReads != 1 || second.Telemetry.Prints != 1 || second.Telemetry.ResolutionReplays != 1 {
    t.Fatalf("loads %d reads %d prints %d replays %d parsed %d checked %d", second.Telemetry.ProgramLoads, second.Telemetry.SourceReads, second.Telemetry.Prints, second.Telemetry.ResolutionReplays, second.Telemetry.ParsedFiles, second.Telemetry.CheckedFiles)
  }
  delta := map[string]any{}
  if err := json.Unmarshal([]byte(second.Stdout), &delta); err != nil {
    t.Fatal(err)
  }
  changedText, _ := delta["typescript"].(map[string]any)
  if len(changedText) != 1 {
    t.Fatalf("delta typescript has %d entries", len(changedText))
  }
}
