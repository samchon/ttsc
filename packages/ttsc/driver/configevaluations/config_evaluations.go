// Package configevaluations keeps what executable plugin configs evaluated to,
// so a resident host starts a config process only after an input of the config
// changed.
package configevaluations

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "fmt"
  "io"
  "io/fs"
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "strings"
  "sync"
  "syscall"
)

// DirectoryDigest is the host protocol's SHA-256 of "ttsc:host-input:directory\x00".
// Only a directory can report it. A regular file with this digest remains an
// input without a fingerprint (#3343).
const DirectoryDigest = "fd0fa85627c31fbf7205edf2a65a517a63bc9e66d7907804e0c613cf5b691cb1"

// Evaluation is an evaluated config value with the inputs its evaluation read.
//
// @evidence contracts/common.md#principled-implementation An input keeps its digest and its physical path apart from its name, so a missing proof stays distinct from a proven absence.
// @evidence contracts/common.md#clear-and-simple-design One value carries what a loader observed, for the reports of a plugin and for the store alike.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every observation comes from the loader that ran the config, and none is derived from the config's name or format.
// @evidence contracts/common.md#meaningful-documentation Each member states what its presence, absence and nil value mean.
// @evidence contracts/portability.md#os-neutral-implementation Paths keep the native spelling of the loader, beside the physical path the operating system gave.
// @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing. Store decides the reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
type Evaluation struct {
  // Complete reports whether the loader could observe every resolution. It says
  // nothing about the stability of a single input.
  Complete bool
  // Hashes holds each file digest, DirectoryDigest for a directory and nil
  // for an absent input. An unstable input or a file with the reserved
  // digest has no entry and supplies no proof.
  Hashes map[string]*string
  // Inputs lists every path the evaluation read or looked for.
  Inputs []string
  // Realpaths holds the physical path of each input, under the rules of Hashes.
  Realpaths map[string]*string
  // Value is the decoded JSON of what the config exported.
  Value any
}

// Store keeps the evaluations of one process. The zero value is ready, and a nil
// Store keeps nothing.
//
// A resident host loads a config again for every Program, and an evaluation is a
// whole process, so a value stands for as long as every input it was made from
// answers as it did (samchon/ttsc#2442, samchon/ttsc#2627). The working directory
// and the environment, which also selects the runtime, belong to the request,
// because a transform host takes both from each of its requests. What neither
// shows, such as a file the config reads itself or an executable replaced in
// place, is seen when the host starts again.
//
// Nothing is written to disk. A banner config commonly reads a manifest, the date
// or the current commit itself, which no recorded input shows, and a value kept
// between launches would leave a stale banner that no restart corrects. A store
// therefore never meets a value of another ttsc version or an incomplete one:
// every process starts empty.
//
// maxStoreEntries bounds the evaluations retained by one Store so a long-lived
// resident host alternating across many workspaces cannot grow unboundedly.
const maxStoreEntries = 128

// @evidence contracts/common.md#principled-implementation An entry is addressed by everything a caller can vary and judged by the recorded state of its inputs, never by age.
// @evidence contracts/common.md#clear-and-simple-design One bounded map and per-key in-flight table behind one lock serve every executable format of every plugin without holding the lock across child-process loads.
// @evidence contracts/common.md#prohibited-implementation-shortcuts What the inputs cannot show is documented as a limit, and no timer or file name stands in for it.
// @evidence contracts/common.md#meaningful-documentation The comment states the lifetime of a value, its limits and the zero and nil stores.
// @evidence contracts/portability.md#os-neutral-implementation Keys are the native paths of the caller, the working directory is what the operating system reports, and Windows variable names are compared without case.
// @evidence contracts/performance.md#efficient-algorithms A lookup costs one map access and one check per recorded input; unrelated keys evaluate concurrently without lock contention.
// @evidence contracts/performance.md#reuse-equivalent-work Completed proven evaluations and identical in-flight evaluations are shared so a process is not started twice for unchanged inputs.
// @evidence contracts/performance.md#bound-retention-and-release-resources At most maxStoreEntries evaluations are retained with LRU eviction, and Clear releases every retained entry.
type Store struct {
  mu       sync.Mutex
  entries  map[request]entry
  inflight map[request]*inflightCall
  clock    uint64
}

// entry is one kept evaluation with the digest of the environment it ran in.
type entry struct {
  environment string
  evaluation  Evaluation
  used        uint64
  generation  uint64
}

type inflightCall struct {
  environment string
  done        chan struct{}
  evaluation  Evaluation
  err         error
}

// Clear drops all retained evaluations from the store. In-flight evaluations
// continue to completion for their callers without blocking Clear.
//
// @evidence contracts/common.md#principled-implementation Releases every cached entry under the store mutex so resident hosts can drop config memory explicitly on reset or shutdown.
// @evidence contracts/common.md#clear-and-simple-design Nil-safe single method complements bounded LRU retention.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Clears only cached entries without disturbing unrelated in-flight calls.
// @evidence contracts/common.md#meaningful-documentation Native prose states scope and non-blocking interaction with in-flight calls.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Pure in-memory map release.
// @evidence contracts/performance.md#efficient-algorithms Constant-time map replacement under the mutex.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Releases cached values rather than coordinating reuse.
// @evidence contracts/performance.md#bound-retention-and-release-resources Explicitly releases all retained Evaluation references held by Store.
func (s *Store) Clear() {
  if s == nil {
    return
  }
  s.mu.Lock()
  s.entries = nil
  s.mu.Unlock()
}

// request names the evaluation a caller asks for.
type request struct {
  location       string
  resolutionRoot string
  // cwd is where the loader process starts, which a config can ask for. A host
  // that serves several projects changes it between them.
  cwd string
}

// Evaluate returns the kept evaluation of an executable config while it is
// current. Before invoking load, it refuses known special files, including
// links to devices and pipes. The loader owns missing and directory errors.
//
// A failure, an incomplete observation and an input that moved during the
// evaluation prove nothing, so such an answer is given once and not kept.
//
// @evidence contracts/common.md#principled-implementation A value is kept only with a complete proof of its inputs and returned only while that proof holds.
// @evidence contracts/common.md#clear-and-simple-design The caller supplies the evaluation as a function, so the store knows no format and no process.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An unproven answer passes through unkept, and a failure removes the value it replaced.
// @evidence contracts/common.md#meaningful-documentation The comment states when load runs and which answers are not kept.
// @evidence contracts/portability.md#os-neutral-implementation Stat follows native links even when the store is absent or the working directory is unavailable.
// @evidence contracts/performance.md#efficient-algorithms One digest of the environment precedes input comparison, which stops at the first change. Only a fresh load probes the entry again.
// @evidence contracts/performance.md#reuse-equivalent-work Per-key in-flight coordination coalesces concurrent requests for the same key and environment while allowing unrelated keys to evaluate concurrently without holding the store mutex.
// @evidence contracts/performance.md#bound-retention-and-release-resources An outdated entry is dropped before its replacement is evaluated, entries are bounded by maxStoreEntries with LRU eviction, and the lock is released before any external load runs.
func (s *Store) Evaluate(location, resolutionRoot string, load func() (Evaluation, error)) (Evaluation, error) {
  return s.evaluate(location, resolutionRoot, load, Evaluation.Current)
}

func (s *Store) evaluate(location, resolutionRoot string, load func() (Evaluation, error), isCurrent func(Evaluation) bool) (Evaluation, error) {
  if s == nil {
    return loadExecutableConfig(location, load)
  }
  cwd, err := os.Getwd()
  if err != nil {
    return loadExecutableConfig(location, load)
  }
  key := request{location: location, resolutionRoot: resolutionRoot, cwd: cwd}
  environment := environmentDigest(os.Environ(), runtime.GOOS)

  var staleGeneration uint64
  for {
    s.mu.Lock()
    if active, ok := s.inflight[key]; ok {
      s.mu.Unlock()
      <-active.done
      if active.environment == environment {
        return active.evaluation, active.err
      }
      staleGeneration = 0
      continue
    }
    if kept, found := s.entries[key]; found && kept.environment == environment && kept.generation != staleGeneration {
      s.mu.Unlock()
      if isCurrent(kept.evaluation) {
        s.mu.Lock()
        if current, still := s.entries[key]; still && current.environment == environment && current.generation == kept.generation {
          s.clock++
          current.used = s.clock
          s.entries[key] = current
        }
        s.mu.Unlock()
        return kept.evaluation, nil
      }
      staleGeneration = kept.generation
      continue
    }
    delete(s.entries, key)
    call := &inflightCall{environment: environment, done: make(chan struct{})}
    if s.inflight == nil {
      s.inflight = map[request]*inflightCall{}
    }
    s.inflight[key] = call
    s.mu.Unlock()

    loaded, loadErr := func() (ev Evaluation, runErr error) {
      defer func() {
        s.mu.Lock()
        if s.inflight[key] == call {
          delete(s.inflight, key)
        }
        if runErr == nil && ev.Proven() {
          if s.entries == nil {
            s.entries = map[request]entry{}
          }
          if _, exists := s.entries[key]; !exists && len(s.entries) >= maxStoreEntries {
            var oldestKey request
            var oldestUsed uint64
            first := true
            for k, v := range s.entries {
              if first || v.used < oldestUsed {
                oldestKey = k
                oldestUsed = v.used
                first = false
              }
            }
            delete(s.entries, oldestKey)
          }
          s.clock++
          s.entries[key] = entry{environment: environment, evaluation: ev, used: s.clock, generation: s.clock}
        }
        call.evaluation = ev
        call.err = runErr
        close(call.done)
        s.mu.Unlock()
      }()
      return loadExecutableConfig(location, load)
    }()
    return loaded, loadErr
  }
}

func loadExecutableConfig(location string, load func() (Evaluation, error)) (Evaluation, error) {
  if stat, err := os.Stat(location); err == nil && !stat.IsDir() && !stat.Mode().IsRegular() {
    return Evaluation{Complete: true, Inputs: []string{location}}, fmt.Errorf("config file %s must be a regular file", location)
  }
  return load()
}

// invocationVariables are the names a host sets anew for each of its requests.
// They locate that request's own files and say nothing about the project, so a
// config that reads one keeps the value of its first evaluation.
var invocationVariables = []string{
  "TEMP",
  "TMP",
  "TMPDIR",
  "TTSC_COMPILATION_SNAPSHOT",
  "TTSC_COMPILATION_SNAPSHOT_PUBLISH",
  "TTSC_LINKED_PLUGINS_JSON",
  "TTSC_SEMANTIC_CONFIG_PATH",
}

// environmentDigest names the environment a process started now would inherit,
// without the variables of the invocation. Windows compares names without case.
func environmentDigest(environment []string, goos string) string {
  kept := make([]string, 0, len(environment))
  for _, variable := range environment {
    name, _, _ := strings.Cut(variable, "=")
    if goos == "windows" {
      name = strings.ToUpper(name)
    }
    if !slices.Contains(invocationVariables, name) {
      kept = append(kept, variable)
    }
  }
  slices.Sort(kept)
  return fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join(kept, "\x00"))))
}

// Proven reports that every input of the evaluation was observed with its state,
// so that Current can judge the value later. An evaluation without inputs is
// unproven.
//
// @evidence contracts/common.md#principled-implementation Each input needs a digest and a physical path that agree on whether it exists, which is what the recorder withdraws from an input that moved.
// @evidence contracts/common.md#clear-and-simple-design One predicate serves Store and a plugin that keeps evaluations itself.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An incomplete observation is never read as an evaluation without inputs.
// @evidence contracts/common.md#meaningful-documentation The comment states what a proof permits and the answer for no inputs.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The paths are compared as map keys and nothing is asked of the system.
// @evidence contracts/performance.md#efficient-algorithms Two map accesses per input.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The answer decides whether a value may be reused and is asked once for it.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is acquired or retained.
func (e Evaluation) Proven() bool {
  if !e.Complete || len(e.Inputs) == 0 {
    return false
  }
  for _, input := range e.Inputs {
    hash, hashed := e.Hashes[input]
    realpath, resolved := e.Realpaths[input]
    if !hashed || !resolved || (hash == nil) != (realpath == nil) {
      return false
    }
  }
  return true
}

// Current reports that every input still has the state the evaluation saw.
// An incomplete or unproven evaluation cannot be current.
//
// @evidence contracts/common.md#principled-implementation Content, existence and physical path are read again and compared with the observation.
// @evidence contracts/common.md#clear-and-simple-design One comparison serves an evaluation of this process and one read back from a file.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No timestamp or size stands in for the content.
// @evidence contracts/common.md#meaningful-documentation The comment names the question and its precondition.
// @evidence contracts/portability.md#os-neutral-implementation Absence includes a path below a file, and PhysicalPath follows junctions.
// @evidence contracts/performance.md#efficient-algorithms One reading per input, ended by the first that changed.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The answer is an observation of the present state, so an earlier one cannot replace it.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No handle outlives the call and nothing is retained.
func (e Evaluation) Current() bool {
  if !e.Complete || len(e.Inputs) == 0 {
    return false
  }
  for _, input := range e.Inputs {
    hash, hashed := e.Hashes[input]
    realpath, resolved := e.Realpaths[input]
    // The config recorder inspects the entry itself. A dangling link is
    // present even when its target is missing.
    if !hashed || !resolved || !inputIsCurrent(input, hash, realpath, os.Lstat) {
      return false
    }
  }
  return true
}

// HostInputMatches checks one reported digest and physical path. Pass two
// nil values only for an observed missing target. Driver discovery follows
// links even for a missing candidate (#3395).
//
// @evidence contracts/common.md#principled-implementation Stat repeats discovery's target lookup. A present answer requires the recorded kind, content and physical identity.
// @evidence contracts/common.md#clear-and-simple-design Driver and config replay share one comparison and differ only in how they observed absence.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A partial pair, an unreadable path or a nonregular file cannot certify reuse.
// @evidence contracts/common.md#meaningful-documentation The comment distinguishes a missing target from an unavailable observation.
// @evidence contracts/portability.md#os-neutral-implementation Native missing errors include ENOTDIR. Unix opens without waiting for a pipe writer. Every platform checks the open handle before reading.
// @evidence contracts/performance.md#efficient-algorithms Missing targets cost one stat. Existing inputs need physical resolution and regular files add a single pass over their bytes.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Every call observes the current filesystem.
// @evidence contracts/performance.md#bound-retention-and-release-resources The call closes its file and releases its bounded read buffer and path strings.
func HostInputMatches(input string, hash, realpath *string) bool {
  return inputIsCurrent(input, hash, realpath, os.Stat)
}

func inputIsCurrent(input string, hash, realpath *string, probeMissing func(string) (os.FileInfo, error)) bool {
  if (hash == nil) != (realpath == nil) {
    return false
  }
  if hash == nil {
    _, err := probeMissing(input)
    return errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR)
  }
  stat, err := os.Stat(input)
  if err != nil {
    return false
  }
  if stat.IsDir() != (*hash == DirectoryDigest) {
    return false
  }
  if !stat.IsDir() && !regularFileMatches(input, stat, *hash) {
    return false
  }
  physical := PhysicalPath(input)
  if physical == nil {
    return false
  }
  recorded := filepath.Clean(*realpath)
  return *physical == recorded || PhysicalPathWitness(*physical) == recorded
}

// ReadConfigFile reads a native config and records the inputs for its parser.
// Only a missing target proves absence. A special file or a target replaced
// during open remains a watched path without a reusable fingerprint (#3572).
//
// @evidence contracts/common.md#principled-implementation Both native JSON loaders observe the bytes they parse even when parsing fails.
// @evidence contracts/common.md#clear-and-simple-design Loading and replay share one regular file opener. The plugin owns parsing and diagnostics.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Only bytes from the verified descriptor produce a content hash. Stat failures other than absence leave proof unavailable.
// @evidence contracts/common.md#meaningful-documentation The comment explains what the caller may reuse after a failed read.
// @evidence contracts/portability.md#os-neutral-implementation Stat follows links, Unix opens nonblocking and every platform compares native file identities before reading.
// @evidence contracts/performance.md#efficient-algorithms A stat rejects nonregular inputs before opening. Reading and hashing take linear time in the config size.
// @evidence contracts/performance.md#reuse-equivalent-work The digest and caller share the same bytes. No second read supplies a proof.
// @evidence contracts/performance.md#bound-retention-and-release-resources The descriptor closes on every return. The caller owns the file bytes and a single input observation.
func ReadConfigFile(location string) ([]byte, Evaluation, error) {
  observed := Evaluation{Complete: true, Inputs: []string{location}}
  stat, err := os.Stat(location)
  if err != nil {
    if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
      observed.Hashes, observed.Realpaths = map[string]*string{location: nil}, map[string]*string{location: nil}
    }
    return nil, observed, err
  }
  file, err := openRegularInput(location, stat)
  if err != nil {
    return nil, observed, err
  }
  defer file.Close()
  body, err := io.ReadAll(file)
  if err != nil {
    return nil, observed, err
  }
  observed.Hashes = FileHashes(location, body)
  observed.Realpaths = map[string]*string{location: PhysicalPath(location)}
  return body, observed, nil
}

func openRegularInput(input string, before os.FileInfo) (*os.File, error) {
  if !before.Mode().IsRegular() {
    return nil, errors.New("expected a regular file")
  }
  file, err := os.OpenFile(input, os.O_RDONLY|inputOpenFlags, 0)
  if err != nil {
    return nil, err
  }
  opened, err := file.Stat()
  if err != nil {
    file.Close()
    return nil, err
  }
  if !opened.Mode().IsRegular() || !os.SameFile(before, opened) {
    file.Close()
    return nil, errors.New("regular file changed during open")
  }
  return file, nil
}

func regularFileMatches(input string, before os.FileInfo, hash string) bool {
  file, err := openRegularInput(input, before)
  if err != nil {
    return false
  }
  defer file.Close()
  // Use ReadFile's minimum for virtual files and cap at io.Copy's ordinary
  // buffer size. Hide WriteTo so small manifests use the supplied buffer.
  size := min(max(before.Size(), 512), 32*1024)
  digest := sha256.New()
  _, err = io.CopyBuffer(digest, struct{ io.Reader }{file}, make([]byte, size))
  return err == nil && hex.EncodeToString(digest.Sum(nil)) == hash
}

// PhysicalPathWitness returns the JSON spelling of an absolute native
// physical path, as a config recorder in Node writes it. A POSIX path outside
// UTF-8 needs the recorder's byte encoding, and a path on a mapped Windows drive
// the name of its share (#3717). Keep the native name for filesystem calls
// (#3395).
//
// @evidence contracts/common.md#principled-implementation The recorder uses unpadded base64url for the full native byte string when UTF-8 would lose information.
// @evidence contracts/common.md#clear-and-simple-design Reporting and replay share the conversion at the host protocol boundary.
// @evidence contracts/common.md#prohibited-implementation-shortcuts NUL cannot occur in a native path, so ordinary names cannot alias the reserved prefix.
// @evidence contracts/common.md#meaningful-documentation The comment distinguishes native paths from their JSON witnesses.
// @evidence contracts/portability.md#os-neutral-implementation Windows text is native, and only it names a share for a drive. POSIX filenames can contain bytes outside UTF-8.
// @evidence contracts/performance.md#efficient-algorithms UTF-8 validation and any needed encoding take linear time in the path length. Windows opens nothing for a local drive, and the root of a mapped one.
// @evidence contracts/performance.md#reuse-equivalent-work A valid string or an already encoded witness passes through unchanged.
// @evidence contracts/performance.md#bound-retention-and-release-resources Only the witness escapes. The Windows lookup closes its handle.
func PhysicalPathWitness(physical string) string {
  return physicalPathWitness(physical)
}
