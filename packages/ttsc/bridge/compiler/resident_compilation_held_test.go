package compiler

import (
  "context"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/execute/incremental"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// CheckPendingOutputs exercises the queue on a private incremental snapshot.
//
// @evidence contracts/testing.md#behavioral-verification The real marker updates upstream pending output and diagnostic maps.
// @evidence contracts/testing.md#independent-expectations Adding declaration work preserves script work. Repeating both requests has no effect once their obligations are satisfied.
// @evidence contracts/testing.md#distinguishing-cases An already queued kind can still owe a build information update or a declaration diagnostic withdrawal.
// @evidence contracts/testing.md#execution-ownership Only this in-memory snapshot has its initial queue and diagnostic entries arranged by the test.
func CheckPendingOutputs(t *testing.T, program *Program) {
  t.Helper()
  var state ResidentDiagnostics
  state.begin(context.Background(), program)
  snapshot := snapshotOf(state.wrapper)
  path := program.GetSourceFiles()[0].PathKey()
  const script = incremental.FileEmitKindJs
  const declaration = incremental.FileEmitKindDts
  const both = script | declaration
  marked := make(map[tspath.PathKey]struct{})
  snapshot.pendingEmit.Store(path, script)
  snapshot.buildInfoEmitPending.Store(false)
  snapshot.emitDiagnostics.Store(path, &incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName{})
  snapshot.markOutputs(path, script, marked)
  if _, kept := snapshot.emitDiagnostics.Load(path); !kept || len(marked) != 0 || !snapshot.buildInfoEmitPending.Load() {
    t.Fatal("repeated script must schedule build information and preserve declaration diagnostics")
  }
  snapshot.markOutputs(path, declaration, marked)
  if pending, ok := snapshot.pendingEmit.Load(path); !ok || pending != both || len(marked) != 1 {
    t.Fatalf("additional declaration work: pending=%v marked=%v", pending, marked)
  }
  clear(marked)
  snapshot.emitDiagnostics.Store(path, &incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName{})
  snapshot.markOutputs(path, both, marked)
  if _, kept := snapshot.emitDiagnostics.Load(path); kept || len(marked) != 0 {
    t.Fatal("queued declarations kept an obsolete diagnostic or marked a new output")
  }
  allocations := testing.AllocsPerRun(100, func() {
    snapshot.markOutputs(path, script, marked)
    snapshot.markOutputs(path, both, marked)
  })
  if allocations != 0 {
    t.Errorf("repeated output marks allocated %g times", allocations)
  }
  if pending, ok := snapshot.pendingEmit.Load(path); !ok || pending != both || len(marked) != 0 {
    t.Fatalf("repeated requests changed the queue: pending=%v marked=%v", pending, marked)
  }
}

// CheckSemanticRestart restarts a populated snapshot with stale signatures
// and an empty output queue.
//
// @evidence contracts/testing.md#behavioral-verification The unit calls restart on the compiler's current snapshot and inspects its maps before another check can fill them.
// @evidence contracts/testing.md#independent-expectations A full restart invalidates every result, restores source versions and schedules scripts and declarations for this project.
// @evidence contracts/testing.md#distinguishing-cases Replacing each signature and draining the queue makes skipped restoration and scheduling visible.
// @evidence contracts/testing.md#execution-ownership Only the calling unit owns this resident compilation.
func CheckSemanticRestart(t *testing.T, c *ResidentCompilation) {
  t.Helper()
  snapshot := snapshotOf(c.state.wrapper)
  files := c.program.GetSourceFiles()
  if got := snapshot.semanticDiagnostics.Size(); got != len(files) || got == 0 {
    t.Fatalf("before restart: %d results for %d files", got, len(files))
  }
  snapshot.fileInfos.Range(func(_ tspath.PathKey, info *incremental.FileInfo) bool {
    *snapshot.signature(info) = "stale"
    return true
  })
  snapshot.pendingEmit.Clear()
  snapshot.restart(c.program, nil)
  if got := snapshot.semanticDiagnostics.Size(); got != 0 {
    t.Fatalf("restart retained %d semantic results", got)
  }
  const outputs = incremental.FileEmitKindJs | incremental.FileEmitKindDts
  for _, file := range files {
    path := file.PathKey()
    if info, ok := snapshot.fileInfos.Load(path); !ok || info.Signature() != info.Version() {
      t.Errorf("restart did not restore the signature of %s", path)
    }
    if pending, _ := snapshot.pendingEmit.Load(path); pending != outputs {
      t.Errorf("pending outputs for %s: got %v, want %v", path, pending, outputs)
    }
  }
}

// RetainedCheckedPaths reports storage held before a paths query.
//
// @evidenceExclude contracts/testing.md#behavioral-verification This helper reads a slice capacity.
// @evidenceExclude contracts/testing.md#independent-expectations The test selects the expected lifetime.
// @evidenceExclude contracts/testing.md#distinguishing-cases The caller selects full and partial queries.
// @evidence contracts/testing.md#execution-ownership The state belongs to the current Go unit.
func RetainedCheckedPaths(state *ResidentDiagnostics) int {
  return cap(state.checkedPaths)
}

// RetainedCompilationPaths counts private storage after a command returns.
//
// @evidenceExclude contracts/testing.md#behavioral-verification The helper only reads the held state.
// @evidenceExclude contracts/testing.md#independent-expectations The caller decides the required lifetime.
// @evidenceExclude contracts/testing.md#distinguishing-cases The test supplies each change.
// @evidence contracts/testing.md#execution-ownership The compilation belongs to the calling Go unit.
func RetainedCompilationPaths(c *ResidentCompilation) (checked, moved int) {
  return cap(c.state.checkedPaths), len(c.state.moved)
}

// PendingOutputCounts inspects the two independent queues after both calls.
//
// @evidenceExclude contracts/testing.md#behavioral-verification This helper counts the held keys without changing them.
// @evidenceExclude contracts/testing.md#independent-expectations The test decides which client can defer its queue.
// @evidenceExclude contracts/testing.md#distinguishing-cases The test supplies each mode and generation.
// @evidence contracts/testing.md#execution-ownership Both clients belong to the calling Go unit.
func PendingOutputCounts(c *ResidentCompilation, client *ResidentDiagnostics) (int, int) {
  return snapshotOf(c.state.wrapper).pendingEmit.Size(), snapshotOf(client.wrapper).pendingEmit.Size()
}

// HeldDeclarationWork counts stored emit results and queued declaration writes or checks.
//
// @evidenceExclude contracts/testing.md#behavioral-verification The helper only reads the held snapshot.
// @evidenceExclude contracts/testing.md#independent-expectations The caller specifies which entries remain valid.
// @evidenceExclude contracts/testing.md#distinguishing-cases The caller selects each declaration mode.
// @evidence contracts/testing.md#execution-ownership The calling unit owns the private resident project.
func HeldDeclarationWork(c *ResidentCompilation) (int, int) {
  snapshot := snapshotOf(c.state.wrapper)
  queued := 0
  snapshot.pendingEmit.Range(func(_ tspath.PathKey, kinds incremental.FileEmitKind) bool {
    if kinds&incremental.FileEmitKindAllDts != 0 {
      queued++
    }
    return true
  })
  return snapshot.emitDiagnostics.Size(), queued
}

// HoldsWriteComparisons reports which clients still own a write comparison set.
//
// @evidenceExclude contracts/testing.md#behavioral-verification The helper reads the two private references.
// @evidenceExclude contracts/testing.md#independent-expectations The unit specifies when each set must be gone.
// @evidenceExclude contracts/testing.md#distinguishing-cases The test selects the output mode and changes.
// @evidence contracts/testing.md#execution-ownership The unit owns both clients.
func HoldsWriteComparisons(c *ResidentCompilation, client *ResidentDiagnostics) (bool, bool) {
  return c.state.reached != nil, client.reached != nil
}

// CheckEscalation starts after the last source alone was checked, with a
// locationless diagnostic that the new results no longer contain.
//
// @evidence contracts/testing.md#behavioral-verification settleUnlocated decides whether to remove the held results and expand the query.
// @evidence contracts/testing.md#independent-expectations Only the last source already ran. Every earlier result must be removed.
// @evidence contracts/testing.md#distinguishing-cases The same sparse query stays sparse while no report disappeared.
// @evidence contracts/testing.md#execution-ownership The unit owns the checked snapshot and supplies the previous diagnostic identity.
func CheckEscalation(t *testing.T, state *ResidentDiagnostics, program *Program) {
  t.Helper()
  files := program.GetSourceFiles()
  last := files[len(files)-1].PathKey()
  state.checked, state.whole, state.checkedPaths = 1, false, []tspath.PathKey{last}
  if state.settleUnlocated(program) || state.Checked() != 1 || state.CheckedPaths()[0] != last {
    t.Fatal("an ordinary sparse query escalated")
  }
  state.unlocated = map[string]struct{}{"missing global type": {}}
  if !state.settleUnlocated(program) || !state.CheckedWholeProgram() || state.Checked() != len(files) {
    t.Fatal("the lost report did not escalate the sparse query")
  }
  snapshot := snapshotOf(state.wrapper)
  for _, file := range files {
    if _, held := snapshot.semanticDiagnostics.Load(file.PathKey()); held != (file.PathKey() == last) {
      t.Errorf("cached result for %s: held=%v", file.FileName(), held)
    }
  }
}

// FirstComparison prepares the initial snapshot outside the allocation
// measurement. Each invocation settles the same inputs, optionally collecting
// and checking the ordered paths of all files to check.
//
// @evidence contracts/testing.md#behavioral-verification The closure runs the resident comparison over an upstream snapshot.
// @evidence contracts/testing.md#independent-expectations A first generation must check every file with no extra output requests.
// @evidenceExclude contracts/testing.md#distinguishing-cases The caller selects the project sizes.
// @evidence contracts/testing.md#execution-ownership Only the calling test holds the snapshot.
func FirstComparison(program *Program, collect bool) func() bool {
  ctx := context.Background()
  var initial ResidentDiagnostics
  initial.begin(ctx, program)
  return func() bool {
    state := initial
    if collect {
      state.compare(ctx)
      files, paths := program.GetSourceFiles(), state.CheckedPaths()
      if len(files) != len(paths) || state.Checked() != len(files) {
        return false
      }
      for index, file := range files {
        if paths[index] != file.PathKey() {
          return false
        }
      }
    } else if !state.settleChanges(ctx) {
      return false
    }
    return state.Settled() && state.CheckedWholeProgram() && len(state.reached) == 0
  }
}

// RepeatHeldEmit runs the same resident emit again over the held snapshot.
//
// @evidence contracts/testing.md#behavioral-verification The closure calls the production adapter and leaves the compiler's pending work intact under noEmit.
// @evidenceExclude contracts/testing.md#independent-expectations The calling unit sets the allocation allowance.
// @evidenceExclude contracts/testing.md#distinguishing-cases The caller chooses the number of marked inputs.
// @evidence contracts/testing.md#execution-ownership Only the unit's in-memory project is reachable from the adapter.
func RepeatHeldEmit(c *ResidentCompilation) func() {
  view := &residentProgram{incrementalProgram: c.state.wrapper, state: &c.state}
  return func() { view.Emit(context.Background(), EmitOptions{}) }
}

// PendingInternalBackups counts the source versions kept for an ordinary emit.
//
// @evidence contracts/testing.md#behavioral-verification The preparation runs over a fresh incremental snapshot with every output pending.
// @evidenceExclude contracts/testing.md#independent-expectations The caller authors the marked sources.
// @evidenceExclude contracts/testing.md#distinguishing-cases The caller configures declaration and script output.
// @evidence contracts/testing.md#execution-ownership The snapshot lives only for this count.
func PendingInternalBackups(program *Program) int {
  var state ResidentDiagnostics
  state.begin(context.Background(), program)
  return len(state.internalSignatures())
}

// HeldFileInfo lets a case inspect the same record after the state advances
// to a new generation and releases the previous wrapper.
//
// @evidenceExclude contracts/testing.md#behavioral-verification This accessor only reads the record under test.
// @evidenceExclude contracts/testing.md#independent-expectations The caller decides which signature to expect.
// @evidenceExclude contracts/testing.md#distinguishing-cases The caller selects the file and the transition.
// @evidence contracts/testing.md#execution-ownership Only the calling unit retains the record.
func HeldFileInfo(s *ResidentDiagnostics, name string) *incremental.FileInfo {
  for _, file := range s.wrapper.GetProgram().GetSourceFiles() {
    if file.FileName().AsString() == name {
      info, _ := snapshotOf(s.wrapper).fileInfos.Load(file.PathKey())
      return info
    }
  }
  return nil
}

// CompilationFileInfo exposes the signature record of one resident source.
//
// @evidenceExclude contracts/testing.md#behavioral-verification This helper only reads a record for the caller.
// @evidenceExclude contracts/testing.md#independent-expectations The calling test decides which text requires a declaration.
// @evidenceExclude contracts/testing.md#distinguishing-cases The caller supplies the project and generations.
// @evidence contracts/testing.md#execution-ownership The returned record stays within the compiler unit.
func CompilationFileInfo(c *ResidentCompilation, name string) *incremental.FileInfo {
  return HeldFileInfo(&c.state, name)
}

// CompilationStartedFresh reports whether the last wrapper was built
// without passing upstream an older snapshot.
//
// @evidenceExclude contracts/testing.md#behavioral-verification Only reads the generation chosen by Compile.
// @evidenceExclude contracts/testing.md#independent-expectations The caller decides whether any results could survive.
// @evidenceExclude contracts/testing.md#distinguishing-cases The caller supplies the edit.
// @evidence contracts/testing.md#execution-ownership No state leaves the unit.
func CompilationStartedFresh(c *ResidentCompilation) bool {
  return c.state.initial
}

// HeldProgram shows the cases of package compiler_test what c keeps between two
// compiles: its Program, whether that Program's changes were compared, and how
// many replacements of its host lie on each other. Those cases stand outside
// this package, because the command they compile with imports it.
//
// @evidenceExclude contracts/testing.md#behavioral-verification The function reads the state that the cases judge.
// @evidenceExclude contracts/testing.md#independent-expectations The function expects nothing.
// @evidenceExclude contracts/testing.md#distinguishing-cases The function decides no case.
// @evidence contracts/testing.md#execution-ownership In-package Go test code that starts no process.
func HeldProgram(c *ResidentCompilation) (program *Program, settled bool, replacements int) {
  if c.program != nil {
    host := c.program.Host()
    for replaced, ok := host.(*parsedFileHost); ok; replaced, ok = host.(*parsedFileHost) {
      host = replaced.CompilerHost
      replacements++
    }
  }
  return c.program, c.state.Settled(), replacements
}
