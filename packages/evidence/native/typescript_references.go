package evidence

import (
  "maps"
  "slices"
  "strings"
)

// materializeEntryReference builds a population by walking an entry module's
// export graph rather than by matching paths.
//
// The entry is what a consumer can actually import, so the population is the
// public contract instead of whatever files a glob happened to sweep in. It is
// also the only selection that can reach a package symbol nothing imports,
// because such a symbol is absent from the Program by definition.
func materializeEntryReference(
  claim claimSpec,
  reference referenceSpec,
  loader *typeScriptLoader,
) (referenceState, []string) {
  state := referenceState{
    Spec:         reference,
    UnitsByScope: map[string][]*evidenceUnit{},
    Healthy:      true,
  }
  entry, problem := resolveReferenceEntry(claim, reference, loader)
  if problem != "" {
    // What the package publishes is unknown, not empty.
    state.Healthy = false
    return state, []string{problem}
  }
  state.Paths = []string{entry}
  state.fill(materializeEntryUnits(loader, []string{entry}, reference.Symbols))
  if failure := loader.failure(entry); failure != "" {
    state.Healthy = false
    return state, []string{unreadableEntryModuleProblem(claim, reference, entry, failure)}
  }
  if len(state.Units) == 0 {
    return state, []string{
      claimLabel(claim) + " " + referenceLabel(reference) + " reached no selected evidence units (" + reference.Symbols.names() + ") from entry '" + entry + "'. Select symbol kinds the entry exposes, or point the entry at the module that declares them.",
    }
  }
  return state, nil
}

func unreadableEntryModuleProblem(claim claimSpec, reference referenceSpec, entry string, failure string) string {
  return claimLabel(claim) + " " + referenceLabel(reference) + " could not read TypeScript entry '" + entry + "': " + causeReason(failure) + ". Fix filesystem access or the package installation; coverage cannot be evaluated from a partial entry graph."
}

// fill gives a reference the population that a traversal of entry modules
// reached.
func (state *referenceState) fill(population traversedPopulation) {
  state.Units = population.Units
  state.Hidden = population.Hidden
  state.Entries = population.Entries
  state.Code = population.Code
  state.closeScopes(population.Reached)
}

// closeScopes gives the selected units of a reference their containment closure.
// population holds every unit that was materialized, selected or not.
//
// Containment follows the declaration hierarchy rather than the address text. A
// type and a callable may share one public name, so treating a common address
// prefix as ownership would make an unrelated same-name declaration an ancestor
// and turn every citation of that name ambiguous. Every materialized unit takes
// part, which keeps an unselected ancestor addressable as the aggregate scope of
// its selected descendants.
func (state *referenceState) closeScopes(population []*evidenceUnit) {
  sortUnits(state.Units)
  available := map[string]*evidenceUnit{}
  for _, unit := range population {
    available[unit.ID] = unit
  }
  scopesByID := map[string]*evidenceUnit{}
  for _, unit := range state.Units {
    for scope := unit; scope != nil; scope = available[scope.ParentID] {
      state.UnitsByScope[scope.ID] = append(state.UnitsByScope[scope.ID], unit)
      if scopesByID[scope.ID] == nil {
        scopesByID[scope.ID] = scope
        state.Scopes = append(state.Scopes, scope)
      }
      if scope.ParentID == "" {
        break
      }
    }
  }
  sortUnits(state.Scopes)
  // The complete population is kept because a review fingerprint must not depend
  // on this reference's `symbol` selector. Units and Scopes hold only what this
  // reference selected plus the ancestors of those, so an unselected descendant
  // appears in neither. A digest composed from them would depend on the
  // reference rather than on the cited address, and two references over one scope
  // would demand two different values from a tag that carries one token.
  state.Population = append(state.Population, population...)
  sortUnits(state.Population)
}

// materializeLocalTypeScriptReference selects modules of the active project
// with globs and takes the population from what those modules publish.
//
// A glob names modules, while an obligation is owed by symbols. So a matched
// module contributes its own exports and everything it re-exports: a barrel is
// selected for the surface it presents, and pulling that surface apart into
// whichever files happen to declare it would make the same population depend on
// how the sources are laid out.
func materializeLocalTypeScriptReference(
  claim claimSpec,
  reference referenceSpec,
  inventories map[string]*artifactInventory,
  loader *typeScriptLoader,
) (referenceState, []string) {
  paths := matchingReferencePaths(inventories, reference)
  state := referenceState{
    Spec:         reference,
    Paths:        paths,
    UnitsByScope: map[string][]*evidenceUnit{},
    // The Program holds the sources, below a root that Check has read.
    Healthy: true,
  }
  if len(paths) == 0 {
    return state, []string{
      claimLabel(claim) + " " + referenceLabel(reference) + " matched no typescript files for " + describePopulation(reference.Base, reference.Files) + ". Fix the reference globs or the root they resolve against; this obligation cannot materialize evidence units without files.",
    }
  }
  state.fill(materializeEntryUnits(loader, paths, reference.Symbols))
  if len(state.Units) == 0 {
    return state, []string{
      claimLabel(claim) + " " + referenceLabel(reference) + " matched " + decimal(len(paths)) + " file(s) but found no selected evidence units (" + reference.Symbols.names() + "). Select symbol kinds present in those files or correct the reference globs.",
    }
  }
  return state, nil
}

// materializePackageGlobReference narrows an installed package with globs that
// resolve against the package root.
//
// Narrowing a large SDK to one area is what makes the obligation adoptable at
// all. The globs are written as a consumer thinks of the package — `lib/api/**`
// — rather than carrying the `node_modules` prefix, which is an installation
// detail rather than part of the package's shape.
//
// A matched module is an entry, not a leaf: its own exports and everything it
// re-exports both belong to the population, because a glob selects modules
// while an obligation is owed by the symbols those modules publish.
func materializePackageGlobReference(
  claim claimSpec,
  reference referenceSpec,
  loader *typeScriptLoader,
) (referenceState, []string) {
  state := referenceState{
    Spec:         reference,
    UnitsByScope: map[string][]*evidenceUnit{},
    Healthy:      true,
  }
  base := referenceBase(loader, reference)
  candidates, walkProblem := loader.walk(base)
  if walkProblem != "" {
    state.Healthy = false
    return state, []string{
      claimLabel(claim) + " " + referenceLabel(reference) + " could not inspect TypeScript package '" + reference.Package + "': " + causeReason(walkProblem) + ". Fix filesystem access or reinstall the package; coverage cannot be evaluated from a partial population.",
    }
  }
  problems := []string{}
  unread := map[string]bool{}
  for _, candidate := range candidates {
    relative := strings.TrimPrefix(strings.TrimPrefix(candidate, base), "/")
    if !reference.Files.matches(relative) {
      continue
    }
    if loader.inventory(candidate) == nil {
      state.Healthy = false
      unread[candidate] = true
      problems = append(
        problems,
        claimLabel(claim)+" "+referenceLabel(reference)+" could not read TypeScript source '"+candidate+"': "+causeReason(loader.failure(candidate))+". Fix filesystem access or reinstall the package; coverage cannot be evaluated from a partial population.",
      )
      continue
    }
    state.Paths = append(state.Paths, candidate)
  }
  if len(state.Paths) == 0 {
    if !state.Healthy {
      return state, problems
    }
    return state, []string{
      claimLabel(claim) + " " + referenceLabel(reference) + " matched no files inside package '" + reference.Package + "' for " + describePatterns(reference.Files) + ". The globs resolve against the package root, not the project root. Check that the installed package actually contains those paths before changing the reference: an empty population contains no units, so this claim reports full coverage without checking anything.",
    }
  }
  // The glob decides membership, the entry decides addresses. A matched module
  // is still traversed as an entry, because a matched barrel owes what it
  // publishes rather than only what its own file declares — but that traversal
  // is used for nothing except which units are in. Their addresses come from
  // the package entry, which is the only module a consumer has a specifier
  // for, and it is under that specifier that an inline link is resolved.
  // Publishing a narrowed unit under the matched module instead is what made
  // `functional.health.get` collapse to `get` and left it with no spelling
  // that resolves.
  membership := materializeEntryUnits(loader, state.Paths, reference.Symbols)
  population := membership
  if entry := loader.packageEntryModule(reference.Package); entry != "" {
    population = narrowTraversedPopulation(
      materializeEntryUnits(loader, []string{entry}, reference.Symbols),
      membership,
    )
    // An entry that cannot be read publishes nothing, which says nothing about
    // the modules the globs matched.
    if failure := loader.failure(entry); failure != "" && !unread[entry] {
      state.Healthy = false
      problems = append(problems, unreadableEntryModuleProblem(claim, reference, entry, failure))
    }
  }
  state.fill(population)
  if !state.Healthy {
    return state, problems
  }
  if len(state.Units) == 0 {
    return state, []string{
      claimLabel(claim) + " " + referenceLabel(reference) + " matched " + decimal(len(state.Paths)) + " file(s) inside package '" + reference.Package + "' but found no selected evidence units (" + reference.Symbols.names() + ") reachable from the package entry. Select symbol kinds present in those files, correct the globs, or narrow to modules the entry publishes.",
    }
  }
  return state, nil
}

func resolveReferenceEntry(
  claim claimSpec,
  reference referenceSpec,
  loader *typeScriptLoader,
) (string, string) {
  entry := loader.packageEntryModule(reference.Package)
  if entry == "" {
    return "", claimLabel(claim) + " " + referenceLabel(reference) + " could not resolve the declaration entry of package '" + reference.Package + "'. Install it, or select its declarations with 'files'; the entry is read from the 'types' condition of 'exports', then from 'typings' or 'types' as a matching 'typesVersions' range redirects it. A package with none of those resolves only when its 'exports' target or 'main' names TypeScript source itself."
  }
  return entry, ""
}

// scopedTargetKey identifies one address inside one module.
//
// A struct key rather than a joined string: the map is built once per unit per
// reference and read once per citation, and concatenating two paths to hash
// them allocates a string whose only purpose is to be thrown away.
type scopedTargetKey struct {
  path   string
  target string
}

// resolveInlineLinkDeclaration resolves a braced target through the citing
// module's imports, the way TypeScript resolves the same name.
//
// Every failure gets its own diagnostic. A single "unresolved" would leave the
// author guessing which of four independent things went wrong, and three of
// them are repaired in completely different places.
func resolveInlineLinkDeclaration(
  declaration *evidenceDeclaration,
  loader *typeScriptLoader,
  fileLinks map[int]fileLinkClaimIndex,
  states []claimState,
  context string,
) (string, string) {
  target := inlineLinkTarget(declaration.Target)
  if declaration.Type != artifactTypeScript {
    return "", "Inline link target '" + displayTarget(declaration.Target) + "' at " + declaration.location() + " for " + context + ": only a TypeScript declaration can cite through an inline link, because resolution runs through the citing module's imports and a " + string(declaration.Type) + " comment has none. Use a path-addressed target selected by one of the named references; a TypeScript symbol must instead be cited from a TypeScript claim."
  }
  imports, exists := loader.importsOf(declaration.Path)
  if !exists {
    return "", "Inline link target '" + displayTarget(declaration.Target) + "' at " + declaration.location() + " for " + context + ": the citing file is not part of the TypeScript program, so it has no import scope to resolve against. Include the file in the project or move the citation to a configured TypeScript claim file."
  }
  segments := strings.Split(target, ".")
  binding, imported := imports[segments[0]]
  if !imported {
    return "", "Unimported evidence target '" + displayTarget(declaration.Target) + "' at " + declaration.location() + " for " + context + ": '" + segments[0] + "' is not imported by this module, so the citation names a symbol this file does not reference. Import it; 'import type' is enough and is erased at emit."
  }
  // Resolution goes through the same loader the population uses, so a citation
  // can reach a package entry that never entered the Program — which is the
  // only way an import of an installed SDK resolves at all.
  resolvedPath := loader.resolve(declaration.Path, binding.Specifier)
  if resolvedPath == "" {
    return "", "Unresolved module '" + binding.Specifier + "' for evidence target '" + displayTarget(declaration.Target) + "' at " + declaration.location() + " for " + context + ": the specifier resolves to no TypeScript file reachable from this project. Correct the import, or make the named reference reach the module."
  }
  remaining := segments[1:]
  if !binding.Namespace {
    remaining = append([]string{binding.Imported}, remaining...)
  }
  if len(remaining) == 0 {
    return "", "Incomplete evidence target '" + displayTarget(declaration.Target) + "' at " + declaration.location() + " for " + context + ": a namespace import names a module rather than a unit. Name a symbol inside '" + binding.Specifier + "' that the named reference selects."
  }
  name := strings.Join(remaining, ".")
  identity, _ := loader.moduleIdentity(resolvedPath)
  candidates, hidden := queryFileLinkClaims(fileLinks, states, identity, remaining, true)
  if len(candidates) == 0 && len(hidden) != 0 {
    return "", hiddenTargetProblem(declaration, firstUnit(hidden), context)
  }
  switch len(candidates) {
  case 0:
    // A reference that could not be read may hold the unit, and its own
    // diagnostic already names the repair.
    if codeResolutionUncertain(states) {
      return "", ""
    }
    return "", "Unreachable evidence target '" + displayTarget(declaration.Target) + "' at " + declaration.location() + " for " + context + ": '" + resolvedPath + "' declares no selected unit named '" + name + "'. Correct the target, or widen the named reference's files and symbol selection so that unit is configured evidence."
  case 1:
    return slices.Collect(maps.Keys(candidates))[0], ""
  default:
    // One module may spell one name in two declaration spaces — a type and a
    // callable, say. Resolution landed in the right file and still cannot say
    // which unit was meant, and picking one silently would acknowledge an
    // obligation the author never cited.
    return "", "Ambiguous evidence target '" + displayTarget(declaration.Target) + "' at " + declaration.location() + " for " + context + ": '" + resolvedPath + "' declares " + describeUnits(candidates) + " under that name. Narrow the named reference's symbol selection so the target has exactly one meaning."
  }
}
