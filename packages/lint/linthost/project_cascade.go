package linthost

import (
  "io"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// projectCascade lints a project, writes the edits of the findings and lints the
// text now on disk again. `ttsc fix` is one, and so is `ttsc format` with a
// contributor's rule. The command decides when it ends and what it reports.
//
// One Program serves every pass and follows the files each pass wrote.
type projectCascade struct {
  opts   *subcommandOpts
  engine *Engine
  stderr io.Writer
  load   loadProgramOptions
  // run lints prog, and editable picks the findings whose edits may be written.
  run      func(prog *program, engine *Engine) []*Finding
  editable func(prog *program, found []*Finding) []*Finding
  workers  int
  state    LoadedProgramCheckState
  // prog is nil after a load failed.
  prog *program
}

// cascadeResult is what one pass found and did.
type cascadeResult struct {
  found []*Finding
  // refused names each file whose format edits would have damaged it.
  refused []corruptedFormat
  // edits counts what was written. moved names the files that no longer hold
  // the text of found, so a cascade has settled when it is empty.
  edits int
  moved []string
}

// openProjectCascade loads the Program of the first pass. A status other than 0
// ends the command, whose reason is on stderr then.
func openProjectCascade(
  opts *subcommandOpts,
  engine *Engine,
  run func(*program, *Engine) []*Finding,
  editable func(*program, []*Finding) []*Finding,
  stderr io.Writer,
) (*projectCascade, int) {
  cascade := &projectCascade{
    opts:   opts,
    engine: engine,
    stderr: stderr,
    load: loadProgramOptions{
      needsRuleChecker: engine.needsStandalone,
      parsedFiles:      shimcompiler.NewParsedFileCache(),
    },
    run:      run,
    editable: editable,
    workers:  lintWorkers(),
  }
  if opts.singleThreaded {
    cascade.workers = 1
  }
  var code int
  cascade.prog, code = loadFixProgram(opts, cascade.load, stderr)
  return cascade, code
}

func (c *projectCascade) close() {
  if c.prog != nil {
    c.prog.close()
  }
}

// pass lints the project once and writes the edits, which it records in trace
// unless trace is nil. An error is that of a write; the result then holds what
// the pass did before it.
//
// A file with a syntax error keeps its text, because its tree is a guess.
func (c *projectCascade) pass(trace map[string]formatWrite) (cascadeResult, error) {
  c.engine.resetUnknownDirectives()
  c.state.prepareLintCycle(c.prog, c.engine, nil)
  found := c.run(c.prog, c.engine)
  c.state.finishLintCycle(c.prog)
  chosen, refused := fixesOfPass(parsedFormatFindings(c.editable(c.prog, found)), c.workers)
  edits, moved, err := applyFindingFixes(chosen, trace)
  return cascadeResult{found: found, refused: refused, edits: edits, moved: moved}, err
}

// follow takes the Program to the text of the files that a pass found moved. A
// path that is no source file loads a new one, whose failure gives the status
// that ends the command.
func (c *projectCascade) follow(moved []string) int {
  c.state.followChanges(true, moved)
  if refreshCascadeProgram(c.prog, moved) {
    return 0
  }
  c.prog.close()
  var code int
  if c.prog, code = loadFixProgram(c.opts, c.load, c.stderr); code != 0 {
    return code
  }
  c.state.clearResidentLintState()
  return 0
}
