//go:build !js || !wasm

package linthost

import (
  "os"
  "path"
  "path/filepath"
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
  inputs         workspaceInputReader
  consumerConfig string
  enabled        []string
  excluded       []string
  byDirectory    map[string]string
  reached        map[string]struct{}
  modules        map[string]*workspaceModules
}

// discoverWorkspaceProjects reads the nearest workspace manifest starting at
// the selected config directory. An unreadable or malformed manifest leaves
// the ordinary lint scope in effect. The selected config belongs to its own
// package even when the invocation uses an alternate config file.
func discoverWorkspaceProjects(config string, inputs workspaceInputReader) *workspaceProjects {
  configDir := realProjectPath(filepath.Dir(config))
  for dir := configDir; ; dir = filepath.Dir(dir) {
    file := filepath.Join(dir, "pnpm-workspace.yaml")
    data, err := inputs.ReadFile(file)
    if err == nil {
      var manifest struct {
        Packages []string `yaml:"packages"`
      }
      if err := yaml.Unmarshal(data, &manifest); err != nil {
        return nil
      }
      projects := &workspaceProjects{
        root:        dir,
        configDir:   configDir,
        inputs:      inputs,
        byDirectory: make(map[string]string),
        reached:     make(map[string]struct{}),
        modules:     make(map[string]*workspaceModules),
      }
      for _, pattern := range manifest.Packages {
        include := !strings.HasPrefix(pattern, "!")
        normalized := path.Clean(strings.TrimPrefix(pattern, "!"))
        if include {
          projects.enabled = append(projects.enabled, normalized)
        } else {
          projects.excluded = append(projects.excluded, normalized)
        }
      }
      projects.consumerConfig = projects.owner(configDir)
      return projects
    }
    if !os.IsNotExist(err) {
      return nil
    }
    if dir == filepath.Dir(dir) {
      return &workspaceProjects{}
    }
  }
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
  relative, inside := workspaceRelativePath(p.root, dir)
  if !inside {
    p.byDirectory[dir] = ""
    return ""
  }
  config := ""
  if dir == p.root || !p.fileExists(filepath.Join(dir, "pnpm-workspace.yaml")) {
    if p.hasPackageManifest(dir) {
      candidate := filepath.Join(dir, "tsconfig.json")
      included := p.includes(filepath.ToSlash(relative))
      exists := p.fileExists(candidate)
      if included && exists {
        config = candidate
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
  for _, name := range [...]string{"package.json", "package.json5", "package.yaml"} {
    if p.fileExists(filepath.Join(dir, name)) {
      return true
    }
  }
  return false
}

// includes matches an already reached directory without enumerating the
// workspace. The root belongs to the workspace independently of globs.
func (p *workspaceProjects) includes(relative string) bool {
  if relative == "." {
    return true
  }
  if strings.Contains("/"+relative+"/", "/bower_components/") {
    return false
  }
  for _, pattern := range p.excluded {
    if matchWorkspacePackageGlob(pattern, relative) {
      return false
    }
  }
  for _, pattern := range p.enabled {
    if matchWorkspacePackageGlob(pattern, relative) {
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
