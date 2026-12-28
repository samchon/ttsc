package utility

import (
  "bytes"
  "encoding/json"
  "errors"
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// serveObservationProbe is a linked plugin whose inputs a test declares
// unobservable, or whose apply a test fails.
type serveObservationProbe struct {
  incomplete bool
  panics     bool
  failure    error
}

func (probe *serveObservationProbe) ApplyProgram(_ *driver.Program, ctx driver.PluginContext) error {
  if probe.panics {
    panic("probe")
  }
  if probe.incomplete {
    ctx.ReportObservationIncomplete()
  }
  return probe.failure
}

// casePolicyFS is a filesystem that reports the given case policy.
type casePolicyFS struct {
  vfs.FS
  policy tspath.CaseSensitivity
}

func (fs casePolicyFS) CaseSensitivity() tspath.CaseSensitivity { return fs.policy }

// TestServeKeepsWhatARejectedBatchReplaced verifies that a serve host answers
// from its committed generation until another one commits.
//
// A batch is applied to the overlay before the rebuild that judges it. Text that
// stays after a rejection reaches every later answer, although the host said it
// had refused it (samchon/ttsc#2503).
//
//  1. Under both case policies reject a batch that names a file it held before,
//     a new file, one file twice and one by another letter case. Require the
//     overlay as it was.
//  2. Send the text the Program holds: no load. Change and create files on the
//     disk below the same request: one load each.
//  3. Request a file twice: one print and one text.
//  4. Reject an update by its types and by its plugin, on either side of the
//     plugin's observation limit: each reply tells of the committed generation.
//
// @evidence contracts/testing.md#behavioral-verification The real update handler and request handler run over the host's own overlay and committed Program.
// @evidence contracts/testing.md#independent-expectations The overlay's texts before the batch, the authored sources and the declared limit state every answer.
// @evidence contracts/testing.md#distinguishing-cases A held, a new, a repeated and a differently spelled file; an equal, a changed and a created input; a type error and a plugin error after a limited and an unlimited commit.
// @evidence contracts/testing.md#execution-ownership In-package Go unit. The rejected batches load no Program, and one small temporary project serves the rest.
func TestServeKeepsWhatARejectedBatchReplaced(t *testing.T) {
  for _, policy := range []struct {
    name  string
    value tspath.CaseSensitivity
    folds bool
  }{
    {"case-sensitive", tspath.CaseSensitive, false},
    {"case-insensitive", tspath.CaseInsensitive, true},
  } {
    // Without a tsconfig every rebuild is refused.
    root := t.TempDir()
    opts, ok := parseHostOptions("serve", []string{"--cwd", root}, nil, nil)
    if !ok {
      t.Fatal("serve options rejected")
    }
    overlay := driver.NewOverlayFS(casePolicyFS{FS: driver.DefaultFS(), policy: policy.value})
    opts.fs = overlay
    state := &serveState{opts: opts, overlay: overlay}
    held, added := resolveServePath(opts.cwd, "held.ts"), resolveServePath(opts.cwd, "added.ts")
    heldAgain, addedAgain := resolveServePath(opts.cwd, "HELD.ts"), resolveServePath(opts.cwd, "ADDED.ts")
    overlay.Set(held, "accepted")
    reply := state.update([]serveFileEdit{
      {File: "held.ts", Content: "first"},
      {File: "added.ts", Content: "first"},
      {File: "held.ts", Content: "second"},
      {File: "HELD.ts", Content: "third"},
      {File: "ADDED.ts", Content: "third"},
    })
    if reply.Updated || reply.ProgramLoads != 0 {
      t.Fatalf("%s: a batch without a project was accepted: %+v", policy.name, reply)
    }
    if text, set := overlay.Get(held); !set || text != "accepted" {
      t.Errorf("%s: the rejected batch left %q, %v", policy.name, text, set)
    }
    if text, set := overlay.Get(heldAgain); set != policy.folds || set && text != "accepted" {
      t.Errorf("%s: another spelling holds %q, %v", policy.name, text, set)
    }
    for _, path := range []string{added, addedAgain} {
      if text, set := overlay.Get(path); set {
        t.Errorf("%s: %s still holds %q", policy.name, path, text)
      }
    }
  }

  root := writeCheckServeProject(t, "export const value: number = 1;\n")
  main, other := filepath.Join(root, "src", "main.ts"), filepath.Join(root, "src", "other.ts")
  writeCheckServeFile(t, other, "export const other: number = 1;\n")
  probe := &serveObservationProbe{}
  state := newTestServeState(t, root, probe)
  defer state.close()
  ask := func(request serveRequest, reply any) {
    t.Helper()
    line, err := json.Marshal(request)
    if err != nil {
      t.Fatal(err)
    }
    var out bytes.Buffer
    if err := state.handle(string(line), json.NewEncoder(&out)); err != nil {
      t.Fatal(err)
    }
    if err := json.Unmarshal(out.Bytes(), reply); err != nil {
      t.Fatalf("%s: %v", out.String(), err)
    }
  }
  update := func(label, text string, updated bool, loads int, complete bool) {
    t.Helper()
    var reply serveUpdateResponse
    ask(serveRequest{Update: main, Content: text}, &reply)
    if reply.Updated != updated || reply.ProgramLoads != loads || (reply.ObservationsComplete == nil) != complete {
      t.Errorf("%s: %+v, want updated=%v, %d loads, complete=%v", label, reply, updated, loads, complete)
    }
    var file serveResponse
    ask(serveRequest{File: main}, &file)
    if !file.Found || (file.ObservationsComplete == nil) != complete ||
      file.ObservationsComplete != nil && *file.ObservationsComplete {
      t.Errorf("%s: the file request answers %+v, want complete=%v", label, file, complete)
    }
  }

  const accepted = "export const value: number = 2;\n"
  update("edit", accepted, true, 1, true)
  committed := state.lender
  update("the same text", accepted, true, 0, true)
  if state.lender != committed {
    t.Error("an update that changes nothing replaced the generation")
  }
  writeCheckServeFile(t, other, "export const other: number = 2;\n")
  update("the same text beside a changed file", accepted, true, 1, true)
  added := filepath.Join(root, "src", "added.ts")
  writeCheckServeFile(t, added, "export const added: number = 1;\n")
  update("the same text beside a created file", accepted, true, 1, true)

  before := state.prints
  var first, second serveResponse
  ask(serveRequest{File: added}, &first)
  ask(serveRequest{File: added}, &second)
  if !first.Found || !second.Found || strings.TrimSpace(first.TypeScript) != "export const added: number = 1;" ||
    second.TypeScript != first.TypeScript || state.prints != before+1 {
    t.Errorf("two requests answered %+v and %+v with %d prints", first, second, state.prints-before)
  }

  mistyped := "export const value: number = 'text';\n"
  probe.incomplete = true
  update("a type error after a complete generation", mistyped, false, 0, true)
  probe.failure = errors.New("probe: refused")
  update("a plugin error after a complete generation", "export const value: number = 3;\n", false, 0, true)
  probe.failure = nil
  update("a limited generation", "export const value: number = 4;\n", true, 1, false)
  probe.incomplete = false
  update("a type error after a limited generation", mistyped, false, 0, false)
  probe.failure = errors.New("probe: refused")
  update("a plugin error after a limited generation", "export const value: number = 5;\n", false, 0, false)
  probe.failure = nil
  if text, _ := state.overlay.Get(resolveServePath(root, main)); !strings.Contains(text, "= 4") {
    t.Errorf("the overlay holds %q after the rejected updates", text)
  }
  update("a complete generation again", "export const value: number = 6;\n", true, 1, true)
}
