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
  options.ParsedFiles = files.Cache()
  prog, diags, err := driver.LoadProgram(cwd, tsconfigPath, options)
  if prog.CanLend() {
    files.Keep(prog.TSProgram.SourceFiles())
  }
  return prog, diags, err
}

// Cache is the parse cache of the API, for an engine that builds its Program
// without the driver. It is nil for a nil *ParsedFiles, which shares nothing.
// Such an engine also calls Keep.
//
// @evidence contracts/common.md#principled-implementation The engine shares through the same cache as the driver, so one text is one tree in both.
// @evidence contracts/common.md#clear-and-simple-design The accessor hands out the cache; which Program may use it stays with the engine.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Without an API there is no cache, and none is made up.
// @evidence contracts/common.md#meaningful-documentation The comment states the reader, the nil answer and the call that belongs with it.
// @evidenceExclude contracts/performance.md#efficient-algorithms Cache reads one field.
// @evidence contracts/performance.md#reuse-equivalent-work An engine takes the files that any earlier request of the API parsed.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The cache holds files weakly; Keep owns the strong list.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Cache touches no path.
func (files *ParsedFiles) Cache() *shimcompiler.ParsedFileCache {
  if files == nil {
    return nil
  }
  return files.cache
}

// Keep holds the files of the last Program until the next call replaces them.
// Their trees must stay as they were parsed. A nil *ParsedFiles keeps nothing.
//
// @evidence contracts/common.md#principled-implementation The cache refers to files weakly, so one strong list decides what the next request still finds.
// @evidence contracts/common.md#clear-and-simple-design The driver's loads and an engine's own store their files through this one method.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The caller answers for unchanged trees; a changed one would be served as parsed text.
// @evidence contracts/common.md#meaningful-documentation The comment states the lifetime and the condition on the trees.
// @evidenceExclude contracts/performance.md#efficient-algorithms Keep assigns one slice.
// @evidence contracts/performance.md#reuse-equivalent-work Files that no Program holds any more survive between two requests.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each call releases the list before it, so one list is held.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Keep touches no path.
func (files *ParsedFiles) Keep(parsed []*ast.SourceFile) {
  if files == nil {
    return
  }
  files.mu.Lock()
  files.kept = parsed
  files.mu.Unlock()
}
