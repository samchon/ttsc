package utility

import (
  "bufio"
  "bytes"
  "encoding/json"
  "fmt"
  "io"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// transformServeRequest asks the resident transform host for one generation,
// the answer one `transform` command run would give at this moment.
type transformServeRequest struct {
  // Nonce frames this generation's answer on both output streams. It must be
  // nonempty and should be unique, so plugin output cannot imitate a frame.
  Nonce string `json:"nonce"`

  // CompilationSnapshot names the invocation's private compilation-snapshot
  // document, which a one-shot command inherits as TTSC_COMPILATION_SNAPSHOT.
  // Empty runs the generation without one.
  CompilationSnapshot string `json:"compilationSnapshot,omitempty"`
}

// transformServeResponse is a generation's answer on standard output. Stdout is
// the envelope text the `transform` command writes; anything a plugin wrote to
// standard output itself precedes this line, as it precedes the envelope of a
// one-shot run. The generation's standard error ends with the line
// transformServeStderrFrame names.
type transformServeResponse struct {
  Nonce  string `json:"ttscTransformServe"`
  Status int    `json:"status"`
  Stdout string `json:"stdout"`
}

// transformServeStderrFrame returns the line that ends a generation's standard
// error output.
func transformServeStderrFrame(nonce string) string {
  return "ttsc-transform-serve:" + nonce + "\n"
}

// RunTransformServe is the resident form of the `transform` command. It reads
// newline-delimited transformServeRequest lines from in until EOF and answers
// each with exactly what one `transform` run with the same arguments would
// produce at that moment: the same status, envelope and standard error. The
// envelope goes to out inside a transformServeResponse line; standard error is
// written to errOut as the run would write it, followed by the request's
// frame line.
//
// Each request loads a fresh Program, as `tsc --watch` does for each change,
// and the host keeps that Program for the next request when the driver would
// lend it: the next load then takes every parsed file whose text is unchanged,
// default libraries included, and upstream incremental diagnostics recheck
// only the files an edit affects (#2011). A Program whose linked plugins may
// have changed its ASTs lends nothing, so such a project parses and checks
// everything per request, as a one-shot run does, and the host retains no
// Program between its requests.
//
// Plugin state that a linked plugin keeps in package variables lives as long
// as the host, as it does in the resident serve and check-serve hosts; a
// one-shot run starts it fresh. The host never starts the batch runtime hook,
// which belongs to a process that ends with its batch; the launcher starts it
// without TTSC_BATCH. A request that cannot be decoded, or an output stream
// that fails, ends the host with status 2; the launcher then retires it and
// answers that generation with a one-shot run.
//
// @evidence contracts/common.md#principled-implementation One shared transformProject writes the envelope and diagnostics for both commands, so a resident answer is the one-shot answer for the same inputs; reuse is the driver's text-proven lending and upstream's incremental diagnostics, both refused for ASTs a linked plugin may have mutated.
// @evidence contracts/common.md#clear-and-simple-design The loop decodes requests and frames answers; transformProject owns the generation and the driver owns reuse.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No answer is cached: every request loads, checks and prints a fresh Program, and a malformed request or broken stream ends the host instead of answering for an unknown request.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state the protocol, the reuse rule, the retained plugin state difference from a one-shot run, the batch hook and failure handling.
// @evidence contracts/portability.md#os-neutral-implementation Requests, answers and frames are explicit stream data; paths in requests are the invocation's native document paths passed to the driver unchanged.
// @evidence contracts/performance.md#efficient-algorithms A lendable request parses only files whose text changed and checks only files upstream marks affected, then prints every source as the one-shot command does; a mutating project costs a one-shot run without the process start.
// @evidence contracts/performance.md#reuse-equivalent-work The kept Program lends its unchanged parsed files and per-file diagnostics to the next request under the driver's and upstream's proofs; nothing else is shared between requests.
// @evidence contracts/performance.md#bound-retention-and-release-resources At most one Program, with its checker lease and incremental state, is kept between requests, and none for a project whose plugins mutate ASTs; each request's snapshot document is published before its answer, the replaced Program is closed when the next commits, and EOF closes the last.
func RunTransformServe(in io.Reader, out, errOut io.Writer, args []string) int {
  opts, ok := parseHostOptions("transform-serve", args, out, errOut)
  if !ok {
    return 2
  }
  opts.incrementalDiagnostics = true
  state := &transformServeState{opts: opts}
  defer state.close()
  encoder := json.NewEncoder(out)
  // ReadString imposes no line-length limit; a request is small, but a cap
  // would be an arbitrary ceiling at which the resident host dies.
  reader := bufio.NewReader(in)
  for {
    raw, err := reader.ReadString('\n')
    if line := strings.TrimSpace(raw); line != "" {
      var request transformServeRequest
      if decodeErr := json.Unmarshal([]byte(line), &request); decodeErr != nil || request.Nonce == "" {
        fmt.Fprintf(errOut, "ttsc utility transform-serve: invalid request: %q\n", line)
        return 2
      }
      if writeErr := state.answer(request, encoder, errOut); writeErr != nil {
        fmt.Fprintf(errOut, "ttsc utility transform-serve: write error: %v\n", writeErr)
        return 2
      }
    }
    if err != nil {
      if err != io.EOF {
        fmt.Fprintf(errOut, "ttsc utility transform-serve: read error: %v\n", err)
        return 2
      }
      return 0
    }
  }
}

// transformServeState holds the Program the next request borrows from.
type transformServeState struct {
  opts hostOptions
  // committed is the last generation's Program, kept only when it can lend.
  committed *driver.Program
}

// answer runs one generation and writes its frame and response.
func (s *transformServeState) answer(request transformServeRequest, encoder *json.Encoder, errOut io.Writer) error {
  opts := s.opts
  var envelope bytes.Buffer
  opts.stdout = &envelope
  opts.stderr = errOut
  opts.lendFrom = s.committed
  opts.compilationSnapshot = request.CompilationSnapshot
  status, prog := transformProject(opts)
  if prog != nil {
    // The invocation ends with this answer and its coordinator removes the
    // document. A publication failure is not part of the answer, as a one-shot
    // run discards the same failure from Close.
    _ = prog.PublishCompilationSnapshot()
    s.commit(prog)
  }
  if _, err := io.WriteString(errOut, transformServeStderrFrame(request.Nonce)); err != nil {
    return err
  }
  return encoder.Encode(transformServeResponse{
    Nonce:  request.Nonce,
    Status: status,
    Stdout: envelope.String(),
  })
}

// commit makes prog the Program the next request borrows from, or closes it
// when no load would. A generation that loaded no Program keeps the last one,
// whose files are still lent only where their text is unchanged.
func (s *transformServeState) commit(prog *driver.Program) {
  if !prog.CanLend() {
    _ = prog.Close()
    s.close()
    return
  }
  s.close()
  s.committed = prog
}

// close releases the committed Program.
func (s *transformServeState) close() {
  if s.committed != nil {
    _ = s.committed.Close()
    s.committed = nil
  }
}
