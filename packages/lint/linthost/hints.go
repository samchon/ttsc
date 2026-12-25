package linthost

import (
  "fmt"
  "io"
  "os"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// RunLSPHints prints the editor-completion corpus every project rule published
// for this project, as JSON.
//
// Unlike the other LSP verbs this takes no `--uri`: a corpus describes the
// Program, not a document. It loads a Program only when the resolved config
// declares a rule that can publish one, because a corpus is a projection of what
// a project rule's Check found — which is why the caller is expected to cache
// the answer only while project and rule/config inputs remain valid, never per
// editor request.
//
// An empty corpus is a successful answer. A project with no hint-publishing rule
// is the common case, and a caller must be able to tell it apart from a failure;
// a nonzero exit here would read as "the project is broken".
//
// @evidence contracts/common.md#principled-implementation Resolved project settings gate Program construction and passed-state corpus projection; the command serializes empty corpora as successful arrays while propagating configuration or acquisition failures.
// @evidence contracts/common.md#clear-and-simple-design Parsing, shared corpus computation and JSON output remain separate so resident sessions reuse the same computation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Empty nonpublishing projects are real supported outcomes; contributor metadata panics lose only that corpus through the existing protected publication boundary.
// @evidence contracts/common.md#meaningful-documentation Native prose explains Program scope, demand-driven work, caller caching and successful emptiness; paragraphs and tags follow documentation guidance.
// @evidence contracts/portability.md#os-neutral-implementation RunLSPHints carries native cwd/config/source identity through shared LSP parsing, rule and conditional Program acquisition. Hint trigger/completion protocol strings are distinct from those native paths; JSON/error output uses process streams. The entry constructs no shell text and introduces no OS-name file-case assumption.
// @evidence contracts/performance.md#efficient-algorithms Options/config and active publisher metadata are processed before conditional Program/project evaluation. Each passed stateful provider adds its own projection work, then h hints are tested for nonempty insertion/scope/after and accumulated. Temporary kept/output slices scale with published hint records, with nested string/slice backing shared with provider values; final JSON adds payload bytes. The nonpublisher gate avoids Program work but not flags/config checks, so no complete constant-cost or unmeasured speedup is claimed.
// @evidence contracts/performance.md#reuse-equivalent-work acquireRules validates recorded config dependencies before resident memo reuse, while acquireProgram applies its host's current Program policy. Project-cycle invalidation remains with the request/Program owner; this command adds no independent corpus-response cache. Caller reuse must establish unchanged project and rule/config inputs and valid passed published state, not merely an unchanged document or quiet watcher.
// @evidence contracts/performance.md#bound-retention-and-release-resources The computation defers its acquisition callback; one-shot close drops standalone checker state while a resident host retains its warm Program. Hint records and JSON buffers are temporary here, with nested backing potentially retained by publisher state. The current project cycle and config/Program caches can outlive this response under their separate owners; this entry sets no hint/payload-byte cap, cache eviction or caller deadline.
func RunLSPHints(args []string) int {
  return theProcess.runLSPHintsWithIO(args, os.Stdout, os.Stderr)
}

func (p *lintProcess) runLSPHintsWithIO(args []string, stdout, stderr io.Writer) int {
  opts, ok := parseLSPCommandOptionsWithIO("lsp-hints", args, stderr)
  if !ok {
    return 2
  }
  opts.process = p
  hints, code := computeLSPHints(opts)
  if code != 0 {
    return code
  }
  return writeJSONWithIO(stdout, stderr, hints)
}

// computeLSPHints builds the corpus for one project. Split from RunLSPHints so
// the resident lsp-serve loop reuses it over a warm Program, the same split
// computeLSPDiagnostics and computeLSPCodeActions already take.
func computeLSPHints(opts *lspCommandOptions) ([]publicrule.Hint, int) {
  stderr := opts.stderrWriter()
  rules, generation, err := loadEditorRules(opts, false)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return nil, 2
  }
  engine := opts.resident.editor.lintEngineFor(rules, generation, opts.cwd)
  if err := engine.ConfigError(); err != nil {
    fmt.Fprintln(stderr, err)
    return nil, 2
  }
  publishes, needsChecker := engine.hasHintPublisher()
  if !publishes {
    // Nothing the config declared can publish a corpus, so there is no
    // projection to take and the Program is never built. A project with no
    // hint-publishing rule is the common case, and it used to pay a full parse
    // and bind — and a checker build, when any unrelated file rule was
    // type-aware — to arrive at this same empty answer.
    return []publicrule.Hint{}, 0
  }
  prog, parseDiags, closeProgram, err := acquireProgram(opts, needsChecker)
  if closeProgram != nil {
    defer closeProgram()
  }
  if err != nil {
    fmt.Fprintf(stderr, "@ttsc/lint: %v\n", err)
    return nil, 2
  }
  if prog == nil || len(parseDiags) > 0 {
    // The compiler arguments or the tsconfig are invalid, so there is no
    // Program and no rule ran. tsgo owns these diagnostics, and failing here
    // would make an editor treat a broken tsconfig as a broken plugin. A nil
    // Program without diagnostics reaches the same answer rather than a JSON
    // null, which a caller decoding an array would read as a broken plugin too.
    return []publicrule.Hint{}, 0
  }
  // The daemon's diagnostics usually checked the same rules just before.
  detach := opts.resident.editor.bindEditorCycle(prog, engine, false)
  defer detach()
  return collectProjectHints(stderr, prog.runProjectCycle(engine)), 0
}

// hasHintPublisher reports whether any declared project rule can publish a
// corpus, and whether serving those rules needs a type checker.
//
// Both answers come from the registration table and the resolved config, so
// they are available before a Program exists — which is the point. A rule that
// the config never declared, or turned off, cannot contribute to the corpus,
// and collectProjectHints would skip it after the Program was built anyway.
//
// The checker answer is deliberately narrower than Engine.NeedsTypeChecker.
// That flag is engine-wide, so one type-aware *file* rule would make this verb
// build a checker no corpus reads. Here a checker is requested only when a rule
// that actually publishes hints declined to say it needs none — the same
// conservative default every other project rule gets.
func (e *Engine) hasHintPublisher() (publishes bool, needsChecker bool) {
  if e == nil {
    return false, false
  }
  for _, name := range e.registry.projectNames() {
    setting := e.projectSettings[name]
    if !setting.Declared || setting.Severity == SeverityOff {
      continue
    }
    adapter, exists := e.registry.projects[name]
    if !exists {
      continue
    }
    if _, publisher := adapter.inner.(publicrule.HintRule); !publisher {
      continue
    }
    publishes = true
    if !adapter.declinesTypeChecker {
      // Every publisher's need is folded in rather than returning early: one
      // rule declining a checker does not spare a sibling that reads one.
      needsChecker = true
    }
  }
  return publishes, needsChecker
}

// collectProjectHints gathers the editor-completion corpus every declared
// project rule published for this Program.
//
// It runs after evaluateProject rather than inside it, because a corpus is a
// projection of finished state: asking mid-check would publish whatever the rule
// had indexed so far. Nothing calls this during `ttsc check`, so a rule's Hints
// is never invoked, and its corpus never allocated, unless an editor asks.
//
// A rule is asked only when it passed and published state — the same gate a file
// rule writes by hand against ProjectRulePassed. A rule that failed produced a
// corpus describing a Program it just rejected, and offering that would complete
// against facts the rule itself disowns.
func collectProjectHints(stderr io.Writer, cycle *projectCycle) []publicrule.Hint {
  if cycle == nil || cycle.results == nil {
    return nil
  }
  hints := []publicrule.Hint{}
  for _, name := range cycle.registry.projectNames() {
    result, exists := cycle.results.byName[name]
    if !exists || result.reporter == nil {
      continue
    }
    adapter, exists := cycle.registry.projects[name]
    if !exists {
      continue
    }
    provider, ok := adapter.inner.(publicrule.HintRule)
    if !ok {
      continue
    }
    snapshot := result.reporter.snapshot()
    if snapshot.Status != publicrule.ProjectRulePassed || snapshot.State == nil {
      continue
    }
    hints = append(hints, ruleHints(stderr, name, provider, result, snapshot)...)
  }
  return hints
}

// ruleHints calls one rule's Hints behind a recover barrier and drops the hints
// a rule cannot have meant.
//
// The barrier matches the metadata-inspection contract: a contributor panicking
// while describing itself loses its contribution rather than the process. This
// path is worse than most to leave unguarded — it runs inside an editor session,
// where a crash is not a failed build but a language server that stopped
// answering.
func ruleHints(
  stderr io.Writer,
  name string,
  provider publicrule.HintRule,
  result projectCycleResult,
  snapshot publicrule.ProjectRuleResult,
) (hints []publicrule.Hint) {
  if stderr == nil {
    stderr = os.Stderr
  }
  defer func() {
    if recovered := recover(); recovered != nil {
      fmt.Fprintf(
        stderr,
        "@ttsc/lint: project rule %q panicked while publishing hints: %v; dropping its corpus\n",
        name,
        recovered,
      )
      hints = nil
    }
  }()
  published := provider.Hints(&publicrule.HintContext{
    Identity: result.identity,
    State:    snapshot.State,
    Severity: publicrule.Severity(result.severity),
    Options:  result.options,
  })
  kept := make([]publicrule.Hint, 0, len(published))
  for _, hint := range published {
    if !usableHint(hint) {
      continue
    }
    kept = append(kept, hint)
  }
  return kept
}

// usableHint reports whether a hint can be offered at all.
//
// A hint with no scope would apply anywhere on any line, which is never what a
// rule meant — it would surface in every decorator and every string literal — so
// it is dropped rather than honored. A hint with no After is the same mistake
// spelled differently: it matches every line in scope, so the corpus fires on an
// empty doc comment. An empty Insert completes to nothing.
func usableHint(hint publicrule.Hint) bool {
  return hint.Insert != "" &&
    hint.Trigger.Scope != "" &&
    hint.Trigger.After != ""
}
