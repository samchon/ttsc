// gen_shims:hand-maintained
//
// Parts of tsgo's own incremental engine (`tsc --incremental` semantics),
// exposed from internal/execute/incremental for the two things a ttsc host
// needs from it:
//
//   - the reference graph, so transform envelopes can carry the same
//     language-semantic input bound the compiler itself uses for invalidation:
//     per-file direct resolved references and the files that contribute to the
//     global scope;
//   - the build-information emit, so a host that constructs its Program
//     in-process still writes the `.tsbuildinfo` an `incremental` or
//     `composite` project asked for.
package compiler

import (
  "context"
  _ "unsafe"

  innerast "github.com/microsoft/typescript-go/internal/ast"
  "github.com/microsoft/typescript-go/internal/collections"
  innercompiler "github.com/microsoft/typescript-go/internal/compiler"
  innertsoptions "github.com/microsoft/typescript-go/internal/tsoptions"
  "github.com/microsoft/typescript-go/internal/tspath"

  // Imported for EmitFreshWithBuildInfo below, and for the linknamed symbols
  // further down: compiling the package into every shim consumer is what makes
  // those references resolve.
  "github.com/microsoft/typescript-go/internal/execute/incremental"
)

// EmitFreshWithBuildInfo emits through a new upstream incremental wrapper
// around the supplied checked Program, with no previous wrapper/snapshot.
// Its build-information format and candidate location come from upstream
// snapshot serialization and outputpaths.GetBuildInfoFileName.
//
// This is the emit half of `tsc.go::performIncrementalCompilation`, which the
// tsgo CLI takes whenever `CompilerOptions.IsIncremental()`. A host that builds
// its Program in-process (ttsc's driver, and therefore every plugin sidecar
// emitting through it) never reaches that CLI path, so without this the build
// information is silently dropped even though the options parsed cleanly.
//
// "Fresh" in EmitFreshWithBuildInfo means no previous snapshot is supplied.
// When upstream incremental-state tracking is enabled, initial construction
// tracks loaded files and makes their applicable output pending rather than
// reusing prior emit signatures or diagnostics. TargetSourceFile still selects
// single-file emission; noEmit/noEmitOnError, cancellation, blocked output and
// write failure retain their upstream behavior. A whole-program eligible emit
// attempts pending build info, but a record is not guaranteed on every call.
// The supplied Program and context must be valid for this emit round. A plugin's
// output is not a pure function of the source text a build info records — it
// also depends on the plugin binary, its config file, and its contributors —
// so reusing a previous snapshot to skip a file would serve stale transformed
// output. Using a record to skip plugin effects requires a reuse identity that
// covers every relevant input and effect, not source text alone.
//
// @evidence contracts/common.md#principled-implementation A nil previous wrapper prevents reuse of old snapshot emit signatures/diagnostics and initializes applicable pending output under upstream emit controls; source-only prior state cannot establish plugin-effect equivalence.
// @evidence contracts/common.md#clear-and-simple-design One upstream incremental-program construction owns full emit and build-info output, avoiding a separate record serializer or a partially reused emit path.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Fresh emission is grounded in absent plugin identity in the snapshot key, not a blanket retry masking stale output; no fake build-info or consumer-specific cache key is introduced.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain the in-process build-info connection, fresh pending state, emit/cancellation/write limits and plugin-effect invalidation rather than unconditional output or incremental reuse.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This wrapper chooses snapshot reuse, while Program.Host and the upstream incremental emitter own native output-path and filesystem decisions.
// @evidence contracts/performance.md#efficient-algorithms The fresh wrapper reuses the checked Program but builds snapshot file hashes, references and semantic metadata; eligible output then incurs emission and additional build-info table traversal/JSON serialization. File, reference, source/output-byte and diagnostic populations drive this work. Delegating the actual engine avoids a separate record implementation, not those traversals; prior snapshot skipping is unsafe without plugin-equivalent inputs/effects.
// @evidence contracts/performance.md#reuse-equivalent-work The supplied checked Program is reused, while no previous incremental wrapper is admitted. Skipping effectful emission requires identity and invalidation covering all plugin/runtime/configuration/contributor dependencies and effects; quiet source text alone cannot authorize it.
// @evidence contracts/performance.md#bound-retention-and-release-resources The invocation acquires an incremental snapshot with file/reference/pending/diagnostic state plus temporary emission and build-info serialization storage. It retains the supplied Program while upstream work runs; returned results and WriteFile callback data may retain output or semantic references afterward. This adapter keeps no historical snapshot registry or independent running-task owner, and caller/host/upstream own result, callback and Program lifetimes on success, error or cancellation.
func EmitFreshWithBuildInfo(ctx context.Context, program *Program, options EmitOptions) *EmitResult {
  incrementalProgram := incremental.NewProgram(
    program,
    nil,
    incremental.CreateHost(program.Host()),
    false,
  )
  return incrementalProgram.Emit(ctx, options)
}

// IncrementalProgram is upstream's incremental wrapper around one Program: the
// per-file semantic diagnostics and reference map that `tsc --watch` carries
// from one cycle's Program to the next.
//
// @evidence contracts/common.md#principled-implementation The alias names upstream's own incremental Program, so reuse semantics stay upstream's.
// @evidence contracts/common.md#clear-and-simple-design One alias, produced only by NewIncrementalProgram.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No wrapper type re-implements upstream state.
// @evidence contracts/common.md#meaningful-documentation Native prose names what the wrapper carries between generations.
// @evidenceExclude contracts/portability.md#os-neutral-implementation A type alias performs no operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms A type alias performs no operation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work NewIncrementalProgram owns reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources NewIncrementalProgram documents what a wrapper retains.
type IncrementalProgram = incremental.Program

// NewIncrementalProgram wraps program for diagnostics, carrying previous's
// per-file semantic diagnostics wherever upstream proves the file unaffected,
// as `tsc --watch` does for each new Program (internal/execute/watcher.go).
// A nil previous computes every file. A resident check host passes the wrapper
// of its last cycle so an edit re-checks only the files the reference map and
// declaration signatures mark affected (samchon/ttsc#2011).
//
// Reuse requires that each SourceFile's text is what the compiler parsed: a
// host whose plugins mutate ASTs before checking must pass a nil previous.
// Upstream compares the option set and file versions itself and discards
// state that no longer applies. These generations compute every file, so
// their report equals a cold check (#2011):
//
//   - one under assumeChangesOnlyAffectDirectDependencies, where upstream
//     stops at direct importers by design;
//   - one after a previous answer that stopped at syntactic or option
//     diagnostics: reading its semantic diagnostics checks its affected files
//     in its checker, where TypeScript-Go 7.0 finds a global diagnostic too
//     late to report it;
//   - one after a previous generation that reported a global diagnostic, such
//     as a missing global type: only the checker that looked the type up
//     reports it, and the file that did may not be checked again;
//   - one in which a global script is added or removed, or a file whose text
//     changed affects the global scope before or after the edit: 7.0
//     invalidates the files that use its globals in none of these cases,
//     which 7.1 does;
//   - one in which a JSON file's text changed: 7.0 signs it by its
//     declaration, which keeps its shape through value edits, where 7.1 signs
//     it by version;
//   - one in which a file re-parsed with unchanged text owns a diagnostic:
//     upstream keeps it, naming the previous SourceFile;
//   - one in which a file that moved holds related information of another
//     file's diagnostic: upstream reuses that diagnostic when the change left
//     the declarations alone, and its location would name the old text.
//
// @evidence contracts/common.md#principled-implementation Upstream's own watch construction decides affected files from file versions, references and declaration signatures, and discards previous state under changed options. The adapter withholds the previous wrapper where upstream reuse would diverge from a cold check: assumeChangesOnlyAffectDirectDependencies, deferred global diagnostics, a previous answer that stopped before the semantic stage, the 7.0 global-scope and JSON-signature gaps, a re-parsed file that owns diagnostics, and related information located in a file that moved.
// @evidence contracts/common.md#clear-and-simple-design One constructor with the upstream host adapter that EmitFreshWithBuildInfo already uses.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No file is skipped by path, project or expected result; AST-mutating hosts are documented to pass nil, which computes every file.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state the watch semantics, the nil case, the parsed-text premise and the issue that introduced the wrapper.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Construction runs no filesystem or process operation of its own; Program.Host owns native paths.
// @evidence contracts/performance.md#efficient-algorithms The reuse guard reads the previous answer's cached syntactic, option and global diagnostics, compares each file's SourceFile identity, reads text and global-scope classification only for an added or replaced file, scans the previous files once for a deleted global script, and, when a file was replaced, walks the previous generation's semantic diagnostics and their related information once; that walk checks only files the previous answer left unchecked. Construction hashes each file version and copies the previous snapshot's reusable entries; diagnostics then check only unhashed or affected files instead of the whole Program.
// @evidence contracts/performance.md#reuse-equivalent-work Semantic diagnostics are reused per unaffected file under upstream's version, reference and signature proof, which equals what upstream tsc --watch reuses.
// @evidence contracts/performance.md#bound-retention-and-release-resources The wrapper retains program and a snapshot of per-file versions, references and diagnostics, and keeps no pointer to previous. A caller holding the latest wrapper keeps that wrapper's Program, checked checkers included, reachable until it builds the next wrapper.
func NewIncrementalProgram(program *Program, previous *IncrementalProgram) *IncrementalProgram {
  if previous != nil && !incrementalStateReusable(program, previous) {
    previous = nil
  }
  return incremental.NewProgram(program, previous, incremental.CreateHost(program.Host()), false)
}

// incrementalStateReusable reports whether program may reuse previous's
// per-file semantic diagnostics; see NewIncrementalProgram.
func incrementalStateReusable(program *Program, previous *IncrementalProgram) bool {
  // Upstream stops at direct importers by design under this option, where a
  // cold check does not.
  if program.Options().AssumeChangesOnlyAffectDirectDependencies.IsTrue() {
    return false
  }
  ctx := context.Background()
  // A previous answer that stopped at syntactic or option diagnostics never
  // checked; reading its semantic diagnostics below checks its affected files
  // in its checker, and a global diagnostic found there comes too late for
  // TypeScript-Go 7.0 to report.
  if len(previous.GetSyntacticDiagnostics(ctx, nil)) != 0 ||
    len(previous.GetProgramDiagnostics()) != 0 ||
    len(previous.GetGlobalDiagnostics(ctx)) != 0 {
    return false
  }
  prior := previous.GetProgram()
  // Each previous SourceFile the new Program replaced, and whether it was
  // re-parsed with the same text: upstream re-checks a file whose text moved
  // and keeps the diagnostics of one whose text did not.
  moved := make(map[*innerast.SourceFile]bool)
  for _, file := range program.GetSourceFiles() {
    old := prior.GetSourceFileByPath(file.Path())
    if old == file {
      continue
    }
    // TypeScript-Go 7.0 invalidates the files that use a global script's
    // globals neither when one is added or its declarations change (it
    // computes the list of all files and drops it) nor when one stops
    // affecting the global scope; 7.1 does.
    if old == nil {
      if FileAffectsGlobalScope(file) {
        return false
      }
      continue
    }
    sameText := old.Text() == file.Text()
    if !sameText {
      if FileAffectsGlobalScope(old) || FileAffectsGlobalScope(file) {
        return false
      }
      // 7.0 signs a JSON file by its declaration, which keeps its shape
      // through any value edit after the first; 7.1 signs it by version.
      if innerast.IsJsonSourceFile(old) {
        return false
      }
    }
    moved[old] = sameText
  }
  // 7.0 stops at the first deleted file when it invalidates for a deleted
  // global script.
  for _, old := range prior.GetSourceFiles() {
    if program.GetSourceFileByPath(old.Path()) == nil && FileAffectsGlobalScope(old) {
      return false
    }
  }
  if len(moved) == 0 {
    return true
  }
  for _, diagnostic := range previous.GetSemanticDiagnostics(ctx, nil) {
    if sameText, own := moved[diagnostic.File()]; own {
      // A kept diagnostic of a re-parsed file names its previous SourceFile.
      if sameText {
        return false
      }
      continue
    }
    // A reused diagnostic of an unchanged file locates its related
    // information in the previous text of a file that moved.
    if relatesToAny(diagnostic.RelatedInformation(), moved) {
      return false
    }
  }
  return true
}

// relatesToAny reports whether any related information, at any depth, is
// located in one of files.
func relatesToAny(related []*innerast.Diagnostic, files map[*innerast.SourceFile]bool) bool {
  for _, information := range related {
    if _, hit := files[information.File()]; hit {
      return true
    }
    if relatesToAny(information.RelatedInformation(), files) {
      return true
    }
  }
  return false
}

//go:linkname incrementalGetReferencedFiles github.com/microsoft/typescript-go/internal/execute/incremental.getReferencedFiles
func incrementalGetReferencedFiles(program *innercompiler.Program, file *innerast.SourceFile) *collections.Set[tspath.Path]

//go:linkname incrementalFileAffectsGlobalScope github.com/microsoft/typescript-go/internal/execute/incremental.fileAffectsGlobalScope
func incrementalFileAffectsGlobalScope(file *innerast.SourceFile) bool

// GetReferencedFilePaths adapts the upstream incremental reference set:
// import/re-export and string module-augmentation symbols' declaration files,
// path directives, resolved type directives and ambient-module declarations.
// It is not a transitive symbol-reachability closure or proof that every path
// is a loaded source. Extensionless path-directive adaptation below can also
// differ from the raw upstream build-info entry.
//
// The returned strings are tspath.Path values (case-canonicalized on
// case-insensitive filesystems); map them back to real file names through
// Program.GetSourceFileByPath when the original spelling matters.
// Extensionless path references are replaced with the source file Program
// actually loaded because the upstream incremental helper retains their raw
// directive path instead of the selected extension-bearing path.
// Program and file must be nonnil and belong to the same loaded program.
// Returned order follows the compiler's reference set; it is not sorted.
//
// @evidence contracts/common.md#principled-implementation Upstream's semantic reference set is combined with the same program's resolved path directives, replacing extensionless raw paths with loaded source identities and deduplicating canonical paths; project-reference redirects use the program's actual declaration-to-source mapping.
// @evidence contracts/common.md#clear-and-simple-design The exported function owns reference-set adaptation while a private helper resolves resident and virtual declaration sources through one program context.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The extra project-reference lookup addresses supported unbuilt declaration outputs using compiler redirects and supported extensions, rather than guessing filenames or special-casing projects.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs identify reference categories, canonical spelling, extension replacement, same-program premises and unsorted output with descriptive text separate from tags.
// @evidence contracts/portability.md#os-neutral-implementation Path identity uses Program.UseCaseSensitiveFileNames and compiler path helpers, while project-reference redirects recover the loaded filename rather than inferring native case behavior from the OS.
// @evidence contracts/performance.md#efficient-algorithms Adaptation uses expected linear map/set processing in upstream reference count plus path-directive count, with path-text hashing/canonicalization and a bounded supported-extension search per unresolved directive. Before that, upstream obtains a checker and visits import/augmentation symbols, their declarations and ambient modules; semantic lookup, declaration parent walks and host/project-reference queries are additional delegated work, not bounded by the returned path count alone.
// @evidence contracts/performance.md#reuse-equivalent-work Loaded Program resolutions, sources and checker state are reused, while the reference set and adaptation maps are rebuilt per invocation. Upstream checker queries may populate semantic caches; this adapter coordinates no cross-Program cache or separate resolver producer.
// @evidence contracts/performance.md#bound-retention-and-release-resources Upstream acquires a file checker with a deferred release callback and may retain semantic state under its Program/checker owner. Reference, replacement and deduplication sets are invocation-local; returned slice/string ownership transfers to the caller and may share existing path backing storage. The bridge keeps no historical result registry.
func GetReferencedFilePaths(program *Program, file *innerast.SourceFile) []string {
  set := incrementalGetReferencedFiles(program, file)
  if set == nil {
    return nil
  }
  resolvedPathReferences := make(map[tspath.Path]tspath.Path, len(file.ReferencedFiles))
  sourceDirectory := tspath.GetDirectoryPath(file.FileName())
  for _, reference := range file.ReferencedFiles {
    referencedFile := reference.FileName
    if redirect := program.GetParseFileRedirect(referencedFile); redirect != "" {
      referencedFile = redirect
    }
    rawPath := tspath.ToPath(referencedFile, sourceDirectory, program.UseCaseSensitiveFileNames())
    if resolved := getSourceFileFromReference(program, file, reference); resolved != nil {
      resolvedPathReferences[rawPath] = resolved.Path()
    }
  }
  out := make([]string, 0, set.Len())
  seen := collections.Set[tspath.Path]{}
  for path := range set.Keys() {
    if resolved := resolvedPathReferences[path]; resolved != "" {
      path = resolved
    }
    if seen.Has(path) {
      continue
    }
    seen.Add(path)
    out = append(out, string(path))
  }
  return out
}

// getSourceFileFromReference extends TypeScript-Go's resident-file lookup with
// the virtual declaration outputs its project-reference filesystem accepts.
// The upstream helper cannot see an unbuilt output in Program.filesByPath, but
// the project-reference mapper retains the output-to-source redirect that made
// the reference valid while the Program was loaded.
func getSourceFileFromReference(program *Program, file *innerast.SourceFile, reference *innerast.FileReference) *innerast.SourceFile {
  if resolved := program.GetSourceFileFromReference(file, reference); resolved != nil {
    return resolved
  }
  referencedFile := tspath.ResolvePath(tspath.GetDirectoryPath(file.FileName()), reference.FileName)
  if tspath.HasExtension(referencedFile) {
    return nil
  }
  supportedExtensions := innertsoptions.GetSupportedExtensions(program.Options(), nil)
  supportedExtensions = innertsoptions.GetSupportedExtensionsWithJsonIfResolveJsonModule(program.Options(), supportedExtensions)
  for _, extension := range supportedExtensions[0] {
    outputPath := tspath.ToPath(referencedFile+extension, program.GetCurrentDirectory(), program.UseCaseSensitiveFileNames())
    redirect := program.GetProjectReferenceFromOutputDts(outputPath)
    if redirect == nil {
      continue
    }
    if source := program.GetSourceFile(redirect.Source); source != nil {
      return source
    }
  }
  return nil
}

// FileAffectsGlobalScope reports the upstream incremental engine's global
// impact classification, first ensuring the source file is bound. A global
// augmentation is true; otherwise external/CommonJS modules and JSON are false.
// A remaining script is true only when it has a statement other than a
// string-literal-named module declaration. Empty or ambient-external-only
// scripts are not automatically global-impact files.
// file must be a nonnil compiler source file.
//
// @evidence contracts/common.md#principled-implementation The wrapper delegates the pinned incremental engine's global-scope predicate, preserving the same distinction used for program-wide semantic invalidation.
// @evidence contracts/common.md#clear-and-simple-design One predicate exposes compiler-owned classification without an independent global-scope analysis.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No path, project name or expected invalidation result is special-cased; the foreign predicate remains unchanged.
// @evidence contracts/common.md#meaningful-documentation Native prose states binding, augmentation/module/JSON/script distinctions, empty/ambient-only limits and the nonnil source-file premise without certifying every edit's runtime invalidation result.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Global-scope syntax classification has no native filesystem or process boundary.
// @evidenceExclude contracts/performance.md#efficient-algorithms Upstream binding and global-impact classification own their algorithms: an unbound file can incur AST binding, then augmentation/statement scans short-circuit according to the classification. This direct bridge chooses no independent traversal or impact analysis.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Upstream IsBound/BindOnce and its binder pool own binding reuse; this bridge coordinates no separate impact-result cache or cross-generation producer/invalidation policy.
// @evidence contracts/performance.md#bound-retention-and-release-resources Binding can acquire a pooled binder and populate source-owned symbols, flow and classification state; its defer returns and resets the binder while that bound AST state survives under the file owner. The bridge returns only a boolean and keeps no independent state registry or handle, but does not equate that with absence of delegated retention.
func FileAffectsGlobalScope(file *innerast.SourceFile) bool {
  return incrementalFileAffectsGlobalScope(file)
}
