package linthost

import (
  "bytes"
  "context"
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "sort"
  "sync"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
  "github.com/samchon/ttsc/packages/ttsc/driver/atomicfile"
  "github.com/samchon/ttsc/packages/ttsc/driver/globalinputs"
)

// Format 7 includes resolved rule policy (entries, options, ignores, and
// selectors) in ConfigHash and resolves unknown directive rules against the
// engine's registry rather than only the process-wide built-in registry.
//
// Format 6 names the package of each declaration that a type finding rests on,
// for the reason of format 5 (#3807).
//
// Format 5 names what the Program resolved each specifier to that an observed
// rule asked for. A finding of an older state may rest on such an answer without
// naming it, and would pass for one that stands (#3794). Since format 4 the
// private build information of a state proves the binding of each ambiguous name
// (#3225).
const lintIncrementalStateFormat = 7

// persistedLintState holds the findings of one check. The files a later check
// must lint again are those that moved since its build information, so the
// state names that information by digest and serves no other.
type persistedLintState struct {
  Format     int    `json:"format"`
  ConfigHash string `json:"configHash"`
  BuildInfo  string `json:"buildInfo"`
  // Files is keyed by the file name as the Program spells it. A path key can
  // fold the letter case, which rules and config patterns read.
  Files map[string]persistedFileLint `json:"files"`
  // Links are the ones the findings were made under. A project without links
  // stores none.
  Links *pathLinks `json:"links,omitempty"`
}

type persistedFileLint struct {
  FileVersion string `json:"fileVersion"`
  // Details is the digest of what importers see of the file beyond its
  // declaration output. It is empty for a declaration file and while no rule
  // reads types.
  Details               string                    `json:"details,omitempty"`
  ResolvedReferences    []string                  `json:"resolvedReferences,omitempty"`
  MissingReference      bool                      `json:"missingReference,omitempty"`
  Ignored               bool                      `json:"ignored,omitempty"`
  AstFindings           []persistedFinding        `json:"astFindings,omitempty"`
  TypeFindings          []persistedFinding        `json:"typeFindings,omitempty"`
  TypeFindingsValid     bool                      `json:"typeFindingsValid,omitempty"`
  TypePackages          []packageAnswer           `json:"typePackages,omitempty"`
  HasTypeRules          bool                      `json:"hasTypeRules,omitempty"`
  HasObservedRules      bool                      `json:"hasObservedRules,omitempty"`
  HasUncacheableRules   bool                      `json:"hasUncacheableRules,omitempty"`
  ObservedFindings      []persistedFinding        `json:"observedFindings,omitempty"`
  ObservedTargets       []persistedObservedTarget `json:"observedTargets,omitempty"`
  ObservedModules       []moduleAnswer            `json:"observedModules,omitempty"`
  ObservedUnwatched     bool                      `json:"observedUnwatched,omitempty"`
  UnknownDirectiveRules []string                  `json:"unknownDirectiveRules,omitempty"`
}

type persistedObservedTarget struct {
  Query string `json:"query"`
  Path  string `json:"path,omitempty"`
  OK    bool   `json:"ok,omitempty"`
}

type persistedFinding struct {
  Rule               string                          `json:"rule"`
  Severity           Severity                        `json:"severity"`
  Pos                int                             `json:"pos"`
  End                int                             `json:"end"`
  Message            string                          `json:"message"`
  IsFormat           bool                            `json:"isFormat,omitempty"`
  Tags               []publicrule.DiagnosticTag      `json:"tags,omitempty"`
  RelatedInformation []publicrule.RelatedInformation `json:"relatedInformation,omitempty"`
  Fix                []TextEdit                      `json:"fix,omitempty"`
  Suggestions        []Suggestion                    `json:"suggestions,omitempty"`
}

type incrementalCheckSession struct {
  dir              string
  logicalBuildInfo string
  // buildInfo is the digest of the build information in dir.
  buildInfo string
  // storedBuildInfo and storedState are the files of dir as this check read
  // them. A check that ends with the same content does not write them again.
  storedBuildInfo, storedState []byte
  prog                         *program

  engine         *Engine
  configHash     string
  canPersistLint bool
  fileVersions   map[shimtspath.PathKey]string
  fileRefs       map[shimtspath.PathKey]resolvedRefSnapshot
  // details holds persistedFileLint.Details of the files known so far.
  details map[shimtspath.PathKey]string
}

type resolvedRefSnapshot struct {
  keys    []string
  missing bool
}

// prepareIncrementalCheck seeds a one-shot check invocation with persisted
// TypeScript build information and per-file lint state from opts.checkIncrementalDir.
// Reading from the private directory bypasses the compiler's observed host VFS so
// transient incremental artifacts never enter check observations.
func prepareIncrementalCheck(opts *subcommandOpts, prog *program, rules RuleResolver, engine *Engine) *incrementalCheckSession {
  if opts == nil || opts.checkIncrementalDir == "" || prog == nil || prog.tsProgram == nil {
    return nil
  }
  logicalBuildInfo := filepath.Join(opts.cwd, ".ttsc-lint-check.tsbuildinfo")
  buildInfoPath := filepath.Join(opts.checkIncrementalDir, "check.tsbuildinfo")
  buildInfoBytes, _ := os.ReadFile(buildInfoPath)
  loadedBuildInfo := prog.incremental.LoadBuildInfo(prog.parsed, prog.tsProgram.Host(), logicalBuildInfo, buildInfoBytes)
  prog.retainIncremental = true

  configHash, configStable := lintIncrementalConfigHash(opts, prog, rules, engine)
  session := &incrementalCheckSession{
    dir:              opts.checkIncrementalDir,
    logicalBuildInfo: logicalBuildInfo,
    buildInfo:        digestIncrementalFile(buildInfoBytes),
    storedBuildInfo:  buildInfoBytes,
    prog:             prog,
    engine:           engine,
    configHash:       configHash,
    canPersistLint:   configStable,
    fileVersions:     map[shimtspath.PathKey]string{},
    fileRefs:         map[shimtspath.PathKey]resolvedRefSnapshot{},
    details:          map[shimtspath.PathKey]string{},
  }
  if !configStable {
    return session
  }

  prog.fileCache = &residentFileLintCache{}
  prog.fileCache.prepare(engine, opts.cwd)
  if prog.importTargets == nil {
    prog.importTargets = newImportTargets()
    prog.importTargets.inputs = prog.inputReader
  }

  // Record every non-bundled source's version and resolved references once. The
  // text alone does not say whether the file is a module: a package.json decides
  // it for a file without an import or export, and a rule reads the scope of a
  // script differently (samchon/ttsc#2930).
  for _, sf := range prog.tsProgram.SourceFiles() {
    if sf == nil || isBundledSourceFile(sf) {
      continue
    }
    key := sf.PathKey()
    sum := sha256.Sum256([]byte(sf.Text()))
    session.fileVersions[key] = hex.EncodeToString(sum[:])
    if sf.ExternalModuleIndicator != nil {
      session.fileVersions[key] += " module"
    }
    session.fileRefs[key] = snapshotResolvedReferences(prog.tsProgram, sf)
  }

  if !loadedBuildInfo {
    return session
  }

  statePath := filepath.Join(opts.checkIncrementalDir, "lint-state.json")
  rawState, err := os.ReadFile(statePath)
  if err != nil || len(rawState) == 0 {
    return session
  }
  session.storedState = rawState
  var persisted persistedLintState
  if err := json.Unmarshal(rawState, &persisted); err != nil {
    return session
  }
  if persisted.Format != lintIncrementalStateFormat || persisted.ConfigHash != configHash ||
    persisted.BuildInfo != session.buildInfo || persisted.Files == nil {
    return session
  }

  // Pre-populate the file cache for unchanged source files. An edited file keeps
  // the digest of its old details for the comparison below. The cache drops the
  // entries of moved sources itself once the cycle knows where the files are.
  prog.fileCache.links = persisted.Links
  changedOrNew := map[*shimast.SourceFile]struct{}{}
  var remapped []shimtspath.PathKey
  edited := map[*shimast.SourceFile]string{}
  // A source whose name changed in letter case is the same file to its importers,
  // so its old details are found by the path key.
  detailsByKey := sync.OnceValue(func() map[shimtspath.PathKey]string {
    details := make(map[shimtspath.PathKey]string, len(persisted.Files))
    for name, saved := range persisted.Files {
      details[shimcompiler.ProgramPathKey(prog.tsProgram, shimtspath.RootedFilePath(name))] = saved.Details
    }
    return details
  })
  for _, sf := range prog.tsProgram.SourceFiles() {
    if sf == nil || isBundledSourceFile(sf) {
      continue
    }
    key := sf.PathKey()
    saved, ok := persisted.Files[string(sf.FileName())]
    if !ok || saved.FileVersion != session.fileVersions[key] {
      changedOrNew[sf] = struct{}{}
      if ok {
        edited[sf] = saved.Details
      } else if details, renamed := detailsByKey()[key]; renamed {
        edited[sf] = details
      }
      continue
    }
    session.details[key] = saved.Details
    refs := session.fileRefs[key]
    if saved.MissingReference || refs.missing || !slices.Equal(saved.ResolvedReferences, refs.keys) {
      changedOrNew[sf] = struct{}{}
      remapped = append(remapped, key)
    }
    entry := cachedFileLint{
      ignored:             saved.Ignored,
      astFindings:         hydrateFindings(sf, saved.AstFindings),
      hasTypeRules:        saved.HasTypeRules,
      hasObservedRules:    saved.HasObservedRules,
      hasUncacheableRules: saved.HasUncacheableRules,
      observedUnwatched:   saved.ObservedUnwatched,
    }
    if saved.TypeFindingsValid && (programModules{prog.tsProgram}).packagesStand(saved.TypePackages) {
      entry.typeFindings = hydrateFindings(sf, saved.TypeFindings)
      entry.typeFindingsValid = true
      entry.typePackages = saved.TypePackages
    }
    if len(saved.UnknownDirectiveRules) > 0 {
      entry.directives = &lintInlineDirectives{
        records:     []lintDirectiveRecord{{ruleList: slices.Clone(saved.UnknownDirectiveRules)}},
        summaryOnly: true,
      }
    } else {
      entry.directives = &lintInlineDirectives{summaryOnly: true}
    }
    if saved.HasObservedRules && !saved.ObservedUnwatched {
      allMatch := programModules{prog.tsProgram}.stand(sf, saved.ObservedModules)
      targets := make([]*importTarget, 0, len(saved.ObservedTargets))
      for _, savedTarget := range saved.ObservedTargets {
        if savedTarget.Query == "" {
          allMatch = false
          break
        }
        resolved := prog.importTargets.resolve(savedTarget.Query)
        if resolved.ok != savedTarget.OK || resolved.path != savedTarget.Path {
          allMatch = false
          break
        }
        targets = append(targets, resolved)
      }
      if allMatch {
        entry.observedFindings = hydrateFindings(sf, saved.ObservedFindings)
        entry.observedTargets = targets
        entry.observedModules = saved.ObservedModules
        entry.observedIndex = prog.importTargets
        entry.observedVersion = prog.importTargets.version
      } else {
        // The findings are gone. A check that leaves this file to another
        // workspace package must not save it as one without findings
        // (samchon/ttsc#2930).
        entry.observedUnwatched = true
      }
    }
    prog.fileCache.store(sf, entry)
  }

  // Affected files are computed lazily after programDiagnostics settles the
  // upstream incremental comparison. A query that compared nothing, as one that
  // stops at a syntax error, does not say which files the changes reach.
  //
  // That comparison reads declaration output, which leaves out some of what
  // importers see. An edited file with other details reaches them here, as in a
  // resident check (samchon/ttsc#2929).
  affectedFiles := func() affectedFileSet {
    if !prog.incremental.Settled() || prog.incremental.CheckedWholeProgram() {
      return allFilesAffected()
    }
    affected := make(map[*shimast.SourceFile]struct{}, len(changedOrNew)+len(prog.incremental.CheckedPaths()))
    for sf := range changedOrNew {
      affected[sf] = struct{}{}
    }
    // The private snapshot owns the name and mode proof. A swap of two
    // targets keeps refs.keys identical, but withdraws the owner's signature
    // and reaches importers through the compiler's affected file walk. When
    // that walk stops early by option, finish the lint closure here (#3225).
    moved := slices.Clone(remapped)
    directOnly := prog.tsProgram.Options().AssumeChangesOnlyAffectDirectDependencies.IsTrue()
    for _, key := range prog.incremental.CheckedPaths() {
      if sf := prog.tsProgram.GetSourceFileByPath(key); sf != nil {
        affected[sf] = struct{}{}
        if directOnly && len(session.fileRefs[key].keys) > 1 {
          moved = append(moved, key)
        }
      }
    }
    session.digestDetails(slices.Collect(maps.Keys(edited)))
    for sf, before := range edited {
      if key := sf.PathKey(); session.details[key] != before {
        moved = append(moved, key)
      }
    }
    if !session.reachImporters(moved, affected) {
      return allFilesAffected()
    }
    return affectedFileSet{files: affected}
  }
  // An affected file that this check leaves to another workspace package must not
  // be saved with the findings of its old types.
  prog.affectedFn = func() affectedFileSet {
    affected := affectedFiles()
    prog.fileCache.invalidateAffectedTypeFindings(affected)
    return affected
  }
  return session
}

// digestDetails completes details for files if a rule of the check reads types.
// The digest of an unchanged file came with its findings, so a later check walks
// only the files that were edited. The declaration output of a declaration file
// is its text, which hides nothing.
func (s *incrementalCheckSession) digestDetails(files []*shimast.SourceFile) {
  if !s.engine.hasTypeScopedRules {
    return
  }
  var unknown []*shimast.SourceFile
  for _, sf := range files {
    if _, known := s.details[sf.PathKey()]; !known && !sf.IsDeclarationFile {
      unknown = append(unknown, sf)
    }
  }
  digests := make([]string, len(unknown))
  index := make([]int, len(unknown))
  for i := range index {
    index[i] = i
  }
  withComments := s.prog.tsProgram.Options().RemoveComments.IsTrue()
  parallelEach(s.prog.tsProgram, index, func(i int) {
    digests[i] = digestIncrementalFile([]byte(declarationDetails(unknown[i], withComments)))
  })
  for i, sf := range unknown {
    s.details[sf.PathKey()] = digests[i]
  }
}

// reachImporters adds moved and every file that imports one of them, directly or
// through others, to affected. It reports false if a file on the way declares
// something for the whole Program, which reaches files without a reference.
func (s *incrementalCheckSession) reachImporters(moved []shimtspath.PathKey, affected map[*shimast.SourceFile]struct{}) bool {
  if len(moved) == 0 {
    return true
  }
  importers := map[shimtspath.PathKey][]shimtspath.PathKey{}
  for importer, refs := range s.fileRefs {
    for _, target := range refs.keys {
      key := shimtspath.PathKey(target)
      importers[key] = append(importers[key], importer)
    }
  }
  reached := map[shimtspath.PathKey]struct{}{}
  for queue := moved; len(queue) > 0; {
    key := queue[len(queue)-1]
    queue = queue[:len(queue)-1]
    if _, seen := reached[key]; seen {
      continue
    }
    reached[key] = struct{}{}
    sf := s.prog.tsProgram.GetSourceFileByPath(key)
    if sf == nil {
      continue
    }
    if globalinputs.AffectsProgramWideTypes(sf) {
      return false
    }
    affected[sf] = struct{}{}
    queue = append(queue, importers[key]...)
  }
  return true
}

// finish atomically persists build information and per-file lint state that
// differ from the stored ones into the caller-owned private directory. Errors are ignored so
// incremental-cache IO cannot alter check diagnostics or exit status. A check
// whose changes nothing compared, or whose build information could not be
// stored, leaves the state of the last stored check as it is.
func (s *incrementalCheckSession) finish() {
  if s == nil || s.prog == nil || s.prog.tsProgram == nil || !s.prog.incremental.Settled() {
    return
  }
  data, err := s.prog.incremental.WriteBuildInfo(context.Background(), s.logicalBuildInfo)
  if err != nil {
    return
  }
  // No data says that the stored build information still describes the Program.
  if len(data) > 0 && !bytes.Equal(data, s.storedBuildInfo) {
    if atomicfile.Write(filepath.Join(s.dir, "check.tsbuildinfo"), data) != nil {
      return
    }
    s.buildInfo = digestIncrementalFile(data)
  }
  if !s.canPersistLint || s.prog.fileCache == nil {
    return
  }
  if s.prog.inputReader != nil {
    s.prog.inputReader.mu.Lock()
    incomplete := s.prog.inputReader.incomplete
    s.prog.inputReader.mu.Unlock()
    if incomplete {
      return
    }
  }
  sources := make([]*shimast.SourceFile, 0, len(s.fileVersions))
  for _, sf := range s.prog.tsProgram.SourceFiles() {
    if sf != nil && !isBundledSourceFile(sf) {
      sources = append(sources, sf)
    }
  }
  s.digestDetails(sources)
  state := persistedLintState{
    Format:     lintIncrementalStateFormat,
    ConfigHash: s.configHash,
    BuildInfo:  s.buildInfo,
    Files:      make(map[string]persistedFileLint, len(s.fileVersions)),
    Links:      s.prog.fileCache.links,
  }
  for _, sf := range sources {
    entry, ok := s.prog.fileCache.lookup(sf)
    if !ok {
      continue
    }
    key := sf.PathKey()
    refs := s.fileRefs[key]
    saved := persistedFileLint{
      FileVersion:           s.fileVersions[key],
      Details:               s.details[key],
      ResolvedReferences:    refs.keys,
      MissingReference:      refs.missing,
      Ignored:               entry.ignored,
      AstFindings:           dehydrateFindings(entry.astFindings),
      TypeFindings:          dehydrateFindings(entry.typeFindings),
      TypeFindingsValid:     entry.typeFindingsValid,
      TypePackages:          entry.typePackages,
      HasTypeRules:          entry.hasTypeRules,
      HasObservedRules:      entry.hasObservedRules,
      HasUncacheableRules:   entry.hasUncacheableRules,
      ObservedUnwatched:     entry.hasObservedRules && entry.observedUnwatched,
      UnknownDirectiveRules: extractUnknownDirectiveRules(s.engine.registry, entry.directives),
    }
    if entry.hasObservedRules && !entry.observedUnwatched {
      saved.ObservedModules = entry.observedModules
      saved.ObservedFindings = dehydrateFindings(entry.observedFindings)
      if len(entry.observedTargets) > 0 {
        targets := make([]persistedObservedTarget, 0, len(entry.observedTargets))
        validTargets := true
        for _, target := range entry.observedTargets {
          if target == nil || target.query == "" {
            validTargets = false
            break
          }
          targets = append(targets, persistedObservedTarget{
            Query: target.query,
            Path:  target.path,
            OK:    target.ok,
          })
        }
        if validTargets {
          saved.ObservedTargets = targets
        } else {
          saved.ObservedUnwatched = true
          saved.ObservedFindings = nil
        }
      }
    }
    state.Files[string(sf.FileName())] = saved
  }
  if encoded, err := json.Marshal(state); err == nil && !bytes.Equal(encoded, s.storedState) {
    _ = atomicfile.Write(filepath.Join(s.dir, "lint-state.json"), encoded)
  }
}

func snapshotResolvedReferences(program *shimcompiler.Program, file *shimast.SourceFile) resolvedRefSnapshot {
  refs, missing := shimcompiler.GetResolvedReferences(program, file)
  if len(refs) == 0 {
    return resolvedRefSnapshot{missing: missing}
  }
  seen := make(map[string]struct{}, len(refs))
  keys := make([]string, 0, len(refs))
  for _, ref := range refs {
    if ref == nil {
      continue
    }
    k := string(ref.PathKey())
    if _, ok := seen[k]; !ok {
      seen[k] = struct{}{}
      keys = append(keys, k)
    }
  }
  sort.Strings(keys)
  return resolvedRefSnapshot{keys: keys, missing: missing}
}

func lintIncrementalConfigHash(opts *subcommandOpts, prog *program, rules RuleResolver, engine *Engine) (string, bool) {
  deps := slices.Clone(ruleConfigState(rules).dependencies)
  for _, dep := range deps {
    if !dep.IdentityStable {
      return "", false
    }
  }
  sort.Slice(deps, func(i, j int) bool {
    if deps[i].Path != deps[j].Path {
      return deps[i].Path < deps[j].Path
    }
    if deps[i].Kind != deps[j].Kind {
      return deps[i].Kind < deps[j].Kind
    }
    return deps[i].Scope < deps[j].Scope
  })

  type ruleKey struct {
    Name  string     `json:"name"`
    Scope ruleScopes `json:"scope"`
    Order int32      `json:"order"`
  }
  activeRules := make([]ruleKey, 0, len(engine.allRules))
  for _, r := range engine.allRules {
    activeRules = append(activeRules, ruleKey{Name: r.name, Scope: r.scope, Order: r.order})
  }

  var compilerOpts *shimcore.CompilerOptions
  if prog.parsed != nil && prog.parsed.CompilerOptions() != nil {
    compilerOpts = prog.parsed.CompilerOptions().Clone()
    compilerOpts.Incremental = shimcore.TSUnknown
    compilerOpts.TsBuildInfoFile = ""
    compilerOpts.NoEmit = shimcore.TSUnknown
    // Output locations decide where emitted files go, not what a rule reads.
    // A runtime build gives each run its own private output directory.
    compilerOpts.OutDir = ""
    compilerOpts.DeclarationDir = ""
  }

  payload, err := json.Marshal(struct {
    Version                 string                        `json:"version"`
    Cwd                     string                        `json:"cwd"`
    Tsconfig                string                        `json:"tsconfig"`
    WorkspaceProjects       bool                          `json:"workspaceProjects"`
    ProjectIdentity         publicrule.ProjectIdentity    `json:"projectIdentity"`
    PluginsJSON             string                        `json:"pluginsJSON"`
    Dependencies            []configDependencyFingerprint `json:"dependencies"`
    Environment             map[string]*string            `json:"environment"`
    ActiveRules             []ruleKey                     `json:"activeRules"`
    Enabled                 map[string]Severity           `json:"enabled"`
    Unknown                 []string                      `json:"unknown"`
    ProjectSettings         map[string]ProjectRuleSetting `json:"projectSettings"`
    ResolverPolicy          any                           `json:"resolverPolicy"`
    HasContributorFileRules bool                          `json:"hasContributorFileRules"`
    HasActiveProjectRules   bool                          `json:"hasActiveProjectRules"`
    CompilerOptions         *shimcore.CompilerOptions     `json:"compilerOptions"`
  }{
    Version:                 "ttsc-lint-incremental-v2",
    Cwd:                     opts.cwd,
    Tsconfig:                opts.tsconfig,
    WorkspaceProjects:       opts.workspaceProjects,
    ProjectIdentity:         opts.projectIdentity,
    PluginsJSON:             opts.pluginsJSON,
    Dependencies:            deps,
    Environment:             lintEnvironmentInputs(),
    ActiveRules:             activeRules,
    Enabled:                 engine.enabled,
    Unknown:                 engine.unknown,
    ProjectSettings:         engine.projectSettings,
    ResolverPolicy:          resolverPolicySnapshot(rules),
    HasContributorFileRules: engine.hasContributorFileRules,
    HasActiveProjectRules:   engine.hasActiveProjectRules,
    CompilerOptions:         compilerOpts,
  })
  if err != nil {
    return "", false
  }
  sum := sha256.Sum256(payload)
  return hex.EncodeToString(sum[:]), true
}

// dehydrateFindings copies kept findings, among which is no engine failure: a
// file whose rule failed keeps none.
func dehydrateFindings(in []*Finding) []persistedFinding {
  if len(in) == 0 {
    return nil
  }
  out := make([]persistedFinding, 0, len(in))
  for _, f := range in {
    out = append(out, persistedFinding{
      Rule:               f.Rule,
      Severity:           f.Severity,
      Pos:                f.Pos,
      End:                f.End,
      Message:            f.Message,
      IsFormat:           f.IsFormat,
      Tags:               slices.Clone(f.Tags),
      RelatedInformation: slices.Clone(f.RelatedInformation),
      Fix:                slices.Clone(f.Fix),
      Suggestions:        slices.Clone(f.Suggestions),
    })
  }
  return out
}

func hydrateFindings(file *shimast.SourceFile, in []persistedFinding) []*Finding {
  if len(in) == 0 {
    return nil
  }
  out := make([]*Finding, 0, len(in))
  for _, f := range in {
    out = append(out, &Finding{
      Rule:               f.Rule,
      Severity:           f.Severity,
      File:               file,
      Pos:                f.Pos,
      End:                f.End,
      Message:            f.Message,
      IsFormat:           f.IsFormat,
      Tags:               slices.Clone(f.Tags),
      RelatedInformation: slices.Clone(f.RelatedInformation),
      Fix:                slices.Clone(f.Fix),
      Suggestions:        slices.Clone(f.Suggestions),
    })
  }
  return out
}

func extractUnknownDirectiveRules(registry *ruleRegistry, directives *lintInlineDirectives) []string {
  if directives == nil || len(directives.records) == 0 {
    return nil
  }
  if registry == nil {
    registry = registered
  }
  seen := map[string]struct{}{}
  var out []string
  for _, rec := range directives.records {
    for _, raw := range rec.ruleList {
      name := normalizeBuiltinRuleName(raw)
      if name == "" {
        continue
      }
      if _, ok := registry.rules[name]; ok {
        continue
      }
      if _, ok := seen[name]; !ok {
        seen[name] = struct{}{}
        out = append(out, name)
      }
    }
  }
  sort.Strings(out)
  return out
}

type incrementalPolicyEntry struct {
  BaseDir          string            `json:"baseDir,omitempty"`
  Files            []string          `json:"files,omitempty"`
  HasFilesSelector bool              `json:"hasFilesSelector,omitempty"`
  Ignores          []string          `json:"ignores,omitempty"`
  IgnoreOnly       bool              `json:"ignoreOnly,omitempty"`
  Rules            RuleConfig        `json:"rules,omitempty"`
  Options          map[string]string `json:"options,omitempty"`
}

// resolverPolicySnapshot extracts the canonical per-entry rule severities,
// options, ignores, and file selectors from rules so lintIncrementalConfigHash
// invalidates whenever effective policy changes even if top-level dependencies
// or active rule names are unchanged.
func resolverPolicySnapshot(rules RuleResolver) any {
  for {
    bound, ok := rules.(boundProjectRuleResolver)
    if !ok {
      break
    }
    rules = bound.RuleResolver
  }
  if rules == nil {
    return nil
  }
  rawOptionsMap := func(opts RuleOptionsMap) map[string]string {
    if len(opts) == 0 {
      return nil
    }
    out := make(map[string]string, len(opts))
    for k, v := range opts {
      out[k] = string(v)
    }
    return out
  }
  switch r := rules.(type) {
  case *ConfigStore:
    if r == nil {
      return nil
    }
    entries := make([]incrementalPolicyEntry, len(r.entries))
    for i, entry := range r.entries {
      entries[i] = incrementalPolicyEntry{
        BaseDir:          entry.BaseDir,
        Files:            entry.Files,
        HasFilesSelector: entry.HasFilesSelector,
        Ignores:          entry.Ignores,
        IgnoreOnly:       entry.IgnoreOnly,
        Rules:            entry.Rules,
        Options:          rawOptionsMap(entry.Options),
      }
    }
    return struct {
      Kind    string                   `json:"kind"`
      Entries []incrementalPolicyEntry `json:"entries"`
    }{Kind: "store", Entries: entries}
  case InlineRuleResolver:
    return struct {
      Kind    string            `json:"kind"`
      Rules   RuleConfig        `json:"rules,omitempty"`
      Options map[string]string `json:"options,omitempty"`
    }{Kind: "inline", Rules: r.Rules, Options: rawOptionsMap(r.Options)}
  case RuleConfig:
    return struct {
      Kind  string     `json:"kind"`
      Rules RuleConfig `json:"rules,omitempty"`
    }{Kind: "flat", Rules: r}
  default:
    enabled := rules.EnabledRuleConfig()
    opts := make(map[string]string)
    for _, name := range rules.ActiveRuleNames() {
      if raw := rules.RuleOptions(name); len(raw) > 0 {
        opts[name] = string(raw)
      }
    }
    return struct {
      Kind    string            `json:"kind"`
      Rules   RuleConfig        `json:"rules,omitempty"`
      Options map[string]string `json:"options,omitempty"`
    }{Kind: "custom", Rules: enabled, Options: opts}
  }
}

func digestIncrementalFile(data []byte) string {
  sum := sha256.Sum256(data)
  return hex.EncodeToString(sum[:])
}
