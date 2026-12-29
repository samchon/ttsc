package linthost

import (
  "errors"
  "fmt"
  "io"
  "net/url"
  "os"
  slashpath "path"
  "path/filepath"
  "slices"
  "sort"
  "strings"

  "github.com/microsoft/typescript-go/shim/vfs/cachedvfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// ProjectInputSnapshot is the normalized filesystem dependency publication
// shared by the CLI launcher and ttscserver. A linked dependency keeps both
// its declared path for retargeting and its physical path for content edits.
//
// @evidence contracts/common.md#principled-implementation Root, exact files, glob populations and reload topology preserve separate dependency and execution-selection channels even when inputs are missing.
// @evidence contracts/common.md#clear-and-simple-design One snapshot groups normalized dependency declarations without including a TypeScript Program or watcher implementation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The snapshot describes configured topology rather than inferring dependencies only from successful reads.
// @evidence contracts/common.md#meaningful-documentation Native members identify physical-root spelling, exact and glob dependencies and reload effects; member gaps and tags follow documentation guidance.
// @evidence contracts/portability.md#os-neutral-implementation Root and dependency patterns carry native filesystem identity with forward-slash protocol spelling, not remote URLs or a universal case-folded identity. Producers normalize exact paths and nonwildcard glob prefixes through physical-path helpers while preserving missing suffixes and case-distinct spellings; each consumer resolves actual aliases/case policy and owns watching/reload behavior. The DTO introduces no process executable or argument representation.
// @evidenceExclude contracts/performance.md#efficient-algorithms ProjectInputSnapshot is a declaration of data shape and chooses no algorithm or processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work ProjectInputSnapshot is a declaration of data shape and coordinates no computation that could be shared.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources ProjectInputSnapshot is a declaration of data shape; the code that holds its values owns their lifetime.
type ProjectInputSnapshot struct {
  // Root is the normalized physical dependency root with forward-slash spelling.
  Root string `json:"root"`

  // Files contains exact dependencies, including missing paths and argument-directory identity.
  Files []string `json:"files"`

  // Globs contains changing dependency populations, including empty matches.
  Globs []string `json:"globs"`

  // ReloadFiles also trigger reconsideration of execution selection.
  ReloadFiles []string `json:"reloadFiles,omitempty"`

  // ReloadDirectories observe changes that can introduce a nearer config.
  ReloadDirectories []string `json:"reloadDirectories,omitempty"`

  // ReloadDirectoryEntries names the immediate entries that count in a reload
  // directory, keyed by its spelling in ReloadDirectories. Every entry counts
  // in a directory it omits.
  ReloadDirectoryEntries map[string][]string `json:"reloadDirectoryEntries,omitempty"`
}

// RunProjectInputs prints the enabled ProjectRule dependency snapshot without
// loading a TypeScript Program. Invalid rule settings still fail the command.
// A separate recovery record lets watch observe repairs outside the Program.
//
// @evidence contracts/common.md#principled-implementation Resolved rule settings and physical identity determine normalized exact-file and glob declarations before Program loading; publisher and normalization failures are aggregated rather than reporting partial topology as complete.
// @evidence contracts/common.md#clear-and-simple-design CLI parsing and JSON output reuse one dependency collector, with per-input normalization and duplicate sorting owned by helpers.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Dependencies survive missing files and empty populations instead of being restricted to successful Check reads; unsupported remote URLs produce explicit errors.
// @evidence contracts/common.md#meaningful-documentation Native prose states pre-Program publication and snapshot members explain reload topology; paragraphs, member gaps and tags follow documentation guidance.
// @evidence contracts/portability.md#os-neutral-implementation RunProjectInputs obtains native project/config identity through shared parsing/acquisition. Rule dependencies and nonwildcard glob prefixes resolve physical ancestors while missing suffixes remain declared; compiler argument paths retain their consumed locators so link retargets remain observable. HTTP(S) URLs are rejected. Published strings use forward slashes and preserve case-distinct spellings instead of inferring directory case policy from OS names. Watchers and matching consumers own actual capability/alias decisions.
// @evidence contracts/performance.md#efficient-algorithms The command parses options and loads config without building a Program, then scans configured project publishers and collects their input records under protected calls. Per-input native normalization/physical resolution and option/record copies add byte/filesystem work; four dependency populations are deduplicated and sorted, costing name hashing/comparison bytes as well as record visits. Provider work and JSON payload size remain additional dimensions. Globs are declared patterns, not expanded match populations here; no fixed complete-command bound is claimed.
// @evidence contracts/performance.md#reuse-equivalent-work acquireRules shares a dependency-validated resolver memo when installed by the resident host and delegates executable evaluation cache premises otherwise. Project-input providers receive current resolved policy each query; this entry adds no independent topology-response cache or Program cache. Equivalent caller reuse must include rule/config/declared-input validity, not only matching project-root spelling.
// @evidence contracts/performance.md#bound-retention-and-release-resources Input contexts/options, copied declaration records, deduplication maps, normalized arrays and JSON buffers are temporary for the query; the published snapshot transfers plain path/pattern data rather than a Program/watcher lease. Provider-owned data and config/resident memo state have separate lifetimes. The operation creates no watcher or child task directly, but delegated evaluation owns its resources; no dependency/byte cap, cache eviction or caller deadline is introduced.
func RunProjectInputs(args []string) int {
  return runProjectInputsWithIO(args, os.Stdout, os.Stderr)
}

func runProjectInputsWithIO(args []string, stdout, stderr io.Writer) int {
  opts, ok := parseLSPCommandOptionsWithIO("project-inputs", args, stderr)
  if !ok {
    return 2
  }
  snapshot, code := computeProjectInputs(opts)
  if code != 0 {
    if len(snapshot.ReloadFiles) != 0 || len(snapshot.ReloadDirectories) != 0 {
      writeJSONWithIO(stdout, stderr, map[string]ProjectInputSnapshot{"recovery": snapshot})
    }
    return code
  }
  return writeJSONWithIO(stdout, stderr, snapshot)
}

// computeProjectInputs builds the dependency snapshot for one project. Split
// from RunProjectInputs so the resident daemon can answer the same verb without
// a process per question, the same split hints and graph-nodes take.
func computeProjectInputs(opts *lspCommandOptions) (ProjectInputSnapshot, int) {
  stderr := opts.stderrWriter()
  resolver, err := acquireRules(opts.resident.rules, opts.pluginsJSON, opts.cwd, opts.tsconfig)
  identity := normalizeProjectIdentity(
    opts.projectIdentity,
    opts.cwd,
    opts.tsconfig,
  )
  if err != nil {
    fmt.Fprintln(stderr, err)
    var failed *configLoadError
    if errors.As(err, &failed) {
      if root := projectInputRoot(identity); root != "" {
        return configInputs(failed.inputs, root).recovery(), 2
      }
    }
    return ProjectInputSnapshot{}, 2
  }
  snapshot, err := collectProjectInputs(resolver, identity)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return snapshot, 2
  }
  arguments, err := prepareCompilerArguments(opts.cwd, cachedvfs.From(osvfs.FS()), nil, "")
  if err != nil {
    fmt.Fprintln(stderr, err)
    return ProjectInputSnapshot{}, 2
  }
  // Argument observations precede graph-nodes. Even a currently missing or
  // malformed response file remains a reload input so repair can republish.
  for _, input := range arguments.inputs {
    // The consumed locator can retarget independently of its current physical
    // target. Retain that edge while Root remains the physical project owner.
    normalized := filepath.ToSlash(filepath.Clean(input))
    snapshot.Files = append(snapshot.Files, normalized)
    snapshot.ReloadFiles = append(snapshot.ReloadFiles, normalized)
  }
  snapshot.Files = uniqueProjectInputPatterns(snapshot.Files)
  snapshot.ReloadFiles = uniqueProjectInputPatterns(snapshot.ReloadFiles)
  return snapshot, 0
}

// projectInputRoot is the physical directory relative inputs start from.
func projectInputRoot(identity publicrule.ProjectIdentity) string {
  for _, root := range []string{
    identity.PhysicalProjectRoot,
    identity.LogicalProjectRoot,
    identity.InvocationCwd,
  } {
    if root != "" {
      return pathidentity.Location(root)
    }
  }
  return ""
}

// configInputs reads only path declarations, even when resolution stopped
// before a usable set of rules existed.
func configInputs(resolver RuleResolver, root string) ProjectInputSnapshot {
  snapshot := ProjectInputSnapshot{Root: filepath.ToSlash(root)}
  if source, ok := resolver.(interface{ ConfigPaths() []string }); ok {
    for _, location := range source.ConfigPaths() {
      snapshot.ReloadFiles = appendProjectInputPaths(snapshot.ReloadFiles, location, false)
    }
    // Older readers look for configs in Files. CLI watch additionally
    // uses ReloadFiles to reconsider execution selection.
    snapshot.Files = slices.Clone(snapshot.ReloadFiles)
  }
  directoryEntries := map[string][]string{}
  if source, ok := resolver.(interface{ ConfigDirectories() []string }); ok {
    narrowed := map[string][]string{}
    if source, ok := resolver.(interface {
      ConfigDirectoryEntries() map[string][]string
    }); ok {
      narrowed = source.ConfigDirectoryEntries()
    }
    whole := map[string]bool{}
    for _, location := range source.ConfigDirectories() {
      names, ok := narrowed[location]
      // A target unites the names needed through every spelling. A link
      // retains its own selection in case its next target is different.
      start := len(snapshot.ReloadDirectories)
      snapshot.ReloadDirectories = appendProjectInputPaths(snapshot.ReloadDirectories, location, false)
      for _, path := range snapshot.ReloadDirectories[start:] {
        if !ok || whole[path] {
          whole[path] = true
          delete(directoryEntries, path)
          continue
        }
        directoryEntries[path] = append(directoryEntries[path], names...)
      }
    }
  }
  snapshot.ReloadDirectories = uniqueProjectInputPatterns(
    snapshot.ReloadDirectories,
  )
  snapshot.ReloadDirectoryEntries = reloadDirectoryEntries(
    snapshot.ReloadDirectories,
    directoryEntries,
  )
  return snapshot
}

// Only configuration files and discovery directories are known to be
// complete enough for repair. Discard every partial publisher declaration.
func (snapshot ProjectInputSnapshot) recovery() ProjectInputSnapshot {
  snapshot.ReloadFiles = uniqueProjectInputPatterns(snapshot.ReloadFiles)
  snapshot.Files = slices.Clone(snapshot.ReloadFiles)
  snapshot.Globs = []string{}
  return snapshot
}

func collectProjectInputs(
  resolver RuleResolver,
  identity publicrule.ProjectIdentity,
) (ProjectInputSnapshot, error) {
  root := projectInputRoot(identity)
  if root == "" {
    return ProjectInputSnapshot{}, errors.New("@ttsc/lint: project inputs require a project root")
  }
  snapshot := configInputs(resolver, root)
  engine := NewEngineWithResolver(resolver)
  if err := engine.ConfigError(); err != nil {
    return snapshot.recovery(), err
  }
  var joined error
  for _, name := range engine.registry.projectNames() {
    setting := engine.projectSettings[name]
    if !setting.Declared || setting.Severity == SeverityOff {
      continue
    }
    adapter := engine.registry.projects[name]
    publisher, ok := adapter.inner.(publicrule.ProjectInputRule)
    if !ok {
      continue
    }
    inputs, err := callProjectInputs(
      publisher,
      publicrule.NewProjectInputContext(
        identity,
        publicrule.Severity(setting.Severity),
        setting.Options,
      ),
    )
    if err != nil {
      joined = errors.Join(joined, fmt.Errorf("project rule %q inputs: %w", name, err))
      continue
    }
    for _, input := range inputs {
      pattern, err := projectInputPattern(root, input)
      if err != nil {
        joined = errors.Join(joined, fmt.Errorf("project rule %q input: %w", name, err))
        continue
      }
      switch input.Kind {
      case publicrule.ProjectInputFile:
        snapshot.Files = appendProjectInputPaths(snapshot.Files, pattern, false)
      case publicrule.ProjectInputGlob:
        snapshot.Globs = appendProjectInputPaths(snapshot.Globs, pattern, true)
      }
    }
  }
  if joined != nil {
    return snapshot.recovery(), joined
  }
  snapshot.Files = uniqueProjectInputPatterns(snapshot.Files)
  snapshot.Globs = uniqueProjectInputPatterns(snapshot.Globs)
  snapshot.ReloadFiles = uniqueProjectInputPatterns(snapshot.ReloadFiles)
  return snapshot, nil
}

// reloadDirectoryEntries keeps the names of the published directories. Dropping
// a spelling could drop names that count, so then every entry counts again.
func reloadDirectoryEntries(
  directories []string,
  entries map[string][]string,
) map[string][]string {
  published := make(map[string][]string, len(entries))
  for _, directory := range directories {
    if names, ok := entries[directory]; ok {
      names = append([]string(nil), names...)
      sort.Strings(names)
      published[directory] = slices.Compact(names)
    }
  }
  if len(published) != len(entries) || len(published) == 0 {
    return nil
  }
  return published
}

func callProjectInputs(
  publisher publicrule.ProjectInputRule,
  context *publicrule.ProjectInputContext,
) (inputs []publicrule.ProjectInput, err error) {
  defer func() {
    if recovered := recover(); recovered != nil {
      err = fmt.Errorf("panicked while declaring inputs: %v", recovered)
    }
  }()
  return append([]publicrule.ProjectInput(nil), publisher.ProjectInputs(context)...), nil
}

func projectInputPattern(root string, input publicrule.ProjectInput) (string, error) {
  if input.Kind != publicrule.ProjectInputFile && input.Kind != publicrule.ProjectInputGlob {
    return "", fmt.Errorf("kind %q is not file or glob", input.Kind)
  }
  pattern := strings.TrimSpace(input.Pattern)
  if pattern == "" {
    return "", errors.New("pattern must not be empty")
  }
  if parsed, err := url.Parse(pattern); err == nil &&
    (strings.EqualFold(parsed.Scheme, "http") || strings.EqualFold(parsed.Scheme, "https")) {
    return "", fmt.Errorf("remote URL %q is not a filesystem dependency", pattern)
  }
  pattern = filepath.FromSlash(pattern)
  if !filepath.IsAbs(pattern) {
    pattern = filepath.Join(root, pattern)
  }
  return filepath.Clean(pattern), nil
}

// Pending graph nodes are indexed by physical source. Watches additionally
// depend on each path the rule or configuration selected (#3465).
func normalizeProjectInput(root string, input publicrule.ProjectInput) (string, error) {
  pattern, err := projectInputPattern(root, input)
  if err != nil {
    return "", err
  }
  return physicalProjectInput(pattern, input.Kind == publicrule.ProjectInputGlob), nil
}

func physicalProjectInput(pattern string, glob bool) string {
  if glob {
    return filepath.ToSlash(realProjectGlob(pattern))
  }
  return filepath.ToSlash(pathidentity.Location(pattern))
}

func appendProjectInputPaths(paths []string, pattern string, glob bool) []string {
  declared := filepath.ToSlash(filepath.Clean(pattern))
  physical := physicalProjectInput(pattern, glob)
  paths = append(paths, declared)
  if declared != physical {
    paths = append(paths, physical)
  }
  return paths
}

func realProjectGlob(pattern string) string {
  clean := filepath.Clean(pattern)
  volume := filepath.VolumeName(clean)
  remainder := strings.TrimPrefix(clean, volume)
  segments := strings.FieldsFunc(remainder, func(r rune) bool {
    return r == filepath.Separator
  })
  prefixCount := 0
  for prefixCount < len(segments) && !strings.ContainsAny(segments[prefixCount], "*?") {
    prefixCount++
  }
  prefix := volume + string(filepath.Separator)
  if prefixCount > 0 {
    prefix = filepath.Join(prefix, filepath.Join(segments[:prefixCount]...))
  }
  resolved := pathidentity.Location(prefix)
  if prefixCount == len(segments) {
    return resolved
  }
  return filepath.Join(resolved, filepath.Join(segments[prefixCount:]...))
}

func uniqueProjectInputPatterns(patterns []string) []string {
  return uniqueProjectInputPatternsForFilesystem(
    patterns,
    usesWindowsPathSyntax(),
  )
}

func uniqueProjectInputPatternsForFilesystem(
  patterns []string,
  windowsPaths bool,
) []string {
  seen := map[string]string{}
  for _, pattern := range patterns {
    normalized := normalizeProjectInputPattern(pattern, windowsPaths)
    // The producer cannot decide Windows identity globally: a directory can
    // opt into case-sensitive lookup. Preserve every normalized spelling and
    // let each consumer resolve aliases against that directory's semantics.
    seen[normalized] = normalized
  }
  out := make([]string, 0, len(seen))
  for _, pattern := range seen {
    out = append(out, pattern)
  }
  sort.Strings(out)
  return out
}

func normalizeProjectInputPattern(
  pattern string,
  windowsPaths bool,
) string {
  if !windowsPaths {
    return filepath.ToSlash(filepath.Clean(filepath.FromSlash(pattern)))
  }
  // `path.Clean` knows no Windows volume: it reads `D:` as an ordinary segment,
  // so the drive root `D:/` loses its separator and becomes the drive-relative
  // `D:`, a `..` can climb out of the volume, and a UNC share collapses into a
  // local rooted path. Only the remainder after the volume is cleaned, matching
  // what filepath.Clean does on a Windows host while staying a string operation
  // the producer can apply under either platform's rules.
  slashed := strings.ReplaceAll(pattern, "\\", "/")
  volume := windowsProjectInputVolume(slashed)
  if volume == "" {
    normalized := slashpath.Clean(slashed)
    // An incomplete UNC prefix keeps its double slash rather than turning
    // into a rooted path on the current volume.
    if strings.HasPrefix(slashed, "//") && !strings.HasPrefix(normalized, "//") {
      normalized = "/" + normalized
    }
    return normalized
  }
  remainder := slashed[len(volume):]
  if remainder == "" {
    return volume
  }
  return volume + slashpath.Clean(remainder)
}

// windowsProjectInputVolume returns the leading volume of a slash-spelled
// Windows path, mirroring filepath.VolumeName on a Windows host: a drive
// (`C:`), a UNC share (`//server/share`), the extended drive and UNC forms
// (`//?/C:`, `//?/UNC/server/share`), or a device namespace (`//./pipe`).
// A path without one, including an incomplete UNC prefix, returns "".
func windowsProjectInputVolume(location string) string {
  if len(location) >= 2 && location[1] == ':' && isWindowsDriveLetter(location[0]) {
    return location[:2]
  }
  if !strings.HasPrefix(location, "//") {
    return ""
  }
  if len(location) >= 4 && (location[2] == '?' || location[2] == '.') &&
    location[3] == '/' {
    rest := location[4:]
    if len(rest) >= 2 && rest[1] == ':' && isWindowsDriveLetter(rest[0]) {
      return location[:6]
    }
    if len(rest) >= 4 && strings.EqualFold(rest[:3], "unc") && rest[3] == '/' {
      if share := uncProjectInputShareLength(rest[4:]); share > 0 {
        return location[:8+share]
      }
      return ""
    }
    segment := strings.IndexByte(rest, '/')
    if segment < 0 {
      return location
    }
    return location[:4+segment]
  }
  if share := uncProjectInputShareLength(location[2:]); share > 0 {
    return location[:2+share]
  }
  return ""
}

// uncProjectInputShareLength measures the `server/share` prefix of a UNC path
// after its leading slashes, or returns 0 when either segment is missing.
func uncProjectInputShareLength(location string) int {
  server := strings.IndexByte(location, '/')
  if server <= 0 || server+1 >= len(location) || location[server+1] == '/' {
    return 0
  }
  share := strings.IndexByte(location[server+1:], '/')
  if share < 0 {
    return len(location)
  }
  return server + 1 + share
}

func isWindowsDriveLetter(char byte) bool {
  return ('a' <= char && char <= 'z') || ('A' <= char && char <= 'Z')
}

func usesWindowsPathSyntax() bool {
  return filepath.Separator == '\\'
}
