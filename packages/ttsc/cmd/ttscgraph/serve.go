package main

import (
  "bufio"
  "bytes"
  "crypto/sha256"
  "encoding/json"
  "errors"
  "flag"
  "fmt"
  "io"
  "maps"
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "sort"
  "strings"
  "time"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimtsoptions "github.com/microsoft/typescript-go/shim/tsoptions"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/globalinputs"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// serveProtocolVersion is the version of the newline-delimited serve envelope.
// It moves when a field is added, removed, or given a new meaning.
//
// Every response carries it, rather than a handshake establishing it once. The
// binary and the npm package version independently — @ttsc/graph resolves
// whichever ttscgraph the target project installed — so a mismatched pair is
// reachable, and a per-response version lets the client fail fast on the first
// frame it reads without spending a round-trip to learn the version it is about
// to be told anyway. It also keeps the protocol stateless: a response is
// self-describing even when read from a log.
const serveProtocolVersion = 1

// The serveMode* constants are the computation modes Snapshot can report, plus the error mode
// the transport adds. A consumer branches on these to report honestly what the
// producer did rather than inferring it from a generation counter.
const (
  // serveModeInitial is the first snapshot of a session.
  serveModeInitial = "initial"
  // serveModeReload is a full program reload: the build universe moved.
  serveModeReload = "reload"
  // serveModeUnchanged is no change since the last snapshot; no dump rides it.
  serveModeUnchanged = "unchanged"
  // serveModeIncremental is edits applied onto the reused resident program.
  serveModeIncremental = "incremental"
  // serveModeRebuild is edits applied but graph projection requires a complete
  // rebuild, either because the program could not be reused or because a
  // declaration-file boundary has no authored source shard of its own.
  serveModeRebuild = "rebuild"
  // serveModeError is a request that produced no snapshot. It is a transport
  // mode, not a computation mode: it exists so mode is never absent, because a
  // field that disappears on the error path cannot be relied on.
  serveModeError = "error"
)

// fullSnapshotCapabilities is what a snapshot from a resident compiler session
// proves. Both commands that own a real Program declare every one of them; the
// constant exists so the envelope's claim and the dump's claim cannot drift
// apart.
var fullSnapshotCapabilities = []string{
  graph.CapabilityUniverse,
  graph.CapabilitySourceDigests,
  graph.CapabilityDiskDigests,
  graph.CapabilityDiagnostics,
  graph.CapabilityDocTags,
}

// serveCapabilities is what this server can prove before a session exists —
// the frame a client reads when the project could not even be loaded. Once a
// session exists its own capabilities answer, because those depend on what a
// plugin published and this list cannot know it.
var serveCapabilities = fullSnapshotCapabilities

// capabilities is what THIS session proves, which is the shared list plus the
// artifact claim when it was handed a published set, also an empty one.
//
// The claim has to be conditional for the same reason it is on the dump command:
// a project that publishes no artifacts and a session that was never handed any
// are the same absent nodes, and only the claim separates them.
func (s *graphSession) capabilities() []string {
  if s.artifacts == nil {
    return fullSnapshotCapabilities
  }
  return append(
    append([]string{}, fullSnapshotCapabilities...),
    graph.CapabilityArtifactNodes,
  )
}

// provenance is this session's published origin for one generation.
func (s *graphSession) provenance(texts map[string]string) graph.Provenance {
  built := graph.NewProvenance(
    s.producer,
    s.capabilities(),
    s.configDigests,
    s.roots,
    texts,
    s.diskDigests,
  )
  built.ArtifactProducer = s.artifactProducer()
  return built
}

// artifactProducer names the second producer behind this session's artifact
// nodes, and is nil when no set was handed to it.
func (s *graphSession) artifactProducer() *graph.Producer {
  if s.artifacts == nil {
    return nil
  }
  return &graph.Producer{Tool: "@ttsc/lint graph-nodes"}
}

type serveRequest struct {
  ID int `json:"id"`

  // GraphSnapshotVersion opts into the incremental shard protocol. Omitted
  // requests retain the full-dump response for existing @ttsc/graph clients.
  GraphSnapshotVersion int `json:"graphSnapshotVersion,omitempty"`

  // Compact asks for a shard transaction without what its receiver derives from
  // the generation it holds: the manifest, and a universe equal to the base's.
  // Both grow with the project and neither with the edit, so such a transaction
  // names its generation by newServeGraphSnapshot's compact form instead of a
  // digest over them. A client that does not name the field receives them.
  Compact bool `json:"compact,omitempty"`

  // Artifacts is the path to the set a plugin published for this request, which
  // the client re-derives when the documents or lint configuration behind it
  // moved. It rides every request rather than only the changed ones: the client
  // is the only side that can see those inputs, and the server is the only side
  // that knows what it last applied, so the honest exchange is the client
  // stating what it currently has and the server comparing it with its own.
  //
  // Three states, which is why it is a pointer. Absent is a client with no
  // opinion — one predating this field, or one driving a session through the
  // startup flag — and the set already applied stands. Empty is a client
  // stating it now has none, which withdraws that set: a project whose
  // publisher was removed must stop being answered with its artifacts, and
  // without a way to say so it would be answered with them until the editor
  // restarted. A path is the set to apply.
  Artifacts *string `json:"artifacts,omitempty"`
}

type serveResponse struct {
  // Dump carries a changed full projection for the legacy request protocol.
  Dump *graph.Dump `json:"dump,omitempty"`

  // Snapshot carries a changed shard transaction for the opted-in protocol.
  Snapshot *serveGraphSnapshot `json:"snapshot,omitempty"`

  // Error is set when the request produced no snapshot; Mode is then
  // serveModeError.
  Error string `json:"error,omitempty"`

  // ID addresses the response to the matching outstanding client request.
  ID int `json:"id"`

  // ProtocolVersion is serveProtocolVersion on every response, including error
  // responses: a client that cannot parse the rest still learns why.
  ProtocolVersion int `json:"protocolVersion"`

  // Mode is always present: it is the one field that distinguishes a reuse
  // from a full rebuild, so it must not vanish on any path.
  Mode string `json:"mode"`

  // Capabilities describe this session even when no changed dump is attached.
  Capabilities []string `json:"capabilities"`

  // Changed is false for reuse and failure; neither publishes a new graph.
  Changed bool `json:"changed"`
}

const graphPhaseTraceEnvironment = "SAMCHON_GRAPH_TTSC_PHASE_TRACE"

// newServeResponse stamps the fields every response owes the client, so no exit
// from the serve loop can forget one.
func newServeResponse(id int) serveResponse {
  return serveResponse{
    ID:              id,
    ProtocolVersion: serveProtocolVersion,
    Capabilities:    serveCapabilities,
  }
}

// errorResponse is a response that carries no snapshot.
func errorResponse(id int, message string) serveResponse {
  response := newServeResponse(id)
  response.Mode = serveModeError
  response.Error = message
  return response
}

type graphSession struct {
  cwd      string
  tsconfig string

  // artifacts is the set a plugin published: a second producer's facts about
  // documents this Program never read. Refreshing it is therefore not a refresh
  // of the graph — editing a Markdown heading moves the artifact and not one
  // compiler fact — so the two invalidations stay separate questions, and this
  // one is answered by adoptArtifacts rather than by the build universe.
  artifacts []graph.Artifact

  // artifactsDigest is the content of the set currently applied. Content, and
  // not the path or its modification time: the client overwrites one file per
  // session, so the path never moves for a given session, and a
  // republish triggered by a document whose headings did not actually change
  // writes the same bytes and must therefore avoid decoding and projection.
  artifactsDigest [sha256.Size]byte

  // compiler is nil in a session that gave a stored answer, until something
  // changes. configs names the projects whose folders a request lists. They are
  // the ones the states below were captured from, since a changed config file
  // reloads. A request therefore parses none of them again (samchon/ttsc#3581).
  compiler     *driver.Session
  configs      []*shimtsoptions.ParsedCommandLine
  loadOptions  driver.LoadProgramOptions
  configHashes map[string][sha256.Size]byte
  auxStates    map[string]diskState
  sourceHashes map[string][sha256.Size]byte
  rootFiles    []string

  // diskDigests is the published disk evidence for the current generation, kept
  // beside sourceHashes because the two answer different questions: one decides
  // whether to invalidate, the other is what the snapshot tells a consumer.
  diskDigests map[string]string

  // configDigests and roots are the build-universe fingerprint for the current
  // generation, captured from the same parse that produced configHashes and
  // rootFiles so the published evidence and the invalidation state can never
  // describe different loads.
  configDigests []graph.FileDigest

  roots                   []graph.RootFile
  initialized             bool
  disk                    *diskWitness
  ignored                 ignoredMembership
  producer                graph.Producer
  graphStore              *serveGraphStore
  requestProtocol         int
  requestProtocolSelected bool

  // pending remembers work the next request owes regardless of what the build
  // universe says: a generation whose state was captured but whose selected
  // projection failed, or an artifact set or ignore membership replaced after
  // the graph carrying the previous one was built. Until it is discharged, an
  // otherwise unchanged request retries the recorded invalidation instead of
  // falsely confirming the older client graph.
  pending *graphChange

  // unrecorded reports that the resident Program holds an edit the states
  // above do not describe, because recording it failed. Comparing the disk or
  // a declaration shape with such a Program compares the edit with itself, so
  // the next request reloads.
  unrecorded bool

  // mapping is what was known of the content mappers' inputs before the
  // compiler work whose state is captured next.
  mapping mappingBasis

  // restored is the stored answer the first request gets.
  restored *storedAnswer

  // published is the change behind the last published generation.
  published *graphChange
}

func newGraphSession(cwd, tsconfig string) (*graphSession, error) {
  return newGraphSessionWithArtifacts(cwd, tsconfig, nil, driver.LoadProgramOptions{})
}

// newGraphSessionWithArtifacts loads one compiler session with the initial
// artifact overlay. Requests can replace that overlay without reloading the
// compiler because documents are not compiler inputs.
func newGraphSessionWithArtifacts(
  cwd, tsconfig string,
  artifacts []graph.Artifact,
  options driver.LoadProgramOptions,
) (*graphSession, error) {
  session := unloadedGraphSession(cwd, tsconfig, options)
  session.artifacts = artifacts
  if err := session.reload(); err != nil {
    return nil, err
  }
  return session, nil
}

// unloadedGraphSession is a session without a Program.
func unloadedGraphSession(cwd, tsconfig string, options driver.LoadProgramOptions) *graphSession {
  // Every generation asks for the findings of the whole Program, so an edit
  // must check only the files it affects.
  options.IncrementalDiagnostics = true
  return &graphSession{
    cwd:         cwd,
    tsconfig:    tsconfig,
    loadOptions: options,
    ignored:     newIgnoredMembership(cwd),
    producer:    serveProducer(),
  }
}

// openGraphSession starts from the stored answer if the disk still proves it,
// and loads the project otherwise. named is the artifact set of the request; a
// restored session has adopted it.
func openGraphSession(
  cwd, tsconfig string,
  artifacts []graph.Artifact,
  named *string,
  host serveHost,
  options driver.LoadProgramOptions,
  answers *storedAnswers,
) (*graphSession, error) {
  if session := answers.restore(named); session != nil {
    return session, nil
  }
  session, err := newGraphSessionWithArtifacts(cwd, tsconfig, artifacts, options)
  if err != nil {
    return nil, err
  }
  session.takeHost(host)
  return session, nil
}

// takeHost makes the session ask host for what lies outside its process.
func (s *graphSession) takeHost(host serveHost) {
  s.ignored.git = host.git
  s.ignored.environment = host.environment
  s.producer = host.producer
}

// adoptArtifacts makes what the request states the set this session applies,
// and reports whether that replaced a set some already-built graph carries.
//
// A nil statement is a client with no opinion, and the set already applied
// stands: dropping it on the say-so of a client that never mentioned artifacts
// would delete them from the graph of every session driven through the startup
// flag alone.
//
// A read failure is returned rather than swallowed. The client wrote this file
// moments ago and named it in the same request, so a file that cannot be read
// is a broken exchange, not a project without artifacts — and answering with a
// silently artifact-free graph would look exactly like a correct answer.
func (s *graphSession) adoptArtifacts(named *string) (bool, error) {
  if named == nil {
    return false, nil
  }
  path := strings.TrimSpace(*named)
  if path == "" {
    return s.applyArtifacts(nil, withdrawnArtifactsDigest), nil
  }
  // One read, hashed and decoded from the same bytes. Reading twice would let
  // an overwrite land between them and leave this session recording an identity
  // for a set it is not holding — after which a later request naming the file
  // it recorded would be answered as unchanged.
  contents, err := os.ReadFile(path)
  if err != nil {
    return false, err
  }
  digest := sha256.Sum256(contents)
  // Metadata alone cannot prove unchanged content. Comparing the applied
  // digest also permits restoring the same file after an explicit withdrawal.
  // Equivalent bytes reuse both decoding and graph projection.
  if digest == s.artifactsDigest {
    return false, nil
  }
  next, err := graph.ParseArtifacts(contents)
  if err != nil {
    return false, err
  }
  return s.applyArtifacts(next, digest), nil
}

// applyArtifacts installs a set and reports whether it differs from the applied
// one. The first application of a session reports a change like any other and
// costs nothing: no graph has been projected yet, so the invalidation it
// records is discharged by the initial projection that was going to happen
// regardless.
func (s *graphSession) applyArtifacts(next []graph.Artifact, digest [sha256.Size]byte) bool {
  if digest == s.artifactsDigest {
    return false
  }
  s.artifacts = next
  s.artifactsDigest = digest
  return true
}

// withdrawnArtifactsDigest stands for "the client states it has none".
//
// A constant rather than the hash of an empty file, so that the withdrawn state
// and a file whose contents happen to hash to the same value cannot be confused
// — and domain-separated so it is not the digest of anything a producer writes.
var withdrawnArtifactsDigest = sha256.Sum256([]byte("ttscgraph:artifacts:none"))

// invalidateArtifacts records that the next projection must be a full one.
//
// Full, because replacing the published set is not a per-file delta: it moves
// the artifact nodes and every citation edge into them at once, and the
// incremental path is built to answer a different question — which sources
// changed. It happens to reach the same answer here, through the closure
// expansion that pulls a citing source back in, but that is a property of
// machinery aimed elsewhere and not a guarantee this depends on.
//
// Full, but not a reload: the Program is reused untouched, because no compiler
// input moved. That is the whole point of keeping documents out of the build
// universe — a Markdown edit costs one projection, never one typecheck.
func (s *graphSession) invalidateArtifacts() {
  if s.pending != nil && s.pending.full {
    return
  }
  s.pending = &graphChange{mode: serveModeRebuild, full: true}
}

func (s *graphSession) Close() error {
  if s.compiler == nil {
    return nil
  }
  return s.compiler.Close()
}

func (s *graphSession) Snapshot() (*graph.Dump, string, bool, error) {
  s.invalidateIgnored()
  prepared, mode, changed, err := s.prepareDumpSnapshot()
  if err != nil || prepared == nil {
    return nil, mode, changed, err
  }
  dump, err := prepared.publish(s.ignored.answer(prepared.built, true))
  if err != nil {
    return nil, "", false, err
  }
  return dump, mode, true, nil
}

// prepareDumpSnapshot advances actual resident state and prepares its dump.
// Completing it consumes evaluated membership and owns pending retry state.
func (s *graphSession) prepareDumpSnapshot() (*preparedDumpProjection, string, bool, error) {
  change, err := s.nextChange(false)
  if err != nil {
    return nil, "", false, err
  }
  if change == nil {
    return nil, serveModeUnchanged, false, nil
  }
  prepared := s.prepareDumpProjection()
  publish := prepared.publish
  prepared.publish = func(ignored map[string]bool) (*graph.Dump, error) {
    dump, err := publish(ignored)
    if err != nil {
      s.pending = change
      return nil, err
    }
    s.pending = nil
    return dump, nil
  }
  return prepared, change.mode, true, nil
}

type graphChange struct {
  mode        string
  files       []string
  publicFiles []string
  full        bool
}

// nextChange advances only the resident compiler and its captured input state.
// Projection is deliberately outside this method so the legacy full-dump and
// incremental shard protocols share exactly one invalidation decision without
// forcing either representation onto the other.
//
// Every request asks the metadata of every config, auxiliary input and source,
// and lists the included folders. This grows with the project and stays: an
// answer must be of the disk as it is now, and nothing else tells that. A watch
// may drop or delay an event without a sign, and a folder's own stamp does not
// move with the files below it. Content is read only where metadata moved.
func (s *graphSession) nextChange(trackPublicShape bool) (*graphChange, error) {
  if !s.initialized {
    // The captured compiler state is initialized even when its first dump is
    // not publishable. Mark the attempt before building so a later request can
    // observe a config/source edit that repairs the path error instead of
    // retrying the stale Program forever.
    s.initialized = true
    return &graphChange{mode: serveModeInitial, full: true}, nil
  }

  s.disk.begin()
  if s.unrecorded {
    if err := s.reload(); err != nil {
      return nil, err
    }
    return &graphChange{mode: serveModeReload, full: true}, nil
  }

  configChanged, err := hashesChanged(s.disk, s.configHashes)
  if err != nil {
    return nil, err
  }
  if configChanged {
    if err := s.reload(); err != nil {
      return nil, err
    }
    return &graphChange{mode: serveModeReload, full: true}, nil
  }

  // Compare with the parser's captured answers: a later response baseline
  // could otherwise label an older Program with newer argument bytes.
  // A stored answer has no arguments.
  if s.compiler != nil && !s.compiler.Program().CompilerArgumentsAreCurrent() {
    if err := s.reload(); err != nil {
      return nil, err
    }
    return &graphChange{mode: serveModeReload, full: true}, nil
  }

  if diskStatesChanged(s.disk, s.auxStates) {
    if err := s.reload(); err != nil {
      return nil, err
    }
    return &graphChange{mode: serveModeReload, full: true}, nil
  }

  if !slices.Equal(s.rootFiles, projectRootFilesFromConfigs(s.configs, true)) {
    if err := s.reload(); err != nil {
      return nil, err
    }
    return &graphChange{mode: serveModeReload, full: true}, nil
  }

  s.disk.observe(slices.Collect(maps.Keys(s.sourceHashes)))
  changed, deleted, err := changedSources(s.disk, s.sourceHashes)
  if err != nil {
    return nil, err
  }
  if deleted {
    if err := s.reload(); err != nil {
      return nil, err
    }
    return &graphChange{mode: serveModeReload, full: true}, nil
  }
  if len(changed) == 0 && s.pending == nil {
    return nil, nil
  }
  if len(changed) == 0 && s.compiler != nil {
    return s.pending, nil
  }
  // What a stored answer saved the start is owed to the first change.
  if s.compiler == nil || s.compiler.Program().HasLinkedProgramPlugins() {
    if err := s.reload(); err != nil {
      return nil, err
    }
    return &graphChange{mode: serveModeReload, full: true}, nil
  }

  mode := serveModeIncremental
  full := false
  paths := make([]string, 0, len(changed))
  for path := range changed {
    paths = append(paths, path)
  }
  sort.Strings(paths)
  oldShapes := make(map[string]string, len(paths))
  programWide := map[string]bool{}
  for _, path := range paths {
    source := s.compiler.Program().SourceFile(path)
    if source == nil {
      if err := s.reload(); err != nil {
        return nil, err
      }
      return &graphChange{mode: serveModeReload, full: true}, nil
    }
    if source.IsDeclarationFile {
      mode = serveModeRebuild
      full = true
      continue
    }
    if trackPublicShape {
      shape, err := publicShape(s.compiler.Program(), source)
      if err != nil {
        return nil, err
      }
      oldShapes[path] = shape
      programWide[path] = globalinputs.AffectsProgramWideTypes(source)
    }
  }
  // An update may change the import graph and drop a later member, which
  // ApplyAll skips; the check below reloads. Until a capture or a reload
  // records the edit, every failure leaves it unrecorded.
  s.unrecorded = true
  s.beginMapping(s.auxStates)
  edits := make([]driver.SessionEdit, 0, len(paths))
  for _, path := range paths {
    edits = append(edits, driver.SessionEdit{Path: path, Content: changed[path].text})
  }
  _, loads := s.compiler.ApplyAll(edits)
  structure := loads == 0
  if !structure {
    mode = serveModeRebuild
    full = true
  }
  for _, path := range paths {
    edit := changed[path]
    source := s.compiler.Program().SourceFile(path)
    expected := driver.ApplySourcePreambleToFile(path, edit.text, s.compiler.Program().SourcePreamble)
    if source == nil || shimast.SourceFileInputText(source) != expected {
      if err := s.reload(); err != nil {
        return nil, err
      }
      return &graphChange{mode: serveModeReload, full: true}, nil
    }
    if source.IsDeclarationFile {
      mode = serveModeRebuild
      full = true
    }
    // The overlay was parsed from the decoded bytes already checked on disk.
    // Bind that comparison to the final source object. Capture still observes
    // fresh metadata and reads again if the original disk proof no longer holds.
    if s.disk != nil {
      s.disk.texts[path] = diskText{source: source, hash: edit.hash, state: edit.hash}
    }
  }
  if structure {
    err = s.captureEdits(paths)
  } else {
    err = s.captureState()
  }
  if err != nil {
    return nil, err
  }
  s.unrecorded = false
  settleDiagnostics(s.compiler.Program())
  publicFiles := []string{}
  if trackPublicShape && !full {
    for _, path := range paths {
      source := s.compiler.Program().SourceFile(path)
      // A shape that cannot be told counts as moved.
      if shape, err := publicShape(s.compiler.Program(), source); err == nil && shape == oldShapes[path] {
        continue
      }
      if programWide[path] && !globalinputs.AffectsProgramWideTypes(source) {
        // A script lost its last statement. Its former users import nothing
        // that leads here, and the new source no longer tells that they
        // existed. The compiler itself loads again for one that became a
        // module.
        mode = serveModeRebuild
        full = true
        publicFiles = nil
        break
      }
      publicFiles = append(publicFiles, path)
    }
  }
  if s.pending != nil {
    if s.pending.full {
      mode = s.pending.mode
      full = true
      paths = nil
    } else if !full {
      paths = compactSortedStrings(append(paths, s.pending.files...))
      publicFiles = compactSortedStrings(append(publicFiles, s.pending.publicFiles...))
    }
  }
  return &graphChange{mode: mode, files: paths, publicFiles: publicFiles, full: full}, nil
}

// publicShape is what the facts of other files take from source: the types it
// makes public and the declarations behind their members (samchon/ttsc#2554).
func publicShape(program *driver.Program, source *shimast.SourceFile) (string, error) {
  shape, err := program.DeclarationShapeDigest(source)
  if err != nil {
    return "", err
  }
  return shape + "\x00" + graph.PublicMemberIdentities(program, source), nil
}

// reload replaces the compiler session with one built from the disk. The files
// the previous Program parsed serve the next one wherever they still read the
// same text, so a new root file costs its own parse and not the project's
// (samchon/ttsc#2218).
func (s *graphSession) reload() error {
  options := s.loadOptions
  if s.compiler != nil {
    options.LendFrom = s.compiler.Program()
  }
  s.beginMapping(nil)
  next, diags, err := driver.NewSession(s.cwd, s.tsconfig, options)
  if err != nil {
    return err
  }
  if next == nil {
    if len(diags) == 0 {
      return errors.New("ttscgraph: compiler session was not created")
    }
    return invalidProjectError(diags)
  }
  previous := s.compiler
  s.compiler = next
  if err := s.captureState(); err != nil {
    _ = next.Close()
    s.compiler = previous
    return err
  }
  s.unrecorded = false
  if previous != nil {
    _ = previous.Close()
  }
  settleDiagnostics(next.Program())
  return nil
}

// settleDiagnostics has the Program answer its findings before anything else
// uses the generation's checker. The checker reports a missing global type to
// whoever needs it first, and the compiler skips the semantic stage once such
// a report exists. A graph extracted first would therefore cost the project
// its type errors (samchon/ttsc#2479). The Program repeats this answer for its
// generation, so the projection that publishes it checks nothing again.
func settleDiagnostics(program *driver.Program) {
  program.Diagnostics()
}

// captureState records what the next request compares the disk with, after the
// compiler loaded its Program. An input the disk no longer holds as the
// compiler read it is recorded as changed (loadedInputs), as is one a content
// mapper may have read before it moved (mappingBasis), so the next request
// reloads instead of confirming a graph of the older input.
func (s *graphSession) captureState() error {
  program := s.compiler.Program()
  if s.disk == nil {
    s.disk = newDiskWitness(s.cwd)
  }
  s.disk.begin()
  configs, err := parsedConfigs(program)
  if err != nil {
    return err
  }
  loaded := newLoadedInputs(program)
  configHashes, err := hashFiles(s.disk, configFiles(configs))
  if err != nil {
    return err
  }
  for path, hash := range configHashes {
    configHashes[path] = loaded.hash(path, hash)
  }
  sourceHashes, diskDigests, err := hashProgramSources(s.disk, program)
  if err != nil {
    return err
  }
  inputs := auxiliaryInputs(program, s.cwd)
  inputs = append(inputs, loaded.configQuestions(inputs, sourceHashes)...)
  mapperInputs, err := program.ContentMapperDependencies()
  if err != nil {
    return fmt.Errorf("ttscgraph: content mapper dependencies: %w", err)
  }
  for _, input := range mapperInputs {
    inputs = append(inputs, auxiliaryInput{path: input})
  }
  for _, path := range missingRootInputs(configs, sourceHashes) {
    inputs = append(inputs, auxiliaryInput{path: path})
  }
  s.configs = configs
  s.configHashes = configHashes
  s.auxStates = captureDiskStates(s.disk, compactAuxiliaryInputs(inputs))
  loaded.supersede(s.auxStates)
  s.mapping.supersede(s.disk, mapperInputs, s.auxStates)
  s.sourceHashes = sourceHashes
  s.disk.retain(func(path string) bool {
    _, config := configHashes[path]
    _, auxiliary := s.auxStates[path]
    _, source := sourceHashes[path]
    return config || auxiliary || source
  })
  s.diskDigests = diskDigests
  s.rootFiles = projectRootFilesFromConfigs(configs, false)
  s.configDigests = fileDigests(configHashes)
  s.roots = rootFileEntries(s.rootFiles)
  return nil
}

// captureEdits records the edited sources of a Program that kept its
// structure. Its configs and resolutions are the ones of its load, so the
// states captured then still describe it. Capturing them again would record a
// change made since this request compared them as seen, and would replay every
// resolution for a one-file edit. A content mapper named its inputs when it
// opened the project, which an edit does not repeat (samchon/ttsc#2726).
func (s *graphSession) captureEdits(paths []string) error {
  program := s.compiler.Program()
  sources := make([]*shimast.SourceFile, 0, len(paths))
  for _, path := range paths {
    sources = append(sources, program.SourceFile(path))
  }
  s.disk.begin()
  hashes, digests, err := hashSources(s.disk, program, sources)
  if err != nil {
    return err
  }
  for _, path := range paths {
    delete(s.diskDigests, path)
  }
  maps.Copy(s.sourceHashes, hashes)
  maps.Copy(s.diskDigests, digests)
  return nil
}

// fileDigests projects a path-to-hash map onto the wire's file/digest pairs.
func fileDigests(hashes map[string][sha256.Size]byte) []graph.FileDigest {
  out := make([]graph.FileDigest, 0, len(hashes))
  for path, hash := range hashes {
    out = append(out, graph.FileDigest{File: path, Digest: graph.Digest(hash)})
  }
  return out
}

// rootFileEntries splits the internal config\x00file root encoding back into the
// pair it stands for. The joined form exists only so the root set compares with
// slices.Equal; it is not a shape to publish.
func rootFileEntries(roots []string) []graph.RootFile {
  out := make([]graph.RootFile, 0, len(roots))
  for _, root := range roots {
    config, file, found := strings.Cut(root, "\x00")
    if !found {
      continue
    }
    out = append(out, graph.RootFile{Config: config, File: file})
  }
  return out
}

// missingRootInputs returns config root files absent from the loaded program.
// A literal `files` entry keeps its name whether or not the file exists, so
// neither the root-set comparison nor source hashing notices when such a root
// is created later; tracking the missing path as a freshness input does.
func missingRootInputs(configs []*shimtsoptions.ParsedCommandLine, sourceHashes map[string][sha256.Size]byte) []string {
  missing := []string{}
  for _, parsed := range configs {
    for _, file := range parsed.FileNames() {
      if _, tracked := sourceHashes[string(file)]; !tracked {
        missing = append(missing, string(file))
      }
    }
  }
  return missing
}

func (s *graphSession) prepareDumpProjection() *preparedDumpProjection {
  program := s.compiler.Program()
  built := graph.Build(program)
  graph.ApplyArtifacts(built, s.artifacts)
  // One texts map feeds both the spans and the manifest digests, so the bytes a
  // span points into are provably the bytes the manifest attests to.
  texts := graph.SourceTexts(program)
  return &preparedDumpProjection{built: built, publish: func(ignored map[string]bool) (*graph.Dump, error) {
    dump, err := graph.NewDump(
      built,
      s.cwd,
      s.tsconfig,
      ignored,
      texts,
      graph.DumpOrigin{
        Provenance:  s.provenance(texts),
        Diagnostics: graph.NewDiagnostics(program),
      },
    )
    if err != nil {
      return nil, err
    }
    return &dump, nil
  }}
}

// serveProducer names this binary and the checker it links.
func serveProducer() graph.Producer {
  return graph.Producer{
    Tool:       "ttscgraph",
    Version:    version,
    Typescript: graph.TypescriptVersion(),
  }
}

func configFiles(configs []*shimtsoptions.ParsedCommandLine) []string {
  files := []string{}
  for _, parsed := range configs {
    files = append(files, string(parsed.ConfigName()))
    for _, extended := range parsed.ExtendedSourceFiles() {
      files = append(files, string(extended))
    }
  }
  return compactSortedStrings(files)
}

func projectRootFilesFromConfigs(configs []*shimtsoptions.ParsedCommandLine, reload bool) []string {
  roots := []string{}
  for _, parsed := range configs {
    current := parsed
    if reload {
      current = parsed.ReloadFileNamesOfParsedCommandLine(driver.DefaultFS())
    }
    config := string(current.ConfigName())
    for _, file := range current.FileNames() {
      roots = append(roots, config+"\x00"+string(file))
    }
  }
  return compactSortedStrings(roots)
}

func parsedConfigs(program *driver.Program) ([]*shimtsoptions.ParsedCommandLine, error) {
  if program == nil || program.ParsedConfig == nil {
    return nil, errors.New("ttscgraph: compiler program omitted its parsed config")
  }
  resolved := make(map[string]*shimtsoptions.ParsedCommandLine)
  for _, parsed := range program.TSProgram.GetResolvedProjectReferences() {
    if parsed != nil {
      resolved[shimtspath.ResolvePath(string(parsed.ConfigName()))] = parsed
    }
  }
  return referencedConfigs(program.FS, program.ParsedConfig, resolved)
}

// referencedConfigs lists root and every config its references lead to. One
// that resolved lacks is parsed from fs.
func referencedConfigs(
  fs shimvfs.FS,
  root *shimtsoptions.ParsedCommandLine,
  resolved map[string]*shimtsoptions.ParsedCommandLine,
) ([]*shimtsoptions.ParsedCommandLine, error) {
  configs := []*shimtsoptions.ParsedCommandLine{}
  pending := []*shimtsoptions.ParsedCommandLine{root}
  seen := make(map[string]struct{})
  for len(pending) > 0 {
    parsed := pending[0]
    pending = pending[1:]
    config := shimtspath.ResolvePath(string(parsed.ConfigName()))
    if _, exists := seen[config]; exists {
      continue
    }
    seen[config] = struct{}{}
    configs = append(configs, parsed)
    for _, referencePath := range parsed.ResolvedProjectReferencePaths() {
      reference := shimtspath.ResolvePath(string(referencePath))
      child := resolved[reference]
      if child == nil {
        cwd := filepath.Dir(reference)
        var diags []driver.Diagnostic
        var err error
        child, diags, err = driver.ParseTSConfig(fs, cwd, reference, driver.DefaultHost(cwd, fs), nil)
        if err != nil {
          return nil, err
        }
        if child == nil {
          if len(diags) == 0 {
            return nil, fmt.Errorf("ttscgraph: project reference was not parsed: %s", reference)
          }
          return nil, invalidProjectError(diags)
        }
        resolved[reference] = child
      }
      pending = append(pending, child)
    }
  }
  return configs, nil
}

func invalidProjectError(diags []driver.Diagnostic) error {
  messages := make([]string, len(diags))
  for i, diag := range diags {
    messages[i] = diag.String()
  }
  return fmt.Errorf("ttscgraph: invalid project: %s", strings.Join(messages, "; "))
}

// hashProgramSources returns two maps keyed by absolute source path.
//
// The first is the invalidation state: the hash the next snapshot compares
// against to decide whether a file moved. It is deliberately not always the
// file's disk hash. A file that raced the load receives a value different from
// the observed disk hash, forcing a revisit even when disk bytes equal resident
// text but the current preamble would change the next parsed source.
//
// The second is the source manifest's disk evidence: the hex digest of the bytes
// actually read from disk, present only when the read succeeded. These are
// separate values because the first is a sentinel chosen to control the next
// comparison and the second is a fact published to a consumer. Publishing the
// sentinel would tell a consumer that a file it is about to read hashes to
// something it can never reproduce.
//
// A source whose metadata still stands for the bytes compared before, and whose
// resident object is the one compared, keeps that comparison.
func hashProgramSources(disk *diskWitness, program *driver.Program) (map[string][sha256.Size]byte, map[string]string, error) {
  return hashSources(disk, program, program.TSProgram.SourceFiles())
}

// hashSources is hashProgramSources for the given sources of program.
func hashSources(disk *diskWitness, program *driver.Program, sources []*shimast.SourceFile) (map[string][sha256.Size]byte, map[string]string, error) {
  hashes := make(map[string][sha256.Size]byte)
  digests := make(map[string]string)
  if disk != nil {
    paths := []string{}
    for _, source := range sources {
      if source != nil && filepath.IsAbs(string(source.FileName())) {
        paths = append(paths, string(source.FileName()))
      }
    }
    disk.observe(paths)
  }
  for _, source := range sources {
    // Virtual sources (tsgo's `bundled:///` libs) have no on-disk identity;
    // real project files always carry an absolute path.
    if source == nil || !filepath.IsAbs(string(source.FileName())) {
      continue
    }
    metadata := disk.stat(string(source.FileName()))
    if hash, ok := disk.proven(string(source.FileName()), metadata); ok {
      text := disk.texts[string(source.FileName())]
      if text.source == source && text.hash == hash {
        hashes[string(source.FileName())] = text.state
        digests[string(source.FileName())] = graph.Digest(hash)
        continue
      }
    }
    switch metadata.status {
    case diskMissing, diskDirectory:
      // The file vanished while the compiler session was loading. Hash the
      // resident text so the next snapshot revisits the path, observes the
      // deletion, and reloads instead of serving the vanished file forever.
      hashes[string(source.FileName())] = sha256.Sum256([]byte(source.Text()))
      continue
    case diskFile:
      // Parallel disk.observe already observed an existing regular file.
    default:
      info, err := os.Stat(string(source.FileName()))
      if err != nil {
        if errors.Is(err, os.ErrNotExist) {
          hashes[string(source.FileName())] = sha256.Sum256([]byte(source.Text()))
        }
        continue
      }
      if info.IsDir() {
        hashes[string(source.FileName())] = sha256.Sum256([]byte(source.Text()))
        continue
      }
    }
    content, rawHash, err := disk.content(string(source.FileName()), metadata)
    if err != nil {
      if metadata.status == diskFile && errors.Is(err, os.ErrNotExist) {
        hashes[string(source.FileName())] = sha256.Sum256([]byte(source.Text()))
        continue
      }
      return nil, nil, fmt.Errorf("ttscgraph: read %s: %w", source.FileName(), err)
    }
    // The bytes were read, so their digest is a fact regardless of whether they
    // match what the checker holds. When they do not, the manifest's text and
    // disk digests disagree, which is precisely what a consumer needs to see.
    digests[string(source.FileName())] = graph.Digest(rawHash)
    // Compare disk identity with the compiler's original input. Mapped checker
    // text can differ by design; upstream retains its pre-mapping text. The
    // filesystem also strips BOMs and decodes UTF-16 before parsing.
    decoded, ok := shimvfs.DecodeBytes(string(content))
    if !ok {
      return nil, nil, fmt.Errorf("ttscgraph: decode %s", source.FileName())
    }
    expected := driver.ApplySourcePreambleToFile(string(source.FileName()), decoded, program.SourcePreamble)
    if shimast.SourceFileInputText(source) == expected {
      hashes[string(source.FileName())] = rawHash
    } else {
      // Force the next snapshot to revisit a file that changed while the
      // compiler session was loading instead of blessing mismatched disk text.
      mismatchHash := rawHash
      mismatchHash[0] ^= 0xff
      hashes[string(source.FileName())] = mismatchHash
    }
    if disk != nil {
      disk.texts[string(source.FileName())] = diskText{
        source: source,
        hash:   rawHash,
        state:  hashes[string(source.FileName())],
      }
    }
  }
  return hashes, digests, nil
}

func hashFiles(disk *diskWitness, paths []string) (map[string][sha256.Size]byte, error) {
  hashes := make(map[string][sha256.Size]byte, len(paths))
  for _, path := range paths {
    metadata := disk.stat(path)
    hash, ok := disk.proven(path, metadata)
    if !ok {
      var err error
      if _, hash, err = disk.content(path, metadata); err != nil {
        return nil, fmt.Errorf("ttscgraph: read %s: %w", path, err)
      }
    }
    hashes[path] = hash
  }
  return hashes, nil
}

func hashesChanged(disk *diskWitness, previous map[string][sha256.Size]byte) (bool, error) {
  for path, oldHash := range previous {
    metadata := disk.stat(path)
    if hash, ok := disk.proven(path, metadata); ok {
      if hash != oldHash {
        return true, nil
      }
      continue
    }
    _, hash, err := disk.content(path, metadata)
    if err != nil {
      if errors.Is(err, os.ErrNotExist) {
        return true, nil
      }
      return false, fmt.Errorf("ttscgraph: read %s: %w", path, err)
    }
    if hash != oldHash {
      return true, nil
    }
  }
  return false, nil
}

// changedSource carries compiler overlay text and the hash of its raw bytes.
type changedSource struct {
  text string
  hash [sha256.Size]byte
}

func changedSources(disk *diskWitness, previous map[string][sha256.Size]byte) (map[string]changedSource, bool, error) {
  changed := map[string]changedSource{}
  for path, oldHash := range previous {
    metadata := disk.stat(path)
    if hash, ok := disk.proven(path, metadata); ok && hash == oldHash {
      continue
    }
    // A directory in a source's place leaves no source there either, though
    // reading it is not the error of a missing file.
    if metadata.status == diskDirectory {
      return nil, true, nil
    }
    content, hash, err := disk.content(path, metadata)
    if err != nil {
      if errors.Is(err, os.ErrNotExist) {
        return nil, true, nil
      }
      return nil, false, fmt.Errorf("ttscgraph: read %s: %w", path, err)
    }
    if hash != oldHash {
      // Compiler overlays accept decoded text, not encoded filesystem bytes.
      decoded, ok := shimvfs.DecodeBytes(string(content))
      if !ok {
        return nil, false, fmt.Errorf("ttscgraph: decode %s", path)
      }
      changed[path] = changedSource{text: decoded, hash: hash}
    }
  }
  return changed, false, nil
}

type diskState struct {
  DirectoryEntries bool
  Hash             [sha256.Size]byte
  Exists           bool
  Realpath         string
  IdentityOnly     bool

  // Superseded marks a state the compiler did not load. No state read from
  // the disk carries it, so the next request finds a change and reloads.
  Superseded bool
}

// auxiliaryInput distinguishes resolver inputs whose contents select the
// build universe from the lexical spelling of the source the compiler already
// selected. The resident source hash owns the latter's contents; this input
// owns only whether the spelling still reaches the same physical file.
type auxiliaryInput struct {
  directoryEntries bool
  path             string
  identityOnly     bool
}

// captureDiskStates records the freshness state of resolver inputs. Many do
// not exist, and a module specifier can name a
// path the host OS cannot even parse (`./style.css?inline`, a `data:` URL on
// Windows), so any path that is neither a readable file nor a directory is
// recorded as absent instead of failing the snapshot: the recorded state only
// needs to flip when the candidate becomes resolvable.
//
// With a witness, a missing candidate costs one metadata call or none, when one
// of its directories is missing too. An existing file keeps its recorded hash
// while its metadata stands for the bytes, and an identity-only one is never
// read (samchon/ttsc#1975).
func captureDiskStates(disk *diskWitness, inputs []auxiliaryInput) map[string]diskState {
  directories := &diskDirectories{disk: disk, answers: map[string]*diskPathAnswer{}}
  captured := make([]diskState, len(inputs))
  forEachConcurrently(len(inputs), func(index int) {
    captured[index] = captureDiskState(disk, directories, inputs[index])
  })
  states := make(map[string]diskState, len(inputs))
  for index, input := range inputs {
    states[input.path] = captured[index]
  }
  return states
}

func captureDiskState(disk *diskWitness, directories *diskDirectories, input auxiliaryInput) diskState {
  state := diskState{
    DirectoryEntries: input.directoryEntries,
    IdentityOnly:     input.identityOnly,
  }
  if directories.lacks(input.path) {
    return state
  }
  metadata := disk.stat(input.path)
  if metadata.status == diskMissing {
    return state
  }
  hash, proven := disk.proven(input.path, metadata)
  if metadata.status == diskFile && (input.identityOnly || proven) {
    state.Exists = true
    state.Realpath = directories.realpath(input.path)
    if !input.identityOnly {
      state.Hash = hash
    }
    return state
  }
  if metadata.status != diskDirectory {
    _, hash, err := disk.content(input.path, metadata)
    if err == nil {
      state.Exists = true
      state.Realpath = directories.realpath(input.path)
      if !input.identityOnly {
        state.Hash = hash
      }
      return state
    }
  }
  if info, statErr := os.Stat(input.path); statErr == nil && info.IsDir() {
    state.Exists = true
    state.Realpath = directories.realpath(input.path)
    if input.directoryEntries {
      state.Hash = accessibleDirectoryEntriesHash(input.path)
    }
  }
  return state
}

func diskStatesChanged(disk *diskWitness, previous map[string]diskState) bool {
  inputs := make([]auxiliaryInput, 0, len(previous))
  for path, state := range previous {
    inputs = append(inputs, auxiliaryInput{
      directoryEntries: state.DirectoryEntries,
      identityOnly:     state.IdentityOnly,
      path:             path,
    })
  }
  current := captureDiskStates(disk, inputs)
  for path, state := range previous {
    if current[path] != state {
      return true
    }
  }
  return false
}

func auxiliaryInputs(program *driver.Program, cwd string) []auxiliaryInput {
  inputs := []auxiliaryInput{
    {path: filepath.Join(cwd, "package.json")},
    {path: filepath.Join(cwd, "package-lock.json")},
    {path: filepath.Join(cwd, "pnpm-lock.yaml")},
    {path: filepath.Join(cwd, "yarn.lock")},
    {path: filepath.Join(cwd, "bun.lock")},
    {path: filepath.Join(cwd, "bun.lockb")},
  }
  for _, source := range program.TSProgram.SourceFiles() {
    file := source.FileName()
    if file == "" || strings.HasPrefix(string(file), "bundled:///") {
      continue
    }
    directory := filepath.Dir(string(file))
    for _, path := range appendAncestorInputs(nil, directory, cwd) {
      inputs = append(inputs, auxiliaryInput{path: path})
    }
  }
  for _, input := range driver.ObserveProgramResolutions(program, cwd).Inputs {
    inputs = append(inputs, auxiliaryInput{
      directoryEntries: input.DirectoryEntries,
      identityOnly:     input.IdentityOnly,
      path:             input.Path,
    })
  }
  return compactAuxiliaryInputs(inputs)
}

func compactAuxiliaryInputs(inputs []auxiliaryInput) []auxiliaryInput {
  byPath := make(map[string]auxiliaryInput, len(inputs))
  for _, input := range inputs {
    if strings.TrimSpace(input.path) == "" {
      continue
    }
    if previous, exists := byPath[input.path]; exists {
      input.directoryEntries = previous.directoryEntries || input.directoryEntries
      // A path that also participates as a manifest or other content-bearing
      // input keeps the stronger content-sensitive contract.
      input.identityOnly = previous.identityOnly && input.identityOnly
    }
    byPath[input.path] = input
  }
  paths := make([]string, 0, len(byPath))
  for path := range byPath {
    paths = append(paths, path)
  }
  sort.Strings(paths)
  output := make([]auxiliaryInput, 0, len(paths))
  for _, path := range paths {
    output = append(output, byPath[path])
  }
  return output
}

// accessibleDirectoryEntriesHash mirrors TypeScript-Go's accessible-entry
// classification and sorted name order for a directory enumeration input.
func accessibleDirectoryEntriesHash(directory string) [sha256.Size]byte {
  hash := sha256.New()
  entries, err := os.ReadDir(directory)
  if err == nil {
    for _, entry := range entries {
      kind := byte(0)
      switch {
      case entry.Type().IsDir():
        kind = 'D'
      case entry.Type().IsRegular():
        kind = 'F'
      case entry.Type()&os.ModeSymlink != 0 || (runtime.GOOS == "windows" && entry.Type()&os.ModeIrregular != 0):
        if info, statErr := os.Stat(filepath.Join(directory, entry.Name())); statErr == nil {
          if info.IsDir() {
            kind = 'D'
          } else if info.Mode().IsRegular() {
            kind = 'F'
          }
        }
      default:
        continue
      }
      if kind == 0 {
        continue
      }
      _, _ = hash.Write([]byte{kind})
      _, _ = hash.Write([]byte(entry.Name()))
      _, _ = hash.Write([]byte{0})
    }
  }
  var digest [sha256.Size]byte
  copy(digest[:], hash.Sum(nil))
  return digest
}

func appendAncestorInputs(inputs []string, directory, stop string) []string {
  stop = filepath.Clean(stop)
  for current := filepath.Clean(directory); ; current = filepath.Dir(current) {
    inputs = append(inputs, filepath.Join(current, "package.json"))
    if current == stop || filepath.Dir(current) == current {
      return inputs
    }
  }
}

func compactSortedStrings(input []string) []string {
  out := make([]string, 0, len(input))
  for _, value := range input {
    if strings.TrimSpace(value) != "" {
      out = append(out, value)
    }
  }
  sort.Strings(out)
  return slices.Compact(out)
}

func (c command) runServe(args []string, host serveHost) int {
  fs := flag.NewFlagSet("ttscgraph serve", flag.ContinueOnError)
  fs.SetOutput(c.stderr)
  cwdFlag := fs.String("cwd", "", "project root (defaults to process cwd)")
  tsconfigFlag := fs.String("tsconfig", "tsconfig.json", "project tsconfig path")
  permissionFlag := fs.Bool("runExternalCode", false, "allow upstream content mappers (TypeScript 7.1)")
  artifactsFlag := fs.String(
    "artifacts",
    "",
    "path to the artifacts a plugin published (JSON); absent or missing means none",
  )
  if err := fs.Parse(args); err != nil {
    return flagStatus(err)
  }
  options, err := graphCompilerOptions(fs, *permissionFlag)
  if err != nil {
    fmt.Fprintf(c.stderr, "ttscgraph: %v\n", err)
    return 2
  }
  artifacts, artifactsErr := graph.LoadArtifacts(strings.TrimSpace(*artifactsFlag))
  if artifactsErr != nil {
    fmt.Fprintf(
      c.stderr,
      "ttscgraph: could not read the published artifacts: %v\n",
      artifactsErr,
    )
    return 1
  }

  cwd := strings.TrimSpace(*cwdFlag)
  if cwd == "" {
    resolved, err := c.getwd()
    if err != nil {
      fmt.Fprintf(c.stderr, "ttscgraph: could not resolve working directory: %v\n", err)
      return 2
    }
    cwd = resolved
  }
  if abs, err := filepath.Abs(cwd); err == nil {
    cwd = abs
  }
  cwd = shimtspath.ResolvePath(cwd)
  tsconfig := strings.TrimSpace(*tsconfigFlag)

  return c.serveSnapshotRequests(cwd, tsconfig, artifacts, host, options, residentmemory.New(nil, residentmemory.IdlePeriod))
}

// serveSnapshotRequests owns real NDJSON decoding, session lifetime and request
// state. Its deferred close owns the session through EOF, protocol failure and
// output failure; unsuccessful projections remain pending for a later request.
// host supplies what the server takes from outside its process.
// memory returns the garbage of the answers once the server idles
// (samchon/ttsc#2329).
func (c command) serveSnapshotRequests(cwd, tsconfig string, artifacts []graph.Artifact, host serveHost, options driver.LoadProgramOptions, memory *residentmemory.Releaser) int {
  scanner := bufio.NewScanner(c.stdin)
  scanner.Buffer(make([]byte, 64*1024), 1024*1024)
  answers := openStoredAnswers(cwd, tsconfig, artifacts, host, options)
  var session *graphSession
  defer func() {
    if session != nil {
      _ = session.Close()
    }
  }()

  // The end of the input cancels a release too, since exit returns the memory.
  nextRequest := func() bool {
    scanned := scanner.Scan()
    memory.BeforeRequest()
    return scanned
  }
  for ; nextRequest(); memory.AfterAnswer() {
    line := strings.TrimSpace(scanner.Text())
    if line == "" {
      continue
    }
    var request serveRequest
    if err := json.Unmarshal([]byte(line), &request); err != nil {
      // A response is addressed by id, and an unparseable line has no id to
      // address it to. Replying with the zero id answered nobody: the client
      // drops a frame matching no pending request, so the caller's promise
      // never settled and the graph call hung forever.
      //
      // There is no recoverable reading of this. The client is the only writer
      // and it writes nothing but {"id":N}, so a line it cannot produce means
      // the stream is not the protocol. Fail it: the exit carries this stderr
      // to the client, which rejects every pending request with it — an
      // outcome, where the dropped frame was silence.
      fmt.Fprintf(c.stderr, "ttscgraph: unaddressable serve request: %v\n", err)
      return 1
    }
    requestStarted := time.Now()
    if request.GraphSnapshotVersion != 0 && request.GraphSnapshotVersion != graphSnapshotProtocolVersion {
      if err := c.encodeServeResponseWithTrace(errorResponse(
        request.ID,
        fmt.Sprintf(
          "ttscgraph: unsupported graph snapshot protocol v%d (supported: v%d)",
          request.GraphSnapshotVersion,
          graphSnapshotProtocolVersion,
        ),
      ), requestStarted, 0, 0, 0); err != nil {
        fmt.Fprintf(c.stderr, "ttscgraph: write serve response: %v\n", err)
        return 1
      }
      continue
    }
    var loadDuration time.Duration
    if session == nil {
      loadStarted := time.Now()
      if request.GraphSnapshotVersion == 0 {
        // Only shards are stored, and a client speaks one protocol.
        answers = nil
      }
      created, err := openGraphSession(cwd, tsconfig, artifacts, request.Artifacts, host, options, answers)
      loadDuration = time.Since(loadStarted)
      if err != nil {
        if err := c.encodeServeResponseWithTrace(
          errorResponse(request.ID, err.Error()),
          requestStarted,
          loadDuration,
          0,
          0,
        ); err != nil {
          fmt.Fprintf(c.stderr, "ttscgraph: write serve response: %v\n", err)
          return 1
        }
        continue
      }
      session = created
    }
    if session.requestProtocolSelected && session.requestProtocol != request.GraphSnapshotVersion {
      if err := c.encodeServeResponseWithTrace(errorResponse(
        request.ID,
        "ttscgraph: graphSnapshotVersion cannot change within one resident session",
      ), requestStarted, loadDuration, 0, 0); err != nil {
        fmt.Fprintf(c.stderr, "ttscgraph: write serve response: %v\n", err)
        return 1
      }
      continue
    }
    session.requestProtocol = request.GraphSnapshotVersion
    session.requestProtocolSelected = true
    named := request.Artifacts
    if session.restored != nil {
      // The stored answer was proven for the set this request names.
      named = nil
    }
    if replaced, err := session.adoptArtifacts(named); err != nil {
      if err := c.encodeServeResponseWithTrace(errorResponse(
        request.ID,
        fmt.Sprintf("ttscgraph: could not read the published artifacts: %v", err),
      ), requestStarted, loadDuration, 0, 0); err != nil {
        fmt.Fprintf(c.stderr, "ttscgraph: write serve response: %v\n", err)
        return 1
      }
      continue
    } else if replaced {
      session.invalidateArtifacts()
    }
    var dump *graph.Dump
    var snapshot *serveGraphSnapshot
    var mode string
    var changed bool
    var semanticDuration time.Duration
    var exportDuration time.Duration
    var err error
    if request.GraphSnapshotVersion == graphSnapshotProtocolVersion {
      snapshot, mode, changed, semanticDuration, exportDuration, err = session.snapshotShardsWithTiming(request.Compact)
    } else {
      dump, mode, changed, err = session.Snapshot()
    }
    response := newServeResponse(request.ID)
    // The envelope answers for THIS session, not for the command in general. An
    // `unchanged` response carries no dump, so the envelope is the only place a
    // client learns what this server proves — and a session holding artifacts
    // publishes a dump that claims them. Leaving the shared list here made the
    // envelope and the dump disagree on the one frame that has no dump to check.
    response.Capabilities = session.capabilities()
    response.Dump = dump
    response.Snapshot = snapshot
    response.Mode = mode
    response.Changed = changed
    if err != nil {
      response.Error = err.Error()
      response.Dump = nil
      response.Snapshot = nil
      response.Mode = serveModeError
      response.Changed = false
    }
    if err := c.encodeServeResponseWithTrace(
      response,
      requestStarted,
      loadDuration,
      semanticDuration,
      exportDuration,
    ); err != nil {
      fmt.Fprintf(c.stderr, "ttscgraph: write serve response: %v\n", err)
      return 1
    }
    if snapshot != nil {
      answers.record(session, snapshot)
    }
  }
  if err := scanner.Err(); err != nil {
    fmt.Fprintf(c.stderr, "ttscgraph: read serve request: %v\n", err)
    return 1
  }
  return 0
}

// encodeServeResponseWithTrace accounts for every addressed response, including
// failures that occur before a graph session exists.
func (c command) encodeServeResponseWithTrace(
  response serveResponse,
  requestStarted time.Time,
  loadDuration time.Duration,
  semanticDuration time.Duration,
  exportDuration time.Duration,
) error {
  encodeStarted := time.Now()
  if err := writeServeResponse(c.stdout, response); err != nil {
    return err
  }
  c.writeServePhaseTrace(
    response.ID,
    response.Mode,
    loadDuration,
    semanticDuration,
    exportDuration,
    time.Since(encodeStarted),
    time.Since(requestStarted),
  )
  return nil
}

// writeServeResponse writes one response line. The shards were encoded for their
// digests, and those bytes are written as they are: encoding them again would
// double the cost of every answer (samchon/ttsc#2668).
func writeServeResponse(output io.Writer, response serveResponse) error {
  var upserts []serveGraphShardUpsert
  if response.Snapshot != nil {
    envelope := *response.Snapshot
    upserts, envelope.Upserts = envelope.Upserts, []serveGraphShardUpsert{}
    response.Snapshot = &envelope
  }
  encoded, err := json.Marshal(response)
  if err != nil {
    return err
  }
  // No string of the envelope can hold this: JSON escapes a quote inside one.
  head, tail, found := bytes.Cut(encoded, []byte(`"upserts":[]`))
  writer := bufio.NewWriterSize(output, 64*1024)
  _, _ = writer.Write(head)
  if found {
    _, _ = writer.WriteString(`"upserts":[`)
    for index, upsert := range upserts {
      if index != 0 {
        _ = writer.WriteByte(',')
      }
      _, _ = writer.WriteString(`{"digest":"` + upsert.Digest + `","shard":`)
      _, _ = writer.Write(upsert.encoded)
      _ = writer.WriteByte('}')
    }
    _ = writer.WriteByte(']')
    _, _ = writer.Write(tail)
  }
  _ = writer.WriteByte('\n')
  // The writer keeps its first error, so the flush reports every one above.
  return writer.Flush()
}

// writeServePhaseTrace emits opt-in timings without source paths or payloads.
func (c command) writeServePhaseTrace(
  request int,
  mode string,
  load time.Duration,
  semantic time.Duration,
  export time.Duration,
  encode time.Duration,
  total time.Duration,
) {
  if os.Getenv(graphPhaseTraceEnvironment) != "1" {
    return
  }
  phases := []struct {
    name     string
    duration time.Duration
  }{
    {name: "native-load", duration: load},
    {name: "semantic-refresh", duration: semantic},
    {name: "shard-export", duration: export},
    {name: "encode", duration: encode},
    {name: "producer-total", duration: total},
  }
  for _, phase := range phases {
    fmt.Fprintf(
      c.stderr,
      "@samchon/graph: ttscgraph-phase owner=producer request=%d mode=%s phase=%s durationMs=%.3f\n",
      request,
      mode,
      phase.name,
      float64(phase.duration)/float64(time.Millisecond),
    )
  }
}
