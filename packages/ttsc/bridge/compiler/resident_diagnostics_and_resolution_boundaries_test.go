package compiler

import (
  "testing"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/collections"
  "github.com/microsoft/TypeScript/tsc/internal/diagnostics"
  "github.com/microsoft/TypeScript/tsc/internal/module"
  "github.com/microsoft/TypeScript/tsc/internal/symlinks"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs"
)

type stubResolutionVFS struct {
  vfs.FS
  realpaths map[tspath.RootedPath]tspath.RootedPath
}

func (s stubResolutionVFS) CaseSensitivity() tspath.CaseSensitivity {
  return tspath.CaseSensitive
}

func (s stubResolutionVFS) FileExists(tspath.RootedFilePath) bool {
  return false
}

func (s stubResolutionVFS) DirectoryExists(p tspath.RootedDirectoryPath) bool {
  _, ok := s.realpaths[p.AsPath()]
  return ok
}

func (s stubResolutionVFS) Realpath(p tspath.RootedPath) tspath.RootedPath {
  if real, ok := s.realpaths[p]; ok {
    return real
  }
  return p
}

// TestResidentDiagnosticsAndResolutionBoundaries verifies boundary guards in
// modeAdviceMatches, ReplayAutomaticTypeDirectiveDiscovery,
// programResolutionResult comparisons and projectReferenceResolutionFS symlink
// and declaration-directory lookups.
//
//  1. Call modeAdviceMatches with a file-less mode-mismatch diagnostic and
//     assert it returns false.
//  2. Exercise programResolutionResult.fileName and matches across nil and
//     non-nil type-reference directive results, and verify nil-safe
//     ReplayAutomaticTypeDirectiveDiscovery.
//  3. Exercise projectReferenceResolutionFS.DirectoryExists and Realpath with
//     symlinked node_modules directories and declaration-output directories.
//
// @evidence contracts/testing.md#behavioral-verification Exercises modeAdviceMatches, ReplayAutomaticTypeDirectiveDiscovery, programResolutionResult and projectReferenceResolutionFS directly with in-memory compiler objects and a stub VFS.
// @evidence contracts/testing.md#independent-expectations File-less mode advice cannot match a file's mode details, nil discovery is a no-op, directive equality compares all fields and virtual declaration directories behind symlinked node_modules resolve through knownSymlinks.
// @evidence contracts/testing.md#distinguishing-cases Covers nil-file advice rejection, nil vs non-nil directive results, cached symlinked node_modules directories, virtual declaration directories and known symlink file Realpath lookups.
// @evidence contracts/testing.md#execution-ownership Pure in-memory Go unit test owned by bridge/compiler with no filesystem I/O or external processes.
func TestResidentDiagnosticsAndResolutionBoundaries(t *testing.T) {
  noFileAdvice := innerast.NewCompilerDiagnostic(
    diagnostics.To_convert_this_file_to_an_ECMAScript_module_add_the_field_type_Colon_module_to_0,
    "package.json",
  )
  if modeAdviceMatches(nil, noFileAdvice) {
    t.Error("modeAdviceMatches(file-less advice) = true, want false")
  }

  ReplayAutomaticTypeDirectiveDiscovery(nil, nil)

  dirPath := tspath.RootedFilePathFromAbsolute("/proj/node_modules/@types/pkg/index.d.ts")
  dirRes := typeReferenceResolutionResult(&module.ResolvedTypeReferenceDirective{
    Primary:          true,
    ResolvedFileName: dirPath,
  })
  if got := dirRes.fileName(); got != dirPath {
    t.Errorf("directive fileName = %q, want %q", got, dirPath)
  }
  if got := (programResolutionResult{}).fileName(); got != "" {
    t.Errorf("empty fileName = %q, want empty", got)
  }
  if dirRes.matches(programResolutionResult{}) {
    t.Error("non-nil directive matched empty result")
  }
  if !dirRes.matches(typeReferenceResolutionResult(&module.ResolvedTypeReferenceDirective{
    Primary:          true,
    ResolvedFileName: dirPath,
  })) {
    t.Error("identical directive results did not match")
  }

  nmLink := tspath.RootedDirectoryPathFromAbsolute("/proj/node_modules/pkg")
  realTarget := tspath.RootedDirectoryPathFromAbsolute("/store/pkg")
  dtsDir := tspath.RootedDirectoryPathFromAbsolute("/store/pkg/dist")
  dtsDirs := collections.Set[tspath.PathKey]{}
  dtsDirs.Add(tspath.CaseSensitive.PathKey(dtsDir.AsPath()))

  prFS := &projectReferenceResolutionFS{
    filesystem: stubResolutionVFS{
      realpaths: map[tspath.RootedPath]tspath.RootedPath{
        nmLink.AsPath(): realTarget.AsPath(),
      },
    },
    dtsDirectories: dtsDirs,
    knownSymlinks:  symlinks.KnownSymlinks{},
  }
  if !prFS.DirectoryExists(nmLink) {
    t.Error("DirectoryExists(symlinked node_modules/pkg) = false, want true")
  }
  // Repeat call hits already-cached directory symlink path.
  prFS.handleDirectoryCouldBeSymlink(nmLink)

  virtualDtsSub := tspath.RootedDirectoryPathFromAbsolute("/proj/node_modules/pkg/dist")
  if !prFS.DirectoryExists(virtualDtsSub) {
    t.Error("DirectoryExists(virtual declaration dir through symlink) = false, want true")
  }

  mappedFile := tspath.RootedFilePathFromAbsolute("/proj/node_modules/pkg/dist/index.d.ts")
  realFile := tspath.RootedFilePathFromAbsolute("/store/pkg/dist/index.d.ts")
  prFS.knownSymlinks.SetFile(mappedFile, tspath.CaseSensitive.PathKey(mappedFile.AsPath()), realFile)
  if got := prFS.Realpath(mappedFile.AsPath()); got != realFile.AsPath() {
    t.Errorf("Realpath(known symlink file) = %q, want %q", got, realFile.AsPath())
  }
}
