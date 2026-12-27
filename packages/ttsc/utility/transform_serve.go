package utility

import (
  "bufio"
  "crypto/rand"
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "os"
  "strings"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentcwd"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
)

// transformServeRequest asks the resident transform host for one generation:
// the answer one `transform` run would give at this moment. A request without
// Args only releases the projects Release names and answers an empty success.
type transformServeRequest struct {
  // Nonce frames this generation's answer on both output streams. It must be
  // nonempty and should be unique, so plugin output cannot imitate a frame.
  Nonce string `json:"nonce"`

  // Args are the arguments the one-shot `transform` command would receive.
  Args []string `json:"args"`

  // Environment holds the variables this invocation sets differently from
  // the host's own environment, null for unset. The launcher supplies the
  // temporary directories, compilation snapshot and, on linked requests,
  // the project's semantic config.
  Environment map[string]*string `json:"environment,omitempty"`

  // Project names the project whose kept Program this generation borrows from
  // and replaces. Each project keeps its own; absent names one shared slot.
  Project string `json:"project,omitempty"`

  // Cwd is the working directory the one-shot run would start in. Relative
  // and empty values use the directory the host started in.
  Cwd string `json:"cwd,omitempty"`

  // Release names projects whose kept Programs the host closes before the
  // generation runs, because their next generation will run elsewhere.
  Release []string `json:"release,omitempty"`

  // Generation names the answer the client still holds, as a response named
  // it. The response then lists only the differences from that answer
  // (transformDelta). Empty, or an answer the host does not hold, is answered
  // in full (samchon/ttsc#2162).
  Generation string `json:"generation,omitempty"`

  // ProgramGeneration names the certified base when another worker holds
  // the previous output. The requester needs the complete answer.
  ProgramGeneration string `json:"programGeneration,omitempty"`

  // Complete certifies that Changed and External list every input that changed
  // since Generation: files whose content changed, and everything else. A host
  // holding Generation then moves its Program to the Changed files instead of
  // loading one. It loads when External is not empty, when Invalidate says the
  // changes are unknown, and for any file its Program does not hold
  // (samchon/ttsc#2164).
  Changed    []string `json:"changed,omitempty"`
  External   []string `json:"external,omitempty"`
  Invalidate bool     `json:"invalidate,omitempty"`
  Complete   bool     `json:"complete,omitempty"`

  // WholeGraph keeps the graph complete in an answer that otherwise lists
  // differences, for a client that joins it with another stage's.
  WholeGraph bool `json:"wholeGraph,omitempty"`

  // PublishSnapshot, when false, keeps the compilation snapshot in memory and
  // does not write it. Absent publishes, as a one-shot stage does
  // (samchon/ttsc#2165).
  PublishSnapshot *bool `json:"publishSnapshot,omitempty"`
}

// transformServeTelemetry counts the work of one resident generation.
type transformServeTelemetry struct {
  ProgramLoads      int `json:"programLoads"`
  ProgramUpdates    int `json:"programUpdates"`
  SourceReads       int `json:"sourceReads"`
  ResolutionReplays int `json:"resolutionReplays"`
  Prints            int `json:"prints"`
  SnapshotWrites    int `json:"snapshotWrites"`
  CheckedFiles      int `json:"checkedFiles"`
  ParsedFiles       int `json:"parsedFiles"`
}

// transformServeResponse is the line that ends a generation's answer on
// standard output. What the `transform` command would have written there, the
// envelope included, precedes the line. The generation's standard error ends
// with the line transformServeStderrFrame names. Generation names a successful
// answer for later requests.
type transformServeResponse struct {
  Nonce      string                   `json:"ttscTransformServe"`
  Status     int                      `json:"status"`
  Generation string                   `json:"generation,omitempty"`
  Telemetry  *transformServeTelemetry `json:"telemetry,omitempty"`
}

// transformServeStderrFrame returns the line that ends a generation's standard
// error output.
func transformServeStderrFrame(nonce string) string {
  return "ttsc-transform-serve:" + nonce + "\n"
}

// RunTransformServe is the resident form of the `transform` command. It reads
// newline-delimited transformServeRequest lines from in until EOF and answers
// each with exactly what one `transform` run with the request's arguments and
// environment would produce at that moment: the same status, envelope and
// standard error. The envelope goes to out as the run would write it, followed
// by a transformServeResponse line; standard error goes to errOut, followed by
// the request's frame line. A request naming the Generation it holds receives
// the differences from it instead. The request's environment is the
// process environment while it runs, so plugins and the processes they start
// see the invocation's temporary directory, and is restored afterwards.
// A failed snapshot write or content-mapper shutdown withholds the generation
// and changes only a successful answer to status 3. The host accepts retries.
//
// Each request loads fresh project and plugin state. Immutable source hooks
// can project from the preceding checked Program when its options, ordered
// roots and compiler input observations still agree. Otherwise the next load
// constructs a Program and takes every eligible parsed file whose text
// is unchanged, default libraries included, and upstream incremental
// diagnostics recheck only the files an edit affects (#2011). A Program whose
// linked plugins may have changed its ASTs lends nothing, so such a project
// parses and checks everything per request, as a one-shot run does, and the
// host retains no Program for it between its requests.
//
// One host may serve several projects, each named by its request's project
// and run in its request's working directory, so the generation sees what a
// one-shot run started there would. Explicit projects share one parse cache:
// a project takes a file another project's Program parsed from the
// same text under the same parse options, as TypeScript-Go's language server
// shares files across its projects (samchon/ttsc#2087). A project whose linked
// plugins may change ASTs in place neither takes nor offers a file. The
// launcher bounds how many projects a host keeps by naming the ones to
// release. A kept Program's content-mapper processes stop
// before its request is answered, as a one-shot run's do before it exits:
// lending never takes a mapped file, and the next load opens its own mappers.
//
// Plugin state that a linked plugin keeps in package variables lives as long
// as the host, as it does in the resident serve and check-serve hosts; a
// one-shot run starts it fresh. The host never starts the batch runtime hook,
// which belongs to a process that ends with its batch, so the launcher starts
// it and sends requests without TTSC_BATCH. A missing request directory
// returns a framed status 2 and keeps the other projects available. A
// request that cannot be decoded or an output stream that fails ends the host.
//
// @evidence contracts/common.md#principled-implementation One shared transformProject writes the envelope and diagnostics for both commands under the invocation's own arguments, environment and working directory, so a resident answer is the one-shot answer for the same inputs; reuse is the driver's text-proven lending, its text-proven parse cache and upstream's incremental diagnostics, all refused for ASTs a linked plugin may change.
// @evidence contracts/common.md#clear-and-simple-design The loop decodes requests, scopes their environment and directory and frames answers; the state keys kept Programs by project; transformProject owns the generation and the driver owns reuse.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Each request selects its own plugins and prints its own output. A malformed request or broken stream ends the host.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state the protocol, the scoped environment, the reuse rule, the projects one host serves and their shared parsing, the retained plugin state difference from a one-shot run, the batch hook and failure handling.
// @evidence contracts/portability.md#os-neutral-implementation Requests, answers and frames are explicit stream data; environment names pass to os.Setenv, which applies the platform's own name rules; the working directory changes through os.Chdir to the request's native path.
// @evidence contracts/performance.md#efficient-algorithms Each successful transform visits the sources once to prepare their keys. A difference compacts pending prints in that same slice and starts no printer workers on a full hit.
// @evidence contracts/performance.md#reuse-equivalent-work Compatible immutable projections can share a checked Program after the driver verifies compiler inputs. A held tree skips printing only under the delivered mode and applicable map preamble. The digest of a fresh print covers both text and map.
// @evidence contracts/performance.md#bound-retention-and-release-resources At most one lendable Program per project survives a request. The launcher bounds the set by naming projects to release. Snapshot publication and mapper shutdown finish before a generation is issued. A failure reaches the response without a retry on later close. Replacement and EOF close the retained Programs. The parse cache holds files weakly. A residentmemory.Releaser returns garbage to the OS on idle or after growth, and EOF cancels a waiting release.
func RunTransformServe(in io.Reader, out, errOut io.Writer, args []string) int {
  return runTransformServe(in, out, errOut, args, nil, nil, newAnswerMemory())
}

type sourceResponse func(*driver.Program, []driver.Diagnostic, string, ...*driver.TransformGraph) int

// RunSourceTransformServe answers the built-in compiler's api-transform calls.
// The CLI writes its usual source envelope to the same streams as the server.
// The server checks snapshot publication before issuing a generation.
//
// @evidence contracts/common.md#principled-implementation The CLI response reads the actual Program and recovery graph under its no-emit policy.
// @evidence contracts/common.md#clear-and-simple-design Source and plugin transforms share framing, sessions and the finalization check before generation assignment.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Source text comes from the CLI writer without a printer or plugin substitution.
// @evidence contracts/common.md#meaningful-documentation The stream requirement and source envelope distinguish this server from the linked transform.
// @evidence contracts/portability.md#os-neutral-implementation The resident server resolves native working directories and frames responses on the supplied streams.
// @evidence contracts/performance.md#efficient-algorithms Each request writes the complete source envelope and checks files through upstream incremental diagnostics.
// @evidence contracts/performance.md#reuse-equivalent-work The session advances only with a matching generation and complete change evidence. Otherwise the loader checks lending eligibility.
// @evidence contracts/performance.md#bound-retention-and-release-resources The server closes displaced Programs, releases requested projects and closes the remaining sessions at EOF.
func RunSourceTransformServe(in io.Reader, out, errOut io.Writer, args []string, write sourceResponse) int {
  return runTransformServe(in, out, errOut, args, write, nil, newAnswerMemory())
}

// runTransformServe runs the request loop of both servers. write is nil for the
// linked transform, whose implementations linked holds as hostOptions' linked
// does. memory releases the garbage of the answers.
func runTransformServe(in io.Reader, out, errOut io.Writer, args []string, write sourceResponse, linked []any, memory *residentmemory.Releaser) (status int) {
  if len(args) != 0 {
    fmt.Fprintf(errOut, "ttsc utility transform-serve: unexpected arguments %q; each request carries its own\n", args)
    return 2
  }
  directory, err := os.Getwd()
  if err != nil {
    fmt.Fprintf(errOut, "ttsc utility transform-serve: cwd: %v\n", err)
    return 2
  }
  state := &transformServeState{
    source:    write,
    linked:    linked,
    committed: make(map[string]*driver.Program),
    directory: directory,
    current:   directory,
  }
  defer func() {
    status = reportProgramFinalization(errOut, status, state.close())
  }()
  // An idle host returns the garbage of its answers, as check-serve does
  // (samchon/ttsc#2334). A return cancels a waiting release.
  defer memory.BeforeRequest()
  // ReadString imposes no line-length limit; a cap would be an arbitrary
  // ceiling at which the resident host dies.
  reader := bufio.NewReader(in)
  for {
    raw, err := reader.ReadString('\n')
    if line := strings.TrimSpace(raw); line != "" {
      memory.BeforeRequest()
      var request transformServeRequest
      if decodeErr := json.Unmarshal([]byte(line), &request); decodeErr != nil || request.Nonce == "" {
        fmt.Fprintf(errOut, "ttsc utility transform-serve: invalid request: %q\n", line)
        return 2
      }
      if answerErr := state.answer(request, out, errOut); answerErr != nil {
        fmt.Fprintf(errOut, "ttsc utility transform-serve: %v\n", answerErr)
        return 2
      }
      memory.AfterAnswer()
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

// transformServeState holds the Programs the next requests borrow from.
type transformServeState struct {
  source sourceResponse
  // linked and startContentMapper are hostOptions' fields of every generation.
  linked             []any
  startContentMapper func(command []string, directory string, stderr io.Writer) (io.ReadWriteCloser, error)
  // committed is each project's last generation's Program, kept only when it
  // can lend.
  committed map[string]*driver.Program
  // sessions holds the same Programs' sessions and delivered answers.
  sessions map[string]*transformGeneration
  // parsedFiles is allocated when the first explicit project loads.
  parsedFiles *shimcompiler.ParsedFileCache
  // directory is the working directory the host started in; current is the
  // one it is in.
  directory string
  current   string
  // host and serial name answers. host is random, so an answer of an earlier
  // process never names one of this process.
  host   string
  serial int
}

// answer runs one generation under the request's environment and writes its
// frame and response.
func (s *transformServeState) answer(request transformServeRequest, out, errOut io.Writer) error {
  response := transformServeResponse{Nonce: request.Nonce}
  for _, project := range request.Release {
    response.Status = reportProgramFinalization(errOut, response.Status, s.release(project))
  }
  if request.Args != nil && response.Status == 0 {
    directory, err := residentcwd.Resolve(s.directory, request.Cwd, func() error { return s.enter(s.directory) })
    // An explicit path can be redirected between requests even when its
    // spelling stays the same. The dedicated SDK path omits cwd.
    if err == nil && (request.Cwd != "" || directory != s.current) {
      err = s.enter(directory)
    }
    if err != nil {
      if _, err := fmt.Fprintf(errOut, "ttsc utility transform-serve: %v\n", err); err != nil {
        return fmt.Errorf("write error: %w", err)
      }
      response.Status = 2
    } else {
      restore, err := applyRequestEnvironment(request.Environment)
      if err != nil {
        return err
      }
      response.Status, response.Generation, response.Telemetry = s.transform(request, out, errOut)
      restore()
    }
  }
  if _, err := io.WriteString(errOut, transformServeStderrFrame(request.Nonce)); err != nil {
    return fmt.Errorf("write error: %w", err)
  }
  if err := json.NewEncoder(out).Encode(response); err != nil {
    return fmt.Errorf("write error: %w", err)
  }
  return nil
}

// enter makes directory the process working directory.
func (s *transformServeState) enter(directory string) error {
  if err := os.Chdir(directory); err != nil {
    return fmt.Errorf("cwd: %w", err)
  }
  s.current = directory
  return nil
}

// transform runs `transform` with args: over the project's committed Program
// when the request certifies an edit it can follow, and otherwise over a new
// one that borrows from it and from the shared parse cache. It commits the
// Program and, after success, the answer.
func (s *transformServeState) transform(request transformServeRequest, out, errOut io.Writer) (int, string, *transformServeTelemetry) {
  opts, ok := parseHostOptions("transform", request.Args, out, errOut)
  if !ok {
    return 2, "", nil
  }
  opts.linked, opts.startContentMapper = s.linked, s.startContentMapper
  opts.incrementalDiagnostics = true
  // The generated client carries this manifest once in --plugins-json.
  // Keep it visible to every hook, including those run after loading.
  opts.residentTransform = true
  if s.source == nil {
    defer setLinkedPluginManifest(opts.pluginsJSON)()
  }
  defer setSnapshotPublish(request.PublishSnapshot)()
  project := request.Project
  if project != "" {
    if s.parsedFiles == nil {
      s.parsedFiles = shimcompiler.NewParsedFileCache()
    }
    opts.parsedFiles = s.parsedFiles
  }
  held := s.sessions[project]
  // Linked projects share a process across semantic configs. Compare the
  // effective owner after installing the request environment, using the
  // driver's whitespace rule. An invalid new path must reach the loader (#3256).
  owner := strings.TrimSpace(os.Getenv(driver.SemanticConfigPathEnv))
  next := &transformGeneration{args: request.Args, cwd: s.current, semanticConfig: owner}
  var run *transformRun
  if held != nil && held.semanticConfig == owner {
    run = s.advance(held, request, opts)
  }
  if run != nil {
    next.session = held.session
  } else {
    run = &transformRun{}
    opts.lendFrom = s.committed[project]
  }
  if held != nil {
    // Until a generation succeeds the client keeps held's answer, so the
    // Program's distance from it carries over (see transformGeneration).
    next.id, next.answer = held.id, held.answer
    next.moved = run.moved
    next.drifted = held.id != "" && (run.program == nil || run.telemetry.ProgramLoads != 0)
    if request.Generation != "" && request.Generation == held.id {
      run.base, run.baseID, run.wholeGraph = &held.answer, held.id, request.WholeGraph
    }
  }
  run.next.prints = map[string]printedSource{}
  opts.run = run
  overlay := driver.NewOverlayFS(driver.DefaultFS())
  opts.fs = overlay
  var status int
  var prog *driver.Program
  if s.source == nil {
    status, prog = transformProject(opts)
  } else {
    prog = run.program
    var diagnostics []driver.Diagnostic
    var recovery *driver.TransformGraph
    if prog == nil {
      // As in one-shot api-transform, no native plugin runs here, so there are
      // no OnFailurePluginInputs to answer with.
      var err error
      prog, diagnostics, err = driver.LoadProgram(opts.cwd, opts.tsconfig, driver.LoadProgramOptions{
        ForceNoEmit:            true,
        SemanticConfigPath:     owner,
        SingleThreaded:         opts.singleThreaded,
        Checkers:               opts.checkers,
        TsgoArgs:               opts.tsgoArgs,
        OnFailureInputs:        func(graph *driver.TransformGraph) { recovery = graph },
        FS:                     overlay,
        IncrementalDiagnostics: true,
        LendFrom:               opts.lendFrom,
        ParsedFiles:            opts.parsedFiles,
        CountParses:            true,
        StartContentMapper:     opts.startContentMapper,
      })
      if err != nil {
        fmt.Fprintf(errOut, "ttsc api-transform: %v\n", err)
        return 2, "", &run.telemetry
      }
    }
    status = s.source(prog, diagnostics, opts.cwd, recovery)
  }
  if prog == nil {
    return status, "", &run.telemetry
  }
  run.telemetry.CheckedFiles = prog.CheckedFiles()
  if next.session == nil {
    run.telemetry.ProgramLoads = 1
    run.telemetry.ParsedFiles = prog.ParsedFiles()
    next.session = driver.NewSessionFromProgram(opts.cwd, overlay, prog)
  }
  next.graph = run.nextGraph
  status = reportProgramFinalization(errOut, status, s.commit(project, prog, next))
  run.telemetry.SnapshotWrites = prog.CompilationSnapshotWrites()
  answered := ""
  if status == 0 && s.committed[project] == prog {
    s.serial++
    next.id, next.answer = fmt.Sprintf("%s-%d", s.name(), s.serial), run.next
    next.moved, next.drifted = nil, false
    answered = next.id
  }
  return status, answered, &run.telemetry
}

// name returns the host's random answer prefix.
func (s *transformServeState) name() string {
  if s.host == "" {
    s.host = rand.Text()
  }
  return s.host
}

// setSnapshotPublish applies the request's publication choice for the load
// and restores the previous value. A nil choice leaves the environment alone.
func setSnapshotPublish(publish *bool) func() {
  if publish == nil {
    return func() {}
  }
  const name = "TTSC_COMPILATION_SNAPSHOT_PUBLISH"
  previous, existed := os.LookupEnv(name)
  if *publish {
    _ = os.Setenv(name, "1")
  } else {
    _ = os.Setenv(name, "0")
  }
  return func() {
    if existed {
      _ = os.Setenv(name, previous)
    } else {
      _ = os.Unsetenv(name)
    }
  }
}

// commit retains only a lendable Program. Even then the invocation's snapshot
// and mappers must finish as they do in Close. The caller assigns an answer
// only after both succeed, leaving the last delivered answer on failure.
func (s *transformServeState) commit(project string, prog *driver.Program, next *transformGeneration) error {
  old := s.committed[project]
  if !prog.CanLend() {
    if old == prog {
      return s.release(project)
    }
    if err := prog.Close(); err != nil {
      return err
    }
    return s.release(project)
  }
  err := errors.Join(prog.PublishCompilationSnapshot(), prog.ReleaseContentMappers())
  if old != prog {
    if err != nil {
      return errors.Join(err, prog.Close())
    }
    if err := s.release(project); err != nil {
      return errors.Join(err, prog.Close())
    }
  }
  // An in-place advance has already moved the kept Program. Even on failure
  // keep its distance from the last delivered answer for the next edit.
  if s.committed == nil {
    s.committed = make(map[string]*driver.Program)
  }
  if s.sessions == nil {
    s.sessions = make(map[string]*transformGeneration)
  }
  s.committed[project], s.sessions[project] = prog, next
  return err
}

// release closes the project's committed Program.
func (s *transformServeState) release(project string) error {
  delete(s.sessions, project)
  if prog, ok := s.committed[project]; ok {
    delete(s.committed, project)
    return prog.Close()
  }
  return nil
}

// close releases every committed Program.
func (s *transformServeState) close() error {
  var err error
  for project := range s.committed {
    err = errors.Join(err, s.release(project))
  }
  return err
}

// applyRequestEnvironment sets each variable to its request value, unsetting
// a null one, and returns the function that restores the previous values. A
// variable that cannot be set restores the ones already set and fails.
func applyRequestEnvironment(environment map[string]*string) (func(), error) {
  type previous struct {
    name    string
    value   string
    existed bool
  }
  var saved []previous
  restore := func() {
    for index := len(saved) - 1; index >= 0; index-- {
      entry := saved[index]
      if entry.existed {
        _ = os.Setenv(entry.name, entry.value)
      } else {
        _ = os.Unsetenv(entry.name)
      }
    }
  }
  for name, value := range environment {
    old, existed := os.LookupEnv(name)
    saved = append(saved, previous{name: name, value: old, existed: existed})
    var err error
    if value == nil {
      err = os.Unsetenv(name)
    } else {
      err = os.Setenv(name, *value)
    }
    if err != nil {
      restore()
      return nil, fmt.Errorf("invalid request environment %q: %w", name, err)
    }
  }
  return restore, nil
}
