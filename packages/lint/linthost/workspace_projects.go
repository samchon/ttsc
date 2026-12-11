//go:build !js || !wasm

package linthost

import (
  "bytes"
  "encoding/json"
  "fmt"
  "os"
  "os/exec"
  "path/filepath"
  "runtime"
  "sort"
  "strings"

  "go.yaml.in/yaml/v3"
)

// workspaceProjects maps imported physical source directories to project
// configs. The native check reports these configs to the launcher, which
// owns compilation and contributor selection for each project.
type workspaceProjects struct {
  root           string
  configDir      string
  inputs         *consultedWorkspaceInputs
  consumerConfig string
  manifestNames  []string
  members        map[string][]string
  outsideMembers bool
  byDirectory    map[string]string
  reached        map[string]struct{}
  modules        map[string]*workspaceModules
}

// discoverWorkspaceProjects looks for ownership beside the physical config.
// A config reached through a workspace alias retains that workspace when its
// patterns list the external target. An unlisted alias has no such authority.
func discoverWorkspaceProjects(config string, inputs *consultedWorkspaceInputs) (*workspaceProjects, error) {
  logicalDir := filepath.Dir(config)
  configDir := realProjectPath(logicalDir)
  if logicalDir != configDir {
    root, manifest := findWorkspaceManifest(logicalDir, inputs)
    if manifest != nil && !workspaceContainsFile(root, configDir) {
      projects, err := loadWorkspaceProjects(config, configDir, root, manifest, inputs)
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
  root, manifest := findWorkspaceManifest(configDir, inputs)
  if root == "" {
    return &workspaceProjects{}, nil
  }
  if manifest == nil {
    return nil, nil
  }
  projects, err := loadWorkspaceProjects(config, configDir, root, manifest, inputs)
  if projects != nil {
    projects.consumerConfig = projects.owner(configDir)
  }
  return projects, err
}

// findWorkspaceManifest keeps an unreadable nearest manifest distinct from an
// absent workspace. Only absence permits installed-source filtering without
// workspace metadata.
func findWorkspaceManifest(dir string, inputs *consultedWorkspaceInputs) (string, []byte) {
  for ; ; dir = filepath.Dir(dir) {
    manifest, err := inputs.ReadFile(filepath.Join(dir, "pnpm-workspace.yaml"))
    if err == nil {
      return realProjectPath(dir), manifest
    }
    if !os.IsNotExist(err) {
      return dir, nil
    }
    if dir == filepath.Dir(dir) {
      return "", nil
    }
  }
}

func loadWorkspaceProjects(config, configDir, root string, manifest []byte, inputs *consultedWorkspaceInputs) (*workspaceProjects, error) {
  discovery, err := discoverPnpmPackages(config, root, manifest)
  if err != nil || discovery == nil {
    return nil, err
  }
  projects := &workspaceProjects{
    root:          root,
    configDir:     configDir,
    inputs:        inputs,
    manifestNames: discovery.ManifestNames,
    members:       make(map[string][]string),
    byDirectory:   make(map[string]string),
    reached:       make(map[string]struct{}),
    modules:       make(map[string]*workspaceModules),
  }
  for _, member := range discovery.Packages {
    directory, physical := filepath.Clean(member.Directory), filepath.Clean(member.Physical)
    projects.members[physical] = append(projects.members[physical], directory)
    projects.outsideMembers = projects.outsideMembers || !workspaceContainsFile(root, physical)
    // A matched alias can bring an imported source into the workspace on a
    // later check, even when its current target contributes no Program files.
    if directory != physical {
      inputs.recordAlias(directory, physical)
    }
  }
  return projects, nil
}

type pnpmPackageDiscovery struct {
  ManifestNames []string
  Packages      []struct {
    Directory string
    Physical  string
  }
}

// discoverPnpmPackages parses the already observed manifest through the same
// installed Node entry ttsx uses. A missing helper is a failed check, since a
// different matcher could apply one project's rules to another project's files.
func discoverPnpmPackages(config, root string, manifest []byte) (*pnpmPackageDiscovery, error) {
  helper := os.Getenv("TTSC_PNPM_WORKSPACE_HELPER")
  if helper == "" {
    if installed := nodePackageManifestFrom(config, "ttsc"); installed != "" {
      helper = filepath.Join(filepath.Dir(installed), "internal", "pnpm-workspace.cjs")
    } else if _, source, _, ok := runtime.Caller(0); ok && filepath.IsAbs(source) {
      // Direct Go invocations from the source checkout have no launcher.
      helper = filepath.Join(filepath.Dir(source), "..", "..", "ttsc", "internal", "pnpm-workspace.cjs")
    } else {
      return nil, fmt.Errorf("@ttsc/lint: cannot locate ttsc's pnpm workspace helper")
    }
  }
  node := os.Getenv("TTSC_NODE_BINARY")
  if node == "" {
    node = "node"
  }
  command := exec.Command(node, helper, root)
  command.Stdin = bytes.NewReader(manifest)
  output, err := command.Output()
  if err != nil {
    if failure, ok := err.(*exec.ExitError); ok && len(failure.Stderr) != 0 {
      return nil, fmt.Errorf("@ttsc/lint: discover pnpm packages: %w: %s", err, bytes.TrimSpace(failure.Stderr))
    }
    return nil, fmt.Errorf("@ttsc/lint: discover pnpm packages: %w", err)
  }
  var result *pnpmPackageDiscovery
  if err := json.Unmarshal(output, &result); err != nil {
    return nil, fmt.Errorf("@ttsc/lint: decode pnpm package discovery: %w", err)
  }
  return result, nil
}

// skipConsumerLint assigns an implicit implementation source. A source in a
// pnpm virtual store can be authored workspace code linked into that store.
// Only pnpm's installation map can delegate it or confirm that it is external.
func (p *workspaceProjects) skipConsumerLint(physical string, caseSensitive bool) bool {
  if p == nil {
    return false
  }
  if hasNodeModulesDirectory(physical, caseSensitive) {
    if p.root == "" {
      return true
    }
    if authored, known := p.installedSource(physical); authored != "" {
      return p.delegate(p.owner(filepath.Dir(authored)))
    } else {
      return known
    }
  }
  if p.root == "" {
    return false
  }
  config := p.owner(filepath.Dir(physical))
  return p.delegate(config)
}

// delegate records an independent config for the launcher exactly once.
func (p *workspaceProjects) delegate(config string) bool {
  if config == "" || config == p.consumerConfig {
    return false
  }
  p.reached[config] = struct{}{}
  return true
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
// whose authored file is absent keeps that installed source in scope too.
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
  contents, err := p.inputs.ReadFile(filepath.Join(directory, ".modules.yaml"))
  if err != nil {
    return nil
  }
  modules := &workspaceModules{}
  if err := yaml.Unmarshal(contents, modules); err != nil || modules.LayoutVersion != 5 {
    return nil
  }
  if modules.VirtualStoreDir == "" {
    modules.VirtualStoreDir = ".pnpm"
  }
  modules.VirtualStoreDir = realProjectPath(absoluteProjectPath(directory, modules.VirtualStoreDir))
  base := filepath.Dir(directory)
  modules.authoredByInstall = make(map[string]string)
  for original, copies := range modules.InjectedDeps {
    authored := realProjectPath(absoluteProjectPath(base, original))
    for _, copy := range copies {
      installed := realProjectPath(absoluteProjectPath(base, copy))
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

// configs returns the invoking package's default config and each reached
// config once. Supplying the owner closes cycles back to alternate configs.
func (p *workspaceProjects) configs() (string, []string) {
  if p == nil || len(p.reached) == 0 {
    return "", nil
  }
  configs := make([]string, 0, len(p.reached))
  for config := range p.reached {
    configs = append(configs, config)
  }
  sort.Strings(configs)
  return p.consumerConfig, configs
}

// fileExists tests an authored file candidate without reading its
// contents. Broken links and directories do not establish a project boundary.
func (p *workspaceProjects) fileExists(location string) bool {
  info, err := p.inputs.Stat(location)
  return err == nil && info.Mode().IsRegular()
}
