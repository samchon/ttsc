package utility

import (
  "fmt"
  "io"
  "os"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// RunBuildServe is the linked utility host's resident build for an emitting
// `ttsc --watch` (samchon/ttsc#2312). It accepts build's arguments except
// --noEmit and speaks check-serve's requests and responses. The output files of
// a request are written before its response line, whose stdout field carries the
// build summary.
//
// Each request answers what `build` answers now. The host keeps one Program,
// moves it to the request's state as check-serve does, and takes the
// diagnostics from it. Linked plugins never touch that Program: each request
// emits from a generation made for it (driver.Program.EmitGeneration), so any
// linked plugin may be served. As in check-serve, a process-wide compilation
// snapshot is refused at startup. Startup, read and write failures exit with
// status 2. A mapper shutdown error changes a successful cycle to status 3,
// or a clean exit to status 3 at the end of the stream.
//
// @evidence contracts/common.md#principled-implementation Every request reports the current generation's diagnostics and runs the emit of the one-shot build over a generation resolved in the same order.
// @evidence contracts/common.md#clear-and-simple-design check-serve's loop, transport and reload policy serve both commands; only the answer of a cycle differs.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A Program whose trees a plugin changed is never emitted twice or lent, whatever the plugin is.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state the arguments, write order, residency and exit statuses.
// @evidence contracts/portability.md#os-neutral-implementation Request paths follow check-serve's native handling, and the shared build owns output paths.
// @evidence contracts/performance.md#efficient-algorithms The diagnostics of a cycle check only the files an edit affects. EmitGeneration states what its emit parses and checks again.
// @evidence contracts/performance.md#reuse-equivalent-work One loaded Program with its libraries serves every compatible cycle of a watch session.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each emit generation closes with its request; check-serve's owner bounds the kept Program and releases idle memory.
func RunBuildServe(in io.Reader, out io.Writer, args []string) int {
  return serveChecks("build-serve", in, out, os.Stderr, args, nil, newAnswerMemory())
}

// emit writes prog's output as one build would and reports what the plugins of
// this emit read.
func (s *checkServeState) emit(opts hostOptions, prog *driver.Program, diags []driver.Diagnostic, response *checkServeResponse) (status int) {
  generation, err := prog.EmitGeneration()
  if err != nil {
    fmt.Fprintf(opts.stderr, "ttsc utility: %v\n", err)
    return 2
  }
  defer func() {
    status = reportProgramFinalization(opts.stderr, status, generation.Close())
  }()
  response.Telemetry.CheckedFiles += generation.CheckedFiles()
  status = emitProgram(opts, generation, s.entries, diags)
  response.reportHostInputs(generation)
  return status
}
