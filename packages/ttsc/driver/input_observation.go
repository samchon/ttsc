package driver

import (
  "crypto/sha256"
  "encoding/hex"
  "maps"
  "path/filepath"
  "reflect"
  "slices"
  "sync"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

const observedDirectoryDigest = configevaluations.DirectoryDigest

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

// TransformInputReadObservation reports one compiler ReadFile predicate's
// success and the digest of its returned text. This is not necessarily a raw
// disk-byte digest: the native VFS decodes UTF-16 and removes a UTF-8 BOM before
// returning text. A failed read carries OK=false and no guessed filesystem kind.
//
// @evidence contracts/common.md#principled-implementation Failed reads and returned compiler text remain distinct rather than turning an unreadable path into a guessed file kind or claiming a decoded-text hash proves raw disk-byte equality.
// @evidence contracts/common.md#clear-and-simple-design Read success and content digest form one predicate value.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No later file read manufactures missing evaluation-time content proof.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes failure from file-kind inference following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation The boundary value records the actual filesystem read result without assuming OS-specific absence semantics.
// @evidenceExclude contracts/performance.md#efficient-algorithms The filesystem observer owns hashing; this type describes a read result.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This predicate value does not coordinate reusable work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The value owns no resource or independently retained collection.
type TransformInputReadObservation struct {
  // OK reports whether the compiler's ReadFile call successfully returned text.
  OK bool `json:"ok"`

  // Hash is lowercase SHA-256 of the returned string's bytes, absent on failure.
  Hash string `json:"hash,omitempty"`
}

// TransformInputRealpathObservation reports the filesystem adapter's Realpath
// result, either queried directly or beside a successful existence predicate.
// A nonempty result is cleaned and marked OK; the native VFS can return the
// requested spelling when physical resolution fails, so OK alone is not an
// independent certificate that every alias resolved physically.
//
// @evidence contracts/common.md#principled-implementation Reported Realpath identity remains separate from the lexical input; successful physical resolution can expose symlink/junction identity, while adapter fallback remains a reported spelling rather than proven physical identity.
// @evidence contracts/common.md#clear-and-simple-design Success and resolved path form one identity predicate.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An empty adapter result remains failed; a nonempty lexical fallback follows the adapter's actual result and is not independently relabeled as proven physical resolution.
// @evidence contracts/common.md#meaningful-documentation Native prose specifies Realpath and adjacent existence observation following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Path carries the cleaned native adapter result, distinct from slash-normalized envelope keys. OK distinguishes empty from nonempty results, not every native resolution error: the pinned OS VFS returns its requested spelling on resolution/absolute-path error. No OS-name guess upgrades that fallback into a physical capability proof.
// @evidenceExclude contracts/performance.md#efficient-algorithms The observer owns native identity lookup; the type is its result.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work An identity value does not coordinate artifact reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The value owns no resource or resident cache.
type TransformInputRealpathObservation struct {
  // OK reports a nonempty adapter path, including any adapter lexical fallback.
  OK bool `json:"ok"`

  // Path is the cleaned native adapter result, not independent physical proof.
  Path string `json:"path,omitempty"`
}

// TransformInputEntriesObservation carries the names from one compiler
// GetAccessibleEntries predicate. Both lists retain returned lexical child
// names. The native VFS returns sorted entries and follows recognizable links
// when target stat succeeds; errors or unclassifiable entries can be omitted.
// An empty list pair is not an independent successful-enumeration certificate.
//
// @evidence contracts/common.md#principled-implementation Files and directories preserve the compiler enumeration result, including followed native links, as separate membership constraints.
// @evidence contracts/common.md#clear-and-simple-design Two returned name lists represent one enumeration without collapsing file and directory membership or inventing an enumeration-success flag.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Directory members come from the observed native predicate rather than a later guessed glob.
// @evidence contracts/common.md#meaningful-documentation Native prose states ordering, lexical names, and followed-link behavior following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Lists preserve native child names. The VFS classifies link targets and can omit inaccessible entries. The enclosing observation retains directory link membership separately.
// @evidenceExclude contracts/performance.md#efficient-algorithms The filesystem observer owns enumeration and copying; this type carries the result.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Membership data does not itself coordinate computation reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller-owned predicate value owns no separate resource lifecycle.
type TransformInputEntriesObservation struct {
  // Directories contains the observed accessible child-directory names.
  Directories []string `json:"directories"`

  // Files contains the observed accessible child-file names.
  Files []string `json:"files"`
}

// TransformInputObservation preserves independent compiler filesystem
// predicates for one lexical path. False FileExists and true DirectoryExists
// are compatible constraints, not a path-kind race.
//
// @evidence contracts/common.md#principled-implementation Independent FileExists, DirectoryExists, ReadFile, enumeration, stat, and identity predicates preserve compatible native answers without false kind conflicts.
// @evidence contracts/common.md#clear-and-simple-design Optional fields distinguish unasked predicates from observed false values.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Missing predicates remain absent rather than being reconstructed from a collapsed hash projection.
// @evidence contracts/common.md#meaningful-documentation Native prose explains independent constraints and the nonconflicting example following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Actual native predicate results are represented explicitly without guessed filesystem capabilities or OS case policy.
// @evidenceExclude contracts/performance.md#efficient-algorithms The observer owns merge and compatibility algorithms; this type defines their proof representation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The representation provides evidence to reuse owners without coordinating artifacts itself.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The proof value acquires no lease or independent resident cache.
type TransformInputObservation struct {
  // AccessibleEntries records a requested directory-membership predicate.
  AccessibleEntries *TransformInputEntriesObservation `json:"accessibleEntries,omitempty"`

  // DirectoryLinks names the links in AccessibleEntries.Directories in listing
  // order. A nil slice means the adapter supplied no link information. A known
  // empty set lets the compiler skip child realpath queries (#3551).
  DirectoryLinks []string `json:"directoryLinks,omitzero"`

  // DirectoryExists records the requested directory predicate, including false.
  DirectoryExists *bool `json:"directoryExists,omitempty"`

  // FileExists records the requested file predicate, including false.
  FileExists *bool `json:"fileExists,omitempty"`

  // NativePredicates records configuration and rule filesystem witnesses.
  NativePredicates []NativeInputPredicate `json:"nativePredicates,omitempty"`

  // ReadFile records read success and the digest of returned compiler text.
  ReadFile *TransformInputReadObservation `json:"readFile,omitempty"`

  // Realpath records the adapter result, including any nonempty lexical fallback.
  Realpath *TransformInputRealpathObservation `json:"realpath,omitempty"`

  // Stat records "missing" for a null adapter result, otherwise directory/file.
  Stat *string `json:"stat,omitempty"`
}

// Equal reports whether both values record the same predicates with the same
// answers.
//
// @evidence contracts/common.md#principled-implementation The comparison covers every predicate the observation records.
// @evidence contracts/common.md#clear-and-simple-design One function per predicate kind through a shared helper.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A predicate one side lacks is a difference, never assumed equal.
// @evidence contracts/common.md#meaningful-documentation The comment states what equality means.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Values are compared as recorded.
// @evidence contracts/performance.md#efficient-algorithms Compare each recorded name and predicate at most once.
// @evidence contracts/performance.md#reuse-equivalent-work An equal entry is left out of a difference.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func (observation TransformInputObservation) Equal(other TransformInputObservation) bool {
  return samePredicate(observation.FileExists, other.FileExists, equalValue) &&
    samePredicate(observation.DirectoryExists, other.DirectoryExists, equalValue) &&
    samePredicate(observation.Stat, other.Stat, equalValue) &&
    samePredicate(observation.ReadFile, other.ReadFile, equalValue) &&
    samePredicate(observation.Realpath, other.Realpath, equalValue) &&
    observation.sameListing(other) &&
    reflect.DeepEqual(observation.NativePredicates, other.NativePredicates)
}

func samePredicate[T any](left, right *T, equal func(T, T) bool) bool {
  return left == right || left != nil && right != nil && equal(*left, *right)
}

// NativeInputPredicate is a versioned input witness captured by a rule or
// its configuration loader. It uses the observer's encoding for the named kind.
//
// @evidence contracts/common.md#principled-implementation Version, kind, digest, resolved identity and consumer scope describe the same observed native input.
// @evidence contracts/common.md#clear-and-simple-design The witness keeps raw observations separate from compiler text and lookup predicates.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Consumers must validate the producer's kind-specific encoding. These fields do not infer missing bytes or identity.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes loader-owned input encoding from the compiler's own predicate scheme.
// @evidence contracts/portability.md#os-neutral-implementation Realpath carries the native observer's recorded absolute path or nil.
// @evidenceExclude contracts/performance.md#efficient-algorithms The record has no processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The record supports a consumer's later proof but owns no reuse decision.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The fields retain no native handle or task.
type NativeInputPredicate struct {
  Version        int     `json:"version"`
  Kind           string  `json:"kind"`
  Digest         string  `json:"digest"`
  IdentityStable bool    `json:"identityStable"`
  Realpath       *string `json:"realpath"`
  Scope          string  `json:"scope"`
}

type observedInput struct {
  failure inputProofFailure
  proof   TransformInputObservation
  // noFile and noDirectory say that a question for one was answered with no,
  // whatever another question about the path was told.
  noFile, noDirectory bool
}

// inputObservationFS records the exact disk state returned through the
// compiler filesystem. A later transform envelope can therefore prove which
// bytes and resolution-candidate states produced its resident Program instead
// of attaching post-compile disk hashes to an earlier result.
type inputObservationFS struct {
  vfs.FS
  caseSensitivity      shimtspath.CaseSensitivity
  mu                   sync.Mutex
  observations         map[string]observedInput
  observationOrder     []string
  observationSpellings map[string]string
  // Built on the first edit and retired when another realpath joins.
  aliases map[string][]string
}

func newInputObservationFS(inner vfs.FS) *inputObservationFS {
  return &inputObservationFS{
    FS:                   inner,
    caseSensitivity:      vfs.CaseSensitivityOf(inner),
    observations:         map[string]observedInput{},
    observationSpellings: map[string]string{},
  }
}

func (fs *inputObservationFS) FileExists(file shimtspath.RootedFilePath) bool {
  exists := fs.FS.FileExists(file)
  path := shimtspath.RootedPath(file)
  proof := TransformInputObservation{FileExists: boolPointer(exists)}
  if exists {
    // Existence participates in resolution, but only ReadFile returns bytes
    // that can influence the resident Program. Do not duplicate every
    // resolver probe with an eager file read.
    proof.Realpath = fs.currentRealpath(path)
  }
  fs.observe(path, observedInput{proof: proof, noFile: !exists})
  return exists
}

func (fs *inputObservationFS) ReadFile(file shimtspath.RootedFilePath) (string, bool) {
  var contents string
  var read *TransformInputReadObservation
  if texts, shared := fs.FS.(*replayedTexts); shared {
    contents, read = texts.read(file)
  } else {
    contents, read = readObserved(fs.FS, file)
  }
  path := shimtspath.RootedPath(file)
  proof := TransformInputObservation{ReadFile: read}
  if read.OK {
    proof.Realpath = fs.currentRealpath(path)
  }
  fs.observe(path, observedInput{proof: proof})
  return contents, read.OK
}

// readObserved reads file and digests its text. observe records absolute paths
// only, so the text of a bundled library gets no digest (samchon/ttsc#2782).
func readObserved(disk vfs.FS, file shimtspath.RootedFilePath) (string, *TransformInputReadObservation) {
  contents, ok := disk.ReadFile(file)
  read := &TransformInputReadObservation{OK: ok}
  if ok && filepath.IsAbs(string(file)) {
    digest := sha256.Sum256([]byte(contents))
    read.Hash = hex.EncodeToString(digest[:])
  }
  return contents, read
}

func (fs *inputObservationFS) DirectoryExists(directory shimtspath.RootedDirectoryPath) bool {
  exists := fs.FS.DirectoryExists(directory)
  path := shimtspath.RootedPath(directory)
  proof := TransformInputObservation{DirectoryExists: boolPointer(exists)}
  if exists {
    proof.Realpath = fs.currentRealpath(path)
  }
  fs.observe(path, observedInput{proof: proof, noDirectory: !exists})
  return exists
}

func (fs *inputObservationFS) GetAccessibleEntries(directory shimtspath.RootedDirectoryPath) vfs.Entries {
  entries := fs.FS.GetAccessibleEntries(directory)
  fs.observe(shimtspath.RootedPath(directory), observedInput{proof: ObserveListing(entries)})
  return entries
}

// ObserveListing returns entries, the answer to one GetAccessibleEntries, as an
// observation records it: the names of the files and of the directories, and
// which of the directories are links. An adapter that says nothing about links
// leaves DirectoryLinks nil.
//
// @evidence contracts/common.md#principled-implementation The compiler visits a physical directory once, so a directory that becomes a link moves its answer while every name stays.
// @evidence contracts/common.md#clear-and-simple-design Whoever compares a listing of now with a recorded one takes both from here.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown links stay unknown and are not recorded as none.
// @evidence contracts/common.md#meaningful-documentation The comment names the three parts of the answer and the unknown one.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The adapter decides what a link is on each system.
// @evidence contracts/performance.md#efficient-algorithms It copies both lists and looks each directory up once, and only where the listing has a link.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The observer keeps the answer for its Program.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the copies, and nothing is opened.
func ObserveListing(entries vfs.Entries) TransformInputObservation {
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
  return TransformInputObservation{
    DirectoryLinks: links,
    AccessibleEntries: &TransformInputEntriesObservation{
      Directories: append([]string{}, entries.Directories...),
      Files:       append([]string{}, entries.Files...),
    },
  }
}

func (fs *inputObservationFS) Stat(path shimtspath.RootedPath) vfs.FileInfo {
  info := fs.FS.Stat(path)
  kind := "missing"
  if info == nil {
    fs.observe(path, observedInput{
      proof: TransformInputObservation{Stat: &kind},
    })
  } else if info.IsDir() {
    kind = "directory"
    fs.observe(path, observedInput{
      proof: TransformInputObservation{
        Stat:     &kind,
        Realpath: fs.currentRealpath(path),
      },
    })
  } else {
    kind = "file"
    fs.observe(path, observedInput{
      proof: TransformInputObservation{
        Stat:     &kind,
        Realpath: fs.currentRealpath(path),
      },
    })
  }
  return info
}

func (fs *inputObservationFS) Realpath(path shimtspath.RootedPath) shimtspath.RootedPath {
  realpath := fs.FS.Realpath(path)
  fs.observe(path, observedInput{
    proof: TransformInputObservation{Realpath: realpathObservation(string(realpath))},
  })
  return realpath
}

func (fs *inputObservationFS) currentRealpath(path shimtspath.RootedPath) *TransformInputRealpathObservation {
  return realpathObservation(string(fs.FS.Realpath(path)))
}

func realpathObservation(realpath string) *TransformInputRealpathObservation {
  if realpath == "" {
    return &TransformInputRealpathObservation{OK: false}
  }
  return &TransformInputRealpathObservation{
    OK:   true,
    Path: filepath.Clean(realpath),
  }
}

func boolPointer(value bool) *bool {
  return &value
}

// readPaths snapshots the lexical reads already made through this observer.
// LoadProgram calls it immediately after upstream argument parsing, before
// configuration or source reads can enter the population. It performs no new
// filesystem query and keeps failed/conflicting observations for graph proof.
func (fs *inputObservationFS) readPaths() []string {
  fs.mu.Lock()
  defer fs.mu.Unlock()
  paths := make([]string, 0, len(fs.observationOrder))
  for _, key := range fs.observationOrder {
    if fs.observations[key].proof.ReadFile != nil {
      paths = append(paths, fs.observationSpellings[key])
    }
  }
  return paths
}

// reread replaces the recorded text of files whose content changed, under
// every spelling it was recorded for. Their other predicates, and every other
// path's, still hold.
func (fs *inputObservationFS) reread(files []shimtspath.RootedFilePath) {
  if len(files) == 0 {
    return
  }
  moved := map[string]struct{}{}
  for _, file := range files {
    moved[fs.observationKey(string(fs.FS.Realpath(shimtspath.RootedPath(file))))] = struct{}{}
    moved[fs.observationKey(string(file))] = struct{}{}
  }
  var spellings []shimtspath.RootedFilePath
  fs.mu.Lock()
  if fs.aliases == nil {
    fs.aliases = make(map[string][]string)
    for key, observed := range fs.observations {
      realpath := observed.proof.Realpath
      if realpath == nil || !realpath.OK || realpath.Path == key {
        continue
      }
      if physical := fs.observationKey(realpath.Path); physical != key {
        fs.aliases[physical] = append(fs.aliases[physical], key)
      }
    }
  }
  refresh := func(key string) {
    observed := fs.observations[key]
    if observed.proof.ReadFile == nil {
      return
    }
    observed.proof.ReadFile = nil
    fs.observations[key] = observed
    spelling, spelled := fs.observationSpellings[key]
    if !spelled {
      // A read through a link adds a physical proof without a separate
      // lexical spelling. Keep its actual case on the next read (#3152).
      spelling = key
      if target := observed.proof.Realpath; target != nil && target.OK {
        spelling = target.Path
      }
    }
    if file, ok := shimtspath.TryRootedFilePathFromAbsolute(shimtspath.NormalizePath(spelling)); ok {
      spellings = append(spellings, file)
    }
  }
  for key := range moved {
    refresh(key)
    for _, alias := range fs.aliases[key] {
      refresh(alias)
    }
  }
  fs.mu.Unlock()
  for _, file := range spellings {
    fs.ReadFile(file)
  }
}

// answered returns a copy of the answers held now, which later ones do not join.
func (fs *inputObservationFS) answered() *inputObservationFS {
  fs.mu.Lock()
  defer fs.mu.Unlock()
  return &inputObservationFS{
    FS:                   fs.FS,
    caseSensitivity:      fs.caseSensitivity,
    observations:         maps.Clone(fs.observations),
    observationOrder:     slices.Clone(fs.observationOrder),
    observationSpellings: maps.Clone(fs.observationSpellings),
  }
}

// renew forgets every answer except kept, a copy of what the config parse was
// answered, which a rebuilt Program does not ask again. It returns the answers
// held until now. A Program built over the new disk state would contradict them.
//
// The former Program can have asked about a path of the config parse too, such
// as whether a listed directory exists. That answer is forgotten as well, or a
// directory that was gone for that Program would count as missed by every later
// one (samchon/ttsc#2884).
func (fs *inputObservationFS) renew(kept *inputObservationFS) *inputObservationFS {
  fs.mu.Lock()
  defer fs.mu.Unlock()
  replaced := &inputObservationFS{
    FS:                   fs.FS,
    caseSensitivity:      fs.caseSensitivity,
    observations:         fs.observations,
    observationOrder:     fs.observationOrder,
    observationSpellings: fs.observationSpellings,
  }
  fs.observations, fs.observationOrder, fs.observationSpellings = map[string]observedInput{}, nil, map[string]string{}
  fs.aliases = nil
  if kept != nil {
    for _, key := range kept.observationOrder {
      fs.take(key, kept)
    }
  }
  return replaced
}

// adopt joins the answers replaced holds about paths, as mergeFrom does.
func (fs *inputObservationFS) adopt(paths []string, replaced *inputObservationFS) {
  fs.mu.Lock()
  defer fs.mu.Unlock()
  for _, path := range paths {
    fs.take(fs.observationKey(path), replaced)
  }
}

// take joins replaced's answers about key while the caller holds fs.mu. The
// text of a linked file is recorded under its physical path as well.
func (fs *inputObservationFS) take(key string, replaced *inputObservationFS) {
  observed, found := replaced.observations[key]
  if !found {
    return
  }
  if spelling, spelled := replaced.observationSpellings[key]; spelled {
    if _, known := fs.observationSpellings[key]; !known {
      fs.observationSpellings[key] = spelling
      fs.observationOrder = append(fs.observationOrder, key)
    }
  }
  fs.mergeObservation(key, observed)
  if realpath := observed.proof.Realpath; realpath != nil && realpath.OK {
    physical := fs.observationKey(realpath.Path)
    if target, found := replaced.observations[physical]; found && physical != key {
      fs.mergeObservation(physical, target)
    }
  }
}

func (fs *inputObservationFS) observationKey(path string) string {
  if !filepath.IsAbs(path) {
    return ""
  }
  return pathidentity.CompilerKey(path, fs.caseSensitivity)
}

func (fs *inputObservationFS) observe(rooted shimtspath.RootedPath, next observedInput) {
  path := string(rooted)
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
func (fs *inputObservationFS) mergeObservation(key string, next observedInput) {
  previous, found := fs.observations[key]
  if previous.proof.Realpath == nil && next.proof.Realpath != nil {
    fs.aliases = nil
  }
  if !found {
    fs.observations[key] = next
    return
  }
  fs.observations[key] = joinObservedInput(previous, next)
}

// Permanent merges and the read-only projection agree on which failures
// survive a second observation (#3506).
func joinObservedInput(previous, next observedInput) observedInput {
  previous.noFile = previous.noFile || next.noFile
  previous.noDirectory = previous.noDirectory || next.noDirectory
  if previous.failure != "" {
    return previous
  }
  if next.failure != "" {
    previous.failure = next.failure
    return previous
  }
  previous.proof, previous.failure = mergeInputObservation(previous.proof, next.proof)
  return previous
}

func mergeInputObservation(previous, next TransformInputObservation) (TransformInputObservation, inputProofFailure) {
  if previous.FileExists != nil && next.FileExists != nil && *previous.FileExists != *next.FileExists {
    return previous, inputProofFileExistsChanged
  }
  if previous.DirectoryExists != nil && next.DirectoryExists != nil && *previous.DirectoryExists != *next.DirectoryExists {
    return previous, inputProofDirectoryExistsChanged
  }
  if previous.Stat != nil && next.Stat != nil && *previous.Stat != *next.Stat {
    return previous, inputProofStatChanged
  }
  if previous.ReadFile != nil && next.ReadFile != nil && !sameReadObservation(previous.ReadFile, next.ReadFile) {
    return previous, inputProofContentChanged
  }
  if previous.Realpath != nil && next.Realpath != nil && !sameRealpathObservation(previous.Realpath, next.Realpath) {
    return previous, inputProofRealpathChanged
  }
  if previous.AccessibleEntries != nil && next.AccessibleEntries != nil && !previous.sameListing(next) {
    return previous, inputProofAccessibleEntriesChanged
  }
  if previous.AccessibleEntries == nil {
    previous.AccessibleEntries = next.AccessibleEntries
    previous.DirectoryLinks = next.DirectoryLinks
  }
  if previous.FileExists == nil {
    previous.FileExists = next.FileExists
  }
  if previous.DirectoryExists == nil {
    previous.DirectoryExists = next.DirectoryExists
  }
  if previous.Stat == nil {
    previous.Stat = next.Stat
  }
  if previous.ReadFile == nil {
    previous.ReadFile = next.ReadFile
  }
  if previous.Realpath == nil {
    previous.Realpath = next.Realpath
  }
  if !transformInputObservationCompatible(previous) {
    return previous, inputProofPredicateConflict
  }
  if len(next.NativePredicates) != 0 {
    native, ok := mergeNativeInputPredicates(previous.NativePredicates, next.NativePredicates)
    if !ok {
      return previous, inputProofPredicateConflict
    }
    previous.NativePredicates = native
  }
  if previous.Realpath != nil && previous.Realpath.OK {
    for _, predicate := range previous.NativePredicates {
      if predicate.IdentityStable && predicate.Realpath != nil && filepath.Clean(*predicate.Realpath) != filepath.Clean(previous.Realpath.Path) {
        return previous, inputProofRealpathChanged
      }
    }
  }
  return previous, ""
}

func mergeNativeInputPredicates(previous, next []NativeInputPredicate) ([]NativeInputPredicate, bool) {
  if len(previous) == 0 {
    return next, true
  }
  merged := slices.Clone(previous)
  for _, predicate := range next {
    duplicate := false
    for _, prior := range merged {
      if prior.Kind != predicate.Kind {
        continue
      }
      if prior.Version != predicate.Version || prior.Digest != predicate.Digest || prior.IdentityStable != predicate.IdentityStable || !equalNativeInputPaths(prior.Realpath, predicate.Realpath) {
        return nil, false
      }
      duplicate = duplicate || prior.Scope == predicate.Scope
    }
    if !duplicate {
      merged = append(merged, predicate)
    }
  }
  return merged, true
}

func equalNativeInputPaths(left, right *string) bool {
  if left == nil || right == nil {
    return left == right
  }
  return *left == *right
}

func (observation TransformInputObservation) sameListing(other TransformInputObservation) bool {
  left, right := observation.AccessibleEntries, other.AccessibleEntries
  return (observation.DirectoryLinks == nil) == (other.DirectoryLinks == nil) &&
    slices.Equal(observation.DirectoryLinks, other.DirectoryLinks) &&
    (left == right || left != nil && right != nil && slices.Equal(left.Directories, right.Directories) && slices.Equal(left.Files, right.Files))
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
func (fs *inputObservationFS) mergeFrom(replay *inputObservationFS) {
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

func sameReadObservation(left, right *TransformInputReadObservation) bool {
  return left.OK == right.OK && left.Hash == right.Hash
}

func sameRealpathObservation(left, right *TransformInputRealpathObservation) bool {
  return left.OK == right.OK && left.Path == right.Path
}

func transformInputObservationCompatible(observation TransformInputObservation) bool {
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

// A projected Program records source reads separately. Read both ledgers in
// the same order as missedLookups without waiting for a full check or copying
// the project to answer a single edit (#3506).
type compilerInputs struct {
  *inputObservationFS
  sources *inputObservationFS
}

func (p *Program) lockCompilerInputs() compilerInputs {
  inputs := compilerInputs{inputObservationFS: p.inputObserver}
  inputs.mu.Lock()
  if p.sourceInputs != nil && p.sourceInputs != p.inputObserver {
    inputs.sources = p.sourceInputs
    inputs.sources.mu.Lock()
  }
  return inputs
}

func (inputs compilerInputs) unlock() {
  if inputs.sources != nil {
    inputs.sources.mu.Unlock()
  }
  inputs.mu.Unlock()
}

// Join only the predicates of this key. A disagreement withdraws proof even
// if the other observer would prove the path on its own.
func (inputs compilerInputs) lookup(key string) (observedInput, bool) {
  observed, found := inputs.observations[key]
  if inputs.sources == nil {
    return observed, found
  }
  source, read := inputs.sources.observations[key]
  if !read {
    return observed, found
  }
  if !found {
    return source, true
  }
  return joinObservedInput(observed, source), true
}

// observationSnapshot returns the predicate proof, any sticky failure, and
// whether AccessibleEntries was recorded (including on a failed entry) in a
// single mutex acquisition and path canonicalization.
func (fs *inputObservationFS) observationSnapshot(path string) (TransformInputObservation, inputProofFailure, bool) {
  key := fs.observationKey(path)
  if key == "" {
    return TransformInputObservation{}, inputProofInvalidPath, false
  }
  fs.mu.Lock()
  defer fs.mu.Unlock()
  return compilerInputs{inputObservationFS: fs}.proofAt(key)
}

func (inputs compilerInputs) proofAt(key string) (TransformInputObservation, inputProofFailure, bool) {
  observation, found := inputs.lookup(key)
  hasAccessibleEntries := found && observation.proof.AccessibleEntries != nil
  // TypeScript-Go can probe a lexical symlink candidate and then read the
  // selected source by its physical filename. Reuse that exact observed read
  // for the alias instead of issuing an eager duplicate read from FileExists.
  if found && observation.failure == "" && observation.proof.FileExists != nil && *observation.proof.FileExists && observation.proof.ReadFile == nil && observation.proof.Realpath != nil && observation.proof.Realpath.OK {
    targetKey := inputs.observationKey(observation.proof.Realpath.Path)
    target, targetFound := inputs.lookup(targetKey)
    if targetFound && target.failure == "" && target.proof.ReadFile != nil && target.proof.ReadFile.OK && target.proof.Realpath != nil && sameRealpathObservation(target.proof.Realpath, observation.proof.Realpath) {
      read := *target.proof.ReadFile
      observation.proof.ReadFile = &read
    }
  }
  if !found {
    return TransformInputObservation{}, inputProofUnobserved, false
  }
  if observation.failure != "" {
    return TransformInputObservation{}, observation.failure, hasAccessibleEntries
  }
  return observation.proof, "", hasAccessibleEntries
}

// predicateProof returns every compatible compiler filesystem constraint for
// path without collapsing different predicates into a guessed object kind.
func (fs *inputObservationFS) predicateProof(path string) (TransformInputObservation, inputProofFailure) {
  proof, failure, _ := fs.observationSnapshot(path)
  return proof, failure
}

// proof returns a stable compiler-time state. A nil hash/realpath with an empty
// failure is an explicit JSON null for a path observed missing; a non-empty
// failure explains why no complete, internally consistent proof exists.
func (fs *inputObservationFS) proof(path string) (hash, realpath *string, failure inputProofFailure) {
  observation, failure := fs.predicateProof(path)
  if failure != "" {
    return nil, nil, failure
  }
  return legacyProofFromObservation(observation)
}

func legacyProofFromObservation(observation TransformInputObservation) (hash, realpath *string, failure inputProofFailure) {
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

// CompilerObservations reports every filesystem predicate the compiler asked
// while this Program was loaded, checked and emitted, keyed by the native
// absolute spelling each path was first asked under, and whether that
// population is a complete proof of the Program's inputs.
//
// Projected sources contribute their reads even before a full check (#3506).
// Under the same filesystem case policy, equal answers reproduce the
// configuration, root files, resolved modules and source text. The graph omits
// questions outside its input classes. Files embedded in the compiler
// binary are excluded.
//
// A failed read is an answer that must still fail. Conflicting answers,
// mapper dependency declarations and errors collecting them set complete
// to false. An incomplete population authorizes no reuse.
//
// Call it after the last compiler operation whose reads must be covered.
// The caller owns the map and borrows its nested values read-only.
// Later compiler reads do not change the returned observations.
//
// @evidence contracts/common.md#principled-implementation The configuration and source observers cover the compiler's reads. Both must agree on shared predicates. Conflicts and unobserved mapper dependencies withdraw completeness.
// @evidence contracts/common.md#clear-and-simple-design A read-only view joins the existing ledgers by key for full and edited queries.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No path is re-read to repair a failed observation and no predicate is inferred for a path the compiler did not ask about.
// @evidence contracts/common.md#meaningful-documentation The caller knows when to query, which values are borrowed and what a complete population proves.
// @evidence contracts/portability.md#os-neutral-implementation The observers share the filesystem's case policy. Each key retains its first native spelling alongside the adapter's physical identity.
// @evidence contracts/performance.md#efficient-algorithms One pass over both recorded path lists with keyed lookups, including any shared directory entries compared for agreement. No filesystem request is made.
// @evidence contracts/performance.md#reuse-equivalent-work Each lexical key yields one proof from recorded predicates, including reads through a matching physical target.
// @evidence contracts/performance.md#bound-retention-and-release-resources The returned map holds one predicate record per observed path and transfers to the caller; the observer keeps its own population for the Program's lifetime and no handle is acquired.
func (p *Program) CompilerObservations() (observations map[string]TransformInputObservation, complete bool) {
  if p == nil || p.inputObserver == nil {
    return nil, false
  }
  inputs := p.lockCompilerInputs()
  defer inputs.unlock()
  size := len(inputs.observationOrder)
  if inputs.sources != nil {
    size = max(size, len(inputs.sources.observationOrder))
  }
  observations = make(map[string]TransformInputObservation, size)
  complete = len(p.mapperDependencies) == 0 && p.mapperDependencyError == nil
  for _, observer := range []*inputObservationFS{inputs.inputObservationFS, inputs.sources} {
    if observer == nil {
      continue
    }
    for _, key := range observer.observationOrder {
      if observer == inputs.sources && inputs.observationSpellings[key] != "" {
        continue
      }
      observation, failure, _ := inputs.proofAt(key)
      if failure != "" {
        complete = false
        continue
      }
      observations[observer.observationSpellings[key]] = observation
    }
  }
  return observations, complete
}
