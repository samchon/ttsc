package rule

import (
  "crypto/sha256"
  "io/fs"
  "os"
  "path/filepath"
  "strings"
  "sync"

  "github.com/samchon/ttsc/packages/lint/internal/inputpath"
  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// ProjectInputTrace is a ProjectInputReader that remembers what it answered, so
// that a later cycle can ask whether the same reads would answer the same.
//
// It keeps a digest of each answer and no content. Entry metadata counts by its
// mode alone. A consumer of size or time must call Unavailable and verify that
// metadata itself before accepting a retained result.
//
// @evidence contracts/common.md#principled-implementation Each operation passes the native answer through and records what it returned, so validation compares the reads a rule made and no others.
// @evidence contracts/common.md#clear-and-simple-design One reader serves the host, which keeps results of whole rules, and a rule that keeps a part of its own work.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Conflicting answers prevent reuse. Unavailable withdraws exported proof even when a rule can verify its own metadata.
// @evidence contracts/common.md#meaningful-documentation Native prose states what is compared and what a consumer of other metadata must do.
// @evidence contracts/portability.md#os-neutral-implementation Paths, modes, link texts and errors are those of the native reader; names are repeated as the rule spelled them.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type declares storage; its methods own the work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The type declares storage; Stands decides whether a result can stand.
// @evidence contracts/performance.md#bound-retention-and-release-resources One record per distinct read lives as long as its owner keeps the result it describes; no content, handle or goroutine is held.
type ProjectInputTrace struct {
  inner ProjectInputReader

  mu          sync.Mutex
  reads       map[tracedRead]tracedAnswer
  order       []tracedRead
  withdrawn   bool
  unavailable bool
  // A true entry names a read. A false entry is only an ancestor, so a
  // change to a sibling of the read cannot select it (#3238).
  touched   map[string]bool
  unindexed bool
}

type tracedOperation uint8

const (
  tracedReadFile tracedOperation = iota
  tracedStat
  tracedLstat
  tracedReadDir
  tracedReadlink
  tracedEvalSymlinks
)

type tracedRead struct {
  operation tracedOperation
  name      string
}

type tracedAnswer struct {
  mode   fs.FileMode
  text   string
  failed string
  digest [sha256.Size]byte
}

// NewProjectInputTrace records the reads made through inner. A nil inner reads
// the native filesystem.
//
// @evidence contracts/common.md#principled-implementation A nil reader means native reads, as it does in a ProjectContext.
// @evidence contracts/common.md#clear-and-simple-design The constructor only binds the reader.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The trace starts empty and claims nothing about earlier reads.
// @evidence contracts/common.md#meaningful-documentation The comment states the meaning of a nil reader.
// @evidence contracts/portability.md#os-neutral-implementation Native reads use os and filepath without a platform test.
// @evidenceExclude contracts/performance.md#efficient-algorithms Construction is one allocation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Construction shares nothing.
// @evidence contracts/performance.md#bound-retention-and-release-resources The trace borrows its reader until Stands replaces it.
func NewProjectInputTrace(inner ProjectInputReader) *ProjectInputTrace {
  if inner == nil {
    inner = nativeProjectInputs{}
  }
  return &ProjectInputTrace{inner: inner, reads: map[tracedRead]tracedAnswer{}}
}

// Stands repeats every recorded read through inner and reports whether each one
// answers as before. A reader that records for its host thereby observes all
// reads of the result that stands. Later reads of the trace use inner.
//
// @evidence contracts/common.md#principled-implementation Repeating the read itself is the only test that needs no assumption about timestamps or events.
// @evidence contracts/common.md#clear-and-simple-design One pass in the order of the reads stops at the first difference.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A withdrawn trace never stands.
// @evidence contracts/common.md#meaningful-documentation The comment states what the repeated reads mean for a recording host.
// @evidence contracts/portability.md#os-neutral-implementation The same native operations run with the same spelling.
// @evidence contracts/performance.md#efficient-algorithms One read per distinct record, whose file bytes are hashed once.
// @evidence contracts/performance.md#reuse-equivalent-work A standing trace saves the work that consumed the reads. Its physical names must be resolved again because equality of answers does not imply equality of link targets.
// @evidence contracts/performance.md#bound-retention-and-release-resources Returned contents are dropped after hashing.
func (t *ProjectInputTrace) Stands(inner ProjectInputReader) bool {
  if inner == nil {
    inner = nativeProjectInputs{}
  }
  t.mu.Lock()
  defer t.mu.Unlock()
  if t.withdrawn {
    return false
  }
  for _, read := range t.order {
    var answer tracedAnswer
    switch read.operation {
    case tracedReadFile:
      content, err := inner.ReadFile(read.name)
      answer = fileAnswer(content, err)
    case tracedStat:
      info, err := inner.Stat(read.name)
      answer = infoAnswer(info, err)
    case tracedLstat:
      info, err := inner.Lstat(read.name)
      answer = infoAnswer(info, err)
    case tracedReadDir:
      entries, err := inner.ReadDir(read.name)
      answer = entriesAnswer(entries, err)
    case tracedReadlink:
      target, err := inner.Readlink(read.name)
      answer = textAnswer(target, err)
    case tracedEvalSymlinks:
      target, err := inner.EvalSymlinks(read.name)
      answer = textAnswer(target, err)
    }
    if answer != t.reads[read] {
      return false
    }
  }
  // The caller can keep the result but cannot certify a read that its rule
  // could not record. Only the reader taking that result inherits it (#3207).
  if t.unavailable {
    inner.Unavailable()
  }
  // Equal answers can come from a new target. The next edit must be
  // compared with the spellings of this observation (#3206).
  t.touched = nil
  t.inner = inner
  return true
}

// Consistent reports whether repeated reads of each name by the same
// operation agreed. It says nothing about changes since those reads.
//
// @evidence contracts/common.md#principled-implementation The recorder remembers a disagreement even when a later answer returns to the first value.
// @evidence contracts/common.md#clear-and-simple-design The method reads the same flag that prevents replay.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A missing notification cannot validate contradictory observations.
// @evidence contracts/common.md#meaningful-documentation The comment distinguishes admission of a finished check from revalidation in a later cycle.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Only recorded comparison state is inspected.
// @evidence contracts/performance.md#efficient-algorithms One locked flag read avoids replaying the inputs at publication.
// @evidence contracts/performance.md#reuse-equivalent-work Each read already compared its answer with the first one.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This query retains nothing.
func (t *ProjectInputTrace) Consistent() bool {
  t.mu.Lock()
  defer t.mu.Unlock()
  return !t.withdrawn
}

// Touches reports whether replacing path can change a recorded read.
// A source suffix can name a directory or an intermediate link (#3238).
// A lookup that cleaning can change needs replay on any reported edit (#3571).
//
// @evidence contracts/common.md#principled-implementation A change can name the read, an ancestor of any spelling on its link chain, or a child of a directory the rule listed.
// @evidence contracts/common.md#clear-and-simple-design One map distinguishes reads from their ancestors. Only direct reads select child changes.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A suffix cannot establish the entry kind. A match requires replay before the result can stand.
// @evidence contracts/common.md#meaningful-documentation The comment explains why a source edit can affect descendants.
// @evidence contracts/portability.md#os-neutral-implementation Native absolute paths follow junctions and symbolic links. Case variants can request replay but never authorize reuse.
// @evidence contracts/performance.md#efficient-algorithms Index link spellings once per observed name and stop at a shared ancestor. Resolve a changed path only after a lexical miss.
// @evidence contracts/performance.md#reuse-equivalent-work The name set is kept until another read is recorded or a replay accepts a new observation.
// @evidence contracts/performance.md#bound-retention-and-release-resources One entry per distinct read spelling, link substitution and ancestor lasts until the trace changes.
func (t *ProjectInputTrace) Touches(path string) bool {
  t.mu.Lock()
  defer t.mu.Unlock()
  if len(t.order) == 0 {
    return false
  }
  if t.unindexed {
    return true
  }
  if t.touched == nil {
    t.touched = make(map[string]bool, 2*len(t.order))
    index := func(name string) {
      name = strings.ToLower(name)
      if t.touched[name] {
        return
      }
      t.touched[name] = true
      for parent := filepath.Dir(name); ; parent = filepath.Dir(parent) {
        if _, known := t.touched[parent]; known {
          break
        }
        t.touched[parent] = false
      }
    }
    seen := make(map[string]struct{}, len(t.order))
    for _, read := range t.order {
      name, ok := inputpath.Absolute(read.name)
      if !ok {
        t.unindexed = true
        t.touched = nil
        return true
      }
      if _, known := seen[name]; known {
        continue
      }
      seen[name] = struct{}{}
      index(name)
      // This index can be built before creation or after deletion. A
      // missing read still depends on the location behind a link (#3211).
      configevaluations.VisitPhysicalLocations(name, index)
    }
  }
  recorded := func(name string) bool {
    key := strings.ToLower(name)
    _, ok := t.touched[key]
    return ok || t.touched[filepath.Dir(key)]
  }
  path, ok := inputpath.Absolute(path)
  if !ok {
    return true
  }
  parent := filepath.Dir(path)
  if recorded(path) {
    return true
  }
  // A file link can point outside the directory that holds the link.
  if file := configevaluations.PhysicalLocation(path); file != nil {
    if *file == path {
      return false
    }
    if recorded(*file) {
      return true
    }
  }
  // A missing child can still change a listing through a directory link.
  if directory := configevaluations.PhysicalPath(parent); directory != nil && *directory != parent {
    return recorded(filepath.Join(*directory, filepath.Base(path)))
  }
  return false
}

func (t *ProjectInputTrace) record(operation tracedOperation, name string, answer tracedAnswer) {
  read := tracedRead{operation: operation, name: name}
  t.mu.Lock()
  defer t.mu.Unlock()
  if prior, known := t.reads[read]; known {
    t.withdrawn = t.withdrawn || prior != answer
    return
  }
  // Only a new question outlives this call. Its name may be a slice of
  // the caller's larger buffer (#3212).
  read.name = strings.Clone(name)
  t.reads[read] = answer
  t.order = append(t.order, read)
  t.touched = nil
}

func failure(err error) string {
  if err == nil {
    return ""
  }
  // An error without text still differs from success.
  return "failed: " + err.Error()
}

func fileAnswer(content []byte, err error) tracedAnswer {
  return tracedAnswer{failed: failure(err), digest: sha256.Sum256(content)}
}

func infoAnswer(info os.FileInfo, err error) tracedAnswer {
  answer := tracedAnswer{failed: failure(err)}
  if info != nil {
    answer.mode = info.Mode()
  }
  return answer
}

func textAnswer(text string, err error) tracedAnswer {
  return tracedAnswer{failed: failure(err), text: text}
}

func entriesAnswer(entries []os.DirEntry, err error) tracedAnswer {
  hash := sha256.New()
  for _, entry := range entries {
    _, _ = hash.Write([]byte(entry.Name() + "\x00" + entry.Type().String() + "\x00"))
  }
  answer := tracedAnswer{failed: failure(err)}
  hash.Sum(answer.digest[:0])
  return answer
}

// ReadFile records the digest of the bytes it returns.
//
// @evidence contracts/common.md#principled-implementation The recorded answer is made from the value the caller receives, so a later comparison asks the same question.
// @evidence contracts/common.md#clear-and-simple-design One forwarding call and one record.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Errors are recorded as answers and returned unchanged.
// @evidence contracts/common.md#meaningful-documentation The comment names the digest that stands for the content.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The inner reader owns native access.
// @evidence contracts/performance.md#efficient-algorithms Hashing is linear in the bytes the caller asked for.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The trace decides reuse when it is compared, not while it records.
// @evidence contracts/performance.md#bound-retention-and-release-resources One digest or mode per distinct question is kept, with the trace as its owner.
func (t *ProjectInputTrace) ReadFile(name string) ([]byte, error) {
  content, err := t.inner.ReadFile(name)
  t.record(tracedReadFile, name, fileAnswer(content, err))
  return content, err
}

// Stat records the mode of the followed target.
//
// @evidence contracts/common.md#principled-implementation The recorded answer is made from the value the caller receives, so a later comparison asks the same question.
// @evidence contracts/common.md#clear-and-simple-design One forwarding call and one record.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Errors are recorded as answers and returned unchanged.
// @evidence contracts/common.md#meaningful-documentation The comment says the link is followed.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The inner reader owns native access.
// @evidenceExclude contracts/performance.md#efficient-algorithms One delegated call and a constant record.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The trace decides reuse when it is compared, not while it records.
// @evidence contracts/performance.md#bound-retention-and-release-resources One digest or mode per distinct question is kept, with the trace as its owner.
func (t *ProjectInputTrace) Stat(name string) (os.FileInfo, error) {
  info, err := t.inner.Stat(name)
  t.record(tracedStat, name, infoAnswer(info, err))
  return info, err
}

// Lstat records the mode of the entry.
//
// @evidence contracts/common.md#principled-implementation The recorded answer is made from the value the caller receives, so a later comparison asks the same question.
// @evidence contracts/common.md#clear-and-simple-design One forwarding call and one record.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Errors are recorded as answers and returned unchanged.
// @evidence contracts/common.md#meaningful-documentation The comment says the entry itself is described.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The inner reader owns native access.
// @evidenceExclude contracts/performance.md#efficient-algorithms One delegated call and a constant record.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The trace decides reuse when it is compared, not while it records.
// @evidence contracts/performance.md#bound-retention-and-release-resources One digest or mode per distinct question is kept, with the trace as its owner.
func (t *ProjectInputTrace) Lstat(name string) (os.FileInfo, error) {
  info, err := t.inner.Lstat(name)
  t.record(tracedLstat, name, infoAnswer(info, err))
  return info, err
}

// ReadDir records the names and types of the entries.
//
// @evidence contracts/common.md#principled-implementation The recorded answer is made from the value the caller receives, so a later comparison asks the same question.
// @evidence contracts/common.md#clear-and-simple-design One forwarding call and one record.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Errors are recorded as answers and returned unchanged.
// @evidence contracts/common.md#meaningful-documentation The comment names which entry properties count.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The inner reader owns native access and entry order.
// @evidence contracts/performance.md#efficient-algorithms Hashing is linear in the entries the caller asked for.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The trace decides reuse when it is compared, not while it records.
// @evidence contracts/performance.md#bound-retention-and-release-resources One digest or mode per distinct question is kept, with the trace as its owner.
func (t *ProjectInputTrace) ReadDir(name string) ([]os.DirEntry, error) {
  entries, err := t.inner.ReadDir(name)
  t.record(tracedReadDir, name, entriesAnswer(entries, err))
  return entries, err
}

// Readlink records the link text.
//
// @evidence contracts/common.md#principled-implementation The recorded answer is made from the value the caller receives, so a later comparison asks the same question.
// @evidence contracts/common.md#clear-and-simple-design One forwarding call and one record.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Errors are recorded as answers and returned unchanged.
// @evidence contracts/common.md#meaningful-documentation The comment names the link text as the answer.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The inner reader owns native access.
// @evidenceExclude contracts/performance.md#efficient-algorithms One delegated call and a constant record.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The trace decides reuse when it is compared, not while it records.
// @evidence contracts/performance.md#bound-retention-and-release-resources One digest or mode per distinct question is kept, with the trace as its owner.
func (t *ProjectInputTrace) Readlink(name string) (string, error) {
  target, err := t.inner.Readlink(name)
  t.record(tracedReadlink, name, textAnswer(target, err))
  return target, err
}

// EvalSymlinks records the resolved path.
//
// @evidence contracts/common.md#principled-implementation The recorded answer is made from the value the caller receives, so a later comparison asks the same question.
// @evidence contracts/common.md#clear-and-simple-design One forwarding call and one record.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Errors are recorded as answers and returned unchanged.
// @evidence contracts/common.md#meaningful-documentation The comment names the resolved path as the answer.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The inner reader owns native resolution.
// @evidenceExclude contracts/performance.md#efficient-algorithms One delegated call and a constant record.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The trace decides reuse when it is compared, not while it records.
// @evidence contracts/performance.md#bound-retention-and-release-resources One digest or mode per distinct question is kept, with the trace as its owner.
func (t *ProjectInputTrace) EvalSymlinks(name string) (string, error) {
  target, err := t.inner.EvalSymlinks(name)
  t.record(tracedEvalSymlinks, name, textAnswer(target, err))
  return target, err
}

// WalkDir records the entry and the listings the walk reads.
//
// @evidence contracts/common.md#principled-implementation The shared traversal reads through the trace, so each listing it makes is recorded.
// @evidence contracts/common.md#clear-and-simple-design Traversal stays in one function for every reader.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The inner reader is not walked directly, which would leave the listings unrecorded.
// @evidence contracts/common.md#meaningful-documentation The comment says which reads are recorded.
// @evidenceExclude contracts/portability.md#os-neutral-implementation WalkProjectInputs owns native traversal.
// @evidenceExclude contracts/performance.md#efficient-algorithms WalkProjectInputs owns the traversal cost.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A callback has effects, so no walk is replayed.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources WalkProjectInputs and record own retention.
func (t *ProjectInputTrace) WalkDir(root string, visit fs.WalkDirFunc) error {
  return WalkProjectInputs(t, root, visit)
}

// Unavailable withdraws the proof for the current reader and every reader that
// later accepts this result. A rule that keeps results across cycles still
// answers for such reads itself.
//
// @evidence contracts/common.md#principled-implementation An unsupported observation prevents every host publishing this result from claiming a complete proof.
// @evidence contracts/common.md#clear-and-simple-design A sticky flag records the withdrawal independently of equality of recorded answers.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A successful replay cannot restore authority to a new reader.
// @evidence contracts/common.md#meaningful-documentation The comment separates the host proof from a rule kept across cycles.
// @evidenceExclude contracts/portability.md#os-neutral-implementation No native operation runs here.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant forwarding.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The method withdraws a proof and grants no reuse.
// @evidence contracts/performance.md#bound-retention-and-release-resources One flag lasts for the trace lifetime. No past reader is kept.
func (t *ProjectInputTrace) Unavailable() {
  t.mu.Lock()
  t.unavailable = true
  inner := t.inner
  t.mu.Unlock()
  inner.Unavailable()
}

// WalkProjectInputs is filepath.WalkDir over the Lstat and ReadDir of a reader.
// It neither lists a skipped directory nor follows a linked entry.
//
// @evidence contracts/common.md#principled-implementation The traversal consumes only what the reader answers, so a recording reader observes exactly the walk.
// @evidence contracts/common.md#clear-and-simple-design Every reader shares one traversal instead of repeating it.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Errors reach the callback as filepath.WalkDir passes them.
// @evidence contracts/common.md#meaningful-documentation The comment names the native function whose order and control apply.
// @evidence contracts/portability.md#os-neutral-implementation Joined names and entry kinds are native.
// @evidence contracts/performance.md#efficient-algorithms One listing per visited directory and one callback per entry.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A callback has effects, so no walk is replayed.
// @evidence contracts/performance.md#bound-retention-and-release-resources Recursive frames follow the depth of the visited tree and nothing outlives the call.
func WalkProjectInputs(reader ProjectInputReader, root string, visit fs.WalkDirFunc) error {
  info, err := reader.Lstat(root)
  if err != nil {
    err = visit(root, nil, err)
  } else {
    err = walkProjectInputs(reader, root, fs.FileInfoToDirEntry(info), visit)
  }
  if err == fs.SkipDir || err == fs.SkipAll {
    return nil
  }
  return err
}

func walkProjectInputs(reader ProjectInputReader, name string, entry fs.DirEntry, visit fs.WalkDirFunc) error {
  if err := visit(name, entry, nil); err != nil || !entry.IsDir() {
    if err == fs.SkipDir && entry.IsDir() {
      return nil
    }
    return err
  }
  children, err := reader.ReadDir(name)
  if err != nil {
    if err = visit(name, entry, err); err != nil {
      if err == fs.SkipDir {
        return nil
      }
      return err
    }
  }
  for _, child := range children {
    if err := walkProjectInputs(reader, filepath.Join(name, child.Name()), child, visit); err != nil {
      if err == fs.SkipDir {
        break
      }
      return err
    }
  }
  return nil
}

// nativeProjectInputs reads the native filesystem without recording.
type nativeProjectInputs struct{}

func (nativeProjectInputs) ReadFile(name string) ([]byte, error)       { return os.ReadFile(name) }
func (nativeProjectInputs) Stat(name string) (os.FileInfo, error)      { return os.Stat(name) }
func (nativeProjectInputs) Lstat(name string) (os.FileInfo, error)     { return os.Lstat(name) }
func (nativeProjectInputs) ReadDir(name string) ([]os.DirEntry, error) { return os.ReadDir(name) }
func (nativeProjectInputs) Readlink(name string) (string, error)       { return os.Readlink(name) }
func (nativeProjectInputs) EvalSymlinks(name string) (string, error) {
  return filepath.EvalSymlinks(name)
}
func (nativeProjectInputs) WalkDir(name string, visit fs.WalkDirFunc) error {
  return filepath.WalkDir(name, visit)
}
func (nativeProjectInputs) Unavailable() {}
