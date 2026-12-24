// gen_shims:hand-maintained

package compiler

import (
  "strings"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  innercore "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/diagnostics"
  "github.com/microsoft/TypeScript/tsc/internal/diagnosticwriter"
  "github.com/microsoft/TypeScript/tsc/internal/locale"
  "github.com/microsoft/TypeScript/tsc/internal/module"
  innervfs "github.com/microsoft/TypeScript/tsc/internal/vfs"
)

// UnresolvedLookups says where the compiler looks for what a Program could not
// resolve. It is the answer of `tsc --traceResolution`, without another Program.
//
// @evidence contracts/common.md#principled-implementation Both lists come from the compiler's own resolver, asked again for the imports the Program left without a file.
// @evidence contracts/common.md#clear-and-simple-design Two lists hold what a watch needs: the trace, and the files that are found by now.
// @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The record executes nothing.
// @evidence contracts/common.md#meaningful-documentation The prose names the command it stands for and each field states its content.
// @evidence contracts/portability.md#os-neutral-implementation Paths keep the spelling the compiler's trace gives them.
// @evidenceExclude contracts/performance.md#efficient-algorithms The record chooses no algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The record coordinates no reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns both lists.
type UnresolvedLookups struct {
  // Lines are the English lines `--traceResolution` prints for these imports,
  // and the errors about path references, `files` entries and project references
  // that name no file, which the compiler looks up without a trace.
  Lines []string `json:"lines"`

  // Files are the absolute paths that such an import resolves to by now. The
  // Program holds none of them.
  Files []string `json:"files"`
}

// UnresolvedLookupsOf resolves again, with upstream's tracing, every import and
// type reference program has no file for. One that ended at a JavaScript file
// outside program is among them, since its declarations are missing. disk is
// asked as it is now, so an import that resolves by now is seen.
//
// @evidence contracts/common.md#principled-implementation Upstream's resolver repeats its own lookups with the options and the containing files the Program used, so the lines are those of a traced compile (samchon/ttsc#2895).
// @evidence contracts/common.md#clear-and-simple-design The Program's recorded resolutions select the imports, one resolver traces them, and the Program's own diagnostics name the references that are looked up without a trace.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No lookup rule is written here; a consumer reads the same lines the command prints.
// @evidence contracts/common.md#meaningful-documentation The prose states which imports count and which state of the disk answers.
// @evidence contracts/portability.md#os-neutral-implementation The supplied filesystem decides existence, case and links.
// @evidence contracts/performance.md#efficient-algorithms One visit per recorded resolution, and one traced resolution per unresolved one. Nothing is parsed and no Program is made.
// @evidence contracts/performance.md#reuse-equivalent-work The held Program tells what is unresolved, which another compile would have to load it for.
// @evidence contracts/performance.md#bound-retention-and-release-resources The resolver and its caches end with the call.
func UnresolvedLookupsOf(program *Program, disk innervfs.FS) UnresolvedLookups {
  found := UnresolvedLookups{Lines: []string{}, Files: []string{}}
  var resolver *module.DefaultResolver
  for _, task := range ProgramResolutionTasks(program) {
    if task.TargetFile != "" || task.ResolvedFile != "" && !task.ResolvedFile.HasJSFileExtension() {
      continue
    }
    if resolver == nil {
      // Every task of one Program shares its options and its references.
      options := task.compilerOptions.Clone()
      options.TraceResolution = innercore.TSTrue
      resolver = module.NewResolver(module.ResolverOptions{
        Host:            resolutionHost{filesystem: task.projectReferences.filesystem(disk), currentDirectory: task.currentDirectory},
        CompilerOptions: options,
        ContentMappers:  task.contentMappers,
      })
    }
    var trace []module.DiagAndArgs
    var resolved string
    if task.Kind == ProgramResolutionKindTypeReference {
      resolution, steps := resolver.ResolveTypeReferenceDirective(task.Name, task.ContainingFile, task.Mode, task.redirectedReference)
      trace, resolved = steps, resolution.ResolvedFileName.AsString()
    } else {
      resolution, steps, _ := resolver.ResolveModuleName(task.Name, task.ContainingFile, task.Mode, task.redirectedReference)
      trace = steps
      if resolution != nil {
        resolved = resolution.ResolvedFileName.AsString()
      }
    }
    for _, step := range trace {
      found.Lines = append(found.Lines, step.Message.Localize(locale.Default, step.Args...))
    }
    // An import whose JavaScript file is gone finds nothing. The place it was
    // looked for in is among the lines.
    if resolved != "" && resolved != task.ResolvedFile.AsString() {
      found.Files = append(found.Files, resolved)
    }
  }
  missing := func(reported []*innerast.Diagnostic) {
    for _, diagnostic := range reported {
      if code := diagnostic.Code(); code != diagnostics.File_0_not_found.Code() && code != diagnostics.Could_not_resolve_the_path_0_with_the_extensions_Colon_1.Code() {
        continue
      }
      var line strings.Builder
      diagnosticwriter.WriteFormatDiagnostic(&line, diagnosticwriter.WrapASTDiagnostic(diagnostic), &diagnosticwriter.FormattingOptions{Locale: locale.Default, NewLine: "\n"})
      // The lines after the first explain why the file is wanted.
      first, _, _ := strings.Cut(line.String(), "\n")
      found.Lines = append(found.Lines, first)
    }
  }
  missing(program.GetConfigFileParsingDiagnostics())
  missing(program.GetProgramDiagnostics())
  // A check reports a file's own path references with the file.
  for _, file := range program.GetSourceFiles() {
    if len(file.ReferencedFiles) != 0 {
      missing(program.GetIncludeProcessorDiagnostics(file))
    }
  }
  return found
}
