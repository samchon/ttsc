package utility

import (
  "bytes"
  "encoding/json"
  "maps"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestTransformServeLoadsWithoutACertificate verifies when a transform host may
// move the Program it kept, what it leaves out of an answer, and what it keeps.
//
// A request certifies a complete list of changes since one answer. A host that
// moves its Program without such a certificate answers from inputs that have
// changed, and one that leaves out an entry the client lacks loses it.
//
//  1. Ask for the kept Program with a valid certificate and with one defect in
//     each part of it. Only the valid one may move the Program. Name the first
//     answer to another host, which must answer in full.
//  2. Edit a source so that only its source map changes, and require the entry
//     in the difference. Fail several edits, and require one record of the file
//     they moved. Then fail with a moved import, and require the edit after it
//     to load.
//  3. Release the project and require its next certified request to load.
//  4. Link a plugin that changes trees, and require answers without a name and
//     no Program kept: the difference from the last named answer, then the whole.
//  5. Reduce one graph for a client that joins differences and for one that
//     needs the whole graph.
//  6. Load a source transform that fails, and require a framed failure and an
//     answer to the next request.
//
// @evidence contracts/testing.md#behavioral-verification The production handler answers over a temporary project; its own decision is asked again with altered requests.
// @evidence contracts/testing.md#independent-expectations The protocol states which certificate is complete and which entries a difference holds. The texts and graphs are authored.
// @evidence contracts/testing.md#distinguishing-cases Each defect stands alone beside a valid certificate; a changed map stands beside an unchanged text, a mutating plugin beside none, and a whole graph beside a reduced one.
// @evidence contracts/testing.md#execution-ownership In-package sequential Go unit over small temporary projects. It starts no process.
func TestTransformServeLoadsWithoutACertificate(t *testing.T) {
  root := t.TempDir()
  source := filepath.Join(root, "src", "main.ts")
  writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"types":[],"skipDefaultLibCheck":true,"strict":true,"target":"ES2022","module":"esnext","moduleResolution":"bundler","rootDir":"src","outDir":"dist"},"include":["src"]}`)
  writeCheckServeFile(t, source, "export const value =   1;\n")
  args := []string{"--cwd", root, "--tsconfig", "tsconfig.json"}
  t.Setenv("TTSC_COMPILATION_SNAPSHOT", "")
  state := &transformServeState{}
  defer state.close()
  envelope := func(answer transformServeAnswer) transformResult {
    t.Helper()
    var result transformResult
    if err := json.Unmarshal([]byte(answer.Stdout), &result); err != nil {
      t.Fatalf("envelope %q: %v", answer.Stdout, err)
    }
    return result
  }

  // 1. The certificate.
  first, stderr := askTransformServe(t, state, transformServeRequest{Nonce: "first", Args: args})
  if first.Status != 0 || first.Generation == "" || len(envelope(first).SourceMaps) != 1 {
    t.Fatalf("first answer: %+v %s", first, stderr)
  }
  opts, ok := parseHostOptions("transform", args, nil, nil)
  if !ok {
    t.Fatal("transform options rejected")
  }
  held := state.sessions[""]
  certificate := transformServeRequest{Args: args, Generation: held.id, Complete: true}
  if run := state.advance(held, certificate, opts); run == nil || run.program != state.committed[""] {
    t.Fatal("a valid certificate did not reach the kept Program")
  }
  borrowed := certificate
  borrowed.Generation, borrowed.ProgramGeneration = "", held.id
  if state.advance(held, borrowed, opts) == nil {
    t.Error("a valid certificate of another worker did not reach the kept Program")
  }
  for name, alter := range map[string]func(*transformServeRequest, *transformGeneration){
    "no answer named":    func(request *transformServeRequest, _ *transformGeneration) { request.Generation = "" },
    "another answer":     func(request *transformServeRequest, _ *transformGeneration) { request.Generation = "other-1" },
    "incomplete changes": func(request *transformServeRequest, _ *transformGeneration) { request.Complete = false },
    "unknown changes":    func(request *transformServeRequest, _ *transformGeneration) { request.Invalidate = true },
    "an external change": func(request *transformServeRequest, _ *transformGeneration) { request.External = []string{source} },
    "other arguments": func(request *transformServeRequest, _ *transformGeneration) {
      request.Args = append(args[:4:4], "--quiet")
    },
    "another directory": func(_ *transformServeRequest, kept *transformGeneration) { kept.cwd = filepath.Join(root, "src") },
    "a drifted Program": func(_ *transformServeRequest, kept *transformGeneration) { kept.drifted = true },
    "a file not in the Program": func(request *transformServeRequest, _ *transformGeneration) {
      request.Changed = []string{filepath.Join(root, "src", "late.ts")}
    },
  } {
    request, kept := certificate, *held
    alter(&request, &kept)
    if state.advance(&kept, request, opts) != nil {
      t.Errorf("%s: the kept Program was moved", name)
    }
  }
  if state.advance(nil, certificate, opts) != nil {
    t.Error("a project without a kept Program was moved")
  }

  // The first answer of a host started later has another name, so the answer of
  // an earlier process is no base for a difference.
  later := &transformServeState{}
  defer later.close()
  own, _ := askTransformServe(t, later, transformServeRequest{Nonce: "own", Args: args})
  foreign, stderr := askTransformServe(t, later, transformServeRequest{Nonce: "foreign", Args: args, Generation: first.Generation, Complete: true})
  if own.Generation == "" || own.Generation == first.Generation || foreign.Status != 0 ||
    foreign.Telemetry.ProgramLoads != 1 || envelope(foreign).Delta != nil {
    t.Errorf("another host named its first answer %q beside %q and answered %+v %s", own.Generation, first.Generation, foreign, stderr)
  }

  // 2. The map alone.
  writeCheckServeFile(t, source, "export const value =  1;\n")
  mapped, stderr := askTransformServe(t, state, transformServeRequest{
    Nonce: "map", Args: args, Generation: first.Generation, Complete: true, Changed: []string{source},
  })
  before, after := envelope(first), envelope(mapped)
  if mapped.Status != 0 || mapped.Telemetry.ProgramLoads != 0 || after.Delta == nil {
    t.Fatalf("certified edit: %+v %s", mapped, stderr)
  }
  if !maps.Equal(before.TypeScript, after.TypeScript) || len(after.SourceMaps) != 1 ||
    slices.EqualFunc(slices.Collect(maps.Values(before.SourceMaps)), slices.Collect(maps.Values(after.SourceMaps)), func(left, right json.RawMessage) bool { return bytes.Equal(left, right) }) {
    t.Errorf("a changed map was left out: %s", mapped.Stdout)
  }

  // The client keeps its answer while edits fail, and the host names each file
  // it moved by since that answer once, however long that lasts.
  for _, text := range []string{"1", "2", "3"} {
    writeCheckServeFile(t, source, "export const value: string = "+text+";\n")
    failed, stderr := askTransformServe(t, state, transformServeRequest{
      Nonce: "failed " + text, Args: args, Generation: mapped.Generation, Complete: true, Changed: []string{source},
    })
    if moved := state.sessions[""].moved; failed.Status != 2 || failed.Telemetry.ProgramLoads != 0 || len(moved) != 1 {
      t.Errorf("a failed edit to %s: %+v, moved by %q %s", text, failed, moved, stderr)
    }
  }

  // A failed edit that moves an import rebuilds the Program from inputs the
  // client's answer does not name, so a later certificate cannot describe it.
  for _, text := range []string{"missing", "[missing]"} {
    writeCheckServeFile(t, source, "import { missing } from \"./missing\";\nexport const value = "+text+";\n")
    drifted, stderr := askTransformServe(t, state, transformServeRequest{
      Nonce: text, Args: args, Generation: mapped.Generation, Complete: true, Changed: []string{source},
    })
    if drifted.Status != 2 || drifted.Generation != "" || drifted.Telemetry.ProgramLoads != 1 || drifted.Telemetry.ProgramUpdates != 0 {
      t.Errorf("an edit to %s after a failed import: %+v %s", text, drifted, stderr)
    }
  }
  writeCheckServeFile(t, source, "export const value =  1;\n")

  // 3. The release.
  released, stderr := askTransformServe(t, state, transformServeRequest{
    Nonce: "released", Args: args, Release: []string{""}, Generation: mapped.Generation, Complete: true,
  })
  if released.Status != 0 || released.Telemetry.ProgramLoads != 1 || envelope(released).Delta != nil {
    t.Errorf("a released project answered %+v %s", released, stderr)
  }

  // 4. A plugin that changes trees.
  plan := filepath.Join(t.TempDir(), "plan.json")
  writeCheckServeFile(t, plan, `{"projects":[],"entries":[-1],"registrations":[3]}`)
  t.Setenv("TTSC_LINKED_TRANSFORM_PROJECTS", plan)
  mutating := append(args[:4:4], "--plugins-json", `[{"name":"probe","stage":"transform"}]`)
  for _, nonce := range []string{"mutated", "mutated again"} {
    answer, stderr := askTransformServe(t, state, transformServeRequest{
      Nonce: nonce, Args: mutating, Generation: released.Generation, Complete: true,
    })
    if answer.Status != 0 || answer.Generation != "" || answer.Telemetry.ProgramLoads != 1 ||
      len(state.committed) != 0 || len(state.sessions) != 0 {
      t.Errorf("%s: %+v, %d Programs and %d answers kept: %s", nonce, answer, len(state.committed), len(state.sessions), stderr)
    }
    // The client still holds the released answer at the first request, and the
    // host remembers no answer at the second.
    full := nonce == "mutated again"
    result := envelope(answer)
    if (result.Delta == nil) != full || (len(result.TypeScript) == 1) != full || !full && result.Delta.Base != released.Generation {
      t.Errorf("%s: full=%t is wanted, not %s", nonce, full, answer.Stdout)
    }
  }
  t.Setenv("TTSC_LINKED_TRANSFORM_PROJECTS", "")

  // 5. The graph. Every call makes its own pointer, as two generations do.
  held1, held2, yes, no := "1", "2", true, false
  proofs := func(moved, found *string) map[string]*string {
    same := held1
    return map[string]*string{"same": &same, "moved": moved, "found": found, "absent": nil}
  }
  observed := func(moved *bool) map[string]driver.TransformInputObservation {
    same := yes
    return map[string]driver.TransformInputObservation{"same": {FileExists: &same}, "moved": {FileExists: moved}}
  }
  for _, whole := range []bool{false, true} {
    run := &transformRun{
      base: &transformAnswer{graph: &driver.TransformGraph{
        Edges:             map[string][]string{"a.ts": {"b.ts"}, "c.ts": nil},
        Globals:           []string{"g.d.ts"},
        ResolutionInputs:  []string{"package.json"},
        Candidates:        map[string][]string{"same": {"a"}, "moved": {"a"}},
        InputHashes:       proofs(&held1, nil),
        InputRealpaths:    proofs(&held1, nil),
        InputObservations: observed(&yes),
      }},
      baseID:     "held-1",
      wholeGraph: whole,
    }
    out := transformResult{Graph: &driver.TransformGraph{
      Edges:             map[string][]string{"a.ts": {"b.ts"}, "d.ts": {"a.ts"}},
      Globals:           []string{"g.d.ts"},
      ResolutionInputs:  []string{"package.json"},
      Candidates:        map[string][]string{"same": {"a"}, "moved": {"b"}},
      InputHashes:       proofs(&held2, &held1),
      InputRealpaths:    proofs(&held2, &held1),
      InputObservations: observed(&no),
    }}
    run.settle(&out)
    proven, moved, same := []string{"found", "moved"}, []string{"moved"}, []string{"dependenciesComplete", "graph.globals", "graph.resolutionInputs"}
    if whole {
      proven, moved, same = []string{"absent", "found", "moved", "same"}, []string{"moved", "same"}, same[:1]
    }
    for section, c := range map[string]struct{ got, want []string }{
      "hashes":       {slices.Sorted(maps.Keys(out.Graph.InputHashes)), proven},
      "realpaths":    {slices.Sorted(maps.Keys(out.Graph.InputRealpaths)), proven},
      "observations": {slices.Sorted(maps.Keys(out.Graph.InputObservations)), moved},
      "candidates":   {slices.Sorted(maps.Keys(out.Graph.Candidates)), moved},
      "unsent lists": {out.Delta.Same, same},
    } {
      if !slices.Equal(c.got, c.want) {
        t.Errorf("whole=%v: the answer holds the %s %q, want %q", whole, section, c.got, c.want)
      }
    }
    edges, globals := []string{"d.ts"}, 0
    if whole {
      edges, globals = []string{"a.ts", "d.ts"}, 1
    }
    if out.Delta == nil || out.Delta.Base != "held-1" || (len(out.Delta.Removed["graph.edges"]) == 0) != whole ||
      !slices.Equal(slices.Sorted(maps.Keys(out.Graph.Edges)), edges) || len(out.Graph.Globals) != globals {
      t.Errorf("whole=%v: %+v, %+v", whole, out.Delta, out.Graph)
    }
    if len(run.next.graph.Edges) != 2 {
      t.Errorf("whole=%v: the host remembers a reduced graph", whole)
    }
  }

  // 6. A source transform that cannot load.
  var requests, out, errOut bytes.Buffer
  for nonce, config := range map[string]string{"missing": "missing.json", "present": "tsconfig.json"} {
    if err := json.NewEncoder(&requests).Encode(transformServeRequest{Nonce: nonce, Args: []string{"--cwd", root, "--tsconfig", config}}); err != nil {
      t.Fatal(err)
    }
  }
  written := 0
  status := RunSourceTransformServe(&requests, &out, &errOut, nil, func(program *driver.Program, _ []driver.Diagnostic, _ string, _ ...*driver.TransformGraph) int {
    written++
    if program == nil {
      return 2
    }
    return 0
  })
  answers := map[string]int{}
  for _, line := range strings.Split(strings.TrimSpace(out.String()), "\n") {
    var response transformServeResponse
    if err := json.Unmarshal([]byte(line), &response); err != nil {
      t.Fatalf("%q: %v", line, err)
    }
    answers[response.Nonce] = response.Status
  }
  if status != 0 || written != 1 || !maps.Equal(answers, map[string]int{"missing": 2, "present": 0}) {
    t.Errorf("source transforms ended with %d after %d writes: %v", status, written, answers)
  }
  for _, reason := range []string{"ttsc api-transform: ", transformServeStderrFrame("missing"), transformServeStderrFrame("present")} {
    if !strings.Contains(errOut.String(), reason) {
      t.Errorf("standard error lacks %q: %s", reason, &errOut)
    }
  }
}
