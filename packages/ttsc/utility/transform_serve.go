package utility

import (
  "bufio"
  "bytes"
  "encoding/json"
  "fmt"
  "io"
  "os"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentcwd"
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
  // the host's own environment, null for unset. The launcher sends only the
  // ones it allocates per invocation: the temporary directories and the
  // compilation-snapshot document.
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

  // Generation is the identifier the client still holds. Empty, or a value
  // that is not the host's committed generation, loads the project fresh
  // (samchon/ttsc#2162, samchon/ttsc#2164).
  Generation string `json:"generation,omitempty"`

  // Changed, External, Invalidate and Complete are the filesystem transitions
  // since Generation. They apply only when Generation matches and Complete is
  // set. Without them the host loads fresh, as a one-shot transform does.
  Invalidate bool     `json:"invalidate,omitempty"`
  Changed    []string `json:"changed,omitempty"`
  External   []string `json:"external,omitempty"`
  Complete   bool     `json:"complete,omitempty"`

  // PublishSnapshot, when false, keeps the compilation snapshot in memory and
  // does not write it. Absent publishes, as a one-shot stage does
  // (samchon/ttsc#2165).
  PublishSnapshot *bool `json:"publishSnapshot,omitempty"`
}

// transformServeTelemetry counts the work of one resident generation.
type transformServeTelemetry struct {
  ProgramLoads       int  `json:"programLoads"`
  ProgramUpdates     int  `json:"programUpdates"`
  SourceReads        int  `json:"sourceReads"`
  ResolutionReplays  int  `json:"resolutionReplays"`
  Prints             int  `json:"prints"`
  SnapshotWrites     int  `json:"snapshotWrites"`
  CheckedFiles       int  `json:"checkedFiles"`
  ParsedFiles        int  `json:"parsedFiles"`
}

// transformServeResponse is a generation's answer on standard output. Stdout is
// the envelope text the `transform` command writes; anything a plugin wrote to
// standard output itself precedes this line, as it precedes the envelope of a
// one-shot run. The generation's standard error ends with the line
// transformServeStderrFrame names.
type transformServeResponse struct {
  Nonce      string                  `json:"ttscTransformServe"`
  Status     int                     `json:"status"`
  Stdout     string                  `json:"stdout"`
  Generation string                  `json:"generation,omitempty"`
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
// standard error. The envelope goes to out inside a transformServeResponse
// line; standard error is written to errOut as the run would write it,
// followed by the request's frame line. The request's environment is the
// process environment while it runs, so plugins and the processes they start
// see the invocation's temporary directory, and is restored afterwards.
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
// @evidence contracts/performance.md#efficient-algorithms A lendable request parses only files whose text changed and checks only files upstream marks affected, then prints every source as the one-shot command does; a mutating project costs a one-shot run without the process start.
// @evidence contracts/performance.md#reuse-equivalent-work Compatible immutable projections can share a checked Program after the driver verifies compiler inputs. Other loads retain parsed-file and diagnostic lending under the driver's and upstream's proofs.
// @evidence contracts/performance.md#bound-retention-and-release-resources At most one Program per project, with its checker lease and incremental state, is kept between requests, and none for a project whose plugins mutate ASTs; the launcher names projects to release, which bounds the count. Each request's snapshot document is published and its content mappers stop before its answer, a project's replaced Program is closed when the next commits, and EOF closes the rest. The parse cache holds files weakly, so it keeps none alive.
func RunTransformServe(in io.Reader, out, errOut io.Writer, args []string) int {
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
    committed: make(map[string]*driver.Program),
    directory: directory,
    current:   directory,
  }
  defer state.close()
  encoder := json.NewEncoder(out)
  // ReadString imposes no line-length limit; a cap would be an arbitrary
  // ceiling at which the resident host dies.
  reader := bufio.NewReader(in)
  for {
    raw, err := reader.ReadString('\n')
    if line := strings.TrimSpace(raw); line != "" {
      var request transformServeRequest
      if decodeErr := json.Unmarshal([]byte(line), &request); decodeErr != nil || request.Nonce == "" {
        fmt.Fprintf(errOut, "ttsc utility transform-serve: invalid request: %q\n", line)
        return 2
      }
      if answerErr := state.answer(request, encoder, errOut); answerErr != nil {
        fmt.Fprintf(errOut, "ttsc utility transform-serve: %v\n", answerErr)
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

// transformServeState holds the Programs the next requests borrow from.
type transformServeState struct {
  // committed is each project's last generation's Program, kept only when it
  // can lend.
  committed map[string]*driver.Program
  // sessions move a certified generation forward without a new load.
  sessions map[string]*transformGeneration
  // parsedFiles is allocated when the first explicit project loads.
  parsedFiles *shimcompiler.ParsedFileCache
  // directory is the working directory the host started in; current is the
  // one it is in.
  directory string
  current   string
  // serial numbers generations. A mismatch with the client forces a full load.
  serial int
}

// answer runs one generation under the request's environment and writes its
// frame and response.
func (s *transformServeState) answer(request transformServeRequest, encoder *json.Encoder, errOut io.Writer) error {
  for _, project := range request.Release {
    s.release(project)
  }
  status, envelope, generation, telemetry := 0, "", "", (*transformServeTelemetry)(nil)
  if request.Args != nil {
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
      status = 2
    } else {
      restore, err := applyRequestEnvironment(request.Environment)
      if err != nil {
        return err
      }
      status, envelope, generation, telemetry = s.transform(request, errOut)
      restore()
    }
  }
  if _, err := io.WriteString(errOut, transformServeStderrFrame(request.Nonce)); err != nil {
    return fmt.Errorf("write error: %w", err)
  }
  if err := encoder.Encode(transformServeResponse{Nonce: request.Nonce, Status: status, Stdout: envelope, Generation: generation, Telemetry: telemetry}); err != nil {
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

// transform runs `transform` with args, borrowing from the project's committed
// Program and the shared parse cache, and commits the Program it loads.
func (s *transformServeState) transform(request transformServeRequest, errOut io.Writer) (int, string, string, *transformServeTelemetry) {
  var envelope bytes.Buffer
  opts, ok := parseHostOptions("transform", request.Args, &envelope, errOut)
  if !ok {
    return 2, envelope.String(), "", nil
  }
  opts.incrementalDiagnostics = true
  // The generated client carries this manifest once in --plugins-json.
  // Keep it visible to every hook, including those run after loading.
  opts.residentTransform = true
  defer setLinkedPluginManifest(opts.pluginsJSON)()
  project := request.Project
  if project != "" {
    if s.parsedFiles == nil {
      s.parsedFiles = shimcompiler.NewParsedFileCache()
    }
    opts.parsedFiles = s.parsedFiles
  }
  telemetry := &transformServeTelemetry{}
  opts.prints = &telemetry.Prints
  opts.resolutionReplays = &telemetry.ResolutionReplays
  opts.nextPrints = map[string]printedSource{}
  var remembered *driver.TransformGraph
  opts.rememberGraph = func(graph *driver.TransformGraph) { remembered = graph }
  if opts.fs == nil {
    opts.overlay = driver.NewOverlayFS(driver.DefaultFS())
    opts.fs = opts.overlay
  }
  restorePublish := setSnapshotPublish(request.PublishSnapshot)
  defer restorePublish()
  generation := s.sessions[project]
  if generation != nil {
    opts.keptPrints = generation.prints
    opts.previousGraph = generation.graph
  }
  advanced := false
  if generation != nil && request.Generation != "" && request.Generation == generation.id && request.Complete && !request.Invalidate {
    advanced = s.advance(generation, request, &opts, telemetry)
  }
  if !advanced {
    opts.lendFrom = s.committed[project]
    opts.resolutionSources = nil
    opts.envelopeDelta = false
  } else {
    opts.envelopeDelta = request.Generation != ""
  }
  status, prog := transformProject(opts)
  if prog != nil {
    if !advanced {
      telemetry.ProgramLoads++
      telemetry.ParsedFiles = parsedFileCount(generation, prog)
      telemetry.CheckedFiles = prog.CheckedFiles()
    } else {
      telemetry.CheckedFiles = prog.CheckedFiles()
      telemetry.ParsedFiles = parsedFileCount(generation, prog)
    }
    // The invocation ends with this answer and its coordinator removes the
    // document. A publication failure is not part of the answer, as a one-shot
    // run discards the same failure from Close.
    _ = prog.PublishCompilationSnapshot()
    telemetry.SnapshotWrites = snapshotWrites(prog)
    s.commit(project, prog, opts.nextPrints, opts, remembered)
  }
  id := ""
  if kept := s.sessions[project]; kept != nil {
    id = kept.id
  }
  return status, envelope.String(), id, telemetry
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

// commit makes prog the Program the project's next request borrows from, or
// closes it when no load would. A generation that loaded no Program keeps the
// last one, whose files are still lent only where their text is unchanged. A
// kept Program's content mappers stop before the answer, as a one-shot run's
// Close stops them before it exits: the next load opens its own.
func (s *transformServeState) commit(project string, prog *driver.Program, prints map[string]printedSource, opts hostOptions, graph *driver.TransformGraph) {
  previous := s.sessions[project]
  if old := s.committed[project]; old != nil && old != prog {
    _ = old.Close()
  }
  delete(s.committed, project)
  if s.sessions != nil {
    delete(s.sessions, project)
  }
  if prog.CanLend() {
    _ = prog.ReleaseContentMappers()
    if s.committed == nil {
      s.committed = make(map[string]*driver.Program)
    }
    s.committed[project] = prog
    if s.sessions == nil {
      s.sessions = map[string]*transformGeneration{}
    }
    s.serial++
    overlay := opts.overlay
    if overlay == nil && previous != nil {
      overlay = previous.overlay
    }
    var session *driver.Session
    if overlay != nil {
      session = driver.NewSessionFromProgram(opts.cwd, overlay, prog)
    }
    parsed := map[*shimast.SourceFile]struct{}{}
    if prog.TSProgram != nil {
      for _, file := range prog.TSProgram.SourceFiles() {
        parsed[file] = struct{}{}
      }
    }
    if previous != nil && previous.session != nil && previous.session.Program() == prog {
      session = previous.session
      if overlay == nil {
        overlay = previous.overlay
      }
    }
    s.sessions[project] = &transformGeneration{
      id:      fmt.Sprintf("g%d", s.serial),
      session: session,
      overlay: overlay,
      prints:  prints,
      parsed:  parsed,
      graph:   graph,
    }
    return
  }
  _ = prog.Close()
}

// release closes the project's committed Program.
func (s *transformServeState) release(project string) {
  if s.sessions != nil {
    delete(s.sessions, project)
  }
  if prog, ok := s.committed[project]; ok {
    _ = prog.Close()
    delete(s.committed, project)
  }
}

// close releases every committed Program.
func (s *transformServeState) close() {
  for project := range s.committed {
    s.release(project)
  }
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
