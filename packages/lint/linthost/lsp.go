package linthost

import (
  "context"
  "crypto/sha256"
  "encoding/json"
  "errors"
  "flag"
  "fmt"
  "io"
  "io/fs"
  "net/url"
  "os"
  "path/filepath"
  "sort"
  "strings"
  "unicode/utf16"
  "unicode/utf8"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
  "github.com/samchon/ttsc/packages/ttsc/driver/configloaderscratch"
)

const (
  commandLintFixAll          = "ttsc.lint.fixAll"
  commandLintApplySuggestion = "ttsc.lint.applySuggestion"
  commandFormatDocument      = "ttsc.format.document"
)

type lspPosition struct {
  Line      int `json:"line"`
  Character int `json:"character"`
}

type lspRange struct {
  Start lspPosition `json:"start"`
  End   lspPosition `json:"end"`
}

type lspPositionWire struct {
  Line      *int `json:"line"`
  Character *int `json:"character"`
}

type lspRangeWire struct {
  Start *lspPositionWire `json:"start"`
  End   *lspPositionWire `json:"end"`
}

type lspDiagnostic struct {
  Range              lspRange                `json:"range"`
  Severity           int                     `json:"severity,omitempty"`
  Code               string                  `json:"code,omitempty"`
  CodeDescription    *lspCodeDescription     `json:"codeDescription,omitempty"`
  Source             string                  `json:"source,omitempty"`
  Message            string                  `json:"message"`
  Tags               []int                   `json:"tags,omitempty"`
  RelatedInformation []lspRelatedInformation `json:"relatedInformation,omitempty"`
}

// lspLocation is the LSP Location: a URI plus a range inside it. The lint
// sidecar only ever emits locations in the file being linted, so the URI is
// always that file's, but the field is present because LSP requires it on every
// related location.
type lspLocation struct {
  URI   string   `json:"uri"`
  Range lspRange `json:"range"`
}

// lspRelatedInformation is one entry of a diagnostic's relatedInformation: a
// secondary location the finding points at, with a message naming the link. The
// editor renders each as a clickable line under the diagnostic.
type lspRelatedInformation struct {
  Location lspLocation `json:"location"`
  Message  string      `json:"message"`
}

// lspCodeDescription mirrors the proxy's LSPCodeDescription: a docs URL for the
// diagnostic's Code, which editors surface as the link on the rule id in the
// Problems panel. ruleDocumentationURL derives the href per rule family (see
// rule_docs.go); rules with no vetted page leave the whole field absent.
type lspCodeDescription struct {
  Href string `json:"href"`
}

type lspCommand struct {
  Title     string            `json:"title"`
  Command   string            `json:"command"`
  Arguments []json.RawMessage `json:"arguments,omitempty"`
}

type lspCodeAction struct {
  Title       string      `json:"title"`
  Kind        string      `json:"kind,omitempty"`
  Command     *lspCommand `json:"command,omitempty"`
  IsPreferred bool        `json:"isPreferred,omitempty"`
}

type lspCodeActionContextWire struct {
  Only []string `json:"only,omitempty"`
}

type lspTextEdit struct {
  Range   lspRange `json:"range"`
  NewText string   `json:"newText"`
}

type lspWorkspaceEdit struct {
  Changes map[string][]lspTextEdit `json:"changes,omitempty"`
}

type lspSuggestionSelection struct {
  Rule            string `json:"rule"`
  Message         string `json:"message"`
  Pos             int    `json:"pos"`
  End             int    `json:"end"`
  SuggestionIndex int    `json:"suggestionIndex"`
  Title           string `json:"title"`
  SourceHash      string `json:"sourceHash"`
  Fingerprint     string `json:"fingerprint"`
}

type lspProjectDiagnostics struct {
  URI         string          `json:"uri"`
  Diagnostics []lspDiagnostic `json:"diagnostics"`
}

type lspDiagnosticsResult struct {
  Document []lspDiagnostic        `json:"document"`
  Project  *lspProjectDiagnostics `json:"project,omitempty"`
}

type lspCommandOptions struct {
  argumentsJSON string
  command       string
  contextJSON   string
  // contentStdin reports whether the caller passed --content-stdin. When
  // set, RunLSPExecuteCommand reads the FULL document buffer from os.Stdin
  // (to EOF) and formats that text in memory instead of reading the target
  // file from disk. See lspFormatBuffer.
  contentStdin bool
  // inlineContent is the document buffer when the daemon carried it in the
  // request. A one-shot command leaves it nil and reads stdin instead.
  inlineContent *string
  cwd           string
  pluginsJSON   string
  // rangeJSON carries the editor selection used to limit quickfix.ttsc
  // actions. Source fix-all and format actions remain document-wide.
  rangeJSON          string
  semanticConfigPath string
  tsconfig           string
  uri                string
  projectIdentity    publicrule.ProjectIdentity
  stderr             io.Writer
  process            *lintProcess
  // resident is what a daemon keeps between its requests. Its zero value is a
  // one-shot command.
  resident lspResidency
}

func (o *lspCommandOptions) stderrWriter() io.Writer {
  if o != nil && o.stderr != nil {
    return o.stderr
  }
  return os.Stderr
}

// lspCommandIDs is the workspace/executeCommand ids owned by @ttsc/lint, shared
// by the one-shot verb and the resident lsp-serve loop.
func lspCommandIDs() []string {
  return []string{
    commandLintFixAll,
    commandLintApplySuggestion,
    commandFormatDocument,
  }
}

// lspCodeActionKinds is the CodeActionKind values @ttsc/lint may return.
func lspCodeActionKinds() []string {
  return []string{"quickfix.ttsc", "source.fixAll.ttsc", "source.format"}
}

// RunLSPCommandIDs prints the workspace/executeCommand ids owned by @ttsc/lint.
// It acquires no project. Serialization failures return 2 and output failures
// return 3; the caller owns the standard streams.
//
// @evidence contracts/common.md#principled-implementation The shared lint command registry supplies the exact advertised identifiers, and the ordinary JSON writer preserves serialization/output failures as nonzero exit status.
// @evidence contracts/common.md#clear-and-simple-design This verb exposes registry data only; command dispatch and project evaluation remain separate responsibilities.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Command names are the lint sidecar protocol, not fixture answers or patched language-server registrations.
// @evidence contracts/common.md#meaningful-documentation Native prose explains the registry boundary, absence of project acquisition and output failure codes under documentation-skill guidance.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This verb serializes protocol identifiers without native path, filesystem identity or child-process selection.
// @evidenceExclude contracts/performance.md#efficient-algorithms The verb emits a fixed registry rather than choosing a project processing strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The fixed command list requires no reusable compilation or request coordination.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns stdout; this verb acquires no handle or retained project state.
func RunLSPCommandIDs(args []string) int {
  return runLSPCommandIDsWithIO(args, os.Stdout, os.Stderr)
}

func runLSPCommandIDsWithIO(_ []string, stdout, stderr io.Writer) int {
  return writeJSONWithIO(stdout, stderr, lspCommandIDs())
}

// RunLSPCodeActionKinds prints the CodeActionKind values @ttsc/lint may return.
// These are advertised kinds, not evidence that an action applies to a document.
// It loads no project; JSON/output failures use the shared writer's exit codes.
//
// @evidence contracts/common.md#principled-implementation The same supported action categories used by code-action filtering are published as JSON; availability remains a document query rather than a fabricated capability result.
// @evidence contracts/common.md#clear-and-simple-design Registry publication is separate from per-document rule evaluation and action construction.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The categories encode the supported quick-fix, fix-all and formatting protocol without consumer-specific or test-only kinds.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes advertised kinds from applicable actions and states acquisition/failure behavior under documentation-skill guidance.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Protocol category serialization chooses no native path or process capability.
// @evidenceExclude contracts/performance.md#efficient-algorithms This fixed registry publication chooses no project processing algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work It coordinates no compiler work or cache consumers.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It retains no project or historical state and acquires no owned stream handle.
func RunLSPCodeActionKinds(args []string) int {
  return runLSPCodeActionKindsWithIO(args, os.Stdout, os.Stderr)
}

func runLSPCodeActionKindsWithIO(_ []string, stdout, stderr io.Writer) int {
  return writeJSONWithIO(stdout, stderr, lspCodeActionKinds())
}

// RunLSPDiagnostics prints lint diagnostics for one file URI as LSP JSON.
// The document uses saved project state. Parse diagnostics remain upstream's
// responsibility; lint results may also carry a separate project publication.
// Acquisition/evaluation errors return 2, and output write errors return 3.
//
// @evidence contracts/common.md#principled-implementation The native lint engine supplies saved-project findings, filtered to the physical document identity; compiler source bytes determine UTF-16 primary/related ranges, severity and supported diagnostic tags. Upstream retains ownership of parse diagnostics.
// @evidence contracts/common.md#clear-and-simple-design The verb parses options, evaluates through the shared findings path and serializes one result. Project publications and document findings remain separate payload fields.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Real rule findings supply diagnostics; no source-pattern imitation, consumer exception or foreign server mutation replaces the engine.
// @evidence contracts/common.md#meaningful-documentation Native prose explains saved-state ownership, upstream parse diagnostics, optional project results and error codes under documentation-skill guidance; wire helpers state UTF-16 units and omission behavior.
// @evidence contracts/portability.md#os-neutral-implementation File URLs are decoded to native paths and physical project identity filters the result. Path construction uses filepath operations; source coordinates use compiler line semantics rather than platform newline guesses.
// @evidence contracts/performance.md#efficient-algorithms The owning command includes option/config/Program acquisition, one project cycle, and a document-scoped file walk on the requested target (falling back to the full lint source set only when contributor file rules run alongside an active project rule so sibling live ProjectRuleResult.Report/Fail contributions reach project finalization) before filtering findings. Physical-path resolution is memoized per SourceFile; each primary/related endpoint uses the shared source-file line map, binary-searches its line and counts UTF-16 units from that line start to the endpoint, so long same-line prefixes can be rescanned. Related items/tags and JSON payload bytes add conversion/storage work; no globally linear diagnostic-byte bound or omitted engine/checker cost is claimed.
// @evidence contracts/performance.md#reuse-equivalent-work The shared Program acquisition boundary permits the resident host to reuse its valid current Program under that owner's update/invalidation premises. The document loader obtains current rule policy through acquireRules and its dependency- and discovery-validated config cache; project-cycle reset belongs to the Program/request owner. This verb adds no response cache keyed only by URI, and equal document text alone does not validate project/rule results.
// @evidence contracts/performance.md#bound-retention-and-release-resources The computation defers the acquisition-release callback when returned by the shared findings path; a one-shot callback drops the standalone checker while a resident host keeps its warm Program. Diagnostic arrays/range values and JSON buffers are response-local, with message string backing potentially shared with findings and the latest project-cycle memo retained by the Program. Config/Program caches retain separate state; this entry sets no finding/output-byte cap, cache eviction or caller deadline.
func RunLSPDiagnostics(args []string) int {
  return theProcess.runLSPDiagnosticsWithIO(args, os.Stdout, os.Stderr)
}

func (p *lintProcess) runLSPDiagnosticsWithIO(args []string, stdout, stderr io.Writer) int {
  opts, ok := parseLSPCommandOptionsWithIO("lsp-diagnostics", args, stderr)
  if !ok {
    return 2
  }
  opts.process = p
  result, code := computeLSPDiagnostics(opts)
  if code != 0 {
    return code
  }
  return writeJSONWithIO(stdout, stderr, result)
}

// RunLSPProjectDiagnostics prints the current project-rule publication without
// requiring an open TypeScript document.
// Disabled project rules yield an empty publication that clears older results.
// A project parse failure yields null instead, retaining the host's last good
// publication. Acquisition/evaluation errors return 2; output failures return 3.
//
// @evidence contracts/common.md#principled-implementation Only project rules run, and the logical config URI anchors their publication. An evaluated empty set differs from a project that could not parse, so null does not erase the host's last good answer.
// @evidence contracts/common.md#clear-and-simple-design Project-only evaluation has its own payload boundary while sharing rule loading and Program acquisition with document commands.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Actual rule evaluation determines the publication; a failed parse is not converted to a fabricated successful empty result.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain no-document usage, disabled/parse-failed distinctions and exit codes under the documentation skill's absence and failure guidance.
// @evidence contracts/portability.md#os-neutral-implementation Project anchors are native driver inputs while the published config identity is encoded as a file URL; native path construction remains with filepath and the project identity owner.
// @evidence contracts/performance.md#efficient-algorithms The owning command parses options and loads rule policy/Program before evaluating one project cycle without a document lint pass. Finalization and each rule add their own sorting/evaluation work; each finding, related location and tag is converted and JSON-encoded. UTF-16 endpoints reuse line maps but scan their line prefixes, so repeated long-line endpoints can revisit bytes. Cost includes acquisition, rule/finding/position/output dimensions rather than only the final conversion loop.
// @evidence contracts/performance.md#reuse-equivalent-work acquireRules validates recorded config dependencies and auto-discovery topology before resident memo reuse, and Program acquisition shares the resident host's current state when authorized; the one-shot publication does not introduce an independent stale project-result cache.
// @evidence contracts/performance.md#bound-retention-and-release-resources The computation defers the returned acquisition callback before handling later failures. One-shot close drops the standalone checker; resident Program ownership remains with its host. Publication arrays and JSON buffers are temporary, while findings/message backing and the latest project-cycle memo can remain reachable from the current Program; delegated config caches have separate historical retention. There is no finding/output-byte cap, independent project-history cache or caller deadline here.
func RunLSPProjectDiagnostics(args []string) int {
  return theProcess.runLSPProjectDiagnosticsWithIO(args, os.Stdout, os.Stderr)
}

func (p *lintProcess) runLSPProjectDiagnosticsWithIO(args []string, stdout, stderr io.Writer) int {
  opts, ok := parseLSPCommandOptionsWithIO("lsp-project-diagnostics", args, stderr)
  if !ok {
    return 2
  }
  opts.process = p
  result, code := computeLSPProjectDiagnostics(opts)
  if code != 0 {
    return code
  }
  return writeJSONWithIO(stdout, stderr, result)
}

// computeLSPProjectDiagnostics evaluates only project rules and returns an
// empty publication when they are disabled, allowing the proxy to clear the
// previous generation. Invalid compiler arguments or an invalid tsconfig have
// no publication at all: acquireProgram returns no Program with their
// diagnostics, so the command prints null and the host keeps the producer's
// last good answer instead of clearing it with a broken evaluation.
func computeLSPProjectDiagnostics(opts *lspCommandOptions) (*lspProjectDiagnostics, int) {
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
  prog, _, closeProgram, err := acquireProgram(opts, engine.needsStandalone)
  if closeProgram != nil {
    defer closeProgram()
  }
  if err != nil {
    fmt.Fprintf(stderr, "@ttsc/lint: %v\n", err)
    return nil, 2
  }
  if prog == nil {
    return nil, 0
  }
  detach := opts.resident.editor.bindEditorCycle(prog, engine, false)
  defer detach()
  publication := &lspProjectDiagnostics{
    URI:         fileURL(prog.identity.LogicalConfigPath),
    Diagnostics: []lspDiagnostic{},
  }
  positions := lspPositions{}
  for _, finding := range prog.runProjectCycle(engine).finalize() {
    publication.Diagnostics = append(publication.Diagnostics, positions.diagnostic(finding))
  }
  return publication, 0
}

// computeLSPDiagnostics builds the diagnostics result for one file URI. Split
// from RunLSPDiagnostics so the resident lsp-serve loop can produce the same
// result against a warm Program without re-parsing per verb.
func computeLSPDiagnostics(opts *lspCommandOptions) (lspDiagnosticsResult, int) {
  found, prog, closeProgram, code := lspFindings(opts, true, false)
  if closeProgram != nil {
    defer closeProgram()
  }
  if code != 0 {
    return lspDiagnosticsResult{}, code
  }
  result := lspDiagnosticsResult{Document: []lspDiagnostic{}}
  positions := lspPositions{}
  for _, finding := range filterFindingsForPath(found.lint, mustFilePathFromURI(opts.uri)) {
    result.Document = append(result.Document, positions.diagnostic(finding))
  }
  if prog != nil && prog.projectCycle != nil && len(prog.projectCycle.results.byName) > 0 {
    publication := &lspProjectDiagnostics{
      URI:         fileURL(prog.identity.LogicalConfigPath),
      Diagnostics: []lspDiagnostic{},
    }
    for _, finding := range prog.projectCycle.findings {
      publication.Diagnostics = append(publication.Diagnostics, positions.diagnostic(finding))
    }
    result.Project = publication
  }
  return result, 0
}

// RunLSPCodeActions prints code actions available for one file URI/range.
// Suggestions are range-limited and capture source/content fingerprints for
// later validation. Fix-all and format actions remain document-wide. Excluded
// or outside-project targets yield no actions; evaluation failures return 2.
//
// @evidence contracts/common.md#principled-implementation Context kind filters select supported action categories, valid ranges delimit suggestions, and actual fixable findings determine availability. Suggestion commands retain source hashes and exact finding/edit fingerprints so execution can reject stale choices.
// @evidence contracts/common.md#clear-and-simple-design The lint engine's findings feed the suggestion and fix-all constructors, and the format engine's feed the format constructor; request filtering occurs before project work when no supported kind can apply.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Actions are based on current rule findings rather than canned fixes. node_modules and physical project containment preserve the real edit boundary instead of relying on document spelling alone.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish range-limited suggestions from document-wide actions and describe excluded/error outcomes; helper comments explain fingerprint purpose under documentation-skill guidance.
// @evidence contracts/portability.md#os-neutral-implementation URI decoding and native project containment use filepath and resolved physical anchors; commands retain the editor URI separately for returned edits. No filename is interpolated into shell text.
// @evidence contracts/performance.md#efficient-algorithms Context/range JSON and native target guards are processed before the irrelevant/excluded early return. Otherwise owning config/Program acquisition, one project cycle, and a document-scoped file walk on the requested target (falling back to the full lint source set only when contributor file rules run alongside an active project rule so sibling live ProjectRuleResult.Report/Fail contributions reach project finalization) precede finding/filter passes, memoized per-SourceFile physical-path resolution and suggestion construction. Each immutable SourceFile content hash is shared within the response, but range endpoints still scan UTF-16 line prefixes and every emitted suggestion hashes its finding/edit payload and serializes URI/selection bytes. Work and temporary space include all source, finding, suggestion/edit and final JSON dimensions; no complete linear-byte or fixed-command bound is claimed.
// @evidence contracts/performance.md#reuse-equivalent-work Within one response, suggestions from the same immutable SourceFile share its content hash and line map. In the resident daemon, lint findings come from the engine and file cache that diagnostics use, and format findings from an engine kept while its rules and format defaults stand. Rule loading reuses the dependency- and discovery-validated resident memo, and resident acquisition remains the owning Program reuse boundary; an action's hash does not authorize stale execution.
// @evidence contracts/performance.md#bound-retention-and-release-resources The computation defers the returned acquisition callback; one-shot close drops the standalone checker while resident Program ownership stays with its host. Source-hash maps and action/serialized-selection buffers are response-local. Returned commands carry plain selection data, not AST or compiler lease pointers, although titles/messages can share string backing with findings. The current Program can retain its latest project-cycle memo, and delegated caches retain separate state; no suggestion/output-byte cap, independent response-history cache or caller deadline is introduced.
func RunLSPCodeActions(args []string) int {
  return theProcess.runLSPCodeActionsWithIO(args, os.Stdout, os.Stderr)
}

func (p *lintProcess) runLSPCodeActionsWithIO(args []string, stdout, stderr io.Writer) int {
  opts, ok := parseLSPCommandOptionsWithIO("lsp-code-actions", args, stderr)
  if !ok {
    return 2
  }
  opts.process = p
  actions, code := computeLSPCodeActions(opts)
  if code != 0 {
    return code
  }
  return writeJSONWithIO(stdout, stderr, actions)
}

// computeLSPCodeActions builds the code actions for one file URI/range. Split
// from RunLSPCodeActions so the resident lsp-serve loop reuses it over a warm
// Program.
func computeLSPCodeActions(opts *lspCommandOptions) ([]lspCodeAction, int) {
  acceptsLint := acceptsActionKind(opts.contextJSON, "source.fixAll.ttsc")
  acceptsQuickFix := acceptsActionKind(opts.contextJSON, "quickfix.ttsc")
  acceptsFormat := acceptsActionKind(opts.contextJSON, "source.format")
  quickFixRange, quickFixRangeOK := parseRequestedLSPRange(opts.rangeJSON)
  if acceptsQuickFix && !quickFixRangeOK {
    acceptsQuickFix = false
  }
  if !acceptsLint && !acceptsQuickFix && !acceptsFormat {
    return []lspCodeAction{}, 0
  }
  if lspProjectTargetHasSegment(opts, "node_modules") {
    return []lspCodeAction{}, 0
  }
  if lspProjectTargetOutsideCwd(opts) {
    return []lspCodeAction{}, 0
  }
  found, _, closeProgram, code := lspFindings(opts, acceptsLint || acceptsQuickFix, acceptsFormat)
  if closeProgram != nil {
    defer closeProgram()
  }
  if code != 0 {
    return nil, code
  }
  target := mustFilePathFromURI(opts.uri)
  lintFindings := filterLintFindings(filterFindingsForPath(found.lint, target))
  formatFindings := filterFormatFindings(filterFindingsForPath(found.format, target))
  var actions []lspCodeAction
  if acceptsQuickFix {
    actions = append(actions, lspSuggestionCodeActions(opts, lintFindings, quickFixRange)...)
  }
  if acceptsLint && hasFixableFinding(lintFindings) {
    uriArg, _ := json.Marshal(opts.uri)
    actions = append(actions, lspCodeAction{
      Title:       "Fix all ttsc lint issues",
      Kind:        "source.fixAll.ttsc",
      IsPreferred: true,
      Command: &lspCommand{
        Title:     "Fix all ttsc lint issues",
        Command:   commandLintFixAll,
        Arguments: []json.RawMessage{uriArg},
      },
    })
  }
  if acceptsFormat && hasFormatFinding(formatFindings) {
    uriArg, _ := json.Marshal(opts.uri)
    actions = append(actions, lspCodeAction{
      Title: "Format document with ttsc",
      Kind:  "source.format",
      Command: &lspCommand{
        Title:     "Format document with ttsc",
        Command:   commandFormatDocument,
        Arguments: []json.RawMessage{uriArg},
      },
    })
  }
  return actions, 0
}

// RunLSPExecuteCommand returns a WorkspaceEdit for a lint-owned command.
// It never writes the original project. Suggestions are revalidated against
// current source and findings; stale selections yield no edit. Format can use
// the live buffer from stdin. Checker-dependent operations edit a temporary
// project and return a change for the editor to apply.
//
// Live-buffer AST/source formatting rejects parser-reported ordinary and JS/JSX
// errors. Checker-backed live-buffer formatting also rejects Program syntactic
// diagnostics under the project's compiler options. Unchanged documents yield
// no edit. Cascades must converge within the shared pass limits; acquisition
// and usage failures, including temporary setup/seed failures, return 2. Edit
// application and JSON output write failures return 3. Input and project-copy
// sizes have no independent byte cap; temporary cleanup is best effort.
//
// @evidence contracts/common.md#principled-implementation Supported command IDs dispatch to current-source suggestion validation or atomic finding-group fixes. Live formatting uses the supplied buffer; checker-dependent fixes use a copied project and preserve original-project ownership until the editor applies the returned WorkspaceEdit.
// @evidence contracts/common.md#clear-and-simple-design One command boundary owns option/URI validation, then focused helpers own suggestion selection, lightweight buffer formatting and checker-backed temporary cascades. Shared edit selection/application keeps overlap policy consistent with CLI fixes.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Content/finding/edit fingerprints reject stale suggestions rather than forcing a prior answer onto changed text. Temporary projects serve the actual checker requirement; live-buffer AST/source formatting rejects parser-diagnosed buffers and checker-backed live-buffer formatting rejects Program syntactic diagnostics, rather than receiving compensating partial edits or foreign editor mutations.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state original-project protection, live/disk paths, stale/no-op behavior, convergence and cleanup/size limits under documentation-skill guidance; helper prose explains logical copy spelling versus physical containment.
// @evidence contracts/portability.md#os-neutral-implementation URI and native paths remain distinct. Physical containment guards the original target, while logical project paths locate copied aliases/junctions. Native filepath operations build temporary destinations; compiler parser inputs use the required protocol slash spelling.
// @evidence contracts/performance.md#efficient-algorithms When the active Engine requires no checker, live formatting parses one supplied file per pass and avoids a project copy; a conservative checker requirement selects the seeded project path instead. Disk/seeded commands read and materialize copied project bytes, including separately materialized sibling aliases, then acquire fresh Programs for at most ten passes. Suggestion execution includes repeated current-source hashes, finding/edit fingerprints, edit sorting and per-endpoint UTF-16 line-prefix scans. Edit rendering copies gaps/replacements once after selection, but complete cost also includes config/Program/rule work, copy/parse/selection dimensions and full-document/JSON output bytes. No globally linear command or dominant-stage bound is claimed.
// @evidence contracts/performance.md#reuse-equivalent-work All edits in a pass share one rule/Program generation. Changed text requires another parse/check; a prior finding cannot be reused solely because its URI matches. Existing rule/descriptor acquisition caches retain their own validated-input boundaries.
// @evidence contracts/performance.md#bound-retention-and-release-resources Temporary creation paths clean up on setup failure and defer removal after transfer. Per-pass close drops standalone checkers; ordinary Program references and selection/edit buffers become reclaimable when released. Suggestion acquisition defers its returned callback, preserving resident ownership where applicable. Copied project, uncapped stdin, original/transformed strings, endpoint/output buffers and shared publisher/cache state retain their respective owners; removal errors are best effort and caches have separate historical policies. The command adds no byte or evaluator-runtime bound or caller cancellation deadline.
func RunLSPExecuteCommand(args []string) int {
  return theProcess.runLSPExecuteCommandWithIO(args, os.Stdin, os.Stdout, os.Stderr)
}

func (p *lintProcess) runLSPExecuteCommandWithIO(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
  if stdin == nil {
    stdin = strings.NewReader("")
  }
  if stdout == nil {
    stdout = io.Discard
  }
  if stderr == nil {
    stderr = io.Discard
  }
  opts, ok := parseLSPCommandOptionsWithIO("lsp-execute-command", args, stderr)
  if !ok {
    return 2
  }
  opts.process = p
  edit, code := executeLSPCommand(opts, stdin)
  if code != 0 {
    return code
  }
  return writeJSONWithIO(stdout, stderr, edit)
}

// executeLSPCommand runs one lint-owned command and returns the workspace edit.
// A nil edit with code 0 is a command that changed nothing.
func executeLSPCommand(opts *lspCommandOptions, stdin io.Reader) (any, int) {
  stderr := opts.stderrWriter()
  if opts.command != commandLintFixAll &&
    opts.command != commandLintApplySuggestion &&
    opts.command != commandFormatDocument {
    fmt.Fprintf(stderr, "@ttsc/lint lsp-execute-command: unknown command %q\n", opts.command)
    return nil, 2
  }
  uri, err := firstURIArgument(opts.argumentsJSON)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return nil, 2
  }
  opts.uri = uri
  if opts.command == commandLintApplySuggestion {
    return lspWorkspaceEditForSuggestion(opts)
  }
  // --content-stdin supplies the live document buffer for formatting. AST/source
  // rule sets use a single-file parse; checker-dependent contributors use a
  // temporary project seeded with that buffer. This applies to
  // ttsc.format.document; ttsc.lint.fixAll under --content-stdin is out of
  // scope (lint-class fixes can require a type checker), so it falls back to
  // the disk-based path below.
  if opts.contentStdin && opts.command == commandFormatDocument {
    var content string
    if opts.inlineContent != nil {
      content = *opts.inlineContent
    } else {
      if stdin == nil {
        stdin = strings.NewReader("")
      }
      body, err := io.ReadAll(stdin)
      if err != nil {
        fmt.Fprintf(stderr, "@ttsc/lint lsp-execute-command: read --content-stdin: %v\n", err)
        return nil, 2
      }
      content = string(body)
    }
    return lspFormatBuffer(content, opts)
  }
  return lspWorkspaceEditForCommand(opts)
}

func parseLSPCommandOptions(name string, args []string) (*lspCommandOptions, bool) {
  return parseLSPCommandOptionsWithIO(name, args, os.Stderr)
}

func parseLSPCommandOptionsWithIO(name string, args []string, stderr io.Writer) (*lspCommandOptions, bool) {
  if stderr == nil {
    stderr = io.Discard
  }
  fs := flag.NewFlagSet(name, flag.ContinueOnError)
  fs.SetOutput(stderr)
  cwd := fs.String("cwd", "", "")
  tsconfig := fs.String("tsconfig", "tsconfig.json", "")
  pluginsJSON := fs.String("plugins-json", "", "")
  projectContextJSON := fs.String("project-context-json", "", "")
  uri := fs.String("uri", "", "")
  rangeJSON := fs.String("range-json", "", "")
  contextJSON := fs.String("context-json", "", "")
  command := fs.String("command", "", "")
  argumentsJSON := fs.String("arguments-json", "", "")
  contentStdin := fs.Bool("content-stdin", false, "")
  if err := fs.Parse(args); err != nil {
    return nil, false
  }
  resolvedCwd, err := resolveCwd(*cwd)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return nil, false
  }
  projectIdentity, err := decodeProjectIdentity(*projectContextJSON)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return nil, false
  }
  return &lspCommandOptions{
    argumentsJSON:      *argumentsJSON,
    command:            *command,
    contextJSON:        *contextJSON,
    contentStdin:       *contentStdin,
    cwd:                resolvedCwd,
    pluginsJSON:        *pluginsJSON,
    rangeJSON:          *rangeJSON,
    semanticConfigPath: os.Getenv(semanticConfigPathEnv),
    tsconfig:           *tsconfig,
    uri:                *uri,
    projectIdentity:    projectIdentity,
    stderr:             stderr,
  }, true
}

// lspDocumentFindings are the findings one request collected. Each list can
// also name other files and rules of the other kind; the caller filters them.
type lspDocumentFindings struct {
  lint   []*Finding
  format []*Finding
}

// lspFindings runs the rules a document request needs over one Program. lint
// and format select the engines.
//
// The lint findings come from the engine that diagnostics use, so a request
// about an unchanged document reads what the previous one kept (#2271). A
// contributor format rule can read project results, and its engine therefore
// runs the lint rules too. That engine then answers for both lists, because a
// second evaluation of the project rules would repeat the first.
func lspFindings(opts *lspCommandOptions, lint bool, format bool) (lspDocumentFindings, *program, func(), int) {
  stderr := opts.stderrWriter()
  found := lspDocumentFindings{}
  if opts.uri == "" {
    fmt.Fprintln(stderr, "@ttsc/lint: lsp command requires --uri")
    return found, nil, nil, 2
  }
  target, err := filePathFromURI(opts.uri)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return found, nil, nil, 2
  }
  rules, generation, err := loadEditorRules(opts, format)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return found, nil, nil, 2
  }
  var lintEngine, formatEngine *Engine
  if format {
    formatEngine, err = opts.resident.editor.formatEngineFor(rules, generation, target, opts.cwd)
    if err != nil {
      fmt.Fprintln(stderr, err)
      return found, nil, nil, 2
    }
  }
  formatRunsLint := format && formatEngine.hasContributorFileRules
  if lint && !formatRunsLint {
    lintEngine = opts.resident.editor.lintEngineFor(rules, generation, opts.cwd)
  }
  needsStandalone := false
  for _, engine := range []*Engine{lintEngine, formatEngine} {
    if engine == nil {
      continue
    }
    if err := engine.ConfigError(); err != nil {
      fmt.Fprintln(stderr, err)
      return found, nil, nil, 2
    }
    engine.resetUnknownDirectives()
    needsStandalone = needsStandalone || engine.needsStandalone
  }
  prog, parseDiags, closeProgram, err := acquireProgram(opts, needsStandalone)
  if err != nil {
    fmt.Fprintf(stderr, "@ttsc/lint: %v\n", err)
    return found, nil, nil, 2
  }
  if len(parseDiags) > 0 {
    // tsgo already owns parse diagnostics in the upstream LSP process.
    return found, prog, closeProgram, 0
  }
  run := func(engine *Engine, format bool) []*Finding {
    detach := opts.resident.editor.bindEditorCycle(prog, engine, format)
    defer detach()
    return prog.runDocumentLintCycle(engine, target)
  }
  if lintEngine != nil {
    found.lint = run(lintEngine, false)
  }
  if formatEngine != nil {
    found.format = run(formatEngine, true)
    if formatRunsLint {
      found.lint = found.format
    }
  }
  return found, prog, closeProgram, 0
}

func mustFilePathFromURI(uri string) string {
  target, err := filePathFromURI(uri)
  if err != nil {
    return ""
  }
  return target
}

func filterFindingsForPath(findings []*Finding, target string) []*Finding {
  target = canonicalProjectPath("", realProjectPath(target))
  out := make([]*Finding, 0, len(findings))
  matched := make(map[*shimast.SourceFile]bool, 4)
  for _, finding := range findings {
    if finding == nil || finding.File == nil {
      continue
    }
    ok, seen := matched[finding.File]
    if !seen {
      ok = canonicalProjectPath("", realProjectPath(string(finding.File.FileName()))) == target
      matched[finding.File] = ok
    }
    if ok {
      out = append(out, finding)
    }
  }
  return out
}

func (p lspPositions) diagnostic(finding *Finding) lspDiagnostic {
  return lspDiagnostic{
    Range:              p.span(finding.File, finding.Pos, finding.End),
    Severity:           lspSeverity(finding.Severity),
    Code:               finding.Rule,
    CodeDescription:    lspCodeDescriptionForRule(finding.Rule),
    Source:             "@ttsc/lint",
    Message:            finding.Message,
    Tags:               lspDiagnosticTags(finding.Tags),
    RelatedInformation: p.relatedInformation(finding),
  }
}

// relatedInformation renders the finding's related locations. Each location
// lives in the finding's own file, so it resolves the byte ranges against that
// file's text and stamps the file's URI onto every entry. Returns nil for a
// finding with no related locations, keeping the omitempty field absent rather
// than an empty array.
func (p lspPositions) relatedInformation(finding *Finding) []lspRelatedInformation {
  if finding == nil || len(finding.RelatedInformation) == 0 || finding.File == nil {
    return nil
  }
  uri := fileURL(string(finding.File.FileName()))
  out := make([]lspRelatedInformation, 0, len(finding.RelatedInformation))
  for _, item := range finding.RelatedInformation {
    out = append(out, lspRelatedInformation{
      Location: lspLocation{
        URI:   uri,
        Range: p.span(finding.File, item.Pos, item.End),
      },
      Message: item.Message,
    })
  }
  return out
}

// lspDiagnosticTags converts the rule-supplied tags to their integer wire
// values, dropping any the wire does not define so a future rule.DiagnosticTag
// value cannot ship an integer no editor understands. Returns nil for an empty
// set, keeping the omitempty field absent rather than an empty array.
func lspDiagnosticTags(tags []publicrule.DiagnosticTag) []int {
  if len(tags) == 0 {
    return nil
  }
  out := make([]int, 0, len(tags))
  for _, tag := range tags {
    switch tag {
    case publicrule.DiagnosticTagUnnecessary, publicrule.DiagnosticTagDeprecated:
      out = append(out, int(tag))
    }
  }
  if len(out) == 0 {
    return nil
  }
  return out
}

func lspSeverity(severity Severity) int {
  if severity == SeverityError {
    return 1
  }
  return 2
}

func hasFixableFinding(findings []*Finding) bool {
  for _, finding := range findings {
    if finding != nil && len(finding.Fix) > 0 {
      return true
    }
  }
  return false
}

func hasFormatFinding(findings []*Finding) bool {
  for _, finding := range findings {
    if finding != nil && finding.IsFormat && len(finding.Fix) > 0 {
      return true
    }
  }
  return false
}

func filterLintFindings(findings []*Finding) []*Finding {
  out := make([]*Finding, 0, len(findings))
  for _, finding := range findings {
    if finding != nil && !finding.IsFormat {
      out = append(out, finding)
    }
  }
  return out
}

func acceptsActionKind(raw string, kind string) bool {
  var ctx lspCodeActionContextWire
  if strings.TrimSpace(raw) == "" || json.Unmarshal([]byte(raw), &ctx) != nil || len(ctx.Only) == 0 {
    return true
  }
  for _, only := range ctx.Only {
    if only == kind || strings.HasPrefix(kind, only+".") {
      return true
    }
  }
  return false
}

func lspSuggestionCodeActions(
  opts *lspCommandOptions,
  findings []*Finding,
  requestedRange lspRange,
) []lspCodeAction {
  actions := make([]lspCodeAction, 0)
  sourceHashes := make(map[*shimast.SourceFile]string)
  positions := lspPositions{}
  for _, finding := range findings {
    if finding == nil || finding.File == nil || len(finding.Suggestions) == 0 {
      continue
    }
    if !lspRangesOverlap(requestedRange, positions.span(finding.File, finding.Pos, finding.End)) {
      continue
    }
    sourceHash, ok := sourceHashes[finding.File]
    if !ok {
      sourceHash = lspSourceHash(finding.File.Text())
      sourceHashes[finding.File] = sourceHash
    }
    for index, suggestion := range finding.Suggestions {
      if suggestion.Title == "" || len(suggestion.Edits) == 0 {
        continue
      }
      uriArg, err := json.Marshal(opts.uri)
      if err != nil {
        continue
      }
      selectionArg, err := json.Marshal(lspSuggestionSelection{
        Rule:            finding.Rule,
        Message:         finding.Message,
        Pos:             finding.Pos,
        End:             finding.End,
        SuggestionIndex: index,
        Title:           suggestion.Title,
        SourceHash:      sourceHash,
        Fingerprint:     lspSuggestionFingerprint(finding, suggestion),
      })
      if err != nil {
        continue
      }
      actions = append(actions, lspCodeAction{
        Title: suggestion.Title,
        Kind:  "quickfix.ttsc",
        Command: &lspCommand{
          Title:     suggestion.Title,
          Command:   commandLintApplySuggestion,
          Arguments: []json.RawMessage{uriArg, selectionArg},
        },
      })
    }
  }
  return actions
}

func parseRequestedLSPRange(raw string) (lspRange, bool) {
  var wire lspRangeWire
  if strings.TrimSpace(raw) == "" || json.Unmarshal([]byte(raw), &wire) != nil ||
    wire.Start == nil || wire.End == nil ||
    wire.Start.Line == nil || wire.Start.Character == nil ||
    wire.End.Line == nil || wire.End.Character == nil {
    return lspRange{}, false
  }
  requested := lspRange{
    Start: lspPosition{Line: *wire.Start.Line, Character: *wire.Start.Character},
    End:   lspPosition{Line: *wire.End.Line, Character: *wire.End.Character},
  }
  if requested.Start.Line < 0 || requested.Start.Character < 0 ||
    requested.End.Line < 0 || requested.End.Character < 0 ||
    compareLSPPositions(requested.Start, requested.End) > 0 {
    return lspRange{}, false
  }
  return requested, true
}

func lspRangesOverlap(left lspRange, right lspRange) bool {
  if compareLSPPositions(left.Start, left.End) == 0 {
    return compareLSPPositions(left.Start, right.Start) >= 0 &&
      compareLSPPositions(left.Start, right.End) < 0
  }
  if compareLSPPositions(right.Start, right.End) == 0 {
    return compareLSPPositions(right.Start, left.Start) >= 0 &&
      compareLSPPositions(right.Start, left.End) < 0
  }
  return compareLSPPositions(left.Start, right.End) < 0 &&
    compareLSPPositions(right.Start, left.End) < 0
}

func compareLSPPositions(left lspPosition, right lspPosition) int {
  if left.Line < right.Line {
    return -1
  }
  if left.Line > right.Line {
    return 1
  }
  if left.Character < right.Character {
    return -1
  }
  if left.Character > right.Character {
    return 1
  }
  return 0
}

func lspSourceHash(source string) string {
  return fmt.Sprintf("%x", sha256.Sum256([]byte(source)))
}

func lspSuggestionFingerprint(finding *Finding, suggestion Suggestion) string {
  payload, _ := json.Marshal(struct {
    Rule    string     `json:"rule"`
    Message string     `json:"message"`
    Pos     int        `json:"pos"`
    End     int        `json:"end"`
    Title   string     `json:"title"`
    Edits   []TextEdit `json:"edits"`
  }{
    Rule:    finding.Rule,
    Message: finding.Message,
    Pos:     finding.Pos,
    End:     finding.End,
    Title:   suggestion.Title,
    Edits:   suggestion.Edits,
  })
  return fmt.Sprintf("%x", sha256.Sum256(payload))
}

func lspWorkspaceEditForSuggestion(opts *lspCommandOptions) (*lspWorkspaceEdit, int) {
  stderr := opts.stderrWriter()
  target, err := filePathFromURI(opts.uri)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return nil, 2
  }
  physicalCwd := realProjectPath(opts.cwd)
  physicalTarget := realProjectPath(target)
  if _, ok := projectRelativePath(physicalCwd, physicalTarget); !ok {
    fmt.Fprintf(stderr, "@ttsc/lint: LSP command target %s is outside cwd %s\n", physicalTarget, physicalCwd)
    return nil, 2
  }
  if lspProjectTargetHasSegment(opts, "node_modules") {
    return nil, 0
  }
  selection, err := suggestionSelectionArgument(opts.argumentsJSON)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return nil, 2
  }
  if current, ok := readSourceText(physicalTarget); !ok || lspSourceHash(current) != selection.SourceHash {
    return nil, 0
  }
  found, _, closeProgram, code := lspFindings(opts, true, false)
  if closeProgram != nil {
    defer closeProgram()
  }
  if code != 0 {
    return nil, code
  }
  for _, finding := range filterFindingsForPath(found.lint, physicalTarget) {
    if finding == nil || finding.Rule != selection.Rule ||
      finding.Message != selection.Message ||
      finding.Pos != selection.Pos || finding.End != selection.End ||
      selection.SuggestionIndex >= len(finding.Suggestions) {
      continue
    }
    suggestion := finding.Suggestions[selection.SuggestionIndex]
    if suggestion.Title != selection.Title || finding.File == nil ||
      lspSourceHash(finding.File.Text()) != selection.SourceHash ||
      lspSuggestionFingerprint(finding, suggestion) != selection.Fingerprint {
      continue
    }
    source := finding.File.Text()
    selected := selectTextEditGroups(source, []*Finding{{Fix: suggestion.Edits}}, nil)
    if len(selected) == 0 {
      return nil, 0
    }
    edits := make([]lspTextEdit, 0, len(selected))
    positions := lspPositions{}
    for _, edit := range selected {
      edits = append(edits, lspTextEdit{
        Range:   positions.span(finding.File, edit.Pos, edit.End),
        NewText: edit.Text,
      })
    }
    if current, ok := readSourceText(physicalTarget); !ok || lspSourceHash(current) != selection.SourceHash {
      return nil, 0
    }
    return &lspWorkspaceEdit{Changes: map[string][]lspTextEdit{opts.uri: edits}}, 0
  }
  return nil, 0
}

func suggestionSelectionArgument(raw string) (lspSuggestionSelection, error) {
  var args []json.RawMessage
  if strings.TrimSpace(raw) == "" || json.Unmarshal([]byte(raw), &args) != nil || len(args) < 2 {
    return lspSuggestionSelection{}, errors.New("@ttsc/lint lsp-execute-command: missing suggestion selection argument")
  }
  var selection lspSuggestionSelection
  if err := json.Unmarshal(args[1], &selection); err != nil {
    return lspSuggestionSelection{}, fmt.Errorf("@ttsc/lint lsp-execute-command: invalid suggestion selection: %w", err)
  }
  if selection.Rule == "" || selection.Message == "" || selection.Title == "" ||
    len(selection.SourceHash) != sha256.Size*2 ||
    len(selection.Fingerprint) != sha256.Size*2 ||
    selection.Pos < 0 || selection.End < selection.Pos || selection.SuggestionIndex < 0 {
    return lspSuggestionSelection{}, errors.New("@ttsc/lint lsp-execute-command: invalid suggestion selection")
  }
  return selection, nil
}

func lspWorkspaceEditForCommand(opts *lspCommandOptions) (*lspWorkspaceEdit, int) {
  stderr := opts.stderrWriter()
  target, err := filePathFromURI(opts.uri)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return nil, 2
  }
  if lspProjectTargetHasSegment(opts, "node_modules") {
    return nil, 0
  }
  // Containment is the only physical guard: resolve both sides so a symlinked
  // or short-name spelling of either cannot smuggle the target outside cwd.
  // `target` itself stays in its LOGICAL (URI) spelling for everything that
  // indexes into the temp workspace below — the temp tree materializes a
  // project-internal symlink/junction under its logical name, so resolving the
  // target to its physical destination here would address a path the temp tree
  // never created (samchon/ttsc#614).
  physicalCwd := realProjectPath(opts.cwd)
  physicalTarget := realProjectPath(target)
  if _, ok := projectRelativePath(physicalCwd, physicalTarget); !ok {
    fmt.Fprintf(stderr, "@ttsc/lint: LSP command target %s is outside cwd %s\n", physicalTarget, physicalCwd)
    return nil, 2
  }
  original, ok := readSourceText(target)
  if !ok {
    fmt.Fprintf(stderr, "@ttsc/lint: cannot read %s\n", target)
    return nil, 2
  }
  engine, err := commandEngine(opts, target)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return nil, 2
  }
  if opts.command == commandFormatDocument && engine.formatsAlone() {
    return lspFormatText(opts, target, original, engine)
  }
  return lspWorkspaceEditForSeededCommand(opts, target, original, nil, engine)
}

// lspWorkspaceEditForSeededCommand runs a command over the whole project while
// optionally replacing the target with editor-owned text. An engine whose rules
// all declare a cache scope runs on an overlay. A rule that declares none can
// read the document from disk, so it gets a temporary copy of the project.
// original is always the document against which the returned full-document
// edit is measured. A non-nil sourceOverlay is written only inside the
// temporary workspace, so type-aware contributor rules receive a real Program
// and Checker for the dirty document without using or mutating its disk twin as
// command input. Dirty buffers with syntax errors fail closed before any fix is
// applied.
func lspWorkspaceEditForSeededCommand(
  opts *lspCommandOptions,
  target string,
  original string,
  sourceOverlay *string,
  engine *Engine,
) (*lspWorkspaceEdit, int) {
  stderr := opts.stderrWriter()
  if !engine.hasUncacheableRules {
    return lspOverlayCommand(opts, target, original, sourceOverlay, engine)
  }
  // These private transitions observe the existing operations, including
  // cleanup. They do not add a deadline or replace the command's response.
  observation := newLintTraceInvocation()
  observation.record("lsp-command-workspace-started", map[string]any{
    "command": opts.command, "cwd": opts.cwd, "tsconfig": opts.tsconfig, "target": target,
  })
  // Pass the LOGICAL cwd/target so the temp workspace is indexed by the
  // project's logical layout (a project-internal symlink or junction keeps its
  // logical name). Physical resolution stays inside prepareLSPCommandWorkspace
  // for the copy source and inside tempPathFor's boundary-alias fallback.
  work := opts.process.commands()
  tempRoot, tempTarget, tempTsconfig, cleanup, err := prepareLSPCommandWorkspace(
    opts.cwd, opts.tsconfig, target, systemTemporaryFolders(), work,
  )
  observation.record("lsp-command-workspace-returned", map[string]any{
    "tempRoot": tempRoot, "target": tempTarget, "tsconfig": tempTsconfig, "error": fmt.Sprint(err),
  })
  if err != nil {
    fmt.Fprintln(stderr, err)
    return nil, 2
  }
  defer func() {
    observation.record("lsp-command-cleanup-started", map[string]any{"tempRoot": tempRoot})
    cleanup()
    observation.record("lsp-command-cleanup-returned", map[string]any{"tempRoot": tempRoot})
  }()

  if sourceOverlay != nil {
    if err := os.MkdirAll(filepath.Dir(tempTarget), 0o755); err != nil {
      fmt.Fprintf(stderr, "@ttsc/lint: create dirty-buffer directory: %v\n", err)
      return nil, 2
    }
    if err := os.WriteFile(tempTarget, []byte(*sourceOverlay), 0o600); err != nil {
      fmt.Fprintf(stderr, "@ttsc/lint: seed dirty buffer %s: %v\n", target, err)
      return nil, 2
    }
  }

  pluginsJSON := remapLSPPluginsJSONForTempWorkspace(opts.pluginsJSON, opts.cwd, tempRoot)
  observation.record("lsp-command-rules-started", map[string]any{"tempRoot": tempRoot})
  // The copy serves one command. Its rules bypass the daemon's memo, whose one
  // slot belongs to the real project (#2272).
  formats := opts.command == commandFormatDocument
  rules, err := loadRules(pluginsJSON, tempRoot, tempTsconfig)
  rules, err = orFormatDefaults(rules, err, formats)
  observation.record("lsp-command-rules-returned", map[string]any{"error": fmt.Sprint(err)})
  if err != nil {
    fmt.Fprintln(stderr, err)
    return nil, 2
  }
  // The seeded command's Program opens in the temporary workspace, and its
  // engine serves this command alone.
  if formats {
    engine, err = (*editorLintState)(nil).formatEngineFor(rules, 0, target, tempRoot)
  } else {
    engine = newDocumentEngine(rules, false, tempRoot)
  }
  if err == nil {
    err = engine.ConfigError()
  }
  if err != nil {
    fmt.Fprintln(stderr, err)
    return nil, 2
  }
  needsRuleChecker := engine.needsStandalone
  maxPasses := maxFixPasses
  if opts.command == commandFormatDocument {
    maxPasses = maxFormatPasses
  }
  converged := false
  // One Program serves every pass and follows the document each pass wrote.
  observation.record("lsp-command-program-started", map[string]any{"needsRuleChecker": needsRuleChecker})
  work.load()
  prog, parseDiags, err := loadProgram(tempRoot, tempTsconfig, loadProgramOptions{
    forceNoEmit:      true,
    needsRuleChecker: needsRuleChecker,
    parsedFiles:      shimcompiler.NewParsedFileCache(),
    projectIdentity:  opts.projectIdentity,
    process:          opts.process,
  })
  observation.record("lsp-command-program-returned", map[string]any{"parseDiagnostics": len(parseDiags), "error": fmt.Sprint(err)})
  defer func() {
    observation.record("lsp-command-program-close-started", nil)
    prog.close()
    observation.record("lsp-command-program-close-returned", nil)
  }()
  if err != nil {
    fmt.Fprintf(stderr, "@ttsc/lint: %v\n", err)
    return nil, 2
  }
  if len(parseDiags) > 0 {
    return nil, 0
  }
  for pass := 0; pass < maxPasses; pass++ {
    // The command target must resolve to a source file the temp program loaded.
    // A nil here means the temp workspace did not materialize the target under
    // the spelling the tsconfig references — the signature of the symlink/
    // junction copy regression. Fail loud (exit 2) instead of returning a silent
    // nil edit the editor cannot distinguish from an already-clean document.
    targetFile := prog.findSourceFile(tempTarget)
    if targetFile == nil {
      fmt.Fprintf(stderr,
        "@ttsc/lint: LSP %s: target source file %s is not in the program\n",
        opts.command, tempTarget)
      return nil, 2
    }
    if len(prog.tsProgram.GetSyntacticDiagnostics(context.Background(), targetFile)) > 0 {
      // The tree of a text with syntax errors is a guess, so nothing is edited:
      // neither a saved or dirty document that arrives broken, nor one that a
      // rule's own edit broke in an earlier pass.
      return nil, 0
    }
    // Keep full project-rule/checker authority, but do not execute file rules
    // for sibling documents whose findings this command cannot return or edit.
    // CLI format still owns its project-wide file walk.
    observation.record("lsp-command-cycle-started", map[string]any{"pass": pass})
    findings := filterFindingsForPath(prog.runDocumentWriteScopedCycle(engine, targetFile), tempTarget)
    observation.record("lsp-command-cycle-returned", map[string]any{"pass": pass, "findings": len(findings)})
    if opts.command == commandFormatDocument {
      findings = filterFormatFindings(findings)
    } else {
      findings = filterLintFindings(findings)
    }
    fixed, err := applyFindingFixes(tempRoot, findings)
    observation.record("lsp-command-fixes-returned", map[string]any{"pass": pass, "fixed": fixed, "error": fmt.Sprint(err)})
    if err != nil {
      fmt.Fprintln(stderr, err)
      return nil, 3
    }
    if fixed == 0 {
      converged = true
      break
    }
    before := prog.tsProgram
    prog.applyChange(string(targetFile.FileName()))
    if work != nil {
      work.parsed(replacedSources(before.SourceFiles(), prog.tsProgram.SourceFiles()))
    }
  }
  if !converged {
    fmt.Fprintf(stderr,
      "@ttsc/lint: LSP %s cascade did not converge after %d passes\n",
      opts.command, maxPasses)
    return nil, 2
  }
  next, ok := readSourceText(tempTarget)
  if !ok {
    fmt.Fprintf(stderr, "@ttsc/lint: cannot read cascaded %s\n", tempTarget)
    return nil, 2
  }
  return workspaceEditForFullDocument(opts.uri, original, next), 0
}

// lspFormatBuffer formats an in-memory document buffer using only the
// format-class rules. It is the path behind --content-stdin for
// ttsc.format.document.
//
// Built-in format rules are AST+source only and use lspFormatText. An engine
// with a contributor's format rule uses the project with `content` in place of
// the document, as the saved document does. Both branches derive
// findings and edits from the supplied buffer; neither uses stale disk content
// as the document or mutates the original project.
//
// Returns the same WorkspaceEdit shape as the disk path, or (nil, 0) on a
// no-op (no fixable findings, or text unchanged after convergence).
func lspFormatBuffer(content string, opts *lspCommandOptions) (*lspWorkspaceEdit, int) {
  stderr := opts.stderrWriter()
  target, err := filePathFromURI(opts.uri)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return nil, 2
  }
  // Guard rails mirror lspWorkspaceEditForCommand: skip targets outside the
  // project root or inside node_modules.
  physicalCwd := realProjectPath(opts.cwd)
  physicalTarget := realProjectPath(target)
  if _, ok := projectRelativePath(physicalCwd, physicalTarget); !ok {
    fmt.Fprintf(stderr, "@ttsc/lint: LSP command target %s is outside cwd %s\n", physicalTarget, physicalCwd)
    return nil, 2
  }
  if lspProjectTargetHasSegment(opts, "node_modules") {
    return nil, 0
  }

  engine, err := commandEngine(opts, target)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return nil, 2
  }
  if !engine.formatsAlone() {
    // A contributor's format rule can read types, project results and other
    // files. Seed the dirty text into the temporary project so the checker,
    // findings, fix ranges, and final WorkspaceEdit all describe the same
    // editor document.
    // Pass the LOGICAL target: the seeded command indexes it into the temp
    // workspace (which mirrors the project's logical layout), so a
    // project-internal symlink/junction must keep its logical name here too.
    sourceOverlay := content
    return lspWorkspaceEditForSeededCommand(
      opts,
      target,
      content,
      &sourceOverlay,
      engine,
    )
  }
  return lspFormatText(opts, target, content, engine)
}

// lspFormatText formats content, the text of the document at target, for an
// engine whose rules read nothing but that document. It is what `ttsc format`
// does to one file: it parses the text alone and needs neither the project's
// configuration nor what the document imports. A saved document, an unsaved
// buffer with the same text and the command therefore give the same result.
func lspFormatText(opts *lspCommandOptions, target string, content string, engine *Engine) (*lspWorkspaceEdit, int) {
  stderr := opts.stderrWriter()
  // The parser takes a rooted file name: the normalized, forward-slash form of
  // `target`, which filePathFromURI made absolute.
  name, ok := shimtspath.TryRootedFilePathFromAbsolute(target)
  if !ok {
    fmt.Fprintf(stderr, "@ttsc/lint: LSP format target is not a rooted path: %s\n", target)
    return nil, 2
  }
  formatter := fileFormatter{engine: engine, currentDirectory: opts.cwd, cycle: &cycleMemo{}}
  if opts.resident.editor != nil {
    formatter.settled = opts.resident.editor.settledFormats
  }
  result := formatter.formatText(name, content)
  if result.known {
    return nil, 0
  }
  for range result.parsed + 1 {
    opts.process.commands().parsed(1)
  }
  if result.file == nil {
    return nil, 0 // already formatted
  }
  fmt.Fprint(stderr, ruleFailureReport(result.failures))
  if result.unsettled != nil {
    fmt.Fprintf(stderr,
      "@ttsc/lint: LSP %s cascade did not converge after %d passes\n",
      opts.command, maxFormatPasses)
    return nil, 2
  }
  // A document with a syntax error keeps its text, and so does one that its
  // formatted text would damage.
  if result.corrupted != nil {
    fmt.Fprint(stderr, result.corrupted.report())
  }
  return workspaceEditForFullDocument(opts.uri, content, result.text), 0
}

// scriptKindForPath maps a file extension to the tsgo ScriptKind the parser
// needs so JSX syntax is enabled only for .jsx/.tsx, JavaScript extensions use
// JavaScript grammar, and TypeScript remains the default for other inputs.
func scriptKindForPath(path string) shimcore.ScriptKind {
  switch strings.ToLower(filepath.Ext(path)) {
  case ".tsx":
    return shimcore.ScriptKindTSX
  case ".jsx":
    return shimcore.ScriptKindJSX
  case ".js", ".cjs", ".mjs":
    return shimcore.ScriptKindJS
  default:
    return shimcore.ScriptKindTS
  }
}

// applyFindingFixesToText is the in-memory counterpart of
// applyFindingFixes/applyTextEditsToFile (fix.go): it groups every fixable
// finding's edits, selects a non-overlapping, per-finding-atomic set with the
// same selectTextEditGroups logic, copies source spans and replacements once, and
// returns the new string plus the number of edits applied. It never writes to
// disk and never reloads a Program. Findings carry byte offsets into the same
// `text` that was just parsed, so no per-file grouping is needed — but each
// finding still forms its own atomic edit group so a partially-overlapped
// multi-edit fix is dropped whole rather than half-applied (samchon/ttsc#605).
func applyFindingFixesToText(text string, findings []*Finding) (string, int) {
  selected := selectTextEditGroups(text, findings, nil)
  if len(selected) == 0 {
    return text, 0
  }
  next := applySelectedTextEdits(text, selected)
  if next == text {
    return text, 0
  }
  return next, len(selected)
}

func workspaceEditForFullDocument(uri string, original string, next string) *lspWorkspaceEdit {
  if original == next {
    return nil
  }
  return &lspWorkspaceEdit{Changes: map[string][]lspTextEdit{uri: {{
    Range: lspRange{
      Start: lspPosition{Line: 0, Character: 0},
      End:   byteOffsetToLSPPosition(original, len(original)),
    },
    NewText: next,
  }}}}
}

// prepareLSPCommandWorkspace copies the project of a command below the first of
// temporaries that lies outside it, or below the installation's own folder. It
// counts the copied files in work.
func prepareLSPCommandWorkspace(cwd string, tsconfig string, target string, temporaries []string, work *lspCommandWork) (string, string, string, func(), error) {
  physicalCwd := realProjectPath(cwd)
  project := filepath.Join(physicalCwd, "tsconfig.json")
  tempBase := ""
  for _, temporary := range temporaries {
    if tempBase = configloaderscratch.PrivateTempBase(project, temporary); tempBase != "" {
      break
    }
  }
  if tempBase == "" {
    // The copy skips node_modules, so the installation's private directory
    // cannot receive a copy of itself.
    tempBase = configloaderscratch.InstallationTemp(project)
  }
  if tempBase == "" {
    return "", "", "", nil, fmt.Errorf("@ttsc/lint: no private LSP workspace outside %s", cwd)
  }
  tempRoot, err := configloaderscratch.CreateOwnedTempDir(tempBase, "ttsc-lint-lsp-")
  if err != nil {
    return "", "", "", nil, fmt.Errorf("@ttsc/lint: create LSP temp workspace: %w", err)
  }
  cleanup := func() { _ = os.RemoveAll(tempRoot) }
  if _, ok := tempPathFor(cwd, tempRoot, target); !ok {
    cleanup()
    return "", "", "", nil, fmt.Errorf("@ttsc/lint: LSP command target %s is outside cwd %s", target, cwd)
  }
  // Copy from the resolved (physical) cwd so a symlinked or short-name project
  // root still descends into the real tree; the copy reproduces the project's
  // LOGICAL layout, which tempPathFor above indexes into by the logical cwd.
  if err := copyLSPCommandWorkspace(physicalCwd, tempRoot, work); err != nil {
    cleanup()
    return "", "", "", nil, err
  }
  if err := linkNearestNodeModules(tempRoot, physicalCwd); err != nil {
    cleanup()
    return "", "", "", nil, err
  }
  tempTarget, _ := tempPathFor(cwd, tempRoot, target)
  tempTsconfig := tsconfig
  if filepath.IsAbs(tsconfig) {
    if mapped, ok := tempPathFor(cwd, tempRoot, tsconfig); ok {
      tempTsconfig = mapped
    }
  }
  return tempRoot, tempTarget, tempTsconfig, cleanup, nil
}

func copyLSPCommandWorkspace(src string, dst string, work *lspCommandWork) error {
  seenDirs := map[string]struct{}{}
  return filepath.WalkDir(src, func(current string, entry fs.DirEntry, walkErr error) error {
    if walkErr != nil {
      return walkErr
    }
    if current == src {
      return nil
    }
    rel, err := filepath.Rel(src, current)
    if err != nil {
      return err
    }
    if shouldSkipLSPCommandWorkspaceDir(entry.Name()) {
      if entry.Name() == "node_modules" && filepath.Dir(current) != src {
        // A nested dependency scope belongs to that copied package, not the
        // command's root. Preserve its actual imports and ambient types by
        // linking the original scope, without copying or modifying modules.
        info, err := os.Stat(current)
        if err != nil {
          return err
        }
        if info.IsDir() {
          if err := linkNearestNodeModules(filepath.Dir(filepath.Join(dst, rel)), filepath.Dir(current)); err != nil {
            return err
          }
        }
      }
      if entry.IsDir() {
        return filepath.SkipDir
      }
      // A skipped directory that is a reparse point (a symlinked or junctioned
      // node_modules/.git) is dropped without materializing its contents. A
      // junction reports ModeSymlink on current toolchains and ModeIrregular on
      // older ones, so check both bits.
      if entry.Type()&(fs.ModeSymlink|fs.ModeIrregular) != 0 {
        return nil
      }
    }
    return copyLSPCommandWorkspaceEntry(current, filepath.Join(dst, rel), seenDirs, work)
  })
}

func copyLSPCommandWorkspaceEntry(src string, dst string, seenDirs map[string]struct{}, work *lspCommandWork) error {
  info, err := os.Stat(src)
  if err != nil {
    return err
  }
  mode := info.Mode()
  if info.IsDir() {
    linkInfo, err := os.Lstat(src)
    if err != nil {
      return err
    }
    // A directory that is itself a reparse point — a symlink OR an NTFS
    // junction — is not descended into by filepath.WalkDir, so its contents
    // must be materialized here under the LOGICAL name. Go reports a junction as
    // ModeSymlink on current toolchains but as ModeIrregular on older ones;
    // treat either bit as a link so the copy is correct regardless of version.
    // A plain directory (neither bit) is created empty and left for WalkDir to
    // descend (samchon/ttsc#614).
    isLink := linkInfo.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0
    if isLink {
      // resolveDirLink chases the symlink/junction via os.Readlink, which
      // resolves junctions that neither ModeSymlink nor EvalSymlinks expose on
      // older toolchains. The real path keys the cycle guard, scoped to the
      // active recursion branch (defer delete) so sibling aliases pointing at
      // one real directory (e.g. `src-a -> real-src` and `src-b -> real-src` in
      // different tsconfig entries) each get materialized; the test
      // `TestLSPExecuteCommandMaterializesDuplicateSymlinkedDirectories` pins
      // this contract.
      realDir := resolveDirLink(src)
      if _, ok := seenDirs[realDir]; ok {
        return nil
      }
      seenDirs[realDir] = struct{}{}
      defer delete(seenDirs, realDir)
    }
    if err := os.MkdirAll(dst, mode.Perm()); err != nil {
      return err
    }
    if !isLink {
      return nil
    }
    entries, err := os.ReadDir(src)
    if err != nil {
      return err
    }
    for _, entry := range entries {
      if shouldSkipLSPCommandWorkspaceDir(entry.Name()) {
        if entry.Name() == "node_modules" {
          if err := linkNearestNodeModules(dst, src); err != nil {
            return err
          }
        }
        continue
      }
      if err := copyLSPCommandWorkspaceEntry(
        filepath.Join(src, entry.Name()),
        filepath.Join(dst, entry.Name()),
        seenDirs,
        work,
      ); err != nil {
        return err
      }
    }
    return nil
  }
  if !mode.IsRegular() {
    return nil
  }
  data, err := os.ReadFile(src)
  if err != nil {
    return err
  }
  if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
    return err
  }
  work.copyFile()
  return os.WriteFile(dst, data, mode.Perm()|0o200)
}

func shouldSkipLSPCommandWorkspaceDir(name string) bool {
  switch name {
  case ".git", ".hg", ".svn", "node_modules":
    return true
  default:
    return false
  }
}

func pathHasSegment(file string, segment string) bool {
  for _, part := range strings.Split(filepath.Clean(file), string(filepath.Separator)) {
    if part == segment {
      return true
    }
  }
  return false
}

func projectPathHasSegment(cwd string, file string, segment string) bool {
  rel, ok := projectRelativePath(cwd, file)
  if !ok {
    return false
  }
  return pathHasSegment(rel, segment)
}

func lspProjectTargetHasSegment(opts *lspCommandOptions, segment string) bool {
  if opts.uri == "" {
    return false
  }
  target, err := filePathFromURI(opts.uri)
  if err != nil {
    return false
  }
  if opts.projectIdentity.LogicalProjectRoot != "" &&
    projectPathHasSegment(opts.projectIdentity.LogicalProjectRoot, target, segment) {
    return true
  }
  return projectPathHasSegment(realProjectPath(opts.cwd), realProjectPath(target), segment)
}

func lspProjectTargetOutsideCwd(opts *lspCommandOptions) bool {
  if opts.uri == "" {
    return false
  }
  target, err := filePathFromURI(opts.uri)
  if err != nil {
    return false
  }
  _, ok := projectRelativePath(realProjectPath(opts.cwd), realProjectPath(target))
  return !ok
}

func remapLSPPluginsJSONForTempWorkspace(raw string, cwd string, tempRoot string) string {
  if strings.TrimSpace(raw) == "" {
    return raw
  }
  var entries []map[string]any
  if err := json.Unmarshal([]byte(raw), &entries); err != nil {
    return raw
  }
  changed := false
  for _, entry := range entries {
    config, ok := entry["config"].(map[string]any)
    if !ok {
      continue
    }
    configFile, ok := config["configFile"].(string)
    if !ok || !filepath.IsAbs(configFile) {
      continue
    }
    mapped, ok := tempPathFor(cwd, tempRoot, configFile)
    if !ok {
      continue
    }
    config["configFile"] = mapped
    changed = true
  }
  if !changed {
    return raw
  }
  next, err := json.Marshal(entries)
  if err != nil {
    return raw
  }
  return string(next)
}

// tempPathFor maps a project `file` to its location inside the temp workspace,
// which mirrors the project's LOGICAL layout. It therefore prefers the logical
// relative path: a project-internal symlink or junction (src -> real-src),
// materialized by copyLSPCommandWorkspace under its logical name, must be
// addressed the same way here — resolving `file` physically would point at a
// spelling (real-src/main.ts) the temp tree never created (samchon/ttsc#614).
// Only when cwd and file don't share a logical prefix — an incidental boundary
// alias such as a Windows 8.3 short cwd or macOS /tmp -> /private/tmp, where the
// two spellings can independently pick either alias — does it fall back to
// realProjectPath to reconcile them. Containment guards resolve physically and
// live at the call sites, not here.
func tempPathFor(cwd string, tempRoot string, file string) (string, bool) {
  if rel, ok := projectRelativePath(cwd, file); ok {
    return filepath.Join(tempRoot, rel), true
  }
  rel, ok := projectRelativePath(realProjectPath(cwd), realProjectPath(file))
  if !ok {
    return "", false
  }
  return filepath.Join(tempRoot, rel), true
}

func projectRelativePath(cwd string, file string) (string, bool) {
  rel, err := filepath.Rel(cwd, file)
  if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
    return "", false
  }
  if filepath.Clean(filepath.Join(cwd, rel)) != filepath.Clean(file) {
    // Windows filepath.Rel folds case regardless of a directory's actual
    // case-sensitivity. Confirm a differently spelled prefix names this root,
    // rather than accepting a distinct case-sensitive sibling as its child.
    // Only the root must exist; an editor target may not have been saved yet.
    candidateRoot := filepath.Clean(file)
    for range strings.Split(rel, string(filepath.Separator)) {
      candidateRoot = filepath.Dir(candidateRoot)
    }
    rootInfo, rootErr := os.Stat(cwd)
    candidateInfo, candidateErr := os.Stat(candidateRoot)
    if rootErr != nil || candidateErr != nil || !os.SameFile(rootInfo, candidateInfo) {
      return "", false
    }
  }
  return rel, true
}

func firstURIArgument(raw string) (string, error) {
  if strings.TrimSpace(raw) == "" {
    return "", errors.New("@ttsc/lint lsp-execute-command: missing URI argument")
  }
  var args []json.RawMessage
  if err := json.Unmarshal([]byte(raw), &args); err != nil {
    return "", fmt.Errorf("@ttsc/lint lsp-execute-command: invalid arguments JSON: %w", err)
  }
  if len(args) == 0 {
    return "", errors.New("@ttsc/lint lsp-execute-command: missing URI argument")
  }
  var uri string
  if err := json.Unmarshal(args[0], &uri); err != nil || strings.TrimSpace(uri) == "" {
    return "", errors.New("@ttsc/lint lsp-execute-command: first argument must be a document URI")
  }
  return uri, nil
}

func filePathFromURI(raw string) (string, error) {
  parsed, err := url.Parse(raw)
  if err != nil {
    return "", fmt.Errorf("@ttsc/lint: invalid file URI %q: %w", raw, err)
  }
  if parsed.Scheme != "file" {
    return "", fmt.Errorf("@ttsc/lint: expected file URI, got %q", raw)
  }
  path := parsed.Path
  // RFC 8089 gives localhost the same local meaning as an absent authority.
  if parsed.Host != "" && !strings.EqualFold(parsed.Host, "localhost") {
    path = "//" + parsed.Host + path
  }
  if path == "" {
    return "", fmt.Errorf("@ttsc/lint: empty file URI path: %q", raw)
  }
  if os.PathSeparator == '\\' && strings.HasPrefix(path, "/") && len(path) >= 3 && path[2] == ':' {
    path = path[1:]
  }
  abs, err := filepath.Abs(path)
  if err != nil {
    return "", err
  }
  return abs, nil
}

// byteOffsetToLSPPosition converts a byte offset in the linted file into the LSP
// Position the editor is given for it: a 0-based line and a column counted in
// UTF-16 code units.
//
// UTF-16 is both the LSP default and the encoding the sidecar protocol fixes:
// the host settles the session's PositionEncodingKind negotiation on UTF-16 so a
// sidecar always emits UTF-16 columns and always receives them, which is why no
// request or response on this wire carries an encoding field. See the LSP
// sidecar verb section of
// website/src/content/docs/development/concepts/protocol.mdx.
//
// A line ends at LF, CRLF or CR, as the LSP defines. U+2028 and U+2029 end a line
// of ECMAScript and of the compiler's line map, but not one of the editor, where
// each is one more character of its line (samchon/ttsc#2928).
func byteOffsetToLSPPosition(text string, offset int) lspPosition {
  if offset < 0 {
    offset = 0
  }
  if offset > len(text) {
    offset = len(text)
  }
  line, character := 0, 0
  for i := 0; i < offset; {
    r, size := utf8.DecodeRuneInString(text[i:])
    if r == utf8.RuneError && size == 0 {
      break
    }
    if i+size > offset {
      break
    }
    switch r {
    case '\r':
      line++
      character = 0
      i += size
      if i < offset && i < len(text) && text[i] == '\n' {
        i++
      }
      continue
    case '\n':
      line++
      character = 0
    default:
      if n := utf16.RuneLen(r); n > 0 {
        character += n
      } else {
        character++
      }
    }
    i += size
  }
  return lspPosition{Line: line, Character: character}
}

// lspPositions converts the offsets of findings for one request, by where the
// editor's lines of each file start.
//
// The compiler's line map also breaks lines at U+2028 and U+2029, so the starts
// behind those are left out. That is asked once per file, because a request
// converts several offsets for every finding.
type lspPositions map[*shimast.SourceFile][]int

// at answers as byteOffsetToLSPPosition does for the whole text, and reads the
// line of offset alone. A finding without a file stays at the zero position.
func (p lspPositions) at(file *shimast.SourceFile, offset int) lspPosition {
  if file == nil {
    return lspPosition{}
  }
  text := file.Text()
  offset = min(max(offset, 0), len(text))
  starts, known := p[file]
  if !known {
    for _, start := range shimscanner.GetECMALineStarts(file) {
      if before := text[:start]; !strings.HasSuffix(before, "\u2028") && !strings.HasSuffix(before, "\u2029") {
        starts = append(starts, int(start))
      }
    }
    p[file] = starts
  }
  line := sort.SearchInts(starts, offset+1) - 1
  position := byteOffsetToLSPPosition(text[starts[line]:], offset-starts[line])
  position.Line += line
  return position
}

func (p lspPositions) span(file *shimast.SourceFile, pos, end int) lspRange {
  return lspRange{Start: p.at(file, pos), End: p.at(file, end)}
}

func writeJSONWithIO(stdout, stderr io.Writer, value any) int {
  if stdout == nil {
    stdout = io.Discard
  }
  if stderr == nil {
    stderr = io.Discard
  }
  data, err := json.Marshal(value)
  if err != nil {
    fmt.Fprintln(stderr, err)
    return 2
  }
  if _, err := fmt.Fprintln(stdout, string(data)); err != nil {
    fmt.Fprintf(stderr, "@ttsc/lint: write JSON output: %v\n", err)
    return 3
  }
  return 0
}
