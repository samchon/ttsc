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
  "encoding/base64"
  "maps"
  "math"
  "reflect"
  "slices"
  "strings"
  "sync"
  "time"
  _ "unsafe"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/collections"
  innercompiler "github.com/microsoft/TypeScript/tsc/internal/compiler"
  "github.com/microsoft/TypeScript/tsc/internal/core"
  innerdiagnostics "github.com/microsoft/TypeScript/tsc/internal/diagnostics"
  "github.com/microsoft/TypeScript/tsc/internal/json"
  "github.com/microsoft/TypeScript/tsc/internal/locale"
  "github.com/microsoft/TypeScript/tsc/internal/module"
  innertsoptions "github.com/microsoft/TypeScript/tsc/internal/tsoptions"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"

  // Imported for EmitFreshWithBuildInfo below, and for the linknamed symbols
  // further down: compiling the package into every shim consumer is what makes
  // those references resolve.
  "github.com/microsoft/TypeScript/tsc/internal/execute/incremental"
)

// EmitFreshWithBuildInfo emits without a prior snapshot. All semantic findings
// count toward noEmitOnError, as in the 0.41.2 plugin API (#3503).
//
// @evidence contracts/common.md#principled-implementation A nil filter keeps the compiler's full diagnostic gate.
// @evidence contracts/common.md#clear-and-simple-design EmitFreshWithBuildInfoFiltered owns fresh emission.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The same emitter handles write failures for both entry points.
// @evidence contracts/common.md#meaningful-documentation The comment states the snapshot and error policy.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Program.Host and the supplied writer own output paths.
// @evidence contracts/performance.md#efficient-algorithms One fresh snapshot processes sources, diagnostics and emitted bytes.
// @evidence contracts/performance.md#reuse-equivalent-work The emitter uses the supplied Program without trusting a previous plugin run.
// @evidence contracts/performance.md#bound-retention-and-release-resources Snapshot state is local to the call. The caller owns the result.
func EmitFreshWithBuildInfo(ctx context.Context, program *Program, options EmitOptions) *EmitResult {
  return EmitFreshWithBuildInfoFiltered(ctx, program, options, nil)
}

// EmitFreshWithBuildInfoFiltered emits through a new upstream incremental wrapper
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
// "Fresh" means no previous snapshot is supplied.
// When upstream incremental-state tracking is enabled, initial construction
// tracks loaded files and makes their applicable output pending rather than
// reusing prior emit signatures or diagnostics. TargetSourceFile still selects
// single-file emission; noEmit/noEmitOnError, cancellation and blocked output
// retain their upstream behavior. A write failure of a whole-program emit is
// always reported, also where upstream would end the process. An eligible emit
// attempts pending build info, but a record is not guaranteed on every call.
// The supplied Program and context must be valid for this emit round. A plugin's
// output is not a pure function of the source text a build info records — it
// also depends on the plugin binary, its config file, and its contributors —
// so reusing a previous snapshot to skip a file would serve stale transformed
// output. Using a record to skip plugin effects requires a reuse identity that
// covers every relevant input and effect, not source text alone.
//
// A non-nil report selects the findings that close the noEmitOnError gate,
// as for EmitFromBuildInfoFiltered.
//
// @evidence contracts/common.md#principled-implementation A nil previous wrapper prevents reuse of old snapshot emit signatures/diagnostics and initializes applicable pending output under upstream emit controls; source-only prior state cannot establish plugin-effect equivalence.
// @evidence contracts/common.md#clear-and-simple-design One upstream incremental-program construction owns full emit and build-info output, avoiding a separate record serializer or a partially reused emit path.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Fresh emission is grounded in absent plugin identity in the snapshot key, not a blanket retry masking stale output; no fake build-info or consumer-specific cache key is introduced.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain the in-process build-info connection, fresh pending state, emit/cancellation/write limits and plugin-effect invalidation rather than unconditional output or incremental reuse.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This wrapper chooses snapshot reuse, while Program.Host and the upstream incremental emitter own native output-path and filesystem decisions.
// @evidence contracts/performance.md#efficient-algorithms The fresh wrapper reuses the checked Program but builds snapshot file hashes, references and semantic metadata; eligible output then incurs emission and additional build-info table traversal/JSON serialization. File, reference, source/output-byte and diagnostic populations drive this work. Delegating the actual engine avoids a separate record implementation, not those traversals; prior snapshot skipping is unsafe without plugin-equivalent inputs/effects.
// @evidence contracts/performance.md#reuse-equivalent-work The supplied checked Program is reused, while no previous incremental wrapper is admitted. Skipping effectful emission requires identity and invalidation covering all plugin/runtime/configuration/contributor dependencies and effects; quiet source text alone cannot authorize it.
// @evidence contracts/performance.md#bound-retention-and-release-resources The invocation acquires an incremental snapshot with file/reference/pending/diagnostic state plus temporary emission and build-info serialization storage. It retains the supplied Program while upstream work runs; returned results and WriteFile callback data may retain output or semantic references afterward. This adapter keeps no historical snapshot registry or independent running-task owner, and caller/host/upstream own result, callback and Program lifetimes on success, error or cancellation.
func EmitFreshWithBuildInfoFiltered(ctx context.Context, program *Program, options EmitOptions, report func([]*innerast.Diagnostic) []*innerast.Diagnostic) *EmitResult {
  state := ResidentDiagnostics{Report: report}
  result, _, _ := state.EmitWithBuildInfo(ctx, program, options, false, nil)
  return result
}

// EmitWithBuildInfo runs one incremental emit. Report selects the semantic
// findings that can block output. Set check to run Diagnostics first and
// return the combined findings and check count. A check consumes the state
// even on failure. Otherwise the emit starts fresh and returns only its result.
//
// A non-nil parsedNames restores the names resolved at load time and returns
// the function that reinstates the edits. This forces a fresh snapshot.
// Keep the trees exclusive to the compiler until writing starts (#3536).
//
// @evidence contracts/common.md#principled-implementation Snapshot construction, checking and the declaration gate share the parsed names. Their workers finish before the edits return for native emission.
// @evidence contracts/common.md#clear-and-simple-design Both emit entries use one boundary between the compiler's lookups and its writes.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The compiler resolves actual source names and writes the edited trees. Only the caller's diagnostic filter can withhold findings.
// @evidence contracts/common.md#meaningful-documentation The caller knows when state is consumed, what check returns and how long edits are suspended.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The host and compiler own native output paths.
// @evidence contracts/performance.md#efficient-algorithms One snapshot traverses loaded files and references. The driver swaps each renamed literal twice. Bypassing a repeated gate costs another build information encoding.
// @evidence contracts/performance.md#reuse-equivalent-work Diagnostics and the gate share one incremental wrapper. An unchecked emit starts fresh because source hashes cannot describe plugin effects.
// @evidence contracts/performance.md#bound-retention-and-release-resources Deferred calls restore edits and release checked state even on failure. Writers and results can retain their outputs.
func (state *ResidentDiagnostics) EmitWithBuildInfo(ctx context.Context, program *Program, options EmitOptions, check bool, parsedNames func() func()) (*EmitResult, []*innerast.Diagnostic, int) {
  return state.EmitWithDeclarationImports(ctx, program, program, options, check, parsedNames, nil)
}

// EmitWithDeclarationImports runs EmitWithBuildInfo with an optional
// declaration-only edit (#3544). After a successful gate, prepare may remove
// elided bindings from renamed imports needed for augmentations. Return nil
// for no change or a function that restores the bindings before script emit.
// Supply prepare only for a fresh snapshot with parsedNames.
//
// checking answers every question about the sources and program writes the
// output. They are one Program unless a plugin changed program's trees after
// parsing. Then checking holds the same texts, resolutions and options over
// trees nobody changed. The checker of an edited tree can miss the symbol of
// an inserted declaration (#3554). program still judges its own declarations.
// Two Programs share no SourceFile, so options then name no target files.
//
// @evidence contracts/common.md#principled-implementation The snapshot and the source checks read parsed trees. The declaration checks and both passes read what the plugins left. Only declaration output sees the prepared imports.
// @evidence contracts/common.md#clear-and-simple-design The driver owns plugin edits. The incremental wrapper owns pending outputs, changes its Program once and publishes only the final state.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Both passes use upstream emit and the same refusal handler without patching resolutions or declaration text.
// @evidence contracts/common.md#meaningful-documentation The caller knows what each Program answers, when to apply and withdraw edits and how to decline a split.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The native writer supplies all paths and distinguishes build information by metadata.
// @evidence contracts/performance.md#efficient-algorithms Only a mixed emit with declaration-only edits visits pending files twice and serializes an intermediate snapshot. Each artifact is emitted once.
// @evidence contracts/performance.md#reuse-equivalent-work Both passes consume pending work in one snapshot. The first pass keeps its declaration signatures for the second.
// @evidence contracts/performance.md#bound-retention-and-release-resources Deferred calls restore names, clauses and state on failure. The intermediate record is discarded before the script pass.
func (state *ResidentDiagnostics) EmitWithDeclarationImports(ctx context.Context, checking, program *Program, options EmitOptions, check bool, parsedNames, prepare func() func()) (*EmitResult, []*innerast.Diagnostic, int) {
  if check {
    // A refused write leaves the snapshot unusable (#2867).
    defer state.restore(nil)
    if parsedNames != nil {
      state.restore(nil)
    }
  }
  var inc *incremental.Program
  var diagnostics, gate []*innerast.Diagnostic
  var bypass bool
  func() {
    if parsedNames != nil {
      defer parsedNames()()
    }
    if check {
      diagnostics = state.Diagnostics(ctx, checking)
      // A syntax error and noCheck end the report before changes are compared.
      state.settleChanges(ctx)
      // A cold start resets signatures. Complete them after settling changes.
      inc = state.wrapper
      completeSerializedDeclarationSignatures(ctx, checking, inc)
    } else {
      inc = incremental.NewProgram(checking, nil, incremental.CreateHost(checking.Host()), time.Now, false)
    }
    separate := checking != program
    if separate {
      // Every stored result is keyed by path and stands for either Program.
      defer setWrappedProgram(inc, program)
    }
    settings := inc.Options()
    if settings.NoEmit.IsTrue() || !settings.NoEmitOnError.IsTrue() || state.Report == nil && parsedNames == nil && !separate {
      return
    }
    // A repeated gate would see rewritten names or count withheld findings.
    bypass = parsedNames != nil || separate
    gate = GetDiagnosticsOfAnyProgram(ctx, inc, options.TargetSourceFiles, !separate, inc.GetBindDiagnostics, func(ctx context.Context, file *innerast.SourceFile) []*innerast.Diagnostic {
      found := inc.GetSemanticDiagnostics(ctx, file)
      if state.Report == nil {
        return found
      }
      kept := state.Report(found)
      bypass = bypass || len(kept) != len(found)
      return kept
    })
    if separate && len(gate) == 0 && settings.GetEmitDeclarations() {
      setWrappedProgram(inc, program)
      gate = inc.GetDeclarationDiagnostics(ctx, nil)
    }
  }()
  if check && options.WriteFile != nil {
    options.WriteFile = withFileProofs(program, options.WriteFile)
  }
  result := emitAfterCheck(ctx, inc, options, gate, bypass, prepare)
  if !check {
    return result, nil, 0
  }
  if result != nil {
    diagnostics = append(diagnostics, result.Diagnostics...)
  }
  return result, SortAndDeduplicateDiagnostics(diagnostics), state.Checked()
}

// A withheld finding can hide declaration diagnostics. A late global can
// hide file errors (#3517). Keep the first gate's findings in either case.
//
// The option belongs to the emit state a build info records. It is off only
// after inc compared its options with the recorded ones, and the build info
// written meanwhile states it as on. Otherwise every second build would find
// the option changed and emit every file again.
func emitAfterCheck(ctx context.Context, inc *incremental.Program, options EmitOptions, gate []*innerast.Diagnostic, bypass bool, prepare func() func()) *EmitResult {
  if len(gate) != 0 || ctx.Err() != nil || inc.Options().NoEmit.IsTrue() {
    result, _ := emitPastRefusals(ctx, inc, options)
    if result != nil && len(gate) != 0 && !slices.Equal(gate, result.Diagnostics) {
      result.Diagnostics = SortAndDeduplicateDiagnostics(append(slices.Clone(result.Diagnostics), gate...))
    }
    return result
  }
  if !bypass {
    result, _ := emitPreparedPastRefusals(ctx, inc, options, prepare)
    return result
  }
  write := options.WriteFile
  if write == nil {
    write = func(name tspath.RootedFilePath, text string, _ *innercompiler.WriteFileData) error {
      return inc.Program().Host().FS().WriteFile(name, text)
    }
  }
  options.WriteFile = func(name tspath.RootedFilePath, text string, data *innercompiler.WriteFileData) error {
    if data != nil {
      if info, ok := data.BuildInfo.(*incremental.BuildInfo); ok && info.Options != nil {
        info.Options.Set("noEmitOnError", core.TSTrue)
        stated, err := json.Marshal(info)
        if err != nil {
          return err
        }
        text = string(stated)
      }
    }
    return write(name, text, data)
  }
  settings := inc.Options()
  settings.NoEmitOnError = core.TSFalse
  defer func() { settings.NoEmitOnError = core.TSTrue }()
  result, _ := emitPreparedPastRefusals(ctx, inc, options, prepare)
  return result
}

// emitPastRefusals is inc.Emit through a write callback that survives an output
// nobody can write, and reports whether there was one (samchon/ttsc#2867).
//
// Upstream's report of such an output names no file. When a declaration of the
// same source follows, upstream makes its signature from the reports so far and
// asks each for its file, on a goroutine whose panic nobody can recover. So the
// callback keeps a refusal to itself and the report is added to the result.
//
// inc does not know then what was left out. Its state must not be used again,
// and the build information is written empty, which every reader takes for none.
// The next build starts over and writes the output.
//
// Two changes of TypeScript-Go make this function unnecessary, both in
// internal/execute/incremental: diagnosticToStringBuilder (snapshot.go) has to
// accept a report without a file, and updateSnapshot (emitfileshandler.go) has
// to keep a file pending whose output was not written.
func emitPastRefusals(ctx context.Context, inc *incremental.Program, options EmitOptions) (result *EmitResult, refused bool) {
  return emitPreparedPastRefusals(ctx, inc, options, nil)
}

func emitPreparedPastRefusals(ctx context.Context, inc *incremental.Program, options EmitOptions, prepare func() func()) (result *EmitResult, refused bool) {
  write := options.WriteFile
  if write == nil {
    write = func(name tspath.RootedFilePath, text string, _ *innercompiler.WriteFileData) error {
      return inc.Program().Host().FS().WriteFile(name, text)
    }
  }
  var mutex sync.Mutex
  var reports []*innerast.Diagnostic
  unwritten := map[tspath.RootedFilePath]struct{}{}
  options.WriteFile = func(name tspath.RootedFilePath, text string, data *innercompiler.WriteFileData) error {
    if data.SourceFile == nil {
      // Build information comes after every output.
      if len(reports) == 0 {
        return write(name, text, data)
      }
      unwritten[name] = struct{}{}
      return write(name, "", &innercompiler.WriteFileData{})
    }
    err := write(name, text, data)
    if err == nil {
      return nil
    }
    mutex.Lock()
    defer mutex.Unlock()
    unwritten[name] = struct{}{}
    // Upstream names the output a map belongs to.
    output := tspath.RootedFilePath(strings.TrimSuffix(string(name), ".map"))
    reports = append(reports, innerast.NewCompilerDiagnostic(innerdiagnostics.Could_not_write_file_0_Colon_1, output, err.Error()))
    return nil
  }
  result = emitPending(ctx, inc, options, prepare)
  if len(reports) == 0 {
    return result, false
  }
  if result != nil {
    result.Diagnostics = SortAndDeduplicateDiagnostics(append(slices.Clone(result.Diagnostics), reports...))
    result.EmittedFiles = slices.DeleteFunc(result.EmittedFiles, func(name tspath.RootedFilePath) bool {
      _, left := unwritten[name]
      return left
    })
  }
  return result, true
}

// A declaration-only pass leaves the script bits pending in the same
// incremental wrapper. Keep refusals across both passes and withhold the
// intermediate record, including its name in the result (#3544).
func emitPending(ctx context.Context, inc *incremental.Program, options EmitOptions, prepare func() func()) *EmitResult {
  if prepare == nil || options.EmitOnly == EmitOnlyJs || ctx.Err() != nil {
    return inc.Emit(ctx, options)
  }
  restore := prepare()
  if restore == nil {
    return inc.Emit(ctx, options)
  }
  if options.EmitOnly != EmitAll || inc.Options().EmitDeclarationOnly.IsTrue() {
    defer restore()
    return inc.Emit(ctx, options)
  }
  declarations := func() *EmitResult {
    defer restore()
    var skipped tspath.RootedFilePath
    first := options
    first.EmitOnly = EmitOnlyDts
    first.WriteFile = func(name tspath.RootedFilePath, text string, data *innercompiler.WriteFileData) error {
      if data != nil && data.BuildInfo != nil {
        skipped = name
        return nil
      }
      return options.WriteFile(name, text, data)
    }
    result := inc.Emit(ctx, first)
    if skipped != "" {
      // Upstream cleared the pending flag when our writer returned success.
      // There may be no script update to set it again (#3555).
      snapshotOf(inc).buildInfoEmitPending.Store(true)
      if result != nil {
        result.EmittedFiles = slices.DeleteFunc(result.EmittedFiles, func(name tspath.RootedFilePath) bool { return name == skipped })
      }
    }
    return result
  }()
  if ctx.Err() != nil {
    return nil
  }
  options.EmitOnly = EmitOnlyJs
  scripts := inc.Emit(ctx, options)
  if ctx.Err() != nil {
    return nil
  }
  return innercompiler.CombineEmitResults([]*EmitResult{declarations, scripts})
}

// A decoded cache document can still contain invalid file numbers or null
// entries. TypeScript-Go indexes them while constructing its snapshot (#3227).
// Decline only the import. Checking and emitting run outside this boundary.
func readBuildInfoProgram(parsed *innertsoptions.ParsedCommandLine, reader incremental.BuildInfoReader, host innercompiler.CompilerHost) (program *incremental.Program) {
  defer func() {
    if recover() != nil {
      program = nil
    }
  }()
  return incremental.ReadBuildInfoProgram(parsed, reader, host)
}

// buildInfoPastRefusals declines unreadable diagnostics and any report of an
// output that could not be written. tsc repeats that report and never writes
// the output while its source stays the same (samchon/ttsc#2764).
type buildInfoPastRefusals struct {
  incremental.BuildInfoReader
}

func (r buildInfoPastRefusals) ReadBuildInfo(config *innertsoptions.ParsedCommandLine) *incremental.BuildInfo {
  info := r.BuildInfoReader.ReadBuildInfo(config)
  if info == nil || !info.IsValidVersion() {
    return nil
  }
  for _, stored := range info.SemanticDiagnosticsPerFile {
    // A lone file id records a file with no cached diagnostics yet.
    if stored == nil || stored.FileId == 0 && (stored.Diagnostics == nil || !readableDiagnostics(stored.Diagnostics.Diagnostics, false)) {
      return nil
    }
  }
  for _, stored := range info.EmitDiagnosticsPerFile {
    if stored == nil || !readableDiagnostics(stored.Diagnostics, true) {
      return nil
    }
  }
  return info
}

// Upstream resolves a diagnostic key only when displaying its message. Ask
// the same formatter inside readBuildInfoProgram's recovery boundary so bad
// keys, arguments and categories cannot escape in a lazy result (#3227).
func readableDiagnostics(stored []*incremental.BuildInfoDiagnostic, emit bool) bool {
  for _, diagnostic := range stored {
    // Only a write refusal has no location among top-level emit reports.
    if diagnostic == nil || emit && diagnostic.NoFile {
      return false
    }
    // Build information uses int, but core.NewTextRange narrows both ends
    // to int32. Preserve UndefinedTextRange for messages without a location.
    // The next Program supplies the actual file bounds (#3451).
    start, end := diagnostic.Pos, diagnostic.End
    if (start != -1 || end != -1) && (start < 0 || end < start || end > math.MaxInt32) {
      return false
    }
    diagnostic.Category.Name()
    // Repopulation can fall back to a serialized diagnostic without its
    // raw text. Display then needs a working key and arguments (#3555).
    if diagnostic.MessageText == "" || diagnostic.RepopulateInfo != nil {
      innerdiagnostics.Localize(locale.Default, nil, diagnostic.MessageKey, diagnostic.MessageArgs...)
    }
    if !readableDiagnostics(diagnostic.MessageChain, false) || !readableDiagnostics(diagnostic.RelatedInformation, false) {
      return false
    }
  }
  return true
}

// EmitFromBuildInfo checks and emits using the supplied build information.
// It returns the emit result, all diagnostics and the semantic check count.
// All semantic findings count toward noEmitOnError (#3503).
//
// @evidence contracts/common.md#principled-implementation A nil filter preserves the released unfiltered check and emit policy.
// @evidence contracts/common.md#clear-and-simple-design EmitFromBuildInfoFiltered owns restoration, checking and emission.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The shared path validates the supplied snapshot before reuse.
// @evidence contracts/common.md#meaningful-documentation The comment explains the results and diagnostic policy.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Parsed options and the compiler host own file identity.
// @evidence contracts/performance.md#efficient-algorithms The shared operation validates the record and checks affected files without an additional pass.
// @evidence contracts/performance.md#reuse-equivalent-work One incremental wrapper serves checking and emission.
// @evidence contracts/performance.md#bound-retention-and-release-resources No snapshot survives here. The caller owns returned diagnostics and output.
func EmitFromBuildInfo(ctx context.Context, program *Program, parsed *innertsoptions.ParsedCommandLine, buildInfoBytes []byte, options EmitOptions) (*EmitResult, []*innerast.Diagnostic, int) {
  return EmitFromBuildInfoFiltered(ctx, program, parsed, buildInfoBytes, options, nil)
}

// EmitFromBuildInfoFiltered runs upstream's incremental diagnostic and emit pipeline
// over program seeded with buildInfoBytes (previously serialized for parsed's
// TsBuildInfoFile). Corrupt, empty, foreign-version or option-mismatched build
// info falls back to a complete check and emit cleanly. ResidentDiagnostics
// takes the build info over, so what upstream alone would keep although a change
// outdated it is found and written again (samchon/ttsc#2913).
//
// Reading buildInfoBytes from memory keeps the transient build-info file out of
// the Program's observed host filesystem. A supplied writer receives a JSON
// record with optional spelling and binding evidence so a host may parse and
// relocate the document before returning it. Returns the emit result, sorted
// whole-program diagnostics and the exact number of files whose semantic
// diagnostics were computed in this call (0 when NoCheck is enabled).
//
// report, when not nil, returns the semantic findings the caller reports out of
// those it is given. The others do not close the noEmitOnError gate and hide no
// declaration diagnostic. The returned diagnostics may still hold them.
//
// @evidence contracts/common.md#principled-implementation Upstream decodes the build info and emits; ResidentDiagnostics runs upstream's affected-file walk and withdraws what the build info cannot prove for program.
// @evidence contracts/common.md#clear-and-simple-design The state every resident host uses reports, and one emit follows, so the rules of reuse have one owner.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Invalid or incompatible build info yields a nil old program so upstream performs a full check and emit instead of reusing partial state.
// @evidence contracts/common.md#meaningful-documentation Native prose states build-info seeding, who decides what is reused, observation isolation, fallback behavior and the exact meaning of the returned checked count.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Path resolution and output naming remain owned by parsed options, Program.Host and upstream incremental.Program.
// @evidence contracts/performance.md#efficient-algorithms Validates stored diagnostic trees and hashes loaded sources. Only an emitted record orders ambiguous bindings and the resulting proof digests. Matching evidence limits checking and emission to the files a change reaches.
// @evidence contracts/performance.md#reuse-equivalent-work Reuses upstream's per-file semantic diagnostics and emit state across processes under upstream's version, reference, signature and option proof and the state's own.
// @evidence contracts/performance.md#bound-retention-and-release-resources The state and its snapshot live only for this call; emitted files transfer through options.WriteFile and returned results belong to the caller.
func EmitFromBuildInfoFiltered(ctx context.Context, program *Program, parsed *innertsoptions.ParsedCommandLine, buildInfoBytes []byte, options EmitOptions, report func([]*innerast.Diagnostic) []*innerast.Diagnostic) (*EmitResult, []*innerast.Diagnostic, int) {
  state := ResidentDiagnostics{Report: report}
  if parsed != nil && len(buildInfoBytes) > 0 && parsed.CompilerOptions() != nil && parsed.CompilerOptions().TsBuildInfoFile != "" {
    reader := &bytesBuildInfoReader{data: buildInfoBytes}
    state.restore(readBuildInfoProgramFromBytes(parsed, program.Host(), parsed.CompilerOptions().TsBuildInfoFile, reader))
    state.proofs = reader.proofs
    // An emit can record stripped declarations even with binding evidence.
    state.plain = true
  }
  return state.EmitWithBuildInfo(ctx, program, options, true, nil)
}

// The runtime relocates this JSON object. Add the private payload to
// upstream's compact object without encoding the entire record again.
func withFileProofs(program *Program, write innercompiler.WriteFile) innercompiler.WriteFile {
  return func(name tspath.RootedFilePath, text string, data *innercompiler.WriteFileData) error {
    if data != nil && data.BuildInfo != nil && strings.HasSuffix(text, "}") {
      if packed := packedFileProofs(program); len(packed) != 0 {
        text = text[:len(text)-1] + `,"ttscFileProofs":"` + base64.StdEncoding.EncodeToString(packed) + `"}`
      }
    }
    return write(name, text, data)
  }
}

//go:linkname incrementalGetReferencedFiles github.com/microsoft/TypeScript/tsc/internal/execute/incremental.getReferencedFiles
func incrementalGetReferencedFiles(program *innercompiler.Program, file *innerast.SourceFile) *collections.Set[tspath.PathKey]

//go:linkname incrementalFileAffectsGlobalScope github.com/microsoft/TypeScript/tsc/internal/execute/incremental.fileAffectsGlobalScope
func incrementalFileAffectsGlobalScope(file *innerast.SourceFile) bool

// GetReferencedFilePaths adapts the upstream incremental reference set:
// import/re-export and string module-augmentation symbols' declaration files,
// path directives, resolved type directives and ambient-module declarations.
// It is not a transitive symbol-reachability closure or proof that every path
// is a loaded source. Extensionless path-directive adaptation below can also
// differ from the raw upstream build-info entry.
//
// The returned keys are tspath.PathKey values (case-canonicalized on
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
// @evidence contracts/portability.md#os-neutral-implementation Path identity uses the Program's own path keys and compiler path helpers, while project-reference redirects recover the loaded filename rather than inferring native case behavior from the OS.
// @evidence contracts/performance.md#efficient-algorithms Adaptation uses expected linear map/set processing in upstream reference count plus path-directive count, with path-text hashing/canonicalization and a bounded supported-extension search per unresolved directive. Before that, upstream obtains a checker and visits import/augmentation symbols, their declarations and ambient modules; semantic lookup, declaration parent walks and host/project-reference queries are additional delegated work, not bounded by the returned path count alone.
// @evidence contracts/performance.md#reuse-equivalent-work Loaded Program resolutions, sources and checker state are reused, while the reference set and adaptation maps are rebuilt per invocation. Upstream checker queries may populate semantic caches; this adapter coordinates no cross-Program cache or separate resolver producer.
// @evidence contracts/performance.md#bound-retention-and-release-resources Upstream acquires a file checker with a deferred release callback and may retain semantic state under its Program/checker owner. Reference, replacement and deduplication sets are invocation-local; returned slice/string ownership transfers to the caller and may share existing path backing storage. The bridge keeps no historical result registry.
func GetReferencedFilePaths(program *Program, file *innerast.SourceFile) []tspath.PathKey {
  return referencedPaths(program, file, incrementalGetReferencedFiles(program, file))
}

// referencedPaths adapts set, upstream's reference set of file in program, as
// GetReferencedFilePaths describes.
func referencedPaths(program *Program, file *innerast.SourceFile, set *collections.Set[tspath.PathKey]) []tspath.PathKey {
  if set == nil {
    return nil
  }
  resolvedPathReferences := make(map[tspath.PathKey]tspath.PathKey, len(file.ReferencedFiles))
  sourceDirectory := file.FileName().Directory()
  for _, reference := range file.ReferencedFiles {
    referencedFile := tspath.ToRootedFilePath(reference.FileName, sourceDirectory)
    if redirect := program.GetParseFileRedirect(referencedFile); redirect != "" {
      referencedFile = redirect
    }
    rawPath := program.PathKeyForFileName(referencedFile)
    if resolved := getSourceFileFromReference(program, file, reference); resolved != nil {
      resolvedPathReferences[rawPath] = resolved.PathKey()
    }
  }
  out := make([]tspath.PathKey, 0, set.Len())
  seen := collections.Set[tspath.PathKey]{}
  for path := range set.Keys() {
    if resolved := resolvedPathReferences[path]; resolved != "" {
      path = resolved
    }
    if seen.Has(path) {
      continue
    }
    seen.Add(path)
    out = append(out, path)
  }
  return out
}

// ProgramResolutions names the module and type-reference resolutions of one
// Program generation. A generation that replaced files in place shares them
// with its predecessor. Holding the value keeps the resolved names alive, not
// the Program or its files.
//
// @evidence contracts/common.md#principled-implementation The maps are the Program's own resolution results, so equality between two generations is a comparison of what the compiler resolved.
// @evidence contracts/common.md#clear-and-simple-design One value carries both resolution maps a reference can come from.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is resolved again and no path is guessed.
// @evidence contracts/common.md#meaningful-documentation Native prose states sharing between generations and what the value keeps alive.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The compiler produced every name; the value performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type declares data; its methods own the comparison.
// @evidence contracts/performance.md#reuse-equivalent-work Shared maps let a consumer keep everything it derived from unchanged resolutions.
// @evidence contracts/performance.md#bound-retention-and-release-resources A consumer holds one generation's maps and replaces them with the next.
type ProgramResolutions struct {
  modules        map[tspath.PathKey]module.ModeAwareCache[*module.ResolvedModule]
  typeReferences map[tspath.PathKey]module.ModeAwareCache[*module.ResolvedTypeReferenceDirective]
}

// ResolutionsOf returns program's resolutions.
//
// @evidence contracts/common.md#principled-implementation Reads the resolutions the Program recorded while it loaded.
// @evidence contracts/common.md#clear-and-simple-design One constructor pairs the two maps.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The compiler's accessors are used without copying or filtering.
// @evidence contracts/common.md#meaningful-documentation Native prose names the result.
// @evidenceExclude contracts/portability.md#os-neutral-implementation No native operation runs here.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant accessor reads.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The accessor makes no reuse decision.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources ProgramResolutions owns the retention statement.
func ResolutionsOf(program *Program) ProgramResolutions {
  return ProgramResolutions{modules: program.GetResolvedModules(), typeReferences: program.GetResolvedTypeReferenceDirectives()}
}

// Shared reports whether next is the same resolution result, as after an
// in-place replacement of a file that kept its imports.
//
// @evidence contracts/common.md#principled-implementation Upstream hands the same maps to a Program that reuses the structure, so map identity is the proof of reuse.
// @evidence contracts/common.md#clear-and-simple-design Two identities are compared.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Equal sizes are never taken for equal content.
// @evidence contracts/common.md#meaningful-documentation Native prose names the update that shares the result.
// @evidenceExclude contracts/portability.md#os-neutral-implementation No native operation runs here.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant pointer comparison.
// @evidence contracts/performance.md#reuse-equivalent-work A shared result needs no comparison per file.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The comparison retains nothing.
func (r ProgramResolutions) Shared(next ProgramResolutions) bool {
  return reflect.ValueOf(r.modules).UnsafePointer() == reflect.ValueOf(next.modules).UnsafePointer() &&
    reflect.ValueOf(r.typeReferences).UnsafePointer() == reflect.ValueOf(next.typeReferences).UnsafePointer()
}

// Same reports whether the file filed under path asks for the same names in
// next and keeps each resolution's target and TypeScript extension origin.
//
// @evidence contracts/common.md#principled-implementation Name and mode identify the lookup. The target alone cannot establish where a TypeScript extension came from.
// @evidence contracts/common.md#clear-and-simple-design One helper compares both maps.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A name missing on either side is a difference.
// @evidence contracts/common.md#meaningful-documentation Native prose defines the comparison.
// @evidenceExclude contracts/portability.md#os-neutral-implementation File names are the compiler's own spellings and are compared exactly, so another spelling is a difference.
// @evidence contracts/performance.md#efficient-algorithms One lookup per name the file asks for.
// @evidence contracts/performance.md#reuse-equivalent-work An unchanged file with the same resolutions keeps its references.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The comparison retains nothing.
func (r ProgramResolutions) Same(next ProgramResolutions, path tspath.PathKey) bool {
  return len(r.modules[path]) == len(next.modules[path]) &&
    len(r.typeReferences[path]) == len(next.typeReferences[path]) &&
    resolutionsAgree(r.modules[path], next.modules[path], resolvedModuleOutcome, true) &&
    resolutionsAgree(r.typeReferences[path], next.typeReferences[path], resolvedTypeReferenceName, true)
}

// SameBindings compares the targets of the names of a retained source. Use
// each generation's BoundReferences view when present. Details of a failed
// resolution can affect compiler diagnostics but bind no Program file.
//
// @evidence contracts/common.md#principled-implementation Every name and mode must resolve to the same file or be unbound in both generations.
// @evidence contracts/common.md#clear-and-simple-design The ordinary resolution comparison supplies the traversal.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Equal target sets cannot hide exchanged bindings.
// @evidence contracts/common.md#meaningful-documentation The comment distinguishes failed lookups from loaded targets.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The comparison uses the compiler's own file names.
// @evidence contracts/performance.md#efficient-algorithms One lookup per name.
// @evidence contracts/performance.md#reuse-equivalent-work A disk change outside the Program leaves the remaining bindings reusable.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The comparison retains nothing.
func (r ProgramResolutions) SameBindings(next ProgramResolutions, path tspath.PathKey) bool {
  return len(r.modules[path]) == len(next.modules[path]) &&
    len(r.typeReferences[path]) == len(next.typeReferences[path]) &&
    resolutionsAgree(r.modules[path], next.modules[path], resolvedModuleName, true) &&
    resolutionsAgree(r.typeReferences[path], next.typeReferences[path], resolvedTypeReferenceName, true)
}

// Agree reports whether each name the file filed under path asks for in both
// generations keeps its target and TypeScript extension origin. Names only one
// of them asks for are not compared.
//
// @evidence contracts/common.md#principled-implementation Unchanged imports can reach another file or start supplying an extension themselves. Either can change a diagnostic.
// @evidence contracts/common.md#clear-and-simple-design One helper compares both maps.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Unequal resolutions are never excused by an equal package name.
// @evidence contracts/common.md#meaningful-documentation Native prose states which names are left out.
// @evidenceExclude contracts/portability.md#os-neutral-implementation File names are the compiler's own spellings and are compared exactly, so another spelling is a difference.
// @evidence contracts/performance.md#efficient-algorithms One lookup per name the file asked for before.
// @evidence contracts/performance.md#reuse-equivalent-work The answer lets an edit that only adds an import keep its importers' results.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The comparison retains nothing.
func (r ProgramResolutions) Agree(next ProgramResolutions, path tspath.PathKey) bool {
  return resolutionsAgree(r.modules[path], next.modules[path], resolvedModuleOutcome, false) &&
    resolutionsAgree(r.typeReferences[path], next.typeReferences[path], resolvedTypeReferenceName, false)
}

// droppedTargets returns the files of program, which r describes, that the file
// filed under path reached through names it no longer asks for in next.
func (r ProgramResolutions) droppedTargets(next ProgramResolutions, program *Program, path tspath.PathKey) map[tspath.PathKey]struct{} {
  dropped := map[tspath.PathKey]struct{}{}
  add := func(target *innerast.SourceFile) {
    if target != nil {
      dropped[target.PathKey()] = struct{}{}
    }
  }
  for name, resolved := range r.modules[path] {
    if _, kept := next.modules[path][name]; !kept && resolvedModuleName(resolved) != "" {
      add(program.GetSourceFileForResolvedModule(resolved))
    }
  }
  for name, resolved := range r.typeReferences[path] {
    if _, kept := next.typeReferences[path][name]; !kept && resolvedTypeReferenceName(resolved) != "" {
      add(program.GetSourceFile(resolved.ResolvedFileName))
    }
  }
  return dropped
}

func resolutionsAgree[T any, R comparable](previous, next module.ModeAwareCache[T], outcome func(T) R, all bool) bool {
  for key, before := range previous {
    after, kept := next[key]
    if !kept && all || kept && outcome(before) != outcome(after) {
      return false
    }
  }
  return true
}

func resolvedModuleName(resolved *module.ResolvedModule) string {
  if resolved == nil {
    return ""
  }
  return string(resolved.ResolvedFileName)
}

// Keep the extension origin separate so comparing successful lookups needs
// no temporary strings, even for imports with explicit extensions (#3320).
type moduleOutcome struct {
  target                string
  tsExtensionFromImport bool
}

// Failed resolutions can still name hidden declarations or unmapped files.
func resolvedModuleOutcome(resolved *module.ResolvedModule) moduleOutcome {
  if name := resolvedModuleName(resolved); name != "" || resolved == nil {
    return moduleOutcome{target: name, tsExtensionFromImport: resolved != nil && resolved.ResolvedUsingTsExtension}
  }
  return moduleOutcome{target: "\x00" + string(resolved.AlternateResult) + "\x00" + string(resolved.UnclaimedContentMapperFile)}
}

func resolvedTypeReferenceName(resolved *module.ResolvedTypeReferenceDirective) string {
  if resolved == nil {
    return ""
  }
  return string(resolved.ResolvedFileName)
}

// GetResolvedReferences returns the Program files that file's imports, module
// augmentation names, type reference directives and path references resolve to,
// and whether one of them resolved to a file the Program does not hold. A file
// can appear more than once.
//
// Unlike GetReferencedFilePaths it asks no checker, so calls can run on any
// number of goroutines at once. It leaves out what only a checker adds: files
// that declare ambient modules and files that augment an imported module.
// Those affect files that name no reference to them, so a consumer that
// invalidates by reference has to treat them as program-wide anyway.
//
// @evidence contracts/common.md#principled-implementation Every edge is a resolution the Program recorded while loading, including the implicit JSX runtime and helper imports, with project-reference redirects followed by the compiler.
// @evidence contracts/common.md#clear-and-simple-design Three recorded sources of references feed one list; ordering and deduplication belong to the consumer that stores it.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The omitted program-wide files are stated rather than hidden, and no specifier is resolved by guessing.
// @evidence contracts/common.md#meaningful-documentation Native prose defines the included and omitted references, the missing-file answer and concurrent use.
// @evidence contracts/portability.md#os-neutral-implementation File lookup uses the Program's own path keys and redirects.
// @evidence contracts/performance.md#efficient-algorithms One map lookup per resolved name and per path reference, without a checker lock or symbol lookup.
// @evidence contracts/performance.md#reuse-equivalent-work Loaded resolutions are read; nothing is resolved again.
// @evidence contracts/performance.md#bound-retention-and-release-resources The returned slice belongs to the caller and names files the Program already holds.
func GetResolvedReferences(program *Program, file *innerast.SourceFile) (references []*innerast.SourceFile, missing bool) {
  references, missing, _ = ResolutionsOf(program).references(program, file, false)
  return references, missing
}

// BoundReferences reads the same references as GetResolvedReferences from
// program's resolutions. If a resolved name has no Program file, it also
// returns a view for this file alone that treats such names as unresolved.
// A nil view means the original maps already describe the bindings.
//
// @evidence contracts/common.md#principled-implementation Only a successful resolution with no loaded target after redirects is masked. The unchanged names and modes still distinguish exchanged targets.
// @evidence contracts/common.md#clear-and-simple-design The reference walk already knows whether the Program holds each target.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The Program owns target lookup. No extension decides whether the file was loaded.
// @evidence contracts/common.md#meaningful-documentation The caller uses the optional view only for this file.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The Program owns paths and redirects.
// @evidence contracts/performance.md#efficient-algorithms One reference walk and at most one shallow copy per affected name table of this file.
// @evidence contracts/performance.md#reuse-equivalent-work Every file with complete bindings uses the original maps.
// @evidence contracts/performance.md#bound-retention-and-release-resources The view holds only this file's resolution entries. The caller owns the returned files.
func (r ProgramResolutions) BoundReferences(program *Program, file *innerast.SourceFile) ([]*innerast.SourceFile, bool, *ProgramResolutions) {
  return r.references(program, file, true)
}

func (r ProgramResolutions) references(program *Program, file *innerast.SourceFile, mask bool) (references []*innerast.SourceFile, missing bool, view *ProgramResolutions) {
  add := func(target *innerast.SourceFile, name string) {
    if target != nil {
      references = append(references, target)
    } else if name != "" {
      missing = true
    }
  }
  path := file.PathKey()
  for key, resolved := range r.modules[path] {
    if name := resolvedModuleName(resolved); name != "" {
      target := program.GetSourceFileForResolvedModule(resolved)
      add(target, name)
      if mask && target == nil {
        if view == nil {
          view = &ProgramResolutions{modules: map[tspath.PathKey]module.ModeAwareCache[*module.ResolvedModule]{path: maps.Clone(r.modules[path])}}
        }
        view.modules[path][key] = nil
      }
    }
  }
  for key, resolved := range r.typeReferences[path] {
    if name := resolvedTypeReferenceName(resolved); name != "" {
      target := program.GetSourceFile(resolved.ResolvedFileName)
      if target == nil {
        if redirect := program.GetParseFileRedirect(resolved.ResolvedFileName); redirect != "" {
          target = program.GetSourceFile(redirect)
        }
      }
      add(target, name)
      if mask && target == nil {
        if view == nil {
          view = &ProgramResolutions{}
        }
        if view.typeReferences == nil {
          view.typeReferences = map[tspath.PathKey]module.ModeAwareCache[*module.ResolvedTypeReferenceDirective]{path: maps.Clone(r.typeReferences[path])}
        }
        view.typeReferences[path][key] = nil
      }
    }
  }
  if view != nil {
    if view.modules == nil && len(r.modules[path]) != 0 {
      view.modules = map[tspath.PathKey]module.ModeAwareCache[*module.ResolvedModule]{path: r.modules[path]}
    }
    if view.typeReferences == nil && len(r.typeReferences[path]) != 0 {
      view.typeReferences = map[tspath.PathKey]module.ModeAwareCache[*module.ResolvedTypeReferenceDirective]{path: r.typeReferences[path]}
    }
  }
  for _, reference := range file.ReferencedFiles {
    add(getSourceFileFromReference(program, file, reference), reference.FileName)
  }
  return references, missing, view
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
  referencedFile := tspath.ToRootedFilePath(reference.FileName, file.FileName().Directory())
  if referencedFile.HasExtension() {
    return nil
  }
  supportedExtensions := innertsoptions.GetSupportedExtensions(program.Options(), nil)
  supportedExtensions = innertsoptions.GetSupportedExtensionsWithJsonIfResolveJsonModule(program.Options(), supportedExtensions)
  for _, extension := range supportedExtensions[0] {
    outputPath := program.PathKeyForFileName(referencedFile.AppendSuffix(extension))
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
