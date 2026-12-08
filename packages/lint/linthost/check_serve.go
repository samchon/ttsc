package linthost

import (
  "bufio"
  "bytes"
  "encoding/json"
  "fmt"
  "io"
  "os"
  "path/filepath"
  "strings"

  shimdw "github.com/microsoft/typescript-go/shim/diagnosticwriter"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
)

// answerMemoryReleaser releases the answers' garbage once the host idles
// (#2017); the loop calls BeforeRequest when a request arrives and
// AfterAnswer once its answer is written.
type answerMemoryReleaser interface {
  AfterAnswer()
  BeforeRequest()
}

// newAnswerMemoryReleaser returns the loop's releaser; a test observes when
// the loop calls it.
var newAnswerMemoryReleaser = func() answerMemoryReleaser {
  return residentmemory.New(nil, residentmemory.IdlePeriod)
}

// serveCheckRequest is one check-watch cycle. Base compiler, project, plugin,
// and threading options are fixed in RunCheckServe's argv; only filesystem
// state transitions travel over the resident line protocol.
type serveCheckRequest struct {
  Invalidate bool     `json:"invalidate,omitempty"`
  Changed    []string `json:"changed,omitempty"`
  External   []string `json:"external,omitempty"`
}

// serveCheckTelemetry makes residency observable without benchmark-only hooks.
// The launcher exposes it only through the ordinary diagnostics flag.
type serveCheckTelemetry struct {
  PID            int  `json:"pid"`
  ProgramLoads   int  `json:"programLoads"`
  ProgramUpdates int  `json:"programUpdates"`
  Reused         bool `json:"reused"`
}

type serveCheckResponse struct {
  Status    int                 `json:"status"`
  Stdout    string              `json:"stdout"`
  Stderr    string              `json:"stderr"`
  Telemetry serveCheckTelemetry `json:"telemetry"`
  // ProgramFiles names every file of the resident Program after this request,
  // as `--listFilesOnly` would print them, so the watch topology needs no
  // compiler run of its own to learn the project's membership (#1865).
  ProgramFiles []string `json:"programFiles,omitempty"`
  // WorkspaceOwner and WorkspaceConfigs name the invoking package's config and
  // each sibling workspace project this request delegated, as a one-shot check
  // records them in its observations. Requires --workspace-projects.
  WorkspaceOwner   string   `json:"workspaceOwner,omitempty"`
  WorkspaceConfigs []string `json:"workspaceConfigs,omitempty"`
  // WorkspaceInputs maps each path workspace ownership consulted to its
  // observation, so the launcher can watch what could move a delegation.
  WorkspaceInputs map[string]string `json:"workspaceInputs,omitempty"`
  // TypeScriptDiagnosticsReported acknowledges that Stderr holds the loaded
  // Program's complete TypeScript diagnostic batch. Absent on load, config and
  // panic failures, where the launcher still runs its recovery check.
  TypeScriptDiagnosticsReported bool `json:"typeScriptDiagnosticsReported,omitempty"`
}

// residentCheckState owns the one warm Program, validated rule/engine memo and
// bounded per-file AST lint cache in a check-serve process. Project cycles,
// diagnostics writers, and output buffers remain request-scoped so no rule or
// reporter state leaks between watch cycles.
type residentCheckState struct {
  program          *program
  // retired is the Program apply dropped. The next load takes its unchanged
  // files, as tsc's watch builds a new Program after files were added or
  // removed, and then closes it; the per-file lint cache keyed by those files
  // stays with them.
  retired          *program
  programLoads     int
  programUpdates   int
  rules            residentRuleCache
  engine           *Engine
  engineGeneration uint64
  engineSerial     bool
  engineCwd        string
  engineBuilds     int
  fileCache        residentFileLintCache
}

func (s *residentCheckState) close() {
  if s.program != nil {
    s.program.close()
    s.program = nil
  }
  s.closeRetired()
  s.fileCache.clear()
}

// retire drops the resident Program for a fresh load that may still take its
// unchanged files.
func (s *residentCheckState) retire() {
  if s.program == nil {
    return
  }
  s.closeRetired()
  s.retired = s.program
  s.program = nil
}

func (s *residentCheckState) closeRetired() {
  if s.retired != nil {
    s.retired.close()
    s.retired = nil
  }
}

func (s *residentCheckState) resetEngine() {
  s.engine = nil
  s.engineGeneration = 0
  s.fileCache.clear()
}

func (s *residentCheckState) acquireEngine(opts *subcommandOpts) (*Engine, error) {
  rules, generation, err := s.rules.acquire(opts.pluginsJSON, opts.cwd, opts.tsconfig)
  if err != nil {
    s.resetEngine()
    return nil, err
  }
  if s.engine != nil &&
    generation != 0 &&
    s.engineGeneration == generation &&
    s.engineSerial == opts.singleThreaded &&
    s.engineCwd == opts.cwd {
    s.engine.resetUnknownDirectives()
    return s.engine, nil
  }
  engine := NewEngineWithResolver(rules)
  if err := engine.ConfigError(); err != nil {
    s.resetEngine()
    return nil, err
  }
  engine.SetSerial(opts.singleThreaded)
  engine.SetCurrentDirectory(opts.cwd)
  s.engineBuilds++
  if generation != 0 {
    s.engine = engine
    s.engineGeneration = generation
    s.engineSerial = opts.singleThreaded
    s.engineCwd = opts.cwd
  } else {
    s.resetEngine()
  }
  return engine, nil
}

// apply translates a compatible filesystem transition into incremental Program
// updates. An unknown non-external path changes the selected compiler topology
// and therefore drops the Program; a declared data input never does. Repeated
// notifications for one source share the first update in the request.
func (s *residentCheckState) apply(req serveCheckRequest) bool {
  if req.Invalidate {
    s.retire()
    return false
  }
  if s.program == nil {
    return false
  }
  if len(req.Changed) == 0 {
    return true
  }
  external := make(map[string]struct{}, len(req.External))
  for _, location := range req.External {
    if resolved, ok := residentCheckPath(location); ok {
      external[canonicalProjectPath("", realProjectPath(resolved))] = struct{}{}
    }
  }
  paths := make([]string, 0, len(req.Changed))
  for _, location := range req.Changed {
    resolved, ok := residentCheckPath(location)
    if !ok {
      s.retire()
      return false
    }
    paths = append(paths, resolved)
  }
  updates, loads, ok := s.program.applyChangedSources(paths, external)
  if !ok {
    s.retire()
    return false
  }
  s.programUpdates += updates
  // A full reconstruction is a real parse boundary: count it as a load and do
  // not advertise the cycle as reused.
  s.programLoads += loads
  return loads == 0
}

func residentCheckPath(location string) (string, bool) {
  if strings.HasPrefix(strings.ToLower(location), "file:") {
    resolved, err := filePathFromURI(location)
    return resolved, err == nil
  }
  if strings.TrimSpace(location) == "" {
    return "", false
  }
  resolved, err := filepath.Abs(location)
  return resolved, err == nil
}

// RunCheckServe runs the check-stage watch daemon. It accepts the same base
// arguments as `check`, reads one JSON request per line, and emits one response
// per request until stdin closes.
//
// One invocation owns one warm Program and drops its reference on exit or incompatible
// changes. Requests are served serially; callers supply nonnil streams. Exit
// status 2 reports startup, input or response-write failure, while request
// failures appear in each response.
//
// @evidence contracts/common.md#principled-implementation The line protocol separates fixed compiler options from filesystem transitions, resets rule state per cycle and rebuilds when an unknown non-external path changes program topology.
// @evidence contracts/common.md#clear-and-simple-design The loop owns protocol lifetime and one state object owns the warm Program, validated rule/engine memo and bounded per-file AST cache. Project cycles and output buffers remain request-scoped; the Program can retain its latest project-cycle memo until update, the next diagnostic run or close.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Supported incremental compiler updates implement compatible edits and a real program reload handles topology changes instead of layered retries over stale source.
// @evidence contracts/common.md#meaningful-documentation Native prose states serial stream ownership, Program release and exit-versus-response failures; tags are separated.
// @evidence contracts/portability.md#os-neutral-implementation Filesystem inputs use native filepath and shared file-URI conversion, with physical canonical identities for external dependencies; no shell command or guessed platform separator implements watch transitions.
// @evidence contracts/performance.md#efficient-algorithms Each request parses its line bytes and normalizes external and changed paths. Source membership uses the compiler's path index. Aliases share one compiler update per source, in first occurrence order. Unknown paths may need a physical path lookup. Unchanged reused source files skip pure built-in AST walks and directive parsing via exact SourceFile pointer caching while type-aware, external-state, contributor and project rules still evaluate current state. Temporary request storage grows with path lists, line bytes and diagnostic bytes.
// @evidence contracts/performance.md#reuse-equivalent-work One warm Program serves the fixed-option session when the caller reports compatible transitions. Explicit invalidation and unknown non-external paths drop it; known paths use the supported UpdateProgram result and checker refresh, and a newly required missing checker forces reload. Config loading reuses its dependency-validated resolver and compiled Engine while recorded config state and auto-discovery topology hold; pure built-in AST findings and inline directives are reused per unchanged *ast.SourceFile pointer under the same Engine and cwd. Cleared project-cycle memos and unknown-directive sets avoid leaking prior request state; omitted changes or incorrectly declared external paths are not independently discovered by this protocol.
// @evidence contracts/performance.md#bound-retention-and-release-resources The state holds at most one current Program reference, one validated rule/engine memo and a per-file AST cache pruned to the live Program's SourceFiles after each cycle, not a bound on source/checker bytes. Invalidation, incompatible transition, recovered request panic and loop exit close the Program's standalone checker and clear the file cache, whereas a config load error resets both the rule and engine memos (while an engine config error resets the engine memo and retains the validated rule resolver until the config changes or the session exits) and clears the file cache while keeping any loaded Program warm until invalidation, reload, or exit; compiler-owned backing becomes reclaimable when otherwise unreferenced. The current Program can keep the latest project-cycle memo until an update, successful diagnostic setup or close. Request buffers and encoded responses are temporary, and once the host idles for residentmemory.IdlePeriod after its answers, a residentmemory.Releaser returns their garbage to the OS, and a request cancels a release that has not started (#2017), not joined on exit since exit returns all memory, while delegated config caches retain their own process/disk history without eviction here. There is no input-line/response byte cap or caller cancellation deadline; blocked streams or user evaluators can keep the synchronous session alive.
func RunCheckServe(in io.Reader, out io.Writer, args []string) int {
  return runCheckServeWithIO(in, out, os.Stderr, args)
}

func runCheckServeWithIO(in io.Reader, out, errOut io.Writer, args []string) int {
  if in == nil {
    in = strings.NewReader("")
  }
  if out == nil {
    out = io.Discard
  }
  if errOut == nil {
    errOut = io.Discard
  }
  var startup bytes.Buffer
  base, err := parseSubcommandFlagsWithIO(
    "check-serve",
    args,
    io.Discard,
    &startup,
  )
  if err != nil {
    fmt.Fprintln(errOut, err)
    return 2
  }
  base.noEmit = true
  state := &residentCheckState{}
  defer state.close()
  // A running release is not joined on return: exit returns the memory
  // anyway, and the launcher allows a host one second to exit after EOF.
  memory := newAnswerMemoryReleaser()

  encoder := json.NewEncoder(out)
  reader := bufio.NewReader(in)
  for {
    raw, readErr := reader.ReadString('\n')
    if line := strings.TrimSpace(raw); line != "" {
      memory.BeforeRequest()
      if err := handleServeCheckLine(line, base, state, encoder); err != nil {
        fmt.Fprintf(errOut, "@ttsc/lint check-serve: write error: %v\n", err)
        return 2
      }
      memory.AfterAnswer()
    }
    if readErr != nil {
      if readErr != io.EOF {
        fmt.Fprintf(errOut, "@ttsc/lint check-serve: read error: %v\n", readErr)
        return 2
      }
      return 0
    }
  }
}

func handleServeCheckLine(
  line string,
  base *subcommandOpts,
  state *residentCheckState,
  encoder *json.Encoder,
) (writeErr error) {
  response := serveCheckResponse{Status: 2}
  defer func() {
    if recovered := recover(); recovered != nil {
      state.close()
      response.Stderr = fmt.Sprintf(
        "@ttsc/lint check-serve: request panicked: %v\n",
        recovered,
      )
    }
    response.Telemetry = serveCheckTelemetry{
      PID:            os.Getpid(),
      ProgramLoads:   state.programLoads,
      ProgramUpdates: state.programUpdates,
      Reused:         response.Telemetry.Reused,
    }
    writeErr = encoder.Encode(response)
  }()

  var req serveCheckRequest
  if err := json.Unmarshal([]byte(line), &req); err != nil {
    response.Stderr = fmt.Sprintf(
      "@ttsc/lint check-serve: invalid request: %v\n",
      err,
    )
    return
  }
  response = state.run(base, state.apply(req))
  return
}

func (s *residentCheckState) run(
  base *subcommandOpts,
  reused bool,
) serveCheckResponse {
  var stdout bytes.Buffer
  var stderr bytes.Buffer
  opts := *base
  opts.stdout = &stdout
  opts.stderr = &stderr
  opts.noEmit = true
  // Ownership is decided afresh per request: the workspace manifests and
  // package boundaries it reads are not Program inputs, so an earlier
  // request's delegation says nothing about this one, failed or not.
  if s.program != nil {
    s.program.workspaceOwner, s.program.workspaceConfigs, s.program.workspaceInputs = "", nil, nil
  }

  engine, err := s.acquireEngine(&opts)
  if err != nil {
    fmt.Fprintln(&stderr, err)
    return s.response(2, stdout, stderr, false)
  }

  if s.program == nil || (engine.needsStandalone && s.program.checker == nil) {
    if s.program != nil {
      s.retire()
      reused = false
    }
    retired := s.retired
    prog, parseDiags, err := loadProgram(
      opts.cwd,
      opts.tsconfig,
      loadProgramOptions{
        forceNoEmit:        true,
        semanticConfigPath: opts.semanticConfigPath,
        needsRuleChecker:   engine.needsStandalone,
        singleThreaded:     opts.singleThreaded,
        checkers:           opts.checkers,
        tsgoArgs:           opts.tsgoArgs,
        tsgoArgsCwd:        opts.tsgoArgsCwd,
        projectIdentity:    opts.projectIdentity,
        lendFrom:           retired,
      },
    )
    if err == nil && len(parseDiags) == 0 && prog != nil && retired != nil {
      // The lent files keep their per-file diagnostics, as a generation that
      // an update moves forward keeps them.
      prog.incremental = retired.incremental
    }
    s.closeRetired()
    if err != nil || len(parseDiags) > 0 || prog == nil {
      // The cached findings name files no Program holds any more.
      s.fileCache.clear()
    }
    if err != nil {
      fmt.Fprintf(&stderr, "@ttsc/lint: %v\n", err)
      return s.response(2, stdout, stderr, false)
    }
    if len(parseDiags) > 0 {
      shimdw.FormatASTDiagnosticsWithColorAndContext(
        &stderr,
        parseDiags,
        opts.cwd,
      )
      if prog != nil {
        prog.close()
      }
      return s.response(2, stdout, stderr, false)
    }
    if prog == nil {
      fmt.Fprintln(&stderr, "@ttsc/lint: Program load returned nil")
      return s.response(2, stdout, stderr, false)
    }
    prog.retainIncremental = true
    s.program = prog
    s.programLoads++
  } else {
    // The previous request's ProjectRule memo belongs to its Engine.
    s.program.projectCycle = nil
  }

  var workspace *workspaceProjects
  var consulted *consultedWorkspaceInputs
  if opts.workspaceProjects {
    consulted = newConsultedWorkspaceInputs(nil)
    workspace = discoverWorkspaceProjects(s.program.identity.LogicalConfigPath, consulted)
  }
  s.fileCache.prepare(engine, opts.cwd)
  s.program.fileCache = &s.fileCache
  astDiags, lintDiags, timing, err := collectScopedDiagnostics(
    s.program,
    engine,
    workspace,
  )
  s.program.fileCache = nil
  s.fileCache.prune(s.program.tsProgram.SourceFiles())
  s.program.workspaceInputs = consulted.snapshot()
  if err != nil {
    fmt.Fprintln(&stderr, err)
    return s.response(2, stdout, stderr, reused)
  }
  printLintDiagnosticsTiming(&stdout, opts.diagnostics, timing)
  if opts.diagnostics {
    fmt.Fprintf(
      &stdout,
      "@ttsc/lint resident check: pid=%d programLoads=%d programUpdates=%d reused=%t\n",
      os.Getpid(),
      s.programLoads,
      s.programUpdates,
      reused,
    )
  }
  warnUnknownRules(&stderr, engine.UnknownRules())
  status := 0
  if count := shimdw.FormatMixedDiagnostics(
    &stderr,
    astDiags,
    lintDiags,
    opts.cwd,
  ); count > 0 {
    status = 2
  }
  response := s.response(status, stdout, stderr, reused)
  // The loaded Program's complete TypeScript batch is in this reply, so a
  // failing status needs no independent recovery check (#1869).
  response.TypeScriptDiagnosticsReported = true
  return response
}

func (s *residentCheckState) response(
  status int,
  stdout bytes.Buffer,
  stderr bytes.Buffer,
  reused bool,
) serveCheckResponse {
  return serveCheckResponse{
    Status: status,
    Stdout: stdout.String(),
    Stderr: stderr.String(),
    Telemetry: serveCheckTelemetry{
      PID:            os.Getpid(),
      ProgramLoads:   s.programLoads,
      ProgramUpdates: s.programUpdates,
      Reused:         reused,
    },
    ProgramFiles:     s.programFiles(),
    WorkspaceOwner:   s.workspaceOwner(),
    WorkspaceConfigs: s.workspaceConfigs(),
    WorkspaceInputs:  s.workspaceInputs(),
  }
}

func (s *residentCheckState) workspaceOwner() string {
  if s.program == nil {
    return ""
  }
  return s.program.workspaceOwner
}

func (s *residentCheckState) workspaceConfigs() []string {
  if s.program == nil {
    return nil
  }
  return s.program.workspaceConfigs
}

func (s *residentCheckState) workspaceInputs() map[string]string {
  if s.program == nil {
    return nil
  }
  return s.program.workspaceInputs
}

// programFiles lists the resident Program's files, or nil when no Program is
// loaded. A failed load reports nothing, so the caller lists them itself.
func (s *residentCheckState) programFiles() []string {
  if s.program == nil || s.program.tsProgram == nil {
    return nil
  }
  // Default libraries keep their `bundled:///libs/` names; the launcher maps
  // them to the selected compiler's own files.
  files := s.program.tsProgram.SourceFiles()
  names := make([]string, 0, len(files))
  for _, file := range files {
    if file != nil {
      names = append(names, string(file.FileName()))
    }
  }
  return names
}
