package linthost

import (
  "encoding/json"
  "fmt"
  "io"
  "maps"
  "os"
  "slices"
  "sort"
  "sync"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// maxFormatPasses bounds the format cascade for the same reason
// `maxFixPasses` does in fix.go: a rule that re-reports its own edit
// could otherwise loop forever. Format rules touch surface details
// (quotes, semicolons, trailing commas, import order) so a real-world
// cascade settles in a handful of passes; the cap is the safety net,
// not the expected steady state.
const maxFormatPasses = 10

// RunFormat implements `@ttsc/lint format`: apply format-rule edits only.
// The command performs no final compiler/lint diagnostic pass. Startup,
// file-write and convergence failures still produce error output, and so does a
// file with a syntax error, which keeps its text. It shares RunFix flag
// handling so the launcher can forward the same option shape.
//
// @evidence contracts/common.md#principled-implementation The command rejects emit and runs only format findings inside project-owned writable sources, applying atomic edits until convergence or the explicit pass limit. A tree with syntax errors yields no edit, and a text whose tokens, comments or tree no longer match its source is not written. Print-width preserves shared declaration lines whose adjacent initializers hold their own width decisions.
// @evidence contracts/common.md#clear-and-simple-design Format reuses fix parsing and edit application while owning its format-only selection and absence of final typecheck diagnostics.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nonconvergence returns a visible failure; default formatting is a documented command policy rather than a test-dependent activation.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes format-only edits, omission of the final diagnostic pass and visible command failures; cascade comments explain failure at the pass bound.
// @evidence contracts/portability.md#os-neutral-implementation RunFormat delegates native cwd/config/project loading and writable source paths to the shared compiler and fix helpers; default format policy can additionally read native editor settings. Source writes use filepath-resolved names and keep each file's encoding and byte order mark, unless its bytes no longer hold the text the edits were made from. No shell interpolation or guessed case policy takes part. Selected finding groups are atomic within edit selection, not transactional filesystem writes.
// @evidence contracts/performance.md#efficient-algorithms Config/default format policy and one Engine are prepared once. Builtin-only formatting reads the project's configuration and the selected files, resolves no module, builds no Program and leaves unrelated lint callbacks out of execution. Workers bring each file to its settled text in memory in at most ten passes, so a settled file costs one read, one parse and one walk, or the read alone when an earlier command settled the same text, only an edited file is parsed again and compared once with its source, and each changed file is written once. A custom formatter retains the configured project and file checks because it can consume their project results: at most ten write-scoped cycles then apply grouped edits, and each subsequent pass updates that Program from the files the pass wrote and reparses only those files. A path that is not a source file reloads the Program. Total work still includes a contributor Program's module lookups, source visits, edit/path sorting and edited bytes for each pass. The pass cap imposes no project-byte or evaluator-time bound.
// @evidence contracts/performance.md#reuse-equivalent-work One resolved format policy and Engine serve the command, and builtin-only formatting resolves a file's policy once for all its passes. A contributor cascade refreshes its Program after modifying passes to avoid stale source positions. The configured/default options remain the invocation's policy snapshot; config evaluation and resolver metadata have their own validity premises. Between commands a digest of the host binary, the file name, its format rules with their options and its text stands for the answer that this text is settled; no write is shared.
// @evidence contracts/performance.md#bound-retention-and-release-resources Builtin-only formatting holds the tree and the edited text of each changed file, and the tree of each file with a syntax error, until the last write. It drops every other tree once its file is judged, and every worker ends before the first write. The stored digests are one file per project config below the installation, rewritten with only the texts the command met. Program reloads close the previous standalone checker and the deferred final close drops the current checker on normal/error returns after acquisition. A cascade's two late passes retain at most two digests and a sorted rule list per changed path per pass. Ordinary Program/finding/edit/output references become reclaimable when no longer held; Engine/resolver state lasts for the invocation and shared cache/registry state has separate owners. No source-byte cap, caller cancellation deadline or rollback of earlier file writes is established here.
func RunFormat(args []string) int {
  return theProcess.runFormatWithIO(args, os.Stdout, os.Stderr)
}

func (p *lintProcess) runFormatWithIO(args []string, stdout, stderr io.Writer) int {
  if stdout == nil {
    stdout = io.Discard
  }
  if stderr == nil {
    stderr = io.Discard
  }
  opts, err := parseSubcommandFlagsWithIO("format", args, stdout, stderr)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return 2
  }
  if opts.emit {
    fmt.Fprintln(stderr, "@ttsc/lint format: --emit is not supported")
    return 2
  }
  opts.process = p
  opts.noEmit = true
  return runFormat(opts, stdout, stderr)
}

// runFormat is the internal implementation of RunFormat. It loads the format
// policy and formats by file when no active rule needs more than the file.
func runFormat(opts *subcommandOpts, stdout, stderr io.Writer) int {
  rules, err := loadFormatRules(opts.pluginsJSON, opts.cwd, opts.tsconfig)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return 2
  }
  engine, err := newFormatEngine(rules, opts.cwd)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return 2
  }
  // The lint rules of the config take no part here, so an unknown one among them
  // is left to `ttsc check` and `ttsc fix`.
  warnUnknownRules(stderr, sortedKeys(misplacedFormatRulesOf(rules)))
  engine.SetSerial(opts.singleThreaded)

  format := formatCascade
  if engine.formatsAlone() {
    format = formatProject
    // A generated wrapper has another path in every run.
    config := opts.semanticConfigPath
    if config == "" {
      config = opts.tsconfig
    }
    opts.settledFormats = openSettledFormats(absoluteProjectPath(opts.cwd, config))
  }
  outcome, code := format(opts, engine, stderr)
  if code != 0 {
    return code
  }
  return outcome.report(opts, stdout, stderr)
}

// newFormatEngine prepares the engine of a format command in cwd. Rules without
// a `format` block get the documented defaults, under the editor settings that
// hold for every language.
func newFormatEngine(rules RuleResolver, cwd string) (*Engine, error) {
  resolver, err := newFormatCommandResolver(rules, cwd, "")
  if err != nil {
    return nil, err
  }
  engine := newEngineWithResolver(resolver, true)
  engine.SetCurrentDirectory(cwd)
  return engine, engine.ConfigError()
}

// formatCascade formats a project whose format rules include a contributor's.
// Such a rule can read types, project results and other files, so every pass
// lints the project over one Program that holds what the passes before wrote.
func formatCascade(opts *subcommandOpts, engine *Engine, stderr io.Writer) (formatOutcome, int) {
  load := loadProgramOptions{
    needsRuleChecker: engine.needsStandalone,
    parsedFiles:      shimcompiler.NewParsedFileCache(),
  }
  prog, code := loadFixProgram(opts, load, stderr)
  if code != 0 {
    return formatOutcome{}, code
  }
  defer func() {
    if prog != nil {
      prog.close()
    }
  }()

  outcome := formatOutcome{}
  state := &LoadedProgramCheckState{}
  var previous map[string]formatWrite
  for pass := 1; pass <= maxFormatPasses; pass++ {
    // A repeated file alone cannot terminate the cascade because a
    // contributor may read other files. Trace only near the limit (#2124).
    var writes map[string]formatWrite
    if pass >= maxFormatPasses-1 {
      writes = make(map[string]formatWrite)
    }
    state.prepareLintCycle(prog, engine, nil)
    found := prog.runWriteScopedCycle(engine)
    outcome.failures = formatRuleFailures(found)
    findings := parsedFormatFindings(filterFormatFindings(found))
    state.finishLintCycle(prog)
    fixed, written, err := applyFindingFixesWithTrace(opts.cwd, findings, writes)
    if err != nil {
      outcome.failed = err
      return outcome, 0
    }
    if len(written) == 0 {
      break
    }
    outcome.edits += fixed
    if pass == maxFormatPasses {
      for _, path := range slices.Sorted(maps.Keys(writes)) {
        last, prior := writes[path], previous[path]
        outcome.unsettled = append(outcome.unsettled, unsettledFormat{
          path:    path,
          last:    last.rules,
          prior:   prior.rules,
          repeats: prior.before == last.after,
        })
      }
      if len(outcome.unsettled) > 0 {
        break
      }
    }
    previous = writes
    state.followChanges(true, written)
    if !refreshCascadeProgram(prog, written) {
      prog, code = reloadFixProgram(prog, opts, load, stderr)
      if code != 0 {
        return formatOutcome{}, code
      }
      state.clearResidentLintState()
    }
  }
  for _, file := range prog.projectSourceFiles() {
    outcome.unparsed = append(outcome.unparsed, file.Diagnostics()...)
  }
  return outcome, 0
}

// parsedFormatFindings drops the edits of files with syntax errors, whose tree
// is the parser's guess.
func parsedFormatFindings(findings []*Finding) []*Finding {
  return slices.DeleteFunc(findings, func(finding *Finding) bool {
    return finding.File != nil && len(finding.File.Diagnostics()) > 0
  })
}

// formatCommandResolver wraps a RuleResolver and ensures every format-class
// rule referenced in the loaded plugin options is activated at warn severity,
// even if the user's config omitted it. This lets `ttsc format` format files
// without requiring explicit rule declarations in the project config.
type formatCommandResolver struct {
  inner RuleResolver
  // ruleNames memoizes formatOptionRuleNames. The resolver's option set is
  // immutable for the whole run, so the sorted format-rule slice is computed
  // once and reused across ResolveRules (per file per pass), ActiveRuleNames,
  // and EnabledRuleConfig. The field is a pointer so a nil zero value stays
  // valid. A copied resolver shares the same memo through the engine's
  // RuleResolver interface without copying a sync.Once lock.
  ruleNames *formatRuleNamesCache
  // defaultOptions holds the always-on format rules' options (from
  // expandFormatBlock) to apply when the project config declares no `format`
  // block — no block in lint.config.*, or no config file at all. nil when a
  // format block is configured, so that block wins entirely. Keys are canonical
  // format rule names; values are the marshaled options blob each rule decodes,
  // exactly as a configured block would supply them.
  defaultOptions RuleOptionsMap
}

// newConfiguredFormatCommandResolver promotes only configured format rules.
func newConfiguredFormatCommandResolver(inner RuleResolver) formatCommandResolver {
  return formatCommandResolver{inner: inner, ruleNames: &formatRuleNamesCache{}}
}

// newFormatCommandResolver wraps inner for the format command / LSP buffer path.
// When inner declares no `format` rules (no `format` block in lint.config.*, or
// no config file at all) it loads the documented default format rules, letting
// the nearest .vscode/settings.json under startDir override the indentation/eol
// keys. language scopes the settings.json language section ("" skips sections,
// e.g. the project-wide CLI path). A configured `format` block leaves
// defaultOptions nil so the block stays authoritative.
func newFormatCommandResolver(inner RuleResolver, startDir string, language string) (formatCommandResolver, error) {
  r := newConfiguredFormatCommandResolver(inner)
  if !hasInnerFormatRules(inner) {
    opts, err := defaultFormatOptions(editorFormatOverrides(startDir, language))
    if err != nil {
      return formatCommandResolver{}, err
    }
    r.defaultOptions = opts
  }
  return r, nil
}

// hasInnerFormatRules reports whether inner already carries format-rule options,
// i.e. the project configured a `format` block (format/* options only ever come
// from a block). When true the block is authoritative and defaults are skipped.
func hasInnerFormatRules(inner RuleResolver) bool {
  for name := range resolverOptions(inner) {
    if isRegisteredFormatRule(name) {
      return true
    }
  }
  return false
}

// defaultFormatOptions expands the always-on default format ruleset (optionally
// overridden by editor settings) into the per-rule options map the resolver
// returns through RuleOptions. It reuses expandFormatBlock so the defaults are
// produced by exactly the same code path as a user-authored format block.
func defaultFormatOptions(overrides map[string]any) (RuleOptionsMap, error) {
  expanded, err := expandFormatBlock(overrides)
  if err != nil {
    return nil, err
  }
  out := make(RuleOptionsMap, len(expanded))
  for name, entry := range expanded {
    tuple, ok := entry.([]any)
    if !ok || len(tuple) < 2 {
      continue
    }
    options, ok := tuple[1].(map[string]any)
    if !ok {
      continue
    }
    raw, err := json.Marshal(options)
    if err != nil {
      return nil, err
    }
    out[name] = raw
  }
  return out, nil
}

// formatRuleNamesCache lazily computes and stores the sorted format-rule name
// slice for a resolver. sync.Once guarantees a single computation even when
// ResolveRules runs concurrently across files in the engine's parallel walk.
type formatRuleNamesCache struct {
  once  sync.Once
  names []string
}

// ResolveRules implements RuleResolver. It delegates to the inner resolver
// and then upgrades format-rule entries from off to warn so they are applied
// even when the project config omits them.
//
// ConfigStore resolves entry applicability together with rules and options.
// A global ignore skips the file, while OutOfScope skips only files rejected
// by every rule-bearing entry. An ignore on one entry therefore cannot erase a
// separate matching entry's contribution. The flags also survive resolver
// wrappers, unlike inspecting a concrete ConfigStore from this outer layer.
func (r formatCommandResolver) ResolveRules(fileName string) ResolvedRuleConfig {
  resolved, _ := r.resolveRulesShared(fileName, nil)
  return cloneResolvedRuleConfig(resolved)
}

// resolvedFormatFile keys one file's promoted policy in a cycle memo that other
// engines may share.
type resolvedFormatFile struct {
  resolver *formatRuleNamesCache
  fileName string
}

// resolveRulesShared is ResolveRules for the engine, which only reads the
// answer: option payloads stay those of the inner resolver, and a command that
// keeps its memo resolves a file once for all its passes.
func (r formatCommandResolver) resolveRulesShared(fileName string, memo *cycleMemo) (ResolvedRuleConfig, bool) {
  if memo == nil || r.ruleNames == nil {
    return r.promoteFormatRules(fileName, memo)
  }
  key := resolvedFormatFile{resolver: r.ruleNames, fileName: fileName}
  if value, ok := memo.values.Load(key); ok {
    known := value.(foldedRuleConfig)
    return known.resolved, known.hasEnabled
  }
  resolved, enabled := r.promoteFormatRules(fileName, memo)
  memo.values.Store(key, foldedRuleConfig{resolved: resolved, hasEnabled: enabled})
  return resolved, enabled
}

func (r formatCommandResolver) promoteFormatRules(fileName string, memo *cycleMemo) (ResolvedRuleConfig, bool) {
  resolved, enabled := resolveRulesSharedOf(r.inner, fileName, memo)
  if resolved.Ignored || resolved.OutOfScope {
    return resolved, enabled
  }
  // The inner maps serve every file that matches the same entries.
  resolved.Rules, resolved.Options = maps.Clone(resolved.Rules), maps.Clone(resolved.Options)
  if resolved.Rules == nil {
    resolved.Rules = RuleConfig{}
  }
  if resolved.Options == nil {
    resolved.Options = RuleOptionsMap{}
  }
  for _, name := range r.formatOptionRuleNames() {
    _, declaredForFile := resolved.Rules[normalizeBuiltinRuleName(name)]
    if r.defaultOptions == nil && !declaredForFile {
      // A configured format block is still a normal config entry: its files
      // and ignores selectors scope the complete rule setting. Only the
      // synthetic default set is allowed to introduce an undeclared rule.
      continue
    }
    if resolved.ruleSeverity(name) == SeverityOff {
      resolved.Rules[name] = SeverityWarn
    }
    if len(resolved.RuleOptions(name)) == 0 {
      var raw json.RawMessage
      if resolved.OptionsResolved {
        raw = r.defaultOptions[name]
      } else {
        // Legacy custom resolvers have no authoritative per-file options, so
        // retain their file-agnostic override before consulting defaults.
        raw = r.RuleOptions(name)
      }
      if len(raw) > 0 {
        resolved.Options[name] = raw
      }
    }
  }
  return resolved, hasEnabledFileRules(resolved.Rules)
}

// ActiveRuleNames implements RuleResolver. Returns the union of the inner
// resolver's active rules and every format-option rule that is registered.
func (r formatCommandResolver) ActiveRuleNames() []string {
  active := map[string]struct{}{}
  for _, name := range r.inner.ActiveRuleNames() {
    active[name] = struct{}{}
  }
  for _, name := range r.formatOptionRuleNames() {
    active[name] = struct{}{}
  }
  return sortedKeys(active)
}

func (r formatCommandResolver) misplacedFormatRules() map[string]struct{} {
  return misplacedFormatRulesOf(r.inner)
}

// EnabledRuleConfig implements RuleResolver. Merges the inner config with
// the format-option rules so callers see the full active set.
func (r formatCommandResolver) EnabledRuleConfig() RuleConfig {
  enabled := r.inner.EnabledRuleConfig()
  if enabled == nil {
    enabled = RuleConfig{}
  }
  for _, name := range r.formatOptionRuleNames() {
    if enabled.Severity(name) == SeverityOff {
      enabled[name] = SeverityWarn
    }
  }
  return enabled
}

// RuleOptions implements RuleResolver. It prefers the inner resolver's options
// and falls back to the default format options for rules the project did not
// configure, so the default always-on rules receive their (possibly
// settings.json-overridden) options.
func (r formatCommandResolver) RuleOptions(name string) json.RawMessage {
  if raw := r.inner.RuleOptions(name); len(raw) > 0 {
    return raw
  }
  if r.defaultOptions != nil {
    if raw, ok := r.defaultOptions[name]; ok {
      return raw
    }
  }
  return nil
}

func (r formatCommandResolver) RuleOptionsVariants(name string) []json.RawMessage {
  variants := resolvedRuleOptionsVariants(r.inner, name)
  defaultOptions := r.defaultOptions[name]
  if len(defaultOptions) == 0 {
    return variants
  }
  effective := make([]json.RawMessage, 0, len(variants)+1)
  defaultIncluded := false
  for _, raw := range variants {
    if len(raw) == 0 {
      raw = defaultOptions
      defaultIncluded = true
    } else if string(raw) == string(defaultOptions) {
      defaultIncluded = true
    }
    effective = append(effective, append(json.RawMessage(nil), raw...))
  }
  if !defaultIncluded {
    // A scoped custom resolver may enumerate only its explicit tuples even
    // though the default remains reachable for every other file.
    effective = append(effective, append(json.RawMessage(nil), defaultOptions...))
  }
  return effective
}

// ResolveProjectRules forwards project declarations unchanged. Format defaults
// are file rules and cannot create or scope project-rule state.
func (r formatCommandResolver) ResolveProjectRules(names []string) (map[string]ProjectRuleSetting, error) {
  if r.inner == nil {
    return RuleConfig{}.ResolveProjectRules(names)
  }
  return r.inner.ResolveProjectRules(names)
}

// formatOptionRuleNames returns the sorted list of rule names from the inner
// resolver's options that are registered as format rules. These are the rules
// that formatCommandResolver promotes from off to warn.
func (r formatCommandResolver) formatOptionRuleNames() []string {
  if r.ruleNames == nil {
    // Only a resolver literal built without its constructor, as unit tests
    // do, lacks the memo; every production construction sets ruleNames.
    return r.computeFormatOptionRuleNames()
  }
  r.ruleNames.once.Do(func() {
    r.ruleNames.names = r.computeFormatOptionRuleNames()
  })
  return r.ruleNames.names
}

// computeFormatOptionRuleNames does the uncached work behind
// formatOptionRuleNames: collect the inner resolver's option names that are
// registered format rules, sorted. The result order is stable (sorted) so
// memoizing it does not change any caller's observed ordering.
func (r formatCommandResolver) computeFormatOptionRuleNames() []string {
  options := resolverOptions(r.inner)
  names := make([]string, 0, len(options))
  for name := range options {
    if isRegisteredFormatRule(name) {
      names = append(names, name)
    }
  }
  if len(names) == 0 {
    // No `format` block configured: fall back to the default always-on set so
    // the formatter still runs, with documented defaults plus any
    // .vscode/settings.json overrides folded into defaultOptions.
    for name := range r.defaultOptions {
      names = append(names, name)
    }
  }
  sort.Strings(names)
  return names
}

// resolverOptions extracts the raw options map from a resolver whose concrete
// type exposes one. Returns nil for resolver types that don't carry per-rule
// options (e.g. bare RuleConfig).
func resolverOptions(resolver RuleResolver) RuleOptionsMap {
  switch r := resolver.(type) {
  case boundProjectRuleResolver:
    return resolverOptions(r.RuleResolver)
  case InlineRuleResolver:
    return r.Options
  case *ConfigStore:
    return r.flattenOptions()
  default:
    return nil
  }
}

// isRegisteredFormatRule reports whether `name` is both registered in the
// global rule registry and tagged as a format rule via the FormatRule marker.
func isRegisteredFormatRule(name string) bool {
  rule, ok := registered.rules[name]
  return ok && isFormatRule(rule)
}

// sortedKeys returns the sorted slice of keys from a string-keyed set.
func sortedKeys(input map[string]struct{}) []string {
  names := make([]string, 0, len(input))
  for name := range input {
    names = append(names, name)
  }
  sort.Strings(names)
  return names
}

// filterFormatFindings keeps only findings produced by FormatRule
// implementations that also carry at least one autofix edit.
// `RunFormat` calls this so the format-only subcommand never applies
// lint-class edits, and so a contributor format rule that reports a
// fixable diagnostic via bare `ctx.Report` (no edits attached) does
// not silently disappear — format mode is write-only, so a no-edit
// finding has nothing to do here. `RunFix`, by contrast, applies
// every finding regardless of category — fix is the run-everything
// entry point.
func filterFormatFindings(findings []*Finding) []*Finding {
  out := make([]*Finding, 0, len(findings))
  for _, finding := range findings {
    if finding != nil && finding.IsFormat && len(finding.Fix) > 0 {
      out = append(out, finding)
    }
  }
  return out
}
