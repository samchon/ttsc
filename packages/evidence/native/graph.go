package evidence

import (
  "maps"
  "path/filepath"
  "slices"
  "sort"
  "strings"

  "github.com/samchon/ttsc/packages/lint/rule"
)

type graphRule struct {
  // bridge asks the JavaScript loaders of a check.
  bridge evidenceBridgeEdge
  // memory keeps their answers for the next check.
  memory evidenceMemory
}

func (graphRule) Name() string { return graphRuleName }

// UsesProjectInputReader declares the actual external-input read boundary.
// Native readers use the supplied generation reader; external bridges withdraw
// completeness because their independent module/input reads are not observed.
func (graphRule) UsesProjectInputReader() bool { return true }

func (graphRule) NeedsTypeChecker() bool { return false }

// Check builds artifact populations and checks each active claim's obligations.
//
// Claim populations are loaded first because a healthy empty population owes
// nothing; its references must not trigger unrelated reads or failures. Failed
// populations remain active, and their health prevents partial inventories from
// producing a false coverage result. TypeScript identities come from parsed
// declarations, while Markdown, Prisma and Swagger retain their own hierarchies.
//
// Inventory construction, address resolution and obligation evaluation are
// separate stages so selectors never invent declarations or decide identity.
// Successful publication reuses those inventories for editor hints; diagnostics
// and Program-cycle coordination remain owned by the host's project-rule API.
func (graph graphRule) Check(ctx *rule.ProjectContext) {
  // Without physical paths the matches below depend on links nobody confirms.
  cycle := &graphCycleState{Dependencies: graphDependencies{unknown: ctx.PhysicalSource == nil}}
  // SetState survives a later project finding and belongs only to this
  // Program cycle. File rules can therefore coordinate diagnostics even when
  // the graph itself fails, while Hints remains protected by the host's
  // passed-only publication gate.
  ctx.SetState(cycle)
  config, problems := graph.memory.configs.decode(ctx.Options)
  if len(problems) != 0 {
    reportProblems(ctx, problems)
    return
  }
  inputs := newGraphInputs(ctx.Inputs)
  defer inputs.base.release()
  session := evidenceSession{
    inputs: evidenceInputReader{host: inputs},
    bridge: graph.bridge,
    memory: graph.memory,
  }
  resolveGraphSeverities(&config, ctx.Severity)
  config = enabledGraphConfig(config)
  if len(config.Claims) == 0 {
    cycle.Corpus = graphCorpus{Config: config}
    return
  }
  root := evidenceProjectRoot(ctx.Identity)
  if root == "" {
    ctx.Report("Evidence graph could not resolve the project root. Run ttsc with a project config or explicit project root so project-relative evidence globs have one stable base.")
    return
  }
  info, err := session.inputs.Stat(root)
  if err != nil || !info.IsDir() {
    ctx.Report("Evidence graph project root '" + root + "' is not a readable directory. Fix the ttsc project identity before evaluating evidence globs.")
    return
  }
  projectKey := evidenceProjectKey(root, ctx.Identity)
  graph.memory.rounds.begin(projectKey)
  graph.memory.typescript.beginProjectCycle(projectKey)
  diagnostics := graphDiagnostics{}
  // Every population is anchored before anything is read, so a loader, a
  // diagnostic, and the corpus the editor receives all speak of one resolved
  // base rather than each re-deriving it from the author's spelling.
  resolveGraphBases(root, &config)

  // A claim with no selected own unit has nothing that can own an
  // acknowledgement. Materialize only claim-side populations first, so an
  // inactive claim cannot make its reference loaders perform work or report
  // diagnostics.
  sourcePaths := newTypeScriptSourcePaths(root, session.inputs)
  sourcePaths.physical = ctx.PhysicalSource
  typescript := map[string]*artifactInventory{}
  governed := map[string]bool{}
  tsClaimConfig := claimPopulationConfig(config, artifactTypeScript)
  cycle.Dependencies.include(tsClaimConfig, sourcePaths)
  extendTypeScriptInventoriesMatched(
    projectKey,
    ctx.Sources,
    tsClaimConfig,
    typescript,
    governed,
    sourcePaths,
    graph.memory.typescript,
  )
  markdownSnapshot := &markdownCapture{inputs: session.inputs, cache: graph.memory.markdown}
  markdownClaims, markdownClaimProblems := loadMarkdownInventories(
    claimPopulationConfig(config, artifactMarkdown),
    markdownSnapshot,
  )
  // Prisma parses one schema, so the files of a claim are not parsed without the
  // files a reference adds. Only a Prisma claim waits for that parse to know
  // whether it is active.
  settled := activeGraphConfig(withoutPrismaClaims(config), graphInventories{Markdown: markdownClaims, TypeScript: typescript})
  prismaConfig := prismaPopulationConfig(config, settled)
  prismaSnapshot := newPrismaCapture(session)
  prisma, prismaProblems := loadPrismaInventories(root, prismaConfig, prismaSnapshot)
  // A reference that failed may belong to a claim that turns out inactive, so
  // the claims are then judged by their own files. A refused schema costs a
  // second process here, because only the parser can say what those files hold.
  // The text spares it when a model stands in the files of every claim.
  prismaClaims, prismaClaimProblems := prisma, prismaProblems
  prismaClaimConfig := claimPopulationConfig(config, artifactPrisma)
  if len(prismaProblems) != 0 && !samePrismaPopulations(prismaClaimConfig, prismaConfig) &&
    !prismaSnapshot.provesClaims(prismaClaimConfig, prisma) {
    prismaClaims, prismaClaimProblems = loadPrismaInventories(root, prismaClaimConfig, prismaSnapshot)
  }
  diagnostics = append(
    diagnostics,
    typeScriptBaseProblems(
      tsClaimConfig,
      session.inputs,
      typescript,
    )...,
  )
  diagnostics = append(diagnostics, markdownClaimProblems...)
  // Governance is judged against the configuration as declared, before
  // activation drops a claim whose population materialized no unit of its
  // symbol kind. The question is whether an author put this file in a
  // population, and a claim that deactivated still declared one: judging after
  // activation silenced a file whose every declaration the author had
  // commented out, which is the shape the second repair clause exists for.
  // Because Pass 1 already scanned and marked every declared TypeScript claim
  // population before activation, only active local TypeScript references need
  // a second scan over ctx.Sources.
  declared := config
  config = withActivePrismaClaims(config, settled, prismaClaims)
  cycle.Pending = pendingGraphInputs(declared, config)
  if tsRefConfig := localTypeScriptReferenceConfig(config); len(tsRefConfig.Claims) != 0 {
    cycle.Dependencies.include(tsRefConfig, sourcePaths)
    extendTypeScriptInventoriesMatched(projectKey, ctx.Sources, tsRefConfig, typescript, governed, sourcePaths, graph.memory.typescript)
  }
  markdown, markdownProblems := loadMarkdownInventories(config, markdownSnapshot)
  if !samePrismaPopulations(prismaConfig, config) {
    // Only here did the claims' own load decide anything. When every
    // population stays, the first load has judged them all, and a relation the
    // claims cannot resolve among their own files is no fault of the schema.
    diagnostics = append(diagnostics, prismaClaimProblems...)
    prisma, prismaProblems = loadPrismaInventories(root, config, prismaSnapshot)
  }
  swagger, swaggerProblems := loadSwaggerInventories(root, config, session)
  diagnostics = append(diagnostics, markdownProblems...)
  diagnostics = append(diagnostics, prismaProblems...)
  diagnostics = append(diagnostics, swaggerProblems...)
  diagnostics = append(diagnostics, unreadableTypeScriptTags(typescript, governed, declared)...)
  inventories := graphInventories{Markdown: markdown, Prisma: prisma, Swagger: swagger, TypeScript: typescript}
  evalDigest := graphEvaluationDigest(root, ctx.Severity, ctx.Options, diagnostics, inventories)
  inputs.base.keepFiles()
  evalDiagnostics, proof, hit := graph.memory.evaluations.lookup(projectKey, evalDigest)
  if !hit || !proof.stands(projectKey, ctx, inputs.base, graph.memory.typescript) {
    loader := newTypeScriptLoaderWithSources(root, typescript, ctx.Sources, session.inputs)
    loader.projectKey = projectKey
    loader.typescriptCache = graph.memory.typescript
    loader.diskCache = graph.memory.diskTypeScript
    loader.physical = ctx.PhysicalSource
    loader.target = ctx.ResolvedModule
    evalDiagnostics = nil
    trace := inputs.recorded(func() {
      states, stateProblems := materializeClaimStates(config, inventories, loader)
      evalDiagnostics = append(evalDiagnostics, stateProblems...)
      evalDiagnostics = append(evalDiagnostics, evaluateEvidenceGraph(states, loader)...)
    })
    proof = newGraphEvaluationProof(trace, loader.modules, ctx)
    graph.memory.evaluations.store(projectKey, evalDigest, evalDiagnostics, proof)
  }
  cycle.Dependencies.modules = &loadedModules{indexed: proof.indexed, names: proof.names}
  cycle.Dependencies.unknown = cycle.Dependencies.unknown || inputs.unrepeatable
  diagnostics = append(diagnostics, evalDiagnostics...)
  diagnostics.report(ctx)
  if len(diagnostics) == 0 {
    // Published only on a clean evaluation, because the host reads state
    // from a rule that passed and reporting anything marks this one failed
    // (`collectProjectHints` in `linthost/hints.go` skips a rule whose status is
    // not passed, and `projectReporter` in `linthost/project_engine.go` marks a
    // rule failed once it reports).
    // Setting it unconditionally would not widen the gate; it would only
    // hide where the gate is.
    inventories.TypeScript = nil
    cycle.Corpus = graphCorpus{Config: config, graphInventories: inventories}
  }
}

func init() {
  rule.RegisterProject(graphRule{bridge: nativeEvidenceBridgeEdge(), memory: newEvidenceMemory()})
}

func evidenceProjectKey(root string, identity rule.ProjectIdentity) string {
  if identity.PhysicalConfigPath == "" {
    return root
  }
  return root + "\x00" + identity.PhysicalConfigPath
}

func evidenceProjectRoot(identity rule.ProjectIdentity) string {
  for _, candidate := range []string{
    identity.PhysicalProjectRoot,
    identity.LogicalProjectRoot,
    identity.ExplicitProjectRoot,
    identity.InvocationCwd,
  } {
    if candidate == "" {
      continue
    }
    absolute, err := filepath.Abs(candidate)
    if err == nil {
      return filepath.Clean(absolute)
    }
  }
  return ""
}

// claimPopulationConfig removes every reference and other artifact kind from
// the loader input used to decide activation.
//
// This is a loading boundary, not merely an evaluation filter: a claim cannot
// become inactive because a failed reference was inspected before the claim's
// own selected host population was known.
func claimPopulationConfig(
  config graphConfig,
  kind artifactKind,
) graphConfig {
  claims := make([]claimSpec, 0, len(config.Claims))
  for _, claim := range config.Claims {
    if claim.Type != kind {
      continue
    }
    claim.References = nil
    claims = append(claims, claim)
  }
  return graphConfig{Claims: claims}
}

// localTypeScriptReferenceConfig extracts only non-package TypeScript
// references from active claims so the second Program scan never re-matches
// claim globs that Pass 1 already scanned.
func localTypeScriptReferenceConfig(config graphConfig) graphConfig {
  var claims []claimSpec
  for _, claim := range config.Claims {
    var refs []referenceSpec
    for _, reference := range claim.References {
      if reference.Type == artifactTypeScript && reference.Package == "" {
        refs = append(refs, reference)
      }
    }
    if len(refs) == 0 {
      continue
    }
    claims = append(claims, claimSpec{
      Index:      claim.Index,
      Level:      claim.Level,
      References: refs,
    })
  }
  return graphConfig{Claims: claims}
}

// withoutPrismaClaims keeps the claims whose own population needs no schema.
func withoutPrismaClaims(config graphConfig) graphConfig {
  claims := make([]claimSpec, 0, len(config.Claims))
  for _, claim := range config.Claims {
    if claim.Type != artifactPrisma {
      claims = append(claims, claim)
    }
  }
  config.Claims = claims
  return config
}

// prismaPopulationConfig selects every Prisma population that can still take
// part: the Prisma claims, and the Prisma references of these claims and of the
// claims already settled as active.
func prismaPopulationConfig(config graphConfig, settled graphConfig) graphConfig {
  active := claimIndexes(settled)
  claims := []claimSpec{}
  for _, claim := range config.Claims {
    if claim.Type != artifactPrisma && !active[claim.Index] {
      continue
    }
    references := []referenceSpec{}
    for _, reference := range claim.References {
      if reference.Type == artifactPrisma {
        references = append(references, reference)
      }
    }
    if claim.Type != artifactPrisma && len(references) == 0 {
      continue
    }
    claim.References = references
    claims = append(claims, claim)
  }
  config.Claims = claims
  return config
}

// withActivePrismaClaims completes the settled claims with the Prisma claims
// that own a selected unit, in their declared order.
func withActivePrismaClaims(
  config graphConfig,
  settled graphConfig,
  prisma map[string]*artifactInventory,
) graphConfig {
  kept := claimIndexes(settled)
  active := make([]claimSpec, 0, len(config.Claims))
  for _, claim := range config.Claims {
    if kept[claim.Index] || claim.Type == artifactPrisma && !claimIsInactive(claim, prisma) {
      active = append(active, claim)
    }
  }
  config.Claims = active
  return config
}

func claimIndexes(config graphConfig) map[int]bool {
  indexes := map[int]bool{}
  for _, claim := range config.Claims {
    indexes[claim.Index] = true
  }
  return indexes
}

// samePrismaPopulations reports whether two selections of one configuration
// load the same Prisma populations, so that one load answers for both.
func samePrismaPopulations(left graphConfig, right graphConfig) bool {
  return slices.Equal(prismaPopulations(left), prismaPopulations(right))
}

// prismaPopulations names each population by its claim and reference. The own
// population of a claim has no reference.
func prismaPopulations(config graphConfig) [][2]int {
  populations := [][2]int{}
  for _, claim := range config.Claims {
    if claim.Type == artifactPrisma {
      populations = append(populations, [2]int{claim.Index, -1})
    }
    for _, reference := range claim.References {
      if reference.Type == artifactPrisma {
        populations = append(populations, [2]int{claim.Index, reference.Index})
      }
    }
  }
  return populations
}

// activeGraphConfig omits healthy claim populations that contain no own unit
// selected by the claim's symbol set.
//
// TypeScript, Prisma, and Markdown are the three claim-capable artifact kinds.
// A healthy zero-file match is empty and therefore inactive, including when a
// typo caused it. An unhealthy population stays active because failed input
// cannot prove the selected population is empty.
//
// Health is the whole test, and a declared root that is not a directory is one
// of the things it now answers for every kind rather than for two of them.
// Asking baseDirectoryProblem again here kept a TypeScript claim alive
// on a fact this function then had no way to report, which is how a bad root
// came to be answered with a glob diagnostic.
func activeGraphConfig(
  config graphConfig,
  inventories graphInventories,
) graphConfig {
  active := make([]claimSpec, 0, len(config.Claims))
  for _, claim := range config.Claims {
    if claimIsInactive(claim, inventories.of(claim.Type)) {
      continue
    }
    active = append(active, claim)
  }
  config.Claims = active
  return config
}

func claimIsInactive(
  claim claimSpec,
  inventories map[string]*artifactInventory,
) bool {
  paths := matchingInventoryPaths(inventories, claim.Base, claim.Files)
  if !populationIsHealthy(inventories, claim.Base, paths) {
    return false
  }
  for _, path := range paths {
    for _, unit := range inventories[path].Units {
      if unit.Hidden == "" && claim.Symbols.contains(unit.Symbol) {
        return false
      }
    }
  }
  return true
}

func materializeClaimStates(
  config graphConfig,
  materialized graphInventories,
  loader *typeScriptLoader,
) ([]claimState, graphDiagnostics) {
  states := make([]claimState, 0, len(config.Claims))
  problems := graphDiagnostics{}
  for _, claim := range config.Claims {
    severity := claim.Level
    inventories := materialized.of(claim.Type)
    paths := matchingInventoryPaths(inventories, claim.Base, claim.Files)
    state := claimState{
      Spec:           claim,
      Paths:          paths,
      Healthy:        populationIsHealthy(inventories, claim.Base, paths),
      OutsideCarrier: map[string]bool{},
    }
    carrierPaths := map[string]bool{}
    if len(claim.ExclusionCarriers.Patterns) != 0 {
      // The carriers narrow the claim's own population and never widen
      // it, so a pattern matching a file this claim does not select
      // contributes nothing and leaves the set empty.
      claimPaths := map[string]bool{}
      for _, path := range paths {
        claimPaths[path] = true
      }
      for _, carrier := range matchingInventoryPaths(inventories, claim.Base, claim.ExclusionCarriers) {
        if claimPaths[carrier] {
          carrierPaths[carrier] = true
        }
      }
      // A carrier set that selects nothing would silently refuse every
      // exclusion the claim writes, so the misspelling is reported where
      // it was made rather than as a placement finding on each tag.
      if len(carrierPaths) == 0 && len(paths) != 0 {
        problems = problems.add(
          severity,
          claimLabel(claim)+" declares evidenceExcludeCarriers "+describePopulation(claim.Base, claim.ExclusionCarriers)+", which selects none of its "+decimal(len(paths))+" claim file(s). Point the patterns at a file this claim already selects, or drop the property to accept an exclusion anywhere in the population.",
        )
      }
    }
    // No claim-side empty-match diagnostic belongs here. A claim arrives
    // already active, which means it either selected a host — so it matched a
    // path — or its population is unhealthy, and an unhealthy one is reported
    // at its own cause by the loader that failed. The message removed from this
    // spot told the author to fix globs that were fine, and the only state that
    // ever reached it was a TypeScript root that did not resolve, which now
    // says so itself.
    hostsByID := map[string]bool{}
    declaredByID := map[string]bool{}
    reviewed := map[*evidenceReview]bool{}
    insideCarrier := map[string]bool{}
    for _, path := range paths {
      for _, unit := range inventories[path].Units {
        if unit.Hidden != "" ||
          !claim.Symbols.contains(unit.Symbol) ||
          hostsByID[unit.ID] {
          continue
        }
        hostsByID[unit.ID] = true
        state.Hosts = append(state.Hosts, unit)
      }
      // One physical file can occupy two of this claim's paths. A hard link is
      // a second directory entry for one file and a single walk enumerates
      // both, and the Prisma loader then gives both inventories the same
      // declaration object rather than a copy each, because one citation is one
      // obligation wherever it is read from. Appending each list would count
      // that citation twice, and every duplicate and conflict rule downstream
      // would then name a repair the author cannot perform: the two are one
      // tag, on one line. The hosts just above are collapsed for the same
      // reason.
      for _, declaration := range inventories[path].Declarations {
        if declaredByID[declaration.ID] {
          continue
        }
        declaredByID[declaration.ID] = true
        state.Declarations = append(state.Declarations, declaration)
      }
      // Reviews travel beside declarations and never among them. They carry no
      // obligation of their own; they are looked up by host and target when a
      // reference demands one. They are collapsed by object rather than by ID
      // because a review has no identity of its own, and the duplication being
      // removed is exactly one object reached twice. No message depends on it:
      // `newReviewLedger` keeps the first review for a key and a repeat of the
      // same object changes nothing it answers. What this keeps is the list
      // being the union its name says it is, so a later reader that counts
      // reviews rather than looking one up is not counting names of files.
      for _, review := range inventories[path].Reviews {
        if reviewed[review] {
          continue
        }
        reviewed[review] = true
        state.Reviews = append(state.Reviews, review)
      }
      if carrierPaths[path] {
        for _, declaration := range inventories[path].Declarations {
          insideCarrier[declaration.ID] = true
        }
      }
    }
    // A declaration is outside the carriers only when no path carrying it is a
    // carrier. Deciding that per path would put one tag in two places at once
    // for a file the claim selects under two names, and report the placement of
    // whichever name it read second.
    if len(claim.ExclusionCarriers.Patterns) != 0 {
      for _, declaration := range state.Declarations {
        if !insideCarrier[declaration.ID] {
          state.OutsideCarrier[declaration.ID] = true
        }
      }
    }
    sortUnits(state.Hosts)
    for _, reference := range claim.References {
      severity := reference.Level
      referenceInventories := materialized.of(reference.Type)
      if reference.Type == artifactTypeScript && reference.entrySelected() {
        entryState, entryProblems := materializeEntryReference(
          claim,
          reference,
          loader,
        )
        problems = problems.add(severity, entryProblems...)
        state.References = append(state.References, entryState)
        continue
      }
      if reference.Type == artifactTypeScript && reference.Package != "" {
        packageState, packageProblems := materializePackageGlobReference(
          claim,
          reference,
          loader,
        )
        problems = problems.add(severity, packageProblems...)
        state.References = append(state.References, packageState)
        continue
      }
      if reference.Type == artifactTypeScript {
        if reference.Rooted {
          rootedState, rootedProblems := materializeRootedTypeScriptReference(claim, reference, loader)
          problems = problems.add(severity, rootedProblems...)
          state.References = append(state.References, rootedState)
          continue
        }
        localState, localProblems := materializeLocalTypeScriptReference(
          claim,
          reference,
          referenceInventories,
          loader,
        )
        problems = problems.add(severity, localProblems...)
        state.References = append(state.References, localState)
        continue
      }
      referencePaths := matchingReferencePaths(
        referenceInventories,
        reference,
      )
      referenceState := referenceState{
        Spec:         reference,
        Paths:        referencePaths,
        UnitsByScope: map[string][]*evidenceUnit{},
        Healthy:      populationIsHealthy(referenceInventories, reference.Base, referencePaths),
      }
      if len(referencePaths) == 0 && referenceState.Healthy {
        problems = problems.add(
          severity,
          claimLabel(claim)+" "+referenceLabel(reference)+" matched no "+string(reference.Type)+" files for "+describePopulation(reference.Base, reference.Files)+". Fix the reference globs or the root they resolve against; this obligation cannot materialize evidence units without files.",
        )
      }
      selectedInventoryProblem := false
      availableUnits := map[string]*evidenceUnit{}
      selectedUnits := map[string]bool{}
      for _, path := range referencePaths {
        for _, inventoryProblem := range referenceInventories[path].Problems {
          if inventoryProblem.Symbol == "*" ||
            reference.Symbols.contains(inventoryProblem.Symbol) {
            selectedInventoryProblem = true
          }
        }
        for _, unit := range referenceInventories[path].Units {
          // A withdrawn declaration is not an obligation and not an
          // aggregate scope either, so it never enters the map that
          // promotes ancestors. It is still recorded, so a citation
          // naming it is answered with the tag rather than with a
          // target that appears not to exist.
          if unit.Hidden != "" {
            if !selectedUnits[unit.ID] {
              selectedUnits[unit.ID] = true
              referenceState.Hidden = append(
                referenceState.Hidden,
                unit,
              )
            }
            continue
          }
          availableUnits[unit.ID] = unit
          if !reference.Symbols.contains(unit.Symbol) ||
            selectedUnits[unit.ID] {
            continue
          }
          selectedUnits[unit.ID] = true
          referenceState.Units = append(referenceState.Units, unit)
        }
      }
      referenceState.closeScopes(slices.Collect(maps.Values(availableUnits)))
      if len(referencePaths) != 0 &&
        len(referenceState.Units) == 0 &&
        referenceState.Healthy &&
        !selectedInventoryProblem {
        problems = problems.add(
          severity,
          claimLabel(claim)+" "+referenceLabel(reference)+" matched "+decimal(len(referencePaths))+" file(s) but found no selected evidence units ("+reference.Symbols.names()+"). Select symbol kinds present in those files or correct the reference globs.",
        )
      }
      state.References = append(state.References, referenceState)
    }
    states = append(states, state)
  }
  return states, problems
}

// declarationEligibleForClaim keeps ownership evidence on the selected host
// while allowing an intentional exclusion to live on a claim-file carrier.
func declarationEligibleForClaim(
  declaration *evidenceDeclaration,
  claim claimSpec,
) bool {
  if claim.Symbols.intersects(declaration.Hosts) {
    return true
  }
  return declaration.Tag == tagExclude && declaration.ExclusionCarrier
}

// hiddenTargetProblem names the documentation tag that withdrew a cited
// declaration.
//
// The repair is the author's either way, and which repair is right depends on
// which of the two statements is wrong — the tag or the citation — so the
// message states both rather than choosing.
func hiddenTargetProblem(
  declaration *evidenceDeclaration,
  hidden *evidenceUnit,
  context string,
) string {
  return "Hidden evidence target '" + displayTarget(declaration.Target) + "' at " + declaration.location() + " for " + context + ": " + hidden.Readable + " at " + hidden.location() + " carries '" + hidden.Hidden + "' in its documentation comment, which removes it from the evidence population along with everything nested inside it. Remove the tag if the declaration is public contract, or drop this citation if it is not. Do not remove '" + hidden.Hidden + "' from the target to make this citation legal." + untrueTagWarning
}

func declarationResolutionUncertain(owners []claimState) bool {
  for _, owner := range owners {
    for _, reference := range owner.References {
      if !reference.Healthy {
        return true
      }
    }
  }
  return false
}

// codeResolutionUncertain is the same question for an inline link, which any
// claim's TypeScript reference can answer and no other artifact can.
func codeResolutionUncertain(states []claimState) bool {
  for _, state := range states {
    for _, reference := range state.References {
      if reference.Spec.Type == artifactTypeScript && !reference.Healthy {
        return true
      }
    }
  }
  return false
}

// describeUnits lists the units one ambiguous target matches, in an order that
// no map decides.
func describeUnits(units map[string]*evidenceUnit) string {
  descriptions := make([]string, 0, len(units))
  for _, unit := range units {
    descriptions = append(descriptions, unit.Readable+" at "+unit.location())
  }
  sort.Strings(descriptions)
  return strings.Join(descriptions, "; ")
}

// firstUnit returns the unit of the smallest ID. The units are not empty.
func firstUnit(units map[string]*evidenceUnit) *evidenceUnit {
  return units[slices.Min(slices.Collect(maps.Keys(units)))]
}

func matchingReferencePaths(
  inventories map[string]*artifactInventory,
  reference referenceSpec,
) []string {
  if reference.Type != artifactSwagger {
    return matchingInventoryPaths(inventories, reference.Base, reference.Files)
  }
  // Every configured source has an inventory, readable or not.
  return []string{reference.Source}
}

// matchingInventoryPaths selects the files one population owns.
//
// Matching runs against the base-relative path rather than against the key,
// which is what keeps a pattern written as `requirements/**/*.md` meaning the
// same thing whether its root is the project or a directory two levels above
// it. An address composed for another base is skipped outright, so a file
// loaded for one root is never offered to a population that cannot address it.
func matchingInventoryPaths(
  inventories map[string]*artifactInventory,
  base populationBase,
  globs globSet,
) []string {
  paths := []string{}
  for key := range inventories {
    relative, owned := base.relativeOf(key)
    if !owned || !globs.matches(relative) {
      continue
    }
    paths = append(paths, key)
  }
  sort.Strings(paths)
  return paths
}

func sortUnits(units []*evidenceUnit) {
  sort.Slice(units, func(left int, right int) bool {
    if units[left].Target != units[right].Target {
      return units[left].Target < units[right].Target
    }
    return units[left].ID < units[right].ID
  })
}

func claimLabel(claim claimSpec) string {
  label := "Claim " + decimal(claim.Index+1)
  if claim.Name != "" {
    label += " ('" + claim.Name + "')"
  }
  return label
}

func referenceLabel(reference referenceSpec) string {
  if reference.Type == artifactSwagger {
    return "reference " + decimal(reference.Index+1) + " (swagger operations)"
  }
  return "reference " + decimal(reference.Index+1) + " (" + string(reference.Type) + ", symbols: " + reference.Symbols.names() + ")"
}

func declarationObligationContext(owners []claimState) string {
  groups := make([]string, 0, len(owners))
  for _, owner := range owners {
    references := make([]string, 0, len(owner.Spec.References))
    for _, reference := range owner.Spec.References {
      references = append(references, referenceLabel(reference))
    }
    groups = append(
      groups,
      claimLabel(owner.Spec)+" across "+strings.Join(references, ", "),
    )
  }
  return strings.Join(groups, "; ")
}

func reportProblems(ctx *rule.ProjectContext, problems []string) {
  sort.Strings(problems)
  previous := ""
  for _, problem := range problems {
    if problem == previous {
      continue
    }
    ctx.Report(problem)
    previous = problem
  }
}
