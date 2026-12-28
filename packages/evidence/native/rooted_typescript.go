package evidence

import (
  "io/fs"
  "path/filepath"
  "sort"
  "strings"
)

// A rooted reference selects entries from disk and follows their exports only
// inside its declared root. Ordinary imports do not expand the population.
func materializeRootedTypeScriptReference(claim claimSpec, reference referenceSpec, loader *typeScriptLoader) (referenceState, []string) {
  state := referenceState{Spec: reference, Healthy: false, UnitsByScope: map[string][]*evidenceUnit{}}
  context := claimLabel(claim) + " " + referenceLabel(reference)
  base := reference.Base
  if info, err := loader.inputs.Stat(base.Absolute); err != nil || !info.IsDir() {
    cause := "the path names a file"
    if err != nil {
      cause = causeText(err)
    }
    return state, []string{context + " could not read TypeScript reference root '" + populationRootLabel(base) + "': " + cause + ". Select an existing readable directory containing the reference files."}
  }
  from, resolved := resolvedBaseDirectory(base)
  if !resolved {
    return state, []string{unresolvedBaseProblem(base, artifactTypeScript)}
  }
  from, resolved = physicalTypeScriptPath(from, loader.inputs)
  if !resolved {
    return state, []string{unresolvedBaseProblem(base, artifactTypeScript)}
  }
  rooted := loader.rootedEntries(base, from, reference.Files)
  problems := []string{}
  if rooted.listing != nil {
    problems = append(problems, context+" could not list TypeScript root '"+populationRootLabel(base)+"': "+causeText(rooted.listing)+". Restore filesystem access before evaluating coverage.")
  }
  state.Paths = rooted.paths
  population := materializeEntryUnits(rooted.loader, state.Paths, reference.Symbols)
  state.Units, state.Hidden, state.Entries = population.Units, population.Hidden, population.Entries
  state.Code = population.Code
  applyTraversedScopes(&state, population.Reached)
  failed := []string{}
  for module := range rooted.loader.failures {
    failed = append(failed, module)
  }
  sort.Strings(failed)
  for _, module := range failed {
    problems = append(problems, context+" could not load TypeScript module '"+module+"': "+rooted.loader.failures[module]+". Repair the export or explicitly select a root containing its implementation.")
  }
  state.Healthy = len(problems) == 0
  if !state.Healthy {
    return state, problems
  }
  if len(state.Paths) == 0 {
    return state, []string{context + " matched no typescript files for " + describePopulation(base, reference.Files) + ". Correct the configured root and files."}
  }
  if len(state.Units) == 0 {
    return state, []string{context + " found no selected evidence units (" + reference.Symbols.names() + "). Select symbol kinds present in its exported declarations."}
  }
  return state, nil
}

// rootedPopulation is one root under one set of globs: the entries they select
// and the loader confined to the root.
type rootedPopulation struct {
  loader  *typeScriptLoader
  paths   []string
  listing error
}

// rootedEntries lists a root once for every reference that selects it alike.
// from is the physical directory of base.
func (loader *typeScriptLoader) rootedEntries(base populationBase, from string, files globSet) *rootedPopulation {
  key := base.Absolute
  for _, pattern := range files.Patterns {
    key += "\x00" + pattern.Raw
  }
  if known := loader.rooted[key]; known != nil {
    return known
  }
  entries := map[string]bool{}
  err := loader.inputs.WalkDir(from, func(current string, entry fs.DirEntry, walkErr error) error {
    if walkErr != nil {
      return walkErr
    }
    relative, _ := relativeProjectPath(from, current)
    if entry.IsDir() {
      if relative != "." && (entry.Name() == "node_modules" || !files.couldMatchDescendant(relative)) {
        return filepath.SkipDir
      }
      return nil
    }
    if isTypeScriptPath(relative) && files.matches(relative) {
      entries[loader.projectPath(base.display(relative))] = true
    }
    return nil
  })
  // An open Program snapshot can precede its first save. It is authoritative
  // on the same terms as an edited file that already exists on disk, so an
  // installed package below the root stays out here as it does in the walk.
  identityRoot := loader.ensureIdentityRoot()
  for _, module := range loader.programModules() {
    identity, resolved := loader.moduleIdentity(module)
    if !resolved {
      continue
    }
    relative, ok := relativeProjectPath(from, resolveProjectPath(identityRoot, identity))
    if ok && !insideInstalledPackage(relative) && files.matches(relative) {
      entries[loader.projectPath(base.display(relative))] = true
    }
  }
  population := &rootedPopulation{paths: make([]string, 0, len(entries)), listing: err}
  for entry := range entries {
    population.paths = append(population.paths, entry)
  }
  sort.Strings(population.paths)
  confined := *loader
  confined.boundary = &base
  confined.resolved = map[string]string{}
  confined.failures = map[string]string{}
  confined.traversals = map[string]traversedPopulation{}
  population.loader = &confined
  loader.rooted[key] = population
  return population
}

// insideInstalledPackage reports whether a root-relative path lies below a
// node_modules directory of the root.
func insideInstalledPackage(relative string) bool {
  return strings.Contains("/"+relative+"/", "/node_modules/")
}

// boundaryProblem says why a loader confined to a root refuses module, or
// nothing for a module inside the root.
func (loader *typeScriptLoader) boundaryProblem(module string) string {
  if loader.boundary == nil {
    return ""
  }
  base, baseOK := loader.moduleIdentity(loader.boundary.Absolute)
  source, sourceOK := loader.moduleIdentity(module)
  if !baseOK || !sourceOK {
    // Where the links end is unknown, so nothing says that it is outside.
    return "its path passes through a chain of links longer than this rule follows"
  }
  relative, ok := relativeProjectPath(resolveProjectPath(loader.ensureIdentityRoot(), base), resolveProjectPath(loader.ensureIdentityRoot(), source))
  if !ok || insideInstalledPackage(relative) {
    return "the re-export leaves the explicitly configured root"
  }
  return ""
}
