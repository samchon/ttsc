package linthost

import (
  "runtime"
  "sync"
  "sync/atomic"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// borrowFileChecker returns the Program's checker for a file with an exclusive
// lease. The walk must release it before another file uses the same checker.
type borrowFileChecker func(*shimast.SourceFile) (*shimchecker.Checker, func())

// fileCheckers describes how type-aware rules reach a checker.
type fileCheckers struct {
  // shared is the one checker of every file when borrow is nil.
  shared *shimchecker.Checker
  // standalone supplies shared once a file needs types; nil keeps shared.
  standalone func() *shimchecker.Checker
  // borrow leases the Program's checker of one file.
  borrow borrowFileChecker
  // owner names that checker without a lease, to queue files that share it.
  owner func(*shimast.SourceFile) *shimchecker.Checker
  // inOrder walks the files one at a time with every rule in one walk.
  inOrder bool
}

// packageLint is the file-rule work of one package in one cycle.
type packageLint struct {
  engine           *Engine
  files            []*shimast.SourceFile
  checkers         fileCheckers
  results          publicrule.ProjectResultReader
  currentDirectory string
  cache            *residentFileLintCache
  // only, when nonzero, runs just those cache scopes. Document requests set it
  // so sibling files run contributor rules that declare no cache scope (#2177).
  only     ruleScopes
  affected affectedFileSet
  cycle    *cycleMemo
  // compiler describes the Program of files. It is empty without one.
  compiler ruleCompilerOptions
  // unwatched reports a file whose rules read state nothing confirms between
  // cycles, so the package's result cannot stand as a whole.
  unwatched atomic.Bool
  // linted counts the files for which at least one file-rule pass ran.
  linted atomic.Int64
}

// ruleScopes selects rules by resident cache scope.
type ruleScopes uint8

const (
  astScope ruleScopes = 1 << iota
  typeScope
  // observedScope holds the built-in rules that record what they read outside
  // the source.
  observedScope
  uncacheableScope
  everyScope = astScope | typeScope | observedScope | uncacheableScope
)

func scopesOf(scope publicrule.FileCacheScope) ruleScopes {
  switch scope {
  case publicrule.FileCacheAST:
    return astScope
  case publicrule.FileCacheTypes:
    return typeScope
  }
  return uncacheableScope
}

// rulePasses selects the walks a rule belongs to. Only the rules of typedPass
// receive a checker, so a file holds its lease for that walk alone.
type rulePasses uint8

const (
  syntaxPass rulePasses = 1 << iota
  typedPass
  bothPasses = syntaxPass | typedPass
)

// passFinding is one finding with the position that orders it within a file:
// the node in preorder, then the rule in binding order. Both walks of a file
// number the same nodes, so merging by position gives the order of one walk.
type passFinding struct {
  visit   int32
  order   int32
  scope   ruleScopes
  finding *Finding
}

func (f passFinding) before(other passFinding) bool {
  if f.visit != other.visit {
    return f.visit < other.visit
  }
  return f.order < other.order
}

// filePass is one walk of one file.
type filePass struct {
  visit int32
  rule  *boundRule
  // binding holds the tables of the walk while it runs.
  binding *ruleBinding
  found   []passFinding
  scopes  ruleScopes
  failed  bool
  // grafted holds while the walk is inside a subtree the parser copied out of a
  // JSDoc comment, or at the assertion it made of one. See isJSDocGraft and
  // isJSDocCast.
  grafted bool
  // external records what the observed rules of this walk read.
  external externalReads
}

func (p *filePass) collect(finding *Finding) {
  if finding.engineFailure {
    p.failed = true
  }
  p.found = append(p.found, passFinding{visit: p.visit, order: p.rule.order, scope: p.rule.scope, finding: finding})
}

// check invokes one bound rule unless an earlier invocation panicked in this
// file. Context is shared by every kind bucket for the same file/rule pair, so
// the quarantine covers later nodes and later registered kinds without leaking
// into the next source file.
//
// The tokens of a graft are text inside a comment. A format rule lays out the
// tokens of the code, and a built-in lint rule judges what the code spells, so
// neither sees one.
func (p *filePass) check(bound *boundRule, node *shimast.Node) {
  if p.grafted && bound.authoredOnly {
    return
  }
  ctx := p.binding.context(bound)
  if ctx.quarantined {
    return
  }
  p.rule = bound
  if runRuleCheck(bound.rule, ctx, node, ctx.collect) {
    ctx.quarantined = true
  }
}

// fileLint is one file's work in one cycle. Its passes can run on different
// workers; whichever ends last assembles the findings.
type fileLint struct {
  lint *packageLint
  file *shimast.SourceFile

  entry   cachedFileLint
  cached  bool
  reused  bool
  scopes  ruleScopes
  passes  rulePasses
  pending atomic.Int32

  syntax, typed filePass
  // shared lasts until the last pass ends.
  shared   sharedFile
  findings []*Finding
}

// prepare decides which rules the file still needs. It reuses cached findings,
// parsed inline directives and resolved rules of the same *ast.SourceFile and
// Engine generation, and type-scoped findings while the file is unaffected.
func (f *fileLint) prepare() {
  engine, cache := f.lint.engine, f.lint.cache
  if cache != nil {
    if entry, ok := cache.lookup(f.file); ok {
      cache.hits.Add(1)
      f.entry, f.cached = entry, true
      if entry.ignored {
        return
      }
      engine.collectUnknownDirectiveRules(entry.directives)
      if entry.hasTypeRules {
        if entry.typeFindingsValid && !f.lint.affected.contains(f.file) {
          cache.typeHits.Add(1)
        } else {
          f.scopes |= typeScope
        }
      }
      if entry.hasObservedRules {
        if !f.observedStands() {
          f.scopes |= observedScope
        }
      }
      if entry.hasUncacheableRules {
        f.scopes |= uncacheableScope
      }
      if !f.applyOnly() {
        return
      }
      if f.scopes == 0 {
        // The package can copy the cached buckets directly into its result.
        f.reused = true
        return
      }
      f.passes = engine.passesOf(f.scopes)
      if f.passes != 0 {
        if len(f.entry.resolved.Rules) == 0 {
          resolved, _ := resolveRulesSharedOf(engine.config, string(f.file.FileName()), f.lint.cycle)
          f.entry.resolved = resolved
        }
        if f.entry.astCache == nil {
          f.entry.astCache = &fileASTCache{}
        }
        if f.entry.directives == nil || f.entry.directives.summaryOnly {
          f.entry.directives = parseLintInlineDirectives(f.file, &f.shared.comments)
        }
      }
      f.complete(0)
      return
    }
    cache.misses.Add(1)
  }
  resolved, enabled := resolveRulesSharedOf(engine.config, string(f.file.FileName()), f.lint.cycle)
  if resolved.Ignored || !enabled {
    if cache != nil {
      cache.store(f.file, cachedFileLint{ignored: true})
    }
    return
  }
  f.entry.resolved = resolved
  if cache != nil {
    f.entry.astCache = &fileASTCache{}
  }
  f.scopes = everyScope
  if !f.applyOnly() {
    return
  }
  // The syntax pass also parses the directives, which need no checker.
  f.passes = engine.passesOf(f.scopes) | syntaxPass
}

// applyOnly intersects the selected scopes with the walk's limit. False means
// this file has nothing left to run.
func (f *fileLint) applyOnly() bool {
  if f.lint.only == 0 {
    return true
  }
  f.scopes &= f.lint.only
  return f.scopes != 0
}

// observedStands reports whether what the file's observed rules read is as it
// was, so that their findings stand.
func (f *fileLint) observedStands() bool {
  entry := &f.entry
  index := f.lint.cycle.importTargets()
  if entry.observedUnwatched || entry.observedIndex != index {
    return false
  }
  if f.lint.engine.observedReadsTypes && (!entry.observedTypesValid || f.lint.affected.contains(f.file)) {
    return false
  }
  if entry.observedVersion == index.version {
    return true
  }
  for _, target := range entry.observedTargets {
    if target.stale {
      return false
    }
  }
  if index.standalone && len(entry.observedTargets) != 0 {
    f.lint.cache.confirmTargetVersion(f.file, entry)
  }
  return true
}

// recordObserved keeps the observed rules' findings with what they read.
func (f *fileLint) recordObserved(findings []*Finding) {
  f.lint.cache.observedRuns.Add(1)
  entry := &f.entry
  entry.observedFindings = append([]*Finding(nil), findings...)
  entry.observedTypesValid = true
  entry.observedIndex = f.lint.cycle.importTargets()
  entry.observedVersion = entry.observedIndex.version
  entry.observedUnwatched = f.syntax.external.unwatched || f.typed.external.unwatched
  if entry.observedUnwatched {
    f.lint.unwatched.Store(true)
  }
  entry.observedTargets = make([]*importTarget, 0, len(f.syntax.external.targets)+len(f.typed.external.targets))
  for _, target := range f.syntax.external.targets {
    entry.observedTargets = append(entry.observedTargets, target)
  }
  for _, target := range f.typed.external.targets {
    entry.observedTargets = append(entry.observedTargets, target)
  }
}

// run walks the file once with the rules of passes. Binding and assembling stay
// outside the checker lease.
func (f *fileLint) run(passes rulePasses) {
  pass := &f.syntax
  if passes == typedPass {
    pass = &f.typed
  }
  if passes&syntaxPass != 0 && !f.cached {
    f.entry.directives = parseLintInlineDirectives(f.file, &f.shared.comments)
    f.lint.engine.collectUnknownDirectiveRules(f.entry.directives)
  }
  binding := f.lint.engine.bindFileRules(f, pass, passes)
  pass.scopes = binding.scopes
  if len(binding.rules) != 0 {
    pass.walk(f, binding)
  }
  f.complete(1)
}

func (p *filePass) walk(f *fileLint, binding *ruleBinding) {
  if release := binding.lease(); release != nil {
    defer release()
  }
  p.binding = binding
  walkBoundFileRules(f.file, p, binding.ruleTable)
  p.binding = nil
}

// complete records ended passes and assembles the findings after the last one.
func (f *fileLint) complete(ended int32) {
  if f.pending.Add(-ended) != 0 || (ended == 0 && f.passes != 0) {
    return
  }
  f.shared.release()
  found := mergePassFindings(f.syntax.found, f.typed.found)
  failed := f.syntax.failed || f.typed.failed
  cache, directives := f.lint.cache, f.entry.directives
  if cache == nil {
    // Inline-disable filtering also covers files without statements: a
    // SourceFile-level rule can fire on a directive comment.
    f.findings = filterInlineDisabledFindingsWithDirectives(f.file, findingsOf(found, everyScope), directives)
    return
  }
  bucket := func(scope ruleScopes) []*Finding {
    return filterInlineDisabledFindingsWithDirectives(f.file, findingsOf(found, scope), directives)
  }
  if f.cached {
    types, observed, uncacheable := f.entry.typeFindings, f.entry.observedFindings, []*Finding(nil)
    if f.scopes&typeScope != 0 {
      types = bucket(typeScope)
      if !failed {
        cache.updateTypeFindings(f.file, types)
      }
    }
    if f.scopes&observedScope != 0 {
      observed = bucket(observedScope)
      if !failed {
        f.recordObserved(observed)
        cache.updateObserved(f.file, f.entry)
      }
    }
    if f.scopes&uncacheableScope != 0 {
      uncacheable = bucket(uncacheableScope)
    }
    // The entry still holds the findings this walk was to replace. The next
    // reader, in this process or from the persisted state, must not take them
    // for current ones.
    if failed && f.scopes&(typeScope|observedScope) != 0 {
      cache.drop(f.file)
    }
    f.findings = mergeFindingBuckets(f.entry.astFindings, types, observed, uncacheable)
    return
  }
  ast, types, observed, uncacheable := bucket(astScope), bucket(typeScope), bucket(observedScope), bucket(uncacheableScope)
  if !failed {
    scopes := f.syntax.scopes | f.typed.scopes
    f.entry.astFindings = append([]*Finding(nil), ast...)
    f.entry.typeFindings = append([]*Finding(nil), types...)
    f.entry.typeFindingsValid = true
    f.entry.hasTypeRules = scopes&typeScope != 0
    f.entry.hasUncacheableRules = scopes&uncacheableScope != 0
    if f.entry.hasObservedRules = scopes&observedScope != 0; f.entry.hasObservedRules {
      f.recordObserved(observed)
    }
    cache.store(f.file, f.entry)
  }
  f.findings = mergeFindingBuckets(ast, types, observed, uncacheable)
}

// mergePassFindings merges two position-ordered lists.
func mergePassFindings(left, right []passFinding) []passFinding {
  if len(left) == 0 {
    return right
  }
  if len(right) == 0 {
    return left
  }
  merged := make([]passFinding, 0, len(left)+len(right))
  for len(left) > 0 && len(right) > 0 {
    if right[0].before(left[0]) {
      merged, right = append(merged, right[0]), right[1:]
    } else {
      merged, left = append(merged, left[0]), left[1:]
    }
  }
  return append(append(merged, left...), right...)
}

func findingsOf(found []passFinding, scopes ruleScopes) []*Finding {
  var findings []*Finding
  for _, f := range found {
    if f.scope&scopes != 0 {
      findings = append(findings, f.finding)
    }
  }
  return findings
}

// laneStep is one file's walk in a lane.
type laneStep struct {
  file   *fileLint
  passes rulePasses
}

// resultBuckets returns the slices to copy in order. A file with no work
// keeps its three cached buckets separate until the package collects them.
func (f *fileLint) resultBuckets() [3][]*Finding {
  if f.reused {
    return [3][]*Finding{f.entry.astFindings, f.entry.typeFindings, f.entry.observedFindings}
  }
  return [3][]*Finding{f.findings}
}

// lintPackages runs the file rules of every package over one set of workers and
// returns each package's findings in file order.
//
// Files that need the same checker form one lane, which one worker walks in
// file order. A waiting file therefore never occupies a worker, and a long file
// delays only the files of its own checker. Lanes start first because their
// number bounds how far typed work can spread; the remaining workers walk the
// rules that need no checker, of any file and package.
//
// @evidence contracts/common.md#principled-implementation Each non-nil file has one stable slot. Package slices preserve input order even when walks finish out of order.
// @evidence contracts/common.md#clear-and-simple-design Preparation selects the walks. The last walk assembles fresh findings and the package owns the returned slice.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Cached results pass the same scope and dependency checks before the scheduler skips a walk.
// @evidence contracts/common.md#meaningful-documentation The lane description explains checker ownership. The storage comment records why the slice cannot grow.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Scheduling uses in-memory source and checker identities.
// @evidence contracts/performance.md#efficient-algorithms Count live inputs once to allocate exact storage. Scheduling is linear in packages and files plus the walks and returned findings.
// @evidence contracts/performance.md#reuse-equivalent-work Each package views its own range of the batch. Reused buckets go straight into the package result.
// @evidence contracts/performance.md#bound-retention-and-release-resources Both worker groups join before return or panic. The batch holds one slot per live file until collection and no slots in the resident cache.
func lintPackages(packages []*packageLint, workers int) [][]*Finding {
  count := 0
  parallel := false
  for _, lint := range packages {
    for _, file := range lint.files {
      if file != nil {
        count++
      }
    }
    parallel = parallel || !lint.checkers.inOrder
  }
  // Never move a slot once its atomics or shared walks are in use (#3302).
  all := make([]fileLint, count)
  files := make([][]fileLint, len(packages))
  next := 0
  for i, lint := range packages {
    start := next
    for _, file := range lint.files {
      if file != nil {
        all[next].lint, all[next].file = lint, file
        next++
      }
    }
    files[i] = all[start:next:next]
  }
  if !parallel {
    workers = 1
  }
  runWorkers(workers, len(all), func(i int) { all[i].prepare() })
  // The walks read the checker at the same time, so it is there before them.
  for i := range all {
    f := &all[i]
    if checkers := &f.lint.checkers; f.passes&typedPass != 0 && checkers.borrow == nil && checkers.standalone != nil {
      checkers.shared, checkers.standalone = checkers.standalone(), nil
    }
  }

  lanes := map[*shimchecker.Checker]int{}
  var steps [][]laneStep
  var syntax []*fileLint
  enter := func(checker *shimchecker.Checker, step laneStep) {
    lane, ok := lanes[checker]
    if !ok {
      lane = len(steps)
      lanes[checker] = lane
      steps = append(steps, nil)
    }
    steps[lane] = append(steps[lane], step)
  }
  for i := range all {
    f := &all[i]
    if f.passes == 0 {
      continue
    }
    f.lint.linted.Add(1)
    checkers := f.lint.checkers
    if checkers.inOrder {
      f.pending.Store(1)
      enter(checkers.shared, laneStep{file: f, passes: f.passes})
      continue
    }
    if f.passes == bothPasses {
      f.pending.Store(2)
    } else {
      f.pending.Store(1)
    }
    if f.passes&syntaxPass != 0 {
      syntax = append(syntax, f)
    }
    if f.passes&typedPass != 0 {
      checker := checkers.shared
      if checkers.borrow != nil {
        checker = checkers.owner(f.file)
      }
      enter(checker, laneStep{file: f, passes: typedPass})
    }
  }
  runWorkers(workers, len(steps)+len(syntax), func(i int) {
    if i >= len(steps) {
      syntax[i-len(steps)].run(syntaxPass)
      return
    }
    for _, step := range steps[i] {
      step.file.run(step.passes)
    }
  })

  findings := make([][]*Finding, len(packages))
  for i, group := range files {
    total := 0
    for j := range group {
      for _, bucket := range group[j].resultBuckets() {
        total += len(bucket)
      }
    }
    if total == 0 {
      continue
    }
    findings[i] = make([]*Finding, 0, total)
    for j := range group {
      for _, bucket := range group[j].resultBuckets() {
        findings[i] = append(findings[i], bucket...)
      }
    }
  }
  return findings
}

// lintWorkers is the number of files walked at the same time.
func lintWorkers() int { return runtime.GOMAXPROCS(0) }

// runWorkers assigns each index below count once to at most workers goroutines.
// A panic outside rule quarantine stops new assignments. Propagate it only
// after the last worker releases the request's shared state (#3223).
func runWorkers(workers, count int, task func(int)) {
  workers = min(workers, count)
  if workers < 2 {
    for i := range count {
      task(i)
    }
    return
  }
  var next atomic.Int64
  var first sync.Once
  var failure any
  visit := func() {
    defer func() {
      if fault := recover(); fault != nil {
        first.Do(func() {
          next.Store(int64(count))
          failure = fault
        })
      }
    }()
    for {
      i := int(next.Add(1)) - 1
      if i >= count {
        return
      }
      task(i)
    }
  }
  var group sync.WaitGroup
  for range workers {
    group.Go(visit)
  }
  group.Wait()
  if failure != nil {
    panic(failure)
  }
}
