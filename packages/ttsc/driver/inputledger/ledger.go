package inputledger

import (
  "crypto/sha256"
  "encoding/hex"
  "iter"
  "maps"
  "path/filepath"
  "slices"
  "sync"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// Ledger is a file system that keeps each answer it gives to a compiler. A
// later request can therefore prove which bytes and which missing candidates
// produced a resident Program, instead of attaching the hashes of a disk that
// was read after the compile.
//
// It keeps absolute paths only, one record for all spellings that the compiler
// takes for one file. FS is the file system that answers. Whoever replaces it
// gives one with the same case policy.
//
// @evidence contracts/common.md#principled-implementation The proof is what the compiler was told while it was told it. An answer that contradicts an earlier one leaves a failure that no later agreement removes.
// @evidence contracts/common.md#clear-and-simple-design One record per path holds its first spelling, its answers and its failure, so none of them can be present without the others.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is read again to complete a proof, and a path that nobody asked about stays unobserved.
// @evidence contracts/common.md#meaningful-documentation The comment states what is kept, under which key, and what a replacement of FS owes.
// @evidence contracts/portability.md#os-neutral-implementation The case policy is that of the file system. The first spelling stays native beside the physical path of the adapter.
// @evidence contracts/performance.md#efficient-algorithms A question adds one key, one map access and one merge to the answer. A successful existence question asks for the physical path as well.
// @evidence contracts/performance.md#reuse-equivalent-work Every proof of a Program is taken from the records, and an edit renews the texts that it changed.
// @evidence contracts/performance.md#bound-retention-and-release-resources One record per asked path lives as long as the owner of the ledger, and Renew gives the records away. No handle is held.
type Ledger struct {
  vfs.FS
  policy tspath.CaseSensitivity
  mu     sync.Mutex
  held   map[string]Held
  // order lists the keys of the paths that were asked by name, first one first.
  order []string
  // aliases holds the keys that lead to a physical one. It is built on the
  // first edit and dropped when another physical path joins.
  aliases map[string][]string
}

// Held is what a ledger holds about one path.
//
// @evidence contracts/common.md#principled-implementation The answers stay beside a failure, so a reader can still see which questions were asked.
// @evidence contracts/common.md#clear-and-simple-design One value names a path, its answers and what is wrong with them.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An empty Path marks a text that is known only as the target of a link, and it is not presented as a question of its own.
// @evidence contracts/common.md#meaningful-documentation Each member states what it means when it is empty.
// @evidence contracts/portability.md#os-neutral-implementation Path has the native spelling of the question, and Key the compiler's.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type holds answers and computes nothing.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The type holds answers and coordinates no reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The ledger owns the retention, and the value holds no handle.
type Held struct {
  // Key is the text under which the compiler finds the path.
  Key string
  // Path is the cleaned spelling of the first question. It is empty for the
  // target of a link that was read and never asked about by its own name.
  Path string
  // Observation holds the answers. Beside a failure it proves nothing.
  Observation Observation
  // Failure is the first contradiction between the answers.
  Failure Failure
  // NoFile and NoDirectory say that a question for one was answered with no,
  // whatever another question about the path was told.
  NoFile, NoDirectory bool
}

// New returns an empty ledger over inner, with its case policy.
//
// @evidence contracts/common.md#principled-implementation The records use the policy by which inner itself compares names.
// @evidence contracts/common.md#clear-and-simple-design One argument is all that a ledger depends on.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The policy is asked and not derived from the name of the system.
// @evidence contracts/common.md#meaningful-documentation The sentence states what the ledger takes from inner.
// @evidence contracts/portability.md#os-neutral-implementation The adapter answers for the letter case on each system.
// @evidenceExclude contracts/performance.md#efficient-algorithms The constructor makes one map.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A new ledger has nothing to reuse.
// @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the ledger, which holds inner and no record yet.
func New(inner vfs.FS) *Ledger {
  return &Ledger{FS: inner, policy: vfs.CaseSensitivityOf(inner), held: map[string]Held{}}
}

// CaseSensitivity returns the policy under which the records were made.
//
// @evidence contracts/common.md#principled-implementation The keys of the records depend on this policy, so it is the one that readers of the ledger need.
// @evidence contracts/common.md#clear-and-simple-design It returns one field.
// @evidence contracts/common.md#prohibited-implementation-shortcuts It does not ask FS again, whose answer could no longer describe the keys.
// @evidence contracts/common.md#meaningful-documentation The sentence names the moment that the answer belongs to.
// @evidence contracts/portability.md#os-neutral-implementation The policy came from the file system.
// @evidenceExclude contracts/performance.md#efficient-algorithms It returns one field.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work It returns one field.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It returns one field.
func (l *Ledger) CaseSensitivity() tspath.CaseSensitivity { return l.policy }

// FileExists answers from FS and keeps the answer, with the physical path of a
// file that exists.
//
// @evidence contracts/common.md#principled-implementation Existence takes part in a resolution, but only ReadFile returns bytes that can influence the Program, so no text is claimed.
// @evidence contracts/common.md#clear-and-simple-design The answer is passed on as it came.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The missing text stays missing and becomes no guessed digest.
// @evidence contracts/common.md#meaningful-documentation The sentence states what is kept beside the answer.
// @evidenceExclude contracts/portability.md#os-neutral-implementation FS owns the question on each system.
// @evidence contracts/performance.md#efficient-algorithms A resolver's probe is not doubled by a read of the file.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The compiler's own cache decides how often it asks.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The ledger documents what it retains.
func (l *Ledger) FileExists(file tspath.RootedFilePath) bool {
  exists := l.FS.FileExists(file)
  path := tspath.RootedPath(file)
  observation := Observation{FileExists: &exists}
  if exists {
    observation.Realpath = l.physical(path)
  }
  l.Observe(string(path), observation)
  return exists
}

// observedReader is a file system that can answer a read together with its
// observation, because it has read and digested the file before.
type observedReader interface {
  ReadObserved(file tspath.RootedFilePath) (string, *Read)
}

// ReadFile answers from FS and keeps the digest of the text, with the physical
// path of the file. An FS that has a method ReadObserved is asked for its own
// digest instead of a second one.
//
// @evidence contracts/common.md#principled-implementation The digest is of the text that the compiler received, after the decoding of the adapter.
// @evidence contracts/common.md#clear-and-simple-design ObserveRead and a reader with a digest of its own give the same two values.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A failed read is kept as one and not taken for a missing file.
// @evidence contracts/common.md#meaningful-documentation The comment names what is kept and the method that spares a digest.
// @evidenceExclude contracts/portability.md#os-neutral-implementation FS owns the read and the decoding on each system.
// @evidence contracts/performance.md#efficient-algorithms One read and one pass over the text.
// @evidence contracts/performance.md#reuse-equivalent-work Ledgers over one reader with observations share its reads and digests.
// @evidence contracts/performance.md#bound-retention-and-release-resources The text goes to the caller, and only its digest is kept.
func (l *Ledger) ReadFile(file tspath.RootedFilePath) (string, bool) {
  var contents string
  var read *Read
  if reader, shared := l.FS.(observedReader); shared {
    contents, read = reader.ReadObserved(file)
  } else {
    contents, read = ObserveRead(l.FS, file)
  }
  path := tspath.RootedPath(file)
  observation := Observation{ReadFile: read}
  if read.OK {
    observation.Realpath = l.physical(path)
  }
  l.Observe(string(path), observation)
  return contents, read.OK
}

// ObserveRead reads file and digests its text. A ledger keeps absolute paths
// only, so the text of a bundled library gets no digest (samchon/ttsc#2782).
//
// @evidence contracts/common.md#principled-implementation The digest belongs to the returned text, so both come from one read.
// @evidence contracts/common.md#clear-and-simple-design A ledger and a reader that several of them share build the value here.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A failed read has no digest, and none is invented for a library.
// @evidence contracts/common.md#meaningful-documentation The comment states which text has no digest and why.
// @evidence contracts/portability.md#os-neutral-implementation The native rule for an absolute path tells a file of the disk from one inside the compiler.
// @evidence contracts/performance.md#efficient-algorithms One pass over the text, and none over that of a library.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller keeps the value for as long as the text holds.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func ObserveRead(disk vfs.FS, file tspath.RootedFilePath) (string, *Read) {
  contents, ok := disk.ReadFile(file)
  read := &Read{OK: ok}
  if ok && filepath.IsAbs(string(file)) {
    digest := sha256.Sum256([]byte(contents))
    read.Hash = hex.EncodeToString(digest[:])
  }
  return contents, read
}

// DirectoryExists answers from FS and keeps the answer, with the physical path
// of a folder that exists.
//
// @evidence contracts/common.md#principled-implementation A no to this question is kept apart from a no to FileExists, because each names another missing thing.
// @evidence contracts/common.md#clear-and-simple-design The answer is passed on as it came.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The members of the folder stay unasked and unclaimed.
// @evidence contracts/common.md#meaningful-documentation The sentence states what is kept beside the answer.
// @evidenceExclude contracts/portability.md#os-neutral-implementation FS owns the question on each system.
// @evidence contracts/performance.md#efficient-algorithms One question, and a second one for the physical path of a folder that exists.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The compiler's own cache decides how often it asks.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The ledger documents what it retains.
func (l *Ledger) DirectoryExists(directory tspath.RootedDirectoryPath) bool {
  exists := l.FS.DirectoryExists(directory)
  path := tspath.RootedPath(directory)
  observation := Observation{DirectoryExists: &exists}
  if exists {
    observation.Realpath = l.physical(path)
  }
  l.Observe(string(path), observation)
  return exists
}

// GetAccessibleEntries answers from FS and keeps the names, by ObserveListing.
//
// @evidence contracts/common.md#principled-implementation The members that the compiler was told are the ones that a later listing must repeat.
// @evidence contracts/common.md#clear-and-simple-design ObserveListing owns the form of the record.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An empty listing is kept as such and proves no missing folder.
// @evidence contracts/common.md#meaningful-documentation The sentence names the owner of the recorded form.
// @evidenceExclude contracts/portability.md#os-neutral-implementation FS owns the listing on each system.
// @evidence contracts/performance.md#efficient-algorithms The names are copied once.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The compiler's own cache decides how often it asks.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The ledger documents what it retains.
func (l *Ledger) GetAccessibleEntries(directory tspath.RootedDirectoryPath) vfs.Entries {
  entries := l.FS.GetAccessibleEntries(directory)
  l.Observe(string(directory), ObserveListing(entries))
  return entries
}

// Stat answers from FS and keeps the kind of the path: missing, a directory or
// a file, the last two with the physical path.
//
// @evidence contracts/common.md#principled-implementation The compiler decides by the kind, so the kind is what a later answer must repeat.
// @evidence contracts/common.md#clear-and-simple-design Three words cover every answer of the adapter.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Size and time are not kept as a proof of content.
// @evidence contracts/common.md#meaningful-documentation The sentence lists the kinds and what is kept beside them.
// @evidenceExclude contracts/portability.md#os-neutral-implementation FS owns the question on each system.
// @evidence contracts/performance.md#efficient-algorithms One question, and a second one for the physical path of what exists.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The compiler's own cache decides how often it asks.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The ledger documents what it retains.
func (l *Ledger) Stat(path tspath.RootedPath) vfs.FileInfo {
  info := l.FS.Stat(path)
  kind := "missing"
  observation := Observation{Stat: &kind}
  if info != nil {
    kind = "file"
    if info.IsDir() {
      kind = "directory"
    }
    observation.Realpath = l.physical(path)
  }
  l.Observe(string(path), observation)
  return info
}

// Realpath answers from FS and keeps the answer.
//
// @evidence contracts/common.md#principled-implementation The compiler joins two names of one file by this answer, so a later answer must repeat it.
// @evidence contracts/common.md#clear-and-simple-design The answer is passed on as it came.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An empty answer is kept as a failed one.
// @evidence contracts/common.md#meaningful-documentation The sentence states the whole operation.
// @evidenceExclude contracts/portability.md#os-neutral-implementation FS owns the question on each system.
// @evidenceExclude contracts/performance.md#efficient-algorithms One question is passed on.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The compiler's own cache decides how often it asks.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The ledger documents what it retains.
func (l *Ledger) Realpath(path tspath.RootedPath) tspath.RootedPath {
  realpath := l.FS.Realpath(path)
  l.Observe(string(path), Observation{Realpath: observeRealpath(string(realpath))})
  return realpath
}

func (l *Ledger) physical(path tspath.RootedPath) *Realpath {
  return observeRealpath(string(l.FS.Realpath(path)))
}

func observeRealpath(realpath string) *Realpath {
  if realpath == "" {
    return &Realpath{}
  }
  return &Realpath{OK: true, Path: filepath.Clean(realpath)}
}

// key returns the text under which path is held, empty for one that is not
// absolute.
func (l *Ledger) key(path string) string {
  if !filepath.IsAbs(path) {
    return ""
  }
  return pathidentity.CompilerKey(path, l.policy)
}

// Observe keeps an answer about path that the caller got elsewhere, under the
// rules of the ledger's own answers. A path that is not absolute is left out.
//
// @evidence contracts/common.md#principled-implementation An input that was read beside the compiler belongs to the same proof, and a contradiction with a compiler's answer must show.
// @evidence contracts/common.md#clear-and-simple-design The questions of the file system keep their answers through this method too, so there is one rule for both.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Only the given answers are kept. The others about path stay unasked.
// @evidence contracts/common.md#meaningful-documentation The comment states whose answer it is, the rules and the path that is left out.
// @evidence contracts/portability.md#os-neutral-implementation The native rule decides whether a path is absolute, and the spelling stays native.
// @evidence contracts/performance.md#efficient-algorithms One key and one merge, and a second pair for a text that was read through a link.
// @evidence contracts/performance.md#reuse-equivalent-work A text joins its physical path, so its other names need no second read.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The ledger documents what it retains.
func (l *Ledger) Observe(path string, observation Observation) {
  key := l.key(path)
  if key == "" {
    return
  }
  denied := func(answer *bool) bool { return answer != nil && !*answer }
  next := Held{
    Key:         key,
    Path:        filepath.Clean(path),
    Observation: observation,
    NoFile:      denied(observation.FileExists),
    NoDirectory: denied(observation.DirectoryExists),
  }
  l.mu.Lock()
  defer l.mu.Unlock()
  l.merge(next)
  // A compiler read can arrive through an 8.3, case-variant, or already-real
  // spelling while resolution recorded the selected lexical alias. Index the
  // returned bytes by the final physical path too, so proof can join the two
  // observations without another disk read.
  if read, realpath := next.Observation.ReadFile, next.Observation.Realpath; read != nil && read.OK && realpath != nil && realpath.OK {
    if physical := l.key(realpath.Path); physical != "" && physical != next.Key {
      next.Key, next.Path = physical, ""
      l.merge(next)
    }
  }
}

// merge adds next to what is held under its key while the caller holds l.mu.
// The first spelling of a path stays, and gives the path its place in the order.
func (l *Ledger) merge(next Held) {
  previous, found := l.held[next.Key]
  if previous.Observation.Realpath == nil && next.Observation.Realpath != nil {
    l.aliases = nil
  }
  if previous.Path == "" && next.Path != "" {
    l.order = append(l.order, next.Key)
  }
  if found {
    next = previous.join(next)
  }
  l.held[next.Key] = next
}

// join returns what both records of one path hold together. The ledgers and
// their joint reading agree on which failures survive a second record (#3506).
func (h Held) join(next Held) Held {
  if h.Path == "" {
    h.Path = next.Path
  }
  h.NoFile = h.NoFile || next.NoFile
  h.NoDirectory = h.NoDirectory || next.NoDirectory
  if h.Failure != "" {
    return h
  }
  if next.Failure != "" {
    h.Failure = next.Failure
    return h
  }
  h.Observation, h.Failure = h.Observation.Merge(next.Observation)
  return h
}

// Paths returns the first spelling of every path that was asked by name, in the
// order of the first questions.
//
// @evidence contracts/common.md#principled-implementation A question that failed or contradicted itself is a dependency too and is listed.
// @evidence contracts/common.md#clear-and-simple-design A reader that wants more than names uses Answers.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The target of a link that nobody asked about is left out, since no question names it.
// @evidence contracts/common.md#meaningful-documentation The sentence states the spelling and the order.
// @evidence contracts/portability.md#os-neutral-implementation The spellings stay native.
// @evidence contracts/performance.md#efficient-algorithms One pass over the asked paths, without a question to the disk.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The records are the reused work, and the list is made from them.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the list.
func (l *Ledger) Paths() []string {
  l.mu.Lock()
  defer l.mu.Unlock()
  paths := make([]string, 0, len(l.order))
  for _, key := range l.order {
    paths = append(paths, l.held[key].Path)
  }
  return paths
}

// Reads returns the paths of Paths that were read, also those whose read failed.
//
// @evidence contracts/common.md#principled-implementation A failed read must fail again, so it is an input like a successful one.
// @evidence contracts/common.md#clear-and-simple-design It is Paths with one condition.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A path that was only found is left out, because its text influenced nothing.
// @evidence contracts/common.md#meaningful-documentation The sentence states the failed reads.
// @evidence contracts/portability.md#os-neutral-implementation The spellings stay native.
// @evidence contracts/performance.md#efficient-algorithms One pass over the asked paths, without a question to the disk.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The records are the reused work, and the list is made from them.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the list.
func (l *Ledger) Reads() []string {
  l.mu.Lock()
  defer l.mu.Unlock()
  paths := make([]string, 0, len(l.order))
  for _, key := range l.order {
    if held := l.held[key]; held.Observation.ReadFile != nil {
      paths = append(paths, held.Path)
    }
  }
  return paths
}

// Prove returns every answer about path, or why they prove nothing. A file that
// was found by one name and read by another has the text of that read.
//
// @evidence contracts/common.md#principled-implementation The independent answers are returned as they are, without a guessed kind of the object.
// @evidence contracts/common.md#clear-and-simple-design It is the joint reading of a single ledger.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A path without a complete proof keeps its reason and is not read now.
// @evidence contracts/common.md#meaningful-documentation The comment states the answer for a file with two names.
// @evidence contracts/portability.md#os-neutral-implementation Any spelling that the compiler takes for the file finds its record.
// @evidence contracts/performance.md#efficient-algorithms One lookup, and a second one for a file that was found and not read by this name.
// @evidence contracts/performance.md#reuse-equivalent-work The read of the physical file serves its links.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller borrows the values read-only.
func (l *Ledger) Prove(path string) (Observation, Failure) {
  key := l.key(path)
  if key == "" {
    return Observation{}, FailureInvalidPath
  }
  read := both(l, nil)
  defer read.unlock()
  return read.prove(key)
}

// Reread asks FS again for the text of files whose content changed, under every
// spelling that was read. Their other answers, and those of every other path,
// still hold.
//
// @evidence contracts/common.md#principled-implementation An edit changes one answer about a file, so only that answer is replaced.
// @evidence contracts/common.md#clear-and-simple-design The old texts are dropped first, and ReadFile records the new ones as it records any.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A link that leads elsewhere now contradicts its recorded target and is not renewed.
// @evidence contracts/common.md#meaningful-documentation The comment states the premise and what is left alone.
// @evidence contracts/portability.md#os-neutral-implementation The physical path of the adapter finds the other names of a file. A target that was never asked about keeps the letter case of the disk (#3152).
// @evidence contracts/performance.md#efficient-algorithms The names that lead to a file come from an index, so the cost follows the edited files and not the records (#3152).
// @evidence contracts/performance.md#reuse-equivalent-work The index stands until another physical path joins.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The index belongs to the ledger, which documents it.
func (l *Ledger) Reread(files []tspath.RootedFilePath) {
  if len(files) == 0 {
    return
  }
  changed := map[string]struct{}{}
  for _, file := range files {
    changed[l.key(string(l.FS.Realpath(tspath.RootedPath(file))))] = struct{}{}
    changed[l.key(string(file))] = struct{}{}
  }
  var spellings []tspath.RootedFilePath
  l.mu.Lock()
  if l.aliases == nil {
    l.aliases = make(map[string][]string)
    for key, held := range l.held {
      realpath := held.Observation.Realpath
      if realpath == nil || !realpath.OK || realpath.Path == key {
        continue
      }
      if physical := l.key(realpath.Path); physical != key {
        l.aliases[physical] = append(l.aliases[physical], key)
      }
    }
  }
  forget := func(key string) {
    held := l.held[key]
    if held.Observation.ReadFile == nil {
      return
    }
    held.Observation.ReadFile = nil
    l.held[key] = held
    spelling := held.Path
    if spelling == "" {
      // A read through a link adds a physical proof without a separate
      // lexical spelling. Keep its actual case on the next read (#3152).
      spelling = key
      if target := held.Observation.Realpath; target != nil && target.OK {
        spelling = target.Path
      }
    }
    if file, ok := tspath.TryRootedFilePathFromAbsolute(tspath.NormalizePath(spelling)); ok {
      spellings = append(spellings, file)
    }
  }
  for key := range changed {
    forget(key)
    for _, alias := range l.aliases[key] {
      forget(alias)
    }
  }
  l.mu.Unlock()
  for _, file := range spellings {
    l.ReadFile(file)
  }
}

// Answered returns a copy of what is held now, which later answers do not join.
//
// @evidence contracts/common.md#principled-implementation The config parse and the Program ask one ledger in turn, and a rebuilt Program repeats only the questions of the second.
// @evidence contracts/common.md#clear-and-simple-design The copy is a ledger, so Renew and Adopt read it like any other.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The copy does not follow the ledger, or a later answer would count as one of the parse.
// @evidence contracts/common.md#meaningful-documentation The sentence states what separates the copy from the ledger.
// @evidenceExclude contracts/portability.md#os-neutral-implementation It copies records and asks no system.
// @evidence contracts/performance.md#efficient-algorithms One copy of the records. The observations below them are shared.
// @evidence contracts/performance.md#reuse-equivalent-work The kept answers spare a second parse of the config.
// @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the copy.
func (l *Ledger) Answered() *Ledger {
  l.mu.Lock()
  defer l.mu.Unlock()
  return &Ledger{FS: l.FS, policy: l.policy, held: maps.Clone(l.held), order: slices.Clone(l.order)}
}

// Renew forgets every answer except kept, a copy that Answered made of what a
// rebuilt Program does not ask again, or nil. It returns the answers held until
// now. A Program built over the new disk state would contradict them.
//
// The former Program can have asked about a path of kept too, such as whether a
// listed directory exists. That answer is forgotten as well, or a directory that
// was gone for that Program would count as missed by every later one
// (samchon/ttsc#2884).
//
// @evidence contracts/common.md#principled-implementation Only what the new Program was told may prove it.
// @evidence contracts/common.md#clear-and-simple-design The ledger stays the compiler's file system, and its records move to the returned one.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Old answers are not merged into the new generation, where they would hide or invent a contradiction.
// @evidence contracts/common.md#meaningful-documentation The comment states which answers stay, which leave and what happens to a path that has both.
// @evidenceExclude contracts/portability.md#os-neutral-implementation It moves records and asks no system.
// @evidence contracts/performance.md#efficient-algorithms The former records are handed over without a copy, and the cost follows kept.
// @evidence contracts/performance.md#reuse-equivalent-work Adopt can take back what still holds.
// @evidence contracts/performance.md#bound-retention-and-release-resources The former records leave with the returned ledger.
func (l *Ledger) Renew(kept *Ledger) *Ledger {
  l.mu.Lock()
  defer l.mu.Unlock()
  replaced := &Ledger{FS: l.FS, policy: l.policy, held: l.held, order: l.order}
  l.held, l.order, l.aliases = map[string]Held{}, nil, nil
  if kept != nil {
    for _, key := range kept.order {
      l.take(key, kept)
    }
  }
  return replaced
}

// Adopt merges what replaced holds about paths, as Merge does.
//
// @evidence contracts/common.md#principled-implementation An answer that an edit cannot have moved still belongs to the proof of the new Program.
// @evidence contracts/common.md#clear-and-simple-design The caller names the paths, and one rule takes each over.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A path that replaced does not hold stays unobserved.
// @evidence contracts/common.md#meaningful-documentation The sentence refers to the rule for a contradiction.
// @evidence contracts/portability.md#os-neutral-implementation Any spelling that the compiler takes for a path finds its record.
// @evidence contracts/performance.md#efficient-algorithms Two lookups per named path.
// @evidence contracts/performance.md#reuse-equivalent-work The answers of unedited files are not asked again.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The ledger documents what it retains.
func (l *Ledger) Adopt(paths []string, replaced *Ledger) {
  l.mu.Lock()
  defer l.mu.Unlock()
  for _, path := range paths {
    l.take(l.key(path), replaced)
  }
}

// take merges what replaced holds under key while the caller holds l.mu. The
// text of a linked file is held under its physical path as well.
func (l *Ledger) take(key string, replaced *Ledger) {
  held, found := replaced.held[key]
  if !found {
    return
  }
  l.merge(held)
  if realpath := held.Observation.Realpath; realpath != nil && realpath.OK {
    physical := l.key(realpath.Path)
    if target, found := replaced.held[physical]; found && physical != key {
      target.Path = ""
      l.merge(target)
    }
  }
}

// Merge joins what next holds into l. An answer that changed between the two
// becomes a failure, instead of a proof of output from mixed generations.
//
// @evidence contracts/common.md#principled-implementation A replay repeats questions of the compiler, so a different answer shows that the disk moved in between.
// @evidence contracts/common.md#clear-and-simple-design Every record joins by the rule of a single answer.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Neither side wins a contradiction.
// @evidence contracts/common.md#meaningful-documentation The comment states what becomes of an answer that changed.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Both ledgers hold the compiler's keys, and no system is asked.
// @evidence contracts/performance.md#efficient-algorithms One merge per record of next.
// @evidence contracts/performance.md#reuse-equivalent-work The questions of next are not asked again.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The ledger documents what it retains.
func (l *Ledger) Merge(next *Ledger) {
  // The copy lets go of the lock of next before this one is taken.
  copied := next.Answered()
  l.mu.Lock()
  defer l.mu.Unlock()
  for _, key := range copied.order {
    l.merge(copied.held[key])
  }
  for _, held := range copied.held {
    if held.Path == "" {
      l.merge(held)
    }
  }
}

// Answers visits what first holds and then what second holds, each in the order
// of the first questions. The second value is what first holds about the same
// path, empty while first itself is visited. Either ledger may be nil.
//
// Both stay locked during the visit, so the body asks neither of them.
//
// @evidence contracts/common.md#principled-implementation A Program can ask through two ledgers, and a reader has to know what the first already said about a path of the second.
// @evidence contracts/common.md#clear-and-simple-design One visit serves the readers that need the bare answers, for one ledger as for two.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Failures are visited too and are not passed off as answers.
// @evidence contracts/common.md#meaningful-documentation The comment states the order, the second value and what the body may not do.
// @evidenceExclude contracts/portability.md#os-neutral-implementation It reads records and asks no system.
// @evidence contracts/performance.md#efficient-algorithms One pass over each ledger, ended by the first refusal of the body.
// @evidence contracts/performance.md#reuse-equivalent-work No record is copied into a list first.
// @evidence contracts/performance.md#bound-retention-and-release-resources Both locks are released when the visit ends in any way.
func Answers(first, second *Ledger) iter.Seq2[Held, Held] {
  return func(yield func(held, before Held) bool) {
    ledgers := both(first, second)
    defer ledgers.unlock()
    ledgers.visit(yield)
  }
}

// Observations returns the joint proof of every path that either ledger was
// asked about, by the spelling of the first question, and whether every one of
// them has a proof. A path without one is left out.
//
// @evidence contracts/common.md#principled-implementation Both ledgers must agree on a question that they share.
// @evidence contracts/common.md#clear-and-simple-design The value has the same content as Prove for each path.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A path without a proof is reported by the second value and not repaired.
// @evidence contracts/common.md#meaningful-documentation The comment states the key, the joint rule and the second value.
// @evidence contracts/portability.md#os-neutral-implementation The keys of the map are native spellings.
// @evidence contracts/performance.md#efficient-algorithms One pass over both ledgers with one lookup for each, without a question to the disk.
// @evidence contracts/performance.md#reuse-equivalent-work A path that both hold gives one proof.
// @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the map and borrows its values read-only.
func Observations(first, second *Ledger) (map[string]Observation, bool) {
  ledgers := both(first, second)
  defer ledgers.unlock()
  size := len(ledgers.first.order)
  if ledgers.second != nil {
    size = max(size, len(ledgers.second.order))
  }
  observations, proven := make(map[string]Observation, size), true
  for held, before := range ledgers.visit {
    if before.Path != "" {
      continue
    }
    observation, failure := ledgers.prove(held.Key)
    if failure != "" {
      proven = false
      continue
    }
    observations[held.Path] = observation
  }
  return observations, proven
}

// Recall returns the spelling under which path was first asked, with the joint
// proof of both ledgers or its failure. The spelling is empty for a path that
// neither was asked about, also for the mere target of a link.
//
// @evidence contracts/common.md#principled-implementation Another letter case can change the physical path that the adapter answers with, so a replay repeats the recorded spelling (#3507).
// @evidence contracts/common.md#clear-and-simple-design One call answers for one path what Observations answers for all.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The target of a link has no question of its own to repeat, and it is not given one.
// @evidence contracts/common.md#meaningful-documentation The comment states when the spelling is empty.
// @evidence contracts/portability.md#os-neutral-implementation Any spelling that the compiler takes for the path finds the recorded one.
// @evidence contracts/performance.md#efficient-algorithms A few lookups. The records of other paths are not visited.
// @evidence contracts/performance.md#reuse-equivalent-work The recorded proof is returned without a question to the disk.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller borrows the values read-only.
func Recall(first, second *Ledger, path string) (spelling string, observation Observation, failure Failure) {
  ledgers := both(first, second)
  defer ledgers.unlock()
  key := ledgers.first.key(path)
  spelling = ledgers.first.held[key].Path
  if spelling == "" && ledgers.second != nil {
    spelling = ledgers.second.held[key].Path
  }
  observation, failure = ledgers.prove(key)
  return spelling, observation, failure
}

// pair is the joint reading of two ledgers, which it holds locked. A Program
// that projects its sources keeps their reads in a second ledger until it is
// checked. One edit reads both without waiting for the check and without a copy
// of the project (#3506).
type pair struct {
  first, second *Ledger
}

// both locks first and then second, in every caller, so that no two of them
// wait for each other. The pair has a first ledger always, and a second one only
// if two different ledgers were given.
func both(first, second *Ledger) pair {
  if first == nil {
    first, second = second, nil
  }
  if first == nil {
    first = &Ledger{}
  }
  if second == first {
    second = nil
  }
  first.mu.Lock()
  if second != nil {
    second.mu.Lock()
  }
  return pair{first: first, second: second}
}

func (p pair) unlock() {
  if p.second != nil {
    p.second.mu.Unlock()
  }
  p.first.mu.Unlock()
}

func (p pair) visit(yield func(held, before Held) bool) {
  for _, key := range p.first.order {
    if !yield(p.first.held[key], Held{}) {
      return
    }
  }
  if p.second == nil {
    return
  }
  for _, key := range p.second.order {
    if !yield(p.second.held[key], p.first.held[key]) {
      return
    }
  }
}

// lookup joins what both hold under key. A disagreement withdraws the proof
// even if one of them would prove the path on its own.
func (p pair) lookup(key string) (Held, bool) {
  held, found := p.first.held[key]
  if p.second == nil {
    return held, found
  }
  other, also := p.second.held[key]
  if !also {
    return held, found
  }
  if !found {
    return other, true
  }
  return held.join(other), true
}

func (p pair) prove(key string) (Observation, Failure) {
  held, found := p.lookup(key)
  if !found {
    return Observation{}, FailureUnobserved
  }
  if held.Failure != "" {
    return Observation{}, held.Failure
  }
  observation := held.Observation
  // TypeScript-Go can probe a lexical symlink candidate and then read the
  // selected source by its physical filename. Reuse that exact observed read
  // for the alias instead of issuing an eager duplicate read from FileExists.
  if observation.FileExists != nil && *observation.FileExists && observation.ReadFile == nil && observation.Realpath != nil && observation.Realpath.OK {
    target, _ := p.lookup(p.first.key(observation.Realpath.Path))
    if read := target.Observation.ReadFile; target.Failure == "" && read != nil && read.OK && same(target.Observation.Realpath, observation.Realpath) {
      observation.ReadFile = read
    }
  }
  return observation, ""
}
