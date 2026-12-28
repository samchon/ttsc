package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// ruleTableLimit bounds the rule tables an Engine keeps. A project has as many
// as its configuration entries combine into.
const ruleTableLimit = 128

// contextBlock is the number of Contexts a walk allocates at a time. A check of
// a large project makes about a million, which die with their walks. Allocated
// one by one, they share the heap's spans with small objects that a resident
// host keeps, and one such object holds its whole span after the Contexts beside
// it are gone.
const contextBlock = 16

// boundRule is one subscription of an active rule to a node kind.
type boundRule struct {
  rule Rule
  // slot is the rule's position in its table, which finds its Context in a walk.
  slot int
  // order is the rule's position among the engine's rules, which orders the
  // findings of one node.
  order int32
  scope ruleScopes
  // authoredOnly keeps the nodes the parser made from JSDoc comments from the
  // rule. A contributor rule may want them, so it still receives every node.
  authoredOnly bool
}

// ruleTableKey names one selection of an engine's rules: the list they come
// from and a bit for every rule of it that takes part.
type ruleTableKey struct {
  scopes ruleScopes
  active string
}

// ruleTable dispatches the nodes of every walk that runs the same rules. It is
// immutable, so files share it across workers and cycles.
type ruleTable struct {
  rules        []*engineRule
  sourceRules  []boundRule
  byKind       [][]boundRule
  needsChecker bool
  scopes       ruleScopes
}

// ruleBinding joins a shared table to one walk of one file. A rule gets its
// Context when the walk first meets a node for it, because most files hold no
// node for most rules.
type ruleBinding struct {
  *ruleTable
  file     *fileLint
  pass     *filePass
  collect  func(*Finding)
  checker  *shimchecker.Checker
  contexts []*Context
  // block holds the Contexts of the walk that no rule has yet.
  block []Context
  // memo is shared by every Context of the walk, so file-invariant tables
  // (security bindings, declared JSX names) are built once per walk. The two
  // walks of a file can overlap, so they share fileLint.shared instead.
  memo fileMemo
}

// bindFileRules selects the active rules of f that belong to passes and to a
// scope f still needs. Every Context reports through pass.
//
// Declaration files only bind rules that opt into them (see
// declaration_rules.go): value-level rules can never fire on a `.d.ts`,
// so dispatching to them is pure overhead on declaration-heavy trees.
func (e *Engine) bindFileRules(f *fileLint, pass *filePass, passes rulePasses) *ruleBinding {
  list := e.rulesOf(f.scopes)
  active := make([]byte, (len(list)+7)/8)
  for i := range list {
    er := &list[i]
    if er.pass&passes == 0 || er.scope&f.scopes == 0 || (f.file.IsDeclarationFile && !er.visitsDecl) {
      continue
    }
    if f.entry.resolved.ruleSeverity(er.name) != SeverityOff {
      active[i/8] |= 1 << (i % 8)
    }
  }
  table := e.tables.getOrCompute(ruleTableKey{scopes: f.scopes, active: string(active)}, func() *ruleTable {
    return e.newRuleTable(list, active)
  })
  return &ruleBinding{
    ruleTable: table,
    file:      f,
    pass:      pass,
    collect:   pass.collect,
    contexts:  make([]*Context, len(table.rules)),
  }
}

// rulesOf returns the shortest list that holds every rule of scopes. Findings of
// one node follow the rules' order, which the scope lists keep each for itself
// only.
func (e *Engine) rulesOf(scopes ruleScopes) []engineRule {
  switch scopes {
  case astScope:
    return e.astRules
  case typeScope:
    return e.typeRules
  case observedScope:
    return e.observedRules
  case uncacheableScope:
    return e.uncacheableRules
  }
  return e.allRules
}

func (e *Engine) newRuleTable(list []engineRule, active []byte) *ruleTable {
  table := &ruleTable{}
  for i := range list {
    if active[i/8]&(1<<(i%8)) == 0 {
      continue
    }
    er := &list[i]
    slot := len(table.rules)
    table.rules = append(table.rules, er)
    table.scopes |= er.scope
    table.needsChecker = table.needsChecker || er.needsChecker
    for _, visited := range er.slots {
      bound := boundRule{
        rule:         e.rules[visited.kind][visited.idx],
        slot:         slot,
        order:        er.order,
        scope:        er.scope,
        authoredOnly: er.authoredOnly,
      }
      if visited.kind == shimast.KindSourceFile {
        table.sourceRules = append(table.sourceRules, bound)
        continue
      }
      if table.byKind == nil {
        table.byKind = make([][]boundRule, len(e.rules))
      }
      table.byKind[visited.kind] = append(table.byKind[visited.kind], bound)
    }
  }
  return table
}

// lease gives the walk its checker, borrowing the exclusive one of the file only
// when a bound rule needs types. The caller releases what it returns.
func (b *ruleBinding) lease() func() {
  if !b.needsChecker {
    return nil
  }
  checkers := b.file.lint.checkers
  if checkers.borrow == nil {
    b.checker = checkers.shared
    return nil
  }
  var release func()
  b.checker, release = checkers.borrow(b.file.file)
  return release
}

// context returns the Context a rule keeps for the whole walk. Its source,
// checker, resolved policy, options and metadata stay the same for every kind
// the rule visits, and so does its quarantine.
func (b *ruleBinding) context(bound *boundRule) *Context {
  if ctx := b.contexts[bound.slot]; ctx != nil {
    return ctx
  }
  er, lint, resolved := b.rules[bound.slot], b.file.lint, &b.file.entry.resolved
  options := resolved.RuleOptions(er.name)
  if len(options) == 0 && !resolved.OptionsResolved {
    // Compatibility for custom RuleResolver implementations compiled
    // against the original contract: until they opt into per-file
    // options, their file-agnostic RuleOptions method remains active.
    options = lint.engine.config.RuleOptions(er.name)
  }
  if len(b.block) == 0 {
    b.block = make([]Context, min(contextBlock, len(b.contexts)))
  }
  ctx := &b.block[0]
  b.block = b.block[1:]
  *ctx = Context{
    File:             b.file.file,
    CurrentDirectory: lint.currentDirectory,
    Severity:         resolved.ruleSeverity(er.name),
    Options:          options,
    rule:             bound.rule,
    isFormat:         er.isFormat,
    tags:             er.tags,
    collect:          b.collect,
    projectResults:   lint.results,
    fileMemo:         &b.memo,
    shared:           &b.file.shared,
    cycleMemo:        lint.cycle,
    astCache:         b.file.entry.astCache,
    external:         &b.pass.external,
    modules:          lint.modules,
    patterns:         lint.engine.patterns,
  }
  if er.needsChecker {
    ctx.Checker, ctx.compiler = b.checker, lint.compiler
  }
  b.contexts[bound.slot] = ctx
  return ctx
}
