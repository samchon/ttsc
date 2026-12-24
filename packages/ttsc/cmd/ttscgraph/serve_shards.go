package main

import (
  "bytes"
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "fmt"
  "maps"
  "path/filepath"
  "reflect"
  "slices"
  "sort"
  "strings"
  "time"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/globalinputs"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

const graphSnapshotProtocolVersion = 1

// serveGraphSnapshot is one atomic native shard transaction. Manifest is the
// complete committed generation; Upserts and Deletes are the delta from
// BaseGeneration. The consumer validates and normalizes it into its own Graph
// Snapshot Protocol before publication.
type serveGraphSnapshot struct {
  ProtocolVersion int             `json:"protocolVersion"`
  SchemaVersion   int             `json:"schemaVersion"`
  Project         string          `json:"project"`
  Tsconfig        string          `json:"tsconfig"`
  Producer        graph.Producer  `json:"producer"`
  Capabilities    []string        `json:"capabilities"`
  Universe        *graph.Universe `json:"universe,omitempty"`
  Sequence        int             `json:"sequence"`
  Generation      string          `json:"generation"`
  BaseSequence    int             `json:"baseSequence,omitempty"`
  BaseGeneration  string          `json:"baseGeneration,omitempty"`

  // Upserts are the shards whose digest differs from the base generation's, in
  // key order. Without a base they are all shards.
  Upserts []serveGraphShardUpsert `json:"upserts"`
  Deletes []string                `json:"deletes"`

  // Manifest is absent from a compact transaction, and so is a universe the
  // base has too: a receiver holding the base has both, and Generation covers
  // them, so comparing it proves the receiver's own (samchon/ttsc#2667).
  Manifest []serveGraphShardReference `json:"manifest,omitempty"`
}

// serveGraphShardSet identifies a set of shards by the exclusive or of one hash
// for each key and digest. Replacing a shard replaces its term, so an edit does
// not hash the shards it leaves alone (samchon/ttsc#2694). A key is in a set
// once, so equal terms cannot cancel each other.
type serveGraphShardSet [sha256.Size]byte

// toggle adds a shard the set lacks, or removes one it has.
func (s *serveGraphShardSet) toggle(key, digest string) {
  term := sha256.Sum256([]byte(key + "\x00" + digest))
  for index := range s {
    s[index] ^= term[index]
  }
}

type serveGraphShardUpsert struct {
  Digest string          `json:"digest"`
  Shard  serveGraphShard `json:"shard"`

  // encoded is the JSON of Shard that Digest was taken of. The answer carries
  // these bytes instead of encoding the shard again.
  encoded []byte
}

type serveGraphShardReference struct {
  Key    string `json:"key"`
  Digest string `json:"digest"`
}

// serveGraphShard owns one compiler source's outgoing facts or one config
// input. Source and Config are both absent only on the external-node and
// fileless-diagnostic metadata shards.
type serveGraphShard struct {
  Key         string              `json:"key"`
  Source      *graph.SourceDigest `json:"source,omitempty"`
  Config      *graph.FileDigest   `json:"config,omitempty"`
  Nodes       []graph.DumpNode    `json:"nodes"`
  Edges       []graph.DumpEdge    `json:"edges"`
  Diagnostics []graph.Diagnostic  `json:"diagnostics"`
}

type committedServeGraphShard struct {
  digest string
  shard  serveGraphShard
}

// serveGraphStore is the committed generation and the indexes its successor is
// built from. A full projection makes a new store. An incremental one changes
// this one in place, after everything that can fail has passed, so an edit
// costs what it touches (samchon/ttsc#2668).
type serveGraphStore struct {
  sequence   int
  generation string
  identity   serveGraphIdentity

  // origin is the wire provenance without its sources, which the shards carry.
  origin graph.Provenance

  // keys are the keys of shards in order. An incremental generation has the
  // shards of its base, so they do not move. reported holds those with findings.
  shards   map[string]committedServeGraphShard
  keys     []string
  combined serveGraphShardSet
  reported map[string]bool

  // sourceKeys and sourceFiles lead from a compiler path to its shard and back.
  // An incremental generation has the files of its base, so neither moves.
  sourceKeys  map[string]string
  sourceFiles map[string]string

  // nodeOwners and references index the wire ids: the shard holding each node,
  // and how many committed edges name it as their target.
  nodeOwners map[string]string
  references map[string]int

  // externalNodes are the boundary leaves some edge names, by wire id.
  externalNodes map[string]graph.DumpNode

  // nodes is the endpoint index the next partial build reads. fileNodes lists
  // the ids each authored file owns in it, and externalWireIDs leads from an
  // external id in it to the wire id its references are counted under.
  nodes           map[string]*graph.Node
  fileNodes       map[string][]string
  externalWireIDs map[string]string

  implementationSources map[string]map[string]bool
  reverseDependencies   map[string][]string

  // extractedFiles records the exact authored closure read for this generation.
  // It supports phase/closure evidence without retaining an older generation.
  extractedFiles []string
}

// serveGraphIdentity is what every generation of one universe shares. universe
// is the digest of the build universe.
type serveGraphIdentity struct {
  project  string
  target   string
  universe string
}

func (s *graphSession) snapshotShardsWithTiming(compact bool) (*serveGraphSnapshot, string, bool, time.Duration, time.Duration, error) {
  if s.restored != nil {
    // Whatever moved since the proof belongs to the next request.
    started := time.Now()
    snapshot, err := s.restored.publish(s.graphStore, compact)
    if err != nil {
      return nil, "", false, 0, time.Since(started), err
    }
    s.restored = nil
    return snapshot, serveModeInitial, true, 0, time.Since(started), nil
  }
  s.invalidateIgnored()
  prepared, mode, changed, semanticDuration, preparationDuration, err := s.prepareShardSnapshot()
  if err != nil || prepared == nil {
    return nil, mode, changed, semanticDuration, preparationDuration, err
  }
  started := time.Now()
  snapshot, _, err := prepared.publish(s.ignored.answer(prepared.built, prepared.change.full), compact)
  if err != nil {
    return nil, "", false, semanticDuration, preparationDuration + time.Since(started), err
  }
  return snapshot, prepared.change.mode, true, semanticDuration, preparationDuration + time.Since(started), nil
}

// prepareShardSnapshot prepares an actual transaction without acquiring host
// ignore membership. Its completion owns validation, publication and retries.
func (s *graphSession) prepareShardSnapshot() (*preparedShardProjection, string, bool, time.Duration, time.Duration, error) {
  started := time.Now()
  change, err := s.nextChange(true)
  duration := time.Since(started)
  if err != nil {
    return nil, "", false, duration, 0, err
  }
  if change == nil {
    return nil, serveModeUnchanged, false, duration, 0, nil
  }
  exportStarted := time.Now()
  var prepared *preparedShardProjection
  if change.full || s.graphStore == nil {
    prepared, err = s.prepareFullShardProjection()
  } else {
    prepared, err = s.prepareIncrementalShardProjection(change)
  }
  if err != nil {
    s.pending = change
    return nil, "", false, duration, time.Since(exportStarted), err
  }
  publish := prepared.publish
  return &preparedShardProjection{built: prepared.built, change: change, publish: func(ignored map[string]bool, compact bool) (*serveGraphSnapshot, *serveGraphStore, error) {
    snapshot, store, err := publish(ignored, compact)
    if err != nil {
      s.pending = change
      return nil, nil, err
    }
    s.graphStore = store
    s.pending = nil
    s.published = change
    return snapshot, store, nil
  }}, change.mode, true, duration, time.Since(exportStarted), nil
}

func (s *graphSession) prepareFullShardProjection() (*preparedShardProjection, error) {
  program := s.compiler.Program()
  built := graph.Build(program)
  graph.ApplyArtifacts(built, s.artifacts)
  texts := graph.SourceTexts(program)
  paths := graph.NewWirePaths(s.cwd, program.TSProgram.UseCaseSensitiveFileNames())
  provenance := s.provenance(texts)
  identity, origin, files, err := newServeGraphIdentity(paths, s.cwd, s.tsconfig, provenance)
  if err != nil {
    return nil, err
  }
  return &preparedShardProjection{built: built, publish: func(ignored map[string]bool, compact bool) (*serveGraphSnapshot, *serveGraphStore, error) {
    facts, err := graph.NewDumpFacts(built, paths, ignored, texts)
    if err != nil {
      return nil, nil, err
    }
    shards, sourceKeys, sourceFiles, err := openServeGraphShards(provenance, files, func(file string) ([]string, error) {
      return serveGraphReferences(program, paths, file)
    })
    if err != nil {
      return nil, nil, err
    }
    external, err := fillServeGraphShards(shards, facts)
    if err != nil {
      return nil, nil, err
    }
    if err := assignServeGraphDiagnostics(nil, nil, shards, graph.NewDiagnostics(program), sourceKeys); err != nil {
      return nil, nil, err
    }
    references := countServeGraphReferences(nil, shards)
    maps.DeleteFunc(external, func(id string, _ graph.DumpNode) bool { return references[id] == 0 })
    shards[externalServeGraphShardKey] = externalServeGraphShard(maps.Values(external))
    externalWireIDs, err := serveGraphExternalWireIDs(paths, built.Nodes)
    if err != nil {
      return nil, nil, err
    }
    snapshot, store, err := commitServeGraphSnapshot(identity, origin, s.graphStore, shards, references, compact)
    if err != nil {
      return nil, nil, err
    }
    store.sourceKeys = sourceKeys
    store.sourceFiles = sourceFiles
    store.externalNodes = external
    store.nodes = map[string]*graph.Node{}
    store.fileNodes = map[string][]string{}
    store.externalWireIDs = externalWireIDs
    store.addNodes(built.Nodes)
    store.pruneExternalNodes()
    store.implementationSources = built.ImplementationSources
    store.reverseDependencies = reverseGraphDependencies(program)
    store.extractedFiles = sortedSelectedFiles(authoredGraphFiles(program))
    return snapshot, store, nil
  }}, nil
}

func (s *graphSession) prepareIncrementalShardProjection(change *graphChange) (*preparedShardProjection, error) {
  prior := s.graphStore
  program := s.compiler.Program()
  selected := invalidatedGraphFiles(program, prior.reverseDependencies, change.files, change.publicFiles)
  if len(selected) == 0 {
    // A changed declaration or virtual input outside the authored graph can
    // alter external endpoints and global types. Rebuild when no exact source
    // owner can be established instead of publishing an empty semantic delta.
    change.mode = serveModeRebuild
    change.full = true
    return s.prepareFullShardProjection()
  }

  // Re-export edges can stamp a declaration owned by a forward dependency.
  // Include both the prior and next targets in the same replacement set, then
  // rebuild once more so every selected declaration is fresh before commit.
  addPriorExportTargets(selected, prior)
  expandPriorImplementationSources(selected, prior)
  var partial *graph.Graph
  for {
    files := sortedSelectedFiles(selected)
    partial = graph.BuildFiles(program, files, prior.nodes)
    expanded := false
    for id := range partial.ExportedTargets {
      file := graph.NodeFile(id)
      if file != "" && !selected[file] && graphSourceFile(program, file) != nil {
        selected[file] = true
        expanded = true
      }
    }
    for id := range partial.ImplementationSources {
      file := graph.NodeFile(id)
      if file != "" && !selected[file] && graphSourceFile(program, file) != nil {
        selected[file] = true
        expanded = true
      }
    }
    if !expanded {
      break
    }
    expandPriorImplementationSources(selected, prior)
  }

  // The artifacts belong to every generation, not only the full one. A partial
  // build re-resolves the outgoing facts of the files it selected, and a
  // citation of an artifact is one of them: without this, editing a declaration
  // that cites a document section rebuilds it with that edge missing, and the
  // client's graph loses a relation the full snapshot had. The nodes are added
  // again because a partial starts with only its selected files' nodes; they are
  // the same nodes under the same ids, so the store replaces like with like.
  graph.ApplyArtifacts(partial, s.artifacts)

  projectionFiles := maps.Clone(selected)
  for _, node := range partial.Nodes {
    projectionFiles[node.File] = true
    if node.ImplementationFile != "" {
      projectionFiles[node.ImplementationFile] = true
    }
  }
  for _, sources := range partial.ImplementationSources {
    for file := range sources {
      projectionFiles[file] = true
    }
  }
  texts := graph.SourceTextsForFiles(program, sortedSelectedFiles(projectionFiles))
  paths := graph.NewWirePaths(s.cwd, program.TSProgram.UseCaseSensitiveFileNames())
  return &preparedShardProjection{built: partial, publish: func(ignored map[string]bool, compact bool) (*serveGraphSnapshot, *serveGraphStore, error) {
    facts, err := graph.NewDumpFacts(partial, paths, ignored, texts)
    if err != nil {
      return nil, nil, err
    }
    shards := reopenServeGraphShards(prior, selected)
    for _, file := range change.files {
      source := shards[prior.sourceKeys[file]].Source
      source.Checker = graph.Digest(sha256.Sum256([]byte(program.SourceFile(file).Text())))
      source.Disk = s.diskDigests[file]
    }
    discovered, err := fillServeGraphShards(shards, facts)
    if err != nil {
      return nil, nil, err
    }
    // An edit can move the findings of a file it does not re-extract: a syntax
    // error withholds the type errors of the whole Program while it stands.
    if err := assignServeGraphDiagnostics(prior.shards, prior.reported, shards, graph.NewDiagnostics(program), prior.sourceKeys); err != nil {
      return nil, nil, err
    }
    references := countServeGraphReferences(prior, shards)
    external := movedServeGraphExternals(prior, discovered, references)
    if len(external) != 0 {
      shards[externalServeGraphShardKey] = externalServeGraphShard(func(yield func(graph.DumpNode) bool) {
        for id, node := range prior.externalNodes {
          if _, moved := external[id]; !moved && !yield(node) {
            return
          }
        }
        for _, node := range external {
          if node != nil && !yield(*node) {
            return
          }
        }
      })
    }
    externalWireIDs, err := serveGraphExternalWireIDs(paths, partial.Nodes)
    if err != nil {
      return nil, nil, err
    }
    snapshot, step, err := advanceServeGraphSnapshot(prior, shards, references, compact)
    if err != nil {
      return nil, nil, err
    }

    // Nothing below can fail, so the store never holds half a generation.
    prior.advance(snapshot, step)
    for id, node := range external {
      if node == nil {
        delete(prior.externalNodes, id)
      } else {
        prior.externalNodes[id] = *node
      }
    }
    for file := range selected {
      for _, id := range prior.fileNodes[file] {
        delete(prior.nodes, id)
      }
      delete(prior.fileNodes, file)
    }
    prior.addNodes(partial.Nodes)
    maps.Copy(prior.externalWireIDs, externalWireIDs)
    if len(external) != 0 || len(externalWireIDs) != 0 {
      prior.pruneExternalNodes()
    }
    maps.DeleteFunc(prior.implementationSources, func(id string, _ map[string]bool) bool {
      return selected[graph.NodeFile(id)]
    })
    maps.Copy(prior.implementationSources, partial.ImplementationSources)
    prior.extractedFiles = sortedSelectedFiles(selected)
    return snapshot, prior, nil
  }}, nil
}

// addNodes puts the nodes of a build into the endpoint index.
func (s *serveGraphStore) addNodes(nodes map[string]*graph.Node) {
  for id, node := range nodes {
    s.nodes[id] = node
    if !node.External && !graph.IsArtifactKind(node.Kind) {
      s.fileNodes[node.File] = append(s.fileNodes[node.File], id)
    }
  }
}

// pruneExternalNodes drops the external nodes no committed edge names.
func (s *serveGraphStore) pruneExternalNodes() {
  for id, wire := range s.externalWireIDs {
    if s.references[wire] == 0 {
      delete(s.nodes, id)
      delete(s.externalWireIDs, id)
    }
  }
}

// commitServeGraphSnapshot validates the complete shards of a full projection
// and makes them a generation. With a prior one, the transaction carries only
// the shards that differ from it.
func commitServeGraphSnapshot(
  identity serveGraphIdentity,
  origin graph.Provenance,
  prior *serveGraphStore,
  shards map[string]serveGraphShard,
  references map[string]int,
  compact bool,
) (*serveGraphSnapshot, *serveGraphStore, error) {
  keys := slices.Sorted(maps.Keys(shards))
  store := &serveGraphStore{
    identity:   identity,
    origin:     origin,
    shards:     make(map[string]committedServeGraphShard, len(shards)),
    keys:       keys,
    reported:   map[string]bool{},
    nodeOwners: map[string]string{},
    references: references,
  }
  upserts := []serveGraphShardUpsert{}
  for _, key := range keys {
    shard := shards[key]
    digest, encoded, err := encodeServeGraphShard(&shard)
    if err != nil {
      return nil, nil, err
    }
    store.shards[key] = committedServeGraphShard{digest: digest, shard: shard}
    store.combined.toggle(key, digest)
    store.report(key, shard)
    if prior == nil || prior.shards[key].digest != digest {
      upserts = append(upserts, serveGraphShardUpsert{Digest: digest, Shard: shard, encoded: encoded})
    }
  }
  if err := validateServeGraphShardHeaders(store.shards, origin.Universe); err != nil {
    return nil, nil, err
  }
  for _, key := range keys {
    shard := store.shards[key].shard
    if err := validateServeGraphShardContents(key, shard); err != nil {
      return nil, nil, err
    }
    for _, node := range shard.Nodes {
      if owner, exists := store.nodeOwners[node.ID]; exists {
        return nil, nil, fmt.Errorf("ttscgraph: node %s is owned by both %s and %s", node.ID, owner, key)
      }
      store.nodeOwners[node.ID] = key
    }
  }
  for _, key := range keys {
    if err := validateServeGraphShardEdges(key, store.shards[key].shard, func(id string) string { return store.nodeOwners[id] }); err != nil {
      return nil, nil, err
    }
  }
  deletes := []string{}
  if prior != nil {
    for _, key := range prior.keys {
      if _, exists := store.shards[key]; !exists {
        deletes = append(deletes, key)
      }
    }
  }
  var manifest []serveGraphShardReference
  if !compact {
    manifest = store.manifest(nil)
  }
  snapshot, err := newServeGraphSnapshot(identity, origin, prior, store.combined, manifest, upserts, deletes)
  if err != nil {
    return nil, nil, err
  }
  store.sequence = snapshot.Sequence
  store.generation = snapshot.Generation
  return snapshot, store, nil
}

// serveGraphStep is a validated change of a committed generation that has not
// been applied. An empty owner marks a node the generation loses, and a
// reference count is the change to the committed one.
type serveGraphStep struct {
  shards     map[string]committedServeGraphShard
  combined   serveGraphShardSet
  owners     map[string]string
  references map[string]int
}

// manifest lists the digest of every shard after step, which may be nil. It
// grows with the project, so only an answer that carries it asks for it.
func (s *serveGraphStore) manifest(step *serveGraphStep) []serveGraphShardReference {
  references := make([]serveGraphShardReference, 0, len(s.keys))
  for _, key := range s.keys {
    committed := s.shards[key]
    if step != nil {
      if replaced, exists := step.shards[key]; exists {
        committed = replaced
      }
    }
    references = append(references, serveGraphShardReference{Key: key, Digest: committed.digest})
  }
  return references
}

// report records whether a committed shard has findings.
func (s *serveGraphStore) report(key string, shard serveGraphShard) {
  if len(shard.Diagnostics) == 0 {
    delete(s.reported, key)
  } else {
    s.reported[key] = true
  }
}

// advanceServeGraphSnapshot validates replacements of the prior generation's
// shards. A retained shard was validated when it was committed, so a new
// contradiction needs a replaced shard, and the indexes tell whether one
// contradicts the rest. Nothing of the prior generation is changed here.
func advanceServeGraphSnapshot(
  prior *serveGraphStore,
  shards map[string]serveGraphShard,
  references map[string]int,
  compact bool,
) (*serveGraphSnapshot, *serveGraphStep, error) {
  step := &serveGraphStep{
    shards:     make(map[string]committedServeGraphShard, len(shards)),
    combined:   prior.combined,
    owners:     map[string]string{},
    references: references,
  }
  upserts := []serveGraphShardUpsert{}
  keys := slices.Sorted(maps.Keys(shards))
  for _, key := range keys {
    held, exists := prior.shards[key]
    if !exists {
      return nil, nil, fmt.Errorf("ttscgraph: graph shard %s is absent from the base generation", key)
    }
    shard := shards[key]
    if err := validateServeGraphShardInput(key, held.shard, shard); err != nil {
      return nil, nil, err
    }
    if err := validateServeGraphShardContents(key, shard); err != nil {
      return nil, nil, err
    }
    digest, encoded, err := encodeServeGraphShard(&shard)
    if err != nil {
      return nil, nil, err
    }
    step.shards[key] = committedServeGraphShard{digest: digest, shard: shard}
    for _, node := range held.shard.Nodes {
      step.owners[node.ID] = ""
    }
    if digest == held.digest {
      continue
    }
    step.combined.toggle(key, held.digest)
    step.combined.toggle(key, digest)
    upserts = append(upserts, serveGraphShardUpsert{Digest: digest, Shard: shard, encoded: encoded})
  }
  ownerOf := func(id string) string {
    if owner, staged := step.owners[id]; staged {
      return owner
    }
    return prior.nodeOwners[id]
  }
  for _, key := range keys {
    for _, node := range step.shards[key].shard.Nodes {
      if owner := ownerOf(node.ID); owner != "" {
        return nil, nil, fmt.Errorf("ttscgraph: node %s is owned by both %s and %s", node.ID, owner, key)
      }
      step.owners[node.ID] = key
    }
  }
  for _, key := range keys {
    if err := validateServeGraphShardEdges(key, step.shards[key].shard, ownerOf); err != nil {
      return nil, nil, err
    }
  }
  for id, owner := range step.owners {
    if owner == "" && prior.references[id]+references[id] != 0 {
      return nil, nil, fmt.Errorf("ttscgraph: removed node %s is still referenced by an unchanged shard", id)
    }
  }
  var manifest []serveGraphShardReference
  if !compact {
    manifest = prior.manifest(step)
  }
  snapshot, err := newServeGraphSnapshot(prior.identity, prior.origin, prior, step.combined, manifest, upserts, []string{})
  if err != nil {
    return nil, nil, err
  }
  return snapshot, step, nil
}

// advance applies a validated step.
func (s *serveGraphStore) advance(snapshot *serveGraphSnapshot, step *serveGraphStep) {
  s.sequence = snapshot.Sequence
  s.generation = snapshot.Generation
  s.combined = step.combined
  for key, committed := range step.shards {
    s.shards[key] = committed
    s.report(key, committed.shard)
  }
  for id, owner := range step.owners {
    if owner == "" {
      delete(s.nodeOwners, id)
    } else {
      s.nodeOwners[id] = owner
    }
  }
  for id, change := range step.references {
    if count := s.references[id] + change; count == 0 {
      delete(s.references, id)
    } else {
      s.references[id] = count
    }
  }
}

// newServeGraphSnapshot names a validated generation and what leads to it.
//
// A transaction with a manifest is named as shard protocol v1 defines it, by a
// digest over the manifest and the universe. A compact one has none, and is
// named by the digests of its shard set and its universe, which prove the same
// and do not grow with the project (samchon/ttsc#2694). Either name covers
// every shard, so a receiver that derives it holds the same generation.
func newServeGraphSnapshot(
  identity serveGraphIdentity,
  origin graph.Provenance,
  prior *serveGraphStore,
  combined serveGraphShardSet,
  manifest []serveGraphShardReference,
  upserts []serveGraphShardUpsert,
  deletes []string,
) (*serveGraphSnapshot, error) {
  compact := manifest == nil
  var generation string
  var err error
  if compact {
    generation, err = digestJSON(struct {
      Tsconfig     string         `json:"tsconfig"`
      Producer     graph.Producer `json:"producer"`
      Capabilities []string       `json:"capabilities"`
      Universe     string         `json:"universe"`
      Shards       string         `json:"shards"`
    }{
      Tsconfig:     identity.target,
      Producer:     origin.Producer,
      Capabilities: origin.Capabilities,
      Universe:     identity.universe,
      Shards:       hex.EncodeToString(combined[:]),
    })
  } else {
    generation, err = digestJSON(struct {
      Tsconfig     string                     `json:"tsconfig"`
      Producer     graph.Producer             `json:"producer"`
      Capabilities []string                   `json:"capabilities"`
      Universe     graph.Universe             `json:"universe"`
      Manifest     []serveGraphShardReference `json:"manifest"`
    }{
      Tsconfig:     identity.target,
      Producer:     origin.Producer,
      Capabilities: origin.Capabilities,
      Universe:     origin.Universe,
      Manifest:     manifest,
    })
  }
  if err != nil {
    return nil, err
  }
  snapshot := &serveGraphSnapshot{
    ProtocolVersion: graphSnapshotProtocolVersion,
    SchemaVersion:   graph.DumpSchemaVersion,
    Project:         identity.project,
    Tsconfig:        identity.target,
    Producer:        origin.Producer,
    Capabilities:    origin.Capabilities,
    Universe:        &origin.Universe,
    Sequence:        1,
    Generation:      generation,
    Upserts:         upserts,
    Deletes:         deletes,
    Manifest:        manifest,
  }
  if prior != nil {
    snapshot.Sequence = prior.sequence + 1
    snapshot.BaseSequence = prior.sequence
    snapshot.BaseGeneration = prior.generation
    if compact && prior.identity.universe == identity.universe {
      snapshot.Universe = nil
    }
  }
  return snapshot, nil
}

func validateServeGraphShardHeaders(shards map[string]committedServeGraphShard, universe graph.Universe) error {
  sources := map[string]string{}
  configs := map[string]string{}
  for key, committed := range shards {
    if key == "" || strings.ContainsRune(key, '\x00') || committed.shard.Key != key {
      return fmt.Errorf("ttscgraph: invalid graph shard identity: %q", key)
    }
    if committed.shard.Source != nil && committed.shard.Config != nil {
      return fmt.Errorf("ttscgraph: shard %s claims both a source and a config input", key)
    }
    if committed.shard.Config != nil && (len(committed.shard.Nodes) != 0 || len(committed.shard.Edges) != 0) {
      return fmt.Errorf("ttscgraph: config shard %s unexpectedly owns graph facts", key)
    }
    if committed.shard.Config != nil {
      if _, exists := configs[committed.shard.Config.File]; exists {
        return fmt.Errorf("ttscgraph: config input %s has more than one shard", committed.shard.Config.File)
      }
      configs[committed.shard.Config.File] = committed.shard.Config.Digest
    }
    if committed.shard.Source != nil {
      if owner, exists := sources[committed.shard.Source.File]; exists {
        return fmt.Errorf("ttscgraph: source input %s is owned by both %s and %s", committed.shard.Source.File, owner, key)
      }
      sources[committed.shard.Source.File] = key
    }
  }
  if len(configs) != len(universe.Configs) {
    return fmt.Errorf("ttscgraph: config shards do not cover the build universe")
  }
  for _, config := range universe.Configs {
    if configs[config.File] != config.Digest {
      return fmt.Errorf("ttscgraph: config shard disagrees with universe input %s", config.File)
    }
  }
  return nil
}

// validateServeGraphShardInput requires a replacement to describe the input of
// the shard it replaces. The digests of a source may move, a config's may not:
// a moved config makes another universe.
func validateServeGraphShardInput(key string, held, next serveGraphShard) error {
  same := next.Key == key &&
    (held.Source == nil) == (next.Source == nil) &&
    (held.Config == nil) == (next.Config == nil) &&
    (held.Source == nil || held.Source.File == next.Source.File) &&
    (held.Config == nil || *held.Config == *next.Config && len(next.Nodes) == 0 && len(next.Edges) == 0)
  if !same {
    return fmt.Errorf("ttscgraph: graph shard %s was replaced by one of another input", key)
  }
  return nil
}

func validateServeGraphShardEdges(key string, shard serveGraphShard, ownerOf func(string) string) error {
  for _, edge := range shard.Edges {
    if ownerOf(edge.From) != key {
      return fmt.Errorf("ttscgraph: shard %s does not own edge source %s", key, edge.From)
    }
    if ownerOf(edge.To) == "" {
      return fmt.Errorf("ttscgraph: edge target is absent from committed shards: %s", edge.To)
    }
  }
  return nil
}

func validateServeGraphShardContents(key string, shard serveGraphShard) error {
  if shard.Source != nil {
    for _, node := range shard.Nodes {
      if node.External || node.File != shard.Source.File {
        return fmt.Errorf("ttscgraph: source shard %s owns node %s from %s", key, node.ID, node.File)
      }
    }
    for _, diagnostic := range shard.Diagnostics {
      if diagnostic.File != shard.Source.File {
        return fmt.Errorf("ttscgraph: source shard %s owns diagnostic from %s", key, diagnostic.File)
      }
    }
    return nil
  }
  if len(shard.Edges) != 0 {
    return fmt.Errorf("ttscgraph: non-source shard %s unexpectedly owns edges", key)
  }
  if shard.Config != nil {
    for _, diagnostic := range shard.Diagnostics {
      if diagnostic.File != shard.Config.File {
        return fmt.Errorf("ttscgraph: config shard %s owns diagnostic from %s", key, diagnostic.File)
      }
    }
    return nil
  }
  // The metadata shard carries the nodes no program source owns: external
  // boundary leaves, and published artifacts. An artifact is not authored code
  // and has no source to be owned by — a Markdown document, a Prisma schema, or
  // nothing at all for an operation named by method and path — so the guard that
  // keeps authored declarations out of this shard has to name it explicitly
  // rather than treat "not external" as "authored".
  for _, node := range shard.Nodes {
    if !node.External && !graph.IsArtifactKind(graph.NodeKind(node.Kind)) {
      return fmt.Errorf("ttscgraph: metadata shard %s owns authored node %s", key, node.ID)
    }
  }
  for _, diagnostic := range shard.Diagnostics {
    if diagnostic.File != "" {
      return fmt.Errorf("ttscgraph: metadata shard %s owns diagnostic from %s", key, diagnostic.File)
    }
  }
  return nil
}

// serveGraphExternalWireIDs maps the external nodes of a build to the ids the
// committed edges name them by.
func serveGraphExternalWireIDs(paths *graph.WirePaths, nodes map[string]*graph.Node) (map[string]string, error) {
  wires := map[string]string{}
  for id, node := range nodes {
    if !node.External {
      continue
    }
    wire, err := paths.NodeID(id)
    if err != nil {
      return nil, err
    }
    wires[id] = wire
  }
  return wires, nil
}

// countServeGraphReferences tells how the edges of shards change the number of
// references to each target. Without a prior generation that is their number.
func countServeGraphReferences(prior *serveGraphStore, shards map[string]serveGraphShard) map[string]int {
  counts := map[string]int{}
  for key, shard := range shards {
    if prior != nil {
      for _, edge := range prior.shards[key].shard.Edges {
        counts[edge.To]--
      }
    }
    for _, edge := range shard.Edges {
      counts[edge.To]++
    }
  }
  return counts
}

// movedServeGraphExternals tells which external endpoints a step adds or
// changes, and by nil which ones lose their last reference. None means that
// the external shard stays as it is.
func movedServeGraphExternals(prior *serveGraphStore, discovered map[string]graph.DumpNode, references map[string]int) map[string]*graph.DumpNode {
  moved := map[string]*graph.DumpNode{}
  for id, node := range discovered {
    if prior.references[id]+references[id] == 0 {
      continue
    }
    if held, exists := prior.externalNodes[id]; !exists || !reflect.DeepEqual(held, node) {
      moved[id] = &node
    }
  }
  for id := range references {
    if _, exists := prior.externalNodes[id]; exists && prior.references[id]+references[id] == 0 {
      moved[id] = nil
    }
  }
  return moved
}

// openServeGraphShards makes the empty shards of a complete generation: one per
// source, one per config and the metadata shard. files leads from each raw input
// path to its wire path, and references names what a source resolved to.
func openServeGraphShards(
  provenance graph.Provenance,
  files map[string]string,
  references func(string) ([]string, error),
) (shards map[string]serveGraphShard, sourceKeys, sourceFiles map[string]string, err error) {
  shards = map[string]serveGraphShard{metadataServeGraphShardKey: emptyServeGraphShard(metadataServeGraphShardKey, nil)}
  sourceKeys = make(map[string]string, len(provenance.Sources))
  sourceFiles = make(map[string]string, len(provenance.Sources))
  for _, source := range provenance.Sources {
    file := files[source.File]
    key := sourceServeGraphShardKey(file)
    sourceKeys[source.File] = key
    if prior, exists := sourceFiles[key]; exists {
      // The provenance authenticated the bytes of both aliases. Retain both raw
      // input owners, but never combine distinct semantic resolution scopes.
      first, err := references(prior)
      if err != nil {
        return nil, nil, nil, err
      }
      second, err := references(source.File)
      if err != nil {
        return nil, nil, nil, err
      }
      if !slices.Equal(first, second) {
        return nil, nil, nil, fmt.Errorf("ttscgraph: source aliases %q and %q resolve their imports apart at %q", prior, source.File, file)
      }
      continue
    }
    sourceFiles[key] = source.File
    shards[key] = emptyServeGraphShard(key, &graph.SourceDigest{File: file, Checker: source.Checker, Disk: source.Disk})
  }
  for _, config := range provenance.Universe.Configs {
    file := files[config.File]
    key := configServeGraphShardKey(file)
    shard := emptyServeGraphShard(key, nil)
    shard.Config = &graph.FileDigest{File: file, Digest: config.Digest}
    shards[key] = shard
    // A config can be imported too. Its findings then belong to the source.
    if _, exists := sourceKeys[config.File]; !exists {
      sourceKeys[config.File] = key
    }
  }
  return shards, sourceKeys, sourceFiles, nil
}

// reopenServeGraphShards makes the empty shards of the selected files, and of
// the metadata every build describes anew.
func reopenServeGraphShards(prior *serveGraphStore, selected map[string]bool) map[string]serveGraphShard {
  shards := map[string]serveGraphShard{metadataServeGraphShardKey: emptyServeGraphShard(metadataServeGraphShardKey, nil)}
  for file := range selected {
    key := prior.sourceKeys[file]
    source := *prior.shards[key].shard.Source
    shards[key] = emptyServeGraphShard(key, &source)
  }
  return shards
}

// fillServeGraphShards gives each fact to the shard that owns it, and returns
// the external endpoints, which no source owns.
func fillServeGraphShards(shards map[string]serveGraphShard, facts graph.DumpFacts) (map[string]graph.DumpNode, error) {
  external := map[string]graph.DumpNode{}
  owners := map[string]string{}
  for _, node := range facts.Nodes {
    if node.External {
      external[node.ID] = node
      continue
    }
    // A published artifact is not owned by a program source: its file is a
    // Markdown document, a Prisma schema, or nothing at all for an operation
    // named only by method and path. It belongs to the metadata shard, which
    // carries the facts no source owns — and which the client exempts from the
    // ownership check for exactly that reason. Treating the node as
    // source-owned would fail the projection for any project that publishes
    // one.
    key := metadataServeGraphShardKey
    if !graph.IsArtifactKind(graph.NodeKind(node.Kind)) {
      key = sourceServeGraphShardKey(node.File)
      owners[node.ID] = key
    }
    shard, exists := shards[key]
    if !exists {
      return nil, fmt.Errorf("ttscgraph: node source is absent from shard manifest: %s", node.File)
    }
    shard.Nodes = append(shard.Nodes, node)
    shards[key] = shard
  }
  for _, edge := range facts.Edges {
    key, exists := owners[edge.From]
    if !exists {
      return nil, fmt.Errorf("ttscgraph: edge source node is absent from shard facts: %s", edge.From)
    }
    shard := shards[key]
    shard.Edges = append(shard.Edges, edge)
    shards[key] = shard
  }
  return external, nil
}

// assignServeGraphDiagnostics gives every shard the findings of its own file,
// and the metadata shard those without a file. diagnostics is the answer for
// the whole Program, so a shard it does not mention has none. base are the
// shards of the prior generation that shards replaces, and reported those of
// them with findings; one whose findings differ from those it carries joins
// shards. A shard without findings then and now is not visited.
func assignServeGraphDiagnostics(
  base map[string]committedServeGraphShard,
  reported map[string]bool,
  shards map[string]serveGraphShard,
  diagnostics []graph.Diagnostic,
  sourceKeys map[string]string,
) error {
  owned := map[string][]graph.Diagnostic{}
  for _, diagnostic := range diagnostics {
    key := metadataServeGraphShardKey
    if diagnostic.File != "" {
      // The owner carries the wire path of its file. Projecting the finding's
      // own path would resolve links on disk for every finding of every edit.
      key = sourceKeys[diagnostic.File]
      owner, replaced := shards[key]
      if !replaced {
        owner = base[key].shard
      }
      switch {
      case owner.Source != nil:
        diagnostic.File = owner.Source.File
      case owner.Config != nil:
        diagnostic.File = owner.Config.File
      default:
        return fmt.Errorf("ttscgraph: diagnostic source is absent from shard manifest: %s", diagnostic.File)
      }
    }
    owned[key] = append(owned[key], diagnostic)
  }
  assign := func(key string, shard serveGraphShard) {
    rows := owned[key]
    slices.SortFunc(rows, graph.CompareDiagnostics)
    if !slices.Equal(shard.Diagnostics, rows) {
      shard.Diagnostics = rows
      shards[key] = shard
    }
  }
  for key, shard := range shards {
    assign(key, shard)
  }
  for key := range owned {
    if _, replaced := shards[key]; !replaced {
      assign(key, base[key].shard)
    }
  }
  for key := range reported {
    if _, replaced := shards[key]; !replaced && owned[key] == nil {
      assign(key, base[key].shard)
    }
  }
  return nil
}

func externalServeGraphShard(nodes func(func(graph.DumpNode) bool)) serveGraphShard {
  shard := emptyServeGraphShard(externalServeGraphShardKey, nil)
  shard.Nodes = slices.AppendSeq(shard.Nodes, nodes)
  return shard
}

func normalizeServeGraphShard(shard *serveGraphShard) {
  if shard.Nodes == nil {
    shard.Nodes = []graph.DumpNode{}
  }
  if shard.Edges == nil {
    shard.Edges = []graph.DumpEdge{}
  }
  if shard.Diagnostics == nil {
    shard.Diagnostics = []graph.Diagnostic{}
  }
  sort.Slice(shard.Nodes, func(i, j int) bool { return shard.Nodes[i].ID < shard.Nodes[j].ID })
  sort.Slice(shard.Edges, func(i, j int) bool {
    if shard.Edges[i].From != shard.Edges[j].From {
      return shard.Edges[i].From < shard.Edges[j].From
    }
    if shard.Edges[i].To != shard.Edges[j].To {
      return shard.Edges[i].To < shard.Edges[j].To
    }
    return shard.Edges[i].Kind < shard.Edges[j].Kind
  })
  slices.SortFunc(shard.Diagnostics, graph.CompareDiagnostics)
}

func emptyServeGraphShard(key string, source *graph.SourceDigest) serveGraphShard {
  return serveGraphShard{
    Key:         key,
    Source:      source,
    Nodes:       []graph.DumpNode{},
    Edges:       []graph.DumpEdge{},
    Diagnostics: []graph.Diagnostic{},
  }
}

// encodeServeGraphShard normalizes shard and returns its JSON with the digest.
func encodeServeGraphShard(shard *serveGraphShard) (string, []byte, error) {
  normalizeServeGraphShard(shard)
  encoded, err := marshalWireJSON(shard)
  if err != nil {
    return "", nil, fmt.Errorf("ttscgraph: encode shard: %w", err)
  }
  sum := sha256.Sum256(encoded)
  return hex.EncodeToString(sum[:]), encoded, nil
}

// marshalWireJSON encodes value as a reader encodes it after parsing it, which
// is how the client proves a digest. encoding/json writes a byte that is no
// UTF-8 as the escape `\ufffd`, but U+FFFD itself, which that escape means, as
// the character (samchon/ttsc#2919).
func marshalWireJSON(value any) ([]byte, error) {
  const escape = `\ufffd`
  encoded, err := json.Marshal(value)
  if err != nil || !bytes.Contains(encoded, []byte(escape)) {
    return encoded, err
  }
  wire := make([]byte, 0, len(encoded))
  for index := 0; index < len(encoded); {
    width := 1
    if encoded[index] == '\\' {
      if bytes.HasPrefix(encoded[index:], []byte(escape)) {
        wire = append(wire, "\uFFFD"...)
        index += len(escape)
        continue
      }
      // The second byte of `\\` starts no escape of its own.
      width = 2
    }
    wire = append(wire, encoded[index:index+width]...)
    index += width
  }
  return wire, nil
}

func digestJSON(value any) (string, error) {
  encoded, err := marshalWireJSON(value)
  if err != nil {
    return "", fmt.Errorf("ttscgraph: encode shard digest: %w", err)
  }
  sum := sha256.Sum256(encoded)
  return hex.EncodeToString(sum[:]), nil
}

// newServeGraphIdentity projects what a generation shares with its successors.
// It returns the wire provenance without sources, and the wire path of every
// source and config by its raw path.
func newServeGraphIdentity(paths *graph.WirePaths, project, tsconfig string, provenance graph.Provenance) (serveGraphIdentity, graph.Provenance, map[string]string, error) {
  if !filepath.IsAbs(project) {
    return serveGraphIdentity{}, graph.Provenance{}, nil, fmt.Errorf("ttscgraph: project root must be absolute: %s", project)
  }
  wireProject, err := paths.Project()
  if err != nil {
    return serveGraphIdentity{}, graph.Provenance{}, nil, err
  }
  target := tsconfig
  if !filepath.IsAbs(target) {
    target = filepath.Join(project, target)
  }
  target, err = serveGraphFile(paths, filepath.Clean(target))
  if err != nil {
    return serveGraphIdentity{}, graph.Provenance{}, nil, err
  }
  origin, files, err := normalizeServeGraphProvenance(paths, provenance)
  if err != nil {
    return serveGraphIdentity{}, graph.Provenance{}, nil, err
  }
  universe, err := digestJSON(origin.Universe)
  if err != nil {
    return serveGraphIdentity{}, graph.Provenance{}, nil, err
  }
  return serveGraphIdentity{project: wireProject, target: target, universe: universe}, origin, files, nil
}

func normalizeServeGraphProvenance(paths *graph.WirePaths, provenance graph.Provenance) (graph.Provenance, map[string]string, error) {
  normalized := provenance
  normalized.Capabilities = append([]string{}, provenance.Capabilities...)
  normalized.Sources = nil
  files := make(map[string]string, len(provenance.Sources))
  sourceOwners := map[string]graph.SourceDigest{}
  for _, source := range provenance.Sources {
    file, err := serveGraphFile(paths, source.File)
    if err != nil {
      return graph.Provenance{}, nil, err
    }
    files[source.File] = file
    if previous, exists := sourceOwners[file]; exists {
      // The same resident Program can retain a reference spelling alongside
      // the resolver's physical spelling. The wire path resolves links, so the
      // two spell one file. They share it only with matching complete digests:
      // a link that moved between the two reads leaves different ones.
      if previous.Checker == "" || previous.Disk == "" ||
        source.Checker != previous.Checker || source.Disk != previous.Disk {
        return graph.Provenance{}, nil, fmt.Errorf("ttscgraph: source paths %q and %q collide at wire identity %q", previous.File, source.File, file)
      }
      continue
    }
    sourceOwners[file] = source
  }
  normalized.Universe.Configs = make([]graph.FileDigest, 0, len(provenance.Universe.Configs))
  configOwners := map[string]string{}
  for _, config := range provenance.Universe.Configs {
    file, err := serveGraphFile(paths, config.File)
    if err != nil {
      return graph.Provenance{}, nil, err
    }
    files[config.File] = file
    if previous, exists := configOwners[file]; exists {
      return graph.Provenance{}, nil, fmt.Errorf("ttscgraph: config paths %q and %q collide at wire identity %q", previous, config.File, file)
    }
    configOwners[file] = config.File
    normalized.Universe.Configs = append(normalized.Universe.Configs, graph.FileDigest{File: file, Digest: config.Digest})
  }
  normalized.Universe.Roots = make([]graph.RootFile, 0, len(provenance.Universe.Roots))
  for _, root := range provenance.Universe.Roots {
    config, err := serveGraphFile(paths, root.Config)
    if err != nil {
      return graph.Provenance{}, nil, err
    }
    file, err := serveGraphFile(paths, root.File)
    if err != nil {
      return graph.Provenance{}, nil, err
    }
    normalized.Universe.Roots = append(normalized.Universe.Roots, graph.RootFile{Config: config, File: file})
  }
  sort.Slice(normalized.Universe.Configs, func(i, j int) bool {
    return normalized.Universe.Configs[i].File < normalized.Universe.Configs[j].File
  })
  sort.Slice(normalized.Universe.Roots, func(i, j int) bool {
    if normalized.Universe.Roots[i].Config != normalized.Universe.Roots[j].Config {
      return normalized.Universe.Roots[i].Config < normalized.Universe.Roots[j].Config
    }
    return normalized.Universe.Roots[i].File < normalized.Universe.Roots[j].File
  })
  return normalized, files, nil
}

// A shard's key is its kind and its file. Its digest tells what it holds and
// the generation where it belongs, so a key that named either again would only
// make every edit a delete and an insert, and every manifest longer
// (samchon/ttsc#2667).
const (
  externalServeGraphShardKey = "0:external"
  metadataServeGraphShardKey = "0:metadata"
)

func sourceServeGraphShardKey(file string) string {
  if strings.HasPrefix(file, "bundled:///") {
    return "2:source:" + file
  }
  return "1:source:" + file
}

func configServeGraphShardKey(file string) string {
  return "3:config:" + file
}

func serveGraphFile(paths *graph.WirePaths, file string) (string, error) {
  relative, err := paths.File(file)
  if err != nil {
    return "", fmt.Errorf("ttscgraph: relativize shard source %s: %w", file, err)
  }
  return relative, nil
}

// invalidatedGraphFiles selects the files an edit can move: the changed ones,
// and every file that reaches a changed declaration shape through its imports.
// A shape that affects program-wide types reaches files that import nothing of
// it, so it selects the whole project (samchon/ttsc#2497).
func invalidatedGraphFiles(
  program *driver.Program,
  reverse map[string][]string,
  changed []string,
  publicChanged []string,
) map[string]bool {
  selected := map[string]bool{}
  for _, file := range changed {
    if graphSourceFile(program, file) == nil {
      return nil
    }
    selected[file] = true
  }
  pending := append([]string{}, publicChanged...)
  // A privately edited file is already selected but may still lie between a
  // public change and its consumers. Queue membership owns traversal separately
  // so selection cannot cut off the reverse semantic closure.
  queued := make(map[string]bool, len(pending))
  for _, file := range pending {
    queued[file] = true
  }
  for len(pending) > 0 {
    file := pending[0]
    pending = pending[1:]
    source := graphSourceFile(program, file)
    if source == nil {
      return nil
    }
    if globalinputs.AffectsProgramWideTypes(source) {
      return authoredGraphFiles(program)
    }
    selected[file] = true
    for _, dependent := range reverse[file] {
      if !queued[dependent] {
        queued[dependent] = true
        selected[dependent] = true
        pending = append(pending, dependent)
      }
    }
  }
  return selected
}

func authoredGraphFiles(program *driver.Program) map[string]bool {
  authored := map[string]bool{}
  for _, file := range program.SourceFiles() {
    if !graph.IsWorkspaceSourceFile(file) {
      continue
    }
    authored[string(file.FileName())] = true
  }
  return authored
}

func reverseGraphDependencies(program *driver.Program) map[string][]string {
  reverseSets := map[string]map[string]bool{}
  authored := map[string]bool{}
  authoredByPath := map[string]string{}
  for _, file := range program.SourceFiles() {
    if !graph.IsWorkspaceSourceFile(file) {
      continue
    }
    authored[string(file.FileName())] = true
    authoredByPath[string(shimast.SourceFilePathKey(file))] = string(file.FileName())
  }
  add := func(target, dependent string) {
    if !authored[target] || target == dependent {
      return
    }
    values := reverseSets[target]
    if values == nil {
      values = map[string]bool{}
      reverseSets[target] = values
    }
    values[dependent] = true
  }
  for _, source := range program.SourceFiles() {
    if !graph.IsWorkspaceSourceFile(source) {
      continue
    }
    for _, referencedPath := range shimcompiler.GetReferencedFilePaths(program.TSProgram, source) {
      if target, ok := authoredByPath[string(referencedPath)]; ok {
        add(target, string(source.FileName()))
      }
    }
  }
  reverse := map[string][]string{}
  for target, dependents := range reverseSets {
    values := make([]string, 0, len(dependents))
    for dependent := range dependents {
      values = append(values, dependent)
    }
    sort.Strings(values)
    reverse[target] = values
  }
  return reverse
}

// serveGraphReferences names the files the references of file resolved to.
func serveGraphReferences(program *driver.Program, paths *graph.WirePaths, file string) ([]string, error) {
  references := []string{}
  for _, reference := range shimcompiler.GetReferencedFilePaths(program.TSProgram, program.SourceFile(file)) {
    target := program.TSProgram.GetSourceFileByPath(shimtspath.PathKey(reference))
    if target == nil {
      continue
    }
    wire, err := serveGraphFile(paths, string(target.FileName()))
    if err != nil {
      return nil, err
    }
    references = append(references, wire)
  }
  sort.Strings(references)
  return references, nil
}

// graphSourceFile borrows the compiler's resident index instead of enumerating
// the entire program for every file in an invalidated closure. The exact source
// spelling and authored-source boundary remain the shard ownership coordinates.
func graphSourceFile(program *driver.Program, file string) *shimast.SourceFile {
  source := program.SourceFile(file)
  if graph.IsWorkspaceSourceFile(source) && string(source.FileName()) == file {
    return source
  }
  return nil
}

func sortedSelectedFiles(selected map[string]bool) []string {
  files := make([]string, 0, len(selected))
  for file := range selected {
    files = append(files, file)
  }
  sort.Strings(files)
  return files
}

func addPriorExportTargets(selected map[string]bool, prior *serveGraphStore) {
  for file := range maps.Clone(selected) {
    for _, edge := range prior.shards[prior.sourceKeys[file]].shard.Edges {
      if edge.Kind != "exports" {
        continue
      }
      // Only a source shard leads to a file; an external target has none.
      if target, ok := prior.sourceFiles[prior.nodeOwners[edge.To]]; ok {
        selected[target] = true
      }
    }
  }
}

func expandPriorImplementationSources(selected map[string]bool, prior *serveGraphStore) {
  for {
    expanded := false
    for id, sources := range prior.implementationSources {
      owner := graph.NodeFile(id)
      affected := selected[owner]
      if !affected {
        for source := range sources {
          if selected[source] {
            affected = true
            break
          }
        }
      }
      if !affected {
        continue
      }
      if owner != "" && !selected[owner] {
        selected[owner] = true
        expanded = true
      }
      for source := range sources {
        if !selected[source] {
          selected[source] = true
          expanded = true
        }
      }
    }
    if !expanded {
      return
    }
  }
}
