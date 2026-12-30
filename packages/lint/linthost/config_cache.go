package linthost

import (
  "bytes"
  "context"
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "maps"
  "net/url"
  "os"
  "os/exec"
  "path/filepath"
  "slices"
  "sort"
  "strings"
  "sync"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/childprocess"
  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
  "github.com/samchon/ttsc/packages/ttsc/driver/configloader"
  "github.com/samchon/ttsc/packages/ttsc/driver/configloaderscratch"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// configCacheVersion namespaces the on-disk config cache. Bump it whenever
// the cached shape or dependency interpretation changes, so entries written
// by an older @ttsc/lint binary are misses rather than silently reused.
// v8 rechecks recorded dependencies after evaluation. A recorded transient
// digest or path that differs from the final observation prevents caching;
// equal observations do not prove absence of intervening replacements.
// v9 invalidates module graphs whose identity and package-boundary decisions
// used lexical case folding instead of actual filesystem identity.
// v11 preserves rule option object-entry order through evaluation and disk reuse.
// v12 makes the JS contributor evaluator preserve typed-base project ownership.
// v13 validates a resolution directory by the names probed there.
// v14 also reads the records the JS plugin factory stores for typed configs, so
// it must equal CONFIG_CACHE_VERSION in packages/lint/src/createTtscPlugin.ts.
// v15 records where a failed resolution searched, which older entries lack.
// v16 holds the variables an evaluation asked for (config_environment.go).
const configCacheVersion = "v16"

const (
  configCacheEntryAge    = 30 * 24 * time.Hour
  configCacheStagingAge  = time.Hour
  configEvaluationsLimit = defaultRuleOptionsCacheLimit
)

// configEvaluations memoizes evaluated .ts/.js lint config objects for the
// lifetime of its owner; the on-disk cache (directory) extends the same
// memoization across the separate `ttsc` processes a monorepo build spawns.
type configEvaluations struct {
  mu sync.Mutex
  // entries holds the evaluation of one text for each config, named by the kind
  // of the evaluation and the path, capped at limit (default 256) so long-lived
  // daemons serving transient projects stay bounded (samchon/ttsc#2933).
  entries map[string]keptConfigEvaluation
  limit   int
  // temporaries names the folders the disk cache may lie in, by preference.
  temporaries func() []string
  // run executes the finished command of an evaluation.
  run func(*exec.Cmd) error
  // now supplies the wall clock for disk-cache pruning (defaults to time.Now).
  now func() time.Time
}

// keptConfigEvaluation is an evaluation with the configCacheKey of its text.
type keptConfigEvaluation struct {
  key       string
  evaluated cachedConfigEvaluation
}

func newConfigEvaluations(temporaries func() []string, run func(*exec.Cmd) error) *configEvaluations {
  return &configEvaluations{
    entries:     map[string]keptConfigEvaluation{},
    limit:       configEvaluationsLimit,
    temporaries: temporaries,
    run:         run,
    now:         time.Now,
  }
}

// processConfigEvaluations is the memory of this process. Configs load through
// it unless their configProofs name another one.
var processConfigEvaluations = newConfigEvaluations(systemTemporaryFolders, childprocess.Run)

// systemTemporaryFolders returns the temporary folder that the environment
// names and then the one of the platform.
func systemTemporaryFolders() []string {
  return []string{os.TempDir(), configloaderscratch.PlatformTempDir()}
}

func (e *configEvaluations) find(config, key string) (cachedConfigEvaluation, bool) {
  e.mu.Lock()
  defer e.mu.Unlock()
  kept, ok := e.entries[config]
  if !ok || kept.key != key {
    return cachedConfigEvaluation{}, false
  }
  return kept.evaluated, true
}

// keep replaces what was kept for another text of config, evicting an older
// entry when the in-memory map reaches its configured limit.
func (e *configEvaluations) keep(config, key string, cached cachedConfigEvaluation) {
  e.mu.Lock()
  defer e.mu.Unlock()
  limit := e.limit
  if limit <= 0 {
    limit = configEvaluationsLimit
  }
  makeRoom(e.entries, config, limit)
  e.entries[config] = keptConfigEvaluation{key: key, evaluated: cached}
}

// directory is shared by this Go sidecar and the JS plugin factory
// (packages/lint/src/createTtscPlugin.ts) for cached lint configs. Evaluating a .ts/.js
// config means spawning a ttsx/node subprocess; the cache keeps every `ttsc`
// invocation after the first from re-paying it.
func (e *configEvaluations) directory(location string) string {
  cwd, err := os.Getwd()
  if err != nil {
    return ""
  }
  return configCacheDirAmong(location, cwd, e.temporaries())
}

// configCacheDirAmong selects the cache below the first qualified temporary
// candidate. When none qualifies, the installation's private directory holds
// it, the same last candidate the JS factory's selector yields.
func configCacheDirAmong(location, cwd string, candidates []string) string {
  admit := func(parent string) string {
    dir := filepath.Join(parent, "ttsc-lint-config-cache")
    entry, err := os.Lstat(dir)
    if os.IsNotExist(err) {
      return dir
    }
    // A link of any kind leads out of the private directory.
    if _, unlinked := os.Readlink(dir); err != nil || !entry.IsDir() || unlinked == nil {
      return ""
    }
    return dir
  }
  for _, candidate := range candidates {
    temporary := configloaderscratch.PrivateTempBase(location, candidate)
    // An unmarked invocation directory is not a project. One inside a project
    // is already covered by that project's markers along the temp ancestry.
    if temporary == "" || (filepath.Dir(cwd) != cwd &&
      configloaderscratch.HoldsProjectMarker(cwd) &&
      configloaderscratch.PrivateTempBase(filepath.Join(cwd, "tsconfig.json"), temporary) == "") {
      continue
    }
    return admit(temporary)
  }
  if !filepath.IsAbs(location) {
    return ""
  }
  installation := configloaderscratch.InstallationTemp(location)
  if installation == "" {
    return ""
  }
  return admit(installation)
}

// configCacheDisabled reports whether the env opt-out is set, an escape hatch
// for configs whose behavior depends on what no record holds, such as network
// responses, arbitrary file reads, or variables that native code reads.
func configCacheDisabled() bool {
  return os.Getenv("TTSC_LINT_DISABLE_CONFIG_CACHE") != ""
}

// configCacheKey derives the cache key for a config file from a version
// tag, a namespace `kind`, the file's absolute path, and its exact
// contents. Content-addressing means an edited config invalidates cleanly
// with no clock-resolution race; the absolute path keeps two projects with
// byte-identical configs distinct; `kind` separates this sidecar's
// evaluated-config namespace from the JS factory's plugin-entry namespace.
func configCacheKey(kind, absPath string, content []byte) string {
  h := sha256.New()
  h.Write([]byte(configCacheVersion))
  h.Write([]byte{0})
  h.Write([]byte(kind))
  h.Write([]byte{0})
  h.Write([]byte(absPath))
  h.Write([]byte{0})
  h.Write(content)
  return hex.EncodeToString(h.Sum(nil))
}

func loadCachedConfigEvaluation(
  proofs *configProofs,
  location string,
  eval func(string) (evaluatedConfigFile, error),
) (evaluatedConfigFile, error) {
  return loadCachedConfigEvaluationAs(proofs, "config-graph", location, eval)
}

func loadCachedConfigEvaluationForRoot(
  proofs *configProofs,
  location string,
  resolutionRoot string,
  eval func(string) (evaluatedConfigFile, error),
) (evaluatedConfigFile, error) {
  return loadCachedConfigEvaluationAs(proofs, "config-graph\x00"+filepath.Clean(resolutionRoot), location, eval)
}

// loadCachedConfigEvaluationAs answers for a config through the memory and the
// disk, in the cache namespace kind. The complete local module graph of the
// config takes part in the validation. Errors are never cached: a failed
// evaluation runs again next time. Whoever answers, the variables that the
// config asked for become inputs of the check.
func loadCachedConfigEvaluationAs(
  proofs *configProofs,
  kind string,
  location string,
  eval func(string) (evaluatedConfigFile, error),
) (evaluated evaluatedConfigFile, err error) {
  defer func() { evaluated.environment.publish() }()
  if configCacheDisabled() {
    evaluated, err := eval(location)
    evaluated.traceInvocation.record("config-cache-outcome", map[string]any{
      "location": location, "outcome": "disabled", "success": err == nil,
      "dependencies": evaluated.dependencyDigests,
    })
    return evaluated, err
  }
  content, err := readRegularFile(location)
  if err != nil {
    return evaluatedConfigFile{}, fmt.Errorf("@ttsc/lint: read config file %s: %w", location, err)
  }
  abs := location
  if resolved, absErr := filepath.Abs(location); absErr == nil {
    abs = resolved
  }
  entrySum := sha256.Sum256(content)
  entryDigest := hex.EncodeToString(entrySum[:])
  key := configCacheKey(kind, abs, content)
  return proofs.loadOnce(key, func() (evaluatedConfigFile, error) {
    return loadKeptConfigEvaluation(proofs, location, abs, kind, key, entryDigest, eval)
  })
}

// loadKeptConfigEvaluation answers with the kept evaluation of a text while its
// inputs stand, first from memory and then from the disk, and evaluates the
// config otherwise. The environment of a process does not change, so memory is
// asked about the files alone.
func loadKeptConfigEvaluation(
  proofs *configProofs,
  location, abs, kind, key, entryDigest string,
  eval func(string) (evaluatedConfigFile, error),
) (evaluatedConfigFile, error) {
  config := kind + "\x00" + abs
  kept := proofs.evaluations()
  cached, ok := kept.find(config, key)
  if ok && proofs.currentForEntry(cached.Dependencies, abs, entryDigest) {
    newLintTraceInvocation().record("config-cache-outcome", map[string]any{
      "location": location, "key": key, "outcome": "memory-hit",
      "dependencies": cached.Dependencies, "dependenciesTracked": cached.DependenciesTracked,
    })
    return evaluatedConfigFileFromCache(cached), nil
  }
  if disk, hit := kept.readDisk(abs, key); hit && proofs.currentForEntry(disk.Dependencies, abs, entryDigest) {
    kept.keep(config, key, disk)
    newLintTraceInvocation().record("config-cache-outcome", map[string]any{
      "location": location, "key": key, "outcome": "disk-hit", "value": disk.Value,
      "dependencies": disk.Dependencies, "dependenciesTracked": disk.DependenciesTracked,
    })
    return evaluatedConfigFileFromCache(disk), nil
  }

  // An evaluation can write where the config resolves its modules, so nothing
  // found before it answers for what it read.
  defer proofs.forget()
  var evaluated evaluatedConfigFile
  for attempt := 0; attempt < 3; attempt++ {
    var err error
    evaluated, err = eval(location)
    if err != nil {
      evaluated.traceInvocation.record("config-cache-outcome", map[string]any{
        "location": location, "key": key, "attempt": attempt + 1,
        "outcome": "evaluation-error", "error": err.Error(),
      })
      return evaluated, err
    }
    if len(evaluated.dependencyDigests) != 0 &&
      configDependencyDigestsAreCurrent(evaluated.dependencyDigests) {
      cached = cachedConfigEvaluation{
        Value:               evaluated.value,
        Dependencies:        append([]configDependencyFingerprint(nil), evaluated.dependencyDigests...),
        DependenciesTracked: true,
        Environment:         evaluated.environment,
      }
      kept.keep(config, key, cached)
      diskWriteAttempted := kept.writeDisk(abs, key, cached)
      evaluated.traceInvocation.record("config-cache-outcome", map[string]any{
        "location": location, "key": key, "attempt": attempt + 1,
        "outcome": "memory-published", "diskWriteAttempted": diskWriteAttempted,
        "dependencies": cached.Dependencies, "dependenciesTracked": cached.DependenciesTracked,
      })
      return evaluated, nil
    }
    evaluated.traceInvocation.record("config-cache-outcome", map[string]any{
      "location": location, "key": key, "attempt": attempt + 1,
      "outcome": "not-current", "returnedUncached": attempt == 2,
      "dependencies": evaluated.dependencyDigests, "dependenciesTracked": true,
    })
  }
  return evaluated, nil
}

// evaluatedConfigFileFromCache is the evaluation a cache record stands for.
func evaluatedConfigFileFromCache(cached cachedConfigEvaluation) evaluatedConfigFile {
  dependencies, directories, entries := configWatchInputs(cached.Dependencies)
  return evaluatedConfigFile{
    value:                 cached.Value,
    dependencies:          dependencies,
    dependencyDirectories: directories,
    dependencyEntries:     entries,
    dependencyDigests:     append([]configDependencyFingerprint(nil), cached.Dependencies...),
    environment:           cached.Environment,
  }
}

// configWatchInputs projects the dependencies a watcher observes: files, and
// directories with the names that count in them.
func configWatchInputs(
  dependencies []configDependencyFingerprint,
) (files []string, directories []string, entries map[string][]string) {
  files = make([]string, 0, len(dependencies))
  directories = make([]string, 0, len(dependencies))
  entries = map[string][]string{}
  for _, dependency := range dependencies {
    if dependency.Scope != configDependencyWatch {
      continue
    }
    if dependency.Kind != configDependencyDir {
      files = append(files, dependency.Path)
      continue
    }
    directories = append(directories, dependency.Path)
    if dependency.Entries != nil {
      entries[filepath.Clean(dependency.Path)] = slices.Sorted(maps.Keys(dependency.Entries))
    }
  }
  return files, directories, entries
}

// configDependencyRealpath returns the physical path that the record of a
// dependency holds, or nil for a missing one.
func configDependencyRealpath(location string) *string {
  return configevaluations.PhysicalPath(location)
}

func configDependencyDigest(
  dependency configDependencyFingerprint,
) (string, error) {
  if dependency.Kind == configDependencyDir {
    entries, err := os.ReadDir(dependency.Path)
    if err != nil {
      return "", err
    }
    h := sha256.New()
    for index, entry := range entries {
      kind, target := configEntryKind(
        filepath.Join(dependency.Path, entry.Name()), entry.Type(), os.Readlink,
      )
      h.Write([]byte(entry.Name()))
      h.Write([]byte{0})
      h.Write([]byte(kind))
      h.Write([]byte{0})
      h.Write([]byte(target))
      if index+1 != len(entries) {
        h.Write([]byte{0})
      }
    }
    return hex.EncodeToString(h.Sum(nil)), nil
  }
  if dependency.Kind == configDependencyEntry {
    return configEntryDigest(dependency.Path), nil
  }
  if dependency.Kind == configDependencyOptionalFile {
    observed := []byte("missing\x00")
    if body, err := readRegularFile(dependency.Path); err == nil {
      observed = append([]byte("file\x00"), body...)
    }
    digest := sha256.Sum256(observed)
    return hex.EncodeToString(digest[:]), nil
  }
  body, err := readRegularFile(dependency.Path)
  if err != nil {
    return "", err
  }
  digest := sha256.Sum256(body)
  return hex.EncodeToString(digest[:]), nil
}

// readRegularFile refuses non-regular entries (such as directories or POSIX
// FIFOs) before reading bytes so cache checks never block on special files.
func readRegularFile(location string) ([]byte, error) {
  info, err := os.Stat(location)
  if err != nil {
    return nil, err
  }
  if !info.Mode().IsRegular() {
    return nil, fmt.Errorf("%s is not a regular file", location)
  }
  return os.ReadFile(location)
}

// isLowercaseSHA256Hex reports whether value is a 64-character lowercase hex
// SHA-256 digest matching the JS configCache contract.
func isLowercaseSHA256Hex(value string) bool {
  if len(value) != sha256.Size*2 {
    return false
  }
  for index := 0; index < len(value); index++ {
    ch := value[index]
    if (ch < '0' || ch > '9') && (ch < 'a' || ch > 'f') {
      return false
    }
  }
  return true
}

// configEntryDigest observes one path's own existence and link topology.
// It must reproduce the loader script's encoding byte for byte, because the
// script writes the fingerprint and this function is what later decides the
// cached evaluation is still current.
func configEntryDigest(location string) string {
  hash := func(observed string) string {
    digest := sha256.Sum256([]byte(observed))
    return hex.EncodeToString(digest[:])
  }
  info, err := os.Lstat(location)
  if err != nil {
    return hash("missing\x00")
  }
  kind, target := configEntryKind(location, info.Mode(), os.Readlink)
  return hash(kind + "\x00" + target)
}

// unreadableLinkTarget stands for the target of a link that cannot be read, in
// the encoding the Node loader shares.
const unreadableLinkTarget = "<unreadable>"

// configEntryKind returns the kind the Node loader gives an entry of this mode,
// and the target of a link. Node calls a Windows junction a symbolic link, for
// which Go has only an irregular mode. Go never reports a link as a plain file
// or directory, so those are not asked for a target.
func configEntryKind(
  location string,
  mode os.FileMode,
  readlink func(string) (string, error),
) (kind, target string) {
  switch mode.Type() {
  case 0:
    return "file", ""
  case os.ModeDir:
    return "directory", ""
  }
  if target, err := readlink(location); err == nil {
    return "symlink", target
  }
  switch {
  case mode&os.ModeSymlink != 0:
    return "symlink", unreadableLinkTarget
  case mode.IsDir():
    return "directory", ""
  }
  return "other", ""
}

// readDisk returns the evaluation the disk cache holds for `key`, or false on
// any miss: a missing or unreadable file, content that no longer parses as a
// config object, one without the inputs of its evaluation, or one that was made
// under other values of the variables it asked for. The caller then evaluates
// again.
func (e *configEvaluations) readDisk(location, key string) (cachedConfigEvaluation, bool) {
  dir := e.directory(location)
  if dir == "" {
    return cachedConfigEvaluation{}, false
  }
  body, err := os.ReadFile(filepath.Join(dir, key+".json"))
  if err != nil {
    return cachedConfigEvaluation{}, false
  }
  var envelope struct {
    Value               json.RawMessage               `json:"value"`
    Dependencies        []configDependencyFingerprint `json:"dependencies"`
    DependenciesTracked bool                          `json:"dependenciesTracked"`
    Environment         *configEnvironment            `json:"environment"`
  }
  if err := json.Unmarshal(body, &envelope); err != nil || !envelope.DependenciesTracked || !envelope.Environment.current() {
    return cachedConfigEvaluation{}, false
  }
  value, err := decodeConfigJSON(envelope.Value)
  if err != nil || !isConfigObject(value) {
    return cachedConfigEvaluation{}, false
  }
  dependencies, ok := normalizeConfigDependencyFingerprints(envelope.Dependencies)
  if !ok {
    return cachedConfigEvaluation{}, false
  }
  return cachedConfigEvaluation{
    Value:               value,
    Dependencies:        dependencies,
    DependenciesTracked: true,
    Environment:         *envelope.Environment,
  }, true
}

// writeDisk stores `cached` under `key`. It is best-effort: a failure to create
// the directory or write the file leaves the cache cold (the next run
// re-evaluates) rather than failing the lint run. The write goes through a temp
// file + rename so a concurrent reader in a sibling `ttsc` process never
// observes a half-written entry.
func (e *configEvaluations) writeDisk(location, key string, cached cachedConfigEvaluation) bool {
  dir := e.directory(location)
  if dir == "" {
    return false
  }
  // The descriptor reads this record too and compares it with Node's names.
  cached.Dependencies = recordedDependencies(cached.Dependencies, configevaluations.PhysicalPathWitness)
  cached.Environment = cached.Environment.recorded()
  body, err := json.Marshal(cached)
  if err != nil {
    return false
  }
  if err := os.Mkdir(dir, 0o755); (err != nil && !os.IsExist(err)) || e.directory(location) != dir {
    return true
  }
  tmp, err := os.CreateTemp(dir, key+".*.tmp")
  if err != nil {
    return true
  }
  _, err = tmp.Write(body)
  if err = errors.Join(err, tmp.Close()); err == nil {
    err = os.Rename(tmp.Name(), filepath.Join(dir, key+".json"))
  }
  if err != nil {
    os.Remove(tmp.Name())
  } else {
    e.pruneDisk(dir)
  }
  return true
}

// pruneDisk removes expired cache entries (.json >= 30d) and abandoned writer
// staging files (.tmp >= 1h) from dir, matching packages/lint/src/internal/pruneConfigCache.ts.
// Only regular files whose names match this cache's 64-hex-key format are touched.
func (e *configEvaluations) pruneDisk(dir string) {
  entries, err := os.ReadDir(dir)
  if err != nil {
    return
  }
  clock := e.now
  if clock == nil {
    clock = time.Now
  }
  now := clock()
  for _, entry := range entries {
    limit, ok := configCacheEntryRetention(entry.Name())
    if !ok {
      continue
    }
    full := filepath.Join(dir, entry.Name())
    info, err := os.Lstat(full)
    if err == nil && info.Mode().IsRegular() && now.Sub(info.ModTime()) >= limit {
      _ = os.Remove(full)
    }
  }
}

// configCacheEntryRetention returns the retention duration for a filename written
// by the TS or Go config cache (`<64-hex>.json` or `<64-hex>.<writer>.tmp`).
func configCacheEntryRetention(name string) (time.Duration, bool) {
  if len(name) <= 65 || name[64] != '.' {
    return 0, false
  }
  for i := 0; i < 64; i++ {
    c := name[i]
    if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
      return 0, false
    }
  }
  rest := name[65:]
  if rest == "json" {
    return configCacheEntryAge, true
  }
  if strings.HasSuffix(rest, ".tmp") && len(rest) > len(".tmp") {
    middle := rest[:len(rest)-len(".tmp")]
    for i := 0; i < len(middle); i++ {
      c := middle[i]
      if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || c == '.' || c == '-') {
        return 0, false
      }
    }
    return configCacheStagingAge, true
  }
  return 0, false
}

// loadJSONConfigEvaluation retains the raw bytes actually decoded by this call
// beside its native identity. The BOM affects the byte witness even though JSON
// decoding strips it. Read failures never produce a complete config proof.
func loadJSONConfigEvaluation(location string) (evaluatedConfigFile, error) {
  body, physical, stable, err := readSettledFile(location, configDependencyRealpath)
  if err != nil {
    return evaluatedConfigFile{}, fmt.Errorf("@ttsc/lint: read config file %s: %w", location, err)
  }
  digest := sha256.Sum256(body)
  evaluated := evaluatedConfigFile{
    dependencies: []string{location},
    dependencyDigests: []configDependencyFingerprint{{
      Path: filepath.Clean(location), Digest: hex.EncodeToString(digest[:]),
      IdentityStable: stable, Kind: configDependencyFile, Realpath: physical, Scope: configDependencyWatch,
    }},
  }
  body = bytes.TrimPrefix(body, []byte{0xEF, 0xBB, 0xBF})
  out, err := decodeConfigJSON(body)
  if err != nil {
    return evaluated, fmt.Errorf("@ttsc/lint: parse config file %s: %w", location, err)
  }
  if !isConfigObject(out) {
    return evaluated, fmt.Errorf("@ttsc/lint: config file %s must export an ITtscLintConfig object", location)
  }
  evaluated.value = out
  return evaluated, nil
}

// runConfigLoaderCommand runs a prepared config-loader subprocess (`cmd`) and
// settles its result (settleConfigLoader). It owns the shared tail of both
// subprocess-backed loaders: discarding user stdout, streaming user stderr
// through and reading the private result file. `location` is the config file
// path for error messages; `label` is the human-readable subject (e.g. "config
// file" or "TypeScript config file") spliced into the load/parse error
// prefixes so each loader keeps its own wording.
// An observation, which is nil unless tracing is on, retains the exact bytes
// read and the actual normalized dependencies under one invocation. It never
// supplies a replacement result.
func runConfigLoaderCommand(
  observation *lintTraceInvocation,
  cmd *exec.Cmd,
  run func(*exec.Cmd) error,
  location string,
  label string,
  outputPath string,
) (evaluated evaluatedConfigFile, resultErr error) {
  // The child's stderr is human output and goes straight to this process's
  // stderr as it is written. Collecting it only to replay it afterwards is what
  // made a long evaluation print nothing at all, and what would make a loud one
  // grow this process's memory without bound.
  cmd.Stdout = io.Discard
  cmd.Stderr = os.Stderr
  var rawCapture map[string]any
  readOutcome := "not-read"
  if observation != nil {
    defer func() {
      data := map[string]any{
        "location":              location,
        "label":                 label,
        "raw":                   rawCapture,
        "readOutcome":           readOutcome,
        "normalizationAccepted": evaluated.dependencyDigests != nil,
        "dependencies":          evaluated.dependencyDigests,
        "dependenciesTracked":   resultErr == nil,
        "success":               resultErr == nil,
      }
      if resultErr != nil {
        data["error"] = resultErr.Error()
      }
      evaluated.traceInvocation = observation
      observation.record("config-loader-result", data)
    }()
  }
  var lower time.Time
  if observation != nil {
    lower = time.Now().UTC()
    observation.record("process-attempt", map[string]any{
      "pid": 0, "argv": cmd.Args, "cwd": cmd.Dir, "cwdInherited": cmd.Dir == "",
      "startLowerBound": lower.Format(time.RFC3339Nano), "owner": "lint-config-loader",
    })
  }
  err := run(cmd)
  if observation != nil {
    upper := time.Now().UTC()
    pid := 0
    if cmd.Process != nil {
      pid = cmd.Process.Pid
    }
    data := map[string]any{
      "pid": pid, "started": pid > 0, "exitObserved": cmd.ProcessState != nil,
      "argv": cmd.Args, "cwd": cmd.Dir, "cwdInherited": cmd.Dir == "",
      "startLowerBound": lower.Format(time.RFC3339Nano),
      "startUpperBound": upper.Format(time.RFC3339Nano), "owner": "lint-config-loader",
      "method": "Run", "success": err == nil,
    }
    if cmd.ProcessState != nil {
      data["exitCode"] = cmd.ProcessState.ExitCode()
      data["stateSuccess"] = cmd.ProcessState.Success()
      data["state"] = cmd.ProcessState.String()
    }
    if err != nil {
      data["error"] = err.Error()
    }
    observation.record("process-result", data)
  }
  output, readErr := os.ReadFile(outputPath)
  if observation != nil {
    readOutcome = "complete"
    if readErr != nil {
      readOutcome = "IO-failed"
    }
    rawCapture = observation.capture("loader-raw", output)
  }
  return settleConfigLoader(output, readErr, err, location, label)
}

// settleConfigLoader turns the result file of an ended loader process into its
// evaluation. failure is how the process ended, and readErr how the read did.
//
// The stack of a failed config already reached the user's stderr as it was
// written. What it could not put there is a reason a caller can act on, so that
// arrives through the file. An error comes with the inputs the loader recorded,
// since a watch waits for one of them to change (samchon/ttsc#3898). A record
// that is malformed names nothing and never hides the reason.
func settleConfigLoader(
  output []byte,
  readErr error,
  failure error,
  location string,
  label string,
) (evaluatedConfigFile, error) {
  var envelope struct {
    Dependencies []configDependencyFingerprint `json:"dependencies"`
    Environment  *configEnvironment            `json:"environment"`
    Value        json.RawMessage               `json:"value"`
  }
  decodeErr := json.Unmarshal(output, &envelope)
  inputs, recorded := normalizeConfigDependencyFingerprints(envelope.Dependencies)
  evaluated := evaluatedConfigFileFromCache(cachedConfigEvaluation{Dependencies: inputs})
  if envelope.Environment.valid() {
    evaluated.environment = *envelope.Environment
  }
  if failure != nil {
    if reason := configloader.Failure(output); reason != "" {
      return evaluated, fmt.Errorf("@ttsc/lint: load %s %s: %s", label, location, reason)
    }
    return evaluated, fmt.Errorf("@ttsc/lint: load %s %s: %w", label, location, failure)
  }
  if readErr != nil {
    return evaluated, fmt.Errorf("@ttsc/lint: read %s %s result: %w", label, location, readErr)
  }
  if decodeErr != nil {
    return evaluated, fmt.Errorf("@ttsc/lint: parse %s %s output: %w", label, location, decodeErr)
  }
  var value any
  if len(envelope.Value) != 0 {
    var err error
    if value, err = decodeConfigJSON(envelope.Value); err != nil {
      return evaluated, fmt.Errorf("@ttsc/lint: parse %s %s output: %w", label, location, err)
    }
  }
  if !isConfigObject(value) {
    return evaluated, fmt.Errorf("@ttsc/lint: config file %s must export an ITtscLintConfig object", location)
  }
  if !recorded {
    return evaluated, fmt.Errorf("@ttsc/lint: %s %s returned malformed dependency fingerprints", label, location)
  }
  if !envelope.Environment.valid() {
    return evaluated, fmt.Errorf("@ttsc/lint: %s %s returned a malformed environment record", label, location)
  }
  evaluated.value = value
  return evaluated, nil
}

// normalizeConfigDependencyFingerprints accepts the inputs an evaluation or a
// stored record names, each once and in the order of their paths. Their
// physical paths get the names that the host's own lookups give. It refuses the
// whole list when one input is malformed or contradicts another.
func normalizeConfigDependencyFingerprints(
  input []configDependencyFingerprint,
) ([]configDependencyFingerprint, bool) {
  if len(input) == 0 {
    return nil, false
  }
  seen := make(map[string]configDependencyFingerprint, len(input))
  normalized := make([]configDependencyFingerprint, 0, len(input))
  for _, dependency := range input {
    if !filepath.IsAbs(dependency.Path) ||
      (dependency.Realpath != nil && !filepath.IsAbs(*dependency.Realpath)) ||
      (dependency.Digest != "" && !isLowercaseSHA256Hex(dependency.Digest)) ||
      (dependency.Kind != configDependencyFile &&
        dependency.Kind != configDependencyDir &&
        dependency.Kind != configDependencyEntry &&
        dependency.Kind != configDependencyOptionalFile) ||
      (dependency.Scope != configDependencyCache &&
        dependency.Scope != configDependencyWatch) {
      return nil, false
    }
    if !validConfigDependencyEntries(dependency) {
      return nil, false
    }
    absolute := filepath.Clean(dependency.Path)
    key := dependency.Kind + "\x00" + absolute
    if previous, exists := seen[key]; exists {
      if previous.Digest != dependency.Digest ||
        previous.IdentityStable != dependency.IdentityStable ||
        !sameConfigDependencyRealpath(previous.Realpath, dependency.Realpath) ||
        !maps.Equal(previous.Entries, dependency.Entries) ||
        previous.Scope != dependency.Scope {
        return nil, false
      }
      continue
    }
    fingerprint := configDependencyFingerprint{
      Path:           absolute,
      Digest:         dependency.Digest,
      IdentityStable: dependency.IdentityStable,
      Kind:           dependency.Kind,
      Realpath:       cloneConfigDependencyRealpath(dependency.Realpath),
      Scope:          dependency.Scope,
      Entries:        maps.Clone(dependency.Entries),
    }
    seen[key] = fingerprint
    normalized = append(normalized, fingerprint)
  }
  for index := range normalized {
    normalized[index].Realpath = hostRealpath(normalized[index].Path, normalized[index].Realpath, configDependencyRealpath, configevaluations.PhysicalPathWitness)
  }
  sort.Slice(normalized, func(left, right int) bool {
    if normalized[left].Path != normalized[right].Path {
      return normalized[left].Path < normalized[right].Path
    }
    if normalized[left].Kind != normalized[right].Kind {
      return normalized[left].Kind < normalized[right].Kind
    }
    return normalized[left].Scope < normalized[right].Scope
  })
  return normalized, true
}

// validConfigDependencyEntries admits single names of one directory with
// complete lowercase hex SHA-256 digests; a path among them would observe
// another directory.
func validConfigDependencyEntries(dependency configDependencyFingerprint) bool {
  if dependency.Entries == nil {
    return true
  }
  if dependency.Kind != configDependencyDir {
    return false
  }
  for name, digest := range dependency.Entries {
    if name == "" || name == "." || name == ".." ||
      name != filepath.Base(name) || !isLowercaseSHA256Hex(digest) {
      return false
    }
  }
  return true
}

func cloneConfigDependencyRealpath(value *string) *string {
  if value == nil {
    return nil
  }
  cloned := filepath.Clean(*value)
  return &cloned
}

func sameConfigDependencyRealpath(left, right *string) bool {
  if left == nil || right == nil {
    return left == nil && right == nil
  }
  return filepath.Clean(*left) == filepath.Clean(*right)
}

// scriptConfigTempBase selects the parent of a script config's private result
// directory. A system temporary directory outside the config and resolution
// roots comes first, then the platform's own. A project marker above every such
// directory, such as a package.json in the account's home directory or a
// project at the volume root, leaves the installation's private directory
// (configloaderscratch.InstallationTemp) as the owner. An empty result
// authorizes no write.
func scriptConfigTempBase(location, resolutionRoot, systemTemp string) string {
  for _, candidate := range []string{systemTemp, configloaderscratch.PlatformTempDir()} {
    base := configloaderscratch.PrivateTempBase(location, candidate)
    if resolutionRoot != "" && base != "" {
      base = configloaderscratch.PrivateTempBase(filepath.Join(resolutionRoot, "tsconfig.json"), base)
    }
    if base != "" {
      return base
    }
  }
  if !filepath.IsAbs(location) {
    return ""
  }
  return configloaderscratch.InstallationTemp(location)
}

// loadScriptConfigEvaluationWithin evaluates a .js/.cjs/.mjs config in plain
// Node, which reads the loader program from stdin and answers through a private
// result file, so user output cannot corrupt the protocol. run executes the
// finished command.
func loadScriptConfigEvaluationWithin(
  location string,
  resolutionRoot string,
  run func(*exec.Cmd) error,
) (evaluatedConfigFile, error) {
  base := scriptConfigTempBase(location, resolutionRoot, os.TempDir())
  if base == "" {
    return evaluatedConfigFile{}, fmt.Errorf("@ttsc/lint: no private temporary directory for script config %s", location)
  }
  tempDir, err := configloaderscratch.CreateOwnedTempDir(base, "ttsc-lint-script-config-")
  if err != nil {
    return evaluatedConfigFile{}, fmt.Errorf("@ttsc/lint: create script config result directory: %w", err)
  }
  defer os.RemoveAll(tempDir)
  outputPath := filepath.Join(tempDir, "result.json")
  ctx, cancel := context.WithCancel(context.Background())
  defer cancel()
  cmd := exec.CommandContext(
    ctx,
    childprocess.NodeBinary(),
    "--input-type=commonjs",
    "-",
    location,
    outputPath,
    resolutionRoot,
  )
  // Windows limits the whole process command line to roughly 32 KiB. The
  // dependency-tracking loader is intentionally larger than that, so keep only
  // an explicit CommonJS stdin program and remove Node's stdin sentinel before
  // the loader runs. This preserves the historical process.argv layout seen by
  // both the loader and the imported user config without using string eval.
  cmd.Stdin = strings.NewReader(scriptConfigLoaderSource())
  return runConfigLoaderCommand(newLintTraceInvocation(), cmd, run, location, "config file", outputPath)
}

// loadTypeScriptConfigEvaluationWithin evaluates a .ts/.cts/.mts config through
// ttsx, from an ephemeral loader and tsconfig beside a link to the nearest
// node_modules. run executes the finished command; everything the evaluation
// depends on is in that command and the files it names.
func loadTypeScriptConfigEvaluationWithin(
  location string,
  resolutionRoot string,
  run func(*exec.Cmd) error,
) (evaluatedConfigFile, error) {
  tempDir, err := configloaderscratch.CreateLoaderTempDir(location, os.TempDir(), os.Getenv("TTSC_NATIVE_PLUGIN_RECORD_ROOT"), "ttsc-lint-config-")
  if err != nil {
    return evaluatedConfigFile{}, fmt.Errorf("@ttsc/lint: create config loader tempdir: %w", err)
  }
  tempDir = pathidentity.Real(tempDir)
  defer os.RemoveAll(tempDir)

  if err := configloader.LinkModules(tempDir, filepath.Dir(location)); err != nil {
    return evaluatedConfigFile{}, fmt.Errorf("@ttsc/lint: %w", err)
  }

  loader := filepath.Join(tempDir, "loader.mts")
  outputPath := filepath.Join(tempDir, "result.json")
  tsconfig := filepath.Join(tempDir, "tsconfig.json")
  // A string always has a JSON form.
  importLiteral, _ := json.Marshal(fileURL(location))
  outputLiteral, _ := json.Marshal(outputPath)
  resolutionRootLiteral, _ := json.Marshal(filepath.Clean(resolutionRoot))
  if err := os.WriteFile(
    loader,
    []byte(typeScriptConfigLoaderSource(
      string(importLiteral),
      string(outputLiteral),
      string(resolutionRootLiteral),
    )),
    0o644,
  ); err != nil {
    return evaluatedConfigFile{}, fmt.Errorf("@ttsc/lint: write config loader: %w", err)
  }
  if err := os.WriteFile(tsconfig, []byte(configloader.Project(loader, location, tempDir, configloader.LenientChecks())), 0o644); err != nil {
    return evaluatedConfigFile{}, fmt.Errorf("@ttsc/lint: write config loader tsconfig: %w", err)
  }

  args := []string{
    "--project", tsconfig,
    "--cwd", tempDir,
    "--cache-dir", filepath.Join(tempDir, "cache"),
    // The loader only checks and runs the user's `*.config.ts`. The
    // transform and check plugins of the host project (`@nestia/core`,
    // `typia`, …) have no part in it, and one that demands `strict` in the
    // project it sees would refuse the loader's own lenient tsconfig.
    "--no-plugins",
  }
  anchors := configloader.Anchors(location, resolutionRoot)
  if tsgo := configloader.Compiler(anchors); tsgo != "" {
    args = append(args, "--binary", tsgo)
  }
  args = append(args, loader)

  ctx, cancel := context.WithCancel(context.Background())
  defer cancel()
  cmd := configloader.Command(ctx, anchors, args...)
  cmd.Env = configloader.Environment(location)
  evaluated, err := runConfigLoaderCommand(newLintTraceInvocation(), cmd, run, location, "TypeScript config file", outputPath)
  if err != nil && evaluated.dependencyDigests == nil {
    sources := evaluatedConfigFileFromCache(cachedConfigEvaluation{Dependencies: typedConfigSources(loader, tsconfig)})
    sources.environment = evaluated.environment
    sources.traceInvocation = evaluated.traceInvocation
    evaluated = sources
  }
  return evaluated, err
}

// typedConfigSources names the files that the project of loader compiles, for a
// typed config that failed without a record.
//
// ttsx starts no loader while one of them has a syntax error, and a watch has to
// know that file (samchon/ttsc#3898). The evaluation did not read them, so each
// is watched by its path and proves nothing. Installed packages and declarations
// are left out, as they are no part of the watched graph of a config that runs.
func typedConfigSources(loader, tsconfig string) []configDependencyFingerprint {
  prog, _, err := loadProgram(filepath.Dir(loader), tsconfig, loadProgramOptions{forceNoEmit: true, tsgoArgs: []string{}})
  if err != nil || prog == nil {
    return nil
  }
  defer prog.close()
  var sources []configDependencyFingerprint
  for _, file := range prog.tsProgram.SourceFiles() {
    source := filepath.FromSlash(string(file.FileName()))
    if file.IsDeclarationFile || source == loader || hasNodeModulesDirectory(source, true) {
      continue
    }
    sources = append(sources, configDependencyFingerprint{
      Path:  source,
      Kind:  configDependencyFile,
      Scope: configDependencyWatch,
    })
  }
  slices.SortFunc(sources, func(left, right configDependencyFingerprint) int {
    return strings.Compare(left.Path, right.Path)
  })
  return sources
}

// isConfigObject reports whether `value` is a top-level config object. A lint
// config file always exports a single `ITtscLintConfig` object; arrays and
// scalars are rejected so users get a clear error instead of an opaque parse
// failure downstream.
func isConfigObject(value any) bool {
  _, ok := value.(map[string]any)
  return ok
}

// fileURL returns the file URL Node gives a path of this platform.
func fileURL(location string) string {
  return fileURLOn(filepath.ToSlash(filepath.VolumeName(location)), filepath.ToSlash(location))
}

// fileURLOn is fileURL of a path with forward slashes that begins with its
// volume, which is empty on a platform without volumes.
func fileURLOn(volumePath, pathname string) string {
  if volumePath != "" {
    rest := strings.TrimPrefix(pathname[len(volumePath):], "/")
    if unc, ok := strings.CutPrefix(volumePath, "//?/UNC"); ok {
      // Go 1.26 reports `\\?\UNC` as the volume and Go 1.27 reports
      // `\\?\UNC\server\share`; the server and share follow the prefix either way.
      return uncFileURL(strings.TrimPrefix(unc+"/"+rest, "/"))
    }
    if strings.HasPrefix(volumePath, "//?/") {
      pathname = "/" + strings.TrimPrefix(volumePath, "//?/")
      if rest != "" {
        pathname += "/" + rest
      }
      return (&url.URL{Scheme: "file", Path: pathname}).String()
    }
    if strings.HasPrefix(volumePath, "//") {
      return uncFileURL(strings.TrimPrefix(volumePath, "//") + "/" + rest)
    }
  }
  if volumePath != "" && !strings.HasPrefix(pathname, "/") {
    pathname = "/" + pathname
  }
  return (&url.URL{Scheme: "file", Path: pathname}).String()
}

func uncFileURL(pathname string) string {
  server, remainder, ok := strings.Cut(pathname, "/")
  if !ok || server == "" {
    return (&url.URL{Scheme: "file", Path: "/" + strings.TrimPrefix(pathname, "/")}).String()
  }
  share, tail, _ := strings.Cut(remainder, "/")
  if share == "" {
    return (&url.URL{Scheme: "file", Path: "/" + strings.TrimPrefix(pathname, "/")}).String()
  }
  urlPath := "/" + share
  if tail != "" {
    urlPath += "/" + tail
  }
  return (&url.URL{Scheme: "file", Host: server, Path: urlPath}).String()
}
