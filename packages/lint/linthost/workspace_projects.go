//go:build !js || !wasm

package linthost

import (
  "fmt"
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
  inputs         *projectInputReader
  consumerConfig string
  enabled        []string
  excluded       []string
  byDirectory    map[string]string
  reached        map[string]struct{}
  modules        map[string]*workspaceModules
}

// discoverWorkspaceProjects reads the nearest workspace manifest starting at
// the selected config, leaving ordinary non-workspace projects unpartitioned.
// The workspace's package globs select directories, and a matching directory
// must contain both a package manifest and a tsconfig before it can own lint.
func discoverWorkspaceProjects(config string, inputs *projectInputReader) (*workspaceProjects, error) {
  config = realProjectPath(config)
  for dir := filepath.Dir(config); ; dir = filepath.Dir(dir) {
    file := filepath.Join(dir, "pnpm-workspace.yaml")
    data, err := inputs.ReadFile(file)
    if err == nil {
      var manifest struct {
        Packages []string `yaml:"packages"`
      }
      if err := yaml.Unmarshal(data, &manifest); err != nil {
        return nil, fmt.Errorf("@ttsc/lint: parse %s: %w", file, err)
      }
      projects := &workspaceProjects{
        root:           dir,
        inputs:         inputs,
        consumerConfig: config,
        byDirectory:    make(map[string]string),
        reached:        make(map[string]struct{}),
        modules:        make(map[string]*workspaceModules),
      }
      for _, pattern := range manifest.Packages {
        include := !strings.HasPrefix(pattern, "!")
        normalized := path.Clean(strings.TrimPrefix(filepath.ToSlash(pattern), "!"))
        if include {
          projects.enabled = append(projects.enabled, normalized)
        } else {
          projects.excluded = append(projects.excluded, normalized)
        }
      }
      return projects, nil
    }
    if !os.IsNotExist(err) {
      return nil, fmt.Errorf("@ttsc/lint: read %s: %w", file, err)
    }
    if dir == filepath.Dir(dir) {
      return &workspaceProjects{}, nil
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
    modules, seen := p.modules[dir]
    if !seen {
      modules = p.readModules(dir)
      p.modules[dir] = modules
    }
    if modules == nil {
      continue
    }
    known = true
    for candidate := filepath.Dir(physical); candidate != dir; candidate = filepath.Dir(candidate) {
      if original := modules.authoredByInstall[candidate]; original != "" {
        relative, err := filepath.Rel(candidate, physical)
        if err != nil {
          return "", false
        }
        authored := filepath.Join(original, relative)
        if !p.fileExists(authored) {
          return "", false
        }
        return authored, true
      }
    }
  }
  return "", known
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

// owner memoizes both resolved and absent ownership per reached directory.
// It traverses only ancestors of Program sources, with a nested workspace
// boundary taking precedence over the containing workspace's patterns.
func (p *workspaceProjects) owner(dir string) string {
  if config, seen := p.byDirectory[dir]; seen {
    return config
  }
  relative, err := filepath.Rel(p.root, dir)
  if err != nil || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
    p.byDirectory[dir] = ""
    return ""
  }
  config := ""
  if dir == p.root || !p.fileExists(filepath.Join(dir, "pnpm-workspace.yaml")) {
    if p.includes(filepath.ToSlash(relative)) && p.fileExists(filepath.Join(dir, "package.json")) {
      candidate := filepath.Join(dir, "tsconfig.json")
      if p.fileExists(candidate) {
        config = realProjectPath(candidate)
      }
    } else if dir != p.root {
      config = p.owner(filepath.Dir(dir))
    }
  }
  p.byDirectory[dir] = config
  return config
}

// includes matches an already reached directory without enumerating the
// workspace. The root belongs to the workspace independently of globs.
func (p *workspaceProjects) includes(relative string) bool {
  if relative == "." {
    return true
  }
  for _, pattern := range p.excluded {
    if matchGlob(pattern, relative) {
      return false
    }
  }
  for _, pattern := range p.enabled {
    if matchGlob(pattern, relative) {
      return true
    }
  }
  return false
}

// configs returns each reached config once in deterministic native spelling.
func (p *workspaceProjects) configs() []string {
  if p == nil || len(p.reached) == 0 {
    return nil
  }
  configs := make([]string, 0, len(p.reached))
  for config := range p.reached {
    configs = append(configs, config)
  }
  sort.Strings(configs)
  return configs
}

// fileExists tests an authored file candidate without reading its
// contents. Broken links and directories do not establish a project boundary.
func (p *workspaceProjects) fileExists(location string) bool {
  info, err := p.inputs.Stat(location)
  return err == nil && info.Mode().IsRegular()
}
