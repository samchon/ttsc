package host

import (
  "sync"

  "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// ParsedFiles shares parsed files among the Programs that the requests of one
// API load.
//
// Each request loads a Program of its own, because the virtual filesystem may
// have changed, but most of its files are the default library and package
// declarations that did not (samchon/ttsc#2806). The compiler's cache refers
// to files weakly, so the files of the last loaded Program are kept here until
// the next one takes them.
//
// A nil *ParsedFiles shares nothing. A plugin outside an API has none.
//
// @evidence contracts/common.md#principled-implementation The driver's shared parse cache decides equality by parse options and current text; this type adds only the strong reference that a host without a resident Program lacks.
// @evidence contracts/common.md#clear-and-simple-design One value per API holds the cache and the last file list, and one method loads a Program over both.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every shared file is proven by its current text, not by a request name or an edit report.
// @evidence contracts/common.md#meaningful-documentation The paragraphs state why files outlive a request and what a nil value means.
// @evidence contracts/performance.md#efficient-algorithms A load parses the files whose text or options changed and compares the text of the others.
// @evidence contracts/performance.md#reuse-equivalent-work Every endpoint and plugin of one API takes the files that an earlier request parsed.
// @evidence contracts/performance.md#bound-retention-and-release-resources The files of one Program are kept and replaced by those of the next; checkers and Programs are not.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type holds in-memory trees; the driver reads the filesystem.
type ParsedFiles struct {
  cache *shimcompiler.ParsedFileCache

  mu   sync.Mutex
  kept []*ast.SourceFile
}

func newParsedFiles() *ParsedFiles {
  return &ParsedFiles{cache: shimcompiler.NewParsedFileCache()}
}

// LoadProgram is driver.LoadProgram over the shared files. The caller closes
// the Program, and must not change its trees in place.
//
// @evidence contracts/common.md#principled-implementation The driver decides which load may take and offer shared trees, and CanLend applies the same rule to what is kept.
// @evidence contracts/common.md#clear-and-simple-design The signature is the driver's own, so an endpoint changes only the receiver of its call.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A failed load keeps the earlier files and returns the driver's own error.
// @evidence contracts/common.md#meaningful-documentation The comment states who closes the Program and what a caller must not do.
// @evidence contracts/performance.md#efficient-algorithms It adds one assignment to the driver's load.
// @evidence contracts/performance.md#reuse-equivalent-work The load takes each unchanged file of the Program loaded before it.
// @evidence contracts/performance.md#bound-retention-and-release-resources The new file list replaces the kept one, so at most one list outlives its Program.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The driver resolves the project path and owns filesystem access.
func (files *ParsedFiles) LoadProgram(cwd, tsconfigPath string, options driver.LoadProgramOptions) (*driver.Program, []driver.Diagnostic, error) {
  if files == nil {
    return driver.LoadProgram(cwd, tsconfigPath, options)
  }
  options.ParsedFiles = files.cache
  prog, diags, err := driver.LoadProgram(cwd, tsconfigPath, options)
  if prog.CanLend() {
    files.mu.Lock()
    files.kept = prog.TSProgram.SourceFiles()
    files.mu.Unlock()
  }
  return prog, diags, err
}
