package linthost

import (
  "bufio"
  "bytes"
  "encoding/binary"
  "encoding/json"
  "fmt"
  "io"
  "os"
  "path/filepath"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimdw "github.com/microsoft/typescript-go/shim/diagnosticwriter"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentcwd"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
)

// serveCheckRequest is one check-watch cycle of one project. A project's
// compiler, plugin and threading options are fixed by its argv: RunCheckServe's
// own for a request without Project, and Project otherwise. Only filesystem
// state transitions travel with each cycle.
type serveCheckRequest struct {
  // Project is the `check` argv, without its subcommand, of the project this
  // request checks. Each distinct argv names one project with its own
  // resident state. An absent or empty vector names the startup project.
  Project []string `json:"project,omitempty"`
  // Release drops the project's resident state instead of checking it.
  Release    bool     `json:"release,omitempty"`
  Invalidate bool     `json:"invalidate,omitempty"`
  Changed    []string `json:"changed,omitempty"`
  External   []string `json:"external,omitempty"`
  // Complete certifies that Changed names every change since the previous
  // request of this project. Without it the host probes again whatever the
  // Program does not hold, such as the manifests that decide ownership.
  Complete bool `json:"complete,omitempty"`
  // Candidates asks, in place of a check, whether these absolute paths outside
  // the Program could move its membership. The reply carries only Membership.
  Candidates []string `json:"candidates,omitempty"`
  // Lookups asks, in place of a check, where the compiler looks for what the
  // Program could not resolve (samchon/ttsc#2895).
  Lookups bool `json:"lookups,omitempty"`
  // ProgramFilesHeld says that the client still holds the last file list this
  // host sent for the project, so an equal one need not be sent again
  // (samchon/ttsc#2771).
  ProgramFilesHeld bool `json:"programFilesHeld,omitempty"`
}

// serveCheckTelemetry makes residency observable without benchmark-only hooks.
// The launcher exposes it only through the ordinary diagnostics flag.
type serveCheckTelemetry struct {
  PID            int  `json:"pid"`
  ProgramLoads   int  `json:"programLoads"`
  ProgramUpdates int  `json:"programUpdates"`
  Reused         bool `json:"reused"`
  // CheckedFiles counts the files this cycle type-checked; an edit costs the
  // files it affects, not the project.
  CheckedFiles int `json:"checkedFiles"`
}

type serveCheckResponse struct {
  // Membership answers Candidates: `moved`, `same`, or `unknown` while no
  // Program is loaded.
  Membership string `json:"membership,omitempty"`
  // AnswersLookups tells the launcher that it may ask for Lookups.
  AnswersLookups bool `json:"answersLookups,omitempty"`
  // Lookups answers Lookups. A host without a loaded Program leaves it out.
  Lookups   *shimcompiler.UnresolvedLookups `json:"lookups,omitempty"`
  Status    int                             `json:"status"`
  Stdout    string                          `json:"stdout"`
  Stderr    string                          `json:"stderr"`
  Telemetry serveCheckTelemetry             `json:"telemetry"`
  // ProgramFiles names every file of the resident Program after this request,
  // in the order of `--listFilesOnly`. A complete nonempty list lets the
  // launcher skip its own listing (#1865).
  // An empty array clears the client's list. Only nil omits it (#3512).
  ProgramFiles []string `json:"programFiles,omitzero"`
  // ProgramFilesUnchanged replaces ProgramFiles when the client holds the list
  // and the Program's files are the same in the same order.
  ProgramFilesUnchanged bool `json:"programFilesUnchanged,omitempty"`
  // WorkspaceOwner and WorkspaceConfigs name the invoking package's config and
  // each sibling workspace project this request delegated, as a one-shot check
  // records them in its observations. Requires --workspace-projects.
  WorkspaceOwner   string   `json:"workspaceOwner,omitempty"`
  WorkspaceConfigs []string `json:"workspaceConfigs,omitempty"`
  // WorkspaceInputs maps each path workspace ownership consulted to its
  // observation, so the launcher can watch what could move a delegation.
  WorkspaceInputs map[string]string `json:"workspaceInputs,omitempty"`
  // TypeScriptDiagnosticsReported acknowledges that Stderr holds the loaded
  // Program's complete TypeScript diagnostic batch. Absent on a failure before
  // that batch, where the launcher still runs its recovery check.
  TypeScriptDiagnosticsReported bool `json:"typeScriptDiagnosticsReported,omitempty"`
}

// residentCheckState owns one project's warm Program, validated rule/engine
// memo and bounded per-file AST lint cache in a check-serve process. Project
// cycles, diagnostics writers, and output buffers remain request-scoped so no
// rule or reporter state leaks between watch cycles.
type residentCheckState struct {
  LoadedProgramCheckState
  program *program
  retired *retiredCheckProgram
  // parsedFiles is the parse cache of the process, shared with every other
  // project it serves. A state made without one makes its own on first load,
  // so a reload still takes the files of its dropped Program.
  parsedFiles    *shimcompiler.ParsedFileCache
  programLoads   int
  programUpdates int
  // listed is the last file list an answer carried.
  listed []string
}

// retiredCheckProgram lends the weak parse cache strong references to the
// current files until the replacement load finishes. Only its diagnostics
// transfer to the new generation. Neither needs an open mapper (#3219).
type retiredCheckProgram struct {
  files       []*shimast.SourceFile
  incremental shimcompiler.ResidentDiagnostics
}

func (s *residentCheckState) close() {
  s.discovery = nil
  s.ownership.clear()
  if s.program != nil {
    s.program.close()
    s.program = nil
  }
  s.retired = nil
  s.listed = nil
  s.clearResidentLintState()
}

// retire drops the resident Program for a fresh load that may still take its
// unchanged files.
func (s *residentCheckState) retire() {
  if s.program == nil {
    return
  }
  s.retired = &retiredCheckProgram{
    files:       s.program.tsProgram.SourceFiles(),
    incremental: s.program.incremental,
  }
  s.program.close()
  s.program = nil
}

// rest gives up the checkers of the resident Program, which hold every type the
// last check resolved. Its files, resolutions, diagnostics and lint results
// stay, so the next cycle answers as it would have. Only a declaration that no
// check compared yet and a type-aware rule over an unchanged Program need new
// checkers then. A Program that the compiler does not reuse keeps its pool.
func (s *residentCheckState) rest() {
  if s.program == nil {
    return
  }
  // The memo of the last cycle can reach the standalone checker.
  s.program.projectCycle, s.program.checker = nil, nil
  checked := s.program.tsProgram
  rested := s.program.incremental.Rest(checked)
  s.program.tsProgram = rested
  if s.program.diagnosticsOf == checked {
    s.program.diagnosticsOf = rested
  }
  s.graph.follow(checked, rested)
}

// files returns the parse cache the state's Programs load over, making a
// state-local one when the process supplied none.
func (s *residentCheckState) files() *shimcompiler.ParsedFileCache {
  if s.parsedFiles == nil {
    s.parsedFiles = shimcompiler.NewParsedFileCache()
  }
  return s.parsedFiles
}

func (s *LoadedProgramCheckState) resetEngine() {
  s.engine = nil
  s.engineGeneration = 0
  s.fileCache.clear()
  s.projectResults.clear()
}

// The engine belongs to a rule policy. The resolver belongs to the current
// load, whose dependencies can change while the policy stays equal (#3463).
func (s *LoadedProgramCheckState) acquireEngine(opts *subcommandOpts) (*Engine, RuleResolver, error) {
  rules, generation, err := s.rules.acquire(opts.pluginsJSON, opts.cwd, opts.tsconfig)
  if err != nil {
    s.resetEngine()
    return nil, nil, err
  }
  if s.engine != nil &&
    generation != 0 &&
    s.engineGeneration == generation &&
    s.engineSerial == opts.singleThreaded &&
    s.engineCwd == opts.cwd {
    s.engine.resetUnknownDirectives()
    return s.engine, rules, nil
  }
  engine := NewEngineWithResolver(rules)
  if err := engine.ConfigError(); err != nil {
    s.resetEngine()
    return nil, nil, err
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
  return engine, rules, nil
}

// apply translates a compatible filesystem transition into incremental Program
// updates. An unknown non-external path changes the selected compiler topology
// and therefore drops the Program; a declared data input never does. Repeated
// notifications for one source share the first update in the request.
func (s *residentCheckState) apply(req serveCheckRequest) bool {
  s.followChanges(req.Complete, req.Changed)
  if req.Invalidate {
    s.retire()
    return false
  }
  if s.program == nil {
    return false
  }
  if !req.Complete {
    s.program.followPhysicalPaths(false, nil)
  }
  if len(req.Changed) == 0 {
    return true
  }
  paths, ok := changedPaths(req.Changed)
  if !ok {
    s.retire()
    return false
  }
  updates, loads, ok := s.program.applyChangedSources(paths, externalPaths(req.External))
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

// changedPaths returns the paths that a resident request reports as changed. It
// reports false when one of them cannot be read: any file can have changed
// then, so the caller has to load its Program again.
func changedPaths(locations []string) ([]string, bool) {
  paths := make([]string, 0, len(locations))
  for _, location := range locations {
    path, ok := residentCheckPath(location)
    if !ok {
      return nil, false
    }
    paths = append(paths, path)
  }
  return paths, true
}

// externalPaths returns the physical identities of the changed paths that a
// request declares to be no source. One that cannot be read exempts nothing.
func externalPaths(locations []string) map[string]struct{} {
  external := make(map[string]struct{}, len(locations))
  for _, location := range locations {
    if path, ok := residentCheckPath(location); ok {
      external[canonicalProjectPath("", pathidentity.Location(path))] = struct{}{}
    }
  }
  return external
}

// residentCheckPath reads a path that a client names by a file URI or by the
// path itself.
func residentCheckPath(location string) (string, bool) {
  if strings.HasPrefix(strings.ToLower(location), "file:") {
    resolved, err := pathidentity.FromURI(location)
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
// A request without a project checks the project of args. A request whose
// project names another `check` argv checks that project, so one process
// serves every project a watch reaches with the same executable and
// environment. Each project keeps its own warm Program and drops its reference
// on release, exit or incompatible changes, and the Programs of all projects
// share one parse cache, so a file several projects read is parsed and bound
// once. Only the project of the latest cycle keeps the checkers of its check
// (#3640). Requests are served serially in the working directory of their
// project, the directory a process started for that project alone would run
// in. Callers supply nonnil streams. Exit status 2 reports startup, input or
// response-write failure, while request failures appear in each response.
//
// @evidence contracts/common.md#principled-implementation The line protocol separates each project's fixed compiler options from filesystem transitions, resets rule state per cycle and rebuilds when an unknown non-external path changes program topology. A project request runs in its project's working directory under the process environment, which the launcher shares only among projects with an identical environment, so it answers what a process of its own answers.
// @evidence contracts/common.md#clear-and-simple-design The loop owns protocol lifetime and checkServeProjects owns one state per project and the shared parse cache; each state owns its warm Program, validated rule/engine memo and bounded per-file AST cache. Project cycles and output buffers remain request-scoped; a Program can retain its latest project-cycle memo until update, the next diagnostic run or close.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Supported incremental compiler updates implement compatible edits and a real program reload handles topology changes instead of layered retries over stale source. Shared files are proven by their text, not by the project that parsed them.
// @evidence contracts/common.md#meaningful-documentation Native prose states the project selection, shared parsing, per-project working directory, serial stream ownership, Program release and exit-versus-response failures; tags are separated.
// @evidence contracts/portability.md#os-neutral-implementation Filesystem inputs use native filepath and shared file-URI conversion, with physical canonical identities for external dependencies; the working directory changes through os.Chdir to each project's native cwd; no shell command or guessed platform separator implements watch transitions.
// @evidence contracts/performance.md#efficient-algorithms Each request parses its line bytes, frames each argument once with its byte length in one key buffer and normalizes external and changed paths; a project's argv is parsed once, when its first request arrives. Source membership uses the compiler's path index. Aliases share one compiler update per source, in first occurrence order. Unknown paths may need a physical path lookup. Unchanged reused source files skip pure-AST walks and directive parsing via exact SourceFile pointer caching, and unaffected files outside the reverse-reference closure also skip type-scoped rule walks while external-state, uncacheable contributor and project rules still evaluate current state. Reached sibling workspace packages lint in-process on the same Program and reuse whole-sibling results when unaffected. In-place updates preserve file order and skip listing and comparing names. A reconstruction visits every file. Temporary request storage grows with path lists, line bytes and diagnostic bytes.
// @evidence contracts/performance.md#reuse-equivalent-work The last ordered list serves compatible edits even when a client loses its copy (#3260). One warm Program serves each project while the caller reports compatible transitions. Explicit invalidation and unknown non-external paths drop it; known paths use the supported UpdateProgram result, and the first rule of a generation that needs the standalone checker builds it. Every load and update takes the files any Program of the process parsed from the same text under the same parse options. Config loading reuses its dependency-validated resolver and compiled Engine while recorded config state and auto-discovery topology hold; pure-AST findings and inline directives are reused per unchanged *ast.SourceFile pointer under the same Engine and cwd, and type-scoped findings are reused whenever no global-scope, module-augmentation, ambient-module or transitive dependency changed. A source whose physical path moved, or whose config directory did, keeps neither. Cleared project-cycle memos and unknown-directive sets avoid leaking prior request state; omitted changes or incorrectly declared external paths are not independently discovered by this protocol.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each project's state holds at most one current Program reference, one validated consumer rule/engine memo, a per-file cache and dependency graph pruned to the live Program's SourceFiles after each cycle, and per-sibling caches pruned to currently reached workspace packages, not a bound on source/checker bytes; the number of projects is the caller's, and a release request closes one. Each project retains the last reported list of file names until replacement or close. Retirement closes the standalone checker and mapper hosts immediately. The next load borrows the files and incremental diagnostics until construction finishes or config validation fails. A project gives up its checkers before another one is checked, so the types of finished checks belong to one project however many the process serves. A compatible Program stays warm across a lint config error. That error clears the engine and file cache, retaining only a successfully validated rule resolver. A recovered panic or loop exit closes the Program and releases its loan. The parse cache refers to files weakly. The current Program can keep the latest project-cycle memo until an update, successful diagnostic setup or close. Request buffers and encoded responses are temporary, and once the host idles for residentmemory.IdlePeriod after its answers, a residentmemory.Releaser returns their garbage to the OS, and a request cancels a release that has not started (#2017); a host that never idles releases between answers once its heap outgrew the last release (#2137), not joined on exit since exit returns all memory, while delegated config caches retain their own process/disk history without eviction here. There is no input-line/response byte cap or caller cancellation deadline; blocked streams or user evaluators can keep the synchronous session alive.
func RunCheckServe(in io.Reader, out io.Writer, args []string) int {
  return theProcess.runCheckServeWithIO(in, out, os.Stderr, args)
}

func (p *lintProcess) runCheckServeWithIO(in io.Reader, out, errOut io.Writer, args []string) int {
  return p.serveCheckRequests(in, out, errOut, args, residentmemory.New(nil, residentmemory.IdlePeriod))
}

// serveCheckRequests answers the cycles of in until it ends. The loop tells
// memory when a request arrives and once its answer is written (#2017).
//
// The end of in cancels a release that has not started. A running one is not
// joined: exit returns the memory anyway, and the launcher allows a host one
// second to exit after EOF.
func (p *lintProcess) serveCheckRequests(in io.Reader, out, errOut io.Writer, args []string, memory *residentmemory.Releaser) int {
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
  base.process = p
  base.noEmit = true
  directory, err := os.Getwd()
  if err != nil {
    fmt.Fprintf(errOut, "@ttsc/lint check-serve: cwd: %v\n", err)
    return 2
  }
  projects := newCheckServeProjects(base, directory)
  defer projects.close()
  defer memory.BeforeRequest()

  encoder := json.NewEncoder(out)
  reader := bufio.NewReader(in)
  for {
    raw, readErr := reader.ReadString('\n')
    if line := strings.TrimSpace(raw); line != "" {
      memory.BeforeRequest()
      if err := projects.handle(line, encoder); err != nil {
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

// checkServeProjects is the resident state of every project one check-serve
// process serves, keyed by the argv that names it, and the parse cache all
// their Programs share. The project of the process argv has the empty key.
type checkServeProjects struct {
  base *subcommandOpts
  // directory is the working directory the process started in, which is the
  // base project's.
  directory   string
  current     string
  projects    map[string]*checkServeProject
  parsedFiles *shimcompiler.ParsedFileCache
  discovery   pnpmDiscovery
  // checked is the project of the latest cycle, the only one that may hold
  // the checkers of a finished check.
  checked *checkServeProject
}

// checkServeProject is one project's options, working directory and state.
type checkServeProject struct {
  opts      *subcommandOpts
  directory string
  state     *residentCheckState
}

func newCheckServeProjects(base *subcommandOpts, directory string) *checkServeProjects {
  return &checkServeProjects{
    base:        base,
    directory:   directory,
    current:     directory,
    projects:    make(map[string]*checkServeProject),
    parsedFiles: shimcompiler.NewParsedFileCache(),
  }
}

func (s *checkServeProjects) close() {
  s.discovery.clear()
  s.checked = nil
  for key, project := range s.projects {
    project.state.close()
    delete(s.projects, key)
  }
}

// turnTo has the project of the previous cycle rest before project is checked.
// Each project of a workspace would otherwise keep the types of its last check
// until its own next edit, however many projects the process serves (#3640).
func (s *checkServeProjects) turnTo(project *checkServeProject) {
  if s.checked != nil && s.checked != project {
    s.checked.state.rest()
  }
  s.checked = project
}

// checkServeProjectKey keeps argument boundaries even for empty strings and
// embedded NULs in the JSON request. Only a vector with no arguments names
// the startup project. Lookup and release use the same framing.
func checkServeProjectKey(args []string) string {
  var length [8]byte
  size := len(args) * len(length)
  for _, arg := range args {
    size += len(arg)
  }
  var key strings.Builder
  key.Grow(size)
  for _, arg := range args {
    binary.LittleEndian.PutUint64(length[:], uint64(len(arg)))
    key.Write(length[:])
    key.WriteString(arg)
  }
  return key.String()
}

// project returns the project args names, creating its state on first use.
// Relative --cwd uses the startup directory as its base even after that
// directory disappears.
func (s *checkServeProjects) project(args []string) (*checkServeProject, error) {
  key := checkServeProjectKey(args)
  if project, ok := s.projects[key]; ok {
    return project, nil
  }
  opts, directory := s.base, s.directory
  if len(args) != 0 {
    parsed, err := parseSubcommandFlagsWithDirectory("check-serve", args, io.Discard, io.Discard, s.resolveDirectory)
    if err != nil {
      return nil, err
    }
    parsed.process = s.base.process
    parsed.noEmit = true
    opts, directory = parsed, parsed.cwd
  }
  project := &checkServeProject{
    opts:      opts,
    directory: directory,
    state:     &residentCheckState{parsedFiles: s.parsedFiles, LoadedProgramCheckState: LoadedProgramCheckState{discovery: &s.discovery}},
  }
  s.projects[key] = project
  return project, nil
}

// resolveDirectory anchors a request the same way as process argv. Absolute
// and ordinary relative paths need no filesystem access to the startup cwd.
func (s *checkServeProjects) resolveDirectory(override string) (string, error) {
  if filepath.IsAbs(override) {
    return resolveCwd(override)
  }
  directory, err := residentcwd.Resolve(s.directory, override, func() error { return s.enter(s.directory) })
  if err != nil {
    return "", err
  }
  return filepath.Clean(directory), nil
}

// enter makes directory the process working directory, as a process started
// for its project alone would have it.
func (s *checkServeProjects) enter(directory string) error {
  if err := os.Chdir(directory); err != nil {
    return err
  }
  s.current = directory
  return nil
}

func (s *checkServeProjects) handle(line string, encoder *json.Encoder) (writeErr error) {
  response := serveCheckResponse{Status: 2}
  var state *residentCheckState
  defer func() {
    if recovered := recover(); recovered != nil {
      if state != nil {
        state.close()
      }
      response.Stderr = fmt.Sprintf(
        "@ttsc/lint check-serve: request panicked: %v\n",
        recovered,
      )
    }
    response.Telemetry.PID = os.Getpid()
    if state != nil {
      response.Telemetry.ProgramLoads = state.programLoads
      response.Telemetry.ProgramUpdates = state.programUpdates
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
  if req.Release {
    key := checkServeProjectKey(req.Project)
    if project, ok := s.projects[key]; ok {
      project.state.close()
      delete(s.projects, key)
      if s.checked == project {
        s.checked = nil
      }
      if len(s.projects) == 0 {
        s.discovery.clear()
      }
    }
    response = serveCheckResponse{}
    return
  }
  project, err := s.project(req.Project)
  if err != nil {
    response.Stderr = fmt.Sprintf(
      "@ttsc/lint check-serve: invalid project: %v\n",
      err,
    )
    return
  }
  state = project.state
  // An explicit project can re-enter a path whose target changed while a
  // different lease or an earlier generation used that spelling.
  if len(req.Project) != 0 || project.directory != s.current {
    if err := s.enter(project.directory); err != nil {
      if len(req.Candidates) == 0 && !req.Lookups {
        // The client reports each change once, and nothing took this report.
        // The Program it was meant for must not answer again.
        state.apply(serveCheckRequest{Invalidate: true})
      }
      response.Stderr = fmt.Sprintf(
        "@ttsc/lint check-serve: cwd: %v\n",
        err,
      )
      return
    }
  }
  if len(req.Candidates) != 0 {
    response = serveCheckResponse{Membership: state.membershipAnswer(req.Candidates)}
    return
  }
  if req.Lookups {
    response = serveCheckResponse{AnswersLookups: true, Lookups: state.lookups()}
    return
  }
  s.turnTo(project)
  response = state.cycle(project.opts, req)
  return
}

// cycle checks the project after req's changes. It leaves out a file list the
// client says it holds.
func (s *residentCheckState) cycle(opts *subcommandOpts, req serveCheckRequest) serveCheckResponse {
  reused := s.apply(req)
  response := s.run(opts, reused)
  response.AnswersLookups = true
  // An in-place update preserves membership and order even if lint config
  // validation fails. A client without a copy can take the last list (#3260).
  files := s.listed
  if !reused || len(files) == 0 {
    files = s.programFiles()
  }
  if req.ProgramFilesHeld && len(s.listed) != 0 && (reused || slices.Equal(files, s.listed)) {
    response.ProgramFilesUnchanged = true
  } else if files != nil {
    response.ProgramFiles, s.listed = files, files
  }
  return response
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
  // An earlier request's delegation says nothing about this one, failed or
  // not: ownership reads workspace manifests and package boundaries, which are
  // no Program inputs. Only its index can stand, see workspaceOwnership.
  if s.program != nil {
    s.program.workspaceOwner, s.program.workspaceConfigs, s.program.workspaceInputs = "", nil, nil
    s.program.workspaceUnknownRules = nil
  }

  engine, _, err := s.acquireEngine(&opts)
  if err != nil {
    if s.retired != nil {
      // The load that would have borrowed these files cannot start.
      s.retired = nil
      s.clearResidentLintState()
    } else if s.importTargets != nil {
      // Engine validation dropped the consumer cache before a cycle began.
      s.importTargets.finishStandalone()
    }
    fmt.Fprintln(&stderr, err)
    return s.response(2, stdout, stderr, false)
  }

  if s.program == nil {
    prog, parseDiags, err := loadProgram(
      opts.cwd,
      opts.tsconfig,
      loadProgramOptions{
        forceNoEmit:        true,
        semanticConfigPath: opts.semanticConfigPath,
        singleThreaded:     opts.singleThreaded,
        checkers:           opts.checkers,
        tsgoArgs:           opts.tsgoArgs,
        tsgoArgsCwd:        opts.tsgoArgsCwd,
        projectIdentity:    opts.projectIdentity,
        parsedFiles:        s.files(),
        recordLookups:      true,
        process:            opts.process,
      },
    )
    retired := s.retired
    s.retired = nil
    if prog == nil {
      // The cached findings name files no Program holds any more.
      s.clearResidentLintState()
      if err != nil {
        fmt.Fprintf(&stderr, "@ttsc/lint: %v\n", err)
      } else {
        shimdw.FormatASTDiagnosticsWithColorAndContext(&stderr, parseDiags, opts.cwd)
      }
      return s.response(2, stdout, stderr, false)
    }
    if retired != nil {
      // The lent files keep their per-file diagnostics, as a generation that
      // an update moves forward keeps them.
      prog.incremental = retired.incremental
    }
    prog.retainIncremental = true
    s.program = prog
    s.programLoads++
  } else {
    // The previous request's ProjectRule memo belongs to its Engine.
    s.program.projectCycle = nil
    s.program.identity.LifecycleID = nextLifecycleID()
  }

  s.prepareLintCycle(s.program, engine, s.program.incremental.MovedDeclarations)
  astDiags, lintDiags, timing, err := collectScopedDiagnostics(
    s.program,
    engine,
    opts.workspaceProjects,
    nil,
  )
  unknown := s.program.unknownRules(engine)
  s.finishLintCycle(s.program)
  if err != nil {
    // Only lint failed, as on a sibling package's broken configuration. The
    // TypeScript batch is complete, so this reply needs no recovery check.
    fmt.Fprintln(&stderr, err)
    shimdw.FormatMixedDiagnostics(&stderr, astDiags, nil, opts.cwd)
    return s.checkedResponse(2, stdout, stderr, reused)
  }
  printLintDiagnosticsTiming(&stdout, opts.diagnostics, timing)
  if opts.diagnostics {
    fmt.Fprintf(
      &stdout,
      "@ttsc/lint resident check: pid=%d programLoads=%d programUpdates=%d reused=%t checkedFiles=%d\n",
      os.Getpid(),
      s.programLoads,
      s.programUpdates,
      reused,
      s.program.checkedFiles,
    )
  }
  warnUnknownRules(&stderr, unknown)
  status := 0
  if count := shimdw.FormatMixedDiagnostics(
    &stderr,
    astDiags,
    lintDiags,
    opts.cwd,
  ); count > 0 {
    status = 2
  }
  return s.checkedResponse(status, stdout, stderr, reused)
}

// checkedResponse acknowledges the complete TypeScript batch, even when lint
// failed (#1869). Only that batch can report work for this request. An earlier
// failure may leave a warm Program with the previous batch's count (#3279).
func (s *residentCheckState) checkedResponse(status int, stdout, stderr bytes.Buffer, reused bool) serveCheckResponse {
  response := s.response(status, stdout, stderr, reused)
  response.TypeScriptDiagnosticsReported = true
  response.Telemetry.CheckedFiles = s.program.checkedFiles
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
    WorkspaceOwner:   s.workspaceOwner(),
    WorkspaceConfigs: s.workspaceConfigs(),
    WorkspaceInputs:  s.workspaceInputs(),
  }
}

// lookups says where the compiler looks for what the resident Program left
// unresolved, or nothing without a Program.
func (s *residentCheckState) lookups() *shimcompiler.UnresolvedLookups {
  if s.program == nil {
    return nil
  }
  found := shimcompiler.UnresolvedLookupsOf(s.program.tsProgram, s.program.compilerHostFS())
  return &found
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
