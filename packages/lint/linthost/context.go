package linthost

import (
  "encoding/json"
  "sync"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimdw "github.com/microsoft/typescript-go/shim/diagnosticwriter"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// Context is the per-(file, rule) handle the engine passes to `Check`.
//
// `Options` is the raw JSON payload resolved for this source file from the
// same config entries as Severity. One option slot preserves its scalar or
// object shape; multiple positional options are an array. A severity-only
// override may retain a matching earlier entry's payload. Nil means no effective
// payload was supplied; rules then use their supported defaults.
//
// Engine-owned fields are read-only to rules. The Context and its file memo
// live for one file walk; Checker may be nil for an AST-only invocation.
//
// @evidence contracts/common.md#principled-implementation The handle binds source identity, checker, resolved severity and raw options to one file/rule pair, keeping reports under that pair's policy.
// @evidence contracts/common.md#clear-and-simple-design Public inputs describe rule evaluation; private collector, capability flags and memo keep dispatch and retention ownership inside the engine.
// @evidence contracts/common.md#prohibited-implementation-shortcuts File-invariant data is shared through an owned memo, not patched onto foreign AST nodes or global compiler objects.
// @evidence contracts/common.md#meaningful-documentation Native prose explains options shape, read-only ownership and lifetime; member comments describe nil checker, directory origin and severity.
// @evidence contracts/portability.md#os-neutral-implementation CurrentDirectory carries the host's native directory spelling, not a URL; path-consuming rules use native filepath abstractions and own identity/capability resolution. This handle preserves that input without inferring filesystem case policy from an OS name or constructing process arguments.
// @evidenceExclude contracts/performance.md#efficient-algorithms Context is a declaration of data shape and chooses no algorithm or processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Context is a declaration of data shape and coordinates no computation that could be shared.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Context is a declaration of data shape; the code that holds its values owns their lifetime.
type Context struct {
  // File is the source whose text and byte positions reports use.
  File *shimast.SourceFile

  // Checker is the shared checker when required; AST-only calls may omit it.
  Checker *shimchecker.Checker

  // CurrentDirectory is the compiler's directory for resolving project paths.
  CurrentDirectory string

  // Severity is this file's resolved diagnostic policy for the current rule.
  Severity Severity

  // Options is the resolved JSON payload; nil selects the rule's defaults.
  Options json.RawMessage

  rule           Rule
  isFormat       bool
  tags           []publicrule.DiagnosticTag
  quarantined    bool
  collect        func(*Finding)
  projectResults publicrule.ProjectResultReader
  fileMemo       *fileMemo
  shared         *sharedFile
  cycleMemo      *cycleMemo
  astCache       *fileASTCache
  external       *externalReads
  modules        programModules
  patterns       *userPatternCache
  // compiler answers for the options Checker works with, and is empty where
  // Checker is nil.
  compiler ruleCompilerOptions
  // decodedOptions keeps the decoded Options. See ruleOptionsCache.getForContext.
  decodedOptions any
}

// cycleMemo caches read-only derived values across files within a single
// Engine lint cycle (such as per-cycle filesystem stat/import resolution and
// config base-directory realpaths). A fresh instance is created per lint cycle
// and discarded on return, so no cross-cycle staleness is possible.
type cycleMemo struct {
  values sync.Map
  // Only a physical index confirmed in this cycle can answer config matches.
  // Selection populates it before parallel file rules start.
  freshPhysicalPaths *physicalPaths
  // targets is the resident host's index, or one made for this cycle.
  targets     *importTargets
  targetsOnce sync.Once
  // inputs records what the rules read outside the Program, and is nil in a
  // check that records no inputs. A linked check always records them.
  inputs *projectInputReader
}

func (m *cycleMemo) importTargets() *importTargets {
  m.targetsOnce.Do(func() {
    if m.targets == nil {
      m.targets = newImportTargets()
      m.targets.inputs = m.inputs
    }
  })
  return m.targets
}

func (c *Context) cycleValue(key any) (any, bool) {
  if c == nil || c.cycleMemo == nil {
    return nil, false
  }
  return c.cycleMemo.values.Load(key)
}

func (c *Context) setCycleValue(key, value any) {
  if c == nil || c.cycleMemo == nil {
    return
  }
  c.cycleMemo.values.Store(key, value)
}

// astValue returns a pure-AST derived value cached for this *ast.SourceFile
// across resident cycles when a fileASTCache is attached, falling back to the
// per-file walk memo otherwise.
func (c *Context) astValue(key any) (any, bool) {
  if c == nil {
    return nil, false
  }
  if c.astCache != nil {
    return c.astCache.load(key)
  }
  return c.fileValue(key)
}

func (c *Context) setASTValue(key, value any) {
  if c == nil {
    return
  }
  if c.astCache != nil {
    c.astCache.store(key, value)
    return
  }
  c.setFileValue(key, value)
}

// fileMemo caches file-invariant values that rules would otherwise
// recompute once per visited node. The engine binds one instance per
// source file and shares it across every Context it builds for that
// file's rules. Whole-file tables, such as security bindings or top-level
// JSX declarations, can be computed once instead of rescanned at every
// matching node. Each file's walk is serial and gets its own instance,
// so the map needs no locking. The memo becomes collectible after the walk;
// it is not reused across changed files or later runs.
//
// Keys are sentinel zero-size struct values whose distinct types make
// collisions impossible without a central registry; the engine never
// inspects them, keeping the hook general.
type fileMemo struct {
  values map[any]any
}

// fileValue returns the cached value stored under key, reporting whether
// one was present. A nil memo (a Context built outside the engine, e.g.
// in a focused unit test) always misses, so callers transparently fall
// back to recomputing.
func (c *Context) fileValue(key any) (any, bool) {
  if c == nil || c.fileMemo == nil || c.fileMemo.values == nil {
    return nil, false
  }
  value, ok := c.fileMemo.values[key]
  return value, ok
}

// setFileValue records value under key for the rest of this file's walk.
// A nil memo drops the write, leaving the caller to recompute on the next
// request. Missing cache storage changes cost rather than rule meaning.
func (c *Context) setFileValue(key, value any) {
  if c == nil || c.fileMemo == nil {
    return
  }
  if c.fileMemo.values == nil {
    c.fileMemo.values = map[any]any{}
  }
  c.fileMemo.values[key] = value
}

// DecodeOptions unmarshals the effective options blob into out. A nil Context
// or absent bytes returns nil without changing out, so initialized defaults
// remain intact. A severity-only override may still have inherited bytes.
//
// Decoding uses encoding/json semantics, including any destination unmarshaler;
// this adapter does not validate the rule's option schema. An invalid payload
// or destination returns the decoder's error. A type error may leave out partly
// updated, so callers must handle the error before using the decoded result.
//
// @evidence contracts/common.md#principled-implementation encoding/json decodes the preserved payload into the rule's chosen schema; absent options leave initialized defaults intact.
// @evidence contracts/common.md#clear-and-simple-design The adapter owns JSON transport only, leaving schema defaults and validation with the rule.
// @evidence contracts/common.md#prohibited-implementation-shortcuts It uses the ordinary decoder and propagates its error rather than rewriting malformed input to satisfy a particular rule.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish absent and inherited payloads, initialized defaults, supported decoding hooks, schema ownership and partial updates on errors before separate tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Context.DecodeOptions performs no filesystem or process operation of its own.
// @evidence contracts/performance.md#efficient-algorithms Absent bytes return immediately; otherwise encoding/json scans payload bytes and decodes destination fields, allocating required maps, slices and pointers. Custom unmarshaler work is additional; delegation is not fixed-step merely because this wrapper has no loop.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Decoding mutates a caller-supplied destination and may invoke its unmarshaler, so equivalent bytes alone do not establish a shareable completed effect.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Decoded values belong to the caller's destination, including partial updates on type errors. This wrapper retains no additional result, handle or task; any custom unmarshaler's resources remain its owner's responsibility.
func (c *Context) DecodeOptions(out interface{}) error {
  if c == nil || len(c.Options) == 0 {
    return nil
  }
  return json.Unmarshal(c.Options, out)
}

// Finding is one rule-emitted diagnostic before it gets converted into a
// driver Diagnostic. `IsFormat` mirrors the dispatching rule's category
// so the `format` subcommand's filter can route findings without
// re-querying the registry. The `fix` subcommand applies automatic edits
// from both categories.
//
// File is nil for project-wide diagnostics. Fixes and suggestions remain
// separate because only fixes participate in automatic rewriting.
//
// @evidence contracts/common.md#principled-implementation The record distinguishes rule identity, severity, source range, automatic edits, opt-in edits and project diagnostics without conflating their meanings.
// @evidence contracts/common.md#clear-and-simple-design One diagnostic record carries rendering and editing data; the private failure flag keeps host failures out of inline suppression.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Category and failure status come from dispatch and recovery, not inferred message text or consumer-specific rule names.
// @evidence contracts/common.md#meaningful-documentation Native prose and separated member comments explain byte units, nil file, edit ownership and command treatment.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Finding is a declaration of data shape and performs no filesystem, path or process operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Finding is a declaration of data shape and chooses no algorithm or processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Finding is a declaration of data shape and coordinates no computation that could be shared.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Finding is a declaration of data shape; the code that holds its values owns their lifetime.
type Finding struct {
  // Rule is the registered identity attached to the diagnostic.
  Rule string

  // Severity is the reporting policy, including errors produced by the host.
  Severity Severity

  // File owns the range; nil identifies a project-wide diagnostic.
  File *shimast.SourceFile

  // Pos is the inclusive starting byte offset within File.
  Pos int

  // End is the exclusive ending byte offset within File.
  End int

  // Message explains the finding to the user.
  Message string

  // Fix contains automatic replacements copied from the reporting rule.
  Fix []TextEdit

  // Suggestions contains separately selected editor actions with owned edits.
  Suggestions []Suggestion

  // IsFormat marks findings eligible for the format-only command.
  IsFormat bool

  // Tags classify what the finding is (unnecessary, deprecated), for an editor
  // to render it distinctively. Populated from the rule's TaggedRule marker at
  // dispatch and shared by that rule's findings; treat this metadata as read-only.
  Tags []publicrule.DiagnosticTag

  // RelatedInformation are secondary locations this finding points at, each with
  // a message. Positions are byte offsets into File, normalized against it at
  // report time, so the LSP renderer resolves them against File's text
  // and attaches File's own URI.
  RelatedInformation []publicrule.RelatedInformation

  engineFailure bool
}

// TextEdit is one byte-range source replacement used by a fix or suggestion.
// Positions use the same byte offsets as shim AST nodes and must point inside
// the finding's source file.
//
// @evidence contracts/common.md#principled-implementation A half-open byte interval and replacement text express deletion, insertion and replacement in the same units as compiler positions.
// @evidence contracts/common.md#clear-and-simple-design Three fields describe one edit without coupling it to automatic or user-selected application.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Edits target explicit source ranges rather than mutating foreign AST objects or substituting expected output.
// @evidence contracts/common.md#meaningful-documentation Native prose and separated member comments define interval bounds, insertion and replacement units.
// @evidenceExclude contracts/portability.md#os-neutral-implementation TextEdit is a declaration of data shape and performs no filesystem, path or process operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms TextEdit is a declaration of data shape and chooses no algorithm or processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work TextEdit is a declaration of data shape and coordinates no computation that could be shared.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources TextEdit is a declaration of data shape; the code that holds its values owns their lifetime.
type TextEdit struct {
  // Pos is the inclusive starting byte offset; Pos == End inserts text.
  Pos int

  // End is the exclusive ending byte offset in the finding's source file.
  End int

  // Text replaces the selected bytes; empty text deletes the interval.
  Text string
}

// Suggestion is an opt-in editor action attached to a finding. Unlike Fix,
// suggestion edits are never consumed by `ttsc fix` or source.fixAll.ttsc;
// the LSP host exposes them as individual quick fixes selected by the user.
//
// Reporting omits actions with an empty title or edit list.
//
// @evidence contracts/common.md#principled-implementation A title and source edits represent a user-selected action, distinct from the diagnostic's automatic fix.
// @evidence contracts/common.md#clear-and-simple-design The record contains only editor presentation and replacements; reporting owns copying and omission of unusable actions.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Suggestions use the supported quick-fix path rather than disguising optional transformations as automatic fixes.
// @evidence contracts/common.md#meaningful-documentation Native prose states opt-in application, excluded automatic commands and member ownership with separated comments.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Suggestion is a declaration of data shape and performs no filesystem, path or process operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Suggestion is a declaration of data shape and chooses no algorithm or processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Suggestion is a declaration of data shape and coordinates no computation that could be shared.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Suggestion is a declaration of data shape; the code that holds its values owns their lifetime.
type Suggestion struct {
  // Title is the nonempty label presented for this quick fix.
  Title string

  // Edits are replacements in the finding's file, copied during reporting.
  Edits []TextEdit
}

// Report records a finding at the given node's source range. The pos is
// trimmed past leading trivia (whitespace + comments) so the renderer's
// `path:line:col` banner points at the offending token, not the start of
// the surrounding indentation. A finding is silently dropped if the
// configured severity is `off` (defensive: the engine already filters
// by severity before calling Check, but Report is the final gate).
// A nil node is also dropped. Use an engine-bound Context for collection.
//
// @evidence contracts/common.md#principled-implementation Delegating to ReportFix without edits preserves node range normalization and the current rule's severity gate.
// @evidence contracts/common.md#clear-and-simple-design The diagnostic-only convenience shares the node reporting implementation instead of duplicating collection policy.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Reports use compiler positions and the bound collector; no guessed location or special expected diagnostic is inserted.
// @evidence contracts/common.md#meaningful-documentation Native prose explains trivia trimming and disabled-rule behavior, with tags separated from the description.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Context.Report performs no filesystem or process operation of its own.
// @evidence contracts/performance.md#efficient-algorithms Delegation clamps the node range in constant work and scans t leading-trivia bytes before collection, O(t) plus the rule-name and collector callbacks. No edit list is copied for this diagnostic-only call.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Collection emits a new finding for this invocation; equal messages or nodes alone do not prove that suppressing a later report preserves effects.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The new finding transfers to the bound collector, whose host owns the per-file/run population. This wrapper retains no separate history, handle or task.
func (c *Context) Report(node *shimast.Node, message string) {
  c.ReportFix(node, message)
}

// ReportFix records a node-scoped finding with optional autofix edits.
// The diagnostic range is bounded to File and trimmed past leading trivia.
// Edits are copied but their ranges are validated by the edit application path.
// A nil node or off severity drops the report; collection requires an engine-bound Context.
//
// @evidence contracts/common.md#principled-implementation nodeFindingRange bounds positions before reading trivia; collection preserves the configured severity and copies caller-owned edits.
// @evidence contracts/common.md#clear-and-simple-design One operation owns node diagnostics with automatic edits; the helper owns coordinate normalization independently of edit applicability.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The operation reports the actual node under the bound rule, leaving invalid edit rejection to its supported application boundary.
// @evidence contracts/common.md#meaningful-documentation The native comment distinguishes diagnostic normalization, edit copying and application-time validation before its tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Context.ReportFix performs no filesystem or process operation of its own.
// @evidence contracts/performance.md#efficient-algorithms Range clamping is constant work; trivia scanning examines t source bytes and edit cloning copies m records, O(t+m) plus the rule-name and collector callbacks. The finding stores O(m) copied edit records while immutable replacement strings remain shared.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Reporting mutates the bound collector for one invocation; this operation owns no identity or protocol for sharing or suppressing equivalent reporting effects.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The finding and copied edit slice transfer to the bound collector; the host owns the accumulated population. This method retains no separate historical result, handle or task.
func (c *Context) ReportFix(node *shimast.Node, message string, edits ...TextEdit) {
  if c.Severity == SeverityOff || node == nil {
    return
  }
  pos, end := c.nodeFindingRange(node)
  c.collect(&Finding{
    Rule:     c.rule.Name(),
    Severity: c.Severity,
    File:     c.File,
    Pos:      pos,
    End:      end,
    Message:  message,
    Fix:      cloneTextEdits(edits),
    IsFormat: c.isFormat,
    Tags:     c.tags,
  })
}

// ReportSuggestion records a node-scoped finding with one opt-in editor
// action. The diagnostic is still reported when edits is empty, but no quick
// fix is advertised.
//
// An empty title also omits the action. Edits are copied when retained.
// A nil node or off severity drops the report; use an engine-bound Context.
//
// @evidence contracts/common.md#principled-implementation The node range is normalized independently of newSuggestions, which retains only titled actions with copied edits while preserving the diagnostic.
// @evidence contracts/common.md#clear-and-simple-design The single-action method separates user-selected edits from automatic fixes and delegates action construction to one helper.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Optional edits are explicitly suggestions and never promoted to automatic fixes to satisfy a consumer.
// @evidence contracts/common.md#meaningful-documentation Native prose explains diagnostic retention, omitted actions and edit copying, with separate descriptive and tag blocks.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Context.ReportSuggestion performs no filesystem or process operation of its own.
// @evidence contracts/performance.md#efficient-algorithms Range clamping is constant work; scanning t trivia bytes and copying m retained edit records costs O(t+m) plus rule-name and collector callbacks. Empty titles or edits allocate no action, and immutable strings remain shared.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each invocation emits a diagnostic with opt-in actions; equal inputs alone do not permit suppressing its collector effect.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The finding and copied action edits transfer to the host collector. This operation owns no separate history, handle or task; the host owns the accumulated findings.
func (c *Context) ReportSuggestion(node *shimast.Node, message string, title string, edits ...TextEdit) {
  if c.Severity == SeverityOff || node == nil {
    return
  }
  pos, end := c.nodeFindingRange(node)
  c.collect(&Finding{
    Rule:        c.rule.Name(),
    Severity:    c.Severity,
    File:        c.File,
    Pos:         pos,
    End:         end,
    Message:     message,
    Suggestions: newSuggestions(title, edits),
    IsFormat:    c.isFormat,
    Tags:        c.tags,
  })
}

// ReportFixSuggestions records one node-scoped diagnostic with an optional
// automatic fix and any number of opt-in editor suggestions. Each slice is
// cloned before collection so a rule cannot mutate a previously reported
// finding through retained backing storage.
// A nil node or off severity drops the report; use an engine-bound Context.
//
// @evidence contracts/common.md#principled-implementation One normalized node range anchors the diagnostic, while independent copies preserve automatic and opt-in edits under their distinct application semantics.
// @evidence contracts/common.md#clear-and-simple-design The combined report assembles one Finding using shared normalization and cloning helpers instead of emitting duplicate diagnostics.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Fix and suggestion channels remain explicit; optional actions are not hidden in automatic rewrite data.
// @evidence contracts/common.md#meaningful-documentation The comment explains the combined diagnostic and caller-slice ownership; Suggestion documents which empty actions cloning omits.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Context.ReportFixSuggestions performs no filesystem or process operation of its own.
// @evidence contracts/performance.md#efficient-algorithms With t trivia bytes, f fix records, s supplied suggestions and e retained suggestion edit records, normalization and cloning cost O(t+f+s+e) plus callbacks. Storage is O(f+s+e), including capacity reserved for omitted actions; immutable strings remain shared.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The collector receives one effectful diagnostic per invocation; no operation-owned identity or protocol establishes that repeated reports may be shared or suppressed.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Copied fix and suggestion records transfer with the finding to the host collector. This operation retains no separate history or native resource; the host owns the per-file/run population.
func (c *Context) ReportFixSuggestions(
  node *shimast.Node,
  message string,
  fix []TextEdit,
  suggestions ...Suggestion,
) {
  if c.Severity == SeverityOff || node == nil {
    return
  }
  pos, end := c.nodeFindingRange(node)
  c.collect(&Finding{
    Rule:        c.rule.Name(),
    Severity:    c.Severity,
    File:        c.File,
    Pos:         pos,
    End:         end,
    Message:     message,
    Fix:         cloneTextEdits(fix),
    Suggestions: cloneSuggestions(suggestions),
    IsFormat:    c.isFormat,
    Tags:        c.tags,
  })
}

// nodeFindingRange bounds an arbitrary rule-supplied node before reading the
// current file's source text. Contributors can accidentally report a node from
// another file, whose otherwise valid Pos may exceed this Context's source.
func (c *Context) nodeFindingRange(node *shimast.Node) (int, int) {
  if node == nil {
    return shimdw.NormalizeLintRange(c.File, 0, 0)
  }
  pos := node.Pos()
  if c.File != nil && pos >= 0 && pos <= len(c.File.Text()) {
    pos = shimscanner.GetTokenPosOfNode(node, c.File, false)
  }
  return shimdw.NormalizeLintRange(c.File, pos, node.End())
}

// ReportRange records a finding at an explicit byte range inside the
// current file. Use this when the rule wants to highlight a sub-token of
// a node (e.g. an operator inside a BinaryExpression).
// Off severity or a missing File drops the report; use an engine-bound Context.
//
// @evidence contracts/common.md#principled-implementation Delegating without edits to ReportRangeFix preserves half-open byte range normalization and severity handling for sub-node diagnostics.
// @evidence contracts/common.md#clear-and-simple-design The range-only convenience reuses the range collector rather than introducing another reporting policy.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The caller supplies actual source byte positions; reporting does not infer ranges from expected message text.
// @evidence contracts/common.md#meaningful-documentation The native comment defines explicit byte ranges and a sub-token use case before its tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Context.ReportRange performs no filesystem or process operation of its own.
// @evidence contracts/performance.md#efficient-algorithms Delegation normalizes the supplied byte range in constant work with no trivia scan or edit copy, plus the rule-name and collector callbacks.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each invocation emits a new diagnostic; equal ranges and messages alone do not establish permission to suppress its collector effect.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The new finding transfers to the host collector, which owns the per-file/run population. This wrapper owns no separate history, handle or task.
func (c *Context) ReportRange(pos, end int, message string) {
  c.ReportRangeFix(pos, end, message)
}

// ReportRangeFix records an explicit-range finding with optional autofix edits.
// A missing File drops the report. Diagnostic coordinates are normalized;
// edit ranges are copied unchanged for validation during application.
// Off severity also drops the report; use an engine-bound Context.
//
// @evidence contracts/common.md#principled-implementation NormalizeLintRange bounds the explicit diagnostic to its file while copied replacements retain their own coordinates and application validation.
// @evidence contracts/common.md#clear-and-simple-design Explicit range reporting avoids constructing synthetic AST nodes and retains the same Finding transport as node reports.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Source coordinates pass through the supported normalization helper rather than patched compiler node positions.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes missing-file behavior, diagnostic bounds and edit validation with separated tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Context.ReportRangeFix performs no filesystem or process operation of its own.
// @evidence contracts/performance.md#efficient-algorithms Range clamping is constant work and cloning m edit records costs O(m), plus rule-name and collector callbacks. Stored edit records occupy O(m) space; replacement strings remain shared and no trivia scan runs.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Reporting mutates the bound collector for one invocation, without an operation-owned identity or protocol for sharing equivalent effects.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Finding and copied edits transfer to the host collector. This method owns no separate history or native resource; the host owns accumulated findings.
func (c *Context) ReportRangeFix(pos, end int, message string, edits ...TextEdit) {
  if c.Severity == SeverityOff || c.File == nil {
    return
  }
  pos, end = shimdw.NormalizeLintRange(c.File, pos, end)
  c.collect(&Finding{
    Rule:     c.rule.Name(),
    Severity: c.Severity,
    File:     c.File,
    Pos:      pos,
    End:      end,
    Message:  message,
    Fix:      cloneTextEdits(edits),
    IsFormat: c.isFormat,
    Tags:     c.tags,
  })
}

// ReportRangeSuggestion records an explicit-range finding with one opt-in
// editor action. Suggestion edits stay separate from automatic fixes and are
// ignored by `ttsc fix` and source.fixAll.ttsc.
// Empty titles or edit lists omit the action while retaining the diagnostic.
// Off severity or a missing File drops the report; use an engine-bound Context.
//
// @evidence contracts/common.md#principled-implementation Normalized source coordinates and a separately copied titled action preserve diagnostic location and opt-in rewrite meaning.
// @evidence contracts/common.md#clear-and-simple-design The explicit-range counterpart uses the common suggestion constructor without fabricating a node or automatic fix.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The action stays in the supported suggestion channel; no command-specific automatic rewrite exception is added.
// @evidence contracts/common.md#meaningful-documentation Native prose states source scope, automatic-command exclusion and empty-action behavior before its tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Context.ReportRangeSuggestion performs no filesystem or process operation of its own.
// @evidence contracts/performance.md#efficient-algorithms Constant range clamping and copying m retained edit records cost O(m) plus callbacks, without scanning trivia. Empty titles or edits allocate no action; retained edit storage is O(m) with shared immutable strings.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each invocation collects one diagnostic; matching coordinates or action payloads alone do not permit suppressing the reporting effect.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The finding and copied action transfer to the host collector. This method owns no historical cache, handle or task; the host owns the per-file/run population.
func (c *Context) ReportRangeSuggestion(pos, end int, message string, title string, edits ...TextEdit) {
  if c.Severity == SeverityOff || c.File == nil {
    return
  }
  pos, end = shimdw.NormalizeLintRange(c.File, pos, end)
  c.collect(&Finding{
    Rule:        c.rule.Name(),
    Severity:    c.Severity,
    File:        c.File,
    Pos:         pos,
    End:         end,
    Message:     message,
    Suggestions: newSuggestions(title, edits),
    IsFormat:    c.isFormat,
    Tags:        c.tags,
  })
}

// ReportRangeSuggestions records a finding at an explicit range with several
// candidate suggestions. It is the range counterpart of ReportFixSuggestions,
// added so the public contributor surface can offer a choice at a sub-token
// range and not only at a whole node.
//
// Unusable actions with an empty title or edit list are omitted; retained
// actions own copies of their edits.
// Off severity or a missing File drops the report; use an engine-bound Context.
//
// @evidence contracts/common.md#principled-implementation Normalizing the primary range and cloning each usable action preserves a single diagnostic with independent user-selected alternatives.
// @evidence contracts/common.md#clear-and-simple-design A range report plus the shared multi-action cloning helper expresses alternatives without duplicate diagnostics or synthetic nodes.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Alternative edits remain explicit suggestions rather than a sequence of compensating automatic transformations.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain sub-token alternatives, omitted actions and owned edits with a separate tag block.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Context.ReportRangeSuggestions performs no filesystem or process operation of its own.
// @evidence contracts/performance.md#efficient-algorithms With s supplied suggestions and e retained edit records, constant range clamping and ordered action cloning cost O(s+e) plus callbacks. Storage is O(s+e), including capacity reserved for omitted actions; strings remain shared and trivia is not scanned.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work One invocation produces one collector effect with its ordered choices; no operation-owned sharing identity or protocol permits suppressing later reports.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Copied choices and edit records transfer with the finding to the host collector. This method owns no separate historical state, handle or task; the host controls accumulated finding lifetime.
func (c *Context) ReportRangeSuggestions(pos, end int, message string, suggestions ...Suggestion) {
  if c.Severity == SeverityOff || c.File == nil {
    return
  }
  pos, end = shimdw.NormalizeLintRange(c.File, pos, end)
  c.collect(&Finding{
    Rule:        c.rule.Name(),
    Severity:    c.Severity,
    File:        c.File,
    Pos:         pos,
    End:         end,
    Message:     message,
    Suggestions: cloneSuggestions(suggestions),
    IsFormat:    c.isFormat,
    Tags:        c.tags,
  })
}

// ReportRelated records a node-scoped finding with related source locations.
// Each related location's Pos/End is normalized against the current file,
// like a range finding, so a rule that miscomputed an offset
// cannot point the editor outside the file.
// Related records are copied. A nil node or off severity drops the report;
// use an engine-bound Context for collection.
//
// @evidence contracts/common.md#principled-implementation The primary node and copied secondary ranges are independently bounded to the same source, matching the renderer's single-file related-location model.
// @evidence contracts/common.md#clear-and-simple-design One Finding carries the primary message and related locations; normalizeRelated owns copying and coordinate policy.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Related locations use actual supplied positions and supported normalization rather than patched source identities.
// @evidence contracts/common.md#meaningful-documentation Native prose states same-file ownership, byte bounds and the reason for normalization before its tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Context.ReportRelated performs no filesystem or process operation of its own.
// @evidence contracts/performance.md#efficient-algorithms Node normalization scans t trivia bytes and copying r related records clamps each in constant work, O(t+r) plus rule-name and collector callbacks. Stored records occupy O(r) space while immutable messages remain shared.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each invocation emits a new diagnostic with related locations; equal messages or ranges do not establish permission to suppress its collector effect.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The finding and copied related records transfer to the host collector. This method owns no separate history, handle or task; the host owns accumulated findings.
func (c *Context) ReportRelated(node *shimast.Node, message string, related ...publicrule.RelatedInformation) {
  if c.Severity == SeverityOff || node == nil {
    return
  }
  pos, end := c.nodeFindingRange(node)
  c.collect(&Finding{
    Rule:               c.rule.Name(),
    Severity:           c.Severity,
    File:               c.File,
    Pos:                pos,
    End:                end,
    Message:            message,
    RelatedInformation: c.normalizeRelated(related),
    IsFormat:           c.isFormat,
    Tags:               c.tags,
  })
}

// ReportRangeRelated records an explicit-range finding with related source
// locations. Both the primary range and each related range are normalized
// against the current file.
//
// Related locations are copied; locations in other files require a different
// reporting API and cannot be represented by this method.
// Off severity or a missing File drops the report; use an engine-bound Context.
//
// @evidence contracts/common.md#principled-implementation Independent normalization bounds primary and secondary byte intervals to the renderer's common file identity, and copied locations isolate caller storage.
// @evidence contracts/common.md#clear-and-simple-design The explicit-range method reuses the related-location helper while keeping node-dependent trivia trimming out of this path.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The method exposes its single-file limitation rather than compensating with guessed foreign-file coordinates.
// @evidence contracts/common.md#meaningful-documentation Native prose supplies normalization, copying and the unsupported cross-file distinction before its separated tags.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Context.ReportRangeRelated performs no filesystem or process operation of its own.
// @evidence contracts/performance.md#efficient-algorithms Primary clamping is constant work and copying r related records normalizes each in constant work, O(r) plus callbacks. Stored records occupy O(r) space with shared immutable messages; no trivia scan runs.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Reporting mutates the collector for one invocation; matching primary or secondary ranges alone do not make repeated reporting effects shareable.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Finding and related-record ownership transfers to the host collector. This method retains no separate historical state or native resource; the host controls the per-file/run population.
func (c *Context) ReportRangeRelated(pos, end int, message string, related ...publicrule.RelatedInformation) {
  if c.Severity == SeverityOff || c.File == nil {
    return
  }
  pos, end = shimdw.NormalizeLintRange(c.File, pos, end)
  c.collect(&Finding{
    Rule:               c.rule.Name(),
    Severity:           c.Severity,
    File:               c.File,
    Pos:                pos,
    End:                end,
    Message:            message,
    RelatedInformation: c.normalizeRelated(related),
    IsFormat:           c.isFormat,
    Tags:               c.tags,
  })
}

// normalizeRelated copies the caller's related locations and bounds each range
// to the current file, so the stored Finding owns its slice and every position
// is already safe for the renderer. Returns nil for an empty input, keeping the
// Finding field nil rather than a zero-length slice.
func (c *Context) normalizeRelated(related []publicrule.RelatedInformation) []publicrule.RelatedInformation {
  if len(related) == 0 {
    return nil
  }
  out := make([]publicrule.RelatedInformation, 0, len(related))
  for _, item := range related {
    pos, end := shimdw.NormalizeLintRange(c.File, item.Pos, item.End)
    out = append(out, publicrule.RelatedInformation{
      Pos:     pos,
      End:     end,
      Message: item.Message,
    })
  }
  return out
}

// cloneTextEdits returns a shallow copy of `edits` so that the caller's
// variadic slice cannot be mutated through the stored Finding. Returns nil
// when the input is empty, keeping the Finding.Fix field nil rather than
// a zero-length slice.
func cloneTextEdits(edits []TextEdit) []TextEdit {
  if len(edits) == 0 {
    return nil
  }
  out := make([]TextEdit, len(edits))
  copy(out, edits)
  return out
}

func newSuggestions(title string, edits []TextEdit) []Suggestion {
  if title == "" || len(edits) == 0 {
    return nil
  }
  return []Suggestion{{Title: title, Edits: cloneTextEdits(edits)}}
}

func cloneSuggestions(suggestions []Suggestion) []Suggestion {
  if len(suggestions) == 0 {
    return nil
  }
  cloned := make([]Suggestion, 0, len(suggestions))
  for _, suggestion := range suggestions {
    if suggestion.Title == "" || len(suggestion.Edits) == 0 {
      continue
    }
    cloned = append(cloned, Suggestion{Title: suggestion.Title, Edits: cloneTextEdits(suggestion.Edits)})
  }
  if len(cloned) == 0 {
    return nil
  }
  return cloned
}
