package compiler

import (
  "context"

  "github.com/microsoft/TypeScript/tsc/internal/execute/incremental"
)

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
