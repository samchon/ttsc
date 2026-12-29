package main

import (
  "crypto/sha256"
  "maps"
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "sync"
  "sync/atomic"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver/configloaderscratch"
  "github.com/samchon/ttsc/packages/ttsc/driver/workers"
)

// diskStatus is what one metadata reading found at a path.
type diskStatus int

const (
  // diskUnknown is a failure that proves neither presence nor absence.
  diskUnknown diskStatus = iota
  diskMissing
  diskFile
  diskDirectory
  // diskOther is a device, socket or pipe, whose metadata stands for no bytes.
  diskOther
)

// diskMetadata is the metadata signature of the object a path reaches. Two
// equal values describe the same unwritten object, provided both stamps precede
// a clock reference of the device (diskWitness).
type diskMetadata struct {
  status   diskStatus
  device   uint64
  inode    uint64
  links    uint64
  mode     uint32
  size     uint64
  modified int64
  changed  int64
}

// precedes reports whether both stamps are older than a reference of the
// device. A copy and a rename keep the modification time, so the change time
// alone tells that the object got its bytes or its path just now
// (samchon/ttsc#2917).
func (m diskMetadata) precedes(reference int64) bool {
  return m.modified < reference && m.changed < reference
}

// diskWitness answers a file's content hash from its metadata while that
// metadata stands for the bytes, so an unchanged request reads no content
// (samchon/ttsc#1975).
//
// A signature stands for content only when both of its stamps are older than a
// reference this process minted on the same device: a write within the
// reference's own tick could otherwise leave every field equal. The references
// are minted again for each request, so a clock rolled back between two
// requests cannot make a newer write look older. A device without a reference
// keeps the content comparison.
//
// The compiler reads the disk through load, so a source it parsed has its hash
// from the same read (samchon/ttsc#3795). A witness that never began has no
// reference and proves nothing, as in a one-shot dump.
type diskWitness struct {
  root string
  // temporaries are the temporary directories that may hold the clock
  // directory, the preferred one first.
  temporaries []string
  references  map[uint64]int64
  rows        map[string]diskRow
  texts       map[string]diskText

  // clockParent is the qualified temporary parent of the clock directory, ""
  // when none qualifies, and nil until the first request decides it.
  clockParent *string

  // mutex guards rows, observed and loaded, which one request's workers share.
  mutex    sync.Mutex
  observed map[string]diskMetadata

  // loaded holds what the compiler read since beginLoad, and is nil outside a
  // load.
  loaded map[string]loadedFile

  // metadata, linkMetadata, inspect, read and readlink are the native
  // operations, replaceable by tests. Workers call them concurrently. inspect
  // is asked where metadata is unknown.
  metadata     func(string) diskMetadata
  linkMetadata func(string) diskMetadata
  inspect      func(string) (os.FileInfo, error)
  read         func(string) ([]byte, error)
  readlink     func(string) (string, error)
}

// diskRow is one file's content hash under the metadata it was read with.
type diskRow struct {
  metadata diskMetadata
  hash     [sha256.Size]byte
}

// loadedFile is one file as the compiler read it. metadata precedes the read,
// and text is decoded.
type loadedFile struct {
  metadata diskMetadata
  hash     [sha256.Size]byte
  text     string
}

// diskText is the comparison of one resident source object with the bytes that
// hash to hash. It holds for that object only.
type diskText struct {
  source *shimast.SourceFile
  hash   [sha256.Size]byte
  state  [sha256.Size]byte

  // decodes tells that the input text of source is what the bytes decode to. A
  // preamble makes it another one.
  decodes bool
}

// newDiskText compares source with the decoded text of the bytes behind hash.
func newDiskText(source *shimast.SourceFile, hash, state [sha256.Size]byte, decoded string) diskText {
  return diskText{source: source, hash: hash, state: state, decodes: shimast.SourceFileInputText(source) == decoded}
}

func newDiskWitness(root string) *diskWitness {
  return &diskWitness{
    root:         root,
    temporaries:  []string{os.TempDir(), configloaderscratch.PlatformTempDir()},
    rows:         map[string]diskRow{},
    texts:        map[string]diskText{},
    metadata:     readDiskMetadata,
    linkMetadata: readLinkMetadata,
    inspect:      os.Stat,
    read:         os.ReadFile,
    readlink:     os.Readlink,
  }
}

// begin mints the references one request's reads are judged against. It
// precedes every read of the request.
func (w *diskWitness) begin() {
  w.references = map[uint64]int64{}
  w.observed = nil
  // The qualification depends on the process's TEMP and the session's root,
  // both fixed, so it is decided once; the directory itself is created again
  // whenever it was removed.
  if w.clockParent == nil {
    parent := temporaryClockParent(w.root, w.temporaries)
    w.clockParent = &parent
  }
  if directory := temporaryClockDirectory(*w.clockParent); directory != "" {
    w.mint(directory)
  }
  // Most projects share a device with the temporary directory. The private
  // directory below the installation is written only for one that does not.
  if _, covered := w.references[w.metadata(w.root).device]; !covered {
    if directory := installationClockDirectory(w.root); directory != "" {
      w.mint(directory)
    }
  }
}

// mint records the stamp a new file in directory gets.
func (w *diskWitness) mint(directory string) {
  probe, err := os.CreateTemp(directory, "clock-*.probe")
  if err != nil {
    return
  }
  name := probe.Name()
  defer os.Remove(name)
  _, err = probe.WriteString("ttscgraph\n")
  if closeErr := probe.Close(); err != nil || closeErr != nil {
    return
  }
  if stamp := w.metadata(name); stamp.status == diskFile {
    w.references[stamp.device] = min(stamp.modified, stamp.changed)
  }
}

// separable reports whether no later write can share the recorded stamps.
func (w *diskWitness) separable(metadata diskMetadata) bool {
  reference, ok := w.references[metadata.device]
  return ok && metadata.status == diskFile && metadata.precedes(reference)
}

// observe reads the metadata of paths concurrently for the rest of the request.
// Opening a handle per file dominates an unchanged request, and the calls are
// independent.
func (w *diskWitness) observe(paths []string) {
  results := make([]diskMetadata, len(paths))
  forEachConcurrently(len(paths), func(index int) {
    results[index] = w.metadata(paths[index])
  })
  if w.observed == nil {
    w.observed = make(map[string]diskMetadata, len(paths))
  }
  for index, path := range paths {
    w.observed[path] = results[index]
  }
}

// beginLoad has the witness keep what load reads until endLoad. The capture that
// follows the compiler's work ends within it.
func (w *diskWitness) beginLoad() {
  w.loaded = map[string]loadedFile{}
}

// endLoad drops the kept texts, which only their sources hold from then on.
func (w *diskWitness) endLoad() {
  w.loaded = nil
}

// load reads path for the compiler and returns its decoded text. A resident
// source gives the text again while the metadata still stands for its bytes, so
// a reload reads only the sources that moved.
func (w *diskWitness) load(path string) (string, error) {
  file := loadedFile{metadata: w.metadata(path)}
  hash, proven := w.proven(path, file.metadata)
  if held := w.texts[path]; proven && held.decodes && held.hash == hash {
    file.hash, file.text = hash, shimast.SourceFileInputText(held.source)
  } else {
    content, hash, err := w.content(path, file.metadata)
    if err != nil {
      return "", err
    }
    file.hash = hash
    file.text, _ = shimvfs.DecodeBytes(string(content))
  }
  w.mutex.Lock()
  defer w.mutex.Unlock()
  if w.loaded != nil {
    w.loaded[path] = file
  }
  return file.text, nil
}

// parsed is path as the compiler read it, if it did not move since. A write
// within the tick of its stamps does not show here. It has no row then, so the
// next request reads the content.
func (w *diskWitness) parsed(path string, metadata diskMetadata) (loadedFile, bool) {
  w.mutex.Lock()
  defer w.mutex.Unlock()
  file, ok := w.loaded[path]
  return file, ok && metadata.status == diskFile && file.metadata == metadata
}

// stat is path's metadata in this request.
func (w *diskWitness) stat(path string) diskMetadata {
  w.mutex.Lock()
  metadata, ok := w.observed[path]
  w.mutex.Unlock()
  if ok {
    return metadata
  }
  return w.metadata(path)
}

// proven is path's recorded hash while its metadata stands for the bytes.
func (w *diskWitness) proven(path string, metadata diskMetadata) ([sha256.Size]byte, bool) {
  if !w.separable(metadata) {
    return [sha256.Size]byte{}, false
  }
  w.mutex.Lock()
  row, ok := w.rows[path]
  w.mutex.Unlock()
  if !ok || row.metadata != metadata {
    return [sha256.Size]byte{}, false
  }
  return row.hash, true
}

// content reads path, and records its hash when the metadata held still and
// separable around the read.
func (w *diskWitness) content(path string, before diskMetadata) ([]byte, [sha256.Size]byte, error) {
  content, err := w.read(path)
  hash := sha256.Sum256(content)
  stable := err == nil && w.separable(before) && w.metadata(path) == before
  w.mutex.Lock()
  defer w.mutex.Unlock()
  if stable {
    w.rows[path] = diskRow{metadata: before, hash: hash}
  } else {
    delete(w.rows, path)
  }
  if err != nil {
    return nil, [sha256.Size]byte{}, err
  }
  return content, hash, nil
}

// hash is path's content hash, read unless a recorded one still stands.
func (w *diskWitness) hash(path string) ([sha256.Size]byte, error) {
  metadata := w.stat(path)
  if hash, ok := w.proven(path, metadata); ok {
    return hash, nil
  }
  if file, ok := w.parsed(path, metadata); ok {
    return file.hash, nil
  }
  _, hash, err := w.content(path, metadata)
  return hash, err
}

// holds reports whether every file still has the content hash another process
// recorded for it. Each one is read, and only its hash is kept: an answer that
// holds needs no text. A load that follows a moved file therefore reads again
// what was read here before the move showed.
func (w *diskWitness) holds(recorded map[string][sha256.Size]byte) bool {
  paths := slices.Collect(maps.Keys(recorded))
  w.observe(paths)
  var moved atomic.Bool
  forEachConcurrently(len(paths), func(index int) {
    if moved.Load() {
      return
    }
    path := paths[index]
    if _, hash, err := w.content(path, w.stat(path)); err != nil || hash != recorded[path] {
      moved.Store(true)
    }
  })
  return !moved.Load()
}

// retain drops the rows of paths the session no longer depends on.
func (w *diskWitness) retain(selected func(string) bool) {
  for path := range w.rows {
    if !selected(path) {
      delete(w.rows, path)
    }
  }
  for path := range w.texts {
    if !selected(path) {
      delete(w.texts, path)
    }
  }
}

// diskDirectories holds what the paths of one capture ask about their
// directories, so that each directory is asked once. Concurrent paths below one
// directory wait for its single answer instead of asking again.
type diskDirectories struct {
  disk    *diskWitness
  mutex   sync.Mutex
  answers map[string]*diskPathAnswer
}

// diskPathAnswer is what one path answered, each part computed once.
type diskPathAnswer struct {
  absence  sync.Once
  missing  bool
  place    sync.Once
  realpath string
}

func (d *diskDirectories) answer(path string) *diskPathAnswer {
  d.mutex.Lock()
  defer d.mutex.Unlock()
  answer := d.answers[path]
  if answer == nil {
    answer = &diskPathAnswer{}
    d.answers[path] = answer
  }
  return answer
}

// lacks reports whether path is missing because one of its directories is. Most
// resolution candidates lie below directories that do not exist.
func (d *diskDirectories) lacks(path string) bool {
  directory := filepath.Dir(path)
  if directory == path {
    return false
  }
  answer := d.answer(directory)
  answer.absence.Do(func() {
    answer.missing = d.lacks(directory) || d.disk.metadata(directory).status == diskMissing
  })
  return answer.missing
}

// realpath is diskRealpath(path), asked once for each path and each directory
// above it (samchon/ttsc#2791).
func (d *diskDirectories) realpath(path string) string {
  answer := d.answer(path)
  answer.place.Do(func() {
    answer.realpath = diskRealpathBelow(path, d.disk.readlink, d.realpath)
  })
  return answer.realpath
}

// forEachConcurrently is workers.Each with the graph server's limit, which bounds
// the files that are open at the same time.
func forEachConcurrently(count int, visit func(int)) {
  workers.Each(min(runtime.GOMAXPROCS(0), 16), count, visit)
}

// temporaryClockDirectory is this user's private directory below the qualified
// temporary parent, or "" when there is none. An entry created in the temporary
// directory itself on each request would move that directory's own metadata,
// which other ttsc processes observe.
func temporaryClockDirectory(parent string) string {
  if parent == "" {
    return ""
  }
  directory := filepath.Join(parent, "ttsc-clock-references"+clockOwnerSuffix())
  if err := os.Mkdir(directory, 0o700); err != nil && !os.IsExist(err) {
    return ""
  }
  if !ownsClockDirectory(directory) {
    return ""
  }
  return directory
}

// temporaryClockParent is the first temporary directory that may hold the
// clock directory of a session at root, or "" when none qualifies. A temporary
// directory inside the user's repository, even outside root, would put
// ttscgraph's probes among the repository's untracked files and feed the
// project's watchers (samchon/ttsc#1888), so the parent passes the same
// project-boundary check as every other owner of private state
// (configloaderscratch.PrivateTempBase).
func temporaryClockParent(root string, temporaries []string) string {
  for _, candidate := range temporaries {
    if parent := configloaderscratch.PrivateTempBase(filepath.Join(root, "tsconfig.json"), candidate); parent != "" {
      return parent
    }
  }
  return ""
}

// installationClockDirectory is ttsc's private directory below the nearest
// installation above root, which project walks and watchers skip, or "" when no
// installation can hold it (configloaderscratch.InstallationTemp).
func installationClockDirectory(root string) string {
  return configloaderscratch.InstallationTemp(filepath.Join(root, "tsconfig.json"))
}
