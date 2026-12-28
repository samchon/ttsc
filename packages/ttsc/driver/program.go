package driver

import (
  "context"
  "errors"
  "fmt"
  "io"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "sync/atomic"
  "weak"

  "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/core"
  shimdiagnosticwriter "github.com/microsoft/typescript-go/shim/diagnosticwriter"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
  "github.com/microsoft/typescript-go/shim/tsoptions"
  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/samchon/ttsc/packages/ttsc/driver/configoverlay"
  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
  "github.com/samchon/ttsc/packages/ttsc/internal/e2etrace"
)

// SemanticConfigPathEnv carries the user-authored config path when an embedder
// parses a disposable generated wrapper whose location must not become the
// Program's semantic project root.
const SemanticConfigPathEnv = "TTSC_SEMANTIC_CONFIG_PATH"

// Diagnostic is the compilation diagnostic shape ttsc passes around. Its public
// data members use plain values; private native anchors support richer rendering.
//
// `raw` carries the original tsgo diagnostic for full color/context
// rendering. `lint` carries a plugin-emitted lint diagnostic when the
// diagnostic was produced outside the typecheck pipeline (e.g. by
// `@ttsc/lint`). At most one of `raw` / `lint` is non-nil; both nil falls
// back to the legacy single-line form.
//
// @evidence contracts/common.md#principled-implementation Plain source location and severity accompany at most one native rendering anchor; optional byte spans distinguish unlocated findings from a zero offset.
// @evidence contracts/common.md#clear-and-simple-design One diagnostic value serves structured consumers and rendering without a second public shim-specific payload.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Missing authored positions remain absent rather than being guessed from generated text.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs and member comments explain renderer anchors, position units and optional spans following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This diagnostic payload carries a producer's source name, not native filesystem identity or capability policy.
// @evidenceExclude contracts/performance.md#efficient-algorithms This value type chooses no computation strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Diagnostics do not independently coordinate requests or authorize reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The diagnostic does not own the compiler lease or result collection lifetime.
type Diagnostic struct {
  // File names the source, or is empty when no source location is available.
  File string

  // Line is one-based; zero means that no authored line is available.
  Line int

  // Column is the one-based byte offset on Line, not a UTF-16 LSP character.
  Column int

  // Code is the compiler or plugin diagnostic identifier.
  Code int32

  // Start is an optional byte offset in the source text.
  Start *int

  // Length is the optional byte extent associated with Start.
  Length *int

  // Message is the producer's readable explanation.
  Message string

  // Severity is the public classification. A native lint anchor remains
  // authoritative for IsError and rich rendering if callers change this field.
  Severity Severity
  raw      *ast.Diagnostic
  lint     *shimdiagnosticwriter.LintDiagnostic
}

// Severity classifies a diagnostic's blast radius. ttsc treats Error as a
// build-failing condition; Warning prints but does not flip the exit code.
//
// @evidence contracts/common.md#principled-implementation The enum distinguishes a build-blocking finding from an advisory warning, with Error as the zero value.
// @evidence contracts/common.md#clear-and-simple-design One severity classification serves diagnostic construction, rendering and build status.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The enum uses product categories without consumer-specific success values.
// @evidence contracts/common.md#meaningful-documentation Native prose and constant comments state build effects under documentation-skill guidance.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Severity is a diagnostic classification without a native boundary.
// @evidenceExclude contracts/performance.md#efficient-algorithms This enum selects no computation algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Classification carries no shared computation or invalidation policy.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Classification owns no retained state or handles.
type Severity int

const (
  // SeverityError is the default for tsgo typecheck output and any
  // plugin-emitted finding that should fail the build.
  SeverityError Severity = iota
  // SeverityWarning prints with warning coloring but keeps the build
  // status at zero.
  SeverityWarning
)

// IsError reports whether the diagnostic counts toward the build's error
// total. Useful when plugins want to gate emit on the lint outcome without
// re-walking the diagnostic list.
//
// @evidence contracts/common.md#principled-implementation Native lint findings use their recorded category; other diagnostics count as errors unless explicitly marked warning, matching build totals.
// @evidence contracts/common.md#clear-and-simple-design This predicate owns the build-blocking decision shared by CountErrors and plugin callers.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Without a native lint anchor, an unknown public severity counts as an error; with one, its recorded category remains authoritative rather than a fixture answer or later public-field mutation.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies the build-total predicate and plugin gating purpose following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This diagnostic-category decision crosses no native boundary.
// @evidenceExclude contracts/performance.md#efficient-algorithms One category predicate does not choose an input-processing algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The predicate coordinates no shared computation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Category inspection acquires or retains no resources.
func (d Diagnostic) IsError() bool {
  if d.lint != nil {
    return d.lint.IsError()
  }
  return d.Severity != SeverityWarning
}

// NewLintDiagnostic shapes a plugin finding so it renders alongside tsgo
// diagnostics with full color / source context. `pos` and `end` are byte
// offsets into the source file; `code` is a stable rule identifier (e.g. the
// rule's enum index). Severity controls both the rendered banner color and
// the exit-code outcome.
// The native lint constructor clamps endpoints to the supplied text and expands
// a nonpositive span to one byte when room remains. With no source, the public
// location and span stay absent; the retained source text must remain the version
// described by the resulting diagnostic.
//
// @evidence contracts/common.md#principled-implementation The native lint anchor uses byte spans and category while the plain fields retain the same source and one-based byte location for structured consumers.
// @evidence contracts/common.md#clear-and-simple-design One constructor associates native rendering and public diagnostic data instead of a separate plugin rendering path.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Missing source context remains unlocated and supplied rule identifiers are preserved without fixture-based rewriting.
// @evidence contracts/common.md#meaningful-documentation Native prose states byte units, rule identifier and severity effects following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation A supplied compiler source is inspected without resolving native filesystem identity or launching a process.
// @evidence contracts/performance.md#efficient-algorithms Range normalization is bounded scalar work; mapping the start can build the source-owned ECMAScript line map by scanning text, then binary-searches its line starts. Source bytes, line count and native line-map locks govern delegated work, not only the constructor's fixed field assignments.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Constructing one finding does not coordinate repeated diagnostic requests.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The result transfers its rendering anchor to the consumer without constructor-owned historical storage.
func NewLintDiagnostic(
  file *ast.SourceFile,
  pos, end int,
  code int32,
  severity Severity,
  message string,
) Diagnostic {
  cat := shimdiagnosticwriter.LintCategoryError
  if severity == SeverityWarning {
    cat = shimdiagnosticwriter.LintCategoryWarning
  }
  lint := shimdiagnosticwriter.NewLintDiagnostic(file, pos, end, code, cat, message)
  d := Diagnostic{
    Code:     code,
    Message:  message,
    Severity: severity,
    lint:     lint,
  }
  if file != nil {
    pos = lint.Pos()
    d.File = string(file.FileName())
    length := lint.Len()
    d.Start = &pos
    d.Length = &length
    line, col := shimscanner.GetECMALineAndByteOffsetOfPosition(file, pos)
    d.Line = line + 1
    d.Column = col + 1
  }
  return d
}

// SourceFile returns the program source file matching filename. Like
// SourceFiles, it applies linked ProgramPlugins first so a single-file
// consumer (e.g. a host's --file transform lane) sees the same mutated tree
// as a whole-project walk.
// Paths are resolved against the compiler's project directory and canonicalized
// with its actual case policy through the compiler's resident file index.
// The first access outside a linked analysis callback can run plugin callbacks.
// A returned tree carries no guarantee that those callbacks succeeded.
//
// @evidence contracts/common.md#principled-implementation The compiler's indexed lookup applies its project anchor and case policy, while the latched plugin pass keeps single-file reads consistent with whole-program consumers.
// @evidence contracts/common.md#clear-and-simple-design Lookup delegates source identity to the compiler instead of maintaining a second driver index.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Missing sources remain nil; no relative-name exception or repeated linear fallback guesses a match.
// @evidence contracts/common.md#meaningful-documentation Native prose describes canonical lookup, plugin ordering and the accessor's no-error channel under documentation-skill guidance.
// @evidence contracts/portability.md#os-neutral-implementation GetSourceFile canonicalizes against the current compiler's actual filesystem case policy and project directory.
// @evidence contracts/performance.md#efficient-algorithms After any first-entry linked-plugin dispatch, filename text normalization precedes the upstream map lookup instead of a resident-source scan. That first dispatch includes entry/context work and arbitrary plugin callbacks; later latched access avoids repeating it.
// @evidence contracts/performance.md#reuse-equivalent-work The current TSProgram owns an existing file index; an incremental replacement automatically supplies its updated index without a duplicate cache.
// @evidence contracts/performance.md#bound-retention-and-release-resources The lookup returns a borrowed mutable AST reference and first dispatch can populate Program-owned plugin/input ledgers without a cap here. The accessor owns no separate disposal boundary; caller-held trees and callbacks can remain reachable after the checker lease is closed.
func (p *Program) SourceFile(filename string) *ast.SourceFile {
  if p == nil || p.TSProgram == nil {
    return nil
  }
  // Discarded on purpose: an accessor returning a source file has no channel
  // for an apply failure, and growing one would ripple through every caller.
  // `Diagnostics` reports it, and the emit path checks the error directly.
  _ = p.ApplyLinkedPlugins()
  if filename == "" {
    return nil
  }
  return p.TSProgram.GetSourceFile(tspath.ToRootedFilePath(filename, p.TSProgram.GetCurrentDirectory()))
}

// String returns message alone without File, file/message without a positive
// Line, or file/line/column/message otherwise. In that last form Column is printed
// as supplied, including zero or a negative value; this is a display, not source
// position validation.
//
// @evidence contracts/common.md#principled-implementation The three field-presence branches preserve supplied values: missing file yields message alone, nonpositive line omits coordinates, and positive line includes the supplied column without inventing or validating one.
// @evidence contracts/common.md#clear-and-simple-design One formatter handles the three available-location shapes without a renderer dependency.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Formatting uses supplied location fields and introduces no fixture-specific text.
// @evidence contracts/common.md#meaningful-documentation Native prose states the displayed shape following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This formatter displays an existing source name and performs no native path resolution.
// @evidence contracts/performance.md#efficient-algorithms Missing-file output reuses Message directly; the two fixed format strings otherwise produce output proportional to filename/message bytes and decimal coordinates, with no source scan or filesystem lookup.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Formatting one value does not coordinate shared computation requests.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned string transfers to its caller without formatter-owned state or handles.
func (d Diagnostic) String() string {
  if d.File == "" {
    return d.Message
  }
  if d.Line > 0 {
    return fmt.Sprintf("%s:%d:%d: %s", d.File, d.Line, d.Column, d.Message)
  }
  return fmt.Sprintf("%s: %s", d.File, d.Message)
}

// WritePrettyDiagnostics renders diagnostics with TypeScript-style colors,
// available source snippets for native tsgo/lint anchors. That rich subset is
// sorted and gets its own native summary; plain findings are written afterward
// and are not included in that summary. Missing anchors and native findings
// without an authored position use the plain supplied-field display.
//
// @evidence contracts/common.md#principled-implementation Rich anchors go through the native mixed diagnostic writer; unlocated generated findings stay on the plain path with an explicit missing-authored-location explanation.
// @evidence contracts/common.md#clear-and-simple-design One boundary separates rich anchors from plain or missing-authored-position findings, delegates rich rendering and then writes the plain subset.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The plain path serves real unlocated diagnostics rather than masking a native source-position failure with a guessed range.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes mixed rich rendering and location-free output under documentation-skill guidance.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The caller supplies the writer and owns its native destination/capabilities; this renderer presents supplied source names and coordinates without its own filesystem identity query or process selection.
// @evidence contracts/performance.md#efficient-algorithms Linear partition/collection passes allocate batch references; rich rendering additionally sorts diagnostics by source/position and formats context, messages and summary before plain formatting. Finding count, compared filenames and rendered/source-context bytes govern work, plus the supplied writer's cost.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each invocation writes observable output and does not coordinate equivalent requests.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns w; this renderer never closes it or retains the batch after returning.
func WritePrettyDiagnostics(w io.Writer, diagnostics []Diagnostic, cwd string) {
  if len(diagnostics) == 0 {
    return
  }
  rich := make([]Diagnostic, 0, len(diagnostics))
  plain := make([]Diagnostic, 0)
  for _, d := range diagnostics {
    if d.raw != nil && d.raw.File() != nil && d.raw.Pos() < 0 {
      plain = append(plain, d)
    } else if d.raw != nil || d.lint != nil {
      rich = append(rich, d)
    } else {
      plain = append(plain, d)
    }
  }
  if len(rich) > 0 {
    astDiags := make([]*ast.Diagnostic, 0, len(rich))
    lintDiags := make([]*shimdiagnosticwriter.LintDiagnostic, 0, len(rich))
    for _, d := range rich {
      if d.raw != nil {
        astDiags = append(astDiags, d.raw)
      }
      if d.lint != nil {
        lintDiags = append(lintDiags, d.lint)
      }
    }
    shimdiagnosticwriter.FormatMixedDiagnostics(w, astDiags, lintDiags, cwd)
  }
  for _, d := range plain {
    severity := "error"
    if d.Severity == SeverityWarning {
      severity = "warning"
    }
    code := ""
    if d.Code != 0 {
      code = fmt.Sprintf(" TS%d", d.Code)
    }
    fmt.Fprintf(w, "  - %s%s: %s\n", severity, code, d.String())
    if d.raw != nil && d.raw.File() != nil && d.raw.Pos() < 0 {
      fmt.Fprintln(w, "    Diagnostic refers to generated code; no authored source location is available.")
    }
  }
}

// CountErrors returns the number of diagnostics that should fail the build.
// IsError uses a native lint anchor's category when present, otherwise the
// public Severity field. Ordinary converted compiler findings default to Error;
// a non-lint finding counts unless its public severity is explicitly Warning.
//
// @evidence contracts/common.md#principled-implementation Counting uses IsError for each element, so aggregate build status and individual plugin gating share the same native lint and warning policy.
// @evidence contracts/common.md#clear-and-simple-design One reduction delegates classification to its owning predicate rather than duplicating category rules.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No diagnostic family or known message is bypassed to make a build pass.
// @evidence contracts/common.md#meaningful-documentation Native prose states counted severity and producer distinctions under documentation-skill guidance.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Counting categories performs no native filesystem or process operation.
// @evidence contracts/performance.md#efficient-algorithms One O(N) pass counts N diagnostics with constant temporary storage and no filtered intermediate slice.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This batch reduction coordinates no cache or in-flight request sharing.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The batch is borrowed and no diagnostic references are retained.
func CountErrors(diagnostics []Diagnostic) int {
  n := 0
  for _, d := range diagnostics {
    if d.IsError() {
      n++
    }
  }
  return n
}

// Program groups one compiler instance, its borrowed checker and the filesystem
// and configuration that produced it. Call Close when the checker lease is no
// longer needed; callers must not release Checker independently.
//
// @evidence contracts/common.md#principled-implementation Compiler, checker, config and filesystem stay associated with one loaded generation; plugin state records that generation's mutations and failures.
// @evidence contracts/common.md#clear-and-simple-design The facade groups generation state while load, diagnostics, emit and plugin application retain separate operations.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Upstream objects and owned plugin state are represented directly without replacing checker methods or pretending a failed hook succeeded.
// @evidence contracts/common.md#meaningful-documentation Native prose and member comments state generation association and checker lease ownership under documentation-skill guidance.
// @evidence contracts/portability.md#os-neutral-implementation FS and Host carry the supplied filesystem capabilities; the type stores no OS-name-based path or case rule.
// @evidenceExclude contracts/performance.md#efficient-algorithms This state type does not choose the algorithms implemented by its load and emit operations.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The representation does not independently decide equivalence of compiler generations.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Resource acquisition and release are performed by LoadProgram and Close rather than the data representation.
type Program struct {
  // TSProgram is the current upstream compiler generation.
  TSProgram *shimcompiler.Program

  // ParsedConfig retains the resolved project and compiler options.
  ParsedConfig *tsoptions.ParsedCommandLine

  // Checker is borrowed under the lease released by Close.
  Checker        *shimchecker.Checker
  checkerRelease func()
  // pooled records that loadProgram left TypeScript-Go's checker pool unpinned
  // for a one-shot no-emit batch check.
  pooled bool

  // Host is the compiler host for this generation.
  Host shimcompiler.CompilerHost
  // hosts builds every generation's Host and owns the content-mapper processes
  // those hosts share; Close releases it.
  hosts *shimcompiler.ProjectHosts
  // mapped records that content mappers parsed this Program, also after their
  // processes stopped.
  mapped                 bool
  mapperDependencies     []string
  mapperDependencyError  error
  compilerArgumentInputs []string
  compilerArguments      []compilerArgumentObservation

  // FS is the input-observing filesystem, including any source preamble layer.
  FS                  vfs.FS
  compilationSnapshot *compilationSnapshotFS
  snapshotWrites      int
  inputObserver       *inputledger.Ledger
  // configInputs are the answers inputObserver held before the compiler Program
  // was built.
  configInputs *inputledger.Ledger
  // replacedInputs holds the answers a reconstruction by AdvanceContent
  // withdrew, until the graph takes those of the files it does not replay.
  replacedInputs    *inputledger.Ledger
  sourceInputs      *inputledger.Ledger
  sourceTransforms  []sourceTransformSlot
  sourceProjections []*sourceProjection
  projectedSources  []*ast.SourceFile

  // SourcePreamble is the injected text used when correcting authored positions.
  SourcePreamble string
  plugins        linkedPluginState
  pluginsApplied bool
  // Source access from an analysis hook must not start the apply hooks.
  linkedAnalysisActive bool
  // A check-only load can share its trees in either direction. Once shared,
  // the mutating form of its checking hooks cannot run.
  checkLinkedPluginsOnly bool
  // readOnly keeps mutation off this Program for good (LoadProgramOptions).
  readOnly        bool
  pluginsApplyErr error

  // incrementalDiagnostics enables the wrapper below (LoadProgramOptions).
  incrementalDiagnostics bool
  // incremental carries the generation whole-Program diagnostics last answered
  // for. It keeps that generation's Program reachable until the next answer
  // starts; Close drops it.
  incremental shimcompiler.ResidentDiagnostics
  // checkedFiles counts the files the latest whole-Program answer type-checked
  // under incrementalDiagnostics; a repeated answer checks none.
  checkedFiles int
  // referenceLookups counts the files whose references a graph asked a checker
  // for because no diagnostic answer had found them.
  referenceLookups int
  parses           *atomic.Int64
  // wholeDiagnostics is the compiler's whole-Program report for the
  // generation wholeDiagnosticsOf names. Upstream skips the semantic stage
  // when asked again after its checking found a global diagnostic, so a
  // generation answers once and repeats that answer.
  wholeDiagnostics   []*ast.Diagnostic
  wholeDiagnosticsOf *shimcompiler.Program
  // Import resolution and emission can raise globals that neither reports.
  // Only a subsequent staged query needs to inspect the used checker.
  usedForEmit weak.Pointer[shimcompiler.Program]
  // answered names the generation whose own checkers hold the answer of every
  // file as it was parsed. Printing edited trees can add findings to them.
  answered weak.Pointer[shimcompiler.Program]
  // parsed holds the sources of an edited generation as they were loaded. A
  // hook can insert a declaration the binder never saw or remove a use, so
  // every later check reads this Program instead (#3554).
  parsed *shimcompiler.Program
  // queried holds what the plugins' own questions raised on the loaded checker
  // of this generation. No report of the authored sources contains it, and the
  // checker does not raise an equal finding again.
  queried []*ast.Diagnostic
  // A host transformer can arrive after a loan or cache publication (#3544).
  // Give it private trees before any callback can change a shared source.
  sharedSources uint32 // concurrent borrowers publish with atomic.StoreUint32
  transformed   bool
  imports       []importSpelling
  // A selected report follows its own stage order for each source. The
  // current generation keeps those answers without keeping a second checker.
  selectedDiagnostics map[*ast.SourceFile][]*ast.Diagnostic
  // resolved names the generation whose checked files have their imports
  // resolved, so that resolveImports skips them. It keeps no Program alive.
  resolved weak.Pointer[shimcompiler.Program]
  // Linked checks also read external inputs outside the AST generation.
  linkedDiagnostics        []Diagnostic
  linkedDiagnosticsCurrent bool
  reportedChanges          reportedChanges
  linkedWorkspaceChecks    linkedWorkspaceChecks
  linkedCheckInputProof    LinkedCheckInputProof
}

// LoadProgramOptions controls tsconfig overrides applied before tsgo creates
// the program. `ForceEmit` is used by `ttsc --emit` and runtime compilation
// so execution still works when the project defaults to `noEmit`.
//
// @evidence contracts/common.md#principled-implementation Explicit overrides, an optional FS and a failure-observation sink represent caller-owned load choices separately from resolved tsconfig values.
// @evidence contracts/common.md#clear-and-simple-design One options value carries load-time choices; compiler option merging stays with LoadProgram and the native parser.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Dedicated fields express supported overrides without deriving policy from a fixture or consumer name.
// @evidence contracts/common.md#meaningful-documentation Native member prose explains force emit, semantic config ownership, threading, optional FS and failed-load observation ownership under documentation-skill guidance.
// @evidence contracts/portability.md#os-neutral-implementation FS supplies native capabilities and path fields retain caller spellings for the loader's supported normalization boundary.
// @evidenceExclude contracts/performance.md#efficient-algorithms Options encode choices but perform no compilation algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This input value does not establish whether loaded work can be shared.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The value does not acquire or release the filesystem or checker resources it references.
type LoadProgramOptions struct {
  // LinkedPlugins supplies the command's decoded manifest. A nil pointer
  // requests environment discovery. The entries belong to this load.
  LinkedPlugins *[]PluginEntry

  // SourceOutput allows a serial resident source printer to reuse a checked
  // Program. Only plugins that project immutable trees qualify. JS and
  // declaration emit must continue to use the ordinary Program hooks.
  SourceOutput bool

  // ForceEmit clears noEmit and emitDeclarationOnly for this load.
  ForceEmit bool

  // ForceNoEmit sets noEmit for analysis; incremental build-information policy
  // remains with the emitter. ForceEmit wins if both overrides are true.
  ForceNoEmit bool

  // OutDir overrides the output directory after resolution against cwd.
  OutDir string

  // SemanticConfigPath restores the user-authored config as the semantic
  // project owner after parsing a disposable generated wrapper. Native command
  // entry points set it explicitly; nested driver calls do not inherit it.
  SemanticConfigPath string

  // SourcePreamble is prepended to eligible source files before parsing.
  SourcePreamble string

  // SingleThreaded forces TypeScript-Go's single-threaded mode (one checker,
  // serial parse/check/emit), mirroring `tsgo --singleThreaded`. It also
  // disables the one-shot no-emit batch checker pool.
  SingleThreaded bool

  // Checkers supplies the requested checker pool size before Program creation.
  // Every load except a one-shot no-emit batch load under TTSC_BATCH=1 (when
  // not single-threaded) pins the effective pool to one checker so cross-file
  // type reads share one checker; a pooled batch no-emit load keeps this
  // requested count, or TypeScript-Go's default when zero.
  Checkers int

  // TsgoArgs carries tsgo CLI flags the `ttsc` launcher did not recognize as
  // its own (`--strict`, `--target es2020`, …). They are parsed through
  // TypeScript-Go's own command-line parser into a CompilerOptions overlay
  // that wins over the tsconfig, exactly as `tsgo`'s CLI merges them.
  // A nil slice uses the launcher environment; an empty non-nil slice forwards
  // no flags even when an ancestor process published an environment value.
  TsgoArgs []string

  // TsgoArgsCwd anchors response files and relative command-line options while
  // cwd remains the Program and plugin root. Empty keeps cwd, except that nil
  // TsgoArgs also admits the paired launcher environment channel. Explicit
  // non-nil TsgoArgs, including an empty slice, does not inherit that channel.
  TsgoArgsCwd string

  // FS overrides the filesystem the program is built on. When nil, DefaultFS
  // is used. A resident Session passes an overlay FS so in-memory edits stay
  // visible to the program and to incremental UpdateProgram calls.
  FS vfs.FS

  // ReadFile reads one file of the disk for the compiler and returns its text,
  // decoded as shim/vfs.DecodeBytes decodes it. A host that needs the bytes of
  // every file for itself shares the compiler's read this way. path is absolute
  // with forward slashes, and an error means that there is no text. The compiler
  // calls it concurrently. nil leaves the reading to DefaultFS, and an FS of the
  // caller reads by itself.
  ReadFile func(path string) (string, error)

  // OnFailureInputs receives the actual CLI/config input observations if this
  // load exits after observation starts but before a Program is acquired. It
  // runs synchronously once; it does not report a completed source population.
  // Successful loads expose their graph through NewTransformGraph instead.
  OnFailureInputs func(*TransformGraph)

  // OnFailurePluginInputs receives what the linked plugins reported to have
  // read if this load ends without a Program, which otherwise answers for them
  // (samchon/ttsc#2836). It runs synchronously, at most once, also when a
  // plugin's own error ended the load.
  OnFailurePluginInputs func(PluginInputReports)

  // IncrementalDiagnostics makes whole-Program Diagnostics carry upstream
  // per-file semantic diagnostics from one generation to the next, as
  // `tsc --watch` does (samchon/ttsc#2011). Only a resident host that moves the
  // Program forward through Session.Apply benefits; a one-shot load leaves it
  // false. A Program whose linked plugins mutated its ASTs never reuses.
  IncrementalDiagnostics bool

  // LendFrom is a resident host's previous Program, whose parsed files this
  // load takes wherever they still read the same text, as tsc's watch builds
  // its next Program from the files it parsed. A Program whose linked plugins
  // may have changed its ASTs lends nothing. A load that may mutate its
  // trees borrows nothing. The load does not close the donor.
  LendFrom *Program

  // CheckLinkedPluginsOnly permits a read-only checking hook to borrow from
  // LendFrom and lend to later loads. Once it shares trees in either direction
  // the Program rejects in-place apply. Checks that mutate use private trees.
  CheckLinkedPluginsOnly bool

  // ReadOnly keeps every linked plugin from changing this Program's ASTs, so a
  // resident host can keep and lend a Program whose plugins mutate.
  // ApplyLinkedPlugins and the mutating form of a check fail on it; an emit runs
  // on EmitGeneration instead (samchon/ttsc#2312).
  ReadOnly bool

  // ParsedFiles is a parse cache a resident host shares among the Programs of
  // several projects, as TypeScript-Go's language server shares parsed files
  // across its projects: the load takes any file another Program parsed from
  // the same text under the same parse options, and offers the files it
  // parses. A load whose linked plugins may change ASTs in place neither takes
  // nor offers a file, so no project sees another's rewritten tree.
  ParsedFiles *shimcompiler.ParsedFileCache

  // CountParses enables source load telemetry for resident transforms.
  CountParses bool

  // StartContentMapper opens the connection to each content mapper of this
  // Program and of the Programs that follow it in a Session. It receives the
  // command a mapper package declares, the package's directory and the writer of
  // the mapper's messages. nil starts the command as a process.
  StartContentMapper func(command []string, directory string, stderr io.Writer) (io.ReadWriteCloser, error)
}

// A lender stays usable after the load. Even a read-only CheckProgram can
// have a mutating ApplyProgram that the lender has yet to run (#3553).
func (p *Program) lends() bool {
  return p != nil && p.TSProgram != nil && !p.transformed &&
    (p.readOnly || p.sourceInputs != nil || p.plugins.keepsASTs() ||
      p.checkLinkedPluginsOnly && !p.plugins.hasMutatingCheckPlugins())
}

// Text-based reuse requires unchanged trees. A check that mutates runs on
// every request, so it cannot benefit from retaining a diagnostic snapshot.
func (p *Program) astsClean() bool {
  return !p.transformed && (p.readOnly || p.sourceInputs != nil || !p.plugins.hasMutatingCheckPlugins())
}

// CanLend reports whether a later load given p as LoadProgramOptions.LendFrom
// takes p's parsed files. A resident host keeps a Program between requests
// only when it can, and releases one that cannot at once.
//
// @evidence contracts/common.md#principled-implementation The answer is the exact condition the load's lending uses, so a host never keeps a Program the next load would refuse.
// @evidence contracts/common.md#clear-and-simple-design One exported predicate over the private rule lending already follows.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A Program whose linked plugins may have mutated its ASTs is refused by the same rule, not by plugin name.
// @evidence contracts/common.md#meaningful-documentation Native prose states the meaning and the resident consumer.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The predicate reads Program state and performs no native operation.
// @evidence contracts/performance.md#efficient-algorithms Field reads plus at most two scans of linked entries.
// @evidence contracts/performance.md#reuse-equivalent-work The predicate tells a resident host whether retaining the Program can serve the next load.
// @evidence contracts/performance.md#bound-retention-and-release-resources A false answer lets the host release a Program that no later load would use.
func (p *Program) CanLend() bool {
  return p.lends()
}

// ReleaseContentMappers stops the project's content-mapper processes, as
// Close does. It also discards any completed source projection. A resident host calls it on a
// Program it keeps only to lend (LoadProgramOptions.LendFrom) once the
// invocation that loaded it has answered. Such a Program loads no file again,
// lending never takes a content-mapped file, and every load opens its own
// mapper project, so its mappers serve nobody after that answer. They were
// started for that invocation and stop when it ends, as a one-shot run's Close
// stops them, rather than when the host ends, which can be much later.
//
// @evidence contracts/common.md#principled-implementation The mapper project and host are released exactly as Close releases them; the parsed files, checker lease and incremental diagnostics a later load borrows are untouched, and no later use of the Program reaches a mapper.
// @evidence contracts/common.md#clear-and-simple-design The resident host retires invocation-only source projections and mapper processes together before retaining the checked generation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Mapper shutdown is the upstream project's and host's own Close, not a killed process, so each mapper receives closeProject as it does at the end of a one-shot run.
// @evidence contracts/common.md#meaningful-documentation Native prose states the caller, why the mappers have no later use and when they stop.
// @evidence contracts/portability.md#os-neutral-implementation Mapper shutdown uses the shim's os/exec boundary.
// @evidenceExclude contracts/performance.md#efficient-algorithms Release closes two handles and chooses no algorithm.
// @evidence contracts/performance.md#reuse-equivalent-work A later load still borrows the parsed files and incremental diagnostics; the released mappers were never shared with it.
// @evidence contracts/performance.md#bound-retention-and-release-resources The host drops projected trees and closes any mapper processes. Close afterwards releases the checker lease and snapshot owner.
func (p *Program) ReleaseContentMappers() error {
  p.ResetSourceProjection()
  hosts := p.hosts
  p.hosts = nil
  return hosts.Close()
}

// Close releases the checker pool lease acquired by LoadProgram and stops the
// project's content-mapper processes. Its error joins content-mapper shutdown
// and compilation-snapshot publication errors.
//
// @evidence contracts/common.md#principled-implementation The checker lease and project hosts are detached once; dirty snapshot answers are published through their detached invocation owner, and mapper and publication errors are joined without skipping mapper shutdown.
// @evidence contracts/common.md#clear-and-simple-design Checker and content-mapper ownership share one cleanup operation instead of independent releases by each consumer.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Cleanup invokes the owned callbacks rather than patching the checker pool, and returns joined mapper/publication errors instead of fabricating success.
// @evidence contracts/common.md#meaningful-documentation Native prose names the lease and the mapper processes released and the error returned, following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Checker release is in-process; mapper shutdown uses the shim's os/exec boundary, while dirty snapshot publication uses native file writes and same-directory rename.
// @evidence contracts/performance.md#efficient-algorithms Release bookkeeping is fixed work; a dirty snapshot additionally serializes and writes its complete captured text, paths and predicates, with temporary encoded bytes proportional to that population.
// @evidence contracts/performance.md#reuse-equivalent-work Detaching publication ownership prevents repeated Close from overwriting a later stage; a clean snapshot avoids repeated serialization. This does not establish output-cache freshness.
// @evidence contracts/performance.md#bound-retention-and-release-resources Program owns the checker lease, project hosts and one snapshot publication owner; Close detaches them once. The FS stack and caller aliases can still retain captured text and predicate maps until released; invocation storage cleanup belongs to the coordinator, and publication failure can leave staging for that cleanup.
func (p *Program) Close() error {
  p.incremental = shimcompiler.ResidentDiagnostics{}
  p.wholeDiagnostics, p.wholeDiagnosticsOf = nil, nil
  p.selectedDiagnostics = nil
  p.imports, p.parsed, p.queried = nil, nil, nil
  p.InvalidateLinkedDiagnostics()
  p.plugins.checkState = nil
  if p.checkerRelease != nil {
    p.checkerRelease()
    p.checkerRelease = nil
  }
  hosts := p.hosts
  p.hosts = nil
  snapshotError := p.PublishCompilationSnapshot()
  return errors.Join(hosts.Close(), snapshotError)
}

// PublishCompilationSnapshot publishes the answers this Program read through
// its invocation's compilation-snapshot document since the load did, then
// detaches the document, so later reads publish nothing. Close does the same.
// A resident host calls it when a request ends and keeps the Program open, so
// the next request can take its parsed files and incremental diagnostics while
// the finished invocation's coordinator removes the document.
//
// @evidence contracts/common.md#principled-implementation The invocation's dirty answers reach its document before the invocation ends, which is what Close guarantees a one-shot command; the Program itself stays usable.
// @evidence contracts/common.md#clear-and-simple-design Close delegates its publication to this method, so both paths share one owner.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The document is detached after publication, so a later request cannot write into a document its coordinator already removed.
// @evidence contracts/common.md#meaningful-documentation Native prose states what is published, the detachment and the resident caller.
// @evidence contracts/portability.md#os-neutral-implementation Publication uses the snapshot owner's native file writes and same-directory rename.
// @evidence contracts/performance.md#efficient-algorithms A clean or absent document costs field reads; a dirty one serializes and writes its complete captured population once.
// @evidence contracts/performance.md#reuse-equivalent-work Detaching prevents a repeated publication from overwriting a later stage.
// @evidence contracts/performance.md#bound-retention-and-release-resources The detached document is released to its filesystem layer; captured text it holds stays reachable through the Program's filesystem until the Program is dropped.
func (p *Program) PublishCompilationSnapshot() error {
  snapshot := p.compilationSnapshot
  if snapshot == nil {
    return nil
  }
  p.compilationSnapshot = nil
  err := snapshot.save()
  p.snapshotWrites = snapshot.Writes()
  return err
}

// CompilationSnapshotWrites reports how many times this Program's document was
// written. Zero means the stage kept its answers in memory (samchon/ttsc#2165).
//
// @evidence contracts/common.md#principled-implementation It reports the counter of the document, attached or published.
// @evidence contracts/common.md#clear-and-simple-design One accessor.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A nil Program reports zero rather than failing.
// @evidence contracts/common.md#meaningful-documentation The comment states what zero means.
// @evidenceExclude contracts/portability.md#os-neutral-implementation No path is involved.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The count shares no work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func (p *Program) CompilationSnapshotWrites() int {
  if p == nil {
    return 0
  }
  if p.compilationSnapshot != nil {
    return p.compilationSnapshot.Writes()
  }
  return p.snapshotWrites
}

// ResetSourceProjection drops the projected trees, so the next
// ApplyLinkedPlugins projects again and an idle Program keeps only what a
// later projection can reuse. A Program whose plugins apply in place is left
// alone: its hooks must not run twice over one set of trees.
//
// @evidence contracts/common.md#principled-implementation Only projected trees are dropped; a Program that applied its plugins in place keeps its state, so no hook runs twice.
// @evidence contracts/common.md#clear-and-simple-design One reset of the projection fields.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An in-place Program is left alone rather than re-applied.
// @evidence contracts/common.md#meaningful-documentation The comment states which Programs it acts on.
// @evidenceExclude contracts/portability.md#os-neutral-implementation No path is involved.
// @evidence contracts/performance.md#efficient-algorithms Constant work.
// @evidence contracts/performance.md#reuse-equivalent-work A settled projection keeps its factory and results for the next projection.
// @evidence contracts/performance.md#bound-retention-and-release-resources The projected trees are released until the next projection.
func (p *Program) ResetSourceProjection() {
  if p == nil || p.sourceInputs == nil {
    return
  }
  p.resetLinkedApply()
}

func (p *Program) resetLinkedApply() {
  p.pluginsApplied = false
  p.pluginsApplyErr = nil
  p.projectedSources = nil
}

// compilerFS is the filesystem this generation's compiler host reads through.
func (p *Program) compilerFS() vfs.FS {
  if p.sourceInputs != nil {
    return projectionFS(p.sourceInputs, p.SourcePreamble)
  }
  return p.FS
}

// projectionFS adds the source preamble outside inputs, so the recorded digest
// is of the authored text a consumer can hash, as it is without a projection.
func projectionFS(inputs *inputledger.Ledger, preamble string) vfs.FS {
  if preamble == "" {
    return inputs
  }
  return sourcePreambleFS{FS: inputs, preamble: preamble}
}

// ParseTSConfig parses a tsconfig.json file via tsgo's native JSONC parser.
// Comments, trailing commas, and `extends` chains are handled automatically.
//
// The absolute path is resolved against cwd before any VFS lookups because
// tsgo's filesystem APIs require absolute paths — mirrors what tsc does when
// you pass a relative `--project` flag.
//
// cliOptions is a CompilerOptions overlay (from forwarded `tsgo` CLI flags);
// TypeScript-Go merges its non-zero fields over the tsconfig so the CLI wins,
// the same precedence tsgo's own command line uses. Pass nil for none. A
// struct cannot carry a reset such as `--declarationDir null`; LoadProgram
// parses forwarded flags itself and merges them with their raw options.
//
// @evidence contracts/common.md#principled-implementation The native JSONC parser handles extends and merges compiler options; normalized absolute project paths meet the VFS input requirement.
// @evidence contracts/common.md#clear-and-simple-design This public adapter delegates to the same private parser used by LoadProgram, with no second config-merge policy.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Native parse diagnostics are returned instead of accepting a partial config or special-casing project files.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state JSONC support, path anchoring and the struct-overlay reset limitation under documentation-skill guidance.
// @evidence contracts/portability.md#os-neutral-implementation tspath resolves the config against cwd; the supplied FS and host own native file access and case behavior.
// @evidence contracts/performance.md#efficient-algorithms Native path resolution and the existence check precede delegated config reads/parsing, extends processing and include/exclude directory matching; config bytes, inherited configs, spec/path text and visited entries govern cost. Diagnostic conversion also copies and formats the reported findings rather than making this a constant-time wrapper.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This parse invocation coordinates no completed or in-flight config cache.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The supplied filesystem and host are borrowed; returned config and diagnostics become caller-owned values.
func ParseTSConfig(fs vfs.FS, cwd, tsconfigPath string, host shimcompiler.CompilerHost, cliOptions *core.CompilerOptions) (*tsoptions.ParsedCommandLine, []Diagnostic, error) {
  directory, err := rootedWorkingDirectory(cwd)
  if err != nil {
    return nil, nil, err
  }
  return parseTSConfig(fs, directory, tsconfigPath, host, cliOptions, nil)
}

// parseTSConfig is ParseTSConfig with the parsed forwarded command line, when
// there is one, beside its merged options.
//
// TypeScript-Go's own command line hands the config merge both the parsed
// CompilerOptions and the options the command line spelled out. The raw half
// is what carries a reset: `--declarationDir null` leaves the parsed field at
// its zero value, which the merge reads as "not given", so without it the
// config's own location survives. ttsc forwards exactly these resets to keep a
// private build's outputs in one directory (`isolatedTsgoOutputArgs`).
func parseTSConfig(fs vfs.FS, directory tspath.RootedDirectoryPath, tsconfigPath string, host shimcompiler.CompilerHost, cliOptions *core.CompilerOptions, commandLine *tsoptions.ParsedCommandLine) (*tsoptions.ParsedCommandLine, []Diagnostic, error) {
  if tsconfigPath == "" {
    return nil, nil, fmt.Errorf("tsconfig not found: %s", string(directory))
  }
  resolved := tspath.ToRootedFilePath(tsconfigPath, directory)
  if !fs.FileExists(resolved) {
    return nil, nil, fmt.Errorf("tsconfig not found: %s", string(resolved))
  }
  if cliOptions == nil {
    cliOptions = &core.CompilerOptions{}
  }
  parsed, diags := tsoptions.GetParsedCommandLineOfConfigFile(resolved, cliOptions, tsoptions.CommandLineRawOptions(commandLine), tsoptions.NewParseConfigHost(host.FS(), directory), nil)
  allDiags := diags
  if parsed != nil {
    // Read failures are returned separately; recoverable JSON syntax errors
    // belong to the parsed source before its option-conversion diagnostics.
    allDiags = append(allDiags, parsed.GetConfigFileParsingDiagnostics()...)
  }
  if len(allDiags) > 0 {
    return nil, convertDiagnostics(allDiags), nil
  }
  return parsed, nil, nil
}

// resolveTsgoArgs picks the forwarded tsgo argv for this load: the caller's
// explicit LoadProgramOptions.TsgoArgs when it has one, otherwise whatever the
// launcher published in TsgoArgsEnv.
//
// The explicit value wins so a host that declares its own `--tsgo-args` flag
// (cmd/ttsc, the utility host, @ttsc/lint) keeps deciding for itself, and an
// embedder that deliberately passes an empty argv is not overridden by an
// environment variable an ancestor ttsc process happened to set. The fallback
// is what carries the payload into a third-party sidecar whose flag set does
// not declare `--tsgo-args` at all — see TsgoArgsEnv.
func resolveTsgoArgs(explicit []string) ([]string, error) {
  if explicit != nil {
    return explicit, nil
  }
  return TsgoArgsFromEnv()
}

// parseTsgoArgs runs forwarded tsgo CLI flags through TypeScript-Go's own
// command-line parser, yielding the parsed command line whose options
// parseTSConfig merges over the tsconfig. This is how a plugin build — which
// constructs its Program in-process rather than shelling out to `tsgo` — still
// honors flags like `ttsc --strict`. Returns (nil, nil) when there are no
// forwarded flags.
func parseTsgoArgs(args []string, host shimcompiler.CompilerHost, cwd tspath.RootedDirectoryPath) (*tsoptions.ParsedCommandLine, []Diagnostic) {
  if len(args) == 0 {
    return nil, nil
  }
  cli := tsoptions.ParseCommandLineAt(args, host.FS(), cwd)
  if len(cli.Errors) > 0 {
    return nil, convertDiagnostics(cli.Errors)
  }
  return cli, nil
}

// CreateProgramFromConfig builds a tsgo Program from the parsed config.
//
// ProgramOptions.SingleThreaded is left unset, preserving the parsed option:
// parallel source parsing and emit remain available unless the caller selected
// single-threaded operation. Direct callers always pin the checker pool to one
// checker (see forceSingleChecker): every type ttsc or a plugin reads goes
// through the single checker returned by Program.GetTypeChecker, and mixing
// types across distinct pool checkers breaks cross-file type identity (for
// example, a circular indexed-access alias can resolve to `any`). Both EmitAll
// and EmitAllRaw serialize the WriteFile callback under a mutex so the
// emit-stage rewriter never observes parallel emit writes either.
//
// The sole exception is a one-shot no-emit batch check loaded through
// loadProgram under TTSC_BATCH=1 (when not single-threaded), which calls the
// unexported helper without pinning so diagnostics can run across the compiler's
// checker pool while prog.Checker stays on TSProgram.GetTypeChecker(). A linked
// diagnostic adapter retains single-checker affinity for its cross-file queries.
//
// @evidence contracts/common.md#principled-implementation Native Program construction uses parsed config and source project references; exported CreateProgramFromConfig pins one checker so direct callers keep cross-file type queries in one checker affinity, while loadProgram uses the unexported helper to admit pooled diagnostics only for one-shot no-emit batch loads.
// @evidence contracts/common.md#clear-and-simple-design The exported adapter always delegates with pooled=false while the unexported helper threads loadProgram's single pooling decision without recomputing it.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The single-checker pin is a cross-file type-identity invariant and the one-shot no-emit batch exception is explicit rather than a fixture workaround.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish parsed threading, the single-checker invariant for direct callers and the one-shot no-emit batch exception under documentation-skill guidance.
// @evidence contracts/portability.md#os-neutral-implementation The supplied CompilerHost provides native filesystem capabilities and project anchoring without an OS-name-derived policy.
// @evidence contracts/performance.md#efficient-algorithms Direct callers pin one checker while preserving the parsed threading choice; native NewProgram processes complete program inputs, initializes the checker pool and verifies options. Source text, file/reference population and native resolution work govern delegated construction cost; this is not a constant-time options wrapper.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Construction creates a new compiler generation and does not coordinate reuse across callers.
// @evidence contracts/performance.md#bound-retention-and-release-resources The returned native Program transfers parsed trees, resolution state and checker-pool ownership to its caller without a byte cap here; acquiring a checker lease is a later LoadProgram responsibility, and releasing that lease does not reclaim all caller-reachable Program state.
func CreateProgramFromConfig(parsed *tsoptions.ParsedCommandLine, host shimcompiler.CompilerHost) (*shimcompiler.Program, []Diagnostic, error) {
  if parsed == nil {
    return nil, nil, fmt.Errorf("driver: nil parsed command line")
  }
  forceSingleChecker(parsed)
  program, err := createProgramFromConfig(parsed, host)
  return program, nil, err
}

func createProgramFromConfig(parsed *tsoptions.ParsedCommandLine, host shimcompiler.CompilerHost) (*shimcompiler.Program, error) {
  opts := shimcompiler.NewProgramOptions(parsed, host, true)
  p, err := shimcompiler.NewProgram(context.Background(), opts)
  if p != nil {
    e2etrace.Program("program-construction", "driver-create", "constructor-returned", false, p)
  }
  return p, err
}

// forceSingleChecker pins the TypeScript-Go checker pool to a single checker.
//
// Every type ttsc or a plugin reads comes from the single checker that
// Program.GetTypeChecker hands back, and emit paths that consult an emit
// resolver require every file to share that checker. A pool of size > 1
// affinitizes files to distinct checkers; mixing types across that boundary
// (for example, a circular indexed-access alias) can yield `any`. Parallel
// parsing and emit are unaffected because they do not consult the checker count.
//
// loadProgram skips this pin only for a one-shot no-emit batch check under
// TTSC_BATCH=1 when not single-threaded: diagnostics may then run across the
// compiler's checker pool, while emit paths that read per-file checkers and
// resident sessions refuse a pooled Program.
func forceSingleChecker(parsed *tsoptions.ParsedCommandLine) {
  options := parsed.ParsedConfig.CompilerOptions
  if options.SingleThreaded == core.TSTrue {
    return
  }
  one := 1
  options.Checkers = &one
}

// requireSingleCheckerForEmit rejects emit paths that read a checker for a
// file's output on a pooled Program.
func (p *Program) requireSingleCheckerForEmit() error {
  if p != nil && p.pooled {
    return errors.New("driver: cannot emit from a pooled Program: a pooled Program checked files on several checkers, and emit reads each file's own checker")
  }
  return nil
}

// LoadProgram is the one-shot convenience used by `ttsc`.
// It parses the tsconfig, creates a program and a type-checker, and returns
// the wrapped facade.
//
// Relative cwd is resolved against the process cwd when filepath.Abs succeeds;
// callers should provide an absolute anchor. tsconfigPath may be relative to it.
//
// When the process environment sets `TTSC_BATCH=1` (shim/compiler.BatchEnv),
// LoadProgram asks shim/compiler.BeginBatchOnceForProgram for a callback before
// Program construction. Only an active callback needs explicit binding, which
// finishes before the callback and any check. The process exits after the
// batch, so no end callback is needed. When effective noEmit is
// also true (after ForceNoEmit and ForceEmit) and the load is not
// single-threaded or running linked diagnostic checks, LoadProgram leaves the
// checker pool unpinned so diagnostics can run in parallel while prog.Checker
// stays on TSProgram.GetTypeChecker(). Without the marker the pool stays pinned.
// driver.NewSession uses neither batch binding nor the unpinned pool.
//
// An enabled private compilation-snapshot document shares first-read text and
// lookup answers across sequential native stages. This is not an atomic volume
// snapshot. Program owns dirty publication through Close; the invocation
// coordinator owns removal of the private transport storage.
//
// @evidence contracts/common.md#principled-implementation Plugin preambles enter before parsing, native CLI/config merging resolves options before Program creation, and the facade associates the observing VFS and borrowed checker with that generation; this is not a certificate of every filesystem access by plugins or their host.
// @evidence contracts/common.md#clear-and-simple-design One loader orders plugin config, filesystem layers, config overrides and checker acquisition; an optional failure sink transfers only the rejected load's observed recovery inputs.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Invalid configuration or CLI input returns before construction; an explicitly empty argument list does not fall through to an ancestor's flags.
// @evidence contracts/common.md#meaningful-documentation Native prose and options document one-shot load, path anchoring, batch hook behavior, force overrides and checker ownership under documentation-skill guidance.
// @evidence contracts/portability.md#os-neutral-implementation Native cwd resolution uses filepath/tspath and the chosen VFS provides actual case and path capabilities; semantic wrapper ownership uses an explicit config path.
// @evidence contracts/performance.md#efficient-algorithms One load composes plugin/preamble work, config/CLI parsing, native Program processing and checker acquisition with VFS observation. A requested failed-load graph additionally snapshots, projects and sorts the observed predicate population and invokes the caller's sink. An enabled snapshot also parses the preceding full document and publishes its dirty complete captured population. Read-text hashing runs on each observed read, including repeated reads; config/source bytes, native resolution and directory work, plugin callbacks and retained observation maps govern cost rather than only facade construction.
// @evidence contracts/performance.md#reuse-equivalent-work Each invocation snapshot shares first reads across stages. A serial source host can retain a checked Program when fresh compiler options, root order and replayed observations agree. Failed replay feeds the same snapshot into construction.
// @evidence contracts/performance.md#bound-retention-and-release-resources Errors before checker acquisition return no lease; an optional synchronous sink receives call-owned recovery metadata once after observation starts. Successful loading transfers checker and mapper ownership plus input/plugin ledgers to Program; Close releases owned native resources and detaches snapshot publication; FS/caller reachability controls captured-memory lifetime, and the invocation coordinator removes transport storage.
func LoadProgram(cwd, tsconfigPath string, options LoadProgramOptions) (program *Program, diagnostics []Diagnostic, loadError error) {
  return loadProgram(cwd, tsconfigPath, options, registeredPlugins(), shimcompiler.BeginBatchOnceForProgram)
}

// loadProgram is LoadProgram over the plugins and the batch gate of its caller.
// The registry answers the manifest entries that carry no plugin of their own.
// A resident host passes no gate, and its load takes no part in a batch.
func loadProgram(cwd, tsconfigPath string, options LoadProgramOptions, registry []any, beginBatch func() func()) (program *Program, diagnostics []Diagnostic, loadError error) {
  allowBatch := beginBatch != nil
  if !filepath.IsAbs(cwd) {
    if abs, err := filepath.Abs(cwd); err == nil {
      cwd = abs
    }
  }
  cwd = tspath.ResolvePath(cwd)
  directory, err := rootedWorkingDirectory(cwd)
  if err != nil {
    return nil, nil, err
  }
  pluginState, err := loadLinkedPluginState(cwd, tsconfigPath, options.LinkedPlugins, registry)
  if err != nil {
    return nil, nil, err
  }
  if options.OnFailurePluginInputs != nil {
    defer func() {
      if program == nil {
        options.OnFailurePluginInputs(pluginState.inputReports())
      }
    }()
  }
  preamble, err := pluginState.sourcePreamble()
  if err != nil {
    return nil, nil, err
  }
  if preamble != "" {
    options.SourcePreamble += preamble
  }
  fs := options.FS
  if fs == nil {
    fs = readingFS(options.ReadFile)
  }
  // Selected as the caller named the project, before a wrapper replaces it.
  programFiles := programFilesReport(fs, directory, tsconfigPath)
  fs, tsconfigPath, err = configoverlay.Open(fs, string(directory), tsconfigPath)
  if err != nil {
    return nil, nil, err
  }
  var snapshot *compilationSnapshotFS
  if filename := os.Getenv("TTSC_COMPILATION_SNAPSHOT"); filename != "" {
    var err error
    snapshot, err = openCompilationSnapshot(fs, filename)
    if err != nil {
      return nil, nil, fmt.Errorf("compilation snapshot: %w", err)
    }
    fs = snapshot
    defer func() {
      // Publication waits until Close. A load that wrote here and again after
      // the graph and the plugins encoded the whole document three times
      // (samchon/ttsc#2165). The reused compiler still reads this snapshot.
      if program != nil && program.sourceInputs != nil {
        program.sourceInputs.FS = snapshot
      }
    }()
  }
  inputObserver := inputledger.New(fs)
  loaded := false
  if options.OnFailureInputs != nil {
    defer func() {
      if !loaded {
        options.OnFailureInputs(recoveryGraph(inputObserver, cwd))
      }
    }()
  }
  fs = inputObserver
  if options.SourcePreamble != "" {
    fs = sourcePreambleFS{
      FS:       fs,
      preamble: options.SourcePreamble,
    }
  }
  host := DefaultHost(cwd, fs)

  tsgoArgs, err := resolveTsgoArgs(options.TsgoArgs)
  if err != nil {
    return nil, nil, err
  }
  argumentCwd := options.TsgoArgsCwd
  if argumentCwd == "" && options.TsgoArgs == nil && len(tsgoArgs) != 0 {
    argumentCwd = os.Getenv(TsgoArgsCwdEnv)
  }
  // Forwarded flags convert relative values against their own argv base; the
  // host is cwd-less, so only the parser's directory changes.
  argumentDirectory := directory
  if argumentCwd != "" {
    argumentDirectory = tspath.ToRootedDirectoryPath(argumentCwd, directory)
  }
  if len(tsgoArgs) != 0 {
    fs.DirectoryExists(argumentDirectory)
  }
  commandLine, cliDiags := parseTsgoArgs(tsgoArgs, host, argumentDirectory)
  if len(cliDiags) > 0 {
    return nil, cliDiags, nil
  }
  // The arguments are parsed and the config is not, so these are the response
  // files alone.
  compilerArgumentInputs := inputObserver.Reads()
  if len(tsgoArgs) != 0 {
    compilerArgumentInputs = append(compilerArgumentInputs, string(argumentDirectory))
  }
  compilerArguments := captureCompilerArgumentObservations(inputObserver, compilerArgumentInputs)

  // Config identity is explicit; argument conversion uses the original argv
  // base, while the Program and linked plugin state retain their selected cwd.
  semanticConfig, err := semanticConfigFile(options.SemanticConfigPath)
  if err != nil {
    return nil, nil, err
  }
  parsed, diags, err := parseTSConfig(fs, directory, tsconfigPath, host, commandLine.CompilerOptions(), commandLine)
  if err != nil {
    return nil, nil, err
  }
  if len(diags) > 0 {
    return nil, diags, nil
  }
  if semanticConfig != "" {
    if parsed, diags, err = parseSemanticConfig(fs, directory, semanticConfig, host, parsed, commandLine); err != nil {
      return nil, nil, err
    }
    if len(diags) > 0 {
      return nil, diags, nil
    }
  }
  if options.ForceNoEmit {
    forceNoEmit(parsed)
  }
  if options.ForceEmit {
    forceEmit(parsed)
  }
  if options.OutDir != "" {
    overrideOutDir(directory, parsed, options.OutDir)
  }
  applyThreadingOptions(parsed, options.SingleThreaded, options.Checkers)
  compilerOpts := parsed.ParsedConfig.CompilerOptions
  pooled := allowBatch &&
    os.Getenv(shimcompiler.BatchEnv) == "1" &&
    compilerOpts.NoEmit.IsTrue() &&
    !pluginState.checksDiagnostics(true) &&
    compilerOpts.SingleThreaded != core.TSTrue

  // The parsed project decides whether its content mappers run, so the
  // Program's host is built only now, over the same filesystem.
  if !pooled {
    forceSingleChecker(parsed)
  }
  hosts := shimcompiler.NewProjectHosts(parsed)
  if options.StartContentMapper != nil {
    hosts.StartMappersWith(options.StartContentMapper)
  }
  configInputs := inputObserver.Answered()
  var sourceTransforms []sourceTransformSlot
  // Content mappers stay off this path. Their host replaces file text after
  // the snapshot read, and a retained Program releases those processes, so a
  // later generation cannot prove the mapped text from the snapshot
  // (samchon/ttsc#2161). The config of a project reference is an ordinary read
  // of this host, so a changed one fails the snapshot comparison.
  if options.SourceOutput && allowBatch && !pooled && hosts == nil && snapshot != nil {
    sourceTransforms = pluginState.sourceTransforms()
  }
  var sourceInputs *inputledger.Ledger
  var tsProgram *shimcompiler.Program
  lender := options.LendFrom
  if len(sourceTransforms) != 0 {
    if lender.reuseSourceProgram(cwd, parsed, snapshot, options.SourcePreamble) {
      sourceInputs, tsProgram, host = lender.sourceInputs, lender.TSProgram, lender.Host
    } else {
      sourceInputs = inputledger.New(snapshot)
      host = DefaultHost(cwd, projectionFS(sourceInputs, options.SourcePreamble))
    }
  } else {
    host = projectHost(hosts, cwd, fs)
  }
  var sharedSources uint32
  var parses *atomic.Int64
  if options.CountParses {
    parses = new(atomic.Int64)
  }
  reused := tsProgram != nil
  if !reused {
    var onProgramBound func()
    if allowBatch {
      onProgramBound = beginBatch()
    }
    constructionHost := countSourceLoads(host, parses)
    if options.ParsedFiles != nil || options.LendFrom != nil {
      if options.ReadOnly || sourceInputs != nil || pluginState.keepsASTs() {
        if options.ParsedFiles != nil {
          constructionHost = shimcompiler.ShareParsedFiles(options.ParsedFiles, constructionHost)
          sharedSources = 1
        }
      } else if !options.CheckLinkedPluginsOnly || pluginState.hasMutatingCheckPlugins() {
        lender = nil
      }
    }
    endLending := func() {}
    if lender.lends() {
      sharedSources = 1
      atomic.StoreUint32(&lender.sharedSources, 1)
      constructionHost, endLending = shimcompiler.LendParsedFiles(lender.TSProgram, constructionHost)
    }
    var constructionErr error
    tsProgram, constructionErr = createProgramFromConfig(parsed, constructionHost)
    endLending()
    if constructionErr != nil {
      return nil, nil, constructionErr
    }
    if onProgramBound != nil && tsProgram != nil {
      tsProgram.BindSourceFiles()
      onProgramBound()
    }
  }
  mapperDependencies, mapperDependencyError := hosts.Dependencies()

  checker, done := tsProgram.GetTypeChecker(context.Background())
  prog := &Program{
    TSProgram:              tsProgram,
    ParsedConfig:           parsed,
    Checker:                checker,
    checkerRelease:         done,
    pooled:                 pooled,
    Host:                   host,
    parses:                 parses,
    hosts:                  hosts,
    mapped:                 hosts != nil,
    mapperDependencies:     mapperDependencies,
    mapperDependencyError:  mapperDependencyError,
    compilerArgumentInputs: compilerArgumentInputs,
    compilerArguments:      compilerArguments,
    FS:                     fs,
    compilationSnapshot:    snapshot,
    inputObserver:          inputObserver,
    configInputs:           configInputs,
    sourceInputs:           sourceInputs,
    sourceTransforms:       sourceTransforms,
    SourcePreamble:         options.SourcePreamble,
    incrementalDiagnostics: options.IncrementalDiagnostics,
    checkLinkedPluginsOnly: options.CheckLinkedPluginsOnly,
    sharedSources:          sharedSources,
    readOnly:               options.ReadOnly,
  }
  prog.plugins = pluginState
  if reused {
    prog.wholeDiagnosticsOf = tsProgram
    inputObserver.Merge(sourceInputs)
  }
  // The lent files keep their per-file diagnostics, as a generation that
  // Session.Apply moves forward keeps them.
  if lender.lends() && prog.IncrementalDiagnostics() && lender.IncrementalDiagnostics() {
    prog.incremental = lender.incremental
  }
  e2etrace.Program("program-load-outcome", "driver-create", "facade-installed", reused, tsProgram)
  loaded = true
  if programFiles != "" {
    writeProgramFiles(programFiles, tsProgram)
  }
  return prog, nil, nil
}

// parseSemanticConfig makes the user-authored config the parsed project. A
// generated wrapper extends it from a scratch directory to add a compiler
// option overlay; TypeScript-Go anchors resolution, automatic type discovery
// and the Program's current directory at the directory of the config file it
// parsed, so the wrapper itself must not become the project. The wrapper's
// merged options, which already carry the user config's own options, the
// overlay and the command line, take command-line precedence over a fresh
// parse of the user config; the command line's raw options keep its resets.
func parseSemanticConfig(fs vfs.FS, directory tspath.RootedDirectoryPath, semanticConfig tspath.RootedFilePath, host shimcompiler.CompilerHost, wrapper *tsoptions.ParsedCommandLine, commandLine *tsoptions.ParsedCommandLine) (*tsoptions.ParsedCommandLine, []Diagnostic, error) {
  caseSensitivity := vfs.CaseSensitivityOf(fs)
  wrapperConfig := wrapper.CompilerOptions().ConfigFilePath
  if wrapperConfig != "" && tspath.CompareFilePaths(caseSensitivity, wrapperConfig, semanticConfig) == 0 {
    return wrapper, nil, nil
  }
  return parseTSConfig(fs, directory, string(semanticConfig), host, wrapper.CompilerOptions().Clone(), commandLine)
}

// semanticConfigFile validates the user-authored config a generated wrapper
// stands for; an empty path means the parsed config is its own semantic owner.
func semanticConfigFile(semanticConfigPath string) (tspath.RootedFilePath, error) {
  configured := strings.TrimSpace(semanticConfigPath)
  if configured == "" {
    return "", nil
  }
  path, err := pathidentity.Rooted(configured)
  if err != nil {
    return "", fmt.Errorf("driver: semantic config path must be absolute: %w", err)
  }
  return tspath.RootedFilePathFromPath(path), nil
}

// forceEmit clears noEmit and emitDeclarationOnly so the program always
// produces JavaScript output regardless of the tsconfig settings.
func forceEmit(parsed *tsoptions.ParsedCommandLine) {
  options := parsed.ParsedConfig.CompilerOptions
  options.NoEmit = core.TSFalse
  options.EmitDeclarationOnly = core.TSFalse
}

// forceNoEmit sets noEmit so the program type-checks without writing files.
func forceNoEmit(parsed *tsoptions.ParsedCommandLine) {
  parsed.ParsedConfig.CompilerOptions.NoEmit = core.TSTrue
}

// overrideOutDir resolves outDir against cwd and applies it to the parsed
// config, replacing any outDir already set in tsconfig.json.
func overrideOutDir(cwd tspath.RootedDirectoryPath, parsed *tsoptions.ParsedCommandLine, outDir string) {
  parsed.ParsedConfig.CompilerOptions.OutDir = tspath.ToRootedDirectoryPath(outDir, cwd)
}

// rootedWorkingDirectory converts the caller's working directory to the
// rooted directory the compiler's command-line and tsconfig parsers resolve
// against. A relative or empty directory has no such anchor and is an error.
func rootedWorkingDirectory(cwd string) (tspath.RootedDirectoryPath, error) {
  path, err := pathidentity.Rooted(cwd)
  if err != nil {
    return "", fmt.Errorf("driver: working directory must be absolute: %w", err)
  }
  return tspath.RootedDirectoryPathFromPath(path), nil
}

// applyThreadingOptions forwards the CLI threading knobs onto the parsed
// compiler options. ttsc mirrors tsgo here: `--singleThreaded` and `--checkers`
// land in CompilerOptions, and both Program.SingleThreaded() and the checker
// pool read them from there, leaving ProgramOptions untouched as tsgo's own CLI
// does. SingleThreaded wins over Checkers, matching the pool's own precedence.
//
// For every load except a one-shot no-emit batch check under TTSC_BATCH=1 (when
// not single-threaded), createProgramFromConfig calls forceSingleChecker
// afterwards and clamps `--checkers N` above 1 back to one checker (see
// forceSingleChecker). A pooled one-shot no-emit batch load keeps the recorded
// `--checkers` count, or TypeScript-Go's default when unset. `--singleThreaded`
// always takes full effect and disables pooling.
func applyThreadingOptions(parsed *tsoptions.ParsedCommandLine, singleThreaded bool, checkers int) {
  options := parsed.ParsedConfig.CompilerOptions
  if singleThreaded {
    options.SingleThreaded = core.TSTrue
  }
  if checkers > 0 {
    n := checkers
    options.Checkers = &n
  }
}

// sourcePreambleFS wraps a vfs.FS and prepends the preamble string to every
// source file read by tsgo's parser. Declaration files (.d.ts etc.) are
// excluded so injected code never appears in type definitions.
type sourcePreambleFS struct {
  vfs.FS
  preamble string
}

func (fs sourcePreambleFS) ReadFile(filePath tspath.RootedFilePath) (string, bool) {
  contents, ok := fs.FS.ReadFile(filePath)
  if !ok {
    return contents, ok
  }
  return ApplySourcePreambleToFile(string(filePath), contents, fs.preamble), true
}

// isSourcePreambleTarget reports whether the preamble should be injected into
// the file at filePath. Declaration files are excluded; all other TypeScript
// and JavaScript source extensions qualify.
func isSourcePreambleTarget(filePath string) bool {
  for _, suffix := range [...]string{".d.ts", ".d.mts", ".d.cts"} {
    if hasSuffixFold(filePath, suffix) {
      return false
    }
  }
  for _, suffix := range [...]string{".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"} {
    if hasSuffixFold(filePath, suffix) {
      return true
    }
  }
  return false
}

func hasSuffixFold(value string, suffix string) bool {
  return len(value) >= len(suffix) && strings.EqualFold(value[len(value)-len(suffix):], suffix)
}

// ApplySourcePreambleToFile uses a case-insensitive supported filename-suffix
// check, excluding .d.ts/.d.mts/.d.cts, to admit preamble insertion exactly as
// sourcePreambleFS does. This classifier does not inspect a file's physical kind
// or independently certify the compiler's source admission.
//
// @evidence contracts/common.md#principled-implementation The shared eligibility predicate makes direct insertion match the parsing filesystem wrapper.
// @evidence contracts/common.md#clear-and-simple-design One predicate delegates to the byte-preserving insertion operation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Compiler source extensions replace fixture filenames or parser mutation.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies declaration exclusion and wrapper correspondence following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Suffix checks inspect fixed extension strings without separator assumptions or filesystem operations.
// @evidence contracts/performance.md#efficient-algorithms Case-insensitive suffix checks compare trailing extension bytes in place without copying or lowercasing the full path; admitted input then incurs the source/preamble scan and output allocation of ApplySourcePreamble. Returned text bytes govern total work despite the fixed extension set.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work One source operation owns no repeated-work coordinator.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned string is caller-owned without a resident collection or resource.
func ApplySourcePreambleToFile(filePath string, text string, preamble string) string {
  if !isSourcePreambleTarget(filePath) {
    return text
  }
  return ApplySourcePreamble(text, preamble)
}

// ApplySourcePreamble inserts a generated preamble into supplied source text,
// preserving a represented UTF-8 BOM and hashbang as leading string prefixes.
// It does not write a file or reconstruct an on-disk encoding/BOM already
// removed by the caller's text decoder.
//
// @evidence contracts/common.md#principled-implementation BOM and hashbang positions remain lexical prefixes ahead of injected bytes.
// @evidence contracts/common.md#clear-and-simple-design Empty, BOM, and hashbang branches construct the resulting text directly.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Source markers replace hardcoded filenames or compiler-internal mutation.
// @evidence contracts/common.md#meaningful-documentation Native prose states supplied-text prefix preservation separately from disk encoding or output writes following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Source-byte insertion performs no native operation.
// @evidence contracts/performance.md#efficient-algorithms Fixed prefix checks and any hashbang newline scan precede one direct concatenation; scanned prefix and total source/preamble bytes govern work and output allocation, without parsing the source or an intermediate line array.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each requested source value has no shared-work ownership.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the returned string is retained by its caller.
func ApplySourcePreamble(text string, preamble string) string {
  if preamble == "" {
    return text
  }
  bom := ""
  rest := text
  if strings.HasPrefix(rest, "\ufeff") {
    bom = "\ufeff"
    rest = strings.TrimPrefix(rest, "\ufeff")
  }
  if strings.HasPrefix(rest, "#!") {
    end := strings.IndexByte(rest, '\n')
    if end < 0 {
      return bom + rest + "\n" + preamble
    }
    return bom + rest[:end+1] + preamble + rest[end+1:]
  }
  return bom + preamble + rest
}

// SourceFiles exposes the program's resident non-declaration source files.
// Imported implementation files from source-distributed dependencies can be
// present; consumers that need project-owned files must apply their own root
// predicate.
// First use outside a linked analysis callback can dispatch linked program
// hooks. The caller owns the list and borrows its resident AST references.
// A hook error is ignored. A nil or unloaded Program yields an empty slice.
//
// @evidence contracts/common.md#principled-implementation Resident dependency sources remain distinct from project-owned files.
// @evidence contracts/common.md#clear-and-simple-design One hook owner runs before one declaration-file filter.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Compiler files replace guessed directory exclusions or fabricated entries.
// @evidence contracts/common.md#meaningful-documentation Native prose explains declaration filtering and caller ownership following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This accessor filters resident AST flags without interpreting native paths or platform capabilities; any effects of initial plugin dispatch belong to the hooks rather than to an encoded filesystem policy in this filter.
// @evidence contracts/performance.md#efficient-algorithms After initial hook work, one pass copies the projected list or filters declarations from the resident files. Only the returned references need storage.
// @evidence contracts/performance.md#reuse-equivalent-work Serial calls share the hook result and projected trees. Each caller receives independent list storage.
// @evidence contracts/performance.md#bound-retention-and-release-resources The new slice transfers to its caller and retains borrowed mutable AST references while reachable. It owns no historical result cache or native handle; discarding the Program reference does not release trees still held by the caller, and this accessor supplies no file/AST-byte cap or explicit disposal operation.
func (p *Program) SourceFiles() []*ast.SourceFile {
  // Discarded on purpose; see SourceFile. `Diagnostics` carries the failure.
  _ = p.ApplyLinkedPlugins()
  if p != nil && p.projectedSources != nil {
    return slices.Clone(p.projectedSources)
  }
  return p.sourceFilesRaw()
}

// sourceFilesRaw returns the program's non-declaration source files without
// running ApplyLinkedPlugins. Used internally to avoid a re-entrant apply.
func (p *Program) sourceFilesRaw() []*ast.SourceFile {
  if p != nil && p.projectedSources != nil {
    return p.projectedSources
  }
  out := make([]*ast.SourceFile, 0)
  for file := range p.eachSourceFile {
    out = append(out, file)
  }
  return out
}

// eachSourceFile borrows the current trees without dispatching plugins.
// Before a hook runs, import and declaration preparation need the same order
// as SourceFiles but have no use for a private list (#3285).
func (p *Program) eachSourceFile(yield func(*ast.SourceFile) bool) {
  if p == nil {
    return
  }
  files := p.projectedSources
  projected := files != nil
  if !projected {
    if p.TSProgram == nil {
      return
    }
    files = p.TSProgram.SourceFiles()
  }
  for _, file := range files {
    if (projected || !file.IsDeclarationFile) && !yield(file) {
      return
    }
  }
}

// ApplyLinkedPlugins attempts registered linked ProgramPlugin hooks in order,
// stopping at the first missing registration or hook error. Serial calls in
// one generation share a result. The applied bit is set before hooks run.
// Reentrant calls return the current stored error, which can still be nil
// during dispatch. The bit and error provide no synchronization.
// A returned hook failure is latched for later calls: SourceFiles
// swallows the error by contract, so without the latch a lookup that happened
// to run first would consume the only report and let a later emit proceed over
// the half-applied program as if nothing failed.
// A generation that shared trees for read-only checks rejects mutating hooks.
// Calls from linked analysis hooks return without starting the apply pass.
// The checker resolves every import of the sources before the first hook runs,
// so a hook that rewrites a specifier leaves the same types with a check and
// without one (samchon/ttsc#2911).
//
// @evidence contracts/common.md#principled-implementation Completed dispatch success or failure is latched for later serial consumers of that Program; setting applied before callbacks prevents reentrant redispatch without pretending reentry waits for the final outcome.
// @evidence contracts/common.md#clear-and-simple-design One applied bit and stored error define the once-only transition. A separate analysis guard defers it until an apply consumer asks outside analysis.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Failure is neither retried through compensating mutations nor converted to later success.
// @evidence contracts/common.md#meaningful-documentation Native prose explains latching and lookup/emit consequences following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Hook scheduling performs no native path operation.
// @evidence contracts/performance.md#efficient-algorithms Nil, already-applied and analysis calls skip entry traversal. Dispatch scans entries until failure. Before a ProgramPlugin, import and declaration preparation borrow the source list. Import preparation records one spelling per literal and drops unchanged names after dispatch. Declaration preparation remembers files with re-exports. Hook work is unbounded.
// @evidence contracts/performance.md#reuse-equivalent-work Setting the bit before dispatch prevents reentrant or later repeated mutation.
// @evidence contracts/performance.md#bound-retention-and-release-resources The Program keeps the outcome and input ledger without a byte cap. Until Close it also holds the parsed spelling and range of each renamed import or module augmentation. Clients can retain errors or plugin contexts longer.
func (p *Program) ApplyLinkedPlugins() error {
  if p == nil {
    return nil
  }
  if p.pluginsApplied {
    return p.pluginsApplyErr
  }
  if p.linkedAnalysisActive {
    return nil
  }
  // Not latched: a refused pass changed nothing a report must name.
  if p.readOnly && p.plugins.hasProgramPlugins() {
    return errReadOnlyProgram
  }
  p.pluginsApplied = true
  if p.checkLinkedPluginsOnly && atomic.LoadUint32(&p.sharedSources) != 0 && p.sourceInputs == nil && p.plugins.hasProgramPlugins() {
    p.pluginsApplyErr = errors.New("ttsc driver: cannot apply linked plugins to a Program that lent or borrowed ASTs for read-only checks")
    return p.pluginsApplyErr
  }
  if p.sourceInputs != nil {
    p.pluginsApplyErr = p.projectSources()
  } else if !p.plugins.hasProgramPlugins() {
    p.pluginsApplyErr = p.plugins.apply(p)
  } else {
    finish := p.prepareLinkedHooks(true)
    defer p.keepChangedImports()
    p.recordQueries(func() { p.pluginsApplyErr = p.plugins.apply(p) })
    if p.pluginsApplyErr == nil {
      finish()
    }
  }
  return p.pluginsApplyErr
}

// CheckLinkedPlugins runs the linked plugins' analysis outcome for this
// generation, in order, stopping at the first missing registration or error.
// A CheckingProgramPlugin answers through CheckProgram and leaves the Program
// untouched; any other ProgramPlugin runs ApplyProgram, over sources whose
// imports the checker resolved before, as ApplyLinkedPlugins has them. Unlike
// ApplyLinkedPlugins nothing is latched, so a resident host can call it once
// per watch cycle. A source projection runs mutating checks on private trees
// to protect the compiler inputs and any unchanged trees it returned. A hook
// can use source accessors without starting the linked apply pass.
//
// @evidence contracts/common.md#principled-implementation Each plugin's declared analysis outcome is used, and a plugin that can only answer by mutation still runs its real hook.
// @evidence contracts/common.md#clear-and-simple-design One analysis guard serves both analysis-hook interfaces and keeps source access from dispatching the apply pass.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No hook is skipped: every ProgramPlugin answers through CheckProgram or ApplyProgram.
// @evidence contracts/common.md#meaningful-documentation Native prose states the dispatch, source-access behavior and conditions for later reuse.
// @evidence contracts/portability.md#os-neutral-implementation Private files use the Program's compiler host and rooted paths.
// @evidence contracts/performance.md#efficient-algorithms Only mutating checks resolve imports and record each literal's spelling. On a projected Program they also reparse the project's sources from loaded text.
// @evidence contracts/performance.md#reuse-equivalent-work Read-only checks and source projections preserve the compiler inputs. Private checks share the declaration files.
// @evidence contracts/performance.md#bound-retention-and-release-resources Hook contexts join the Program's ledger. An in-place pass keeps only changed module spellings. A private check releases its checker on return.
func (p *Program) CheckLinkedPlugins() error {
  if p == nil || p.linkedAnalysisActive {
    return nil
  }
  if p.plugins.hasMutatingCheckPlugins() {
    if p.readOnly {
      return errReadOnlyProgram
    }
    if p.sourceInputs != nil {
      // A diagnostic plugin beside a projection can also implement
      // ApplyProgram without CheckProgram. Its fallback needs private files.
      restore, err := p.enterPrivateGeneration()
      if err != nil {
        return err
      }
      defer restore()
    }
    p.prepareLinkedHooks(false)
    defer p.keepChangedImports()
    defer p.beginLinkedAnalysis()()
    var err error
    p.recordQueries(func() { err = p.plugins.check(p) })
    return err
  }
  defer p.beginLinkedAnalysis()()
  return p.plugins.check(p)
}

// beginLinkedAnalysis prevents source access from starting the apply pass.
// Callers enter only from outside analysis and defer the returned cleanup.
func (p *Program) beginLinkedAnalysis() func() {
  p.linkedAnalysisActive = true
  return func() { p.linkedAnalysisActive = false }
}

// HasMutatingLinkedCheckPlugins reports whether a linked ProgramPlugin lacks
// CheckProgram and therefore needs a mutating hook to answer a check.
//
// @evidence contracts/common.md#principled-implementation The plugins' own interfaces decide whether a check can leave the Program clean.
// @evidence contracts/common.md#clear-and-simple-design A guarded delegation preserves one classification owner.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Actual interfaces replace package-name classification.
// @evidence contracts/common.md#meaningful-documentation Native prose states the classification.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Registry inspection performs no native boundary operation.
// @evidence contracts/performance.md#efficient-algorithms One scan of linked entries until the first mutating match.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This predicate owns no shared-work coordinator.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No retained state or resource is created.
func (p *Program) HasMutatingLinkedCheckPlugins() bool {
  return p != nil && p.plugins.hasMutatingCheckPlugins()
}

// HasLinkedProgramPlugins reports whether the loaded project has an active
// ProgramPlugin. Those hooks mutate parsed ASTs in place and therefore require
// a fresh Program rather than Session's incremental source replacement.
//
// @evidence contracts/common.md#principled-implementation Registered mutation capability distinguishes fresh-program work from incremental checking.
// @evidence contracts/common.md#clear-and-simple-design A guarded delegation preserves one classification owner.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Actual interfaces replace package-name or test-case classification.
// @evidence contracts/common.md#meaningful-documentation Native prose explains the fresh-generation requirement following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Registry inspection performs no native boundary operation.
// @evidence contracts/performance.md#efficient-algorithms A nil Program short-circuits. Otherwise delegated classification scans linked entries with bounds/registration/interface checks until the first ProgramPlugin match; delegation does not remove the O(entry-count) worst-case scan. It allocates no output collection or AST traversal.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This predicate owns no shared-work coordinator.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No retained state or resource is created.
func (p *Program) HasLinkedProgramPlugins() bool {
  return p != nil && p.plugins.hasProgramPlugins()
}

// PluginHostInputs returns the union of native file paths reported by linked
// hooks while this Program was loaded or transformed. Each scope is copied
// separately; this is not an atomic snapshot across concurrently reporting hooks
// and it does not run a pending ProgramPlugin hook.
//
// @evidence contracts/common.md#principled-implementation Hook observations form a generation-wide union even when multiple hooks report one file.
// @evidence contracts/common.md#clear-and-simple-design The ledger owns union and ordering rather than a second dependency collection.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Recorded inputs replace guessed plugin files or weakened unknown observations.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies input scope and lifetime following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Already recorded paths are returned without new native resolution.
// @evidence contracts/performance.md#efficient-algorithms The ledger copies the scope list, unions each scope's recorded file set under its lock without copying unrelated hash/realpath maps, and sorts distinct paths. Cost scales with scope count, recorded paths, path hashing/comparison bytes and distinct-path sort work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This accessor has no independent shared-work coordinator.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The snapshot is caller-owned without another retained cache.
func (p *Program) PluginHostInputs() []string {
  if p == nil {
    return nil
  }
  return p.plugins.hostInputs()
}

// PluginHostInputHashes returns supplied content-hash or nil-absence reports
// that agree across every scope reporting the file. It does not independently
// authenticate when a plugin consumed that state or read the file here.
//
// @evidence contracts/common.md#principled-implementation Unknown and conflicting observations remain absent from reusable content proof.
// @evidence contracts/common.md#clear-and-simple-design One ledger projection retains one proof-merging owner.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Later filesystem reads cannot replace evaluation-time observations.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes consistent supplied hash/absence reports from the full declared input set and independent read authentication following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Observation exposure performs no native path resolution or filesystem access.
// @evidence contracts/performance.md#efficient-algorithms Each scope locks once to merge its file set and hash map directly into a combined sticky unknown/conflict table without copying realpath maps, then emits a copied result map. Scope entries, path hashing and compared hash text govern work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This accessor exposes proof without deciding reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Copied results create no additional resident collection.
func (p *Program) PluginHostInputHashes() map[string]*string {
  if p == nil {
    return nil
  }
  return p.plugins.hostInputHashes()
}

// PluginHostInputRealpaths returns consistent supplied physical-path or
// nil-absence reports across the scopes that reported each file. The accessor
// does not resolve symlinks/junctions or authenticate the supplied observation's
// timing; a syntactically accepted absolute spelling alone is not that proof.
//
// @evidence contracts/common.md#principled-implementation Exposed physical-path reports require consistent supplied values from every reporting scope; missing and conflicting reports remain unavailable.
// @evidence contracts/common.md#clear-and-simple-design The ledger owns identity merging without accessor path reinterpretation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts This accessor adds no lexical guess or later filesystem query to fill missing reported identity.
// @evidence contracts/common.md#meaningful-documentation Native prose separates supplied identity/absence agreement from independently authenticated symlink/junction observation following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The accessor exposes the ledger's existing native observations.
// @evidence contracts/performance.md#efficient-algorithms Each scope locks once to merge its file set and realpath map directly into a combined sticky unknown/conflict table without copying hash maps, then emits a copied result map. Scope entries and filename/realpath text hashing and comparison govern work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Identity exposure does not coordinate artifact work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No resource or independent cache is acquired.
func (p *Program) PluginHostInputRealpaths() map[string]*string {
  if p == nil {
    return nil
  }
  return p.plugins.hostInputRealpaths()
}

// PluginEnvironmentInputs returns every environment variable a linked hook
// read through PluginContext.Env while this Program was loaded or transformed,
// keyed by the name the hook passed, with the value the generation recorded
// for it. A nil value records that the variable was unset. The result is nil
// when no hook read one, so a plugin that reads no environment leaves every
// envelope unchanged. It does not run a pending ProgramPlugin hook.
//
// @evidence contracts/common.md#principled-implementation The ledger keeps the first value each name returned, so the reported value is the one every hook's output was computed from.
// @evidence contracts/common.md#clear-and-simple-design One generation ledger owns the reads; this accessor copies it beside the host-input accessors.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is read from the process environment here; an unrecorded variable is never added after the fact.
// @evidence contracts/common.md#meaningful-documentation Native prose defines keys, values, nil absence, the empty result and hook timing following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Recorded names and values are returned without native environment access or name normalization.
// @evidence contracts/performance.md#efficient-algorithms One lock and one copy of the recorded names and values; cost is linear in distinct names read.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This accessor exposes recorded inputs without deciding reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned copy is caller-owned and no additional state is retained.
func (p *Program) PluginEnvironmentInputs() map[string]*string {
  if p == nil {
    return nil
  }
  return p.plugins.environmentInputs()
}

// Env returns the value of the environment variable name, like os.LookupEnv,
// and records the read as an input of this Program's generation, exactly as
// PluginContext.Env does for a linked hook. It serves a host that owns its
// Program: an executable plugin host calls driver.LoadProgram itself and never
// receives a PluginContext, so without this read its only way to consult a
// variable was os.Getenv, which nothing records, and a persistent host then
// reused output compiled under another value (samchon/ttsc#1852).
//
// The recorded reads are the ones PluginEnvironmentInputs reports and
// WriteCheckObservationsJSON publishes, and they share the generation's
// ledger with linked hooks: the first read of a name fixes its value for every
// later read. ok is false for an unset variable, and that absence is recorded
// too. A name that cannot name a variable (empty, or containing '=' or NUL)
// reads as unset and is not recorded. A nil Program reads the process
// environment without recording it.
//
// @evidence contracts/common.md#principled-implementation The read site records the exact name and the value or absence it returned in the generation ledger the envelopes publish, so a host's output and its record cannot disagree.
// @evidence contracts/common.md#clear-and-simple-design One accessor delegates to the ledger PluginContext.Env uses; name validation precedes it and a nil Program falls back to os.LookupEnv.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No variable list or prefix rule stands in for the explicit read, and os.Getenv is not intercepted.
// @evidence contracts/common.md#meaningful-documentation Native prose states who needs this read, where the record goes, first-read fixing, absence, invalid names and the nil case following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation os.LookupEnv supplies native lookup; the ledger shares Windows case aliases while keeping the first spelling and keeps POSIX names distinct.
// @evidence contracts/performance.md#efficient-algorithms Name validation scans the name once; the ledger takes one lock and one map lookup, plus one os.LookupEnv on a first read.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Recording an input coordinates no completed or in-flight computation; consumers decide reuse from the record.
// @evidence contracts/performance.md#bound-retention-and-release-resources The ledger retains one name and value copy per distinct name for the Program's lifetime; repeated reads add nothing and no handle is acquired.
func (p *Program) Env(name string) (string, bool) {
  if name == "" || strings.ContainsAny(name, "=\x00") {
    return "", false
  }
  if p == nil {
    return os.LookupEnv(name)
  }
  return p.plugins.inputs.readEnvironment(name)
}

// PluginObservationsIncomplete reports whether any linked hook explicitly
// declared that its supported public API could not observe the input population
// for this generation. False means no such declaration, not completeness proof.
//
// This state does not replace individual hash or physical-path conflicts. Hosts
// may publish successful fresh output with this limitation but must not use it
// to admit an observed mutation or reusable narrow dependency population.
//
// @evidence contracts/common.md#principled-implementation The generation exposes the union of explicit per-hook unavailable-observation declarations, independently of individual content and physical identity proofs.
// @evidence contracts/common.md#clear-and-simple-design The hook ledger owns aggregation; the Program accessor only exposes its declared limitation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Neither absent declarations nor a successful fresh transform establish completeness, and the accessor does not remove actual conflict evidence.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs define the explicit signal, false-state meaning and fresh-output versus reuse distinction following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The accessor reads recorded hook state and performs no native path operation.
// @evidence contracts/performance.md#efficient-algorithms The ledger first copies the scope list, then reads each sticky flag under its mutex until a true value is found; work and temporary references grow with recorded scope count, which is not capped by this accessor.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This accessor reports a reuse limitation without owning artifact reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No resource or independent retained cache is created.
func (p *Program) PluginObservationsIncomplete() bool {
  return p != nil && p.plugins.inputs.hasIncompleteObservations()
}

// InvalidateLinkedDiagnostics discards a linked check's answer after its
// external inputs change. The caller must still update changed source files
// through the Session. The next full diagnostic query rechecks the rules.
//
// @evidence contracts/common.md#principled-implementation External inputs can change a linked answer independently of the compiler's AST generation.
// @evidence contracts/common.md#clear-and-simple-design This resets only the linked observation and leaves compiler invalidation with the Session.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A changed external input cannot inherit the previous rule result.
// @evidence contracts/common.md#meaningful-documentation The caller observes input changes and the next diagnostic query consumes them.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The caller resolves paths and supplies the invalidation.
// @evidence contracts/performance.md#efficient-algorithms The reset clears a slice and a flag without inspecting either result.
// @evidence contracts/performance.md#reuse-equivalent-work Compiler diagnostics remain reusable for the same compiler generation.
// @evidence contracts/performance.md#bound-retention-and-release-resources The Program releases its reference to the cached linked findings.
func (p *Program) InvalidateLinkedDiagnostics() {
  p.linkedDiagnostics = nil
  p.linkedWorkspaceChecks = linkedWorkspaceChecks{}
  p.linkedCheckInputProof = LinkedCheckInputProof{}
  p.plugins.inputs.clearDiagnosticScopes()
  p.linkedDiagnosticsCurrent = false
}

// IncrementalDiagnostics reports whether whole-Program Diagnostics carries
// upstream per-file semantic diagnostics from one generation to the next
// (#2011): the load asked for it, no linked ProgramPlugin was applied to the
// ASTs, and no check plugin would mutate them when checked, since such a
// Program never stays resident. An apply without a ProgramPlugin changes
// nothing, so a resident transform host whose plugins only add a source
// preamble keeps carrying them. Resident hosts report it in their telemetry.
//
// @evidence contracts/common.md#principled-implementation The answer is the exact condition Diagnostics uses to choose the upstream incremental wrapper, so telemetry cannot disagree with the diagnostic path.
// @evidence contracts/common.md#clear-and-simple-design One predicate serves both the diagnostic path and its reporting. Sharing trees with a separate live Program also requires protection against future writes.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An applied ProgramPlugin or AST-mutating check plugin withdraws reuse instead of trusting text versions over mutated ASTs, and spares a Program that never stays resident the wrapper's cost.
// @evidence contracts/common.md#meaningful-documentation Native prose states the condition, the apply without a ProgramPlugin, the issue and the consumer.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The predicate reads Program fields and performs no native operation.
// @evidence contracts/performance.md#efficient-algorithms Field reads and at most one scan of linked entries.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The predicate reports reuse eligibility and shares no work itself.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No state or resource is acquired.
func (p *Program) IncrementalDiagnostics() bool {
  return p != nil && p.incrementalDiagnostics && p.astsClean()
}

// ParsedFiles counts successful source loads since construction, including
// session updates. Subtract successive readings for one request. Disabled
// counting and whole-program reuse both start at zero.
//
// @evidence contracts/common.md#principled-implementation The host counts successful loads below both tree reuse layers.
// @evidence contracts/common.md#clear-and-simple-design One counter spans the successive hosts of this Program.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Shared trees never reach the counter.
// @evidence contracts/common.md#meaningful-documentation The caller takes a difference across an update.
// @evidenceExclude contracts/portability.md#os-neutral-implementation No native operation.
// @evidence contracts/performance.md#efficient-algorithms One atomic read replaces a source traversal.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Reading telemetry makes no reuse decision.
// @evidence contracts/performance.md#bound-retention-and-release-resources The counter holds no source references.
func (p *Program) ParsedFiles() int {
  if p.parses == nil {
    return 0
  }
  return int(p.parses.Load())
}

// CheckedFiles returns how many files the latest whole-Program Diagnostics call
// type-checked under IncrementalDiagnostics. It is zero when the call repeated
// its generation's answer, and when the Program is not on that path. Resident
// hosts report it in their telemetry, so a cycle that checked more than its
// edit affects is visible.
//
// @evidence contracts/common.md#principled-implementation The count comes from the resident diagnostic state that answered the call.
// @evidence contracts/common.md#clear-and-simple-design One accessor over a recorded value.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The value is never estimated from changed paths.
// @evidence contracts/common.md#meaningful-documentation Native prose states the zero cases and the consumer.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Reading a field performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant field read.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The accessor makes no reuse decision.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The accessor retains nothing.
func (p *Program) CheckedFiles() int {
  if p == nil {
    return 0
  }
  return p.checkedFiles
}

// reportedChanges accumulates what a host reported since the last linked check.
type reportedChanges struct {
  paths    []string
  seen     map[string]struct{}
  reported bool
  partial  bool
}

// ReportChanges tells the next linked check which paths changed on disk since
// the previous request. complete certifies that changed names all of them. The
// reports of several requests add up until a linked check runs. Preserve
// first-report order and every distinct spelling. An equal save can keep
// returning cached diagnostics without consuming this report (#3209).
//
// @evidence contracts/common.md#principled-implementation Only the host that watches the filesystem knows the change set, and one partial report makes the sum partial.
// @evidence contracts/common.md#clear-and-simple-design The slice records order. A second distinct name starts the lookup index.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is inferred from the changed source files.
// @evidence contracts/common.md#meaningful-documentation Native prose states the period, the certification and how reports add up.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Paths are passed on as the caller spelled them.
// @evidence contracts/performance.md#efficient-algorithms One pass over reported names uses equality for one pending path and indexed membership for several.
// @evidence contracts/performance.md#reuse-equivalent-work A linked check needs to inspect each spelling only once even if multiple requests reported it.
// @evidence contracts/performance.md#bound-retention-and-release-resources Storage follows distinct spellings. Running the linked checks releases the list and its index together.
func (p *Program) ReportChanges(changed []string, complete bool) {
  pending := &p.reportedChanges
  pending.reported = true
  pending.partial = pending.partial || !complete
  for _, path := range changed {
    if len(pending.paths) == 1 {
      if pending.paths[0] == path {
        continue
      }
      pending.seen = map[string]struct{}{pending.paths[0]: {}}
    }
    if pending.seen != nil {
      if _, duplicate := pending.seen[path]; duplicate {
        continue
      }
      pending.seen[path] = struct{}{}
    }
    pending.paths = append(pending.paths, path)
  }
}

// ReportedChanges returns the paths reported since the previous linked check,
// and whether they name every change. Without a report the answer is unknown.
//
// @evidence contracts/common.md#principled-implementation Completeness requires at least one report and no partial one.
// @evidence contracts/common.md#clear-and-simple-design One accessor over the recorded reports.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A missing report is unknown, never an empty change set.
// @evidence contracts/common.md#meaningful-documentation Native prose states the period and the unknown answer.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The accessor performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant field reads.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The consumer decides what its answers allow it to keep.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The result borrows the Program's slice until the linked check ends.
func (p *Program) ReportedChanges() (changed []string, complete bool) {
  return p.reportedChanges.paths, p.reportedChanges.reported && !p.reportedChanges.partial
}

// MovedDeclarations returns the files of this generation whose declaration
// output differs from base's, and whether the latest whole-Program Diagnostics
// call compared exactly these two generations. A linked check reads it to run
// its type-aware rules on the files an edit affects. The caller must not modify
// the result.
//
// @evidence contracts/common.md#principled-implementation The diagnostic stage compared the signatures; another path to the diagnostics or another base is reported as unknown.
// @evidence contracts/common.md#clear-and-simple-design The Program forwards one decision of the state it owns.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An unknown answer is never replaced by an empty set.
// @evidence contracts/common.md#meaningful-documentation Native prose states the pair of generations, the unknown answer, the consumer and the borrowed result.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Comparing generation identities performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant comparison over recorded state.
// @evidence contracts/performance.md#reuse-equivalent-work No declaration is emitted again for the linked check.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The diagnostic state owns the set and replaces it with the next comparison.
func (p *Program) MovedDeclarations(base weak.Pointer[shimcompiler.Program]) (map[tspath.PathKey]struct{}, bool) {
  if !p.IncrementalDiagnostics() {
    return nil, false
  }
  return p.incremental.MovedDeclarations(base)
}

// Diagnostics returns project diagnostics that must block compilation or
// runtime execution before any JavaScript is emitted or evaluated. They
// describe the sources as they were loaded, also after a linked hook or a
// callback edited the trees. Under
// IncrementalDiagnostics, files upstream proves unaffected since the previous
// generation keep that generation's semantic diagnostics (#2011). A generation
// asked again repeats its first answer: upstream skips the semantic stage when
// asked again after its checking found a global diagnostic.
// A linked analysis-only check can contribute diagnostics from that same
// generation without becoming a Program mutation hook.
//
// @evidence contracts/common.md#principled-implementation Full diagnostics include latched failures and explicitly linked read-only checks. Program mutation hooks stay outside the diagnostic query.
// @evidence contracts/common.md#clear-and-simple-design One method gathers the compiler's, the driver's and the linked checks' findings of a generation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The query neither fabricates success nor retries a plugin transform; native checker queries may populate their normal diagnostic state.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies the pre-execution boundary following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This entry selects resident compiler diagnostics without a native filename or filesystem policy of its own; any plugin-supplied error formatting remains that implementation's responsibility.
// @evidence contracts/performance.md#efficient-algorithms The native staged whole-program query can bind/check resident sources, followed by AST-position filtering, diagnostic sorting/deduplication and message/location conversion. Under IncrementalDiagnostics a new generation hashes file versions and checks only unhashed or affected files. Source/checker work, finding count and compared/rendered text govern cost. The first full answer after a hook edited the trees parses the project sources again.
// @evidence contracts/performance.md#reuse-equivalent-work Under IncrementalDiagnostics the upstream wrapper reuses per-file semantic diagnostics under its version, reference and signature proof. Linked diagnostics also require unchanged external rule inputs.
// @evidence contracts/performance.md#bound-retention-and-release-resources The compiler and linked answers expire on generation changes or Close. External input changes also release the linked answer. The incremental wrapper keeps its per-file state until the next answer or Close. Converted diagnostics transfer to the caller without a result-byte cap.
func (p *Program) Diagnostics() []Diagnostic {
  return p.DiagnosticsForFiles(nil)
}

// DiagnosticsForFiles checks the current source at each distinct file name.
// A projected tree selects its compiler source. Nil entries and names absent
// from this generation select nothing. A query can report project findings
// and inspect dependencies. A nil slice requests the full report including
// linked checks. An empty slice returns only recorded driver failures (#3503).
// An inability to isolate a check is a driver error (#3505, #3517). Edits of a
// linked hook or a callback change no answer of either scope (#3554).
//
// @evidence contracts/common.md#principled-implementation ResidentDiagnostics.Selected isolates each source's staged report from the full report and preserves the driver's semantic filter.
// @evidence contracts/common.md#clear-and-simple-design The two scopes share failure reporting, diagnostic ordering and source location conversion.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A selection cannot certify whole-program diagnostics or import resolution.
// @evidence contracts/common.md#meaningful-documentation The caller can distinguish nil, empty, missing and projected entries and a refused check.
// @evidence contracts/portability.md#os-neutral-implementation The compiler's file index applies its filesystem's case policy.
// @evidence contracts/performance.md#efficient-algorithms Selected files share a checker until a global error. Each independent program copies the file index and reuses parsed sources. The first check after an edit parses the project sources again unless an earlier report holds the answer. Both scopes sort the findings.
// @evidence contracts/performance.md#reuse-equivalent-work Each selected answer lasts until the generation changes. A clean full report answers every selection. Only a full query can populate that report or run linked checks.
// @evidence contracts/performance.md#bound-retention-and-release-resources Replacement and Close release the trees parsed again and this generation's selected reports, at most one per source with no byte cap. The caller can retain returned diagnostics.
func (p *Program) DiagnosticsForFiles(files []*ast.SourceFile) []Diagnostic {
  if p == nil || p.TSProgram == nil {
    return []Diagnostic{{Message: "driver: nil program"}}
  }
  // A linked ProgramPlugin that failed to apply is reported here, ahead of the
  // compiler's own findings, because every other consumer of this program is
  // then looking at a possibly partially transformed tree, not a successfully
  // completed plugin pass.
  //
  // `SourceFile`, `SourceFiles`, and the graph builder all run the apply and
  // discard its error — they have no channel of their own and are not the place
  // to grow one. The emit path checks it directly and fails the build, so this
  // is the read-only half of the same fact: graph consumers read the program
  // through this method, and without it they could describe that partial
  // tree while `ttsc build` on the same project reported the failure.
  //
  // The cached outcome is read, never forced. Calling `ApplyLinkedPlugins`
  // here would move WHEN the apply happens: diagnostics would then be computed
  // against the mutated tree, whose nodes carry positions that need not map
  // into the original source text, and the diagnostic writer walks that text to
  // render context. It panics on the mismatch.
  //
  // Reading the cached outcome does not repeat plugin execution and is enough
  // for these consumers: `SourceTexts` and `SourceFiles` run the apply, and both graph entry
  // points call them before asking for diagnostics. A caller that has not
  // applied yet has nothing to report, which is correct — the plugins have not
  // failed, they have not run.
  //
  // `driver: nil program` above is the precedent for a driver-level entry with
  // no file or code.
  var out []Diagnostic
  if p.mapperDependencyError != nil {
    out = append(out, Diagnostic{Severity: SeverityError, Message: "driver: content mapper dependencies: " + p.mapperDependencyError.Error()})
  }
  if p.pluginsApplied && p.pluginsApplyErr != nil {
    out = append(out, Diagnostic{
      Severity: SeverityError,
      Message:  "driver: linked plugins failed to apply: " + p.pluginsApplyErr.Error(),
    })
  }
  ctx := context.Background()
  var raw []*ast.Diagnostic
  var err error
  scope := "project"
  if files != nil {
    if len(files) == 0 {
      return out
    }
    scope = "selected"
    raw, err = p.selectedReport(files)
  } else {
    if p.wholeDiagnosticsOf == p.TSProgram {
      p.checkedFiles = 0
    }
    raw, err = p.wholeReport(ctx)
  }
  if err != nil {
    return append(out, Diagnostic{Severity: SeverityError, Message: "driver: " + scope + " diagnostics: " + err.Error()})
  }
  out = append(out, p.convertProgramDiagnostics(shimcompiler.SortAndDeduplicateDiagnostics(raw))...)
  if files == nil && !p.linkedAnalysisActive {
    if !p.linkedDiagnosticsCurrent {
      p.linkedDiagnostics = p.plugins.diagnostics(p)
      p.reportedChanges = reportedChanges{}
      p.linkedDiagnosticsCurrent = true
    }
    out = append(out, p.linkedDiagnostics...)
  }
  return out
}

// wholeReport returns the compiler's report of this generation and keeps it.
// Asking upstream again would skip the semantic stage once its checking found
// a global diagnostic; the generation's answer has not moved.
func (p *Program) wholeReport(ctx context.Context) ([]*ast.Diagnostic, error) {
  if p.wholeDiagnosticsOf == p.TSProgram {
    return p.wholeDiagnostics, nil
  }
  var raw []*ast.Diagnostic
  if p.IncrementalDiagnostics() {
    // An updated generation re-checks only what upstream marks affected and
    // the files whose stored diagnostics name a replaced file. Text versions
    // are what upstream compares, so ASTs a linked plugin mutated never reuse.
    p.incremental.Report = filterDiagnostics
    raw = p.incremental.Diagnostics(ctx, p.TSProgram)
    p.checkedFiles = p.incremental.Checked()
  } else {
    program, err := p.checkingProgram()
    if err != nil {
      return nil, err
    }
    raw = p.compilerDiagnostics(ctx, program)
  }
  if p.sourceInputs != nil {
    p.inputObserver.Merge(p.sourceInputs)
  }
  // Consumers sort a copy, so all of them may hold one slice.
  p.wholeDiagnostics, p.wholeDiagnosticsOf = raw, p.TSProgram
  // A Program that left the incremental path keeps no wrapper alive.
  if !p.IncrementalDiagnostics() {
    p.incremental = shimcompiler.ResidentDiagnostics{}
  }
  return raw, nil
}

// selectedReport returns the staged report of each file, isolated from the
// others. A clean whole report leaves nothing for a single file to find.
func (p *Program) selectedReport(files []*ast.SourceFile) ([]*ast.Diagnostic, error) {
  if p.wholeDiagnosticsOf == p.TSProgram && len(p.wholeDiagnostics) == 0 {
    return nil, nil
  }
  program, err := p.parsedProgram()
  if err != nil {
    return nil, err
  }
  if p.selectedDiagnostics == nil {
    p.selectedDiagnostics = make(map[*ast.SourceFile][]*ast.Diagnostic)
  }
  selection := shimcompiler.ResidentDiagnostics{Report: filterDiagnostics}
  return selection.Selected(program, files, p.selectedDiagnostics)
}

func (p *Program) compilerDiagnostics(ctx context.Context, program *shimcompiler.Program) []*ast.Diagnostic {
  semantics := reportedSemantics(program)
  return shimcompiler.GetDiagnosticsOfAnyProgram(
    ctx,
    program,
    nil,
    false,
    program.GetBindDiagnostics,
    func(ctx context.Context, file *ast.SourceFile) []*ast.Diagnostic {
      if program == p.TSProgram {
        p.markResolved()
        p.answered = weak.Make(program)
      }
      return semantics(ctx, file)
    },
  )
}

// checkingProgram returns the Program whose checkers answer for the sources
// as they were parsed.
//
// Declaration inference can raise a global even when emit reports no errors.
// Repeating the global stage would hide the file errors (#3517). Only inspect
// an already used checker, leaving the compiler's first stage order intact.
func (p *Program) checkingProgram() (*shimcompiler.Program, error) {
  program := p.TSProgram
  if p.transformed {
    if p.answered.Value() == program && len(p.globalDiagnostics()) == 0 {
      return program, nil
    }
    parsed, err := p.parsedProgram()
    if err != nil {
      return nil, err
    }
    if len(parsed.GetGlobalDiagnostics(context.Background())) != 0 {
      return p.incremental.IndependentProgram(parsed)
    }
    return parsed, nil
  }
  if p.usedForEmit.Value() == program || p.resolved.Value() == program || p.wholeDiagnosticsOf == program && p.IncrementalDiagnostics() {
    if len(p.globalDiagnostics()) != 0 {
      return p.incremental.IndependentProgram(program)
    }
  }
  return program, nil
}

// A pinned checker already owns every file. A pooled batch has to consult the
// compiler's aggregate instead.
func (p *Program) globalDiagnostics() []*ast.Diagnostic {
  if !p.pooled && p.Checker != nil {
    return p.Checker.GetGlobalDiagnostics()
  }
  return p.TSProgram.GetGlobalDiagnostics(context.Background())
}

// parsedProgram returns the sources of this generation as they were loaded.
// Once a hook or a callback edited the trees, their loaded texts are parsed
// again, once per generation. No disk change can enter (#3505).
func (p *Program) parsedProgram() (*shimcompiler.Program, error) {
  if !p.transformed {
    return p.TSProgram, nil
  }
  if p.parsed == nil {
    parsed, _, err := p.parseAgain(true)
    if err != nil {
      return nil, err
    }
    p.parsed = parsed
  }
  return p.parsed, nil
}

// recordQueries runs a hook or a callback and keeps the findings its own
// checker queries raise. noEmitOnError withholds the output for them.
func (p *Program) recordQueries(run func()) {
  options := p.TSProgram.Options()
  if p.Checker == nil || options.NoEmit.IsTrue() || !options.NoEmitOnError.IsTrue() {
    run()
    return
  }
  state := shimcompiler.ResidentDiagnostics{Report: filterDiagnostics}
  p.queried = append(p.queried, state.Queried(p.TSProgram, p.Checker, run)...)
}

// checkBeforeHooks takes the report that a guarded or checked emit needs while
// the trees are still the parsed ones. The loaded checker then also knows the
// uses a hook removes, and nothing has to be parsed again.
func (p *Program) checkBeforeHooks(checks bool) error {
  options := p.TSProgram.Options()
  if p.pluginsApplied || p.transformed || p.linkedAnalysisActive || p.readOnly || p.sourceInputs != nil || !p.plugins.hasProgramPlugins() ||
    !checks && (options.NoEmit.IsTrue() || !options.NoEmitOnError.IsTrue()) {
    return nil
  }
  _, err := p.wholeReport(context.Background())
  return err
}

// filterDiagnostics returns in without the findings this driver withholds: the
// unused type parameters of overload signatures (see
// isUnusedOverloadSignatureTypeParameterDiagnostic). It leaves in as it is. A
// withheld finding belongs in no report and stops no emit, so every conversion
// of compiler findings and every noEmitOnError gate asks here
// (samchon/ttsc#2462).
func filterDiagnostics(in []*ast.Diagnostic) []*ast.Diagnostic {
  if !slices.ContainsFunc(in, isUnusedOverloadSignatureTypeParameterDiagnostic) {
    return in
  }
  return slices.DeleteFunc(slices.Clone(in), isUnusedOverloadSignatureTypeParameterDiagnostic)
}

// isUnusedOverloadSignatureTypeParameterDiagnostic reports true when the
// diagnostic is TS6196 ("unused declaration") or TS6205 ("all type parameters
// are unused") about the type parameters an overload signature declares itself.
// An overload signature is a function, method, call or construct signature
// without a body that another declaration of the same symbol follows. tsgo
// checks every declaration of a symbol, where tsc checks only the last, so
// these are false positives. The last declaration, a callback type and an
// `infer` type inside a signature stay reported. So does an implementation or a
// class that a later namespace or interface merges with, although tsc is silent
// there too: its type parameter is unused.
func isUnusedOverloadSignatureTypeParameterDiagnostic(d *ast.Diagnostic) bool {
  if d == nil || d.File() == nil {
    return false
  }
  // TS6205 starts at the "<" of the owner's list, TS6196 inside the parameter.
  var owner *ast.Node
  switch d.Code() {
  case 6205:
    owner = ast.GetNodeAtPosition(d.File(), d.Pos(), false)
  case 6196:
    parameter := ast.GetNodeAtPosition(d.File(), d.Pos(), false)
    for parameter != nil && parameter.Kind != ast.KindTypeParameter {
      parameter = parameter.Parent
    }
    if parameter != nil {
      owner = parameter.Parent
    }
  }
  if owner == nil {
    return false
  }
  switch owner.Kind {
  case ast.KindFunctionDeclaration, ast.KindMethodDeclaration:
    if owner.Body() != nil {
      return false
    }
  case ast.KindMethodSignature, ast.KindCallSignature, ast.KindConstructSignature:
  default:
    return false
  }
  symbol := owner.Symbol()
  if symbol == nil {
    return false
  }
  declarations := ast.SymbolDeclarationsOf(symbol)
  return len(declarations) != 0 && declarations[len(declarations)-1] != owner
}

// convertDiagnostics translates shim-specific diagnostics into the plain
// Diagnostic struct with line/column populated from tsgo's ECMA line model
// (shimscanner.GetECMALineAndByteOffsetOfPosition).
//
// Diagnostics produced by a Program go through convertProgramDiagnostics
// instead, which undoes a source preamble's position shift first.
func convertDiagnostics(in []*ast.Diagnostic) []Diagnostic {
  out := make([]Diagnostic, 0, len(in))
  for _, d := range in {
    if d == nil {
      continue
    }
    out = append(out, convertDiagnostic(d))
  }
  return out
}

// convertDiagnostic translates one shim diagnostic, taking its file, line, and
// column from whatever source file the diagnostic is anchored to.
func convertDiagnostic(d *ast.Diagnostic) Diagnostic {
  diag := Diagnostic{Code: d.Code(), Message: d.String(), raw: d}
  if file := d.File(); file != nil {
    diag.File = string(file.FileName())
    if pos := d.Pos(); pos >= 0 {
      length := d.Len()
      diag.Start = &pos
      diag.Length = &length
      line, col := shimscanner.GetECMALineAndByteOffsetOfPosition(file, pos)
      diag.Line = line + 1
      diag.Column = col + 1
    }
  }
  return diag
}
