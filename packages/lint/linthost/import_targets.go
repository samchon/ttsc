package linthost

import (
  "encoding/binary"
  "hash/maphash"
  "io/fs"
  "os"
  "path/filepath"
  "strings"
  "sync"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// importTargets resolves relative imports to files on disk for the boundary
// rules, and keeps the answers between the cycles of a resident host.
//
// Creating, deleting or renaming a file moves an answer without any event the
// host is sure to receive: the target can lie outside the Program. Each cycle
// therefore checks the listings a retained answer needs. It probes again
// when a directory changed or could not be listed, or when a listing alone
// cannot decide a target, such as a link. A changed answer makes its importers
// run their rules again.
type importTargets struct {
  mu          sync.Mutex
  targets     map[string]*importTarget
  directories map[string]*probedDirectory
  // listings holds what this cycle read of a directory.
  listings map[string]*directoryListing
  reading  map[string]*importRead[directoryListing]
  probing  map[string]*importRead[importTarget]
  // A borrowed check publishes only what its current readers ask for. The
  // previous answers are candidates until a reader confirms them (#3236).
  previous map[string]*importTarget
  // version counts the cycles that found a stale target.
  version uint64
  // Only a standalone resident host refreshes earlier answers eagerly.
  // Check new answers and those that lost their last reader at cycle end.
  standalone bool
  candidates []*importTarget
  // inputs records the directories and links this cycle's answers rest on. It is
  // nil in a check that records no inputs, and between two cycles of a resident
  // host. A linked check always records them.
  inputs *projectInputReader
  // paths and pathsGeneration name the state of the host's physical paths the
  // kept proofs belong to, since each holds the physical path of its directory.
  paths           *physicalPaths
  pathsGeneration uint64
  confirmPaths    bool
  work            importTargetWork
}

// importExtensions lists the endings that an import may leave out, in the order
// in which they are tried.
var importExtensions = [...]string{
  ".ts", ".tsx", ".mts", ".cts", ".d.ts", ".d.mts", ".d.cts", ".js", ".jsx", ".mjs", ".cjs",
}

// sourceExtensions lists what an import with a JavaScript extension names before
// the JavaScript file itself.
var sourceExtensions = map[string][]string{
  ".js":  {".ts", ".tsx", ".d.ts"},
  ".jsx": {".tsx", ".ts", ".d.ts"},
  ".mjs": {".mts", ".d.mts"},
  ".cjs": {".cts", ".d.cts"},
}

// importTargetWork counts the filesystem work of an importTargets. A proof costs
// several questions beside its listing.
type importTargetWork struct{ listings, proofs, stats, resolutions int }

// importTarget is the file an import path named when it was resolved.
type importTarget struct {
  query string
  path  string
  ok    bool
  // stale marks an answer that later moved. It is written between the walks.
  stale bool
  // followed marks an answer no listing decides alone, such as a link's.
  followed bool
  // indexed means the search reached the index files inside the target.
  indexed bool
  // readers counts references from standalone cached file results.
  readers int
}

// probedDirectory is a directory some target read.
type probedDirectory struct {
  digest uint64
  // proof is the listing's proof for as long as digest stays, or nil when the
  // directory must be read through inputs again.
  proof   *inputledger.NativePredicate
  targets map[string]struct{}
}

type entryKind uint8

const (
  entryMissing entryKind = iota
  entryFile
  entryDirectory
  entryFollowed
)

// directoryListing is one reading of a directory's entries.
type directoryListing struct {
  digest uint64
  // failed marks a directory that exists and could not be listed.
  failed bool
  // missing marks a directory that does not exist.
  missing bool
  // linked marks an entry whose target digest does not hold.
  linked bool
  // proof is what inputs recorded, if digest covers all of it.
  proof   *inputledger.NativePredicate
  entries map[string]entryKind
  // folded holds the names without case, which a filesystem may ignore.
  folded map[string]struct{}
  // same means the entries still answer the previous cycle's questions.
  same bool
}

func newImportTargets() *importTargets {
  return &importTargets{
    targets:     map[string]*importTarget{},
    directories: map[string]*probedDirectory{},
    listings:    map[string]*directoryListing{},
    reading:     map[string]*importRead[directoryListing]{},
    probing:     map[string]*importRead[importTarget]{},
  }
}

var importTargetSeed = maphash.MakeSeed()

// read lists directory and records it in inputs. The record is one predicate for
// all names of the directory, since most probed names are absent and a record for
// each would cost every later check a question per name.
func (t *importTargets) read(directory string) *directoryListing {
  if t.inputs == nil {
    return newDirectoryListing(os.ReadDir(directory))
  }
  t.mu.Lock()
  t.work.proofs++
  t.mu.Unlock()
  entries, proof, err := t.inputs.readDirectory(directory)
  listing := newDirectoryListing(entries, err)
  if listing.missing {
    // A missing directory has no listing to prove, but its absence is a fact.
    if _, err := t.inputs.Stat(directory); err == nil {
      t.inputs.Unavailable()
    }
    return listing
  }
  t.inputs.recordDirectory(directory, proof)
  if !listing.linked {
    listing.proof = proof
  }
  return listing
}

// stat asks what path leads to, and records the answer in inputs.
func (t *importTargets) stat(path string) (os.FileInfo, error) {
  if t.inputs == nil {
    return os.Stat(path)
  }
  return t.inputs.Stat(path)
}

func newDirectoryListing(entries []fs.DirEntry, err error) *directoryListing {
  listing := &directoryListing{entries: map[string]entryKind{}, folded: map[string]struct{}{}}
  if err != nil {
    listing.missing = absentInput(err)
    listing.failed = !listing.missing
    return listing
  }
  var hash maphash.Hash
  hash.SetSeed(importTargetSeed)
  var length [8]byte
  for _, entry := range entries {
    kind := entryFile
    switch mode := entry.Type(); {
    case mode&(fs.ModeSymlink|fs.ModeIrregular) != 0:
      kind, listing.linked = entryFollowed, true
    case mode.IsDir():
      kind = entryDirectory
    }
    name := entry.Name()
    listing.entries[name] = kind
    listing.folded[strings.ToLower(name)] = struct{}{}
    binary.LittleEndian.PutUint64(length[:], uint64(len(name)))
    _, _ = hash.Write(length[:])
    _, _ = hash.WriteString(name)
    _ = hash.WriteByte(byte(kind))
  }
  listing.digest = hash.Sum64()
  return listing
}

// kind answers one name of the directory. A name whose spelling the filesystem
// may map to another entry stays entryFollowed, as a link does.
func (l *directoryListing) kind(name string) entryKind {
  if l.failed {
    return entryFollowed
  }
  if kind, ok := l.entries[name]; ok {
    return kind
  }
  if len(l.entries) == 0 {
    return entryMissing
  }
  for i := range len(name) {
    if c := name[i]; c >= 0x80 || c == '~' || c == ':' || c == '/' || c == '\\' {
      return entryFollowed
    }
  }
  if strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") {
    return entryFollowed
  }
  if _, ok := l.folded[strings.ToLower(name)]; ok {
    return entryFollowed
  }
  return entryMissing
}

// importRead belongs to one in-flight question. A probe can ask for a listing
// under the same name, so each kind of question has its own pending map.
type importRead[T any] struct {
  done   chan struct{}
  answer *T
  fault  any
}

// readImportOnce shares the read itself, including its input observations.
// Other names may proceed while the owner is outside the lock (#3236).
func readImportOnce[T any](t *importTargets, name string, answers map[string]*T, pending map[string]*importRead[T], read func(string) *T) (answer *T) {
  t.mu.Lock()
  if answer := answers[name]; answer != nil {
    t.mu.Unlock()
    return answer
  }
  if active, busy := pending[name]; busy {
    if active == nil {
      active = &importRead[T]{done: make(chan struct{})}
      pending[name] = active
    }
    t.mu.Unlock()
    <-active.done
    if active.fault != nil {
      panic(active.fault)
    }
    return active.answer
  }
  // Only an overlapping reader needs a channel.
  pending[name] = nil
  t.mu.Unlock()
  defer func() {
    fault := recover()
    t.mu.Lock()
    if active := pending[name]; active != nil {
      active.answer, active.fault = answer, fault
      close(active.done)
    }
    delete(pending, name)
    if fault == nil {
      answers[name] = answer
    }
    t.mu.Unlock()
    if fault != nil {
      panic(fault)
    }
  }()
  return read(name)
}

func (t *importTargets) listing(directory string) *directoryListing {
  return readImportOnce(t, directory, t.listings, t.reading, t.currentListing)
}

func (t *importTargets) currentListing(directory string) *directoryListing {
  t.mu.Lock()
  t.work.listings++
  t.mu.Unlock()
  if t.previous == nil {
    return t.read(directory)
  }
  before := t.directories[directory]
  if before != nil && before.proof != nil && t.proofStillNames(directory, before.proof) {
    listing := newDirectoryListing(os.ReadDir(directory))
    if listing.digest == before.digest && !listing.failed && !listing.missing {
      t.inputs.recordDirectory(directory, before.proof)
      listing.proof, listing.same = before.proof, true
      return listing
    }
  }
  listing := t.read(directory)
  listing.same = before != nil && listing.digest == before.digest && !listing.failed
  return listing
}

// A replaced parent link can leave the same names in another directory.
// Selection already confirmed the Program's directories. Check any other
// physical spelling before listing, without adding it to the source index.
func (t *importTargets) proofStillNames(directory string, proof *inputledger.NativePredicate) bool {
  if !t.confirmPaths {
    return true
  }
  if current := t.paths.directories[directory]; current != nil && current.generation == t.pathsGeneration {
    return equalObservedString(proof.Realpath, &current.physical)
  }
  return equalObservedString(proof.Realpath, t.inputs.physicalPath(directory))
}

// resolve returns the file the import path target names.
func (t *importTargets) resolve(target string) *importTarget {
  return readImportOnce(t, target, t.targets, t.probing, t.currentTarget)
}

func (t *importTargets) currentTarget(target string) *importTarget {
  before := t.previous[target]
  // A new file can shadow a directory. Only a still-equal parent permits
  // consulting the earlier index directory before resolving the name.
  if before != nil && !before.followed && t.listing(filepath.Dir(target)).same && (!before.indexed || t.listing(target).same) {
    return before
  }
  answer, read := t.probe(target)
  answer.indexed = len(read) == 2
  t.mu.Lock()
  defer t.mu.Unlock()
  t.work.resolutions++
  if t.previous != nil {
    if before != nil && before.ok == answer.ok && before.path == answer.path {
      before.followed, before.indexed = answer.followed, answer.indexed
      return before
    }
    return answer
  }
  if t.standalone {
    t.candidates = append(t.candidates, answer)
  }
  for _, directory := range read {
    probed := t.directories[directory]
    if probed == nil {
      listing := t.listings[directory]
      probed = &probedDirectory{digest: listing.digest, proof: listing.proof, targets: map[string]struct{}{}}
      t.directories[directory] = probed
    }
    probed.targets[target] = struct{}{}
  }
  return answer
}

// probe returns the file the import path target names, with the directories it
// read. As TypeScript does, it tries the sources a JavaScript name stands for,
// the exact path, each appended extension and each index file. A path can end in
// a dotted name such as `user.service`, so no ending excludes a candidate.
func (t *importTargets) probe(target string) (*importTarget, []string) {
  answer := &importTarget{query: target}
  kindOf := func(listing *directoryListing, path, name string) entryKind {
    kind := listing.kind(name)
    if kind != entryFollowed {
      return kind
    }
    answer.followed = true
    t.mu.Lock()
    t.work.stats++
    t.mu.Unlock()
    info, err := t.stat(path)
    switch {
    case err != nil:
      return entryMissing
    case info.IsDir():
      return entryDirectory
    }
    return entryFile
  }
  found := func(path string) *importTarget {
    answer.ok, answer.path = true, path
    if absolute, err := filepath.Abs(path); err == nil {
      answer.path = absolute
    }
    return answer
  }
  parent := filepath.Dir(target)
  read := []string{parent}
  entries, base := t.listing(parent), filepath.Base(target)
  written := filepath.Ext(base)
  for _, extension := range sourceExtensions[written] {
    path, name := strings.TrimSuffix(target, written)+extension, strings.TrimSuffix(base, written)+extension
    if kindOf(entries, path, name) == entryFile {
      return found(path), read
    }
  }
  itself := kindOf(entries, target, base)
  if itself == entryFile {
    return found(target), read
  }
  for _, extension := range importExtensions {
    if kindOf(entries, target+extension, base+extension) == entryFile {
      return found(target + extension), read
    }
  }
  if itself != entryDirectory {
    return answer, read
  }
  read, entries = append(read, target), t.listing(target)
  for _, extension := range importExtensions {
    name := "index" + extension
    if path := filepath.Join(target, name); kindOf(entries, path, name) == entryFile {
      return found(path), read
    }
  }
  return answer, read
}

// beginBorrowed leaves previous answers available without adding their proofs
// to a new check. Only a rule or a reusable finding can claim one (#3236).
func (t *importTargets) beginBorrowed(paths *physicalPaths) {
  t.confirmPaths = t.paths != paths || t.pathsGeneration != paths.generation
  t.paths, t.pathsGeneration = paths, paths.generation
  if t.previous == nil {
    t.previous = map[string]*importTarget{}
  }
  t.previous, t.targets = t.targets, t.previous
}

// confirmTargets validates the dependencies of a cached answer before the
// caller uses it. The standalone host already refreshed its index and can
// use its version. A borrowed check has to record even an unchanged answer.
func (t *importTargets) confirmTargets(targets []*importTarget) bool {
  if t == nil || t.previous == nil || t.inputs == nil {
    return true
  }
  for _, target := range targets {
    if t.resolve(target.query) != target {
      return false
    }
  }
  return true
}

// finishBorrowed keeps the digests of the directories this cycle actually
// listed. Neither an abandoned target nor its retired proof enters the next one.
func (t *importTargets) finishBorrowed() {
  clear(t.previous)
  for directory := range t.directories {
    if t.listings[directory] == nil {
      delete(t.directories, directory)
    }
  }
  for directory, listing := range t.listings {
    probed := t.directories[directory]
    if probed == nil {
      probed = &probedDirectory{}
      t.directories[directory] = probed
    }
    probed.digest, probed.proof = listing.digest, listing.proof
  }
}

// refresh starts a standalone cycle. It lists the directories earlier answers
// read and resolves what their changes can have moved before any walk starts.
func (t *importTargets) refresh(workers int) {
  clear(t.listings)
  directories := make([]string, 0, len(t.directories))
  for directory := range t.directories {
    directories = append(directories, directory)
  }
  listings := make([]*directoryListing, len(directories))
  runWorkers(workers, len(directories), func(i int) {
    directory := directories[i]
    listings[i] = t.read(directory)
  })
  t.work.listings += len(directories)
  moved := map[string]struct{}{}
  for i, directory := range directories {
    probed := t.directories[directory]
    probed.proof = listings[i].proof
    // The cycle can still ask an unchanged directory for another target.
    t.listings[directory] = listings[i]
    if probed.digest == listings[i].digest && !listings[i].failed {
      continue
    }
    probed.digest = listings[i].digest
    for target := range probed.targets {
      moved[target] = struct{}{}
    }
  }
  for target, answer := range t.targets {
    if answer.followed {
      moved[target] = struct{}{}
    }
  }
  if len(moved) == 0 {
    return
  }
  targets := make([]string, 0, len(moved))
  previous := make([]*importTarget, 0, len(moved))
  for target := range moved {
    targets, previous = append(targets, target), append(previous, t.targets[target])
    delete(t.targets, target)
  }
  runWorkers(workers, len(targets), func(i int) { t.resolve(targets[i]) })
  changed := false
  for i, target := range targets {
    next, before := t.targets[target], previous[i]
    if before == nil {
      continue
    }
    // A file can shadow an index, or the directory itself can disappear.
    // Other imports may still read this directory as their parent (#3273).
    if before.indexed && !next.indexed && filepath.Dir(target) != target {
      t.dropDirectoryTarget(target, target)
    }
    if next.ok == before.ok && next.path == before.path {
      // The importers keep the object they read, with what now decides it.
      before.followed, before.indexed = next.followed, next.indexed
      t.targets[target] = before
      continue
    }
    before.stale, changed = true, true
  }
  if changed {
    t.version++
  }
}

// finishStandalone waits for all file replacements and sibling removals.
// A new reader can take over an answer that an earlier one released (#3298).
func (t *importTargets) finishStandalone() {
  for _, answer := range t.candidates {
    target := answer.query
    if answer.readers != 0 || t.targets[target] != answer {
      continue
    }
    delete(t.targets, target)
    parent := filepath.Dir(target)
    t.dropDirectoryTarget(parent, target)
    if answer.indexed && parent != target {
      t.dropDirectoryTarget(target, target)
    }
  }
  t.candidates = nil
}

func (t *importTargets) dropDirectoryTarget(directory, target string) {
  probed := t.directories[directory]
  delete(probed.targets, target)
  if len(probed.targets) == 0 {
    delete(t.directories, directory)
  }
}

// externalReads records what one file's rules read outside its source.
type externalReads struct {
  targets map[string]*importTarget
  // modules holds the text of each specifier the Program was asked for.
  modules map[string]struct{}
  // packages holds the answer about each declaration file a rule asked for.
  packages map[string]packageAnswer
  // isolatedDeclarations is the answer about that option, if a rule asked.
  isolatedDeclarations *bool
  // unwatched marks a read nothing confirms between cycles, such as of a
  // manifest or the clock, so the rules that made it run in every cycle.
  unwatched bool
}

// ruleInputs answers a built-in rule that reads a file or the clock. While the
// inputs of the check are recorded, each answer becomes part of its proof, and a
// path that does not exist counts as one. The zero value records nothing.
type ruleInputs struct{ reader *projectInputReader }

// unwatchedInputs returns the reader of a rule whose answer depends on a file no
// index confirms between cycles, or on the clock. The rule then runs in every
// cycle. It must ask before it takes an answer another file left in the cycle's
// memo, since that answer rests on the same reads (samchon/ttsc#2981).
func (c *Context) unwatchedInputs() ruleInputs {
  if c == nil {
    return ruleInputs{}
  }
  if c.external != nil {
    c.external.unwatched = true
  }
  if c.cycleMemo == nil {
    return ruleInputs{}
  }
  return ruleInputs{reader: c.cycleMemo.inputs}
}

// ReadFile is os.ReadFile.
func (i ruleInputs) ReadFile(name string) ([]byte, error) {
  if i.reader == nil {
    return os.ReadFile(name)
  }
  return i.reader.ReadFile(name)
}

// Stat is os.Stat.
func (i ruleInputs) Stat(name string) (os.FileInfo, error) {
  if i.reader == nil {
    return os.Stat(name)
  }
  return i.reader.Stat(name)
}

// Now is time.Now. Asking it withdraws the proof of the check.
func (i ruleInputs) Now() time.Time {
  if i.reader != nil {
    i.reader.readsClock()
  }
  return time.Now()
}

// importTarget resolves an import path through the cycle's index.
func (c *Context) importTarget(target string) *importTarget {
  if c == nil || c.cycleMemo == nil {
    return newImportTargets().resolve(target)
  }
  if c.external == nil {
    return c.cycleMemo.importTargets().resolve(target)
  }
  answer := c.external.targets[target]
  if answer == nil {
    answer = c.cycleMemo.importTargets().resolve(target)
    if c.external.targets == nil {
      c.external.targets = map[string]*importTarget{}
    }
    c.external.targets[target] = answer
  }
  return answer
}
