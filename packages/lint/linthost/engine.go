// The lint plugin hosts the rule registry, the AST-walking engine, and the
// orchestration glue that the `@ttsc/lint` native plugin uses to run rules
// against a tsgo Program.
//
// Layering:
//
//   - `Rule` is the interface every rule implements. Rules are
//     registered at package init time and never mutated.
//   - `Engine` walks every user source file once, dispatching each visited
//     node to the rules that opted in via `Visits()`.
//   - `Context` is what a rule receives when it fires; it owns the
//     report channel back to the engine.
//
// Rules are stateless across files: each file/rule pair gets a fresh Context
// and may not retain references to the previous file. This keeps the
// file walks independent. Syntax rules run without a checker, beside the
// type-aware lanes. A checker shared by contributor rules walks those files
// one at a time.
package linthost

import (
  "encoding/json"
  "errors"
  "fmt"
  "maps"
  "math/bits"
  "os"
  "reflect"
  "slices"
  "sort"
  "sync"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimdw "github.com/microsoft/typescript-go/shim/diagnosticwriter"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// Rule is the contract every lint rule satisfies.
//
// Metadata must remain stable after registration. Check may run concurrently
// for different files and must not retain a Context after the file's walk.
//
// @evidence contracts/common.md#principled-implementation Stable names and AST kind subscriptions identify a rule and the nodes on which its Check operation has meaning.
// @evidence contracts/common.md#clear-and-simple-design The interface separates identity, subscriptions and checking; options and checker requirements remain optional capabilities.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Rules enter through registration and explicit callbacks rather than replacing compiler methods or dispatch globals.
// @evidence contracts/common.md#meaningful-documentation The native comment states metadata stability, concurrent calls and Context lifetime; each method explains its role with separated prose and tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Rule is a declaration of data shape and performs no filesystem, path or process operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Rule is a declaration of data shape and chooses no algorithm or processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Rule is a declaration of data shape and coordinates no computation that could be shared.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Rule is a declaration of data shape; the code that holds its values owns their lifetime.
type Rule interface {
  // Name is the stable identifier used in configuration and diagnostics.
  // Existing rule families keep their documented identifiers; registration
  // does not translate ESLint namespaces or aliases.
  //
  // @evidence contracts/common.md#principled-implementation A stable string gives configuration, registry lookup and findings the same rule identity.
  // @evidence contracts/common.md#clear-and-simple-design Identity is one metadata operation independent of checking or option decoding.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts The identifier belongs to the rule contract rather than a consumer or fixture-specific mapping.
  // @evidence contracts/common.md#meaningful-documentation The comment distinguishes the registered identity from configuration alias normalization and requires stability.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Rule.Name is a method signature without a body; each implementation owns any filesystem or process behavior.
  // @evidenceExclude contracts/performance.md#efficient-algorithms Rule.Name is a method signature without a body; each implementation chooses its own algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work Rule.Name is a method signature without a body; each implementation decides what, if anything, to share.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Rule.Name is a method signature without a body; each implementation owns any retained state.
  Name() string

  // Visits returns the AST kinds the rule cares about. The engine only
  // dispatches to rules that registered for the visited node's kind,
  // which keeps the per-node hot path linear in active rules rather
  // than total rules.
  //
  // The returned metadata is read during engine construction and must stay
  // stable after registration; duplicate kinds are accepted and deduplicated.
  //
  // @evidence contracts/common.md#principled-implementation Subscriptions use the compiler's Kind discriminants, which match the visited AST node's Kind without textual inference.
  // @evidence contracts/common.md#clear-and-simple-design The method declares dispatch interests separately from Check, allowing the engine to bind fixed kind buckets once.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts Subscription is a supported extension point; no AST or foreign visitor method is replaced.
  // @evidence contracts/common.md#meaningful-documentation Native prose explains dispatch cost, metadata lifetime and duplicate-kind treatment before the tags.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Rule.Visits is a method signature without a body; each implementation owns any filesystem or process behavior.
  // @evidenceExclude contracts/performance.md#efficient-algorithms Rule.Visits is a method signature without a body; each implementation chooses its own algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work Rule.Visits is a method signature without a body; each implementation decides what, if anything, to share.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Rule.Visits is a method signature without a body; each implementation owns any retained state.
  Visits() []shimast.Kind

  // Check is invoked once per subscribed node while this file/rule binding
  // remains active. Use `ctx.Report` to emit findings.
  //
  // The host reports a panic and quarantines this rule for the rest of the
  // current file, including its other subscribed kinds. The next file starts
  // with a fresh binding. A rule must not rewrite the shared AST or replace
  // the engine-owned Context fields.
  // Checker access must use its supported query operations.
  //
  // @evidence contracts/common.md#principled-implementation Check receives an actual subscribed AST node and its file-resolved Context, so reports retain compiler positions and rule policy.
  // @evidence contracts/common.md#clear-and-simple-design One callback owns checking while Context owns diagnostics, leaving traversal and failure containment in the host.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts The supported callback reports through Context and does not authorize mutation of compiler internals.
  // @evidence contracts/common.md#meaningful-documentation The comment supplies invocation, reporting, mutation and panic-lifetime constraints with paragraph separation.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Rule.Check is a method signature without a body; each implementation owns any filesystem or process behavior.
  // @evidenceExclude contracts/performance.md#efficient-algorithms Rule.Check is a method signature without a body; each implementation chooses its own algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work Rule.Check is a method signature without a body; each implementation decides what, if anything, to share.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Rule.Check is a method signature without a body; each implementation owns any retained state.
  Check(ctx *Context, node *shimast.Node)
}

// FormatRule is an optional marker interface that tags a Rule as a
// formatter. `ttsc fix` applies edits from both lint and format rules.
// `ttsc format`
// is the format-only convenience: it filters to FormatRule findings so
// lint-class rewrites are skipped. The marker exists so the format
// filter can pick the right half; fix needs no filter.
//
// FormatRule.IsFormat must return true unconditionally because the method
// is a structural marker. Returning false
// is treated by the engine as "not a format rule" and is equivalent to
// not implementing the interface at all.
//
// @evidence contracts/common.md#principled-implementation Embedding Rule plus an explicit true marker preserves the rule contract while distinguishing format findings for the format command.
// @evidence contracts/common.md#clear-and-simple-design The optional capability adds one classification operation rather than a separate registry or checking protocol.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Command filtering uses the declared capability rather than special-casing formatter names.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain fix versus format, unconditional true and false-marker semantics before the tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation FormatRule is a declaration of data shape and performs no filesystem, path or process operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms FormatRule is a declaration of data shape and chooses no algorithm or processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work FormatRule is a declaration of data shape and coordinates no computation that could be shared.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources FormatRule is a declaration of data shape; the code that holds its values owns their lifetime.
type FormatRule interface {
  Rule

  // IsFormat identifies a formatting rule. The value is stable after
  // registration; false keeps findings in the ordinary lint category.
  //
  // @evidence contracts/common.md#principled-implementation A boolean capability supplies the classification consumed when a file-rule Context is bound.
  // @evidence contracts/common.md#clear-and-simple-design The marker adds category information without changing Check or report signatures.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts Classification is explicit metadata rather than inferred from rule names or expected edits.
  // @evidence contracts/common.md#meaningful-documentation The method comment states value stability and false behavior, separated from its tags.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation FormatRule.IsFormat is a method signature without a body; each implementation owns any filesystem or process behavior.
  // @evidenceExclude contracts/performance.md#efficient-algorithms FormatRule.IsFormat is a method signature without a body; each implementation chooses its own algorithm.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work FormatRule.IsFormat is a method signature without a body; each implementation decides what, if anything, to share.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources FormatRule.IsFormat is a method signature without a body; each implementation owns any retained state.
  IsFormat() bool
}

// typeAwareRule marks rules that need a live TypeScript checker in Context.
// Rules that do not implement it are assumed AST-only.
type typeAwareRule interface {
  NeedsTypeChecker() bool
}

// ruleOptionsValidator is an optional rule capability for rejecting malformed
// configuration before the rule enters the dispatch table. The exported method
// lets rule implementations opt in without coupling the engine to specific rule
// names; a nil payload represents the rule's default options.
type ruleOptionsValidator interface {
  ValidateOptions(json.RawMessage) error
}

// ruleOptionsAcceptor is the structural declaration that a rule owns an
// options schema. The engine uses the capability instead of a rule-name list,
// so adding an options payload to a rule requires the implementation itself to
// opt in. A false result is equivalent to omitting the interface.
type ruleOptionsAcceptor interface {
  AcceptsTtscLintOptions() bool
}

// optionsRule is embedded by built-in rules whose public configuration accepts
// an options slot. Keeping the marker next to each implementation makes the
// registry the runtime source of truth without a parallel name table.
type optionsRule struct{}

func (optionsRule) AcceptsTtscLintOptions() bool { return true }

// isFormatRule reports whether `r` opts into the format category.
func isFormatRule(r Rule) bool {
  fr, ok := r.(FormatRule)
  return ok && fr.IsFormat()
}

func ruleNeedsTypeChecker(r Rule) bool {
  tr, ok := r.(typeAwareRule)
  return ok && tr.NeedsTypeChecker()
}

// ruleDiagnosticTags returns the diagnostic tags a rule classifies its findings
// with, or nil when the rule implements no marker or returns none. Read once per
// (file, rule) at dispatch and shared by its findings. TaggedRule metadata must
// remain immutable after registration.
func ruleDiagnosticTags(r Rule) []publicrule.DiagnosticTag {
  tagged, ok := r.(publicrule.TaggedRule)
  if !ok {
    return nil
  }
  return tagged.DiagnosticTags()
}

func ruleAcceptsOptions(r Rule) bool {
  acceptor, ok := r.(ruleOptionsAcceptor)
  return ok && acceptor.AcceptsTtscLintOptions()
}

func validateRuleOptions(r Rule, options json.RawMessage) error {
  if len(options) > 0 && !ruleAcceptsOptions(r) {
    return errors.New("rule does not accept options")
  }
  validator, ok := r.(ruleOptionsValidator)
  if !ok {
    return nil
  }
  return validator.ValidateOptions(options)
}

// ruleRegistry holds the file and project rules that engines can bind, by name.
type ruleRegistry struct {
  rules    map[string]Rule
  projects map[string]projectRuleAdapter
  codes    contributedCodes
  // contributors guards the one installation of the contributor rules.
  contributors sync.Once
}

func newRuleRegistry() *ruleRegistry {
  return &ruleRegistry{
    rules:    map[string]Rule{},
    projects: map[string]projectRuleAdapter{},
    codes:    contributedCodes{stale: true},
  }
}

// registered is the registry of this process, which the exported functions and
// every command use.
var registered = newRuleRegistry()

// Register adds a rule to the global registry. Called from each rule's
// `init()`. Duplicate names are a programmer error and panic.
//
// Registration must finish before engines or registry readers run; the
// registry does not synchronize concurrent mutation. A nil rule interface panics.
// Registered implementations and names remain in this process-wide registry;
// there is no public unregister operation.
//
// @evidence contracts/common.md#principled-implementation Checking and inserting the same captured name establishes unique rule identity; new contributor names invalidate the derived diagnostic-code table.
// @evidence contracts/common.md#clear-and-simple-design The init-time registry owns identity and cache invalidation together, leaving per-run configuration to Engine.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Registration is the declared extension boundary, with duplicate identities rejected rather than silently replacing an implementation.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain initialization ownership, duplicate panic and the absence of concurrent mutation support before the tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Register performs no filesystem or process operation of its own.
// @evidence contracts/performance.md#efficient-algorithms Capturing Name once and using keyed membership/insertion avoids a registry scan. Hashing costs depend on name bytes; map insertion is amortized, with the contributor Name callback and optional diagnostic-table mutex acquisition as additional work.
// @evidence contracts/performance.md#reuse-equivalent-work A new name absent from the frozen built-in code ledger marks runtime assignments dirty. RuleCode reuses its table only while the registered contributor set remains equivalent; invalidation does not replace the unsupported-concurrent-registry-mutation premise.
// @evidence contracts/performance.md#bound-retention-and-release-resources The process-wide registry retains one implementation and name per accepted identity for process lifetime, with no public removal or cardinality cap. Derived runtime codes retain registered contributor entries and are replaced on recomputation; the invalidation mutex is unlocked immediately, and this function creates no handle or task.
func Register(rule Rule) { registered.add(rule) }

func (r *ruleRegistry) add(rule Rule) {
  if rule == nil {
    panic("@ttsc/lint: Register called with nil rule")
  }
  name := rule.Name()
  if _, exists := r.rules[name]; exists {
    panic("@ttsc/lint: rule " + name + " registered twice")
  }
  r.rules[name] = rule
  if _, builtIn := builtInRuleCodes[name]; !builtIn {
    r.codes.invalidate()
  }
}

// LookupRule returns the registered rule by name, or nil if missing.
// The returned implementation is shared and must preserve its registered
// metadata; callers must not register rules concurrently with lookup.
//
// @evidence contracts/common.md#principled-implementation A map lookup retrieves the exact registered identity and Go's absent-entry zero value expresses a missing implementation.
// @evidence contracts/common.md#clear-and-simple-design The accessor performs identity lookup only, without configuration policy or rule instantiation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts It consults the owned registry rather than translating consumer-specific names or patching foreign implementations.
// @evidence contracts/common.md#meaningful-documentation Native prose supplies absence, shared implementation and registration-lifetime semantics before the tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation LookupRule performs no filesystem or process operation of its own.
// @evidence contracts/performance.md#efficient-algorithms One keyed registry lookup avoids enumeration; string hashing depends on name bytes, with no rule construction or copied output population.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This accessor retrieves an already-registered implementation; it coordinates no request computation or invalidation protocol of its own.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned implementation remains owned by the process-wide registry; this accessor retains no separate history and acquires no handle or task.
func LookupRule(name string) Rule { return registered.rules[name] }

// AllRuleNames returns the registry sorted alphabetically. Useful for
// `--list-rules` style introspection and stable test snapshots.
//
// The returned slice is owned by the caller. The registry must be frozen
// during enumeration, as it is during ordinary engine execution.
//
// @evidence contracts/common.md#principled-implementation Enumerating map keys and sorting strings produces the complete registered identity set in deterministic lexical order.
// @evidence contracts/common.md#clear-and-simple-design One enumeration operation returns an owned slice, keeping registry storage private and ordering policy local.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Names come from actual registrations rather than a copied list of known rules or expected snapshots.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state ordering, caller ownership and the frozen-registry premise before the tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation AllRuleNames lists registered rule names and touches no filesystem path or process.
// @evidence contracts/performance.md#efficient-algorithms For r registrations, one key scan and O(r log r) lexical comparisons produce the sorted output, with comparison cost depending on shared name prefixes. The new slice stores O(r) string headers and shares immutable name bytes.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Enumeration owns no registration-generation key or request coordination; each call returns an independently mutable slice for the current stable registry.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned slice is new and owned by the caller; no handle or task is acquired.
func AllRuleNames() []string { return registered.names() }

func (r *ruleRegistry) names() []string {
  names := make([]string, 0, len(r.rules))
  for n := range r.rules {
    names = append(names, n)
  }
  sort.Strings(names)
  return names
}

// The diagnostic ledger retains retired names. A built-in must be implemented
// in this package, and the two public extension adapters are never built-ins.
func isBuiltInFileRule(name string, rule Rule) bool {
  if _, known := builtInRuleCodes[name]; !known {
    return false
  }
  switch rule.(type) {
  case contributorAdapter, formatContributorAdapter:
    return false
  }
  implementation := reflect.TypeOf(rule)
  if implementation.Kind() == reflect.Pointer {
    implementation = implementation.Elem()
  }
  return implementation.PkgPath() == reflect.TypeFor[Engine]().PkgPath()
}

// externalStateRule marks built-in rules that read state outside the source (such
// as disk manifests, sibling file existence, or the clock). Such a rule reports
// each read through its Context, with importTarget or unwatchedInputs, so the
// findings of a file stand until something it read can have moved, and a stored
// result of the check names what it rests on.
type externalStateRule interface {
  ReadsExternalState() bool
}

func ruleReadsExternalState(r Rule) bool {
  if er, ok := r.(externalStateRule); ok {
    return er.ReadsExternalState()
  }
  return false
}

// ruleFileCacheScope classifies a file rule's resident cache scope:
//   - FileCacheAST: findings depend only on the visited *ast.SourceFile,
//     Severity and Options.
//   - FileCacheTypes: findings depend additionally on the file's transitive
//     TypeScript type environment via Checker, with no external state.
//   - FileCacheNone: findings may depend on external filesystem/clock state or
//     project-rule results. The engine re-runs such a contributor rule on every
//     cycle, and a built-in one when a read it recorded can have moved.
func ruleFileCacheScope(name string, rule Rule) publicrule.FileCacheScope {
  if isBuiltInFileRule(name, rule) {
    if ruleReadsExternalState(rule) {
      return publicrule.FileCacheNone
    }
    if ruleNeedsTypeChecker(rule) {
      return publicrule.FileCacheTypes
    }
    return publicrule.FileCacheAST
  }
  if scoped, ok := rule.(interface {
    fileCacheScope() publicrule.FileCacheScope
  }); ok {
    return scoped.fileCacheScope()
  }
  return publicrule.FileCacheNone
}

// Engine binds a rule configuration to a Program and walks the AST once
// per source file, dispatching each visited node to its interested rules.
//
// `rules` is a fixed-size slice indexed by `shimast.Kind` value rather
// than a map. `KindCount` bounds the table, and each node selects its
// subscribed rules directly by kind. Entries for unused kinds are nil.
//
// The registry and resolver must remain stable while this engine is used;
// configure execution settings before Run and do not overlap runs.
// Option regex results belong to the parsed configuration when available;
// other resolvers use this engine's cache. A live engine keeps that owner alive.
//
// @evidence contracts/common.md#principled-implementation Kind-indexed subscriptions preserve the compiler's discriminants; separate configuration error, project settings and file-rule state distinguish binding failure from execution policy.
// @evidence contracts/common.md#clear-and-simple-design Engine owns immutable dispatch metadata and run settings; per-file Contexts own transient checking state, with a mutex confined to cross-file unknown-name collection.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Rules bind through the registry and resolver; no consumer-specific compiler mutation or expected-result table drives execution.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain dispatch representation, stable inputs and nonoverlapping execution, separating these usage premises from the tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Engine is a declaration of data shape and performs no filesystem, path or process operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Engine is a declaration of data shape and chooses no algorithm or processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Engine is a declaration of data shape and coordinates no computation that could be shared.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Engine is a declaration of data shape; the code that holds its values owns their lifetime.
type Engine struct {
  registry                   *ruleRegistry
  config                     RuleResolver
  rules                      [][]Rule
  allRules                   []engineRule
  astRules                   []engineRule
  typeRules                  []engineRule
  observedRules              []engineRule
  uncacheableRules           []engineRule
  tables                     *boundedMap[ruleTableKey, *ruleTable]
  enabled                    map[string]Severity
  unknown                    []string
  unknownDirectives          map[string]struct{}
  unknownDirectiveMu         sync.Mutex
  needsTypeChecker           bool
  needsFileChecker           bool
  needsStandalone            bool
  needsStandaloneFileChecker bool
  hasContributorFileRules    bool
  hasActiveProjectRules      bool
  hasTypeScopedRules         bool
  hasObservedRules           bool
  hasUncacheableRules        bool
  serial                     bool
  projectSettings            map[string]ProjectRuleSetting
  projectSelection           projectSourceSelection
  configError                error
  currentDirectory           string
  // scopePasses holds the walks of each cache scope's rules, indexed by the
  // scope's bit.
  scopePasses [4]rulePasses
  patterns    *userPatternCache
}

type engineRuleSlot struct {
  kind shimast.Kind
  idx  int
}

// engineRule precomputes immutable per-rule dispatch metadata once at Engine
// construction so bindFileRules iterates only active rules in the requested
// cache scopes without map probes or per-file interface type assertions.
type engineRule struct {
  name         string
  scope        ruleScopes
  isFormat     bool
  authoredOnly bool
  tags         []publicrule.DiagnosticTag
  needsChecker bool
  visitsDecl   bool
  order        int32
  pass         rulePasses
  slots        []engineRuleSlot
}

// SetSerial forces Engine.Run to walk files one at a time. The host calls
// this when `--singleThreaded` reaches the lint sidecar so the benchmark
// (and any caller that wants a deterministic, low-overhead pass) can opt
// out of file-level parallelism. Callers using a shared checker get a serial
// walk independently of this flag.
//
// Set this flag before execution; concurrent changes are unsupported.
//
// @evidence contracts/common.md#principled-implementation The flag requests serial file execution while runsSerial retains the independent checker-safety requirement.
// @evidence contracts/common.md#clear-and-simple-design A single setting expresses caller scheduling policy without changing rule binding or checker detection.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Serial execution uses the same checking path and does not substitute a benchmark-specific implementation.
// @evidence contracts/common.md#meaningful-documentation Native prose explains mandatory checker serialization, caller choice and configuration timing before its tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Engine.SetSerial performs no filesystem or process operation of its own.
// @evidenceExclude contracts/performance.md#efficient-algorithms Engine.SetSerial has no loop of its own and runs a fixed number of steps.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Engine.SetSerial keeps no cache and shares no in-flight computation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Engine.SetSerial acquires no handle or task and retains nothing beyond the receiver's own fields.
func (e *Engine) SetSerial(serial bool) {
  if e == nil {
    return
  }
  e.serial = serial
}

// SetCurrentDirectory supplies the compiler Program's current directory for
// rule options whose relative paths are project-rooted.
//
// Set the directory before execution. Empty leaves Run's working-directory
// fallback active; this setter neither resolves nor changes the process cwd.
//
// @evidence contracts/common.md#principled-implementation Retaining the compiler-supplied directory preserves the project origin used by rule path options instead of treating the launch directory as the project.
// @evidence contracts/common.md#clear-and-simple-design The setter carries directory context only; Run owns fallback and rules own resolution of their path options.
// @evidence contracts/common.md#prohibited-implementation-shortcuts It transports an explicit origin without changing global cwd or inserting machine-specific paths.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain project rooting, empty behavior, configuration timing and absence of process mutation before the tags.
// @evidence contracts/portability.md#os-neutral-implementation Carries the compiler Program's native directory spelling unchanged into the per-file rule Context. It does not convert native paths to URL spelling, infer filesystem case policy or change global cwd; Run owns native cwd fallback and each rule owns relative-path resolution.
// @evidenceExclude contracts/performance.md#efficient-algorithms Engine.SetCurrentDirectory has no loop of its own and runs a fixed number of steps.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Engine.SetCurrentDirectory keeps no cache and shares no in-flight computation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Engine.SetCurrentDirectory acquires no handle or task and retains nothing beyond the receiver's own fields.
func (e *Engine) SetCurrentDirectory(currentDirectory string) {
  if e != nil {
    e.currentDirectory = currentDirectory
  }
}

// runsSerial reports whether Run must walk files one at a time: either because
// the caller asked for it or because a type-aware rule uses the standalone
// checker shared by every linted file.
func (e *Engine) runsSerial() bool {
  return e == nil || e.serial || e.needsTypeChecker
}

// NewEngineWithResolver returns an engine configured by a resolver that can
// vary rule severities per file. A rule whose severity is `off` everywhere has no
// file subscriptions, but its options are validated. Active unknown names are
// recorded, so the caller can warn of them.
//
// ResolveProjectRules failure stops construction before subsequent resolver
// and rule metadata calls. Option validation failures are collected in
// ConfigError; callers must reject that engine before execution.
//
// The resolver and registry must remain stable for the engine's lifetime.
// Identical option payloads for one rule are validated once. Deduplication
// tables exist only during construction; dispatch buckets live with Engine.
//
// @evidence contracts/common.md#principled-implementation Project resolution establishes valid global state before metadata projection; option validation excludes invalid bindings, and deduplicated Kind subscriptions preserve one invocation per rule/node.
// @evidence contracts/common.md#clear-and-simple-design Construction owns resolver validation, checker requirements and dispatch binding; per-file resolution remains in fileLint rather than copied into global settings.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Invalid project resolution returns at the owning boundary rather than deriving metadata from an invalid configuration; legacy option fallback is restricted to resolvers lacking per-file option resolution.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state file-scoped policy, initial failure effects, accumulated option errors and stable-input ownership before the tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Construction defines name, option and kind binding without its own native path or process policy. Resolver and rule callbacks own any supported native input operations they perform.
// @evidence contracts/performance.md#efficient-algorithms For r registered file rules, p project rules, v returned option variants, b payload bytes, a active names, k requested kinds and u unknown names, local work is O(r log r+p log p+u log u+v+b+a+k) sorting, scans and set operations. String hashing/comparison examines name bytes; resolver, display-severity lookup, metadata and unique-option validator costs are additional. A display-severity alias lookup may scan the returned map entries. All registered file rules are considered for options, not only enabled subscriptions.
// @evidence contracts/performance.md#reuse-equivalent-work Stable registered rule metadata and identical option bytes define one validation input within construction; a per-rule seen set invokes validation once per distinct byte payload. Sets are not shared across rules or engine constructions; per-file resolution remains separate. Parsed configurations share their synchronized regex result cache across engines and command wrappers; other resolvers have an engine-owned cache because no stable shared owner is available.
// @evidence contracts/performance.md#bound-retention-and-release-resources The caller receives the engine with its resolver, project settings, enabled/unknown names, KindCount-indexed subscriptions and regex-cache owner. Validation-only sets end at constructor return. Retained dispatch/configuration grows with registered rules, configured names, project payloads and subscribed kinds; regex results grow with patterns requested from the stable live configuration. Replacing a resolver leaves its cache collectible after its last engine/context owner ends, with no process-global historical-pattern cache, native handle or task owned here.
func NewEngineWithResolver(config RuleResolver) *Engine {
  return newEngineWithResolver(config, false)
}

// newEngineWithResolver keeps configuration validation independent of dispatch.
// A format-only caller can pare dispatch down to builtin formatters because
// they use AST and source text. A custom formatter may read project results
// populated by other configured rules, so that case retains mixed dispatch.
func newEngineWithResolver(config RuleResolver, formatOnly bool) *Engine {
  return registered.newEngine(config, formatOnly)
}

// newEngine binds config to the rules of the registry.
func (r *ruleRegistry) newEngine(config RuleResolver, formatOnly bool) *Engine {
  if config == nil {
    config = RuleConfig{}
  }
  eng := &Engine{
    registry:          r,
    config:            config,
    patterns:          patternCacheForResolver(config),
    rules:             make([][]Rule, int(shimast.KindCount)),
    tables:            newBoundedMap[ruleTableKey, *ruleTable](ruleTableLimit),
    enabled:           make(map[string]Severity),
    unknownDirectives: make(map[string]struct{}),
  }
  projectRuleNames := r.projectNames()
  eng.projectSettings, eng.configError = config.ResolveProjectRules(projectRuleNames)
  if eng.configError != nil {
    return eng
  }
  projectNeedsChecker := false
  hasActiveProject := false
  for _, name := range projectRuleNames {
    setting := eng.projectSettings[name]
    if setting.Declared && len(setting.Options) > 0 && !r.projects[name].acceptsOptions {
      eng.configError = errors.Join(
        eng.configError,
        fmt.Errorf("@ttsc/lint: invalid options for rule %q: rule does not accept options", name),
      )
    }
    if setting.Declared && setting.Severity != SeverityOff {
      hasActiveProject = true
      // A project rule can query any source through one checker, so it needs
      // a standalone checker. An unmarked rule keeps the conservative default.
      if !r.projects[name].declinesTypeChecker {
        projectNeedsChecker = true
      }
    }
  }
  displaySeverities := config.EnabledRuleConfig()
  invalidRuleOptions := make(map[string]struct{})
  for _, name := range r.names() {
    rule := r.rules[name]
    seenOptions := make(map[string]struct{})
    for _, options := range resolvedRuleOptionsVariants(config, name) {
      key := string(options)
      if _, duplicate := seenOptions[key]; duplicate {
        continue
      }
      seenOptions[key] = struct{}{}
      if err := validateRuleOptions(rule, options); err != nil {
        eng.configError = errors.Join(
          eng.configError,
          fmt.Errorf("@ttsc/lint: invalid options for rule %q: %w", name, err),
        )
        invalidRuleOptions[name] = struct{}{}
      }
    }
  }
  activeNames := config.ActiveRuleNames()
  if formatOnly {
    for _, name := range activeNames {
      rule := r.rules[name]
      if isFormatRule(rule) && !isBuiltInFileRule(name, rule) {
        formatOnly = false
        break
      }
    }
  }
  if formatOnly {
    eng.projectSettings = nil
  } else {
    eng.hasActiveProjectRules = hasActiveProject
    if projectNeedsChecker {
      eng.needsTypeChecker = true
      eng.needsStandalone = true
    }
  }
  for _, name := range activeNames {
    rule, ok := r.rules[name]
    if !ok {
      if _, isProjectRule := r.projects[name]; isProjectRule {
        continue
      }
      eng.unknown = append(eng.unknown, name)
      continue
    }
    if _, invalid := invalidRuleOptions[name]; invalid {
      continue
    }
    if formatOnly && !isFormatRule(rule) {
      continue
    }
    if !isBuiltInFileRule(name, rule) {
      eng.hasContributorFileRules = true
    }
    needsChecker := ruleNeedsTypeChecker(rule)
    if needsChecker {
      eng.needsTypeChecker = true
      eng.needsFileChecker = true
      if !isBuiltInFileRule(name, rule) {
        eng.needsStandalone = true
        eng.needsStandaloneFileChecker = true
      }
    }
    eng.enabled[name] = displaySeverities.Severity(name)
    scope := scopesOf(ruleFileCacheScope(name, rule))
    if isBuiltInFileRule(name, rule) && ruleReadsExternalState(rule) {
      scope = observedScope
    }
    switch scope {
    case typeScope:
      eng.hasTypeScopedRules = true
    case observedScope:
      eng.hasObservedRules = true
    case uncacheableScope:
      eng.hasUncacheableRules = true
    }
    // Dedup kinds per rule so a contributor that accidentally lists the
    // same Kind twice in `Visits()` doesn't end up firing twice per node.
    seen := make(map[shimast.Kind]struct{})
    var slots []engineRuleSlot
    for _, kind := range rule.Visits() {
      if _, dup := seen[kind]; dup {
        continue
      }
      seen[kind] = struct{}{}
      idx := int(kind)
      if idx < 0 || idx >= len(eng.rules) {
        // Defensive: a contributor returning a Kind beyond the
        // shim's KindCount would otherwise panic on dispatch.
        continue
      }
      slotIdx := len(eng.rules[idx])
      eng.rules[idx] = append(eng.rules[idx], rule)
      slots = append(slots, engineRuleSlot{kind: kind, idx: slotIdx})
    }
    if len(slots) == 0 {
      continue
    }
    er := engineRule{
      name:         name,
      scope:        scope,
      isFormat:     isFormatRule(rule),
      authoredOnly: isFormatRule(rule) || isBuiltInFileRule(name, rule),
      tags:         ruleDiagnosticTags(rule),
      needsChecker: needsChecker,
      visitsDecl:   ruleVisitsDeclarationFiles(rule),
      order:        int32(len(eng.allRules)),
      pass:         syntaxPass,
      slots:        slots,
    }
    if needsChecker {
      er.pass = typedPass
    }
    eng.scopePasses[bits.TrailingZeros8(uint8(scope))] |= er.pass
    eng.allRules = append(eng.allRules, er)
    switch scope {
    case astScope:
      eng.astRules = append(eng.astRules, er)
    case typeScope:
      eng.typeRules = append(eng.typeRules, er)
    case observedScope:
      eng.observedRules = append(eng.observedRules, er)
    default:
      eng.uncacheableRules = append(eng.uncacheableRules, er)
    }
  }
  sort.Strings(eng.unknown)
  return eng
}

// UnknownRules returns the names of rules that appeared either in the
// config or in an inline `eslint-disable*` directive but have no
// registered implementation. Directive-side unknowns are deduped so the
// same misspelling on every page doesn't flood the warning channel.
//
// The returned slice belongs to the caller.
//
// @evidence contracts/common.md#principled-implementation A locked snapshot of directive names is unioned with construction-time unknowns and sorted, preserving one warning identity per collected name.
// @evidence contracts/common.md#clear-and-simple-design The accessor merges the two sources of unknown identity while mutation remains in the narrowly locked directive collector.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown names come from resolver entries and parsed directives, not a whitelist of expected diagnostics.
// @evidence contracts/common.md#meaningful-documentation Native prose explains both sources, deduplication and the ownership of the result before the tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation UnknownRules merges rule-name lists and touches no filesystem path or process.
// @evidence contracts/performance.md#efficient-algorithms Copies n configured and m directive names under the lock, then sorts and compacts the copy in O((n+m) log(n+m)) name comparisons, which also examine name bytes. Both lists hold only names the project misspelled.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work UnknownRules reads the current engine state for one warning snapshot; it does not coordinate a shared producer across requests or consumers.
// @evidence contracts/performance.md#bound-retention-and-release-resources The directive mutex is held only while the discovered names are copied and is released before the sort; the returned slice is new.
func (e *Engine) UnknownRules() []string {
  e.unknownDirectiveMu.Lock()
  names := slices.AppendSeq(slices.Clone(e.unknown), maps.Keys(e.unknownDirectives))
  e.unknownDirectiveMu.Unlock()
  slices.Sort(names)
  return slices.Compact(names)
}

// resetUnknownDirectives clears per-cycle directive warnings before reusing
// this immutable Engine across cycles or requests.
func (e *Engine) resetUnknownDirectives() {
  if e == nil {
    return
  }
  e.unknownDirectiveMu.Lock()
  clear(e.unknownDirectives)
  e.unknownDirectiveMu.Unlock()
}

// collectUnknownDirectiveRules walks every directive's rule list and
// records names that don't resolve to a registered rule. Called once
// per file after `parseLintInlineDirectives`.
func (e *Engine) collectUnknownDirectiveRules(directives *lintInlineDirectives) {
  if directives == nil {
    return
  }
  for _, rec := range directives.records {
    for _, raw := range rec.ruleList {
      name := normalizeBuiltinRuleName(raw)
      if name == "" {
        continue
      }
      if _, ok := e.registry.rules[name]; ok {
        continue
      }
      e.unknownDirectiveMu.Lock()
      e.unknownDirectives[name] = struct{}{}
      e.unknownDirectiveMu.Unlock()
    }
  }
}

// NeedsTypeChecker reports whether any active rule requires Context.Checker.
//
// A nil receiver reports false. Project and file rules both contribute to
// the construction-time decision; invalid engines must be rejected first.
//
// @evidence contracts/common.md#principled-implementation The stored decision combines active project and file rule capabilities so callers know whether rules require a Program with types.
// @evidence contracts/common.md#clear-and-simple-design The accessor exposes the binding result without repeating capability inspection during file execution.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Checker demand derives from declared rule capabilities rather than a hardcoded family or consumer list.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies both contributors, nil behavior and invalid-engine preconditions before its tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Engine.NeedsTypeChecker performs no filesystem or process operation of its own.
// @evidenceExclude contracts/performance.md#efficient-algorithms Engine.NeedsTypeChecker has no loop of its own and runs a fixed number of steps.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Engine.NeedsTypeChecker keeps no cache and shares no in-flight computation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Engine.NeedsTypeChecker acquires no handle or task and retains nothing beyond the receiver's own fields.
func (e *Engine) NeedsTypeChecker() bool {
  return e != nil && e.needsTypeChecker
}

// ConfigError reports an invalid project-rule declaration or rule option
// payload discovered while binding the resolver.
//
// Callers must check this result before execution. A nil receiver has no
// stored error; absence of an Engine is not proof of valid configuration.
//
// @evidence contracts/common.md#principled-implementation Returning the retained resolver or joined option-validation error preserves the failed construction state for the host's explicit rejection boundary.
// @evidence contracts/common.md#clear-and-simple-design One accessor exposes binding failure without mixing configuration errors into ordinary rule findings.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Errors remain visible to callers instead of being discarded or converted into default configuration.
// @evidence contracts/common.md#meaningful-documentation Native prose explains validation sources, required timing and nil-receiver meaning before the tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Engine.ConfigError performs no filesystem or process operation of its own.
// @evidenceExclude contracts/performance.md#efficient-algorithms Engine.ConfigError has no loop of its own and runs a fixed number of steps.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Engine.ConfigError keeps no cache and shares no in-flight computation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Engine.ConfigError acquires no handle or task and retains nothing beyond the receiver's own fields.
func (e *Engine) ConfigError() error {
  if e == nil {
    return nil
  }
  return e.configError
}

// Run walks the source files supplied by the caller and returns the collected
// findings. By default files are processed in parallel, bounded by
// GOMAXPROCS; the engine falls back to a serial walk when
// SetSerial(true) was called or when a type-aware rule is active. Findings are
// merged in source-file order so the diagnostic stream is deterministic across
// runs even when the per-file work happens out of order.
//
// Call ConfigError first and supply a live checker when NeedsTypeChecker is
// true. Configure settings before execution and do not overlap calls.
// An unset directory uses os.Getwd; failure leaves directory context empty.
//
// Each file binds rule Contexts once and shares a memo for file-invariant
// work. Its pre-order walk costs one visit per node plus subscribed checks;
// rule algorithms add their own costs. No effectful Check result is cached.
// All host file workers finish before return. Run retains no file bindings or
// memos after return; externally retained contributor contexts have their own
// lifetime. Returned findings remain owned by the caller.
//
// @evidence contracts/common.md#principled-implementation A project cycle precedes file checks so file rules can read its results; per-file buckets are merged in input order, and shared checker use forces serial execution.
// @evidence contracts/common.md#clear-and-simple-design Run coordinates project evaluation, directory context and file execution; lintPackages owns scheduling and fileLint owns one file's passes and directives.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Serial and parallel paths invoke the same rules; os.Getwd supplies native cwd without platform-specific constants or global cwd mutation.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain scheduling, ordering, checker and configuration preconditions, cwd fallback, file memo validity and returned-data lifetime before the tags.
// @evidence contracts/portability.md#os-neutral-implementation The working directory comes from SetCurrentDirectory or, when unset, os.Getwd and is passed to the per-file pass as native path data; Run itself compares and normalizes no path.
// @evidence contracts/performance.md#efficient-algorithms With f file slots, b binding subscriptions scanned across files, n walked nodes, c subscribed checks and d findings, local scheduling/binding/dispatch/merge work is O(f+b+n+c+d). Resolver calls, directive processing, rule and memo algorithms add their costs; project evaluation/finalization sorts registered names and each reporter's unique messages. Delegating those operations does not remove their cost.
// @evidence contracts/performance.md#reuse-equivalent-work One project cycle for the supplied source set, checker and stable settings precedes file dispatch; every file reads that same cycle-scoped result population, with live reporting until finalization. New Run calls evaluate again. Per-file invariant memos share only within that file's bound source/checker context, never effectful Check results.
// @evidence contracts/performance.md#bound-retention-and-release-resources Host parallel file workers are bounded by GOMAXPROCS and all are joined before normal return. Per-file buckets retain O(f+d) slots/findings plus in-flight bindings/memos; project reporters close after file dispatch and their state/messages belong to one cycle. Returned findings transfer to the caller; externally retained contributor contexts/state remain their owner's responsibility, and Run owns no historical-cycle cache or native handle. The Engine separately retains unique discovered unknown-directive names across calls without a per-run reset or explicit cardinality cap.
func (e *Engine) Run(files []*shimast.SourceFile, checker *shimchecker.Checker) []*Finding {
  cycle := e.evaluateProject(publicrule.ProjectIdentity{}, files, checker)
  currentDirectory := e.currentDirectory
  if currentDirectory == "" {
    currentDirectory, _ = os.Getwd()
  }
  fileFindings := lintPackages([]*packageLint{{
    engine:           e,
    files:            files,
    checkers:         fileCheckers{shared: checker, inOrder: e.runsSerial()},
    results:          cycle.results,
    currentDirectory: currentDirectory,
    affected:         allFilesAffected(),
    cycle:            &cycleMemo{},
  }}, lintWorkers())[0]
  return append(cycle.finalize(), fileFindings...)
}

// lintFileWalker drives the per-file AST traversal. The ForEachChild callback
// is bound once as childCB and reused throughout the walk, keeping callback
// construction out of recursion.
type lintFileWalker struct {
  pass    *filePass
  byKind  [][]boundRule
  childCB func(*shimast.Node) bool
}

// walk dispatches a single node to every rule that registered for the
// node's Kind, then recurses into children via the cached childCB.
func (w *lintFileWalker) walk(node *shimast.Node) {
  if node == nil {
    return
  }
  w.pass.visit++
  outer := w.pass.grafted
  grafted := outer || isJSDocGraft(node)
  if k := int(node.Kind); k >= 0 && k < len(w.byKind) {
    if bound := w.byKind[k]; len(bound) != 0 {
      w.pass.grafted = grafted || isJSDocCast(node)
      for i := range bound {
        w.pass.check(&bound[i], node)
      }
    }
  }
  w.pass.grafted = grafted
  node.ForEachChild(w.childCB)
  w.pass.grafted = outer
}

// visitChild is the cached ForEachChild callback. It is the method
// value stored in `childCB` so per-recursion closure allocation is
// avoided.
func (w *lintFileWalker) visitChild(child *shimast.Node) bool {
  w.walk(child)
  return false
}

// walkBoundFileRules dispatches SourceFile-level rules and walks the file's
// statement list using the prepared kind-indexed bindings. When every bound
// rule subscribes only to KindSourceFile, byKind is nil and the AST walk is
// skipped completely without allocating a lintFileWalker.
func walkBoundFileRules(file *shimast.SourceFile, pass *filePass, table *ruleTable) {
  // SourceFile dispatches into its statement list directly; we walk
  // statements explicitly so the file node itself can be inspected by
  // rules (e.g., `ban-ts-comment` scans the file's comment tokens once
  // per SourceFile).
  for i := range table.sourceRules {
    pass.check(&table.sourceRules[i], file.AsNode())
  }
  if table.byKind == nil {
    return
  }

  statements := file.Statements
  if statements == nil || len(statements.Nodes) == 0 {
    return
  }
  w := &lintFileWalker{pass: pass, byKind: table.byKind}
  w.childCB = w.visitChild
  for _, stmt := range statements.Nodes {
    w.walk(stmt)
  }
}

// passesOf returns the walks that contain a rule of scopes.
func (e *Engine) passesOf(scopes ruleScopes) rulePasses {
  var passes rulePasses
  for i, pass := range e.scopePasses {
    if scopes&(1<<i) != 0 {
      passes |= pass
    }
  }
  return passes
}

// readsProjectState reports whether a contributor file rule can read what an
// active project rule published. Such a package keeps its project rules and
// file rules together, and its files follow each other when one checker serves
// them, because the published state can use that checker.
func (e *Engine) readsProjectState() bool {
  return e.hasContributorFileRules && e.hasActiveProjectRules
}

// mergeFindingBuckets combines cached/fresh buckets into a caller-owned slice
// without aliasing any cached slice backing array.
func mergeFindingBuckets(astFindings, typeFindings, observedFindings, uncacheableFindings []*Finding) []*Finding {
  total := len(astFindings) + len(typeFindings) + len(observedFindings) + len(uncacheableFindings)
  if total == 0 {
    return nil
  }
  merged := make([]*Finding, 0, total)
  merged = append(merged, astFindings...)
  merged = append(merged, typeFindings...)
  merged = append(merged, observedFindings...)
  merged = append(merged, uncacheableFindings...)
  return merged
}

func hasEnabledFileRules(rules RuleConfig) bool {
  for _, severity := range rules {
    if severity != SeverityOff {
      return true
    }
  }
  return false
}

// runRuleCheck invokes a rule's `Check` with a `recover()` barrier so a
// panicking rule does not abort the entire `ttsc fix` / `ttsc check`
// run. Built-in rules are not expected to panic, but contributor rules
// crossing into the public `rule.Context` adapter can be authored by
// anyone; protecting the engine is the only way to bound the blast
// radius of one bad rule. The recovered panic is surfaced as a
// SeverityError finding tagged with the rule's name so the user sees
// the failure in the normal diagnostic stream. The boolean result tells the
// per-file binding to quarantine the rule after recovery.
func runRuleCheck(rule Rule, ctx *Context, node *shimast.Node, collect func(*Finding)) (panicked bool) {
  defer func() {
    r := recover()
    if r == nil {
      return
    }
    panicked = true
    if ctx == nil || ctx.File == nil {
      // Without source context there is nowhere to anchor the
      // diagnostic. Surface to stderr so the panic is at least
      // visible to the operator.
      fmt.Fprintf(os.Stderr, "@ttsc/lint: rule %q panicked: %v\n", rule.Name(), r)
      return
    }
    pos := 0
    end := 1
    if node != nil {
      pos = node.Pos()
      end = node.End()
    }
    if end <= pos {
      end = pos + 1
    }
    pos, end = shimdw.NormalizeLintRange(ctx.File, pos, end)
    collect(&Finding{
      Rule:     rule.Name(),
      Severity: SeverityError,
      Pos:      pos,
      End:      end,
      Message: fmt.Sprintf(
        "Rule %q panicked while checking this node: %v. Report this to the rule's author; ttsc skipped the rule on this file.",
        rule.Name(), r,
      ),
      File:          ctx.File,
      engineFailure: true,
    })
  }()
  rule.Check(ctx, node)
  return false
}
