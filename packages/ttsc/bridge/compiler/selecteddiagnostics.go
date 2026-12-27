// gen_shims:hand-maintained

package compiler

import (
  "context"
  "errors"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/contentmapper"
)

// Selected checks each distinct current source named by files. Nil entries and
// unknown names select nothing. The caller sorts and deduplicates the combined
// findings. Only Report is shared with whole-program checks (#3505).
//
// A non-nil answers map must belong to this unchanged program and Report.
// It receives each completed answer, even if upstream then refuses to share
// the program with a new checker. In that case Selected returns an error.
//
// @evidence contracts/common.md#principled-implementation A fresh pool starts with the original files and resolutions. A global finding raised by checking ends its use before it can suppress another file's semantic stage.
// @evidence contracts/common.md#clear-and-simple-design Upstream owns the diagnostic stages. A caller can keep the results without retaining a second checker.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A failed attempt to reuse the loaded program cannot read a changed disk or fall back to the whole-program checker.
// @evidence contracts/common.md#meaningful-documentation The caller owns sorting, cache validity and the response to a refused query.
// @evidence contracts/portability.md#os-neutral-implementation GetSourceFile uses the program's own case policy and path index, including for projected trees.
// @evidence contracts/performance.md#efficient-algorithms Each distinct miss runs one staged query. Pool creation copies the file list and path index, shares bindings and resolutions and can check dependencies. A late global can require a new pool per miss.
// @evidence contracts/performance.md#reuse-equivalent-work The caller can reuse an answer across calls for the same generation and filter. Within a call each source is queried at most once.
// @evidence contracts/performance.md#bound-retention-and-release-resources The local pool and selection set expire on return. The optional map keeps one report per requested source, including empty answers. The caller owns its release.
func (s *ResidentDiagnostics) Selected(program *Program, files []*innerast.SourceFile, answers map[*innerast.SourceFile][]*innerast.Diagnostic) ([]*innerast.Diagnostic, error) {
  ctx := context.Background()
  seen := make(map[*innerast.SourceFile]struct{})
  var checking *Program
  checked := false
  var result []*innerast.Diagnostic
  for _, source := range files {
    if source == nil || source.FileName() == "" {
      continue
    }
    file := program.GetSourceFile(source.FileName())
    if file == nil {
      continue
    }
    if _, duplicate := seen[file]; duplicate {
      continue
    }
    seen[file] = struct{}{}
    if found, ok := answers[file]; ok {
      result = append(result, found...)
      continue
    }
    // Reaching semantics means the global stage was clear. Any globals
    // present now would stop this query before it checks its own file.
    if checking == nil || checked && len(checking.GetGlobalDiagnostics(ctx)) != 0 {
      var err error
      checking, err = s.IndependentProgram(program)
      if err != nil {
        return nil, err
      }
    }
    checked = false
    found := GetDiagnosticsOfAnyProgram(ctx, checking, []*innerast.SourceFile{file}, false, checking.GetBindDiagnostics, func(ctx context.Context, file *innerast.SourceFile) []*innerast.Diagnostic {
      checked = true
      diagnostics := checking.GetSemanticDiagnostics(ctx, file)
      if s.Report != nil {
        return s.Report(diagnostics)
      }
      return diagnostics
    })
    if answers != nil {
      answers[file] = found
    }
    result = append(result, found...)
  }
  return result, nil
}

// IndependentProgram shares program's files and resolutions with a fresh
// checker pool. Use it for a file query or emit whose global diagnostics
// must stay separate from the resident report (#3505, #3517). A failure
// to share the loaded files returns an error before any emission.
//
// @evidence contracts/common.md#principled-implementation Upstream ReuseProgram supplies independent checkers over the same file objects. A mapped source supplies its original supplemental files too.
// @evidence contracts/common.md#clear-and-simple-design Selected and the driver's file emitter need the same isolation without advancing the resident snapshot.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Refusal cannot trigger a new disk load or a fallback to the resident pool.
// @evidence contracts/common.md#meaningful-documentation The caller knows which state is shared and that the operation can fail.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Compiler path keys select loaded sources without any native filesystem access.
// @evidence contracts/performance.md#efficient-algorithms A successful replacement copies the file list and path index once. A refusal can require trying every source.
// @evidence contracts/performance.md#reuse-equivalent-work The compiler reuses parsed trees and resolutions. A previous checker could carry globals from another operation.
// @evidence contracts/performance.md#bound-retention-and-release-resources The returned program belongs to the caller. The resident state stores no reference to its pool.
func (*ResidentDiagnostics) IndependentProgram(program *Program) (*Program, error) {
  if fresh := withoutCheckers(program); fresh != nil {
    return fresh, nil
  }
  // Only mapped files may be available. The mapper already ran at load time.
  for _, file := range program.GetSourceFiles() {
    if file.ContentMapper() == "" || file.IsContentMapperSupplemental() {
      continue
    }
    host := selectedMapperHost{CompilerHost: program.Host(), file: file}
    if fresh, _, ok := program.ReuseProgram(file.PathKey(), host, nil, nil); ok {
      return fresh, nil
    }
  }
  if err := program.ModuleResolutionError(); err != nil {
    return nil, err
  }
  return nil, errors.New("compiler could not reuse the current files with independent checkers")
}

// ReuseProgram requests only the named canonical file and its outputs.
type selectedMapperHost struct {
  CompilerHost
  file *innerast.SourceFile
}

func (h selectedMapperHost) GetContentMappedSourceFiles(options innerast.SourceFileParseOptions, mapper *contentmapper.Mapper) (contentmapper.SourceFiles, error) {
  if options == h.file.ParseOptions() {
    return contentmapper.SourceFiles{Canonical: h.file, Supplemental: h.file.SupplementalSourceFiles()}, nil
  }
  return h.CompilerHost.GetContentMappedSourceFiles(options, mapper)
}
