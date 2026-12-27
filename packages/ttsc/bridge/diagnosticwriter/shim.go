// Package diagnosticwriter re-exports the subset of typescript-go's
// internal/diagnosticwriter surface that the ttsc driver uses. It provides
// FormatASTDiagnosticsWithColorAndContext for rendering pure tsgo diagnostics
// and delegates the mixed lint+tsgo rendering path to the adjacent lint.go.
package diagnosticwriter

import (
  "io"

  "github.com/microsoft/TypeScript/tsc/internal/ast"
  inner "github.com/microsoft/TypeScript/tsc/internal/diagnosticwriter"
  "github.com/microsoft/TypeScript/tsc/internal/locale"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// Diagnostic is a diagnostic accepted by the compiler's contextual formatter.
// Its file and related diagnostics still belong to the supplied source graph.
//
// @evidence contracts/common.md#principled-implementation The alias retains upstream's formatter contract.
// @evidence contracts/common.md#clear-and-simple-design Compiler and lint adapters share this interface.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No locally reconstructed message type is required.
// @evidence contracts/common.md#meaningful-documentation The prose states which objects remain borrowed.
// @evidenceExclude contracts/performance.md#efficient-algorithms An interface alias performs no formatting.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The alias creates no observations.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type alias itself retains no files.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This operation uses only compiler objects in memory.
type Diagnostic = inner.Diagnostic

// FormattingOptions selects the locale, path comparison, display directory
// and line ending used for one rendering.
//
// @evidence contracts/common.md#principled-implementation The alias exposes exactly the settings read by the compiler.
// @evidence contracts/common.md#clear-and-simple-design Both rendering steps take the same record.
// @evidence contracts/common.md#prohibited-implementation-shortcuts There is no parallel formatting configuration.
// @evidence contracts/common.md#meaningful-documentation All four inputs are identified.
// @evidenceExclude contracts/performance.md#efficient-algorithms Aliasing the record performs no formatting.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The alias prepares no values.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type itself owns no state.
// @evidence contracts/portability.md#os-neutral-implementation The options carry upstream path comparison and a rooted base.
type FormattingOptions = inner.FormattingOptions

// NewFormattingOptions returns the defaults used by both combined renderers.
// An empty or relative base leaves paths absolute. The caller may adjust the
// options before passing them to the formatter and the summary writer.
//
// @evidence contracts/common.md#principled-implementation One constructor supplies the existing locale, line ending and path policy.
// @evidence contracts/common.md#clear-and-simple-design Both renderers share the same defaults.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Invalid bases use the established displayDirectory behavior.
// @evidence contracts/common.md#meaningful-documentation The summary covers fallback and caller customization.
// @evidence contracts/performance.md#efficient-algorithms The supplied directory is converted once.
// @evidence contracts/performance.md#reuse-equivalent-work The returned record can serve the diagnostic body and summary.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each caller receives independent mutable settings.
// @evidence contracts/portability.md#os-neutral-implementation The compiler's rooted path conversion accepts the display base without reading the disk.
func NewFormattingOptions(currentDirectory string) *FormattingOptions {
  return &FormattingOptions{
    Locale:           locale.Default,
    CaseSensitivity:  tspath.CaseSensitive,
    CurrentDirectory: displayDirectory(currentDirectory),
    NewLine:          "\n",
  }
}

// FromASTDiagnostics adapts non-nil compiler diagnostics in input order.
// The returned adapters borrow the original diagnostics and their files.
//
// @evidence contracts/common.md#principled-implementation The upstream adapter retains original locations and message chains.
// @evidence contracts/common.md#clear-and-simple-design One operation adapts the complete slice.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The bridge never reconstructs compiler messages.
// @evidence contracts/common.md#meaningful-documentation The summary documents order and borrowing.
// @evidence contracts/performance.md#efficient-algorithms Upstream allocates a result slot and adapter per diagnostic.
// @evidence contracts/performance.md#reuse-equivalent-work The same adapters serve the body and summary.
// @evidence contracts/performance.md#bound-retention-and-release-resources Callers release the adapters when finished with their underlying files.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This operation uses only compiler objects in memory.
func FromASTDiagnostics(diagnostics []*ast.Diagnostic) []Diagnostic {
  return inner.FromASTDiagnostics(diagnostics)
}

// FormatDiagnosticsWithColorAndContext writes the supplied diagnostics in
// order without a summary. Supply a usable writer and non-nil options. The
// compiler ignores write errors and leaves the writer open.
//
// @evidence contracts/common.md#principled-implementation The compiler renders its own locations and related diagnostics.
// @evidence contracts/common.md#clear-and-simple-design A separate summary operation allows one summary across groups.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The actual caller-supplied writer receives the formatted output.
// @evidence contracts/common.md#meaningful-documentation The comment explains writer lifetime, error handling and summary behavior.
// @evidence contracts/performance.md#efficient-algorithms The compiler visits the messages and their context without an intermediate output buffer in the bridge.
// @evidence contracts/performance.md#reuse-equivalent-work The formatter accepts the caller's already adapted diagnostics.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge owns neither the source graph nor the output writer.
// @evidence contracts/portability.md#os-neutral-implementation The supplied formatting options control path display and line endings.
func FormatDiagnosticsWithColorAndContext(output io.Writer, diagnostics []Diagnostic, options *FormattingOptions) {
  inner.FormatDiagnosticsWithColorAndContext(output, diagnostics, options)
}

// WriteErrorSummaryText appends only the compiler's error summary. Warnings
// alone produce no summary. Supply a usable writer and non-nil options. Write
// errors are ignored and the writer remains open.
//
// @evidence contracts/common.md#principled-implementation Upstream counts errors and groups locations by file.
// @evidence contracts/common.md#clear-and-simple-design A caller can summarize several groups together.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The bridge delegates severity and grouping to the compiler.
// @evidence contracts/common.md#meaningful-documentation The comment states the warning-only result and writer contract.
// @evidence contracts/performance.md#efficient-algorithms The compiler scans diagnostics and orders the files with errors.
// @evidence contracts/performance.md#reuse-equivalent-work The same diagnostic adapters and options can be supplied to both rendering steps.
// @evidence contracts/performance.md#bound-retention-and-release-resources The compiler's grouping is local to the call and the writer stays with its owner.
// @evidence contracts/portability.md#os-neutral-implementation The summary uses the same display base and path comparison as the body.
func WriteErrorSummaryText(output io.Writer, diagnostics []Diagnostic, options *FormattingOptions) {
  inner.WriteErrorSummaryText(output, diagnostics, options)
}

// FormatASTDiagnosticsWithColorAndContext writes TypeScript-style pretty
// diagnostics using the same internal formatter as typescript-go.
// diagnostics must contain non-nil compiler diagnostics; output and source
// files retain their caller-owned lifetimes.
// The writer must be usable, and locations/message chains must satisfy the
// formatter's compiler-data premises. Upstream ignores individual write errors;
// this void operation neither reports successful delivery nor closes the writer.
//
// @evidence contracts/common.md#principled-implementation Upstream AST adapters implement the formatter's Diagnostic interface, and the same rendering/summary operations receive them with the caller's current directory and default locale.
// @evidence contracts/common.md#clear-and-simple-design One pure-AST rendering entry composes adaptation, contextual formatting and summary emission; mixed lint rendering stays in its separate adjacent entry.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The supplied output writer receives real compiler messages; no global stream replacement or source-pattern diagnostic approximation is involved.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies upstream formatting, non-nil input requirements and caller-owned writer/source lifetime before these tags.
// @evidence contracts/performance.md#bound-retention-and-release-resources Adapted diagnostic and related/message-chain arrays, snippet strings and summary grouping/sorting state are invocation-local, borrowing caller diagnostic/source graphs. Supplied writer storage and any source-position caches remain with their owners; output can remain retained by that writer after return. This adapter neither closes it nor imposes a fixed byte/population cap, and local state becoming unreachable does not promise immediate reclamation.
// @evidence contracts/performance.md#efficient-algorithms Adapt the input once, render diagnostics in supplied order, then build the error summary. Actual work includes nested messages/related data, path text, source-position lookup and snippet bytes, plus a second diagnostic scan and filename grouping/sort for the summary. Writer operations contribute their own cost; one formatter call does not make the whole operation a single linear pass over diagnostic count.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This call-local renderer coordinates no completed/in-flight formatted-result cache. Upstream and source owners manage reusable message/localization or source-position state, while the caller owns whether emitted output can be reused for equivalent diagnostics and context.
// @evidence contracts/portability.md#os-neutral-implementation The path comparison options carry the supplied current directory and a fixed case-sensitive policy because the writer only renders display paths and compares no filesystem identities.
func FormatASTDiagnosticsWithColorAndContext(output io.Writer, diagnostics []*ast.Diagnostic, currentDirectory string) {
  if len(diagnostics) == 0 {
    return
  }
  formatted := FromASTDiagnostics(diagnostics)
  options := NewFormattingOptions(currentDirectory)
  FormatDiagnosticsWithColorAndContext(output, formatted, options)
  WriteErrorSummaryText(output, formatted, options)
}

// displayDirectory is the rooted base the formatter renders file names
// relative to. An absent or relative currentDirectory has no rooted spelling,
// so it yields the empty base and the formatter prints absolute file names.
func displayDirectory(currentDirectory string) tspath.RootedDirectoryPath {
  path, ok := tspath.TryRootedPathFromAbsolute(currentDirectory)
  if !ok {
    return ""
  }
  return tspath.RootedDirectoryPathFromPath(path)
}
