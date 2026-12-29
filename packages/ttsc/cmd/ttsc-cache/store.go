package main

import (
  "bytes"
  "crypto/rand"
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "net/http"
  "os"
  "path/filepath"
  "strconv"
  "strings"
  "time"
  "unicode/utf8"

  "github.com/samchon/ttsc/packages/ttsc/driver/atomicfile"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

const maxOverlayBodyBytes = 512 << 20

type mapping struct {
  OutputID string `json:"outputID"`
  Size     int64  `json:"size"`
}

type overlayRecord struct {
  mapping
  Binding string `json:"binding"`
}

// Both IDs are 64 lowercase hex digits, so the remaining decimal digits
// unambiguously encode size. This detects a damaged or misplaced index
// without changing which actions can share a body pin (#3241).
func (value mapping) binding(actionID string) string {
  return digestBytes([]byte(actionID + value.OutputID + strconv.FormatInt(value.Size, 10)))
}

var errUnboundMapping = errors.New("overlay action predates checked mappings")

// maxPinnedBodies caps concurrently held open file descriptors for verified
// artifact bodies so large builds never hit process FD limits (EMFILE).
const maxPinnedBodies = 128

type pinnedBody struct {
  file *os.File
  info os.FileInfo
  used uint64
}

type artifactStore struct {
  path        string
  root        *os.Root
  base        map[string]packageartifacts.Action
  packs       map[string]packageartifacts.Pack
  pins        map[string]pinnedBody
  pinClock    uint64
  maxPins     int
  receiptName string
  transport   http.RoundTripper

  // verifyBody checks a file whose contents have no reusable proof.
  verifyBody func(io.Reader, mapping) error

  // maxEntries is how many entries accounting accepts.
  maxEntries int

  // lookAgain ends the pause between two looks at a pack that another
  // preparation holds.
  lookAgain func() <-chan time.Time

  // accountingListed is told each directory batch accounting has listed,
  // before it stats the batch's entries. Nil outside tests, which use it to
  // remove an entry the way a concurrent preparation does.
  accountingListed func(directory string)
}

func openArtifactStore(directory string, manifest *packageartifacts.Manifest) (*artifactStore, error) {
  if err := os.MkdirAll(directory, 0700); err != nil {
    return nil, err
  }
  info, err := os.Lstat(directory)
  if err != nil {
    return nil, err
  }
  if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
    return nil, fmt.Errorf("artifact root is not an ordinary directory: %s", directory)
  }
  physical, err := pathidentity.Physical(directory)
  if err != nil {
    return nil, err
  }
  physical, err = filepath.Abs(physical)
  if err != nil {
    return nil, err
  }
  // JSON replaces invalid bytes in DiskPath with U+FFFD. Check the resolved
  // prefix once because pack names and output IDs are ASCII (#3340).
  if !utf8.ValidString(physical) {
    return nil, fmt.Errorf("artifact root cannot be represented in UTF-8: %q", physical)
  }
  root, err := os.OpenRoot(physical)
  if err != nil {
    return nil, err
  }
  store := &artifactStore{
    path: physical, root: root,
    base:       make(map[string]packageartifacts.Action),
    packs:      make(map[string]packageartifacts.Pack),
    pins:       make(map[string]pinnedBody),
    maxPins:    maxPinnedBodies,
    verifyBody: verifyBody,
    maxEntries: 100000,
    lookAgain:  func() <-chan time.Time { return time.After(50 * time.Millisecond) },
  }
  for _, name := range []string{"base", "base/packs", "base/staging", "overlay", "overlay/bodies", "overlay/actions", "overlay/staging", "receipts"} {
    if err := root.Mkdir(name, 0700); err != nil && !errors.Is(err, os.ErrExist) {
      root.Close()
      return nil, err
    }
    info, err := root.Lstat(name)
    if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
      root.Close()
      return nil, fmt.Errorf("artifact directory is aliased or unreadable: %s", name)
    }
  }
  if manifest != nil {
    for _, pack := range manifest.Packs {
      store.packs[pack.Name] = pack
    }
    for _, action := range manifest.Actions {
      store.base[action.ActionID] = action
    }
  }
  return store, nil
}

func (store *artifactStore) close() error {
  var first error
  for _, pin := range store.pins {
    if err := pin.file.Close(); err != nil && first == nil {
      first = err
    }
  }
  if err := store.root.Close(); err != nil && first == nil {
    first = err
  }
  return first
}

// A link inside the root can still leave this pack. Check the dynamic
// directories before inspecting either the bodies or the marker.
func (store *artifactStore) checkPackDirectories(owner string) error {
  for _, directory := range []string{owner, owner + "/bodies"} {
    info, err := store.root.Lstat(directory)
    if err != nil {
      return err
    }
    if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
      return fmt.Errorf("invalid admitted pack directory %s", directory)
    }
  }
  return nil
}

// readPackMarker validates a receipt or, given a previous one, checks that
// the same publication still holds. A new valid receipt admits only the next
// lookup. A damaged replacement must still fail this one (#3482).
func (store *artifactStore) readPackMarker(owner string, pack packageartifacts.Pack, before os.FileInfo) (os.FileInfo, error) {
  name := owner + "/.complete"
  info, err := store.root.Lstat(name)
  if err == nil {
    if before != nil && info.Mode().IsRegular() && sameBodyFile(before, info) {
      return info, nil
    }
    info, err = store.openPackMarker(name, pack, info)
    if err == nil && before != nil {
      return nil, os.ErrNotExist
    }
  }
  // On Windows a withdrawn marker can still be pending deletion.
  if err != nil && artifactEntryRemoved(store.root, nil, name, err) {
    return nil, os.ErrNotExist
  }
  return info, err
}

// openPackMarker binds a pack's receipt to the entry observed by Lstat.
func (store *artifactStore) openPackMarker(name string, pack packageartifacts.Pack, info os.FileInfo) (os.FileInfo, error) {
  expected := pack.SHA256 + "\n"
  if !info.Mode().IsRegular() || info.Size() != int64(len(expected)) {
    return nil, fmt.Errorf("invalid admission marker for pack %s", pack.Name)
  }
  file, err := store.root.Open(name)
  if err != nil {
    return nil, err
  }
  defer file.Close()
  marker, err := io.ReadAll(io.LimitReader(file, int64(len(expected))+1))
  if err != nil || string(marker) != expected {
    return nil, fmt.Errorf("invalid admission marker for pack %s", pack.Name)
  }
  opened, err := file.Stat()
  if err != nil {
    return nil, err
  }
  if !sameBodyFile(info, opened) {
    // A repair can publish a new receipt between Lstat and Open (#3482). Its
    // bytes are valid, but a link to such a receipt is still invalid.
    if err := store.checkLiveFile(name, opened); err != nil {
      return nil, err
    }
    return nil, os.ErrNotExist
  }
  return opened, nil
}

// readMapping is the shared on-disk format for a recorded action. The writer
// always includes size, even for empty outputs. Missing and null leave the
// invalid initial length in place.
func (store *artifactStore) readMapping(actionID string) (mapping, error) {
  index := "overlay/actions/" + actionID
  info, err := store.root.Lstat(index)
  if err != nil {
    return mapping{}, err
  }
  const limit = 256
  if !info.Mode().IsRegular() || info.Size() > limit {
    return mapping{}, fmt.Errorf("invalid overlay mapping for action %s", actionID)
  }
  file, err := store.root.Open(index)
  if err != nil {
    return mapping{}, err
  }
  raw, readErr := io.ReadAll(io.LimitReader(file, limit+1))
  if err := errors.Join(readErr, file.Close()); err != nil {
    return mapping{}, err
  }
  record := overlayRecord{mapping: mapping{Size: -1}}
  if len(raw) > limit || json.Unmarshal(raw, &record) != nil || !validID(record.OutputID) || record.Size < 0 || record.Size > maxOverlayBodyBytes {
    return mapping{}, fmt.Errorf("invalid overlay mapping for action %s", actionID)
  }
  if record.Binding == "" {
    // Null, an empty string and a damaged field name can all decode as
    // empty. Only the old writer's exact two-field form permits fallback
    // to a base pack. Bound hits never need this extra encoding (#3342).
    legacy, err := json.Marshal(record.mapping)
    if err != nil {
      return mapping{}, err
    }
    if bytes.Equal(raw, legacy) {
      return mapping{}, errUnboundMapping
    }
    return mapping{}, fmt.Errorf("invalid overlay binding for action %s", actionID)
  }
  if record.Binding != record.binding(actionID) {
    return mapping{}, fmt.Errorf("overlay mapping differs from action %s", actionID)
  }
  return record.mapping, nil
}

func (store *artifactStore) get(actionID string) (mapping, string, bool, error) {
  overlay, err := store.readMapping(actionID)
  bound := err == nil
  if bound {
    location, pinErr := store.pinBody("overlay", overlay, nil, nil)
    if !errors.Is(pinErr, os.ErrNotExist) {
      return overlay, location, pinErr == nil, pinErr
    }
  } else if !errors.Is(err, os.ErrNotExist) && !errors.Is(err, errUnboundMapping) {
    return mapping{}, "", false, err
  }
  base, exists := store.base[actionID]
  if !exists {
    return mapping{}, "", false, nil
  }
  // A missing body can be recovered from a pack only if it agrees with
  // the bound action. Older unbound records supply no output constraint.
  value := mapping{OutputID: base.OutputID, Size: base.BodyLength}
  if bound && overlay != value {
    return mapping{}, "", false, nil
  }
  pack := store.packs[base.Pack]
  owner := filepath.ToSlash(filepath.Join("base", "packs", pack.Name+"-"+pack.SHA256))
  var marker os.FileInfo
  if err = store.checkPackDirectories(owner); err == nil {
    marker, err = store.readPackMarker(owner, pack, nil)
  }
  if errors.Is(err, os.ErrNotExist) {
    return mapping{}, "", false, nil
  }
  if err != nil {
    return mapping{}, "", false, err
  }
  checkAdmission := func() error {
    _, err := store.readPackMarker(owner, pack, marker)
    return err
  }
  location, err := store.pinBody(owner, value, nil, checkAdmission)
  if errors.Is(err, os.ErrNotExist) {
    return mapping{}, "", false, nil
  }
  return value, location, err == nil, err
}

func (store *artifactStore) put(actionID, outputID string, size int64, body io.Reader) (string, error) {
  if !validID(actionID) || !validID(outputID) || size < 0 || size > maxOverlayBodyBytes {
    return "", errors.New("invalid Go cache put identity or body size")
  }
  staging := filepath.ToSlash(filepath.Join("overlay", "staging", randomName()))
  file, err := store.root.OpenFile(staging, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
  if err != nil {
    return "", err
  }
  defer store.root.Remove(staging)
  hash := sha256.New()
  // Read through EOF so a framed input can reject its trailer before publication.
  written, copyErr := io.Copy(io.MultiWriter(file, hash), io.LimitReader(body, size+1))
  syncErr := file.Sync()
  staged, statErr := file.Stat()
  closeErr := file.Close()
  if copyErr != nil {
    return "", fmt.Errorf("incomplete Go cache body: %w", copyErr)
  }
  if written != size {
    return "", fmt.Errorf("incomplete Go cache body: got %d bytes, expected %d", written, size)
  }
  if err := errors.Join(syncErr, statErr, closeErr); err != nil {
    return "", err
  }
  if hex.EncodeToString(hash.Sum(nil)) != outputID {
    return "", errors.New("Go cache body differs from its OutputID")
  }
  destination := filepath.ToSlash(filepath.Join("overlay", "bodies", outputID))
  linked := staged
  if err := publishNew(store.root, staging, destination); err != nil {
    if !errors.Is(err, os.ErrExist) {
      return "", err
    }
    // The incoming bytes prove only the file we wrote, never a peer's file.
    linked = nil
  }
  value := mapping{OutputID: outputID, Size: size}
  previous := store.pins[destination].file
  location, err := store.pinBody("overlay", value, linked, nil)
  if errors.Is(err, errBodyDamaged) {
    // Go sends this output again after each lookup that the damaged body
    // fails. The body would refuse it every time (#3636).
    if err = store.replaceBody(staging, destination); err == nil {
      location, err = store.pinBody("overlay", value, staged, nil)
    }
  }
  if err != nil {
    return "", err
  }
  if err = store.publishMapping(actionID, value); err == nil {
    // Writing and syncing the index can outlive the path checked by pinBody.
    // Another process that repaired the same body owns the file there now,
    // and that file needs a check of its own.
    _, err = store.pinBody("overlay", value, nil, nil)
  }
  if err != nil {
    // A previous answer still needs its pin. A failed publication owns
    // only the file it just opened, never the shared immutable body.
    if pin, held := store.pins[destination]; held && pin.file != previous {
      delete(store.pins, destination)
      err = errors.Join(err, pin.file.Close())
    }
    return "", err
  }
  return location, nil
}

// namedFiles is a folder in which a finished file takes its name. os.Root is one.
type namedFiles interface {
  Link(from, to string) error
  Lstat(name string) (os.FileInfo, error)
  Rename(from, to string) error
}

// publishNew gives the finished file staging the name final, or answers
// os.ErrExist and changes nothing when the name is taken.
//
// A hard link does both in one step. FAT, exFAT and some network shares know
// none, so there the file is renamed after a look at the name. Of two processes
// that do so at once the later file stays, which has the same bytes: every name
// published here contains the digest that its writer verified.
func publishNew(files namedFiles, staging, final string) error {
  refused := files.Link(staging, final)
  if refused == nil || errors.Is(refused, os.ErrExist) {
    return refused
  }
  if _, err := files.Lstat(final); err == nil {
    return os.ErrExist
  } else if !errors.Is(err, os.ErrNotExist) {
    return errors.Join(refused, err)
  }
  if err := files.Rename(staging, final); err != nil {
    return errors.Join(refused, err)
  }
  return nil
}

// replaceBody puts a verified staging file in the place of a damaged body. Other
// processes keep the file they opened. A rename replaces a file but no folder,
// and following a link would write outside the bodies.
func (store *artifactStore) replaceBody(staging, destination string) error {
  if info, err := store.root.Lstat(destination); err == nil && !info.Mode().IsRegular() {
    if err := store.root.RemoveAll(destination); err != nil {
      return err
    }
  }
  return store.root.Rename(staging, destination)
}

func (store *artifactStore) publishMapping(actionID string, value mapping) error {
  data, err := json.Marshal(overlayRecord{mapping: value, Binding: value.binding(actionID)})
  if err != nil {
    return err
  }
  return store.publish("overlay/staging/"+randomName(), "overlay/actions/"+actionID, data)
}

// publish puts data at path. It syncs the bytes first, because a store outlives
// the machine's session.
func (store *artifactStore) publish(staging, path string, data []byte) error {
  return atomicfile.ReplaceIn(store.root, staging, path, func(file *os.File) error {
    _, err := file.Write(data)
    return errors.Join(err, file.Sync())
  })
}

// bodyInfo checks the directory entry before either reader opens a body.
// Both a cache hit and a publisher archive require a regular file of the
// recorded length, and anything else is damage. Each reader checks the bytes as
// it consumes them.
func (store *artifactStore) bodyInfo(relative string, value mapping) (os.FileInfo, error) {
  info, err := store.root.Lstat(relative)
  if err != nil {
    return nil, err
  }
  if !info.Mode().IsRegular() || info.Size() != value.Size {
    return nil, fmt.Errorf("invalid artifact body %s: %w", relative, errBodyDamaged)
  }
  return info, nil
}

var errBodyDamaged = errors.New("artifact body differs from its record")

func verifyBody(body io.Reader, value mapping) error {
  hash := sha256.New()
  count, err := io.Copy(hash, io.LimitReader(body, value.Size+1))
  if err != nil {
    return err
  }
  if count != value.Size || hex.EncodeToString(hash.Sum(nil)) != value.OutputID {
    return errBodyDamaged
  }
  return nil
}

// sameBodyFile binds verified body or marker bytes to the file that supplied them.
// An in-place edit preserving both size and modification time is indistinguishable.
func sameBodyFile(left, right os.FileInfo) bool {
  return left.Size() == right.Size() && left.ModTime().Equal(right.ModTime()) && os.SameFile(left, right)
}

func (store *artifactStore) checkLiveFile(name string, before os.FileInfo) error {
  after, err := store.root.Lstat(name)
  return checkFileIdentity(name, before, after, err)
}

// Go opens DiskPath outside the store. A renamed root or ancestor can
// redirect that path while every operation through os.Root still succeeds.
func checkDiskPath(location string, verified os.FileInfo) error {
  current, err := os.Lstat(location)
  return checkFileIdentity(location, verified, current, err)
}

func checkFileIdentity(name string, before, after os.FileInfo, err error) error {
  if err != nil {
    return err
  }
  if !after.Mode().IsRegular() || !sameBodyFile(before, after) {
    return fmt.Errorf("artifact file changed during verification: %s", name)
  }
  return nil
}

// pinBody verifies an output once. A successful link can supply the file
// already digested by put. A base lookup checks admission before each hit. The
// error is errBodyDamaged only for a body that stood still while it was read.
func (store *artifactStore) pinBody(owner string, value mapping, staged os.FileInfo, checkAdmission func() error) (string, error) {
  relative := filepath.ToSlash(filepath.Join(owner, "bodies", value.OutputID))
  info, err := store.bodyInfo(relative, value)
  if err != nil {
    return "", err
  }
  location := filepath.Join(store.path, filepath.FromSlash(relative))
  checkPath := func(verified os.FileInfo) error {
    if checkAdmission != nil {
      if err := checkAdmission(); err != nil {
        return err
      }
    }
    return checkDiskPath(location, verified)
  }
  if pin, exists := store.pins[relative]; exists {
    if sameBodyFile(pin.info, info) {
      if err := checkPath(pin.info); err != nil {
        return "", err
      }
      store.pinClock++
      pin.used = store.pinClock
      store.pins[relative] = pin
      return location, nil
    }
    delete(store.pins, relative)
    if err := pin.file.Close(); err != nil {
      return "", err
    }
  }
  file, err := store.root.Open(relative)
  if err != nil {
    return "", err
  }
  if staged == nil || !sameBodyFile(staged, info) {
    err = store.verifyBody(file, value)
  }
  after, statErr := file.Stat()
  stable := statErr == nil && sameBodyFile(info, after)
  if !stable {
    err = errors.Join(statErr, errors.New("file changed during verification"))
  }
  if err != nil {
    if name, base := strings.CutPrefix(owner, "base/packs/"); base && errors.Is(err, errBodyDamaged) {
      store.retireDamagedPack(name, relative, after)
    }
    file.Close()
    return "", fmt.Errorf("artifact body failed validation: %s: %w", relative, err)
  }
  // Go opens the returned path. A repair can withdraw admission or replace
  // that path while the original descriptor still verifies (#3266).
  err = store.checkLiveFile(relative, after)
  if err == nil {
    err = checkPath(after)
  }
  if err != nil {
    file.Close()
    return "", err
  }
  limit := store.maxPins
  if limit <= 0 {
    limit = maxPinnedBodies
  }
  if len(store.pins) >= limit {
    var oldestKey string
    var oldestUsed uint64
    first := true
    for key, candidate := range store.pins {
      if first || candidate.used < oldestUsed {
        oldestKey = key
        oldestUsed = candidate.used
        first = false
      }
    }
    if !first {
      evicted := store.pins[oldestKey]
      delete(store.pins, oldestKey)
      _ = evicted.file.Close()
    }
  }
  store.pinClock++
  store.pins[relative] = pinnedBody{file: file, info: after, used: store.pinClock}
  return location, nil
}

func validID(value string) bool {
  if len(value) != 64 {
    return false
  }
  _, err := hex.DecodeString(value)
  return err == nil && value == strings.ToLower(value)
}

func randomName() string {
  var value [16]byte
  if _, err := rand.Read(value[:]); err != nil {
    panic(err)
  }
  return hex.EncodeToString(value[:])
}
