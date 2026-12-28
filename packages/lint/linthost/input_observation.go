package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "path/filepath"
  "slices"
  "sync"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

const observedDirectoryDigest = configevaluations.DirectoryDigest

// inputProofFailure names the reason one observed key cannot authorize reuse.
// Empty means no recorded failure, not proof that the key was observed.
type inputProofFailure string

const (
  inputProofAccessibleEntriesChanged inputProofFailure = "accessible-entries-changed"
  inputProofContentChanged           inputProofFailure = "content-changed"
  inputProofContentUnavailable       inputProofFailure = "content-unavailable"
  inputProofDirectoryExistsChanged   inputProofFailure = "directory-exists-changed"
  inputProofFileExistsChanged        inputProofFailure = "file-exists-changed"
  inputProofInvalidPath              inputProofFailure = "invalid-path"
  inputProofPredicateConflict        inputProofFailure = "predicate-conflict"
  inputProofResolutionChanged        inputProofFailure = "resolution-changed"
  inputProofRealpathChanged          inputProofFailure = "realpath-changed"
  inputProofRealpathUnavailable      inputProofFailure = "realpath-unavailable"
  inputProofStatChanged              inputProofFailure = "stat-changed"
  inputProofUnobserved               inputProofFailure = "unobserved"
  inputProofUnsupportedInputKind     inputProofFailure = "unsupported-input-kind"
)

// Lint publishes its observations in the types of the driver, which reads them
// when both share a host. One reader in TypeScript takes the answers of either.
type (
  transformInputReadObservation     = driver.TransformInputReadObservation
  transformInputRealpathObservation = driver.TransformInputRealpathObservation
  transformInputEntriesObservation  = driver.TransformInputEntriesObservation
  transformInputObservation         = driver.TransformInputObservation
  nativeInputPredicate              = driver.NativeInputPredicate
)

// observedInput keeps partial predicates beside a sticky failure so a later
// matching answer cannot erase an earlier within-generation contradiction.
type observedInput struct {
  failure inputProofFailure
  proof   transformInputObservation
}

// inputObservationFS records the predicates actually returned through the
// compiler filesystem. ReadFile hashes returned compiler text, not raw disk
// bytes. Publication can retain those construction-time answers without
// attaching post-compile filesystem answers to an earlier Program.
// Its maps retain one record per canonical observed key until the Program is
// released; returned listing/text sizes still determine retained bytes.
type inputObservationFS struct {
  vfs.FS
  caseSensitivity      shimtspath.CaseSensitivity
  mu                   sync.Mutex
  observations         map[string]observedInput
  observationOrder     []string
  observationSpellings map[string]string
}

// newInputObservationFS borrows the supplied VFS and its actual case policy.
// Each constructor call starts an empty ledger rather than a historical cache.
func newInputObservationFS(inner vfs.FS) *inputObservationFS {
  return &inputObservationFS{
    FS:                   inner,
    caseSensitivity:      vfs.CaseSensitivityOf(inner),
    observations:         map[string]observedInput{},
    observationSpellings: map[string]string{},
  }
}

// FileExists records the returned existence answer; a true answer additionally
// records the same VFS's identity spelling without inventing file contents.
func (fs *inputObservationFS) FileExists(path shimtspath.RootedFilePath) bool {
  exists := fs.FS.FileExists(path)
  proof := transformInputObservation{FileExists: boolPointer(exists)}
  if exists {
    // Existence participates in resolution, but only ReadFile returns bytes
    // that can influence the resident Program. Do not duplicate every
    // resolver probe with an eager file read.
    proof.Realpath = fs.currentRealpath(shimtspath.RootedPath(path))
  }
  fs.observe(string(path), observedInput{proof: proof})
  return exists
}

// ReadFile hashes the text actually returned by the compiler VFS. A failed read
// records failure without hashing a second read or guessing the path's kind.
func (fs *inputObservationFS) ReadFile(path shimtspath.RootedFilePath) (string, bool) {
  contents, ok := fs.FS.ReadFile(path)
  if ok {
    digest := sha256.Sum256([]byte(contents))
    hash := hex.EncodeToString(digest[:])
    fs.observe(string(path), observedInput{
      proof: transformInputObservation{
        ReadFile: &transformInputReadObservation{OK: true, Hash: hash},
        Realpath: fs.currentRealpath(shimtspath.RootedPath(path)),
      },
    })
  } else {
    fs.observe(string(path), observedInput{
      proof: transformInputObservation{
        ReadFile: &transformInputReadObservation{OK: false},
      },
    })
  }
  return contents, ok
}

// DirectoryExists records existence independently of FileExists, since a
// false file predicate and a true directory predicate are compatible.
func (fs *inputObservationFS) DirectoryExists(path shimtspath.RootedDirectoryPath) bool {
  exists := fs.FS.DirectoryExists(path)
  proof := transformInputObservation{DirectoryExists: boolPointer(exists)}
  if exists {
    proof.Realpath = fs.currentRealpath(shimtspath.RootedPath(path))
  }
  fs.observe(string(path), observedInput{proof: proof})
  return exists
}

// GetAccessibleEntries copies the returned lists before retaining them so the
// caller cannot mutate the witness. It does not add an unconsumed traversal.
//
// Beside the names it records which directories are links, as the driver does:
// the compiler walks into a real directory and stops at a link to one it has
// seen, so the same names can lead to other files. The links stay nil when the
// adapter told nothing about them, and are empty when it knows there is none.
func (fs *inputObservationFS) GetAccessibleEntries(path shimtspath.RootedDirectoryPath) vfs.Entries {
  entries := fs.FS.GetAccessibleEntries(path)
  var links []string
  if entries.Symlinks != nil {
    links = []string{}
    if len(entries.Symlinks) != 0 {
      for _, name := range entries.Directories {
        if _, linked := entries.Symlinks[name]; linked {
          links = append(links, name)
        }
      }
    }
  }
  fs.observe(string(path), observedInput{
    proof: transformInputObservation{
      AccessibleEntries: &transformInputEntriesObservation{
        Directories: append([]string{}, entries.Directories...),
        Files:       append([]string{}, entries.Files...),
      },
      DirectoryLinks: links,
    },
  })
  return entries
}

// Stat records the supplied VFS's nil/file/directory distinction and its
// identity spelling for existing objects, preserving the returned FileInfo.
func (fs *inputObservationFS) Stat(path shimtspath.RootedPath) vfs.FileInfo {
  info := fs.FS.Stat(path)
  kind := "missing"
  if info == nil {
    fs.observe(string(path), observedInput{
      proof: transformInputObservation{Stat: &kind},
    })
  } else if info.IsDir() {
    kind = "directory"
    fs.observe(string(path), observedInput{
      proof: transformInputObservation{
        Stat:     &kind,
        Realpath: fs.currentRealpath(path),
      },
    })
  } else {
    kind = "file"
    fs.observe(string(path), observedInput{
      proof: transformInputObservation{
        Stat:     &kind,
        Realpath: fs.currentRealpath(path),
      },
    })
  }
  return info
}

// Realpath records the adapter's answer and returns it unchanged; a lexical
// fallback remains an adapter answer, not separately proven physical identity.
func (fs *inputObservationFS) Realpath(path shimtspath.RootedPath) shimtspath.RootedPath {
  realpath := fs.FS.Realpath(path)
  fs.observe(string(path), observedInput{
    proof: transformInputObservation{Realpath: realpathObservation(string(realpath))},
  })
  return realpath
}

// currentRealpath obtains the identity predicate beside an existing-object
// query without routing that supporting call back through the observer.
func (fs *inputObservationFS) currentRealpath(path shimtspath.RootedPath) *transformInputRealpathObservation {
  return realpathObservation(string(fs.FS.Realpath(path)))
}

// realpathObservation distinguishes an empty adapter result from its cleaned
// native spelling. It does not claim the adapter resolved every link.
func realpathObservation(realpath string) *transformInputRealpathObservation {
  if realpath == "" {
    return &transformInputRealpathObservation{OK: false}
  }
  return &transformInputRealpathObservation{
    OK:   true,
    Path: filepath.Clean(realpath),
  }
}

// boolPointer retains false as a present predicate, distinct from no query.
func boolPointer(value bool) *bool {
  return &value
}

// observationKey accepts absolute call addresses and uses the supplied VFS's
// case policy for canonical keys; relative inputs remain unproved.
func (fs *inputObservationFS) observationKey(path string) string {
  if !filepath.IsAbs(path) {
    return ""
  }
  return pathidentity.CompilerKey(path, fs.caseSensitivity)
}

// observe merges under the ledger lock and preserves first lexical spelling.
// A successful read may also populate its observed physical alias key; mere
// existence does not create a content witness for that alias.
func (fs *inputObservationFS) observe(path string, next observedInput) {
  key := fs.observationKey(path)
  if key == "" {
    return
  }
  fs.mu.Lock()
  defer fs.mu.Unlock()
  if _, found := fs.observationSpellings[key]; !found {
    fs.observationSpellings[key] = filepath.Clean(path)
    fs.observationOrder = append(fs.observationOrder, key)
  }
  keys := []string{key}
  // A compiler read can arrive through an 8.3, case-variant, or already-real
  // spelling while resolution recorded the selected lexical alias. Index the
  // returned bytes by the final physical path too, so proof can join the two
  // observations without another disk read.
  if next.proof.ReadFile != nil && next.proof.ReadFile.OK && next.proof.Realpath != nil && next.proof.Realpath.OK {
    physicalKey := fs.observationKey(next.proof.Realpath.Path)
    if physicalKey != "" && physicalKey != key {
      keys = append(keys, physicalKey)
    }
  }
  for _, observationKey := range keys {
    fs.mergeObservation(observationKey, next)
  }
}

// mergeObservation merges one observation key while the caller holds fs.mu.
// Repeated answers must agree predicate by predicate. Different predicate
// kinds can coexist only when their combined constraints remain compatible.
func (fs *inputObservationFS) mergeObservation(key string, next observedInput) {
  previous, found := fs.observations[key]
  if !found {
    fs.observations[key] = next
    return
  }
  if previous.failure != "" {
    return
  }
  if next.failure != "" {
    fs.failObservation(key, previous, next.failure)
    return
  }
  if previous.proof.FileExists != nil && next.proof.FileExists != nil && *previous.proof.FileExists != *next.proof.FileExists {
    fs.failObservation(key, previous, inputProofFileExistsChanged)
    return
  }
  if previous.proof.DirectoryExists != nil && next.proof.DirectoryExists != nil && *previous.proof.DirectoryExists != *next.proof.DirectoryExists {
    fs.failObservation(key, previous, inputProofDirectoryExistsChanged)
    return
  }
  if previous.proof.Stat != nil && next.proof.Stat != nil && *previous.proof.Stat != *next.proof.Stat {
    fs.failObservation(key, previous, inputProofStatChanged)
    return
  }
  if previous.proof.ReadFile != nil && next.proof.ReadFile != nil && !sameReadObservation(previous.proof.ReadFile, next.proof.ReadFile) {
    fs.failObservation(key, previous, inputProofContentChanged)
    return
  }
  if previous.proof.Realpath != nil && next.proof.Realpath != nil && !sameRealpathObservation(previous.proof.Realpath, next.proof.Realpath) {
    fs.failObservation(key, previous, inputProofRealpathChanged)
    return
  }
  if previous.proof.AccessibleEntries != nil && next.proof.AccessibleEntries != nil && !sameListingObservation(previous.proof, next.proof) {
    fs.failObservation(key, previous, inputProofAccessibleEntriesChanged)
    return
  }
  if previous.proof.AccessibleEntries == nil {
    previous.proof.AccessibleEntries = next.proof.AccessibleEntries
    previous.proof.DirectoryLinks = next.proof.DirectoryLinks
  }
  if previous.proof.FileExists == nil {
    previous.proof.FileExists = next.proof.FileExists
  }
  if previous.proof.DirectoryExists == nil {
    previous.proof.DirectoryExists = next.proof.DirectoryExists
  }
  if previous.proof.Stat == nil {
    previous.proof.Stat = next.proof.Stat
  }
  if previous.proof.ReadFile == nil {
    previous.proof.ReadFile = next.proof.ReadFile
  }
  if previous.proof.Realpath == nil {
    previous.proof.Realpath = next.proof.Realpath
  }
  if !transformInputObservationCompatible(previous.proof) {
    fs.failObservation(key, previous, inputProofPredicateConflict)
    return
  }
  fs.observations[key] = previous
}

// sameListingObservation compares two observed listings: both ordered native
// lists, without flattening file and directory names into an indistinguishable
// set, and the links among them. Unknown links differ from none.
func sameListingObservation(left, right transformInputObservation) bool {
  return slices.Equal(left.AccessibleEntries.Directories, right.AccessibleEntries.Directories) &&
    slices.Equal(left.AccessibleEntries.Files, right.AccessibleEntries.Files) &&
    (left.DirectoryLinks == nil) == (right.DirectoryLinks == nil) &&
    slices.Equal(left.DirectoryLinks, right.DirectoryLinks)
}

// observedPaths returns the exact lexical spellings on which this wrapper
// observed at least one filesystem predicate, in first-observation order.
func (fs *inputObservationFS) observedPaths() []string {
  fs.mu.Lock()
  defer fs.mu.Unlock()
  output := make([]string, 0, len(fs.observationOrder))
  for _, key := range fs.observationOrder {
    output = append(output, fs.observationSpellings[key])
  }
  return output
}

// mergeFrom joins a replay transaction into the compiler-time observation
// set. Any predicate that changed between construction and replay becomes a
// stable proof failure instead of authorizing output from mixed generations.
// It snapshots the source ledger before locking the receiver, then uses the
// same sticky merge policy rather than silently replacing earlier witnesses.
func (fs *inputObservationFS) mergeFrom(replay *inputObservationFS) {
  if replay == nil {
    return
  }
  replay.mu.Lock()
  observations := make(map[string]observedInput, len(replay.observations))
  for key, observation := range replay.observations {
    observations[key] = observation
  }
  order := append([]string{}, replay.observationOrder...)
  spellings := make(map[string]string, len(replay.observationSpellings))
  for key, spelling := range replay.observationSpellings {
    spellings[key] = spelling
  }
  replay.mu.Unlock()

  fs.mu.Lock()
  defer fs.mu.Unlock()
  for _, key := range order {
    if _, found := fs.observationSpellings[key]; !found {
      fs.observationSpellings[key] = spellings[key]
      fs.observationOrder = append(fs.observationOrder, key)
    }
  }
  for key, observation := range observations {
    fs.mergeObservation(key, observation)
  }
}

// failObservation retains the preceding predicates beside the refusal reason;
// callers hold the ledger lock and later merges cannot clear this failure.
func (fs *inputObservationFS) failObservation(key string, observed observedInput, failure inputProofFailure) {
  observed.failure = failure
  fs.observations[key] = observed
}

// sameReadObservation compares success and returned-text hash, preserving a
// failed read as a distinct result from successful empty text.
func sameReadObservation(left, right *transformInputReadObservation) bool {
  return left.OK == right.OK && left.Hash == right.Hash
}

// sameRealpathObservation requires both success state and cleaned spelling to
// agree; equal empty strings alone cannot equate success with failure.
func sameRealpathObservation(left, right *transformInputRealpathObservation) bool {
  return left.OK == right.OK && left.Path == right.Path
}

// transformInputObservationCompatible checks cross-kind logical constraints.
// A nonempty listing implies directory semantics, and a successful file read
// cannot coexist with a consumed missing/directory result.
func transformInputObservationCompatible(observation transformInputObservation) bool {
  hasAccessibleEntries := observation.AccessibleEntries != nil &&
    (len(observation.AccessibleEntries.Directories) != 0 || len(observation.AccessibleEntries.Files) != 0)
  if hasAccessibleEntries &&
    ((observation.FileExists != nil && *observation.FileExists) ||
      (observation.DirectoryExists != nil && !*observation.DirectoryExists) ||
      (observation.Stat != nil && *observation.Stat != "directory") ||
      (observation.ReadFile != nil && observation.ReadFile.OK)) {
    return false
  }
  if observation.FileExists != nil && *observation.FileExists && observation.DirectoryExists != nil && *observation.DirectoryExists {
    return false
  }
  if observation.Stat != nil {
    switch *observation.Stat {
    case "directory":
      if (observation.FileExists != nil && *observation.FileExists) ||
        (observation.DirectoryExists != nil && !*observation.DirectoryExists) {
        return false
      }
    case "file":
      if (observation.FileExists != nil && !*observation.FileExists) ||
        (observation.DirectoryExists != nil && *observation.DirectoryExists) {
        return false
      }
    case "missing":
      if (observation.FileExists != nil && *observation.FileExists) ||
        (observation.DirectoryExists != nil && *observation.DirectoryExists) {
        return false
      }
    default:
      return false
    }
  }
  if observation.ReadFile != nil && observation.ReadFile.OK {
    if (observation.FileExists != nil && !*observation.FileExists) ||
      (observation.DirectoryExists != nil && *observation.DirectoryExists) ||
      (observation.Stat != nil && *observation.Stat != "file") {
      return false
    }
  }
  return true
}

// predicateProof returns every compatible compiler filesystem constraint for
// path without collapsing different predicates into a guessed object kind.
// A lexical existence key may borrow an already consumed read only from its
// matching observed physical key and identical identity predicate. It performs
// no new read and never repairs either key's recorded failure.
func (fs *inputObservationFS) predicateProof(path string) (transformInputObservation, inputProofFailure) {
  key := fs.observationKey(path)
  if key == "" {
    return transformInputObservation{}, inputProofInvalidPath
  }
  fs.mu.Lock()
  observation, found := fs.observations[key]
  // TypeScript-Go can probe a lexical symlink candidate and then read the
  // selected source by its physical filename. Reuse that exact observed read
  // for the alias instead of issuing an eager duplicate read from FileExists.
  if found && observation.failure == "" && observation.proof.FileExists != nil && *observation.proof.FileExists && observation.proof.ReadFile == nil && observation.proof.Realpath != nil && observation.proof.Realpath.OK {
    targetKey := fs.observationKey(observation.proof.Realpath.Path)
    target, targetFound := fs.observations[targetKey]
    if targetFound && target.failure == "" && target.proof.ReadFile != nil && target.proof.ReadFile.OK && target.proof.Realpath != nil && sameRealpathObservation(target.proof.Realpath, observation.proof.Realpath) {
      read := *target.proof.ReadFile
      observation.proof.ReadFile = &read
    }
  }
  fs.mu.Unlock()
  if !found {
    return transformInputObservation{}, inputProofUnobserved
  }
  if observation.failure != "" {
    return transformInputObservation{}, observation.failure
  }
  return observation.proof, ""
}

// proof returns a stable compiler-time state. A nil hash/realpath with an empty
// failure is an explicit JSON null for a path observed missing; a non-empty
// failure explains why no complete, internally consistent proof exists.
func (fs *inputObservationFS) proof(path string) (hash, realpath *string, failure inputProofFailure) {
  observation, failure := fs.predicateProof(path)
  if failure != "" {
    return nil, nil, failure
  }
  if observation.ReadFile != nil && observation.ReadFile.OK {
    if observation.Realpath == nil || !observation.Realpath.OK {
      return nil, nil, inputProofRealpathUnavailable
    }
    hash := observation.ReadFile.Hash
    realpath := observation.Realpath.Path
    return &hash, &realpath, ""
  }
  directory := (observation.Stat != nil && *observation.Stat == "directory") ||
    (observation.DirectoryExists != nil && *observation.DirectoryExists)
  if directory {
    hash := observedDirectoryDigest
    if observation.Realpath == nil || !observation.Realpath.OK {
      return nil, nil, inputProofRealpathUnavailable
    }
    realpath := observation.Realpath.Path
    return &hash, &realpath, ""
  }
  file := (observation.Stat != nil && *observation.Stat == "file") ||
    (observation.FileExists != nil && *observation.FileExists)
  if file {
    return nil, nil, inputProofContentUnavailable
  }
  missing := (observation.Stat != nil && *observation.Stat == "missing") ||
    (observation.FileExists != nil && !*observation.FileExists) ||
    (observation.DirectoryExists != nil && !*observation.DirectoryExists) ||
    (observation.ReadFile != nil && !observation.ReadFile.OK)
  if missing {
    return nil, nil, ""
  }
  return nil, nil, inputProofUnsupportedInputKind
}
