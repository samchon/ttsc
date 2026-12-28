// gen_shims:hand-maintained

package compiler

import (
  "slices"
  "strings"
  "time"

  "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/collections"
  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/module"
  "github.com/microsoft/TypeScript/tsc/internal/symlinks"
  "github.com/microsoft/TypeScript/tsc/internal/tsoptions"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs"
  "github.com/microsoft/TypeScript/tsc/internal/vfs/cachedvfs"
)

// ProgramResolutionKind distinguishes module and type-reference resolution.
//
// @evidence contracts/common.md#principled-implementation The two discriminants select the compiler's distinct module-name and type-directive algorithms, retaining their different result semantics.
// @evidence contracts/common.md#clear-and-simple-design One small enum selects the replay operation without encoding the distinction in task names or separate task containers.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The constants identify actual resolver operations rather than expected results or consumer-specific behavior.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies both resolution categories before the acknowledgment block.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The enum selects a semantic operation and carries no native path or platform capability.
// @evidenceExclude contracts/performance.md#efficient-algorithms The discriminant representation does not own resolution processing.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The enum does not coordinate shared computation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The enum owns no retained state or running resource.
type ProgramResolutionKind uint8

const (
  ProgramResolutionKindModule ProgramResolutionKind = iota
  ProgramResolutionKindTypeReference
)

// ProgramResolutionTask is one resolution already performed by a resident
// Program. Exported fields let a host sort and group tasks in any order.
// Each task borrows the original resolution and its compiler context.
// Keep tasks with their originating Program options and project-reference
// metadata unchanged; ReplayProgramResolutions accepts one coherent source's
// task group, not arbitrary tasks from different programs.
//
// @evidence contracts/common.md#principled-implementation The record retains name, resolution mode, lexical containing path, expected target and originating options/project redirects, preserving the inputs needed to compare compiler resolution rather than only resolved filenames.
// @evidence contracts/common.md#clear-and-simple-design Public ordering/provenance fields are distinct from private replay context, allowing hosts to group tasks without manufacturing the compiler state used for semantic replay.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Expected results preserve actual package and symlink identities; task construction does not synthesize answers for consumer names.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state resident-program provenance and coherent-group ownership; documented public fields have blank source lines between them.
// @evidence contracts/portability.md#os-neutral-implementation Lexical containing and resolved filenames remain distinct from loaded source/target filenames and canonical cache keys, preserving casing and project-reference spelling needed by native resolution.
// @evidenceExclude contracts/performance.md#efficient-algorithms This task record represents work selected by its producer, not the resolution algorithm owner.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The task type does not independently validate or coordinate reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retention of task arrays and referenced Program metadata belongs to producer and caller operations, not independently to the record declaration.
type ProgramResolutionTask struct {
  // ContainingFile is recovered source/config context when available, otherwise
  // the resident canonical cache-key spelling used for replay.
  ContainingFile tspath.RootedFilePath

  // Kind selects module or type-reference resolution.
  Kind ProgramResolutionKind

  // Mode carries the compiler's import-versus-require resolution mode.
  Mode core.ResolutionMode

  // Name is the original module or type-directive specifier.
  Name string

  // ResolvedFile is the resident resolver's target spelling, or empty if unresolved.
  ResolvedFile tspath.RootedFilePath

  // SourceFile names the loaded containing source, or is empty when none was
  // found, including automatic directives.
  SourceFile tspath.RootedFilePath

  // TargetFile names the loaded target after project-reference substitution, if available.
  TargetFile tspath.RootedFilePath

  // Universal marks automatic directives whose containing context is synthetic.
  Universal bool

  compilerOptions     *core.CompilerOptions
  currentDirectory    tspath.RootedDirectoryPath
  contentMappers      *module.ContentMapperResolution
  expected            programResolutionResult
  projectReferences   *projectReferenceResolutionContext
  redirectedReference module.ResolvedProjectReference
}

// ProgramResolutionTasks returns cached filesystem module and type-reference
// resolutions, including unresolved entries and automatic type directives.
// Source-local ambient module sentinels are excluded because the compiler
// resolves them from source content without a filesystem query. Imports of
// the same name from other sources and external-module augmentations remain.
// A nil Program returns nil. Keep the Program's resolutions, diagnostics,
// options and redirects unchanged while using the returned tasks.
// Enumeration order follows compiler maps and is not sorted. TargetFile is
// populated only when the target resolves to a loaded source. Extraction may
// initialize referenced configs' input/output maps and query a native realpath
// for a preserved symlink redirect; it does not replay module resolution.
//
// @evidence contracts/common.md#principled-implementation Enumerating the resident compiler's module and type-directive caches retains filesystem successes and failures while excluding names in the containing source's AmbientModuleNames, matching fileLoader's local-ambient branch. Their declarations remain source-content inputs; other sources and external-module augmentations retain their filesystem tasks. Containing paths recover loaded-source or semantic-config spelling, and expected results include package, target and link identity.
// @evidence contracts/common.md#clear-and-simple-design One append closure shares task construction across both compiler cache traversals, while private helpers own source-redirect and project-reference context reconstruction.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Source-local AmbientModuleNames membership mirrors the compiler's skipped lookup, not a consumer name or an empty-result filter; genuine unresolved tasks remain. The inferred-types filename is the compiler's automatic-directive context, and recovering its lexical directory addresses actual case-canonical cache keys without relaxing result comparison.
// @evidence contracts/common.md#meaningful-documentation Native prose states cache coverage, nil behavior and retained Program-pointer lifetime; task fields document the lexical-versus-loaded path distinctions.
// @evidence contracts/portability.md#os-neutral-implementation Compiler canonical cache keys are not replayed as lexical filenames: source/config context restores spelling, and redirects use actual filesystem Realpath plus Program case policy rather than OS guesses.
// @evidence contracts/performance.md#efficient-algorithms Two cache traversals append one task per filesystem resolution and share one reference-context snapshot. Each module entry looks up its containing source and scans that source's ambient names, matching upstream's membership procedure without another retained index. Additional work includes reference-graph traversal, source/output map scans and first-use output-path construction, path hashing/canonicalization and selected native Realpath queries for symlink context. Map/string backing and referenced config/source population matter beyond just the returned task count; extraction does not independently replay imports.
// @evidence contracts/performance.md#reuse-equivalent-work Cached resident resolutions and one shared project-reference context are reused across tasks from the same Program, preserving their option and redirect identity rather than sharing across changed programs.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each task borrows a cached resolution with its diagnostics, options and redirect metadata. These can retain parsed source and project data. The tasks share the reference directory set and output map. Referenced configs own their input and output maps. The caller controls task lifetime. No task registry survives the call.
func ProgramResolutionTasks(program *Program) []ProgramResolutionTask {
  return programResolutionTasks(program, nil, false)
}

// SourceResolutionTasks returns the tasks of ProgramResolutionTasks whose
// SourceFile is one of sources, which are files of program. Automatic type
// directives have no source and are left out.
//
// @evidence contracts/common.md#principled-implementation The selection asks which loaded source each cache entry belongs to, as the task itself records.
// @evidence contracts/common.md#clear-and-simple-design Both entry points share one traversal and differ in the entries they keep.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A redirected package's entries are matched through its loaded source, never dropped for their path.
// @evidence contracts/common.md#meaningful-documentation Native prose defines the selection and what it leaves out.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Sources are compared by identity; the shared traversal owns path handling.
// @evidence contracts/performance.md#efficient-algorithms One source lookup per cache entry; only the entries of sources become tasks.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The shared traversal owns the reuse of resident resolutions.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources ProgramResolutionTasks states what the tasks retain.
func SourceResolutionTasks(program *Program, sources map[*ast.SourceFile]struct{}) []ProgramResolutionTask {
  if len(sources) == 0 {
    return nil
  }
  return programResolutionTasks(program, sources, false)
}

// programResolutionTasks visits every source when sources is nil. A watch
// tracing unresolved imports needs only tasks without a loaded target (#3233).
func programResolutionTasks(program *Program, sources map[*ast.SourceFile]struct{}, unloadedOnly bool) []ProgramResolutionTask {
  if program == nil {
    return nil
  }
  leavesOut := func(source *ast.SourceFile) bool {
    _, selected := sources[source]
    return sources != nil && !selected
  }
  var projectReferences *projectReferenceResolutionContext
  var contentMappers *module.ContentMapperResolution
  tasks := []ProgramResolutionTask{}
  targetFile := func(target *module.ResolvedModule) tspath.RootedFilePath {
    if target != nil && target.ResolvedFileName != "" {
      if loaded := program.GetSourceFileForResolvedModule(target); loaded != nil {
        return loaded.FileName()
      }
    }
    return ""
  }
  appendTask := func(kind ProgramResolutionKind, name string, mode core.ResolutionMode, filePath tspath.PathKey, source *ast.SourceFile, expected programResolutionResult, target tspath.RootedFilePath) {
    if len(tasks) == 0 {
      projectReferences = newProjectReferenceResolutionContext(program)
      contentMappers = programContentMapperResolution(program)
    }
    // A cache key is canonical rooted text (lowercased on case-insensitive
    // filesystems); it stands in for the lexical name only when no loaded
    // source or configuration context recovers that spelling.
    var containingFile, sourceFile tspath.RootedFilePath
    var redirectedReference module.ResolvedProjectReference
    if source != nil {
      sourceFile = source.FileName()
      redirectedReference, containingFile = programResolutionContext(program, source)
    } else if kind == ProgramResolutionKindTypeReference && filePath.BaseName() == module.InferredTypesContainingFile {
      // filePath is a cache key, lowercased on case-insensitive filesystems,
      // not the lexical filename used by the resolver. Automatic types have
      // no SourceFile to recover that spelling from. Mirror upstream
      // fileLoader.addAutomaticTypeDirectiveTasks: the configuration's base
      // directory owns their containing file. Secondary lookup (package
      // subpaths and relative types) preserves this spelling in
      // resolvedFileName or a symlink's originalPath. Replaying a lowercased
      // key would falsely reject unchanged programs. Restore the input context
      // here; keep the strict result comparison below so actual target,
      // package and link changes still invalidate the program.
      containingFile = program.BaseDirectory().ResolveFile(module.InferredTypesContainingFile)
    } else if name := filePath.BaseName(); strings.HasPrefix(name, libraryReplacementPrefix) {
      // The compiler looks for a package that replaces a default library from
      // such a name in the same directory. Its case matters to a caller that
      // compares the places looked at with the project's directory.
      containingFile = program.BaseDirectory().ResolveFile(name)
    } else {
      containingFile, _ = tspath.TryRootedFilePathFromNormalized(filePath.AsString())
    }
    tasks = append(tasks, ProgramResolutionTask{
      ContainingFile:      containingFile,
      Kind:                kind,
      Mode:                mode,
      Name:                name,
      ResolvedFile:        expected.fileName(),
      SourceFile:          sourceFile,
      TargetFile:          target,
      Universal:           containingFile != "" && containingFile.BaseName() == module.InferredTypesContainingFile,
      compilerOptions:     program.Options(),
      currentDirectory:    program.GetCurrentDirectory(),
      contentMappers:      contentMappers,
      expected:            expected,
      projectReferences:   projectReferences,
      redirectedReference: redirectedReference,
    })
  }
  program.ForEachResolvedModule(func(resolution *module.ResolvedModule, name string, mode core.ResolutionMode, filePath tspath.PathKey) {
    // fileLoader records local ambient names as empty cache sentinels without
    // asking the filesystem resolver. Their source content owns the proof.
    source := program.GetSourceFileByPath(filePath)
    if leavesOut(source) || source != nil && slices.Contains(source.AmbientModuleNames, name) {
      return
    }
    if target := targetFile(resolution); !unloadedOnly || target == "" {
      appendTask(ProgramResolutionKindModule, name, mode, filePath, source, moduleResolutionResult(resolution), target)
    }
  }, nil)
  program.ForEachResolvedTypeReferenceDirective(func(resolution *module.ResolvedTypeReferenceDirective, name string, mode core.ResolutionMode, filePath tspath.PathKey) {
    source := program.GetSourceFileByPath(filePath)
    if leavesOut(source) {
      return
    }
    if target := targetFile(directiveTarget(resolution)); !unloadedOnly || target == "" {
      appendTask(ProgramResolutionKindTypeReference, name, mode, filePath, source, typeReferenceResolutionResult(resolution), target)
    }
  }, nil)
  return tasks
}

// directiveTarget is a type reference's target as a module's. The two fields
// are all that GetSourceFileForResolvedModule reads.
func directiveTarget(resolution *module.ResolvedTypeReferenceDirective) *module.ResolvedModule {
  return &module.ResolvedModule{ResolvedFileName: resolution.ResolvedFileName, ResolvedPath: resolution.ResolvedPath}
}

// libraryReplacementPrefix begins the file names that upstream's
// getInferredLibraryNameResolveFrom makes up.
const libraryReplacementPrefix = "__lib_node_modules_lookup_"

// programResolutionContext mirrors projectReferenceFileMapper's containing
// file substitution using the public Program maps. The selected source path is
// part of resolution semantics, not merely diagnostic provenance.
func programResolutionContext(program *Program, source ast.HasFileName) (module.ResolvedProjectReference, tspath.RootedFilePath) {
  if redirected := program.GetProjectReferenceFromSource(source.PathKey()); redirected != nil {
    return redirected.Resolved, redirected.Source
  }
  if redirected := program.GetProjectReferenceFromOutputDts(source.PathKey()); redirected != nil {
    return redirected.Resolved, redirected.Source
  }
  redirect := program.GetRedirectForResolution(source)
  if redirect == nil {
    return nil, source.FileName()
  }
  // The remaining redirect form is a preserved node_modules symlink whose
  // physical declaration belongs to a project reference. Resolve the same
  // physical key the compiler mapper used and retain the original source name.
  realpath := tspath.RootedFilePathFromPath(program.Host().FS().Realpath(source.FileName().AsPath()))
  if redirected := program.GetProjectReferenceFromOutputDts(program.PathKeyForFileName(realpath)); redirected != nil {
    return redirected.Resolved, redirected.Source
  }
  // A concurrent retarget can make the public lookup disappear after the
  // resident redirect was cached. Keep the redirect so replay necessarily
  // disagrees with the resident result or its observed identity proof fails.
  return redirect, source.FileName()
}

// programContentMapperResolution is the content-mapper part of the resolver
// options the Program's file loader resolved with: the root project's mapper
// extensions and file matcher, and the content-mapped sources and extensions of
// its referenced projects, gathered as the loader gathers them.
func programContentMapperResolution(program *Program) *module.ContentMapperResolution {
  config := program.CommandLine()
  resolution := &module.ContentMapperResolution{
    Extensions:  config.ContentMapperExtensions(),
    FileMatcher: config.ContentMapperFileMatcher(),
  }
  program.RangeResolvedProjectReference(func(_ tspath.PathKey, referenced *tsoptions.ParsedCommandLine, _ *tsoptions.ParsedCommandLine, _ int) bool {
    if referenced == nil {
      return true
    }
    extensions := referenced.ContentMapperExtensions()
    if len(extensions) == 0 {
      return true
    }
    resolution.ProjectReferenceExtensions = append(resolution.ProjectReferenceExtensions, extensions...)
    for path, reference := range referenced.SourceToProjectReference() {
      if referenced.GetContentMapperForFileName(reference.Source) != nil {
        if resolution.ProjectReferenceSources == nil {
          resolution.ProjectReferenceSources = &collections.Set[tspath.PathKey]{}
        }
        resolution.ProjectReferenceSources.Add(path)
      }
    }
    return true
  })
  return resolution
}

// ReplayProgramResolutions resolves one source's tasks with one fresh upstream
// resolver and reports whether every result still matches the resident Program.
// Tasks must share compiler options, current directory and project-reference
// context. An empty group, nil filesystem or missing options returns false.
// Replay submits each supported task even after a mismatch or resolver error.
// Group-local caches can answer equivalent lookups once. An unresolved
// import can change its diagnostic when a content mapper excludes a new file.
// Replay compares those reasons too. Callers check filesystem observations
// separately.
//
// @evidence contracts/common.md#principled-implementation A fresh upstream resolver replays each kind with its original name, mode, lexical containing file and redirect. Replay compares the pinned compiler's result fields and uses its diagnostic equality for both kinds. The checker also reads the excluded mapper path when an import fails.
// @evidence contracts/common.md#clear-and-simple-design Each group shares one resolver and project-reference filesystem view. Comparing borrowed results keeps task storage independent of result size. Later lookups still contribute observations after a mismatch.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Virtual declaration existence follows actual project-reference source mappings; unsupported resolver write operations panic rather than silently fabricating effects, and full result equality is not weakened to hide changed identities.
// @evidence contracts/common.md#meaningful-documentation The contract names the shared task context, invalid inputs, continued observation after a mismatch and why even failed lookups need comparison.
// @evidence contracts/portability.md#os-neutral-implementation The supplied filesystem determines case sensitivity, existence and realpaths; the virtual declaration view uses canonical compiler paths and tracks native symlinks while preserving lexical resolver inputs.
// @evidence contracts/performance.md#efficient-algorithms Each supported task makes one resolver call. Comparison visits a fixed set of fields and compares strings and diagnostic trees through the first difference. Resolution probes ancestors, manifests and links. Tracing can bypass cache hits. Virtual declarations may scan directory and link sets on each existence query.
// @evidence contracts/performance.md#reuse-equivalent-work One fresh resolver and cached virtual filesystem share equivalent lookups within a coherent group; a new replay filesystem prevents prior observation results from hiding changed native inputs.
// @evidence contracts/performance.md#bound-retention-and-release-resources Fresh resolver and optional virtual/cached filesystem state retain entries, manifest buffers, projected results and known links for the synchronous group. This adapter keeps no historical registry or spawned task after return, making otherwise-unreferenced local state eligible for collection without promising immediate reclamation. Borrowed task/config graphs and observations retained by the supplied filesystem stay under their owners, with no fixed population or byte cap imposed here.
func ReplayProgramResolutions(tasks []ProgramResolutionTask, filesystem vfs.FS) bool {
  if len(tasks) == 0 || filesystem == nil || tasks[0].compilerOptions == nil {
    return false
  }
  resolver := tasks[0].resolver(filesystem, tasks[0].compilerOptions)
  matches := true
  for _, task := range tasks {
    var actual programResolutionResult
    switch task.Kind {
    case ProgramResolutionKindModule:
      resolution, _, err := resolver.ResolveModuleName(task.Name, task.ContainingFile, task.Mode, task.redirectedReference)
      actual, matches = moduleResolutionResult(resolution), matches && err == nil
    case ProgramResolutionKindTypeReference:
      resolution, _ := resolver.ResolveTypeReferenceDirective(task.Name, task.ContainingFile, task.Mode, task.redirectedReference)
      actual = typeReferenceResolutionResult(resolution)
    default:
      matches = false
      continue
    }
    if !actual.matches(task.expected) {
      matches = false
    }
  }
  return matches
}

// resolver returns a fresh resolver over filesystem for every task of the same
// Program. options are the Program's own, or a copy that also traces.
func (task *ProgramResolutionTask) resolver(filesystem vfs.FS, options *core.CompilerOptions) *module.DefaultResolver {
  return module.NewResolver(module.ResolverOptions{
    Host: resolutionHost{
      filesystem:       task.projectReferences.filesystem(filesystem),
      currentDirectory: task.currentDirectory,
    },
    CompilerOptions: options,
    ContentMappers:  task.contentMappers,
  })
}

// resolve asks resolver for the task again. found is nil when it finds nothing.
func (task *ProgramResolutionTask) resolve(resolver *module.DefaultResolver) (found *module.ResolvedModule, trace []module.DiagAndArgs) {
  if task.Kind == ProgramResolutionKindTypeReference {
    directive, steps := resolver.ResolveTypeReferenceDirective(task.Name, task.ContainingFile, task.Mode, task.redirectedReference)
    found, trace = directiveTarget(directive), steps
  } else {
    found, trace, _ = resolver.ResolveModuleName(task.Name, task.ContainingFile, task.Mode, task.redirectedReference)
  }
  if !found.IsResolved() {
    return nil, trace
  }
  return found, trace
}

// projectReferenceResolutionContext snapshots the immutable metadata needed to
// recreate fileLoader's project-reference declaration view for every replay
// filesystem. A referenced output declaration may be absent on disk while its
// source exists; the resolver must see the virtual declaration before Program
// substitutes that source into the loaded graph.
type projectReferenceResolutionContext struct {
  dtsDirectories              collections.Set[tspath.PathKey]
  outputDtsToProjectReference map[tspath.PathKey]*tsoptions.SourceOutputAndProjectReference
}

func newProjectReferenceResolutionContext(program *Program) *projectReferenceResolutionContext {
  outputDtsToProjectReference := map[tspath.PathKey]*tsoptions.SourceOutputAndProjectReference{}
  dtsDirectories := collections.Set[tspath.PathKey]{}
  useSourceOfProjectReference := false
  program.RangeResolvedProjectReference(func(_ tspath.PathKey, config *tsoptions.ParsedCommandLine, _ *tsoptions.ParsedCommandLine, _ int) bool {
    if config == nil {
      return true
    }
    config.ParseInputOutputNames()
    for path := range config.SourceToProjectReference() {
      useSourceOfProjectReference = useSourceOfProjectReference || program.IsSourceFromProjectReference(path)
    }
    for path, reference := range config.OutputDtsToProjectReference() {
      outputDtsToProjectReference[path] = reference
    }
    declarationDirectory := config.CompilerOptions().DeclarationDir
    if declarationDirectory == "" {
      declarationDirectory = config.CompilerOptions().OutDir
    }
    if declarationDirectory != "" {
      dtsDirectories.Add(program.CaseSensitivity().PathKey(declarationDirectory.AsPath()))
    }
    return true
  })
  if !useSourceOfProjectReference || len(outputDtsToProjectReference) == 0 {
    return nil
  }
  return &projectReferenceResolutionContext{
    dtsDirectories:              dtsDirectories,
    outputDtsToProjectReference: outputDtsToProjectReference,
  }
}

func (context *projectReferenceResolutionContext) filesystem(filesystem vfs.FS) vfs.FS {
  if context == nil || filesystem == nil {
    return filesystem
  }
  return cachedvfs.From(&projectReferenceResolutionFS{
    filesystem:                  filesystem,
    dtsDirectories:              context.dtsDirectories,
    knownSymlinks:               symlinks.KnownSymlinks{},
    outputDtsToProjectReference: context.outputDtsToProjectReference,
  })
}

// projectReferenceResolutionFS mirrors TypeScript-Go's
// projectReferenceDtsFakingVfs over the caller's observation filesystem. It
// states every method, so a compiler that adds one fails the build until the
// replay decides what the new method answers.
type projectReferenceResolutionFS struct {
  filesystem                  vfs.FS
  dtsDirectories              collections.Set[tspath.PathKey]
  knownSymlinks               symlinks.KnownSymlinks
  outputDtsToProjectReference map[tspath.PathKey]*tsoptions.SourceOutputAndProjectReference
}

var _ vfs.FS = (*projectReferenceResolutionFS)(nil)

func (fs *projectReferenceResolutionFS) CaseSensitivity() tspath.CaseSensitivity {
  return fs.filesystem.CaseSensitivity()
}

func (fs *projectReferenceResolutionFS) FileExists(path tspath.RootedFilePath) bool {
  if fs.filesystem.FileExists(path) {
    return true
  }
  if !path.IsDeclarationFile() {
    return false
  }
  return fs.fileExistsUsingSource(path)
}

func (fs *projectReferenceResolutionFS) ReadFile(path tspath.RootedFilePath) (string, bool) {
  return fs.filesystem.ReadFile(path)
}

func (fs *projectReferenceResolutionFS) WriteFile(tspath.RootedFilePath, string) error {
  panic("should not be called by resolver")
}

func (fs *projectReferenceResolutionFS) AppendFile(tspath.RootedFilePath, string) error {
  panic("should not be called by resolver")
}

func (fs *projectReferenceResolutionFS) Remove(tspath.RootedPath) error {
  panic("should not be called by resolver")
}

func (fs *projectReferenceResolutionFS) Chtimes(tspath.RootedPath, time.Time, time.Time) error {
  panic("should not be called by resolver")
}

func (fs *projectReferenceResolutionFS) DirectoryExists(path tspath.RootedDirectoryPath) bool {
  if fs.filesystem.DirectoryExists(path) {
    fs.handleDirectoryCouldBeSymlink(path)
    return true
  }
  return fs.directoryExistsUsingSource(path)
}

func (fs *projectReferenceResolutionFS) GetAccessibleEntries(tspath.RootedDirectoryPath) vfs.Entries {
  panic("should not be called by resolver")
}

func (fs *projectReferenceResolutionFS) Stat(tspath.RootedPath) vfs.FileInfo {
  panic("should not be called by resolver")
}

func (fs *projectReferenceResolutionFS) Realpath(path tspath.RootedPath) tspath.RootedPath {
  if result, ok := fs.knownSymlinks.Files().Load(fs.pathKey(path)); ok {
    return result.AsPath()
  }
  return fs.filesystem.Realpath(path)
}

func (fs *projectReferenceResolutionFS) pathKey(path tspath.RootedPath) tspath.PathKey {
  return fs.CaseSensitivity().PathKey(path)
}

func (fs *projectReferenceResolutionFS) handleDirectoryCouldBeSymlink(directory tspath.RootedDirectoryPath) {
  if tspath.ContainsIgnoredDirectory(directory) || !directory.ContainsLowercaseDirectorySequence("/node_modules/") {
    return
  }
  directoryPath := fs.pathKey(directory.AsPath())
  if _, ok := fs.knownSymlinks.Directories().Load(directoryPath); ok {
    return
  }
  realDirectory := tspath.RootedDirectoryPathFromPath(fs.Realpath(directory.AsPath()))
  if realDirectory == directory {
    return
  }
  realPath := fs.pathKey(realDirectory.AsPath())
  if realPath == directoryPath {
    return
  }
  fs.knownSymlinks.SetDirectory(directory, directoryPath, &symlinks.KnownDirectoryLink{
    Real:     realDirectory,
    RealPath: realPath,
  })
}

func (fs *projectReferenceResolutionFS) fileExistsUsingSource(file tspath.RootedFilePath) bool {
  filePath := fs.pathKey(file.AsPath())
  return fs.fileOrDirectoryExistsUsingSource(
    file.AsPath(),
    func(path tspath.RootedPath) core.Tristate {
      return fs.fileExistsIfProjectReferenceDeclaration(tspath.RootedFilePathFromPath(path))
    },
    module.NodeModulePackageRootForFile(file),
    func(realFile tspath.RootedFilePath) {
      fs.knownSymlinks.SetFile(file, filePath, realFile)
    },
  )
}

func (fs *projectReferenceResolutionFS) directoryExistsUsingSource(directory tspath.RootedDirectoryPath) bool {
  return fs.fileOrDirectoryExistsUsingSource(
    directory.AsPath(),
    func(path tspath.RootedPath) core.Tristate {
      return fs.directoryExistsIfProjectReferenceDeclarationDirectory(tspath.RootedDirectoryPathFromPath(path))
    },
    module.NodeModulePackageRootForDirectory(directory),
    nil,
  )
}

func (fs *projectReferenceResolutionFS) fileOrDirectoryExistsUsingSource(
  fileOrDirectory tspath.RootedPath,
  existsUsingSource func(tspath.RootedPath) core.Tristate,
  packageRoot tspath.RootedDirectoryPath,
  onFileExists func(tspath.RootedFilePath),
) bool {
  result := existsUsingSource(fileOrDirectory)
  if result != core.TSUnknown {
    return result == core.TSTrue
  }
  fileOrDirectoryPath := fs.pathKey(fileOrDirectory)
  if !fileOrDirectoryPath.ContainsLowercaseDirectorySequence("/node_modules/") {
    return false
  }
  if packageRoot != "" {
    fs.handleDirectoryCouldBeSymlink(packageRoot)
  }
  knownDirectoryLinks := fs.knownSymlinks.Directories()
  if knownDirectoryLinks.Size() == 0 {
    return false
  }
  if onFileExists != nil {
    if _, ok := fs.knownSymlinks.Files().Load(fileOrDirectoryPath); ok {
      return true
    }
  }
  exists := false
  knownDirectoryLinks.Range(func(directoryPath tspath.PathKey, knownDirectoryLink *symlinks.KnownDirectoryLink) bool {
    if directoryPath == fileOrDirectoryPath || !directoryPath.ContainsPath(fileOrDirectoryPath) {
      return true
    }
    realFileOrDirectory, ok := knownDirectoryLink.ResolveFilePath(tspath.RootedFilePathFromPath(fileOrDirectory), fs.CaseSensitivity())
    if !ok {
      panic("canonical symlink path did not match its presentation path")
    }
    if exists = existsUsingSource(realFileOrDirectory.AsPath()).IsTrue(); exists {
      if onFileExists != nil {
        onFileExists(realFileOrDirectory)
      }
      return false
    }
    return true
  })
  return exists
}

func (fs *projectReferenceResolutionFS) fileExistsIfProjectReferenceDeclaration(file tspath.RootedFilePath) core.Tristate {
  reference := fs.outputDtsToProjectReference[fs.pathKey(file.AsPath())]
  if reference == nil {
    return core.TSUnknown
  }
  return core.IfElse(fs.filesystem.FileExists(reference.Source), core.TSTrue, core.TSFalse)
}

func (fs *projectReferenceResolutionFS) directoryExistsIfProjectReferenceDeclarationDirectory(directory tspath.RootedDirectoryPath) core.Tristate {
  directoryPath := fs.pathKey(directory.AsPath())
  for declarationDirectoryPath := range fs.dtsDirectories.Keys() {
    if directoryPath.ContainsPath(declarationDirectoryPath) || declarationDirectoryPath.ContainsPath(directoryPath) {
      return core.TSTrue
    }
  }
  return core.TSUnknown
}

// ReplayAutomaticTypeDirectiveDiscovery repeats the compiler's exact wildcard
// type-root enumeration over filesystem so a host can observe its inputs.
// Nil program, filesystem or compiler options performs no discovery.
// Explicit non-wildcard types can return without filesystem enumeration.
// Wildcard discovery also reads package manifests to omit typings-null packages;
// this function discards the returned names, not filesystem observation state.
// Default wildcard roots derive from the Program's base directory, the same
// base the compiler's own file loader passes to the upstream helper.
//
// @evidence contracts/common.md#principled-implementation The compiler's automatic-type directive enumeration receives the resident options and base directory over the observation filesystem, reproducing wildcard discovery inputs rather than inferring them from only previously resolved targets.
// @evidence contracts/common.md#clear-and-simple-design The observation filesystem and base directory go directly to the owning discovery helper; enumeration results need not be retained because observation is the required effect.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Replay preserves real enumeration effects through a supported host instead of injecting assumed type-package names or patching the compiler's cache.
// @evidence contracts/common.md#meaningful-documentation Native prose states wildcard discovery's observation purpose and nil-input no-op behavior, with separate tags.
// @evidence contracts/portability.md#os-neutral-implementation Discovery obtains directories and entries from the caller's filesystem and the Program's rooted base directory, without inferring type-root availability or casing from the OS.
// @evidenceExclude contracts/performance.md#efficient-algorithms Upstream owns effective-root construction, directory enumeration, package-manifest reads/parsing, wildcard substitution and name deduplication. Costs include ancestor/path text, entries, manifest bytes and selected type-name population; this direct adapter chooses no separate discovery algorithm and discards only the returned names.
// @evidence contracts/performance.md#reuse-equivalent-work Enumeration itself is the input-observation effect, so a resident list cannot replace traversal on a new filesystem observation; callers may share the resulting observation proof only when its filesystem snapshot is equivalent.
// @evidence contracts/performance.md#bound-retention-and-release-resources Upstream discovery can allocate root/name lists, package buffers and parsed manifest state during the synchronous call. The result is discarded here, while compiler options and any filesystem caches or collected observation entries remain under their existing owners. This adapter keeps no independent historical name registry or running task and imposes no bound on caller-owned observation retention.
func ReplayAutomaticTypeDirectiveDiscovery(program *Program, filesystem vfs.FS) {
  if program == nil || filesystem == nil || program.Options() == nil {
    return
  }
  module.GetAutomaticTypeDirectiveNames(program.Options(), program.BaseDirectory(), filesystem)
}

type resolutionHost struct {
  filesystem       vfs.FS
  currentDirectory tspath.RootedDirectoryPath
}

func (host resolutionHost) FS() vfs.FS { return host.filesystem }

func (host resolutionHost) GetCurrentDirectory() tspath.RootedDirectoryPath {
  return host.currentDirectory
}

// Keep the compiler's immutable result instead of copying package and path
// fields into every task. A failed resolution can still carry a diagnostic
// or the name of a file outside the mapper's include patterns (#3404).
type programResolutionResult struct {
  imported  *module.ResolvedModule
  directive *module.ResolvedTypeReferenceDirective
}

func moduleResolutionResult(resolution *module.ResolvedModule) programResolutionResult {
  return programResolutionResult{imported: resolution}
}

func typeReferenceResolutionResult(resolution *module.ResolvedTypeReferenceDirective) programResolutionResult {
  return programResolutionResult{directive: resolution}
}

func (r programResolutionResult) fileName() tspath.RootedFilePath {
  if r.imported != nil {
    return r.imported.ResolvedFileName
  }
  if r.directive != nil {
    return r.directive.ResolvedFileName
  }
  return ""
}

func (r programResolutionResult) matches(other programResolutionResult) bool {
  if a, b := r.imported, other.imported; a != nil || b != nil {
    return a != nil && b != nil &&
      a.ResolvedFileName == b.ResolvedFileName &&
      a.ResolvedPath == b.ResolvedPath &&
      a.OriginalPath == b.OriginalPath &&
      a.Extension == b.Extension &&
      a.ResolvedUsingTsExtension == b.ResolvedUsingTsExtension &&
      a.ResolvedUsingExtraExtensions == b.ResolvedUsingExtraExtensions &&
      a.IsExternalLibraryImport == b.IsExternalLibraryImport &&
      a.IsCustomResolution == b.IsCustomResolution &&
      a.PackageId == b.PackageId &&
      a.AlternateResult == b.AlternateResult &&
      a.UnclaimedContentMapperFile == b.UnclaimedContentMapperFile &&
      slices.EqualFunc(a.ResolutionDiagnostics, b.ResolutionDiagnostics, ast.EqualDiagnostics)
  }
  a, b := r.directive, other.directive
  if a == nil || b == nil {
    return a == b
  }
  return a.Primary == b.Primary &&
    a.ResolvedFileName == b.ResolvedFileName &&
    a.ResolvedPath == b.ResolvedPath &&
    a.OriginalPath == b.OriginalPath &&
    a.PackageId == b.PackageId &&
    a.IsExternalLibraryImport == b.IsExternalLibraryImport &&
    slices.EqualFunc(a.ResolutionDiagnostics, b.ResolutionDiagnostics, ast.EqualDiagnostics)
}
