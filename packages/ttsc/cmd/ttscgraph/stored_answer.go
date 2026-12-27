package main

import (
  "bytes"
  "crypto/rand"
  "crypto/sha256"
  "encoding/binary"
  "encoding/gob"
  "encoding/hex"
  "encoding/json"
  "io/fs"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "sync/atomic"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/configloaderscratch"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

const (
  // storedAnswersDirectory holds the files of an installation's projects and
  // nothing else. `ttsc clean` removes it by this name.
  storedAnswersDirectory = "ttsc-graphs"
  // storedAnswersAge is how long a file stays after its last use.
  storedAnswersAge = 30 * 24 * time.Hour
  // storedAnswersStaging starts the name of a file that is being written, and
  // one of this age belongs to no running writer.
  storedAnswersStaging    = "stage-"
  storedAnswersStagingAge = time.Hour
)

// storedAnswers keeps what one project's server last answered, with everything
// that proves it, so that the next server sends it again instead of loading an
// unchanged project (samchon/ttsc#2740). A nil value stores nothing.
//
// The file is a sequence of steps. The first is a whole answer, and each later
// one is what a transaction changed, so that storing an edit costs what the edit
// touched. A reader stops at the first damaged step. Several servers of one
// project may write the file, so it passes over each step that does not follow
// from what it has read so far.
//
// Nothing here decides that an answer is right. The reader compares every input
// with the disk by content, so a wrong or older file only costs the time to read
// it, and an error in writing one is not reported.
type storedAnswers struct {
  path     string
  cwd      string
  tsconfig string
  host     serveHost
  options  driver.LoadProgramOptions

  // generation names the answer the file ends with, and is empty without one.
  // settings are those of its proof, and first and size the bytes of the first
  // step and of all.
  generation  string
  settings    [sha256.Size]byte
  first, size int
}

// storedStep is one step of the file. The bytes of its shards follow it.
type storedStep struct {
  // Executable is the build that wrote the step.
  Executable string

  // Base is the generation the step leads from, and is empty in the first.
  Base       string
  Generation string

  // Settings names what Proof says beside the sources. Two servers can give one
  // generation under different settings, and a step belongs to its own.
  Settings [sha256.Size]byte

  // Whole tells that Proof replaces the one before. Otherwise it holds only the
  // sources the step moved, and the settings stay.
  Whole   bool
  Proof   storedProof
  Shards  []storedShard
  Deletes []string
}

// storedProof is the state a session compares the disk with, and what the
// shards of an answer do not say about it.
type storedProof struct {
  Artifacts [sha256.Size]byte
  Configs   map[string][sha256.Size]byte
  Inputs    map[string]diskState
  Sources   map[string][sha256.Size]byte
  Roots     []string
  Ignored   map[string]bool
  Folders   map[string]string

  Project  string
  Target   string
  Universe string

  // Origin is the JSON of the provenance, which keeps an empty list apart from
  // an absent one.
  Origin []byte
}

// settings names everything but the sources, which a generation covers.
func (p storedProof) settings() ([sha256.Size]byte, error) {
  p.Sources, p.Ignored, p.Folders = nil, nil, nil
  encoded, err := json.Marshal(p)
  return sha256.Sum256(encoded), err
}

type storedShard struct {
  Key    string
  Digest string
  Size   int

  // encoded is not a part of the step but follows it.
  encoded []byte
}

// storedAnswer is an answer that was read back.
type storedAnswer struct {
  generation string
  settings   [sha256.Size]byte
  proof      storedProof
  shards     map[string]storedShard

  // cut tells that the file goes on with what cannot be read.
  cut bool
}

// openStoredAnswers selects the file of a project, or returns nil when the
// answer depends on more than its proof names: compiler arguments, plugins,
// artifacts given at the start, and files the compiler reads from elsewhere than
// the disk. No proof names the code of a content mapper either, and only a
// compiler argument permits one to run.
func openStoredAnswers(cwd, tsconfig string, artifacts []graph.Artifact, host serveHost, options driver.LoadProgramOptions) *storedAnswers {
  if host.executable == "" || len(artifacts) != 0 || options.TsgoArgs != nil {
    return nil
  }
  for _, name := range []string{
    driver.TsgoArgsEnv,
    driver.LinkedPluginsEnv,
    "TTSC_COMPILATION_SNAPSHOT",
    "TTSC_PRIVATE_CONFIG_OVERLAY",
  } {
    if host.environment != nil && host.environment(name) != "" {
      return nil
    }
  }
  directory := configloaderscratch.InstallationTemp(filepath.Join(cwd, "tsconfig.json"))
  if directory == "" {
    return nil
  }
  project := sha256.Sum256([]byte(cwd + "\x00" + tsconfig))
  return &storedAnswers{
    path:     filepath.Join(directory, storedAnswersDirectory, hex.EncodeToString(project[:16])),
    cwd:      cwd,
    tsconfig: tsconfig,
    host:     host,
    options:  options,
  }
}

// restore is a session that answers from the file, or nil when the disk or the
// artifact set of the request does not prove that the answer still holds.
//
// It asks what an unchanged request asks. A resident session trusts metadata
// that it recorded itself; this one reads the content of every input.
func (a *storedAnswers) restore(named *string) *graphSession {
  if a == nil {
    return nil
  }
  answer := a.load()
  if answer == nil {
    return nil
  }
  proof := &answer.proof
  session := unloadedGraphSession(a.cwd, a.tsconfig, a.options)
  session.takeHost(a.host)
  if _, err := session.adoptArtifacts(named); err != nil || session.artifactsDigest != proof.Artifacts {
    return nil
  }
  fs := driver.DefaultFS()
  root, _, err := driver.ParseTSConfig(fs, a.cwd, a.tsconfig, driver.DefaultHost(a.cwd, fs), nil)
  if err != nil || root == nil {
    return nil
  }
  configs, err := referencedConfigs(fs, root, nil)
  if err != nil || !slices.Equal(projectRootFilesFromConfigs(configs, false), proof.Roots) {
    return nil
  }
  session.disk = newDiskWitness(a.cwd)
  session.disk.begin()
  if !session.disk.holds(proof.Configs) || diskStatesChanged(session.disk, proof.Inputs) ||
    !session.disk.holds(proof.Sources) || !session.ignored.confirm(proof.Ignored, proof.Folders) {
    return nil
  }
  store, err := answer.store()
  if err != nil {
    return nil
  }
  session.configs = configs
  session.configHashes = proof.Configs
  session.auxStates = proof.Inputs
  session.sourceHashes = proof.Sources
  session.rootFiles = proof.Roots
  session.initialized = true
  session.graphStore = store
  session.restored = answer
  a.generation, a.settings = answer.generation, answer.settings
  if answer.cut {
    // No reader would get to a step behind it.
    a.replace(answer.whole(a.host.executable))
  }
  if directory := a.openDirectory(false); directory != nil {
    now := time.Now()
    _ = directory.Chtimes(filepath.Base(a.path), now, now)
    directory.Close()
  }
  return session
}

// store is the committed generation as far as an unloaded session needs it: to
// name it again, and to tell a later one what differs.
func (a *storedAnswer) store() (*serveGraphStore, error) {
  store := &serveGraphStore{
    identity: serveGraphIdentity{project: a.proof.Project, target: a.proof.Target, universe: a.proof.Universe},
    shards:   make(map[string]committedServeGraphShard, len(a.shards)),
    keys:     slices.Sorted(maps.Keys(a.shards)),
  }
  if err := json.Unmarshal(a.proof.Origin, &store.origin); err != nil {
    return nil, err
  }
  for key, shard := range a.shards {
    store.shards[key] = committedServeGraphShard{digest: shard.Digest}
    store.combined.toggle(key, shard.Digest)
  }
  return store, nil
}

// publish is the first transaction of store, as a fresh build of it would send.
func (a *storedAnswer) publish(store *serveGraphStore, compact bool) (*serveGraphSnapshot, error) {
  upserts := make([]serveGraphShardUpsert, 0, len(store.keys))
  for _, key := range store.keys {
    shard := a.shards[key]
    upserts = append(upserts, serveGraphShardUpsert{Digest: shard.Digest, Shard: serveGraphShard{Key: key}, encoded: shard.encoded})
  }
  var manifest []serveGraphShardReference
  if !compact {
    manifest = store.manifest(nil)
  }
  snapshot, err := newServeGraphSnapshot(store.identity, store.origin, nil, store.combined, manifest, upserts, []string{})
  if err != nil {
    return nil, err
  }
  store.sequence = snapshot.Sequence
  store.generation = snapshot.Generation
  return snapshot, nil
}

// record stores a transaction that session has published. A first one makes a
// new file unless the file holds it, and any other is added to the end.
func (a *storedAnswers) record(session *graphSession, snapshot *serveGraphSnapshot) {
  if a == nil || snapshot.BaseGeneration != "" && snapshot.BaseGeneration != a.generation ||
    snapshot.BaseGeneration == "" && snapshot.Generation == a.generation {
    return
  }
  step := storedStep{
    Executable: a.host.executable,
    Base:       snapshot.BaseGeneration,
    Generation: snapshot.Generation,
    Whole:      snapshot.BaseGeneration == "" || session.published.full,
    Deletes:    snapshot.Deletes,
  }
  if step.Whole {
    origin, err := json.Marshal(session.graphStore.origin)
    if err != nil {
      return
    }
    identity := session.graphStore.identity
    step.Proof = storedProof{
      Artifacts: session.artifactsDigest,
      Configs:   session.configHashes,
      Inputs:    session.auxStates,
      Sources:   session.sourceHashes,
      Roots:     session.rootFiles,
      Ignored:   session.ignored.files,
      Folders:   session.ignored.folders,
      Project:   identity.project,
      Target:    identity.target,
      Universe:  identity.universe,
      Origin:    origin,
    }
    if step.Settings, err = step.Proof.settings(); err != nil {
      return
    }
  } else {
    step.Settings = a.settings
    step.Proof = storedProof{Sources: map[string][sha256.Size]byte{}, Ignored: map[string]bool{}}
    for _, file := range session.published.files {
      step.Proof.Sources[file] = session.sourceHashes[file]
    }
    for _, source := range session.ignored.answered {
      step.Proof.Ignored[source] = session.ignored.files[source]
    }
  }
  for _, upsert := range snapshot.Upserts {
    step.Shards = append(step.Shards, storedShard{Key: upsert.Shard.Key, Digest: upsert.Digest, encoded: upsert.encoded})
  }
  if step.Base == "" {
    a.replace(step)
    return
  }
  a.append(step)
  if a.size > 2*a.first {
    // The steps hold more than the answer does. Writing it whole costs what they
    // cost together. Another server can have made the file its own; then this
    // one stops, as its steps lead nowhere.
    if answer := a.load(); answer != nil && answer.generation == a.generation && answer.settings == a.settings {
      a.replace(answer.whole(a.host.executable))
    } else {
      a.generation = ""
    }
  }
}

// whole is the answer as a first step.
func (a *storedAnswer) whole(executable string) storedStep {
  step := storedStep{Executable: executable, Generation: a.generation, Settings: a.settings, Whole: true, Proof: a.proof}
  for _, key := range slices.Sorted(maps.Keys(a.shards)) {
    step.Shards = append(step.Shards, a.shards[key])
  }
  return step
}

// openDirectory pins the graph directory for one operation. InstallationTemp
// supplied its physical parent, but a later request can find a link anywhere
// in its place (#3453). Only replacement can create a directory or a file.
// A hard link would also send an append or a timestamp to another owner's file.
func (a *storedAnswers) openDirectory(create bool) *os.Root {
  parent := filepath.Dir(filepath.Dir(a.path))
  installation, err := os.OpenRoot(parent)
  if err != nil {
    return nil
  }
  defer installation.Close()
  if diskRealpath(parent) != parent {
    return nil
  }
  if create {
    if err := installation.Mkdir(storedAnswersDirectory, 0o755); err != nil && !os.IsExist(err) {
      return nil
    }
  }
  entry, err := installation.Lstat(storedAnswersDirectory)
  if err != nil || !entry.IsDir() {
    return nil
  }
  directory, err := installation.OpenRoot(storedAnswersDirectory)
  if err != nil {
    return nil
  }
  file, err := directory.Lstat(filepath.Base(a.path))
  if create && os.IsNotExist(err) || err == nil && file.Mode().IsRegular() && readLinkMetadata(a.path).links == 1 {
    return directory
  }
  directory.Close()
  return nil
}

// replace writes a file of one whole answer, and ends the files no server uses
// any more. A reader sees the old file or the new one.
func (a *storedAnswers) replace(step storedStep) {
  a.generation = ""
  directory := a.openDirectory(true)
  if directory == nil {
    return
  }
  defer directory.Close()
  name := storedAnswersStaging + rand.Text()
  staging, err := directory.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
  if err != nil {
    return
  }
  size, err := writeStoredStep(staging, step)
  if closeErr := staging.Close(); err == nil {
    err = closeErr
  }
  if err == nil {
    err = directory.Rename(name, filepath.Base(a.path))
  }
  if err != nil {
    _ = directory.Remove(name)
    return
  }
  a.generation, a.settings, a.first, a.size = step.Generation, step.Settings, size, size
  a.prune(directory, time.Now())
}

// append adds step to the file. After a failure the file is not written again
// until a first answer, because no reader would get past the damaged step.
func (a *storedAnswers) append(step storedStep) {
  a.generation = ""
  directory := a.openDirectory(false)
  if directory == nil {
    return
  }
  defer directory.Close()
  file, err := directory.OpenFile(filepath.Base(a.path), os.O_WRONLY|os.O_APPEND, 0)
  if err != nil {
    return
  }
  size, err := writeStoredStep(file, step)
  if closeErr := file.Close(); err != nil || closeErr != nil {
    return
  }
  a.generation, a.settings = step.Generation, step.Settings
  a.size += size
}

// prune removes the files in directory that no server used for a month and what
// killed writers left. Removing one still in use costs its next server a build.
func (a *storedAnswers) prune(directory *os.Root, now time.Time) {
  entries, err := fs.ReadDir(directory.FS(), ".")
  if err != nil {
    return
  }
  for _, entry := range entries {
    limit := storedAnswersAge
    if strings.HasPrefix(entry.Name(), storedAnswersStaging) {
      limit = storedAnswersStagingAge
    }
    if info, err := entry.Info(); err == nil && info.Mode().IsRegular() && now.Sub(info.ModTime()) >= limit {
      _ = directory.Remove(entry.Name())
    }
  }
}

// storedStepFrame is the length and the hash before each step.
const storedStepFrame = 8 + sha256.Size

// writeStoredStep writes a step with its shards in one call, so that two servers
// that add to a file do not mix their bytes, and returns the size.
func writeStoredStep(file *os.File, step storedStep) (int, error) {
  size := 0
  for index := range step.Shards {
    step.Shards[index].Size = len(step.Shards[index].encoded)
    size += step.Shards[index].Size
  }
  var body bytes.Buffer
  body.Write(make([]byte, storedStepFrame))
  if err := gob.NewEncoder(&body).Encode(step); err != nil {
    return 0, err
  }
  header := body.Bytes()[storedStepFrame:]
  hash := sha256.Sum256(header)
  binary.LittleEndian.PutUint64(body.Bytes(), uint64(len(header)))
  copy(body.Bytes()[8:], hash[:])
  body.Grow(size)
  for _, shard := range step.Shards {
    body.Write(shard.encoded)
  }
  return file.Write(body.Bytes())
}

// readStoredStep takes the first step off content, and reports whether it is
// complete. The digests of its shards are not compared yet.
func readStoredStep(content []byte) (step storedStep, rest []byte, complete bool) {
  if len(content) < storedStepFrame {
    return step, nil, false
  }
  length, hash := binary.LittleEndian.Uint64(content), content[8:storedStepFrame]
  rest = content[storedStepFrame:]
  if length > uint64(len(rest)) {
    return step, nil, false
  }
  header := rest[:length]
  rest = rest[length:]
  if actual := sha256.Sum256(header); !bytes.Equal(actual[:], hash) {
    return step, nil, false
  }
  if err := gob.NewDecoder(bytes.NewReader(header)).Decode(&step); err != nil {
    return step, nil, false
  }
  // Even an empty collection has a map in the writer. A missing one could
  // omit an input check or leave an edit without a destination for its rows.
  proof := &step.Proof
  if step.Generation == "" || proof.Sources == nil || proof.Ignored == nil ||
    step.Whole && (proof.Configs == nil || proof.Inputs == nil || proof.Folders == nil) {
    return step, nil, false
  }
  for index := range step.Shards {
    shard := &step.Shards[index]
    if shard.Size <= 0 || shard.Size > len(rest) {
      return step, nil, false
    }
    shard.encoded, rest = rest[:shard.Size:shard.Size], rest[shard.Size:]
  }
  return step, rest, true
}

// load reads the last answer of the file, or nil when it holds none of this
// build or a damaged one.
func (a *storedAnswers) load() *storedAnswer {
  directory := a.openDirectory(false)
  if directory == nil {
    return nil
  }
  content, err := directory.ReadFile(filepath.Base(a.path))
  directory.Close()
  if err != nil {
    return nil
  }
  a.first, a.size = 0, len(content)
  var answer *storedAnswer
  rest := content
  for len(rest) != 0 {
    step, next, complete := readStoredStep(rest)
    if !complete {
      break
    }
    rest = next
    if answer == nil {
      // A reload can carry a whole proof but only the shards that changed.
      // Only a step with no base supplies the complete graph (#3452).
      if step.Executable != a.host.executable || !step.Whole || step.Base != "" {
        return nil
      }
      a.first = len(content) - len(next)
      answer = &storedAnswer{shards: make(map[string]storedShard, len(step.Shards))}
    } else if step.Executable != a.host.executable || step.Base != answer.generation ||
      !step.Whole && step.Settings != answer.settings {
      continue
    }
    answer.advance(step)
  }
  if answer == nil {
    return nil
  }
  answer.cut = len(rest) != 0
  shards := slices.Collect(maps.Values(answer.shards))
  var damaged atomic.Bool
  forEachConcurrently(len(shards), func(index int) {
    if sum := sha256.Sum256(shards[index].encoded); hex.EncodeToString(sum[:]) != shards[index].Digest {
      damaged.Store(true)
    }
  })
  if damaged.Load() {
    return nil
  }
  return answer
}

// advance applies a step that leads from the answer.
func (a *storedAnswer) advance(step storedStep) {
  a.generation, a.settings = step.Generation, step.Settings
  if step.Whole {
    a.proof = step.Proof
  } else {
    maps.Copy(a.proof.Sources, step.Proof.Sources)
    maps.Copy(a.proof.Ignored, step.Proof.Ignored)
  }
  for _, key := range step.Deletes {
    delete(a.shards, key)
  }
  for _, shard := range step.Shards {
    a.shards[shard.Key] = shard
  }
}
