package utility

import (
  "bufio"
  "bytes"
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "strings"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/diagnosticcompletion"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
)

// checkServeRequest is one analysis watch cycle: the filesystem transitions
// since the previous cycle. Project, plugin and compiler options are fixed by
// the command line the host was started with.
type checkServeRequest struct {
  Invalidate bool     `json:"invalidate,omitempty"`
  Changed    []string `json:"changed,omitempty"`
  External   []string `json:"external,omitempty"`
  // Complete certifies that Changed names every change since the previous
  // request, so a linked check may keep what it learned about other files.
  Complete bool `json:"complete,omitempty"`
  // ProgramFilesHeld says that the client still holds the last file list this
  // host sent, so an equal one need not be sent again (samchon/ttsc#2771).
  ProgramFilesHeld bool `json:"programFilesHeld,omitempty"`
  // Candidates asks, in place of a cycle, whether the last one read these
  // absolute paths otherwise than the disk has them (samchon/ttsc#2881).
  Candidates []string `json:"candidates,omitempty"`
  // Lookups asks, in place of a cycle, where the compiler looks for what the
  // resident Program could not resolve (samchon/ttsc#2895).
  Lookups bool `json:"lookups,omitempty"`
}

// checkServeTelemetry reports how the resident Program served the cycle.
type checkServeTelemetry struct {
  PID            int  `json:"pid"`
  ProgramLoads   int  `json:"programLoads"`
  ProgramUpdates int  `json:"programUpdates"`
  Reused         bool `json:"reused"`
  // IncrementalDiagnostics reports that the resident Program carries per-file
  // semantic diagnostics to its next generation (#2011).
  IncrementalDiagnostics bool `json:"incrementalDiagnostics,omitempty"`
  // CheckedFiles counts the files this cycle's diagnostics type-checked, which
  // are those an edit affects, and those of a whole check a build-serve emit
  // needed.
  CheckedFiles int `json:"checkedFiles"`
}

// checkServeResponse is one cycle's answer, the same shape `@ttsc/lint`'s
// check-serve speaks, so the launcher drives both through one transport.
type checkServeResponse struct {
  Status    int                 `json:"status"`
  Stdout    string              `json:"stdout"`
  Stderr    string              `json:"stderr"`
  Telemetry checkServeTelemetry `json:"telemetry"`

  // AnswersCandidates tells the launcher that it may ask for Candidates.
  AnswersCandidates bool `json:"answersCandidates,omitempty"`
  // Membership answers Candidates: "moved", "same" or "unknown".
  Membership string `json:"membership,omitempty"`

  // AnswersLookups tells the launcher that it may ask for Lookups.
  AnswersLookups bool `json:"answersLookups,omitempty"`
  // Lookups answers Lookups. A host without a resident Program leaves it out.
  Lookups *shimcompiler.UnresolvedLookups `json:"lookups,omitempty"`

  // ProgramFiles names the checked Program's files. Default libraries keep
  // their `bundled:///libs/` names. A complete nonempty list lets the
  // launcher skip its own listing (#1865).
  // An empty array clears the client's list. Only nil omits it (#3512).
  ProgramFiles []string `json:"programFiles,omitzero"`

  // ProgramFilesUnchanged replaces ProgramFiles when the client holds the list
  // and the Program's files are the same in the same order.
  ProgramFilesUnchanged bool `json:"programFilesUnchanged,omitempty"`

  // TypeScriptDiagnosticsReported acknowledges that Stderr holds the loaded
  // Program's complete diagnostic batch (#1869). Absent when loading failed.
  TypeScriptDiagnosticsReported bool `json:"typeScriptDiagnosticsReported,omitempty"`

  // Linked check adapters report the same workspace observations as a
  // standalone check. The launcher uses them for delegation and watching.
  WorkspaceOwner   string            `json:"workspaceOwner,omitempty"`
  WorkspaceConfigs []string          `json:"workspaceConfigs,omitempty"`
  WorkspaceInputs  map[string]string `json:"workspaceInputs,omitempty"`

  // HostInputs names the files the linked plugins reported to have read, and
  // HostInputHashes what each held, null for an absent file. An emitting watch
  // asks for the next build when one changes (samchon/ttsc#2429).
  HostInputs      []string           `json:"hostInputs,omitempty"`
  HostInputHashes map[string]*string `json:"hostInputHashes,omitempty"`
}

// reportHostInputs adds what prog's plugins read. An earlier report of one file
// stands: the launcher compares it with the disk, so a file that moved between
// two reads of one cycle asks for another cycle (samchon/ttsc#2474).
func (r *checkServeResponse) reportHostInputs(prog *driver.Program) {
  r.HostInputs = append(r.HostInputs, prog.PluginHostInputs()...)
  hashes := prog.PluginHostInputHashes()
  if hashes == nil {
    return
  }
  maps.Copy(hashes, r.HostInputHashes)
  r.HostInputHashes = hashes
}

// checkServeState owns at most one resident Program. check-serve never keeps one
// while a linked ProgramPlugin lacks CheckProgram: that hook can only answer by
// mutating the parsed ASTs, so each cycle loads a fresh Program, as one-shot
// check does.
type checkServeState struct {
  // command is check-serve, or build-serve, whose cycles emit.
  command string
  base    hostOptions
  // entries is how many linked plugins the resident Program was loaded with.
  entries int
  session *driver.Session
  // retired is the session apply dropped. The next load that succeeds takes its
  // unchanged files, as tsc's watch builds a new Program after files were added
  // or removed, and then closes it. A load that fails, on a broken config for
  // one, leaves it to the load after the repair (samchon/ttsc#2504).
  retired *driver.Session
  loads   int
  updates int
  // listed is the last file list an answer carried.
  listed []string
}

// RunCheckServe is the linked utility host's resident analysis check for
// `ttsc --noEmit --watch` (#1864). It accepts check's arguments, reads one JSON
// request per line from in and writes one JSON response per request to out
// until in reaches EOF.
//
// Each request answers what `check` answers: the Program's diagnostics, then
// the linked plugins' program-hook outcome, through CheckProgram where a plugin
// implements it. Linked checks also report the workspace inputs that informed
// delegation. When no linked ProgramPlugin lacks CheckProgram the Program
// stays resident and a known changed source is applied incrementally through
// driver.Session; an unknown path, an unreadable change or an invalidation
// loads it again. A request with candidates checks nothing and compares the
// resident Program's texts of those paths, and the lookups that missed them,
// with the disk. A process-wide compilation snapshot is refused at startup
// because it would freeze reads across watch cycles. Startup, read and write
// failures exit with status 2. A mapper shutdown error changes a successful
// cycle to status 3, or a clean exit to status 3 at the end of the stream.
//
// @evidence contracts/common.md#principled-implementation Every request reports the current generation's diagnostics, linked check workspace inputs and hook outcome with check's status policy; residency is limited to Programs whose linked ProgramPlugins all answer through the non-mutating CheckProgram, and unknown or unreadable paths reload rather than guess.
// @evidence contracts/common.md#clear-and-simple-design The loop owns the stream protocol while checkServeState owns the one resident Program and its reload policy.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Incremental updates use the upstream ReuseProgram through driver.Session; hooks that mutate ASTs never see a reused Program.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state the request semantics, the residency limit and the exit statuses.
// @evidence contracts/portability.md#os-neutral-implementation Request paths are made absolute with filepath.Abs and read through the compiler's filesystem, which decodes them as a load does; Program file names pass through as the compiler spells them.
// @evidence contracts/performance.md#efficient-algorithms A resident cycle reads and applies each distinct absolute source path once and checks affected files. A reload constructs the ordered file list in one pass. A held list costs constant work on in-place edits.
// @evidence contracts/performance.md#reuse-equivalent-work Compatible cycles keep one Program and the file list its unchanged structure proves.
// @evidence contracts/performance.md#bound-retention-and-release-resources The state holds at most one Program and its overlay of applied edits, and beside a failing load the dropped one the next load may borrow from; a successful load and stream end close it. Once the host idles for residentmemory.IdlePeriod after its answers, a residentmemory.Releaser returns their garbage to the OS, and a request cancels a release that has not started (#2017); a host that never idles releases between answers once its heap outgrew the last release (#2137); the end of the stream cancels one that waits and does not join one that runs, since exit returns all memory. Request and response buffers are per line, without a byte cap.
func RunCheckServe(in io.Reader, out io.Writer, args []string) int {
  return serveChecks("check-serve", in, out, os.Stderr, args, nil, newAnswerMemory())
}

// newAnswerMemory makes the releaser a resident host keeps for its answers.
func newAnswerMemory() *residentmemory.Releaser {
  return residentmemory.New(nil, residentmemory.IdlePeriod)
}

// serveChecks runs the request loop check-serve and build-serve share. linked is
// hostOptions' linked, and memory releases the garbage of the answers.
func serveChecks(command string, in io.Reader, out, errOut io.Writer, args []string, linked []any, memory *residentmemory.Releaser) (status int) {
  base, ok := parseHostOptions(command, args, io.Discard, errOut)
  if !ok {
    return 2
  }
  base.linked = linked
  if command == "build-serve" && base.noEmit {
    fmt.Fprintln(errOut, "ttsc utility build-serve: --noEmit needs check-serve")
    return 2
  }
  base.noEmit = command == "check-serve"
  state := &checkServeState{command: command, base: base}
  defer func() {
    status = reportProgramFinalization(errOut, status, state.close())
  }()
  // The loop calls BeforeRequest when a request arrives and AfterAnswer once its
  // answer is written (#2017). A return cancels a release that waits for the
  // host to idle. It does not join a running one: exit returns the memory
  // anyway, and the launcher allows a host one second to exit after EOF.
  defer memory.BeforeRequest()
  encoder := json.NewEncoder(out)
  reader := bufio.NewReader(in)
  for {
    raw, readErr := reader.ReadString('\n')
    if line := strings.TrimSpace(raw); line != "" {
      memory.BeforeRequest()
      if err := encoder.Encode(state.handle(line)); err != nil {
        fmt.Fprintf(errOut, "ttsc utility %s: write error: %v\n", command, err)
        return 2
      }
      memory.AfterAnswer()
    }
    if readErr != nil {
      if readErr != io.EOF {
        fmt.Fprintf(errOut, "ttsc utility %s: read error: %v\n", command, readErr)
        return 2
      }
      return 0
    }
  }
}

func (s *checkServeState) close() error {
  var err error
  if s.session != nil {
    err = s.session.Close()
    s.session = nil
  }
  if s.retired != nil {
    err = errors.Join(err, s.retired.Close())
    s.retired = nil
  }
  return err
}

// retire drops the resident Program for a fresh load that may still take its
// unchanged files. Such a load opens its own content mappers.
func (s *checkServeState) retire() error {
  if s.session == nil {
    return nil
  }
  // A load closes the retired session before installing its replacement.
  // A failed release still detaches the mappers, so only lending remains safe.
  s.retired = s.session
  s.session = nil
  return s.retired.Program().ReleaseContentMappers()
}

// reportFinalization appends a shutdown diagnostic to any check diagnostics.
func (r *checkServeResponse) reportFinalization(err error) {
  if err != nil {
    var message strings.Builder
    r.Status = reportProgramFinalization(&message, r.Status, err)
    r.Stderr += message.String()
  }
}

// panicked discards a partially checked session before another request.
func (s *checkServeState) panicked(problem any) checkServeResponse {
  response := checkServeResponse{
    Status: 2,
    Stderr: fmt.Sprintf("ttsc utility %s: request panicked: %v\n", s.command, problem),
  }
  response.reportFinalization(s.close())
  return response
}

// handle answers one request line; a panic drops the resident Program.
func (s *checkServeState) handle(line string) (response checkServeResponse) {
  response = checkServeResponse{Status: 2}
  defer func() {
    if recovered := recover(); recovered != nil {
      response = s.panicked(recovered)
    }
    response.Telemetry.PID = os.Getpid()
    response.Telemetry.ProgramLoads = s.loads
    response.Telemetry.ProgramUpdates = s.updates
  }()
  var req checkServeRequest
  if err := json.Unmarshal([]byte(line), &req); err != nil {
    response.Stderr = fmt.Sprintf("ttsc utility %s: invalid request: %v\n", s.command, err)
    return response
  }
  if len(req.Candidates) != 0 {
    return checkServeResponse{AnswersCandidates: true, Membership: s.membership(req.Candidates)}
  }
  if req.Lookups {
    return checkServeResponse{AnswersLookups: true, Lookups: s.lookups()}
  }
  reused, err := s.apply(req)
  if err != nil {
    response = checkServeResponse{ProgramFiles: []string{}}
    response.reportFinalization(err)
    s.listed = nil
    return response
  }
  response = s.check(reused)
  response.AnswersCandidates, response.AnswersLookups = true, true
  if req.ProgramFilesHeld && len(s.listed) != 0 && (reused || slices.Equal(response.ProgramFiles, s.listed)) {
    response.ProgramFiles, response.ProgramFilesUnchanged = nil, true
  } else if response.ProgramFiles != nil {
    s.listed = response.ProgramFiles
  }
  return response
}

// lookups says where the compiler looks for what the resident Program left
// unresolved, or nothing without a Program.
func (s *checkServeState) lookups() *shimcompiler.UnresolvedLookups {
  if s.session == nil || s.session.Program() == nil || s.session.Program().TSProgram == nil {
    return nil
  }
  found := shimcompiler.UnresolvedLookupsOf(s.session.Program().TSProgram, driver.DefaultFS())
  return &found
}

// membership compares what the resident Program was parsed from with the disk.
// It answers moved when a candidate differs, or when an import that missed the
// candidate finds it by now, and same when neither is so. The emit of a cycle
// resolves over what the Program's own load found, so this holds for its output
// too. A path outside the Program, or no resident Program, is unknown: this host
// cannot say whether another load would have it. So is a config or a manifest
// inside, which decides more than its own text.
func (s *checkServeState) membership(candidates []string) string {
  if s.session == nil {
    return "unknown"
  }
  known, same := s.session.Membership(candidates)
  if !known {
    return "unknown"
  }
  if !same {
    return "moved"
  }
  return "same"
}

// apply moves the resident Program to the request's filesystem state, or drops
// it when only a fresh load can: an invalidation, a change that
// driver.Session.Accepts refuses and that is not an external input outside the
// Program, a change that cannot be read, or a change of something the source
// preamble was made from. Those inputs are compared with the disk only when the
// request leaves a change unnamed, names a possible input or lacks a complete
// preamble proof. Environment reads are checked even on an empty batch.
// The fresh load still takes every file the dropped Program parsed that reads
// the same.
func (s *checkServeState) apply(req checkServeRequest) (bool, error) {
  if req.Invalidate {
    return false, s.retire()
  }
  if s.session == nil {
    return false, nil
  }
  s.session.Program().ReportChanges(req.Changed, req.Complete)
  if len(req.External) != 0 {
    s.session.Program().InvalidateLinkedDiagnostics()
  }
  // Linked checks above receive the reported spellings. For disk reads, a
  // repeated absolute path supplies one text to the entire batch (#3275).
  type pathState uint8
  const (
    external pathState = iota + 1
    visited
  )
  paths := map[string]pathState{}
  for _, location := range req.External {
    if resolved, err := filepath.Abs(location); err == nil {
      paths[resolved] = external
    }
  }
  // Every file is read before the first one is applied, so a file that cannot be
  // read leaves the resident generation untouched for the reload. The compiler's
  // filesystem decodes the text as a load does (samchon/ttsc#2221).
  disk := driver.DefaultFS()
  members := make([]string, 0, len(req.Changed))
  suspect := !req.Complete || s.session.Program().PreambleReads("")
  for _, location := range req.Changed {
    resolved, err := filepath.Abs(location)
    if err != nil {
      return false, s.retire()
    }
    previous := paths[resolved]
    if previous == visited {
      continue
    }
    if len(req.Changed) > 1 {
      paths[resolved] = visited
    }
    if previous == external && !s.session.Contains(resolved) {
      suspect = true
      continue
    }
    suspect = suspect || s.session.Program().PreambleReads(resolved)
    members = append(members, resolved)
  }
  if !s.session.Accepts(members...) {
    return false, s.retire()
  }
  edits := make([]driver.SessionEdit, len(members))
  for index, member := range members {
    content, ok := disk.ReadFile(shimtspath.RootedFilePathFromAbsolute(member))
    if !ok {
      return false, s.retire()
    }
    edits[index] = driver.SessionEdit{Path: member, Content: content}
  }
  // An update in place keeps the preamble the Program was loaded with.
  if suspect && !s.session.Program().PreambleIsCurrent() {
    return false, s.retire()
  }
  // A load here is the session reconstructing the Program, not a reuse.
  updates, loads := s.session.ApplyAll(edits)
  s.updates += updates
  s.loads += loads
  return loads == 0, nil
}

// check reports the current Program as one-shot check does, loading it first
// when no resident Program survived apply.
func (s *checkServeState) check(reused bool) (response checkServeResponse) {
  var stdout, stderr bytes.Buffer
  opts := s.base
  // A resident Program re-checks only what upstream marks affected (#2011).
  opts.incrementalDiagnostics = true
  emits := s.command == "build-serve"
  opts.checkLinkedPluginsOnly, opts.readOnly = !emits, emits
  opts.stdout = &stdout
  opts.stderr = &stderr
  opts.diagnosticReport = diagnosticcompletion.Request{}
  var prog *driver.Program
  var diags []driver.Diagnostic
  if s.session == nil {
    overlay := driver.NewOverlayFS(driver.DefaultFS())
    opts.fs = overlay
    if s.retired != nil {
      opts.lendFrom = s.retired.Program()
    }
    // The repair of a file a plugin read must ask for the next cycle, also when
    // that file is why no Program exists (samchon/ttsc#2836).
    var reports driver.PluginInputReports
    opts.failurePluginInputs = func(reported driver.PluginInputReports) { reports = reported }
    loaded, entries, loadDiags, ok := loadUtilityProgramWithDiagnostics(opts)
    if !ok || loaded == nil {
      driver.WritePrettyDiagnostics(&stderr, loadDiags, opts.cwd)
      return checkServeResponse{
        Status: 2, Stdout: stdout.String(), Stderr: stderr.String(),
        HostInputs: reports.HostInputs, HostInputHashes: reports.HostInputHashes,
      }
    }
    if err := s.close(); err != nil {
      response.reportFinalization(errors.Join(err, loaded.Close()))
      return response
    }
    s.loads++
    reused = false
    prog = loaded
    s.entries = len(entries)
    diags = loadDiags
    if emits || !loaded.HasMutatingLinkedCheckPlugins() {
      s.session = driver.NewSessionFromProgram(opts.cwd, overlay, loaded)
    } else {
      defer func() {
        if recovered := recover(); recovered != nil {
          response = s.panicked(recovered)
        }
        response.reportFinalization(loaded.Close())
      }()
    }
  } else {
    prog = s.session.Program()
    diags = prog.Diagnostics()
  }
  // In-place updates preserve membership and order. A client without a
  // copy still receives these names, even when we did not rebuild (#3234).
  files := s.listed
  if !reused || len(files) == 0 {
    files = programFileNames(prog)
  }
  response = checkServeResponse{ProgramFiles: files, TypeScriptDiagnosticsReported: true}
  response.Telemetry.Reused = reused
  response.Telemetry.CheckedFiles = prog.CheckedFiles()
  if emits {
    // The preamble hooks ran for the kept Program, the others for each emit.
    response.reportHostInputs(prog)
    response.Status = s.emit(opts, prog, diags, &response)
  } else {
    response.Status = reportAnalysisCheck(opts, prog, diags)
    response.reportHostInputs(prog)
  }
  response.WorkspaceOwner, response.WorkspaceConfigs, response.WorkspaceInputs = prog.LinkedWorkspaceChecks()
  // Read after the plugins ran: a hook that applies linked plugins withdraws
  // the Program from the incremental path for every later generation.
  response.Telemetry.IncrementalDiagnostics = s.session != nil && prog.IncrementalDiagnostics()
  response.Stdout = stdout.String()
  response.Stderr = stderr.String()
  return response
}

// programFileNames lists a Program's files as the compiler names them.
func programFileNames(prog *driver.Program) []string {
  if prog == nil || prog.TSProgram == nil {
    return nil
  }
  files := prog.TSProgram.SourceFiles()
  names := make([]string, 0, len(files))
  for _, file := range files {
    if file != nil {
      names = append(names, string(file.FileName()))
    }
  }
  return names
}
