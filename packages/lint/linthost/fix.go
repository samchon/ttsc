// Autofix orchestration for the `@ttsc/lint fix` subcommand.
//
// RunFix drives the fix cascade: it repeatedly runs the native lint engine
// and applies any emitted automatic TextEdit fixes until no more fixable
// findings remain or maxFixPasses is reached. After the cascade settles, it
// runs a final diagnostic pass so remaining issues are surfaced in the
// normal error stream.
package linthost

import (
  "cmp"
  "crypto/sha256"
  "fmt"
  "io"
  "os"
  "path/filepath"
  "slices"
  "sort"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimdw "github.com/microsoft/typescript-go/shim/diagnosticwriter"

  "github.com/samchon/ttsc/packages/ttsc/driver/diagnosticcompletion"
)

// maxFixPasses bounds the native fix cascade. Real-world cascades (noVar →
// preferConst → eqeqeq …) settle in a handful of passes; the cap exists so
// a buggy rule that re-reports its own edit cannot loop forever.
const maxFixPasses = 10

// RunFix implements `@ttsc/lint fix`: apply autofixes, then report any
// remaining type or lint diagnostics without emitting JavaScript.
//
// @evidence contracts/common.md#principled-implementation The command rejects emit and delegates to the bounded all-rule fix cascade, which preserves per-finding edit atomicity and finishes with compiler and lint diagnostics.
// @evidence contracts/common.md#clear-and-simple-design Shared flag parsing and edit selection serve fix and format while this entry point selects all-rule diagnostics policy.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The pass cap detects a nonconverging fixer and reports failure instead of hiding repeated edits with retries or expected-source substitutions.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes applying fixes, remaining diagnostics and no JavaScript emission; cascade comments explain ownership and the convergence cap.
// @evidence contracts/portability.md#os-neutral-implementation RunFix resolves native cwd/config/source paths through shared flag and compiler-host helpers. The cascade resolves writable finding paths with filepath, orders them deterministically and writes each source in the encoding and byte order mark its bytes on disk have, unless those bytes no longer hold the text the findings were made from. Per-finding selection atomicity is not a transactional file-write guarantee; no shell text or OS-name case assumption represents these paths.
// @evidence contracts/performance.md#efficient-algorithms Flags/config are loaded once, then at most ten lint/edit passes run. A pass that writes files updates that one Program from those files and reparses only the files whose text changed. A path that is not a source file reloads the Program. Final compiler and lint diagnostics follow. Work includes each pass's source/checker/rule visits, grouped edit selection, sorted file paths, transformed and written bytes, and any reload. The pass cap bounds iterations rather than project/byte work or evaluator time; no fixed total command cost is claimed.
// @evidence contracts/performance.md#reuse-equivalent-work The invocation reuses its resolved policy and Engine across cascade passes. Unwritten files keep their AST findings. Type findings stand for files the edit's dependency graph does not reach. Rules that declare no cache scope run again. A converged pass's findings are kept instead of repeating that walk. Config evaluation retains its own dependency-validated reuse policy. Effectful source writes and diagnostics are not shared across invocations merely because flags or edit values match.
// @evidence contracts/performance.md#bound-retention-and-release-resources Reload closes the old standalone checker before acquiring a new Program, and the final deferred close drops the current checker on every later return. Program, findings and per-file edit/output buffers become reclaimable when otherwise unreferenced; policy/Engine live for the command and global registries/config caches retain separate state. There is no total source/output byte bound, caller deadline or rollback of earlier successful file writes on later failure.
func RunFix(args []string) int {
  return runFixWithIO(args, os.Stdout, os.Stderr)
}

func runFixWithIO(args []string, stdout, stderr io.Writer) int {
  if stdout == nil {
    stdout = io.Discard
  }
  if stderr == nil {
    stderr = io.Discard
  }
  opts, err := parseSubcommandFlagsWithIO("fix", args, stdout, stderr)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return 2
  }
  if opts.emit {
    fmt.Fprintln(stderr, "@ttsc/lint fix: --emit is not supported")
    return 2
  }
  opts.noEmit = true
  opts.diagnosticReport = diagnosticcompletion.Capture("fix", args)
  return runFix(opts, stdout, stderr)
}

func runFix(opts *subcommandOpts, stdout, stderr io.Writer) int {
  rules, err := loadRules(opts.pluginsJSON, opts.cwd, opts.tsconfig)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return 2
  }
  engine, err := newFixEngine(rules, opts.cwd)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return 2
  }
  engine.SetSerial(opts.singleThreaded)
  load := loadProgramOptions{
    needsRuleChecker: engine.needsStandalone,
    parsedFiles:      shimcompiler.NewParsedFileCache(),
  }
  prog, code := loadFixProgram(opts, load, stderr)
  if code != 0 {
    return code
  }
  defer func() {
    if prog != nil {
      prog.close()
    }
  }()

  totalFixes := 0
  state := &LoadedProgramCheckState{}

  // `ttsc fix` applies edits from BOTH lint-class rules and
  // format-class rules. The dual `ttsc format` subcommand exists for
  // the format-only path; fix is the "run everything" entry point so
  // users don't have to chain two invocations. The engine emits both
  // kinds of findings in one pass — no filtering needed here.
  cascadeConverged := false
  var finalFindings []*Finding
  for pass := 0; pass < maxFixPasses; pass++ {
    engine.resetUnknownDirectives()
    state.prepareLintCycle(prog, engine, nil)
    // Fix reads the whole lint scope because it prints diagnostics once the
    // cascade settles, and writes only the project's own files: an imported
    // source reaches the report below, never the disk.
    findings := prog.runLintCycle(engine)
    state.finishLintCycle(prog)
    // A file with a syntax error keeps its text: its tree is a guess, and the
    // error is reported below beside its findings.
    fixed, moved, err := applyFindingFixesTracked(
      opts.cwd,
      parsedFormatFindings(prog.projectWritableFindings(findings)),
    )
    if err != nil {
      fmt.Fprintln(stderr, err)
      return 3
    }
    if len(moved) == 0 {
      cascadeConverged = true
      finalFindings = findings
      break
    }
    totalFixes += fixed
    state.followChanges(true, moved)
    if !refreshCascadeProgram(prog, moved) {
      prog, code = reloadFixProgram(prog, opts, load, stderr)
      if code != 0 {
        return code
      }
      state.clearResidentLintState()
      state.fileCache.clear()
      state.projectResults.clear()
    }
  }
  if !cascadeConverged {
    // A non-converged exit means at least one rule kept emitting
    // edits on every pass — typically a buggy fixer that doesn't
    // settle the diagnostic it produces. The remaining findings still
    // surface below as ordinary diagnostics, and the exit code below
    // is bumped to 2 so a CI gate like `ttsc fix && echo ok` does not
    // silently accept the buggy-fixer state.
    fmt.Fprintf(stderr,
      "@ttsc/lint: fix cascade did not converge after %d passes; remaining diagnostics are reported below\n",
      maxFixPasses)
  }

  var astDiags []*shimast.Diagnostic
  var lintDiags []*shimdw.LintDiagnostic
  if cascadeConverged {
    // The final pass wrote zero edits, so prog and engine state are unchanged
    // and finalFindings already hold the complete lint diagnostics.
    astDiags = prog.programDiagnostics()
    lintDiags = findingsToLintDiagnostics(finalFindings)
  } else {
    engine.resetUnknownDirectives()
    var err error
    astDiags, lintDiags, err = collectDiagnostics(prog, engine)
    if err != nil {
      fmt.Fprintln(stderr, err)
      return 2
    }
  }
  warnUnknownRules(stderr, engine.UnknownRules())
  // The report covers the whole Program at the text now on disk, so the
  // launcher needs no check of its own after this command (#2486).
  var errCount int
  opts.diagnosticReport.Report(stderr, func(w io.Writer) {
    errCount = shimdw.FormatMixedDiagnostics(w, astDiags, lintDiags, opts.cwd)
  })
  if errCount > 0 {
    return 2
  }
  if !cascadeConverged {
    // Diagnostics may all be warnings (or empty) yet the cascade did
    // not settle — surface the failure as exit 2 so the warning above
    // is not lost in a shell `&& echo ok` pipeline.
    return 2
  }
  if opts.verbose && totalFixes > 0 {
    fmt.Fprintf(stdout, "@ttsc/lint: fixed=%d edits\n", totalFixes)
  }
  return 0
}

// newFixEngine prepares the engine of a fix command in cwd.
//
// `ttsc fix` runs lint autofixes AND format-rule edits in one pass. Formatting
// is configured solely through the `format` block (a format/* key in `rules`
// is dropped), so the resolver is wrapped in formatCommandResolver to
// force-activate the format rules that block configured — the same promotion
// `ttsc format` applies to a configured block.
//
// The configured resolver shares its format-rule roster across the fix
// cascade. A plain fix with no `format` block applies lint fixes alone.
// `ttsc format` owns the always-on default rules. This policy is pinned by
// format_policy_selects_rules_and_files_test.go and the website lint docs.
func newFixEngine(rules RuleResolver, cwd string) (*Engine, error) {
  engine := NewEngineWithResolver(newConfiguredFormatCommandResolver(rules))
  engine.SetCurrentDirectory(cwd)
  return engine, engine.ConfigError()
}

// loadFixProgram loads the TypeScript program for a fix/format pass with
// NoEmit forced on and the command line's own settings filled into options.
// Returns (nil, 2) when loading or config parsing fails.
func loadFixProgram(opts *subcommandOpts, options loadProgramOptions, stderr io.Writer) (*program, int) {
  options.forceNoEmit = true
  options.outDir = opts.outDir
  options.semanticConfigPath = opts.semanticConfigPath
  options.singleThreaded = opts.singleThreaded
  options.checkers = opts.checkers
  options.tsgoArgs = opts.tsgoArgs
  options.tsgoArgsCwd = opts.tsgoArgsCwd
  options.projectIdentity = opts.projectIdentity
  prog, parseDiags, err := loadProgram(opts.cwd, opts.tsconfig, options)
  if err != nil {
    fmt.Fprintf(stderr, "@ttsc/lint: %v\n", err)
    return nil, 2
  }
  if len(parseDiags) > 0 {
    shimdw.FormatASTDiagnosticsWithColorAndContext(stderr, parseDiags, opts.cwd)
    return nil, 2
  }
  return prog, 0
}

// reloadFixProgram closes `current` and loads a fresh program from disk.
// Used between cascade passes so the engine sees edits applied in the
// previous pass rather than stale in-memory AST nodes.
func reloadFixProgram(current *program, opts *subcommandOpts, options loadProgramOptions, stderr io.Writer) (*program, int) {
  if current != nil {
    current.close()
  }
  return loadFixProgram(opts, options, stderr)
}

// refreshCascadeProgram moves prog to the files this pass found moved. Every
// write has already reached disk, so one reconstruction reads the whole batch
// at its new text, which is the batch order Session.ApplyAll uses for an
// overlay. False means a path is not a source file and the caller reloads.
func refreshCascadeProgram(prog *program, written []string) bool {
  if prog == nil || len(written) == 0 {
    return true
  }
  before := prog.tsProgram
  updates, loads, ok := prog.applyChangedSources(written, nil)
  if cascadeObserved != nil {
    parsed := replacedSources(before.SourceFiles(), prog.tsProgram.SourceFiles())
    *cascadeObserved = append(*cascadeObserved, cascadePass{Parsed: parsed, Loads: loads, Updates: updates})
  }
  return ok
}

// fileFixes groups all pending automatic TextEdit fixes for a single file,
// one edit group per finding so a multi-edit atomic fix stays all-or-nothing
// during selection. `text` is the source content at the time the findings were
// collected; byte offsets in `groups` are relative to this snapshot.
type fileFixes struct {
  path   string
  text   string
  groups []*Finding
}

// applyFindingFixes groups all fixable findings by file, resolves each
// file path to an absolute form, then applies the edit batches in
// deterministic order (sorted by path). Returns the total number of edits
// written to disk.
func applyFindingFixes(cwd string, findings []*Finding) (int, error) {
  fixed, _, err := applyFindingFixesTracked(cwd, findings)
  return fixed, err
}

// applyFindingFixesTracked applies edits and returns the paths whose text no
// longer is what the findings were made from: the files this pass wrote, and
// the files with pending edits that something else saved first. A pass settles
// a cascade only when it names no path.
func applyFindingFixesTracked(cwd string, findings []*Finding) (int, []string, error) {
  return applyFindingFixesWithTrace(cwd, findings, nil)
}

// A trace records only successful writes near the format pass limit (#2124).
// Digests describe individual files, never project or checker equivalence.
type formatWrite struct {
  before, after [sha256.Size]byte
  rules         []string
}

func applyFindingFixesWithTrace(cwd string, findings []*Finding, trace map[string]formatWrite) (int, []string, error) {
  byFile := map[string]*fileFixes{}
  for _, finding := range findings {
    if finding == nil || finding.File == nil || len(finding.Fix) == 0 {
      continue
    }
    path := string(finding.File.FileName())
    if path == "" {
      continue
    }
    if !filepath.IsAbs(path) {
      path = filepath.Join(cwd, path)
    }
    if abs, err := filepath.Abs(path); err == nil {
      path = abs
    }
    bucket := byFile[path]
    if bucket == nil {
      bucket = &fileFixes{path: path, text: finding.File.Text()}
      byFile[path] = bucket
    }
    bucket.groups = append(bucket.groups, finding)
  }

  paths := make([]string, 0, len(byFile))
  for p := range byFile {
    paths = append(paths, p)
  }
  sort.Strings(paths)
  total := 0
  moved := make([]string, 0, len(paths))
  for _, p := range paths {
    bucket := byFile[p]
    fixed, changed, err := applyTextEditsToFile(bucket.path, bucket.text, bucket.groups, trace)
    if err != nil {
      return total, moved, err
    }
    if changed {
      moved = append(moved, bucket.path)
    }
    total += fixed
  }
  return total, moved, nil
}

// applyTextEditsToFile selects a non-overlapping, per-finding-atomic set of
// edits from `groups` (one group per finding), applies them to `source` in
// source order without shifting snapshot offsets, and writes the
// result to `path`. Returns the number of edits applied, or 0 when no edits
// survive selection. moved reports that the file no longer reads as `source`:
// this call rewrote it, or an outside save did and this call left it alone.
func applyTextEditsToFile(path, source string, groups []*Finding, trace map[string]formatWrite) (applied int, moved bool, err error) {
  var rules map[string]struct{}
  if trace != nil {
    rules = make(map[string]struct{})
  }
  selected := selectTextEditGroups(source, groups, rules)
  if len(selected) == 0 {
    return 0, false, nil
  }
  next := applySelectedTextEdits(source, selected)
  if next == source {
    return 0, false, nil
  }
  wrote, err := writeEditedSource(path, source, next)
  if err != nil {
    return 0, false, err
  }
  if !wrote {
    return 0, true, nil
  }
  if trace != nil {
    trace[path] = formatWrite{
      before: sha256.Sum256([]byte(source)),
      after:  sha256.Sum256([]byte(next)),
      rules:  sortedKeys(rules),
    }
  }
  return len(selected), true, nil
}

// applySelectedTextEdits renders validated, source-ordered disjoint edits.
// Every range still addresses the original snapshot, so each unchanged span
// and replacement is copied once rather than copying the whole file per edit.
// Selection owns range validation, duplicate removal and overlap decisions.
func applySelectedTextEdits(source string, selected []TextEdit) string {
  if len(selected) == 0 {
    return source
  }
  var out strings.Builder
  cursor := 0
  for _, edit := range selected {
    out.WriteString(source[cursor:edit.Pos])
    out.WriteString(edit.Text)
    cursor = edit.End
  }
  out.WriteString(source[cursor:])
  return out.String()
}

// selectTextEdits filters and sorts `edits` into a non-overlapping
// application sequence. Out-of-bounds edits and exact duplicates are
// removed first; the remainder is sorted by start position then end
// position (left to right). A greedy scan then keeps the earliest-starting
// edit and drops any that overlap with it, producing a disjoint set.
func selectTextEdits(sourceLen int, edits []TextEdit) []TextEdit {
  if len(edits) == 0 {
    return nil
  }
  sorted := make([]TextEdit, 0, len(edits))
  seen := map[TextEdit]struct{}{}
  for _, edit := range edits {
    if edit.Pos < 0 || edit.End < edit.Pos || edit.End > sourceLen {
      continue
    }
    if _, exists := seen[edit]; exists {
      continue
    }
    seen[edit] = struct{}{}
    sorted = append(sorted, edit)
  }
  sort.SliceStable(sorted, func(i, j int) bool {
    if sorted[i].Pos != sorted[j].Pos {
      return sorted[i].Pos < sorted[j].Pos
    }
    if sorted[i].End != sorted[j].End {
      return sorted[i].End < sorted[j].End
    }
    return sorted[i].Text < sorted[j].Text
  })

  selected := make([]TextEdit, 0, len(sorted))
  lastEnd := -1
  // lastInsertAt marks the offset of the previously-selected edit when that
  // edit was a zero-width insert (Pos==End), else -1. A new zero-width
  // insert at that same offset must be dropped: two coincident inserts both
  // pass the `edit.Pos < lastEnd` gate and concatenate at one point, making
  // competing replacement intentions into a single unintended result. This
  // edit-level selector keeps one winner and drops the rest; selectTextEditGroups turns that drop
  // into a whole-finding skip, which is the contract rule.TextEdit states. A
  // zero-width insert sitting at the end of a prior NON-empty edit is left
  // alone: it applies cleanly after the replacement and is a legitimate
  // adjacency.
  lastInsertAt := -1
  for _, edit := range sorted {
    if edit.Pos < lastEnd {
      continue
    }
    if edit.Pos == edit.End && edit.Pos == lastInsertAt {
      continue
    }
    selected = append(selected, edit)
    lastEnd = edit.End
    if edit.Pos == edit.End {
      lastInsertAt = edit.Pos
    } else {
      lastInsertAt = -1
    }
  }
  return selected
}

// selectTextEditGroups selects a non-overlapping application sequence from
// per-finding edit GROUPS, applying each group all-or-nothing. Unlike
// selectTextEdits, which resolves conflicts edit-by-edit, this keeps a
// finding's multi-edit fix atomic: a fix such as noImportTypeSideEffects emits
// an `import type` insert paired with an inline `type` deletion, and applying
// only one member emits invalid code (`import type { type A }`). Groups are
// considered earliest-edit-first, and a group is accepted only when every one
// of its edits coexists — under the same disjointness rules as selectTextEdits
// — with the edits already accepted from earlier groups. If any member would be
// dropped (it overlaps an already-selected group, duplicates an already-
// selected edit, is a coincident zero-width insert, or is out of bounds), the
// WHOLE group is skipped so the owning finding re-fires on the next cascade
// pass rather than half-applying (samchon/ttsc#605).
// When rules is nonnil, record the names of accepted groups for diagnostics.
func selectTextEditGroups(source string, groups []*Finding, rules map[string]struct{}) []TextEdit {
  type editGroup struct {
    finding *Finding
    edits   []TextEdit
  }
  order := make([]editGroup, 0, len(groups))
  total := 0
  for _, finding := range groups {
    if finding != nil && len(finding.Fix) > 0 {
      edits := distinctTextEdits(finding.Fix)
      order = append(order, editGroup{finding: finding, edits: edits})
      total += len(edits)
    }
  }
  slices.SortStableFunc(order, func(a, b editGroup) int {
    return compareTextEdits(a.edits[0], b.edits[0])
  })
  selection := newTextEditSelection(total)
  flattenEnd := -1
  for _, group := range order {
    // Two groups can each fit only because the other is broken (#2124).
    // Flatten the earlier one first and remeasure the other next pass.
    // An intervening newline keeps their columns independent. Breaking
    // must stay parallel even for chains longer than the pass limit.
    flatten := group.finding.Rule == (formatPrintWidth{}).Name() && len(group.finding.Fix) == 1 &&
      !hasLineBreak(group.edits[0].Text)
    if flatten && flattenEnd >= 0 && !sliceContainsNewline(source, flattenEnd, group.edits[0].Pos) {
      continue
    }
    if !selection.accept(len(source), group.edits) {
      continue
    }
    if flatten {
      flattenEnd = group.edits[0].End
    }
    if rules != nil {
      rules[group.finding.Rule] = struct{}{}
    }
  }
  return selection.edits()
}

// textEditSelection holds the accepted edits of one source in order.
//
// A rule that lays out a whole file reports one group reaching from its first
// line to its last, and every smaller group behind it belongs between edits
// already accepted. The buffer therefore keeps its free room at the front line
// of the scan: buffer[:settled] starts before every group still to come, and
// buffer[pending:] lies ahead. A group moves only the accepted edits inside its
// own range, never the rest of the file (#2126).
type textEditSelection struct {
  buffer           []TextEdit
  settled, pending int
}

// newTextEditSelection makes room for every edit the caller will offer.
func newTextEditSelection(capacity int) textEditSelection {
  return textEditSelection{buffer: make([]TextEdit, capacity), pending: capacity}
}

// accept takes the whole group, or nothing when a member leaves the source or
// collides with an accepted edit or with another member. The group is in order
// and starts no earlier than the groups offered before it.
func (s *textEditSelection) accept(sourceLen int, group []TextEdit) bool {
  for s.pending < len(s.buffer) && compareTextEdits(s.buffer[s.pending], group[0]) < 0 {
    s.buffer[s.settled] = s.buffer[s.pending]
    s.settled++
    s.pending++
  }
  previous := TextEdit{Pos: -1, End: -1}
  if s.settled > 0 {
    previous = s.buffer[s.settled-1]
  }
  fits := func(edit TextEdit) bool {
    ok := edit.Pos >= previous.End && (edit.Pos != edit.End || edit.Pos != previous.Pos)
    previous = edit
    return ok
  }
  behind := s.pending
  for _, edit := range group {
    if edit.Pos < 0 || edit.End < edit.Pos || edit.End > sourceLen {
      return false
    }
    for ; behind < len(s.buffer) && compareTextEdits(s.buffer[behind], edit) < 0; behind++ {
      if !fits(s.buffer[behind]) {
        return false
      }
    }
    if !fits(edit) {
      return false
    }
  }
  if behind < len(s.buffer) && !fits(s.buffer[behind]) {
    return false
  }
  read := s.pending
  s.pending -= len(group)
  write := s.pending
  for _, edit := range group {
    for ; read < behind && compareTextEdits(s.buffer[read], edit) < 0; read++ {
      s.buffer[write] = s.buffer[read]
      write++
    }
    s.buffer[write] = edit
    write++
  }
  return true
}

func (s *textEditSelection) edits() []TextEdit {
  count := copy(s.buffer[s.settled:], s.buffer[s.pending:])
  return s.buffer[:s.settled+count]
}

// distinctTextEdits returns a finding's edits in order, each once. A finding
// that emits the same edit twice still applies its distinct edits, since an
// exact duplicate is not a conflict the way an overlap is. A finding that
// already lists them so keeps its own slice.
func distinctTextEdits(edits []TextEdit) []TextEdit {
  for i := 1; i < len(edits); i++ {
    if compareTextEdits(edits[i-1], edits[i]) >= 0 {
      edits = slices.Clone(edits)
      slices.SortFunc(edits, compareTextEdits)
      return slices.Compact(edits)
    }
  }
  return edits
}

// compareTextEdits orders edits by start, end and text, so selection is
// deterministic and the earliest-starting finding wins a contested range.
func compareTextEdits(a, b TextEdit) int {
  if order := cmp.Or(cmp.Compare(a.Pos, b.Pos), cmp.Compare(a.End, b.End)); order != 0 {
    return order
  }
  return strings.Compare(a.Text, b.Text)
}
