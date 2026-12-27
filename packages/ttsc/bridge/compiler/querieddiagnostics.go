// gen_shims:hand-maintained

package compiler

import (
  "fmt"
  "reflect"
  "slices"
  "sync"
  "unsafe"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/checker"
  innercompiler "github.com/microsoft/TypeScript/tsc/internal/compiler"
)

// Queried runs query and returns the findings that its own questions left on
// checker, which belongs to program. A plugin can ask about a generated node,
// whose error no report of the authored sources contains (#3554). A finding
// that checker already held is not repeated.
//
// The compiler's rules for a report also apply here: skipped files, plain
// JavaScript and comment directives hide a finding, and so does Report. No
// file is checked, since query may have edited trees the binder never saw.
//
// @evidence contracts/common.md#principled-implementation The compiler's own collection is read before and after the query. Its own directive filters judge each new finding.
// @evidence contracts/common.md#clear-and-simple-design The caller decides which work counts as a query and keeps the answer.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The field's name and type are verified before the first read. A compiler with another layout stops there.
// @evidence contracts/common.md#meaningful-documentation The caller knows that the result excludes earlier findings and that no check runs.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The query uses loaded files and no native path.
// @evidence contracts/performance.md#efficient-algorithms Each call sorts and copies the held findings twice. Only new findings are compared and filtered.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A query has side effects on the checker and cannot be replaced by an earlier one.
// @evidence contracts/performance.md#bound-retention-and-release-resources Both copies expire on return except for the findings handed to the caller.
func (s *ResidentDiagnostics) Queried(program *Program, checker *checker.Checker, query func()) []*innerast.Diagnostic {
  held := checkerFindings(checker)
  query()
  // The collection only grows and repeats the pointer of an equal finding.
  found := checkerFindings(checker)
  if len(found) == len(held) {
    return nil
  }
  known := make(map[*innerast.Diagnostic]struct{}, len(held))
  for _, diagnostic := range held {
    known[diagnostic] = struct{}{}
  }
  found = slices.DeleteFunc(found, func(diagnostic *innerast.Diagnostic) bool {
    _, old := known[diagnostic]
    return old || !reportable(program, diagnostic)
  })
  if s.Report != nil {
    return s.Report(found)
  }
  return found
}

// reportable applies what upstream applies to a file's findings.
func reportable(program *Program, diagnostic *innerast.Diagnostic) bool {
  file := diagnostic.File()
  if file == nil {
    return true
  }
  if program.SkipTypeChecking(file, false) || innerast.IsPlainJSFile(file, program.Options().CheckJs) {
    return false
  }
  kept, _ := programDirectives(program, file, []*innerast.Diagnostic{diagnostic})
  return slices.Contains(mapperDirectives(file, kept), diagnostic)
}

// checkerFindings copies every finding checker holds.
func checkerFindings(checker *checker.Checker) []*innerast.Diagnostic {
  // This also completes the findings upstream had put off.
  checker.GetGlobalDiagnostics()
  return (*innerast.DiagnosticsCollection)(unsafe.Add(unsafe.Pointer(checker), checkerFindingsOffset())).GetDiagnostics()
}

// checkerFindingsOffset is the offset of the checker's unexported collection.
var checkerFindingsOffset = sync.OnceValue(func() uintptr {
  field, ok := reflect.TypeFor[checker.Checker]().FieldByName("diagnostics")
  if !ok || field.Type != reflect.TypeFor[innerast.DiagnosticsCollection]() {
    panic(fmt.Sprintf("ttsc: checker.Checker.diagnostics has type %v, which querieddiagnostics.go does not read", field.Type))
  }
  return field.Offset
})

//go:linkname programDirectives github.com/microsoft/TypeScript/tsc/internal/compiler.(*Program).getDiagnosticsWithPrecedingDirectives
func programDirectives(program *innercompiler.Program, file *innerast.SourceFile, diagnostics []*innerast.Diagnostic) ([]*innerast.Diagnostic, map[int]innerast.CommentDirective)

//go:linkname mapperDirectives github.com/microsoft/TypeScript/tsc/internal/compiler.applyContentMapperDiagnosticDirectives
func mapperDirectives(file *innerast.SourceFile, diagnostics []*innerast.Diagnostic) []*innerast.Diagnostic
