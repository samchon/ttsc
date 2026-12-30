//go:build !js || !wasm

package linthost

import (
  "bytes"
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "fmt"
  "os"
  "os/exec"
  "path/filepath"
  "runtime"
  "slices"
  "sort"
  "strings"

  "go.yaml.in/yaml/v3"

  "github.com/samchon/ttsc/packages/ttsc/driver/childprocess"
  "github.com/samchon/ttsc/packages/ttsc/driver/configloader"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// workspaceProjects maps imported physical source directories to owning
// workspace project configs. Sibling workspace packages run in-process on the
// consumer's single Program using each sibling's own @ttsc/lint plugin config;
// only a sibling requiring a Go contributor not compiled into this binary is
// recorded in delegated for launcher-level fallback.
type workspaceProjects struct {
  root           string
  configDir      string
  inputs         *consultedWorkspaceInputs
  consumerConfig string
  *pnpmMembership
  byDirectory map[string]string
  delegated   map[string]struct{}
  modules     map[string]*workspaceModules
  // unread has the first file of each folder that the system refused, and taken
  // counts those that takeUnread has given out.
  unread []unreadWorkspaceFile
  taken  int
}

// discoverWorkspaceProjects looks for ownership beside the physical config.
// A config reached through a workspace alias retains that workspace when its
// patterns list the external target. An unlisted alias has no such authority.
func discoverWorkspaceProjects(config string, inputs *consultedWorkspaceInputs, cache *pnpmDiscovery) (*workspaceProjects, error) {
  logicalDir := filepath.Dir(config)
  configDir := pathidentity.Location(logicalDir)
  if logicalDir != configDir {
    root, manifest, err := findWorkspaceManifest(logicalDir, inputs)
    if err != nil {
      return nil, err
    }
    if root != "" && !workspaceContainsFile(root, configDir) {
      projects, err := loadWorkspaceProjects(config, configDir, root, manifest, inputs, cache)
      if err != nil {
        return nil, err
      }
      if projects != nil && len(projects.members[configDir]) != 0 {
        projects.consumerConfig = projects.owner(configDir)
        if projects.consumerConfig != "" {
          projects.configDir = filepath.Dir(projects.consumerConfig)
        }
        return projects, nil
      }
    }
  }
  root, manifest, err := findWorkspaceManifest(configDir, inputs)
  if err != nil {
    return nil, err
  }
  if root == "" {
    return &workspaceProjects{}, nil
  }
  projects, err := loadWorkspaceProjects(config, configDir, root, manifest, inputs, cache)
  if projects != nil {
    projects.consumerConfig = projects.owner(configDir)
  }
  return projects, err
}

// findWorkspaceManifest returns the root and the manifest of the nearest
// workspace, or no root without one. A manifest that cannot be read is an error:
// without the packages it lists, the sources of another project would be linted
// with the rules of this one.
func findWorkspaceManifest(dir string, inputs *consultedWorkspaceInputs) (string, []byte, error) {
  for ; ; dir = filepath.Dir(dir) {
    path := filepath.Join(dir, "pnpm-workspace.yaml")
    manifest, err := inputs.ReadFile(path)
    if err == nil {
      return pathidentity.Location(dir), manifest, nil
    }
    if !absentInput(err) {
      return "", nil, fmt.Errorf("@ttsc/lint: read %s: %w", path, err)
    }
    if dir == filepath.Dir(dir) {
      return "", nil, nil
    }
  }
}

func loadWorkspaceProjects(config, configDir, root string, manifest []byte, inputs *consultedWorkspaceInputs, cache *pnpmDiscovery) (*workspaceProjects, error) {
  result, err := cache.acquire(config, root, manifest, inputs.next)
  if err != nil || result == nil {
    return nil, err
  }
  projects := &workspaceProjects{
    root:        root,
    configDir:   configDir,
    inputs:      inputs,
    byDirectory: make(map[string]string),
    delegated:   make(map[string]struct{}),
    modules:     make(map[string]*workspaceModules),
  }
  projects.pnpmMembership = result
  for path, observation := range result.observations {
    inputs.record(path, observation, false)
  }
  for alias, physical := range result.aliases {
    inputs.recordAlias(alias, physical)
  }
  return projects, nil
}

// standing prepares a retained index for another check, and reports whether the
// workspace still has the packages the index was built on. An index that passed
// over a refused file does not stand: the repair may come without an event.
func (p *workspaceProjects) standing() bool {
  clear(p.delegated)
  if len(p.unread) != 0 {
    return false
  }
  return p.pnpmMembership == nil || p.pnpmMembership.current(p.inputs.next)
}

// pnpmMembership is immutable after indexing. Only ownership of reached
// sources, project config decisions and the delegation queue are per check.
type pnpmMembership struct {
  manifestNames  []string
  members        map[string][]string
  outsideMembers bool
  aliases        map[string]string
  observations   map[string]string
  targets        map[string]string
}

func (d *pnpmPackageDiscovery) index(root string) *pnpmMembership {
  p := &pnpmMembership{}
  p.manifestNames = d.ManifestNames
  p.members = make(map[string][]string, len(d.Packages))
  p.aliases = make(map[string]string)
  p.outsideMembers = d.LeavesRoot
  for _, member := range d.Packages {
    directory, physical := filepath.Clean(member.Directory), filepath.Clean(member.Physical)
    p.members[physical] = append(p.members[physical], directory)
    p.outsideMembers = p.outsideMembers || !workspaceContainsFile(root, physical)
    if directory != physical {
      p.aliases[directory] = physical
    }
  }
  if d.Inputs == nil {
    return p
  }
  p.observations = make(map[string]string)
  p.targets = make(map[string]string)
  for parent, entries := range d.Inputs.Entries {
    p.observations[parent] = entries
  }
  for dir, candidate := range d.Inputs.Candidates {
    if candidate.Manifest != "" {
      // Aliases share their physical manifest. The link target is a separate
      // input, so a host need not resolve a child through a Windows junction.
      p.observations[filepath.Join(candidate.Physical, candidate.Manifest)] = "file"
      if dir != candidate.Physical {
        p.aliases[dir] = candidate.Physical
      }
      if _, covered := d.Inputs.Entries[filepath.Dir(dir)]; !covered || dir != candidate.Physical {
        p.targets[dir] = candidate.Physical
      }
    } else {
      // An empty linked directory can acquire a manifest without changing
      // either its link or the wildcard parent's immediate membership.
      for _, name := range d.ManifestNames {
        p.observations[filepath.Join(dir, name)] = "missing"
      }
    }
  }
  return p
}

type pnpmPackageDiscovery struct {
  ManifestNames []string
  LeavesRoot    bool
  Inputs        *pnpmDiscoveryInputs
  Packages      []struct {
    Directory string
    Physical  string
  }
}

// pnpmDiscovery holds just the latest membership in a serial check server.
// One-shot checks have no cache. Each check still owns its delegation map.
type pnpmDiscovery struct {
  helper   string
  root     string
  manifest []byte
  result   *pnpmMembership
  // list answers for the packages below root in place of the helper process. A
  // nil result establishes no membership, as for a malformed manifest.
  list func(root string, manifest []byte) (*pnpmPackageDiscovery, error)
}

// clear forgets the kept membership.
func (d *pnpmDiscovery) clear() {
  *d = pnpmDiscovery{list: d.list}
}

// pnpmDiscoveryInputs describes the candidate set before the glob engine ran.
// Entries includes wildcard parents even when no package matched. Candidates
// maps every possible directory to its physical package root, or the empty
// string when no supported manifest existed there.
type pnpmDiscoveryInputs struct {
  Entries    map[string]string
  Candidates map[string]struct {
    Manifest string
    Physical string
  }
}

func (d *pnpmDiscovery) acquire(config, root string, manifest []byte, reader *projectInputReader) (*pnpmMembership, error) {
  var helper string
  list := func(root string, manifest []byte) (*pnpmPackageDiscovery, error) {
    return runPnpmWorkspaceHelper(helper, root, manifest, pnpmHelperOutput)
  }
  if d != nil && d.list != nil {
    list = d.list
  } else {
    var err error
    if helper, err = pnpmWorkspaceHelper(config); err != nil {
      return nil, err
    }
  }
  if d != nil && d.result != nil && d.root == root && d.helper == helper &&
    bytes.Equal(d.manifest, manifest) && d.result.current(reader) {
    return d.result, nil
  }
  if d != nil {
    d.clear()
  }
  result, err := list(root, manifest)
  if err != nil || result == nil {
    return nil, err
  }
  membership := result.index(root)
  if reader != nil && (result.Inputs == nil || !membership.current(reader)) {
    // A later read cannot certify an earlier, different helper result.
    reader.Unavailable()
  } else if d != nil && result.Inputs != nil {
    d.helper, d.root, d.manifest, d.result = helper, root, manifest, membership
  }
  return membership, nil
}

// current rechecks package presence as well as physical targets. An ordinary
// directory may have become a link, or a new link may include a package whose
// own path the patterns exclude. An inaccessible path cannot justify reuse.
func (p *pnpmMembership) current(reader *projectInputReader) bool {
  stat, readDir := os.Stat, os.ReadDir
  if reader != nil {
    // Use the native proof reader for the validation itself. A linked check
    // can then publish the same predicates without replaying the I/O.
    stat, readDir = reader.Stat, reader.ReadDir
  }
  for path, expected := range p.observations {
    if strings.HasPrefix(expected, "entries:") {
      entries, err := readDir(path)
      if err != nil || packageDirectoryObservation(path, entries) != expected {
        return false
      }
      continue
    }
    info, err := stat(path)
    if expected == "missing" {
      if !absentInput(err) {
        return false
      }
    } else if err != nil || !info.Mode().IsRegular() {
      return false
    }
  }
  for dir, expected := range p.targets {
    if pathidentity.Location(dir) != expected {
      return false
    }
  }
  return true
}

// packageDirectoryObservation uses the helper's UTF-8 order and distinguishes
// links (including Windows junctions) from directories of the same name.
func packageDirectoryObservation(parent string, entries []os.DirEntry) string {
  hash := sha256.New()
  hash.Write([]byte(pathidentity.Location(parent) + "\x00"))
  for _, entry := range entries {
    switch {
    case entry.Type()&(os.ModeSymlink|os.ModeIrregular) != 0:
      hash.Write([]byte(entry.Name() + "\x00l"))
    case entry.IsDir():
      hash.Write([]byte(entry.Name() + "\x00d"))
    }
  }
  return "entries:" + hex.EncodeToString(hash.Sum(nil))
}

// pnpmWorkspaceHelper locates the same installed Node entry ttsx uses. A
// missing helper is a failed check, since a different matcher could apply one
// project's rules to another project's files.
func pnpmWorkspaceHelper(config string) (string, error) {
  if helper := os.Getenv("TTSC_PNPM_WORKSPACE_HELPER"); helper != "" {
    return helper, nil
  }
  if installed := configloader.Manifest(config, "ttsc"); installed != "" {
    return filepath.Join(filepath.Dir(installed), "internal", "pnpm-workspace.cjs"), nil
  }
  if _, source, _, ok := runtime.Caller(0); ok && filepath.IsAbs(source) {
    // Direct Go invocations from the source checkout have no launcher.
    return filepath.Join(filepath.Dir(source), "..", "..", "ttsc", "internal", "pnpm-workspace.cjs"), nil
  }
  return "", fmt.Errorf("@ttsc/lint: cannot locate ttsc's pnpm workspace helper")
}

// pnpmHelperOutput executes the command of the helper. Its answer ends with the
// helper, even while a process that it left behind holds the output open.
var pnpmHelperOutput = childprocess.Output

// runPnpmWorkspaceHelper parses the already observed manifest bytes with the
// helper, which matches the packages below root. A manifest that names no
// workspace is answered by null. output executes the finished command.
func runPnpmWorkspaceHelper(
  helper, root string,
  manifest []byte,
  output func(*exec.Cmd) ([]byte, error),
) (*pnpmPackageDiscovery, error) {
  command := exec.Command(childprocess.NodeBinary(), helper, root)
  command.Stdin = bytes.NewReader(manifest)
  answer, err := output(command)
  if err != nil {
    if failure, ok := err.(*exec.ExitError); ok && len(failure.Stderr) != 0 {
      return nil, fmt.Errorf("@ttsc/lint: discover pnpm packages: %w: %s", err, bytes.TrimSpace(failure.Stderr))
    }
    return nil, fmt.Errorf("@ttsc/lint: discover pnpm packages: %w", err)
  }
  var result *pnpmPackageDiscovery
  if err := json.Unmarshal(answer, &result); err != nil {
    return nil, fmt.Errorf("@ttsc/lint: decode pnpm package discovery: %w", err)
  }
  if result != nil && len(result.ManifestNames) == 0 {
    // Without the names a package goes by, every project would lose its owner.
    return nil, fmt.Errorf("@ttsc/lint: pnpm package discovery names no package manifest")
  }
  return result, nil
}

// assignImplicitSource classifies an implicit implementation source.
//   - ownerConfig != "", skip = true: owned by sibling workspace package ownerConfig
//   - ownerConfig == "", skip = true: third-party installed source in node_modules
//   - ownerConfig == "", skip = false: remains in the consumer's lint scope
//
// A source in a pnpm virtual store can be authored workspace code linked into
// that store. Only pnpm's installation map can assign it to its owning
// workspace package or confirm that it is external.
func (p *workspaceProjects) assignImplicitSource(physical string, caseSensitive bool) (ownerConfig string, skip bool) {
  if p == nil {
    return "", false
  }
  if hasNodeModulesDirectory(physical, caseSensitive) {
    if p.root == "" {
      return "", true
    }
    if authored, known := p.installedSource(physical); authored != "" {
      config := p.owner(filepath.Dir(authored))
      if config == "" || config == p.consumerConfig {
        return "", false
      }
      return config, true
    } else {
      return "", known
    }
  }
  if p.root == "" {
    return "", false
  }
  config := p.owner(filepath.Dir(physical))
  if config == "" || config == p.consumerConfig {
    return "", false
  }
  return config, true
}

// recordDelegated records a sibling config for launcher-level fallback when
// that sibling requires a Go contributor not compiled into this binary.
func (p *workspaceProjects) recordDelegated(config string) {
  if p == nil || config == "" || config == p.consumerConfig {
    return
  }
  p.delegated[config] = struct{}{}
}

// workspaceModules indexes the mapping pnpm wrote for one install. Keys in
// injectedDeps are authored roots, and values are installed package roots.
type workspaceModules struct {
  LayoutVersion     int                 `yaml:"layoutVersion"`
  InjectedDeps      map[string][]string `yaml:"injectedDeps"`
  VirtualStoreDir   string              `yaml:"virtualStoreDir"`
  authoredByInstall map[string]string
}

// installedSource maps actual installed paths back to authored files. Missing
// or invalid installation metadata keeps the previous lint scope. A mapping
// whose authored file is absent keeps that installed source in scope too. A
// refused file has the answer of a missing one and stands in p.unread.
func (p *workspaceProjects) installedSource(physical string) (string, bool) {
  var known bool
  for dir := filepath.Dir(physical); dir != filepath.Dir(dir); dir = filepath.Dir(dir) {
    if !strings.EqualFold(filepath.Base(dir), "node_modules") {
      continue
    }
    modules := p.modulesAt(dir)
    if modules == nil {
      continue
    }
    known = true
    if authored, mapped := p.authoredSource(modules, physical); mapped {
      return authored, authored != ""
    }
  }
  if known {
    return "", true
  }
  // A custom virtual store can sit outside every installation directory in
  // the resolved source path. Consult only the invoking workspace's installs
  // and require the manifest to name the containing virtual store.
  for dir := p.configDir; ; dir = filepath.Dir(dir) {
    if modules := p.modulesAt(filepath.Join(dir, "node_modules")); modules != nil &&
      workspaceContainsFile(modules.VirtualStoreDir, physical) {
      if authored, mapped := p.authoredSource(modules, physical); mapped {
        return authored, authored != ""
      }
      return "", true
    }
    if dir == p.root || dir == filepath.Dir(dir) {
      return "", false
    }
  }
}

// modulesAt memoizes one pnpm layout per observed installation directory.
func (p *workspaceProjects) modulesAt(directory string) *workspaceModules {
  modules, seen := p.modules[directory]
  if !seen {
    modules = p.readModules(directory)
    p.modules[directory] = modules
  }
  return modules
}

// authoredSource distinguishes an absent mapping from an injected copy whose
// original disappeared. The latter must stay in the ordinary lint scope.
func (p *workspaceProjects) authoredSource(modules *workspaceModules, physical string) (string, bool) {
  if len(modules.authoredByInstall) == 0 {
    return "", false
  }
  for dir := filepath.Dir(physical); dir != filepath.Dir(dir); dir = filepath.Dir(dir) {
    if original := modules.authoredByInstall[dir]; original != "" {
      relative, err := filepath.Rel(dir, physical)
      if err == nil {
        authored := filepath.Join(original, relative)
        if p.fileExists(authored) {
          return authored, true
        }
      }
      return "", true
    }
  }
  return "", false
}

// readModules indexes the exact package roots in pnpm's layout-5 manifest.
// This uses install-relative paths and never guesses an encoded store name.
func (p *workspaceProjects) readModules(directory string) *workspaceModules {
  path := filepath.Join(directory, ".modules.yaml")
  contents, err := p.inputs.ReadFile(path)
  if err != nil {
    if !absentInput(err) {
      // A folder of that name is no map either, and it needs no warning.
      if info, statErr := os.Stat(path); statErr != nil || !info.IsDir() {
        p.noteUnread(path, err)
      }
    }
    return nil
  }
  modules := &workspaceModules{}
  if err := yaml.Unmarshal(contents, modules); err != nil || modules.LayoutVersion != 5 {
    return nil
  }
  if modules.VirtualStoreDir == "" {
    modules.VirtualStoreDir = ".pnpm"
  }
  modules.VirtualStoreDir = pathidentity.Location(absoluteProjectPath(directory, modules.VirtualStoreDir))
  base := filepath.Dir(directory)
  modules.authoredByInstall = make(map[string]string)
  for original, copies := range modules.InjectedDeps {
    authored := pathidentity.Location(absoluteProjectPath(base, original))
    for _, copy := range copies {
      installed := pathidentity.Location(absoluteProjectPath(base, copy))
      if previous := modules.authoredByInstall[installed]; previous != "" && previous != authored {
        return nil
      }
      modules.authoredByInstall[installed] = authored
    }
  }
  modules.InjectedDeps = nil
  return modules
}

// workspaceRelativePath compares physical path segments with their observed
// spelling, including on a case-sensitive Windows directory.
func workspaceRelativePath(directory, name string) (string, bool) {
  if directory == name {
    return ".", true
  }
  separator := string(filepath.Separator)
  return strings.CutPrefix(name, strings.TrimSuffix(directory, separator)+separator)
}

func workspaceContainsFile(directory, name string) bool {
  _, inside := workspaceRelativePath(directory, name)
  return inside
}

// owner memoizes both resolved and absent ownership per reached directory.
// It traverses only ancestors of Program sources, with a nested workspace
// boundary taking precedence over the containing workspace's patterns.
func (p *workspaceProjects) owner(dir string) string {
  if config, seen := p.byDirectory[dir]; seen {
    return config
  }
  if filepath.Dir(dir) == dir && dir != p.root || !p.outsideMembers && !workspaceContainsFile(p.root, dir) {
    p.byDirectory[dir] = ""
    return ""
  }
  config := ""
  if dir == p.root || !p.fileExists(filepath.Join(dir, "pnpm-workspace.yaml")) {
    if p.hasPackageManifest(dir) {
      candidate := filepath.Join(dir, "tsconfig.json")
      included := dir == p.root || len(p.members[dir]) != 0
      exists := p.fileExists(candidate)
      if included && exists {
        config = candidate
        var alias string
        external := !workspaceContainsFile(p.root, dir)
        for _, spelling := range p.members[dir] {
          if external && workspaceContainsFile(p.root, spelling) && (alias == "" || spelling < alias) {
            alias = spelling
          }
        }
        // The logical project context carries the selecting workspace into a
        // delegated check. Physical paths remain the compiler's source roots.
        if alias != "" {
          config = filepath.Join(alias, "tsconfig.json")
        }
      } else if !included && !exists && dir != p.root {
        config = p.owner(filepath.Dir(dir))
      }
    } else if dir != p.root {
      config = p.owner(filepath.Dir(dir))
    }
  }
  p.byDirectory[dir] = config
  return config
}

// hasPackageManifest uses pnpm's supported manifest names. The input reader
// observes absent candidates too, so a new manifest can change watch ownership.
func (p *workspaceProjects) hasPackageManifest(dir string) bool {
  for _, name := range p.manifestNames {
    if p.fileExists(filepath.Join(dir, name)) {
      return true
    }
  }
  return false
}

// configs returns the invoking package's default config and each fallback
// delegated config once. Supplying the owner closes cycles back to alternate
// configs when launcher delegation is needed.
func (p *workspaceProjects) configs() (string, []string) {
  if p == nil || len(p.delegated) == 0 {
    return "", nil
  }
  configs := make([]string, 0, len(p.delegated))
  for config := range p.delegated {
    configs = append(configs, config)
  }
  sort.Strings(configs)
  return p.consumerConfig, configs
}

// fileExists tests an authored file candidate without reading its
// contents. Broken links and directories do not establish a project boundary.
// Neither does a file that the system refuses, which is noted. The package
// listing observes nothing at all if the system refused it a manifest, so its
// "missing" is an absent file and is not asked again.
func (p *workspaceProjects) fileExists(location string) bool {
  if observation, ok := p.observations[location]; ok {
    return observation == "file"
  }
  info, err := p.inputs.Stat(location)
  if err != nil {
    if !absentInput(err) {
      p.noteUnread(location, err)
    }
    return false
  }
  return info.Mode().IsRegular()
}

// noteUnread keeps a file that the system refused. One for each folder is
// enough, since a folder without access refuses every name in it.
func (p *workspaceProjects) noteUnread(location string, err error) {
  folder := filepath.Dir(location)
  if slices.ContainsFunc(p.unread, func(file unreadWorkspaceFile) bool { return file.folder == folder }) {
    return
  }
  p.unread = append(p.unread, unreadWorkspaceFile{folder: folder, err: fmt.Errorf("read %s: %w", location, err)})
}

// takeUnread returns the refused files noted since the last call.
func (p *workspaceProjects) takeUnread() []unreadWorkspaceFile {
  if p == nil {
    return nil
  }
  files := slices.Clone(p.unread[p.taken:])
  p.taken = len(p.unread)
  return files
}
