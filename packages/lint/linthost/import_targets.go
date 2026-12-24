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
)

// importTargets resolves relative imports to files on disk for the boundary
// rules, and keeps the answers between the cycles of a resident host.
//
// Creating, deleting or renaming a file moves an answer without any event the
// host is sure to receive: the target can lie outside the Program. Each cycle
// therefore lists every directory an answer read once. It resolves again the
// targets of directories whose entries changed or could not be listed, and those
// no listing decides alone, such as a link. A target with another answer becomes
// stale, which makes its importers run their rules again.
type importTargets struct {
  mu          sync.Mutex
  targets     map[string]*importTarget
  directories map[string]*probedDirectory
  // listings holds what this cycle read of a directory.
  listings map[string]*directoryListing
  // version counts the cycles that found a stale target.
  version uint64
  // retained is the number of targets the last sweep left.
  retained int
  // inputs records the directories and links this cycle's answers rest on. It is
  // nil in a check that records no inputs, and between two cycles of a resident
  // host. A linked check always records them.
  inputs *projectInputReader
  // paths and pathsGeneration name the state of the host's physical paths the
  // kept proofs belong to, since each holds the physical path of its directory.
  paths           *physicalPaths
  pathsGeneration uint64
  work            importTargetWork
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
}

// probedDirectory is a directory some target read.
type probedDirectory struct {
  digest uint64
  // proof is the listing's proof for as long as digest stays, or nil when the
  // directory must be read through inputs again.
  proof   *nativeInputPredicate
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
  proof   *nativeInputPredicate
  entries map[string]entryKind
  // folded holds the names without case, which a filesystem may ignore.
  folded map[string]struct{}
}

func newImportTargets() *importTargets {
  return &importTargets{
    targets:     map[string]*importTarget{},
    directories: map[string]*probedDirectory{},
    listings:    map[string]*directoryListing{},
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
    listing.missing = os.IsNotExist(err)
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

// listing returns this cycle's reading of directory.
func (t *importTargets) listing(directory string) *directoryListing {
  t.mu.Lock()
  listing := t.listings[directory]
  t.mu.Unlock()
  if listing != nil {
    return listing
  }
  read := t.read(directory)
  t.mu.Lock()
  defer t.mu.Unlock()
  if listing = t.listings[directory]; listing == nil {
    t.work.listings++
    listing = read
    t.listings[directory] = read
  }
  return listing
}

// resolve returns the file the import path target names.
func (t *importTargets) resolve(target string) *importTarget {
  t.mu.Lock()
  known := t.targets[target]
  t.mu.Unlock()
  if known != nil {
    return known
  }
  answer, read := t.probe(target)
  t.mu.Lock()
  defer t.mu.Unlock()
  if known = t.targets[target]; known != nil {
    return known
  }
  t.work.resolutions++
  t.targets[target] = answer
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
  for _, extension := range boundarySourceExtensions[written] {
    path, name := strings.TrimSuffix(target, written)+extension, strings.TrimSuffix(base, written)+extension
    if kindOf(entries, path, name) == entryFile {
      return found(path), read
    }
  }
  itself := kindOf(entries, target, base)
  if itself == entryFile {
    return found(target), read
  }
  for _, extension := range boundaryImportExtensions {
    if kindOf(entries, target+extension, base+extension) == entryFile {
      return found(target + extension), read
    }
  }
  if itself != entryDirectory {
    return answer, read
  }
  read, entries = append(read, target), t.listing(target)
  for _, extension := range boundaryImportExtensions {
    name := "index" + extension
    if path := filepath.Join(target, name); kindOf(entries, path, name) == entryFile {
      return found(path), read
    }
  }
  return answer, read
}

// followPaths drops the kept proofs whose directory has another physical path
// now. A link that leads to equal names elsewhere leaves every listing as it is.
//
// The host's path index answers for the directories. It keeps only those that hold
// sources, which the cycle asks it for anyway, and resolves any other one again.
// The caller lists the directories afterwards, so a link that moves in between
// leaves the old path in a proof, which a later comparison refuses.
func (t *importTargets) followPaths(paths *physicalPaths, workers int) {
  if t.paths == paths && t.pathsGeneration == paths.generation {
    return
  }
  t.paths, t.pathsGeneration = paths, paths.generation
  var proven []string
  for directory, probed := range t.directories {
    if probed.proof != nil {
      proven = append(proven, directory)
    }
  }
  paths.confirm(proven, workers)
  for _, directory := range proven {
    probed := t.directories[directory]
    if !equalObservedString(probed.proof.Realpath, &paths.directories[directory].physical) {
      probed.proof = nil
    }
  }
}

// refresh starts a cycle: it lists the directories earlier answers read and
// resolves again what their changes can have moved. No walk may run meanwhile.
//
// The kept answers rest on these directories in this cycle too, so inputs gets a
// record of each. An unchanged directory without links brings its earlier proof,
// which spares it the questions a new proof asks beside the listing.
func (t *importTargets) refresh(workers int) {
  clear(t.listings)
  directories := make([]string, 0, len(t.directories))
  for directory := range t.directories {
    directories = append(directories, directory)
  }
  listings := make([]*directoryListing, len(directories))
  runWorkers(workers, len(directories), func(i int) {
    directory := directories[i]
    if probed := t.directories[directory]; t.inputs != nil && probed.proof != nil {
      listing := newDirectoryListing(os.ReadDir(directory))
      if listing.digest == probed.digest && !listing.failed && !listing.missing {
        t.inputs.recordDirectory(directory, probed.proof)
        listing.proof = probed.proof
        listings[i] = listing
        return
      }
    }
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
    if next.ok == before.ok && next.path == before.path {
      // The importers keep the object they read, with what now decides it.
      before.followed = next.followed
      t.targets[target] = before
      continue
    }
    before.stale, changed = true, true
  }
  if changed {
    t.version++
  }
}

// crowded reports whether a sweep is due. Sweeping only after the targets have
// doubled keeps its cost proportional to the targets that were added.
func (t *importTargets) crowded() bool { return len(t.targets) > 2*t.retained+256 }

// sweep drops the targets no retained result read.
func (t *importTargets) sweep(live map[*importTarget]struct{}) {
  for target, answer := range t.targets {
    if _, ok := live[answer]; !ok {
      delete(t.targets, target)
    }
  }
  for directory, probed := range t.directories {
    for target := range probed.targets {
      if t.targets[target] == nil {
        delete(probed.targets, target)
      }
    }
    if len(probed.targets) == 0 {
      delete(t.directories, directory)
    }
  }
  t.retained = len(t.targets)
}

// externalReads records what one file's rules read outside its source.
type externalReads struct {
  targets map[string]*importTarget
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
