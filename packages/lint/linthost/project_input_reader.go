package linthost

import (
  "bytes"
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "io"
  "io/fs"
  "os"
  "path/filepath"
  "sort"
  "sync"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// projectInputReader records what one check read outside the Program. For an
// answer kept from an earlier check it takes the proof made then, once this check
// has confirmed it. Raw bytes stay independent of decoded compiler text.
// Unsupported native link predicates withdraw completeness; they never become
// guessed file content or an assumed successful enumeration.
type projectInputReader struct {
  compiler        *inputObservationFS
  mu              sync.Mutex
  inputs          map[string]*string
  realpaths       map[string]*string
  nativeInputs    map[string]nativeInputPredicate
  directoryInputs map[string]nativeInputPredicate
  incomplete      bool
  // clock marks an answer that depends on the time. No later process can repeat
  // it, so nothing may be reused on the strength of this reader. A check that
  // runs the rule again may still use what else it stored.
  clock bool
  // physicalPath is configevaluations.PhysicalPath. A test passes its own to
  // move a path between two steps of one call.
  physicalPath func(name string) *string
}

// newProjectInputReader starts empty raw-byte and native-entry maps for one
// compiler observer. It neither shares prior generations nor acquires handles.
func newProjectInputReader(compiler *inputObservationFS) *projectInputReader {
  return &projectInputReader{compiler: compiler, inputs: map[string]*string{}, realpaths: map[string]*string{}, nativeInputs: map[string]nativeInputPredicate{}, directoryInputs: map[string]nativeInputPredicate{}, physicalPath: configevaluations.PhysicalPath}
}

// Unavailable is a locked, sticky withdrawal; no successful later read resets it.
func (r *projectInputReader) Unavailable() {
  r.mu.Lock()
  defer r.mu.Unlock()
  r.incomplete = true
}

// readsClock records that an answer of this check depends on the time.
func (r *projectInputReader) readsClock() {
  r.mu.Lock()
  defer r.mu.Unlock()
  r.clock = true
}

// record preserves the OS call's absolute address and compares both digest and
// physical identity with a prior witness. Equal bytes on a retargeted path do
// not restore authority; retained records grow only with consumed addresses.
func (r *projectInputReader) record(name string, digest *string, physical *string) {
  absolute, err := filepath.Abs(name)
  if err != nil {
    r.Unavailable()
    return
  }
  name = filepath.Clean(absolute)
  r.mu.Lock()
  defer r.mu.Unlock()
  prior, seen := r.inputs[name]
  if seen && (!equalObservedString(prior, digest) || !equalObservedString(r.realpaths[name], physical)) {
    r.incomplete = true
  }
  r.inputs[name] = digest
  r.realpaths[name] = physical
}

// mergeFrom joins the records of a reader whose answers this check used. A path
// both readers saw differently withdraws the proof.
func (r *projectInputReader) mergeFrom(other *projectInputReader) {
  if other == nil {
    return
  }
  other.mu.Lock()
  defer other.mu.Unlock()
  r.compiler.mergeFrom(other.compiler)
  r.mu.Lock()
  defer r.mu.Unlock()
  r.incomplete = r.incomplete || other.incomplete
  r.clock = r.clock || other.clock
  for name, digest := range other.inputs {
    if prior, seen := r.inputs[name]; seen &&
      (!equalObservedString(prior, digest) || !equalObservedString(r.realpaths[name], other.realpaths[name])) {
      r.incomplete = true
    }
    r.inputs[name], r.realpaths[name] = digest, other.realpaths[name]
  }
  r.mergePredicates(r.nativeInputs, other.nativeInputs)
  r.mergePredicates(r.directoryInputs, other.directoryInputs)
}

func (r *projectInputReader) mergePredicates(into, from map[string]nativeInputPredicate) {
  for name, predicate := range from {
    if prior, seen := into[name]; seen &&
      (prior.Digest != predicate.Digest || !equalObservedString(prior.Realpath, predicate.Realpath)) {
      r.incomplete = true
    }
    into[name] = predicate
  }
}

// equalObservedString distinguishes absent identity/content from present empty
// text; nonnil equality compares values rather than pointer allocation.
func equalObservedString(a, b *string) bool {
  return a == nil && b == nil || a != nil && b != nil && *a == *b
}

// readSettledFile reads a file through one descriptor and names the physical
// path the content belongs to. settled reports that the descriptor, the entry
// under name and the physical path were the same before and after the read.
// Those checks detect sampled changes; they do not prove every possible
// filesystem ABA. physicalPath resolves the path at both ends.
func readSettledFile(name string, physicalPath func(name string) *string) (content []byte, physical *string, settled bool, err error) {
  file, err := os.Open(name)
  if err != nil {
    return nil, nil, false, err
  }
  before, beforeErr := file.Stat()
  selectedBefore, selectedBeforeErr := os.Stat(name)
  physicalBefore := physicalPath(name)
  content, readErr := io.ReadAll(file)
  after, afterErr := file.Stat()
  closeErr := file.Close()
  selected, selectedErr := os.Stat(name)
  physical = physicalPath(name)
  settled = beforeErr == nil && afterErr == nil && selectedBeforeErr == nil && selectedErr == nil &&
    physical != nil && equalObservedString(physicalBefore, physical) &&
    os.SameFile(before, selectedBefore) && os.SameFile(before, after) && os.SameFile(after, selected) &&
    before.Mode() == after.Mode() && before.Size() == after.Size() && before.ModTime().Equal(after.ModTime())
  return content, physical, settled, errors.Join(readErr, closeErr)
}

// ReadFile records the digest of the raw bytes it returns. A failed or
// unsettled read withdraws authority without rereading for proof.
func (r *projectInputReader) ReadFile(name string) ([]byte, error) {
  content, physical, settled, err := readSettledFile(name, r.physicalPath)
  if os.IsNotExist(err) {
    r.record(name, nil, nil)
    return nil, err
  }
  if err != nil || !settled {
    r.Unavailable()
    return content, err
  }
  hash := sha256.Sum256(content)
  digest := hex.EncodeToString(hash[:])
  r.record(name, &digest, physical)
  return content, nil
}

// Stat records native target kind and resolved spelling beside its actual
// result. Nonregular unsupported kinds and non-absence errors withdraw proof.
func (r *projectInputReader) Stat(name string) (os.FileInfo, error) {
  physical, info, err := r.settledEntry(name, os.Stat)
  if err != nil {
    if os.IsNotExist(err) {
      r.observe(name, observedInput{proof: transformInputObservation{Stat: stringPointer("missing")}})
    } else {
      r.Unavailable()
    }
    return info, err
  }
  kind := "file"
  if info.IsDir() {
    kind = "directory"
  } else if !info.Mode().IsRegular() {
    r.Unavailable()
  }
  r.observeEntry(name, &kind, physical)
  return info, err
}

// settledEntry asks stat about name and names the physical path that observeEntry
// takes with the answer. A missing entry has no path to name, so it costs one
// call: the search for the package that owns a source asks for several names in
// each directory above it, and nearly all are missing (samchon/ttsc#2903).
func (r *projectInputReader) settledEntry(name string, stat func(string) (os.FileInfo, error)) (physical *string, info os.FileInfo, err error) {
  if info, err = stat(name); err != nil {
    return nil, info, err
  }
  // Asked again, since an answer from before the path proves nothing about it.
  physical = r.physicalPath(name)
  info, err = stat(name)
  return physical, info, err
}

// observeEntry records the kind of an existing input, when the call asked for
// it, with the physical path Node and the compiler name. filepath.EvalSymlinks
// does not follow Windows junctions, so its answer could not be compared.
//
// The caller resolves physical before it asks for the answer it records, even if
// an earlier answer told it that the entry exists. A link that moves in between
// then leaves the old path here, which a later comparison refuses. The other
// order would certify the new target with an answer from the old one.
func (r *projectInputReader) observeEntry(name string, kind, physical *string) {
  if physical == nil {
    r.Unavailable()
    return
  }
  r.observe(name, observedInput{proof: transformInputObservation{Stat: kind, Realpath: &transformInputRealpathObservation{OK: true, Path: *physical}}})
}

// Lstat preserves entry metadata; a link entry cannot be represented by the
// compiler's target-kind predicate, so it returns normally but withdraws proof.
func (r *projectInputReader) Lstat(name string) (os.FileInfo, error) {
  physical, info, err := r.settledEntry(name, os.Lstat)
  if err != nil {
    if os.IsNotExist(err) {
      r.observe(name, observedInput{proof: transformInputObservation{Stat: stringPointer("missing")}})
    } else {
      r.Unavailable()
    }
    return info, err
  }
  // A symlink's own metadata has no representation in the compiler protocol.
  // Preserve its native answer while declining reusable proof for this cycle.
  if info.Mode()&os.ModeSymlink != 0 {
    r.Unavailable()
    return info, err
  }
  kind := "file"
  if info.IsDir() {
    kind = "directory"
  } else if !info.Mode().IsRegular() {
    r.Unavailable()
  }
  r.observeEntry(name, &kind, physical)
  return info, err
}

// stringPointer preserves a present string predicate independently of absence.
func stringPointer(value string) *string { return &value }

// ReadDir returns the native caller's listing unchanged and records its proof.
// A listing without one, as of a missing directory, withdraws this cycle.
func (r *projectInputReader) ReadDir(name string) ([]os.DirEntry, error) {
  entries, proof, err := r.readDirectory(name)
  r.recordDirectory(name, proof)
  return entries, err
}

// recordDirectory records the proof of a directory's listing, or withdraws the
// cycle without one. Two different proofs of one directory withdraw it too.
func (r *projectInputReader) recordDirectory(name string, proof *nativeInputPredicate) {
  if proof == nil {
    r.Unavailable()
    return
  }
  key := filepath.Clean(absoluteInputName(name))
  r.mu.Lock()
  defer r.mu.Unlock()
  if prior, exists := r.directoryInputs[key]; exists && (prior.Digest != proof.Digest || !equalObservedString(prior.Realpath, proof.Realpath)) {
    r.incomplete = true
  }
  r.directoryInputs[key] = *proof
}

// readDirectory lists a directory with the proof of the listing, which is nil
// when any part of it could not be settled. It is not the compiler's
// GetAccessibleEntries: native links and special entries have different
// selection semantics. The native directory predicate retains names, kinds and
// link bytes in the same versioned encoding as executable config membership.
// Metadata and physical spelling bracket the actual listing and supplemental
// entry/link reads. No child content is read. A missing directory has no path to
// name, as in settledEntry.
func (r *projectInputReader) readDirectory(name string) ([]os.DirEntry, *nativeInputPredicate, error) {
  before, beforeErr := os.Stat(name)
  var physicalBefore *string
  if beforeErr == nil {
    physicalBefore = r.physicalPath(name)
  }
  entries, err := os.ReadDir(name)
  if err != nil {
    return entries, nil, err
  }
  records := make([][]byte, 0, len(entries))
  complete := beforeErr == nil && physicalBefore != nil
  for _, entry := range entries {
    kind, target := configEntryKind(filepath.Join(name, entry.Name()), entry.Type(), os.Readlink)
    if kind == "symlink" && target == unreadableLinkTarget {
      // A consumed link whose target bytes cannot be observed has no proof.
      complete = false
    }
    records = append(records, []byte(entry.Name()+"\x00"+kind+"\x00"+target))
  }
  after, afterErr := os.Stat(name)
  physical := r.physicalPath(name)
  complete = complete && afterErr == nil && equalObservedString(physicalBefore, physical)
  if complete {
    complete = os.SameFile(before, after) && before.Mode() == after.Mode() && before.Size() == after.Size() && before.ModTime().Equal(after.ModTime())
  }
  if !complete {
    return entries, nil, nil
  }
  sort.Slice(records, func(i, j int) bool { return bytes.Compare(records[i], records[j]) < 0 })
  sum := sha256.Sum256(bytes.Join(records, []byte{0}))
  return entries, &nativeInputPredicate{Version: 1, Kind: "directory", Digest: hex.EncodeToString(sum[:]), IdentityStable: true, Realpath: physical, Scope: "cache"}, nil
}

// Readlink records the selected entry's kind or link bytes alongside its native
// answer. A changed entry or unexplained failure withdraws the whole generation.
// The path comes first, as in observeEntry.
func (r *projectInputReader) Readlink(name string) (string, error) {
  physical := r.physicalPath(name)
  before, beforeErr := os.Lstat(name)
  target, err := os.Readlink(name)
  after, afterErr := os.Lstat(name)
  stable := beforeErr == nil && afterErr == nil && os.SameFile(before, after) && before.Mode() == after.Mode() && before.Size() == after.Size() && before.ModTime().Equal(after.ModTime())
  encoded := ""
  if stable {
    if err == nil {
      encoded = "symlink\x00" + target
    } else if before.Mode()&os.ModeSymlink == 0 {
      kind := "other"
      if before.IsDir() {
        kind = "directory"
      } else if before.Mode().IsRegular() {
        kind = "file"
      }
      encoded = kind + "\x00"
    } else {
      stable = false
    }
  } else if os.IsNotExist(beforeErr) && os.IsNotExist(afterErr) && os.IsNotExist(err) {
    stable = true
    encoded = "missing\x00"
  }
  if physical == nil {
    // A dangling link has no physical path; any other failure is unexplained.
    if _, targetErr := os.Stat(name); !os.IsNotExist(targetErr) {
      stable = false
    }
  }
  if !stable {
    r.Unavailable()
    return target, err
  }
  sum := sha256.Sum256([]byte(encoded))
  predicate := nativeInputPredicate{Version: 1, Kind: "entry", Digest: hex.EncodeToString(sum[:]), IdentityStable: true, Realpath: physical, Scope: "cache"}
  r.mu.Lock()
  key := filepath.Clean(absoluteInputName(name))
  if !filepath.IsAbs(key) {
    r.incomplete = true
  }
  if prior, exists := r.nativeInputs[key]; exists && (prior.Digest != predicate.Digest || !equalObservedString(prior.Realpath, predicate.Realpath)) {
    r.incomplete = true
  }
  r.nativeInputs[key] = predicate
  r.mu.Unlock()
  return target, err
}

// EvalSymlinks returns the caller's native result spelling while recording the
// physical path; an unresolved native path never becomes a proof.
func (r *projectInputReader) EvalSymlinks(name string) (string, error) {
  physical := r.physicalPath(name)
  resolved, err := filepath.EvalSymlinks(name)
  if err != nil {
    r.Unavailable()
    return resolved, err
  }
  r.observeEntry(name, nil, physical)
  return resolved, err
}

// WalkDir mirrors filepath.WalkDir using this reader's actual Lstat and ReadDir
// results. It does not enumerate a skipped directory or follow a linked entry.
func (r *projectInputReader) WalkDir(root string, visit fs.WalkDirFunc) error {
  return publicrule.WalkProjectInputs(r, root, visit)
}

// absoluteInputName records the same address the OS call resolved against its
// current working directory; it does not reinterpret a contributor path as
// project-root-relative or change that call's native result/error spelling.
func absoluteInputName(name string) string {
  absolute, err := filepath.Abs(name)
  if err != nil {
    return name
  }
  return absolute
}

// observe records a native predicate only with an absolute call address.
func (r *projectInputReader) observe(name string, value observedInput) {
  absolute, err := filepath.Abs(name)
  if err != nil {
    r.Unavailable()
    return
  }
  r.compiler.observe(absolute, value)
}
