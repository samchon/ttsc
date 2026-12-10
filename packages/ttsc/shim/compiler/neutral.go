package compiler

import (
  "os"
  "slices"
  "sync"
  "sync/atomic"
  "weak"

  innerast "github.com/microsoft/typescript-go/internal/ast"
  innercompiler "github.com/microsoft/typescript-go/internal/compiler"
  innercore "github.com/microsoft/typescript-go/internal/core"
  innermodule "github.com/microsoft/typescript-go/internal/module"
  inneroutputpaths "github.com/microsoft/typescript-go/internal/outputpaths"
  innertsoptions "github.com/microsoft/typescript-go/internal/tsoptions"
  innertspath "github.com/microsoft/typescript-go/internal/tspath"
  innervfs "github.com/microsoft/typescript-go/internal/vfs"
)

// Version-neutral compiler operations.
//
// The TypeScript 7.0 and 7.1 compilers construct hosts, update Programs and
// report path identity through different signatures. Code that must compile on
// both compiler targets calls these functions, which the 7.1 bridge declares
// with identical signatures. Here each makes the 7.0 call ttsc's own 7.0 code
// made for the same purpose.

// NewHost returns a compiler host over fs that finds the bundled library files
// at defaultLibraryPath. TypeScript 7.0 hosts carry currentDirectory as the
// Program's working directory; TypeScript 7.1 takes it from the parsed config.
//
// @evidence contracts/common.md#principled-implementation Calls NewCompilerHost with the directory, filesystem and library path and no config cache or trace, the host ttsc's driver built on 7.0.
// @evidence contracts/common.md#clear-and-simple-design One constructor call keeps the target difference inside the shim.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No host behavior is reimplemented here.
// @evidence contracts/common.md#meaningful-documentation Native prose states each target's use of currentDirectory.
// @evidence contracts/portability.md#os-neutral-implementation The supplied FS owns every native operation the host later makes; construction performs none.
// @evidenceExclude contracts/performance.md#efficient-algorithms Construction assigns fields and chooses no algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call returns a fresh host; callers share one by holding it.
// @evidence contracts/performance.md#bound-retention-and-release-resources The host retains fs and the two strings for the caller's lifetime and owns no handle.
func NewHost(currentDirectory string, fs innervfs.FS, defaultLibraryPath string) innercompiler.CompilerHost {
  return innercompiler.NewCompilerHost(currentDirectory, fs, defaultLibraryPath, nil, nil)
}

// ProjectHosts builds the compiler hosts of the Programs one parsed project
// produces and owns what those hosts share. On TypeScript 7.1 that is the
// project's content mappers. TypeScript 7.0 has none, so here every host is a
// plain host and Close releases nothing.
//
// @evidence contracts/common.md#principled-implementation 7.0 has no content mappers, so the type carries no state and its hosts are NewHost's.
// @evidence contracts/common.md#clear-and-simple-design An empty type gives 7.0 callers the same host construction and release calls as 7.1.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No content-mapper behavior is emulated on a compiler that has none.
// @evidence contracts/common.md#meaningful-documentation Native prose states the 7.1 meaning and the 7.0 difference.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type stores nothing.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work There is no shared state to reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type retains nothing.
type ProjectHosts struct{}

// NewProjectHosts returns the hosts of Programs built from config. TypeScript
// 7.0 has no content mappers, so the result is always nil.
//
// @evidence contracts/common.md#principled-implementation Returns nil, the value whose hosts are plain NewHost hosts.
// @evidence contracts/common.md#clear-and-simple-design One return keeps the target difference inside the shim.
// @evidence contracts/common.md#prohibited-implementation-shortcuts config is not inspected for options 7.0 does not define.
// @evidence contracts/common.md#meaningful-documentation Native prose states the constant result.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The function performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The function returns a constant.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The function coordinates no shared work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
func NewProjectHosts(config *innertsoptions.ParsedCommandLine) *ProjectHosts {
  return nil
}

// Dependencies returns no mapper inputs on TypeScript 7.0.
//
// @evidence contracts/common.md#principled-implementation TypeScript 7.0 has no mapper project, so there are no mapper dependency declarations.
// @evidence contracts/common.md#clear-and-simple-design The method keeps the version-neutral ownership interface.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No mapper behavior is emulated on 7.0.
// @evidence contracts/common.md#meaningful-documentation Native prose states the empty result and compiler target.
// @evidenceExclude contracts/portability.md#os-neutral-implementation No native operation is performed.
// @evidenceExclude contracts/performance.md#efficient-algorithms The method returns constants.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work There is no work to share.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No resource is acquired or retained.
func (h *ProjectHosts) Dependencies() ([]string, error) {
  return nil, nil
}

// Host returns NewHost's compiler host over fs.
//
// @evidence contracts/common.md#principled-implementation Delegates to NewHost, the only 7.0 host.
// @evidence contracts/common.md#clear-and-simple-design The method exists so 7.0 and 7.1 callers make the same call.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No host behavior is reimplemented here.
// @evidence contracts/common.md#meaningful-documentation Native prose names the delegate.
// @evidence contracts/portability.md#os-neutral-implementation The supplied FS owns every native operation the host later makes.
// @evidenceExclude contracts/performance.md#efficient-algorithms Construction assigns fields.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call returns a fresh host.
// @evidence contracts/performance.md#bound-retention-and-release-resources The host retains fs and the two strings for the caller's lifetime and owns no handle.
func (h *ProjectHosts) Host(currentDirectory string, fs innervfs.FS, defaultLibraryPath string) innercompiler.CompilerHost {
  return NewHost(currentDirectory, fs, defaultLibraryPath)
}

// Close releases nothing on TypeScript 7.0 and returns nil.
//
// @evidence contracts/common.md#principled-implementation 7.0 hosts share no state, so there is nothing to release.
// @evidence contracts/common.md#clear-and-simple-design The method exists so 7.0 and 7.1 owners make the same call.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No release is pretended for state that does not exist.
// @evidence contracts/common.md#meaningful-documentation Native prose states the result.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The method performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The method returns a constant.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The method coordinates no shared work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The method retains nothing.
func (h *ProjectHosts) Close() error {
  return nil
}

// UpdateProgram returns a Program in which only the file keyed by changed was
// edited, the changed file as host parsed it, and whether the old Program's
// data was reused. A nil Program means the update could not be made.
//
// @evidence contracts/common.md#principled-implementation Calls Program.UpdateProgram with the Program's own checker pool, as ttsc's driver and lint host did on 7.0.
// @evidence contracts/common.md#clear-and-simple-design One method call keeps the target difference inside the shim.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Reuse decisions remain the compiler's.
// @evidence contracts/common.md#meaningful-documentation Native prose states the three results and the nil meaning.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The host owns any filesystem read; this call adds none.
// @evidence contracts/performance.md#efficient-algorithms The compiler reparses only the changed file and reuses the rest when it can.
// @evidence contracts/performance.md#reuse-equivalent-work The compiler decides reuse of the old Program's files and data.
// @evidence contracts/performance.md#bound-retention-and-release-resources The new Program may share data with the old one; the caller owns releasing the old Program's checkers.
func UpdateProgram(program *innercompiler.Program, changed innertspath.Path, host innercompiler.CompilerHost) (*innercompiler.Program, *innerast.SourceFile, bool) {
  return program.UpdateProgram(changed, host, nil)
}

// LendParsedFiles wraps host so a Program built over it takes each file that
// program already parsed, instead of parsing it again, when the file still
// reads the same text under the same parse options. This is how tsc's watch
// builds its next Program from the files it parsed: a Program whose imports
// moved, or a reload after files were added or removed, parses only what
// changed. Files that program lacked, or that now read differently, are parsed
// by host. Release ends the lending, after which the wrapper is host itself;
// the built Program may keep the wrapper but never keeps program reachable
// through it. program must not have had its ASTs changed in place, since only
// its text is compared.
//
// @evidence contracts/common.md#principled-implementation A lent file is the one the compiler parsed from the same text under the same parse options, as tsc's watch reuses a parsed file whose content did not change; a changed or new file goes to the host unchanged.
// @evidence contracts/common.md#clear-and-simple-design One host wrapper keeps reuse beside the compiler's own GetSourceFile, and the release bounds it to one construction.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every lent file is proven by its current text, not by an event, a time or the caller's report.
// @evidence contracts/common.md#meaningful-documentation Native prose states what is lent, what is parsed, the release and the in-place mutation precondition.
// @evidence contracts/portability.md#os-neutral-implementation The text is read through host's own filesystem, the read the compiler's host makes, and paths are the compiler's own keys.
// @evidence contracts/performance.md#efficient-algorithms Each requested file costs one indexed lookup and one read of its text; only a file whose text or options changed is parsed.
// @evidence contracts/performance.md#reuse-equivalent-work Every unchanged file parsed once serves each later generation, so incremental diagnostics keep the same files too.
// @evidence contracts/performance.md#bound-retention-and-release-resources Release drops program, so no generation keeps its predecessor reachable through its host; the files lent are shared with program.
func LendParsedFiles(program *innercompiler.Program, host innercompiler.CompilerHost) (innercompiler.CompilerHost, func()) {
  lending := &lendingHost{CompilerHost: host}
  lending.program.Store(program)
  return lending, func() { lending.program.Store(nil) }
}

// lendingHost answers GetSourceFile from the Program it lends while lending.
type lendingHost struct {
  innercompiler.CompilerHost
  program atomic.Pointer[innercompiler.Program]
}

func (h *lendingHost) GetSourceFile(opts innerast.SourceFileParseOptions) *innerast.SourceFile {
  if program := h.program.Load(); program != nil {
    if file := program.GetSourceFileByPath(opts.Path); file != nil && file.ParseOptions() == opts {
      if text, ok := h.FS().ReadFile(opts.FileName); ok && text == file.Text() {
        return file
      }
    }
  }
  return h.CompilerHost.GetSourceFile(opts)
}

// ParsedFileCache holds the files the Programs of one process parsed, so a
// Program built over ShareParsedFiles takes a file another Program already
// parsed and bound instead of parsing it again. The TypeScript-Go language
// server shares files among the Programs of its projects the same way: a
// parsed file depends only on its text and parse options, and binding reads
// nothing else. The cache stores each live version separately and refers to it weakly. A file stays shared
// while some Program keeps it and is dropped once none does. The zero value
// is not ready; use NewParsedFileCache.
//
// @evidence contracts/common.md#principled-implementation A file is keyed by the parse options the compiler parsed it under, and binding takes only the file, so two Programs that request the same options and read the same text get the same tree the compiler would have built for either.
// @evidence contracts/common.md#clear-and-simple-design One cache value per process is the only state; ShareParsedFiles wraps each host over it.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No file is shared on a path match alone; every hit is proven by its current text.
// @evidence contracts/common.md#meaningful-documentation Native prose states what is shared, why it is equivalent, the weak retention and the constructor requirement.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type performs no filesystem, path or process operation.
// @evidence contracts/performance.md#efficient-algorithms Lookup takes one lock and inspects live versions of one parse key. Insertion prunes prior versions of that key. A sweep runs when the map doubles past its last live count.
// @evidence contracts/performance.md#reuse-equivalent-work Every file parsed under the same options and text is parsed and bound once while any Program keeps it.
// @evidence contracts/performance.md#bound-retention-and-release-resources Entries hold weak pointers, so the cache never keeps a file alive; a sweep removes entries whose file was collected, so growth periodically removes keys with no live tree.
type ParsedFileCache struct {
  mu    sync.Mutex
  files map[innerast.SourceFileParseOptions]parsedFileVersions
  live  int
}

// NewParsedFileCache returns an empty cache for the Programs of one process.
//
// @evidence contracts/common.md#principled-implementation An empty map holds no file, so the first Program parses everything it reads.
// @evidence contracts/common.md#clear-and-simple-design One constructor initializes the only field that needs it.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No file is preloaded.
// @evidence contracts/common.md#meaningful-documentation Native prose states the scope of one cache.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The constructor performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The constructor allocates one map.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The constructor coordinates no shared work.
// @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the cache; it holds no file strongly.
func NewParsedFileCache() *ParsedFileCache {
  return &ParsedFileCache{files: make(map[innerast.SourceFileParseOptions]parsedFileVersions)}
}

// ShareParsedFiles wraps host so a Program built or updated over it takes each
// file cache holds that still reads the same text under the same parse
// options, and adds every file host parses to cache. Several Programs, of the
// same project or of different projects, then share one tree per file. No
// Program may change a parsed tree in place, since only its text is compared.
//
// @evidence contracts/common.md#principled-implementation A shared file is the one the compiler parsed from the same text under the same parse options, as the language server's parse cache shares it among projects; a changed or new file goes to host unchanged.
// @evidence contracts/common.md#clear-and-simple-design One host wrapper keeps reuse beside the compiler's own GetSourceFile, as LendParsedFiles does for one Program.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every shared file is proven by its current text, not by an event, a time or the caller's report.
// @evidence contracts/common.md#meaningful-documentation Native prose states what is taken, what is added and the in-place mutation precondition.
// @evidence contracts/portability.md#os-neutral-implementation The text is read through host's own filesystem, the read the compiler's host makes, and the key is the compiler's own parse options.
// @evidence contracts/performance.md#efficient-algorithms A cached file costs one lookup and one read of its text; only a file whose text or options changed, or that no Program keeps, is parsed.
// @evidence contracts/performance.md#reuse-equivalent-work Each file parsed once serves every Program built over the cache while one of them keeps it.
// @evidence contracts/performance.md#bound-retention-and-release-resources The wrapper keeps host and cache; the files belong to the Programs that took them.
func ShareParsedFiles(cache *ParsedFileCache, host innercompiler.CompilerHost) innercompiler.CompilerHost {
  return &sharingHost{CompilerHost: host, cache: cache}
}

// sharingHost answers GetSourceFile from its cache before its host.
type sharingHost struct {
  innercompiler.CompilerHost
  cache *ParsedFileCache
}

func (h *sharingHost) GetSourceFile(opts innerast.SourceFileParseOptions) *innerast.SourceFile {
  versions := h.cache.lookup(opts)
  latest := versions.latest.Value()
  if latest != nil || len(versions.older) != 0 {
    if text, ok := h.FS().ReadFile(opts.FileName); ok {
      if latest != nil && text == latest.Text() {
        return latest
      }
      for _, entry := range versions.older {
        if file := entry.Value(); file != nil && text == file.Text() {
          return file
        }
      }
    }
  }
  file := h.CompilerHost.GetSourceFile(opts)
  if file != nil && file.ParseOptions() == opts {
    h.cache.store(opts, file)
  }
  return file
}

// Keep the usual single live version inline. Older slices stay immutable so
// readers can verify text after dropping the cache lock.
type parsedFileVersions struct {
  latest weak.Pointer[innerast.SourceFile]
  older  []weak.Pointer[innerast.SourceFile]
}

func (c *ParsedFileCache) lookup(opts innerast.SourceFileParseOptions) parsedFileVersions {
  c.mu.Lock()
  defer c.mu.Unlock()
  return c.files[opts]
}

func (c *ParsedFileCache) store(opts innerast.SourceFileParseOptions, file *innerast.SourceFile) {
  c.mu.Lock()
  defer c.mu.Unlock()
  previous := c.files[opts]
  next := parsedFileVersions{latest: weak.Make(file)}
  if previous.latest == next.latest {
    return
  }
  if previous.latest.Value() != nil {
    next.older = append(next.older, previous.latest)
  }
  for _, entry := range previous.older {
    if entry != next.latest && entry.Value() != nil {
      next.older = append(next.older, entry)
    }
  }
  c.files[opts] = next
  if len(c.files) < 2*max(c.live, 1024) {
    return
  }
  for key, versions := range c.files {
    if versions.latest.Value() == nil && !slices.ContainsFunc(versions.older, func(entry weak.Pointer[innerast.SourceFile]) bool { return entry.Value() != nil }) {
      delete(c.files, key)
    }
  }
  c.live = len(c.files)
}

// ProgramCaseSensitivity reports the case policy the Program compares file
// names with.
//
// @evidence contracts/common.md#principled-implementation Returns UseCaseSensitiveFileNames, the boolean that is 7.0's CaseSensitivity.
// @evidence contracts/common.md#clear-and-simple-design One method call keeps the target difference inside the shim.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The policy is the Program's own, not probed again.
// @evidence contracts/common.md#meaningful-documentation Native prose names what the policy governs.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The Program answers from its stored policy without a native call.
// @evidenceExclude contracts/performance.md#efficient-algorithms A stored value is returned.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The function coordinates no shared work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
func ProgramCaseSensitivity(program *innercompiler.Program) bool {
  return program.UseCaseSensitiveFileNames()
}

// ProgramPathKey returns the key the Program files fileName under, which is
// the canonical form of its absolute path.
//
// @evidence contracts/common.md#principled-implementation ToPath resolves the name against the Program's current directory and canonicalizes it under the Program's case policy, the key 7.0 files use.
// @evidence contracts/common.md#clear-and-simple-design One upstream call keeps the target difference inside the shim.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No path canonicalization is reimplemented here.
// @evidence contracts/common.md#meaningful-documentation Native prose states the canonical-key meaning.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Key derivation manipulates path text only.
// @evidenceExclude contracts/performance.md#efficient-algorithms The compiler owns the normalization pass.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The function coordinates no shared work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing beyond the returned key.
func ProgramPathKey(program *innercompiler.Program, fileName string) innertspath.Path {
  return innertspath.ToPath(fileName, program.GetCurrentDirectory(), program.UseCaseSensitiveFileNames())
}

// SourceFilesToEmit returns the program files a whole-program emit writes.
//
// @evidence contracts/common.md#principled-implementation Calls 7.0's GetSourceFilesToEmit with no target file and no forced declarations, the emitter's whole-program file set.
// @evidence contracts/common.md#clear-and-simple-design One call per target keeps compiler signature differences out of every emit caller.
// @evidence contracts/common.md#prohibited-implementation-shortcuts File selection remains the compiler's.
// @evidence contracts/common.md#meaningful-documentation Native prose states the whole-program scope.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Selection reads Program state and performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The compiler owns the file scan.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The function coordinates no shared work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned slice is caller-owned.
func SourceFilesToEmit(host innercompiler.SourceFileMayBeEmittedHost) []*innerast.SourceFile {
  return GetSourceFilesToEmit(host, nil, false)
}

// OutputPathsFor returns the emitter's output paths for one source file
// without forcing declaration paths.
//
// @evidence contracts/common.md#principled-implementation Calls 7.0's GetOutputPathsFor without forced declaration emit, the paths the emitter writes.
// @evidence contracts/common.md#clear-and-simple-design One call per target keeps compiler signature differences out of every emit caller.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Path derivation remains the compiler's.
// @evidence contracts/common.md#meaningful-documentation Native prose states the unforced mode.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Path derivation manipulates path text only.
// @evidenceExclude contracts/performance.md#efficient-algorithms The compiler owns the derivation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The function coordinates no shared work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned paths are caller-owned.
func OutputPathsFor(source *innerast.SourceFile, options *innercore.CompilerOptions, host inneroutputpaths.OutputPathsHost) *inneroutputpaths.OutputPaths {
  return GetOutputPathsFor(source, options, host, false)
}

// TargetedEmitOptions returns EmitOptions that emit target alone through
// writeFile, or the whole program when target is nil.
//
// @evidence contracts/common.md#principled-implementation Sets 7.0's single TargetSourceFile field, nil for a whole-program emit.
// @evidence contracts/common.md#clear-and-simple-design One constructor per target keeps EmitOptions field differences out of every emit caller.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Emit scope remains the compiler's interpretation of the field.
// @evidence contracts/common.md#meaningful-documentation Native prose states the nil meaning.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Construction performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Construction assigns two fields.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The function coordinates no shared work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned value is caller-owned.
func TargetedEmitOptions(target *innerast.SourceFile, writeFile innercompiler.WriteFile) innercompiler.EmitOptions {
  return innercompiler.EmitOptions{TargetSourceFile: target, WriteFile: writeFile}
}

// EmitsWholeProgram reports whether options name no target file.
//
// @evidence contracts/common.md#principled-implementation Reads 7.0's single TargetSourceFile field.
// @evidence contracts/common.md#clear-and-simple-design One predicate per target keeps EmitOptions field differences out of every emit caller.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The predicate reads the field the compiler reads.
// @evidence contracts/common.md#meaningful-documentation Native prose states the predicate.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The predicate performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The predicate reads one field.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The function coordinates no shared work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
func EmitsWholeProgram(options innercompiler.EmitOptions) bool {
  return options.TargetSourceFile == nil
}

// NewProgramOptions returns the options of a Program over config built through
// host. useSourceOfProjectReference reads a referenced project's sources rather
// than its declaration outputs. Every other option keeps the compiler default.
//
// @evidence contracts/common.md#principled-implementation Fills 7.0's flat ProgramOptions fields.
// @evidence contracts/common.md#clear-and-simple-design One constructor per target keeps ProgramOptions' layout difference out of every Program caller.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The returned options leave every other field at the compiler's default.
// @evidence contracts/common.md#meaningful-documentation Native prose names the three fields set and the defaults.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Construction performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Construction assigns three fields.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The function coordinates no shared work.
// @evidence contracts/performance.md#bound-retention-and-release-resources The returned options reference the caller's config and host without copying them.
func NewProgramOptions(config *innertsoptions.ParsedCommandLine, host innercompiler.CompilerHost, useSourceOfProjectReference bool) innercompiler.ProgramOptions {
  return innercompiler.ProgramOptions{Config: config, Host: host, UseSourceOfProjectReference: useSourceOfProjectReference}
}

// ResolveModuleName resolves moduleName as an import written in containingFile
// under mode would resolve, whether or not containingFile imports it. The
// Program's cached resolutions hold only the specifiers its files wrote, so a
// plugin that needs the target of one no file wrote (a package its transform
// introduces, a specifier the checker printed) resolves it here. The result is
// never nil; an unresolved name answers false from IsResolved. TypeScript 7.0
// resolves through the Program's own resolver.
//
// @evidence contracts/common.md#principled-implementation Calls 7.0's Program.ResolveModuleName with moduleName, containingFile and mode so resolution uses the Program's own resolver and options.
// @evidence contracts/common.md#clear-and-simple-design One method call keeps the 7.0 and 7.1 module-resolution signature difference inside the shim.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Module resolution stays the compiler's; no specifier is special-cased or reimplemented here.
// @evidence contracts/common.md#meaningful-documentation Native prose explains why cached Program resolutions are insufficient, the non-nil result and IsResolved convention, and the 7.0 delegate.
// @evidence contracts/portability.md#os-neutral-implementation The Program's host and filesystem own every path lookup, symlink check and case-policy decision; this call adds no native operation.
// @evidence contracts/performance.md#efficient-algorithms The Program's resolver probes candidate extensions, paths mappings and node_modules ancestors according to module resolution rules; this wrapper adds no extra scan or allocation.
// @evidence contracts/performance.md#reuse-equivalent-work On 7.0 the Program reuses its single resolver and its package.json and directory caches across calls on the same Program.
// @evidence contracts/performance.md#bound-retention-and-release-resources The returned ResolvedModule is caller-owned; the wrapper retains nothing and acquires no handle.
func ResolveModuleName(program *innercompiler.Program, moduleName string, containingFile string, mode innercore.ResolutionMode) *innermodule.ResolvedModule {
  return program.ResolveModuleName(moduleName, containingFile, mode)
}

// SourceFileForResolvedModule returns the Program's source file for resolved,
// following a package redirect, or nil when the Program holds none. resolved
// is a resolution IsResolved answers true for. TypeScript 7.0 looks the file up
// by its resolved name.
//
// @evidence contracts/common.md#principled-implementation Calls 7.0's Program.GetSourceFileForResolvedModule with resolved.ResolvedFileName, preserving package-redirect lookup for a non-nil resolved module.
// @evidence contracts/common.md#clear-and-simple-design One method call keeps the 7.0 filename versus 7.1 ResolvedModule parameter difference inside the shim.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Source-file lookup and redirect resolution stay the compiler's.
// @evidence contracts/common.md#meaningful-documentation Native prose states the redirect lookup, the nil result when unloaded, the IsResolved precondition and the 7.0 lookup key.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Lookup queries the Program's in-memory file and redirect maps without performing native filesystem operations.
// @evidenceExclude contracts/performance.md#efficient-algorithms Lookup delegates to the Program's map-indexed file and redirect lookup and chooses no separate algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The function coordinates no shared work beyond reading the Program's loaded file table.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned SourceFile remains owned by the Program; the function retains nothing.
func SourceFileForResolvedModule(program *innercompiler.Program, resolved *innermodule.ResolvedModule) *innerast.SourceFile {
  return program.GetSourceFileForResolvedModule(resolved.ResolvedFileName)
}

// BatchEnv is the environment variable that marks a process spawned to run one
// batch command and exit (`TTSC_BATCH=1`). BeginBatchOnce activates the
// compiler's batch-compilation hook only when this variable equals "1".
const BatchEnv = "TTSC_BATCH"

var (
  batchMu           sync.Mutex
  batchStarted      bool
  batchProgramBound func()
  batchHook         = beginBatchForProgram
)

// BeginBatch starts the compiler source's batch-compilation runtime policy
// when built with the ttsc_compiler_batch tag, delegating to the compiler
// module's internal/batch.Begin, and returns two no-op functions otherwise.
// Call programBound once each Program is parsed and bound and before it is
// checked, and call end to restore runtime settings when the process outlives
// the batch.
//
// @evidence contracts/common.md#principled-implementation Delegates to internal/batch.Begin under ttsc_compiler_batch (which this shim module may import because its module path is rooted under the compiler module) and returns non-nil no-op callbacks when untagged so callers use one unconditional signature.
// @evidence contracts/common.md#clear-and-simple-design One version-neutral exported entry forwards to build-constrained unexported helpers in batch.go and batch_noop.go, keeping the optional internal import isolated behind ttsc_compiler_batch.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No GC policy is invented or duplicated in ttsc; untagged builds perform no runtime tuning of their own.
// @evidence contracts/common.md#meaningful-documentation Native prose states the build-tag behavior, the no-op fallback and the lifecycle of both returned callbacks.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Performs no native filesystem, path or process operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms One direct call with no local traversal or data structure; runtime tuning belongs to the compiler's internal/batch package when present.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Callers own per-process batch coordination; this wrapper forwards each call.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returned callbacks transfer to the caller and this wrapper retains no state or handle.
func BeginBatch() (programBound func(), end func()) {
  return beginBatch()
}

// BeginBatchOnce starts the compiler's batch-compilation policy at most once
// per process for a one-shot host when TTSC_BATCH=1 (BatchEnv) is set in the
// process environment. Call it before creating a Program, bind the created
// Program with BindSourceFiles, and call the returned programBound function
// before checking or diagnostics.
//
// The hook's end callback is not called because the process ends with its
// batch. Inactive hooks return a callable no-op. Hosts that want to bind only
// for an active hook use BeginBatchOnceForProgram. Resident hosts do not start
// either entry point.
//
// @evidence contracts/common.md#principled-implementation Returns the active callback from BeginBatchOnceForProgram or the public callable no-op.
// @evidence contracts/common.md#clear-and-simple-design The companion operation owns activation and synchronization for both calling contracts.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Performs no runtime tuning of its own; delegates solely to the linked compiler's batch hook when TTSC_BATCH=1 and leaves untagged or unmarked processes untouched.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state who calls BeginBatchOnce, the pre-create and post-bind/pre-check ordering, why end is not called, the no-op return without the marker and that resident hosts must not call it.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Reads one process environment variable via os.Getenv and invokes in-process Go callbacks with no filesystem, path or subprocess operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms One environment lookup and a mutex-guarded boolean check with constant work.
// @evidence contracts/performance.md#reuse-equivalent-work Process-wide batchStarted ensures the compiler's batch hook runs at most once across all one-shot hosts in the same process, reusing its programBound callback for subsequent batch loads.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Stores one process-lifetime callback reference when activated; the marker states the process ends with its batch, so end is never invoked and no handle is acquired.
func BeginBatchOnce() (programBound func()) {
  if bound := BeginBatchOnceForProgram(); bound != nil {
    return bound
  }
  return noopBatchBound
}

// BeginBatchOnceForProgram returns a post-bind callback only when a compiler
// hook needs it. Call it before Program creation and bind the Program before
// invoking a non-nil callback.
//
// @evidence contracts/common.md#principled-implementation An exact batch marker gates one synchronized call to the build-selected hook, whose nullable callback authorizes explicit binding.
// @evidence contracts/common.md#clear-and-simple-design Both batch entry points share this activation and one process-wide callback.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Inactive and untagged compilers leave the normal binder schedule intact.
// @evidence contracts/common.md#meaningful-documentation The comment states when the nullable callback is acquired and used.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The gate reads one shared process environment name and invokes an in-process callback.
// @evidenceExclude contracts/performance.md#efficient-algorithms One environment lookup and at most one constant-time mutex-protected check per call.
// @evidence contracts/performance.md#reuse-equivalent-work The callback returned by the one attempted batch hook is shared by later loads.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources One nullable callback is kept for the life of the one-shot process and no handle is acquired.
func BeginBatchOnceForProgram() func() {
  if os.Getenv(BatchEnv) != "1" {
    return nil
  }
  batchMu.Lock()
  if !batchStarted {
    batchProgramBound, _ = batchHook()
    batchStarted = true
  }
  bound := batchProgramBound
  batchMu.Unlock()
  return bound
}

func noopBatchBound() {}
