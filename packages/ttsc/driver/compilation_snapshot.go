package driver

import (
  "encoding/base64"
  "encoding/json"
  "errors"
  "fmt"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "sync"
  "time"
  "unicode/utf8"

  "github.com/microsoft/typescript-go/shim/bundled"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// compilationSnapshotFS retains the first compiler text, identity and directory
// answers of one invocation. Sequential native check and transform stages share
// its private document; a new invocation receives a new document. This is a
// read-once compiler view, not an atomic snapshot of the whole physical volume.
// Writes remain with the underlying filesystem and cannot replace captured reads.
// The invocation owns the uncapped captured text and removes its document after
// all stages finish. The mutex guards the answers, not the disk requests behind
// them; the owning JS coordinator runs stages sequentially, never concurrent writers.
type compilationSnapshotFS struct {
  vfs.FS
  caseSensitivity shimtspath.CaseSensitivity
  mu              sync.Mutex
  path            string
  data            compilationSnapshotData
  // invocation holds the document advance opened until the Program followed it.
  invocation compilationSnapshotData
  dirty      bool
  // Realpaths grows by first answers until renew replaces the whole view.
  // Index only alternate spellings when an edit first needs them.
  indexedPaths int
  aliases      map[string][]string
  // publish is false when no later stage will read the document. The
  // in-memory answers and their identifier stay; save writes nothing
  // (samchon/ttsc#2165).
  publish bool
  writes  int
}

type compilationSnapshotData struct {
  Version     int                                 `json:"version"`
  ID          string                              `json:"id"`
  Reads       map[string]compilationSnapshotRead  `json:"reads"`
  Files       map[string]bool                     `json:"files"`
  Directories map[string]bool                     `json:"directories"`
  Entries     map[string]vfs.Entries              `json:"entries"`
  Realpaths   map[string]string                   `json:"realpaths"`
  Stats       map[string]*compilationSnapshotInfo `json:"stats"`
}

type compilationSnapshotInfo struct {
  Filename string      `json:"name"`
  Length   int64       `json:"size"`
  Bits     os.FileMode `json:"mode"`
  Modified time.Time   `json:"modified"`
}

func (i *compilationSnapshotInfo) Name() string       { return i.Filename }
func (i *compilationSnapshotInfo) Size() int64        { return i.Length }
func (i *compilationSnapshotInfo) Mode() os.FileMode  { return i.Bits }
func (i *compilationSnapshotInfo) ModTime() time.Time { return i.Modified }
func (i *compilationSnapshotInfo) IsDir() bool        { return i.Bits.IsDir() }
func (i *compilationSnapshotInfo) Sys() any           { return nil }

// compilationSnapshotRead has no JSON method, because the encoder scans and
// copies the result of one again (samchon/ttsc#2795). Encoding is set only in a
// document, for a text that is not UTF-8 and that JSON cannot hold.
type compilationSnapshotRead struct {
  Text     string `json:"text"`
  OK       bool   `json:"ok"`
  Encoding string `json:"encoding,omitempty"`
}

// encodeSnapshotReads returns reads as a document holds them.
func encodeSnapshotReads(reads map[string]compilationSnapshotRead) map[string]compilationSnapshotRead {
  encoded, copied := reads, false
  for key, read := range reads {
    if utf8.ValidString(read.Text) {
      continue
    }
    if !copied {
      encoded, copied = maps.Clone(reads), true
    }
    read.Text, read.Encoding = base64.StdEncoding.EncodeToString([]byte(read.Text)), "base64"
    encoded[key] = read
  }
  return encoded
}

// decodeSnapshotReads turns the reads of a document back into their texts.
func decodeSnapshotReads(reads map[string]compilationSnapshotRead) error {
  for key, read := range reads {
    switch read.Encoding {
    case "":
    case "base64":
      text, err := base64.StdEncoding.DecodeString(read.Text)
      if err != nil {
        return fmt.Errorf("invalid compilation snapshot text: %w", err)
      }
      reads[key] = compilationSnapshotRead{Text: string(text), OK: read.OK}
    default:
      return fmt.Errorf("unknown compilation snapshot text encoding %q", read.Encoding)
    }
  }
  return nil
}

// openCompilationSnapshot accepts only an invocation-owned versioned document.
// Invalid or unreadable transport is an error, never permission to read live
// inputs under another stage's snapshot identity.
func openCompilationSnapshot(inner vfs.FS, path string) (*compilationSnapshotFS, error) {
  bytes, err := os.ReadFile(path)
  if err != nil {
    return nil, err
  }
  var data compilationSnapshotData
  if err := json.Unmarshal(bytes, &data); err != nil {
    return nil, err
  }
  if data.Version != 1 || data.ID == "" || data.Reads == nil || data.Files == nil || data.Directories == nil || data.Entries == nil || data.Realpaths == nil || data.Stats == nil {
    return nil, fmt.Errorf("invalid compilation snapshot %q", path)
  }
  if err := decodeSnapshotReads(data.Reads); err != nil {
    return nil, err
  }
  return &compilationSnapshotFS{
    FS:              inner,
    caseSensitivity: vfs.CaseSensitivityOf(inner),
    path:            path,
    data:            data,
    publish:         os.Getenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH") != "0",
  }, nil
}

// Writes reports how many times this document was written. A stage that
// retains its answers writes none (samchon/ttsc#2165).
func (s *compilationSnapshotFS) Writes() int {
  if s == nil {
    return 0
  }
  s.mu.Lock()
  defer s.mu.Unlock()
  return s.writes
}

// advance makes this view the one a new invocation's document describes, with
// the current text of the files at paths. It returns those texts.
//
// An earlier stage of the invocation may have recorded answers. They join this
// view only if every one agrees with the answer already held, so one
// identifier never names two states; otherwise advance reports false and
// keeps its answers. It may have added a realpath answer it looked up, as any
// first lookup of that path would. A document that would be published is
// refused too: its reader needs every answer, and this stage adds only the
// moved files.
func (s *compilationSnapshotFS) advance(document string, paths []shimtspath.RootedFilePath, disk vfs.FS) ([]string, bool) {
  next, err := openCompilationSnapshot(disk, document)
  if err != nil || next.publish {
    return nil, false
  }
  s.mu.Lock()
  defer s.mu.Unlock()
  moved := map[string]struct{}{}
  texts := make([]string, len(paths))
  targets := make([]string, len(paths))
  for index, path := range paths {
    text, ok := next.ReadFile(path)
    if !ok {
      return nil, false
    }
    physical := s.realpath(shimtspath.RootedPath(path))
    if next.realpath(shimtspath.RootedPath(path)) != physical {
      return nil, false
    }
    texts[index] = text
    targets[index] = s.key(string(physical))
    moved[targets[index]] = struct{}{}
  }
  if !s.agrees(next, moved) {
    return nil, false
  }
  s.forgetMoved(moved, next)
  for index, path := range paths {
    value := compilationSnapshotRead{Text: texts[index], OK: true}
    s.data.Reads[s.key(string(path))] = value
    s.data.Reads[targets[index]] = value
  }
  s.path, s.publish, s.data.ID, s.writes = next.path, next.publish, next.data.ID, 0
  s.invocation = next.data
  return texts, true
}

// shareText reuses the parsed storage of an equal advance (#3249). A
// reconstruction can restore invocation answers over the current reads, so
// both views must release the copy. Preserve any other spelling's own answer.
func (s *compilationSnapshotFS) shareText(key, observed, parsed string) {
  s.mu.Lock()
  defer s.mu.Unlock()
  share := func(name string) {
    for _, reads := range []map[string]compilationSnapshotRead{s.data.Reads, s.invocation.Reads} {
      if value := reads[name]; value.OK && value.Text == observed {
        value.Text = parsed
        reads[name] = value
      }
    }
  }
  share(key)
  if target := s.physicalKey(key); target != key {
    share(target)
  }
}

// forgetMoved retires old text and metadata together. A spelling may have
// answered Stat without a ReadFile. Repeated saves under the same identities
// visit only the targets and their aliases (samchon/ttsc#3151).
func (s *compilationSnapshotFS) forgetMoved(moved map[string]struct{}, next *compilationSnapshotFS) {
  if len(moved) == 0 {
    return
  }
  if s.indexedPaths != len(s.data.Realpaths) {
    s.aliases = nil
    for key, physical := range s.data.Realpaths {
      if key == physical {
        continue
      }
      if target := s.key(physical); target != key {
        if s.aliases == nil {
          s.aliases = make(map[string][]string)
        }
        s.aliases[target] = append(s.aliases[target], key)
      }
    }
    s.indexedPaths = len(s.data.Realpaths)
  }
  for target := range moved {
    delete(s.data.Reads, target)
    delete(s.data.Stats, target)
    for _, alias := range s.aliases[target] {
      delete(s.data.Reads, alias)
      delete(s.data.Stats, alias)
    }
  }
  for key, info := range next.data.Stats {
    if _, changed := moved[next.physicalKey(key)]; changed {
      s.data.Stats[key] = info
      if physical, found := next.data.Realpaths[key]; found {
        s.data.Realpaths[key] = physical
      }
    }
  }
}

// renew forgets the answers a rebuilt Program asks again, so it finds what was
// created, deleted or relinked since they were recorded. The texts of files,
// with the paths they resolved to, stay: the caller knows which of them moved.
// The answers of the invocation this view advanced to come back, because one
// identifier names one state.
func (s *compilationSnapshotFS) renew(files []shimtspath.RootedFilePath) {
  s.mu.Lock()
  defer s.mu.Unlock()
  held := s.data
  s.indexedPaths, s.aliases = 0, nil
  s.data = compilationSnapshotData{
    Version: held.Version, ID: held.ID,
    Reads: map[string]compilationSnapshotRead{}, Files: map[string]bool{}, Directories: map[string]bool{},
    Entries: map[string]vfs.Entries{}, Realpaths: map[string]string{}, Stats: map[string]*compilationSnapshotInfo{},
  }
  for _, file := range files {
    key := s.key(string(file))
    if text, found := held.Reads[key]; found {
      s.data.Reads[key] = text
    }
    if physical, found := held.Realpaths[key]; found {
      s.data.Realpaths[key] = physical
      // The Program can keep only a link. A new spelling of its target
      // must still see the same text without reopening the file (#3269).
      if physical != string(file) {
        target := s.key(physical)
        if text, captured := held.Reads[target]; captured {
          s.data.Reads[target] = text
        }
      }
    }
  }
  maps.Copy(s.data.Reads, s.invocation.Reads)
  maps.Copy(s.data.Files, s.invocation.Files)
  maps.Copy(s.data.Directories, s.invocation.Directories)
  maps.Copy(s.data.Entries, s.invocation.Entries)
  maps.Copy(s.data.Realpaths, s.invocation.Realpaths)
  maps.Copy(s.data.Stats, s.invocation.Stats)
}

// agrees reports whether every answer next holds about something this view
// answered is the same answer, except the text of the moved files.
func (s *compilationSnapshotFS) agrees(next *compilationSnapshotFS, moved map[string]struct{}) bool {
  if s.caseSensitivity != next.caseSensitivity {
    return false
  }
  for key, value := range next.data.Reads {
    if _, changed := moved[s.physicalKey(key)]; changed {
      continue
    }
    if held, found := s.data.Reads[key]; found && held != value {
      return false
    }
  }
  return sharedEntriesEqual(s.data.Files, next.data.Files, equalValue[bool]) &&
    sharedEntriesEqual(s.data.Directories, next.data.Directories, equalValue[bool]) &&
    sharedEntriesEqual(s.data.Realpaths, next.data.Realpaths, equalValue[string]) &&
    sharedEntriesEqual(s.data.Stats, next.data.Stats, sameSnapshotInfo) &&
    sharedEntriesEqual(s.data.Entries, next.data.Entries, sameSnapshotEntries)
}

func sameSnapshotInfo(left, right *compilationSnapshotInfo) bool {
  if left == nil || right == nil {
    return left == right
  }
  return left.Filename == right.Filename && left.Length == right.Length &&
    left.Bits == right.Bits && left.Modified.Equal(right.Modified)
}

func sameSnapshotEntries(left, right vfs.Entries) bool {
  // A nil map means link information was unavailable. An empty map proves
  // that no listed name was a link (samchon/ttsc#3150).
  return slices.Equal(left.Files, right.Files) && slices.Equal(left.Directories, right.Directories) &&
    (left.Symlinks == nil) == (right.Symlinks == nil) && maps.Equal(left.Symlinks, right.Symlinks)
}

func equalValue[T comparable](left, right T) bool { return left == right }

func sharedEntriesEqual[T any](held, next map[string]T, equal func(T, T) bool) bool {
  for key, value := range next {
    if known, found := held[key]; found && !equal(known, value) {
      return false
    }
  }
  return true
}

// physicalKey names the file a recorded key was resolved to, or key itself.
func (s *compilationSnapshotFS) physicalKey(key string) string {
  if physical, found := s.data.Realpaths[key]; found {
    return s.key(physical)
  }
  return key
}

func (s *compilationSnapshotFS) key(path string) string {
  return shimtspath.Canonicalize(s.caseSensitivity, shimtspath.NormalizePath(path))
}

func (s *compilationSnapshotFS) realpath(path shimtspath.RootedPath) shimtspath.RootedPath {
  key := s.key(string(path))
  if value, ok := s.data.Realpaths[key]; ok {
    return shimtspath.RootedPath(value)
  }
  value := s.FS.Realpath(path)
  s.data.Realpaths[key] = string(value)
  s.dirty = true
  return value
}

// snapshotAnswer returns the answer held about path, or records what ask finds.
// The disk is asked outside the lock, so lookups do not wait for each other,
// and the first recorded answer wins. A bundled library is part of every native
// binary, so its answers do not enter the document (samchon/ttsc#2783).
func snapshotAnswer[T any](s *compilationSnapshotFS, path string, held func(*compilationSnapshotData) map[string]T, ask func() T) T {
  if bundled.IsBundled(path) {
    return ask()
  }
  key := s.key(path)
  s.mu.Lock()
  value, found := held(&s.data)[key]
  s.mu.Unlock()
  if found {
    return value
  }
  value = ask()
  s.mu.Lock()
  defer s.mu.Unlock()
  answers := held(&s.data)
  if first, found := answers[key]; found {
    return first
  }
  answers[key] = value
  s.dirty = true
  return value
}

func (s *compilationSnapshotFS) Realpath(path shimtspath.RootedPath) shimtspath.RootedPath {
  realpaths := func(data *compilationSnapshotData) map[string]string { return data.Realpaths }
  return shimtspath.RootedPath(snapshotAnswer(s, string(path), realpaths, func() string { return string(s.FS.Realpath(path)) }))
}

func (s *compilationSnapshotFS) ReadFile(path shimtspath.RootedFilePath) (string, bool) {
  if bundled.IsBundled(string(path)) {
    return s.FS.ReadFile(path)
  }
  s.mu.Lock()
  key := s.key(string(path))
  if value, ok := s.data.Reads[key]; ok {
    s.mu.Unlock()
    return value.Text, value.OK
  }
  cached, known := s.data.Realpaths[key]
  if known {
    physicalKey := s.key(cached)
    if value, found := s.data.Reads[physicalKey]; found {
      s.data.Reads[key] = value
      s.dirty = true
      s.mu.Unlock()
      return value.Text, value.OK
    }
  }
  s.mu.Unlock()
  // The disk read stays outside the lock so two files do not wait for each
  // other. The first store wins if they race on one path (samchon/ttsc#2165).
  physical := s.FS.Realpath(shimtspath.RootedPath(path))
  physicalKey := s.key(string(physical))
  if physicalKey != key && (!known || cached != string(physical)) {
    // A newly discovered link can already have a captured target (#3153).
    // A direct read still takes only the initial and final locks.
    s.mu.Lock()
    value, found := s.capturedRead(key, physicalKey, string(physical))
    s.mu.Unlock()
    if found {
      return value.Text, value.OK
    }
  }
  text, ok := s.FS.ReadFile(path)
  s.mu.Lock()
  defer s.mu.Unlock()
  if value, found := s.capturedRead(key, physicalKey, string(physical)); found {
    return value.Text, value.OK
  }
  value := compilationSnapshotRead{Text: text, OK: ok}
  s.data.Reads[key] = value
  s.dirty = true
  if _, seen := s.data.Realpaths[key]; !seen {
    s.data.Realpaths[key] = string(physical)
  }
  if ok && filepath.IsAbs(string(physical)) {
    s.data.Reads[physicalKey] = value
  }
  return text, ok
}

// capturedRead gives the original spelling priority and records an alias
// when only the target was read before. The caller holds s.mu.
func (s *compilationSnapshotFS) capturedRead(key, target, physical string) (compilationSnapshotRead, bool) {
  if value, found := s.data.Reads[key]; found || key == target {
    return value, found
  }
  value, found := s.data.Reads[target]
  if found {
    s.data.Reads[key] = value
    if _, seen := s.data.Realpaths[key]; !seen {
      s.data.Realpaths[key] = physical
    }
    s.dirty = true
  }
  return value, found
}

func (s *compilationSnapshotFS) FileExists(path shimtspath.RootedFilePath) bool {
  files := func(data *compilationSnapshotData) map[string]bool { return data.Files }
  return snapshotAnswer(s, string(path), files, func() bool {
    exists := s.FS.FileExists(path)
    if exists {
      s.Realpath(shimtspath.RootedPath(path))
    }
    return exists
  })
}

func (s *compilationSnapshotFS) DirectoryExists(path shimtspath.RootedDirectoryPath) bool {
  directories := func(data *compilationSnapshotData) map[string]bool { return data.Directories }
  return snapshotAnswer(s, string(path), directories, func() bool {
    exists := s.FS.DirectoryExists(path)
    if exists {
      s.Realpath(shimtspath.RootedPath(path))
    }
    return exists
  })
}

func (s *compilationSnapshotFS) Stat(path shimtspath.RootedPath) vfs.FileInfo {
  if info := s.stat(path); info != nil {
    return info
  }
  return nil
}

func (s *compilationSnapshotFS) stat(path shimtspath.RootedPath) *compilationSnapshotInfo {
  stats := func(data *compilationSnapshotData) map[string]*compilationSnapshotInfo { return data.Stats }
  return snapshotAnswer(s, string(path), stats, func() *compilationSnapshotInfo {
    info := s.FS.Stat(path)
    if info == nil {
      return nil
    }
    s.Realpath(path)
    return &compilationSnapshotInfo{Filename: info.Name(), Length: info.Size(), Bits: info.Mode(), Modified: info.ModTime()}
  })
}

func (s *compilationSnapshotFS) GetAccessibleEntries(path shimtspath.RootedDirectoryPath) vfs.Entries {
  held := func(data *compilationSnapshotData) map[string]vfs.Entries { return data.Entries }
  value := snapshotAnswer(s, string(path), held, func() vfs.Entries {
    entries := s.FS.GetAccessibleEntries(path)
    entries.Files = append([]string{}, entries.Files...)
    entries.Directories = append([]string{}, entries.Directories...)
    entries.Symlinks = maps.Clone(entries.Symlinks)
    return entries
  })
  // The compiler owns its returned slices and may sort them in place.
  value.Files = append([]string{}, value.Files...)
  value.Directories = append([]string{}, value.Directories...)
  value.Symlinks = maps.Clone(value.Symlinks)
  return value
}

// save transfers actual read answers to the next sequential native stage. A
// complete temporary file is renamed over the private document; no reader is
// allowed to start until this stage returns. Failed publication leaves no new
// snapshot authority and the stage reports the native failure.
func (s *compilationSnapshotFS) save() error {
  s.mu.Lock()
  defer s.mu.Unlock()
  if !s.dirty || !s.publish {
    return nil
  }
  document := s.data
  document.Reads = encodeSnapshotReads(s.data.Reads)
  staging := s.path + ".next"
  file, err := os.OpenFile(staging, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0600)
  if err != nil {
    return err
  }
  // The document holds all source text, so it is written from the encoder's
  // buffer and not from a copy of it.
  if err := errors.Join(json.NewEncoder(file).Encode(document), file.Close()); err != nil {
    return err
  }
  if err := os.Rename(staging, s.path); err != nil {
    return err
  }
  s.dirty = false
  s.writes++
  return nil
}
