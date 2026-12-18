// gen_shims:hand-maintained
//
// Resident whole-Program diagnostics over tsgo's incremental engine: the state
// a host carries from one Program generation to the next so an edit checks only
// the files it affects.
package compiler

import (
  "context"
  "fmt"
  "iter"
  "reflect"
  "sync"
  "time"
  "unsafe"
  "weak"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/collections"
  innercompiler "github.com/microsoft/TypeScript/tsc/internal/compiler"
  innercore "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/execute/incremental"
  innertsoptions "github.com/microsoft/TypeScript/tsc/internal/tsoptions"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// ResidentDiagnostics answers the whole-Program diagnostics of each Program
// generation a resident host loads, carrying upstream's per-file results from
// one generation to the next as `tsc --watch` does. The zero value has no
// previous generation, so its first answer checks every file. A host keeps one
// value per project, copies it into a Program that replaces the previous one,
// and clears it by assigning the zero value.
//
// Upstream decides which files an edit affects, from file versions, references
// and declaration signatures. Four of its decisions need help from outside,
// because its source stays unmodified:
//
//   - A loaded file's recorded signature is its text hash, which never equals
//     a declaration signature, so the first edit of a file would check every
//     transitive importer. Before a file's old text is dropped, its declaration
//     signature is computed on the generation that still holds it.
//   - An unaffected file's diagnostics are copied with the SourceFiles they were
//     computed against. A diagnostic that names a file this generation replaced
//     is dropped before the query, so only the file that owns it is checked
//     again.
//   - TypeScript 7.0 does not mark every file affected when a file that affects
//     the global scope changes its declarations. Such a change starts over.
//   - A generation whose query stopped at a syntax error never compared its
//     changes. They stay pending here until a later generation compares them.
//
// Reuse requires that each SourceFile's text is what the compiler parsed: a
// host whose plugins mutate ASTs before checking must use a zero value for
// every generation. A value is not safe for concurrent use.
//
// @evidence contracts/common.md#principled-implementation Upstream's own watch construction decides affected files; the state only completes the signatures it compares, removes results computed against replaced SourceFiles and withdraws reuse after a global declaration change.
// @evidence contracts/common.md#clear-and-simple-design One value owns the wrapper, its pending changes and its counters, so every resident host follows the same rules through one method.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No file is skipped by path, project or expected result, and the upstream engine is not modified or re-implemented.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs state ownership, the zero value, the four upstream decisions that need completion and the parsed-text premise.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The state performs no filesystem or process operation; path keys come from the compiler.
// @evidenceExclude contracts/performance.md#efficient-algorithms Diagnostics owns the processing strategy.
// @evidence contracts/performance.md#reuse-equivalent-work Per-file semantic and declaration diagnostics move between generations under upstream's version, reference and signature proof.
// @evidence contracts/performance.md#bound-retention-and-release-resources The state keeps one generation's Program, checkers included, until the next generation's wrapper is built; pending global changes hold path keys and hashes only.
type ResidentDiagnostics struct {
  // BeforeQuery, when set, runs after the new generation's wrapper replaced the
  // previous one and before any file is checked. Nothing the state owns reaches
  // the previous Program from then on.
  BeforeQuery func()

  wrapper *incremental.Program
  // globals maps each file that affects the global scope, before or after a
  // change nothing has compared yet, to the signature the stored diagnostics
  // were computed against.
  globals map[tspath.PathKey]string
  // restart withdraws every stored result at the next comparison.
  restart bool
  checked int
  whole   bool
  // settled is the generation whose changes the latest comparison settled and
  // base the one it compared against. moved holds the files whose declarations
  // differ between the two.
  settled, base weak.Pointer[Program]
  moved         map[tspath.PathKey]struct{}
}

// Checked returns how many files the latest Diagnostics call type-checked. A
// call that stopped before the semantic stage checked none.
//
// @evidence contracts/common.md#principled-implementation The number is the count of files without a stored result when the semantic query started, which is the set upstream checks.
// @evidence contracts/common.md#clear-and-simple-design One accessor over the value Diagnostics recorded.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The count comes from upstream's result map, not from an estimate over changed paths.
// @evidence contracts/common.md#meaningful-documentation Native prose defines the count and the stopped query.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Reading a field performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant field read.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The accessor makes no reuse decision.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The accessor retains nothing.
func (s *ResidentDiagnostics) Checked() int { return s.checked }

// CheckedWholeProgram reports whether the latest Diagnostics call had no stored
// result to reuse, because it answered a first generation or because a global
// declaration changed.
//
// @evidence contracts/common.md#principled-implementation The flag is recorded where reuse is withdrawn, so it names the cause rather than inferring it from a count.
// @evidence contracts/common.md#clear-and-simple-design One accessor over the value Diagnostics recorded.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No threshold or project size stands in for the recorded decision.
// @evidence contracts/common.md#meaningful-documentation Native prose names both causes.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Reading a field performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant field read.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The accessor makes no reuse decision.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The accessor retains nothing.
func (s *ResidentDiagnostics) CheckedWholeProgram() bool { return s.whole }

// MovedDeclarations returns the files of the latest checked generation whose
// declaration output differs from base's, and whether that is known. It is
// known only when the latest comparison ran between base and that generation
// and kept stored results. A file that is absent from the result, and from
// base, is new. A file whose text and declarations are the same can still have
// references that resolve elsewhere, which the caller compares itself.
//
// The caller must not modify the result.
//
// @evidence contracts/common.md#principled-implementation The set is what upstream's own signature comparison decided for exactly the two generations the caller names; any other pair is reported as unknown.
// @evidence contracts/common.md#clear-and-simple-design A consumer that invalidates by declarations reads one decision instead of emitting every declaration again.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An unmatched base never falls back to a partial set.
// @evidence contracts/common.md#meaningful-documentation Native prose defines the two generations, the unknown answer, new files and the part the caller compares.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Comparing generation identities performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Constant comparison over recorded state.
// @evidence contracts/performance.md#reuse-equivalent-work The diagnostic query already computed these signatures; the caller adds no emit.
// @evidence contracts/performance.md#bound-retention-and-release-resources The generations are weak and the set holds one key per changed file until the next comparison.
func (s *ResidentDiagnostics) MovedDeclarations(base weak.Pointer[Program]) (map[tspath.PathKey]struct{}, bool) {
  if s.base != base || s.base == (weak.Pointer[Program]{}) {
    return nil, false
  }
  return s.moved, true
}

// Diagnostics returns program's raw whole-Program report, equal to a cold
// load's, and makes program the generation the next call reuses. Every
// SourceFile the report names is program's own. The previous generation is
// released before the query, so its checkers are collectable while program is
// checked.
//
// A query that stops before the semantic stage keeps program's wrapper, whose
// pending changes the next generation compares.
//
// @evidence contracts/common.md#principled-implementation Missing signatures are completed on the generation that still holds the old text, the wrapper replaces its predecessor before checking, and results naming replaced files are removed inside the semantic stage, so upstream checks exactly the remaining files once.
// @evidence contracts/common.md#clear-and-simple-design Construction, comparison and query are three steps over one wrapper, with upstream's own stage order around them.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A freshly computed diagnostic is never checked again whatever file it names, and no code, message or path is special-cased.
// @evidence contracts/common.md#meaningful-documentation Native prose states the cold-load equality, the release order and the stopped query.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Path keys come from the compiler's own SourceFiles; no native operation runs here.
// @evidence contracts/performance.md#efficient-algorithms Upstream hashes every file's text and resolves its references per generation; this adds one pointer comparison per file, one declaration emit per first-edited file and one lookup per SourceFile a stored diagnostic names.
// @evidence contracts/performance.md#reuse-equivalent-work Every stored result upstream proves current is reused unless it names a replaced file or a global declaration changed, and neither case runs a second query.
// @evidence contracts/performance.md#bound-retention-and-release-resources The previous wrapper becomes unreachable from the state before checking starts; the returned slice belongs to the caller.
func (s *ResidentDiagnostics) Diagnostics(ctx context.Context, program *Program) []*innerast.Diagnostic {
  s.advance(ctx, program)
  s.checked, s.whole = 0, false
  if s.BeforeQuery != nil {
    s.BeforeQuery()
  }
  wrapper := s.wrapper
  return GetDiagnosticsOfAnyProgram(ctx, wrapper, nil, false, wrapper.GetBindDiagnostics, func(ctx context.Context, file *innerast.SourceFile) []*innerast.Diagnostic {
    s.compare(ctx)
    return wrapper.GetSemanticDiagnostics(ctx, file)
  })
}

// advance wraps program over the current generation and replaces it.
func (s *ResidentDiagnostics) advance(ctx context.Context, program *Program) {
  previous := s.wrapper
  if previous != nil && previous.GetProgram() == program {
    return
  }
  if previous == nil {
    s.restart = true
  } else if !innertsoptions.CompilerOptionsAffectSemanticDiagnostics(previous.Options(), program.Options()) {
    s.recordDeclarationSignatures(ctx, program, previous)
  }
  s.wrapper = incremental.NewProgram(program, previous, incremental.CreateHost(program.Host()), time.Now, false)
  if previous != nil {
    s.trackGlobals(snapshotOf(previous), snapshotOf(s.wrapper))
  }
}

// recordDeclarationSignatures computes, on previous, the declaration signature
// of every file program replaced whose recorded signature is still its text
// hash. A declaration file's signature is its text hash, so it needs none.
//
// The recorded signature must describe the text the importers' stored results
// were checked against. While changes are pending, a file that depends on one
// may already read differently, so it keeps its text hash and upstream checks
// its importers.
func (s *ResidentDiagnostics) recordDeclarationSignatures(ctx context.Context, program *Program, previous *incremental.Program) {
  old := snapshotOf(previous)
  prior := previous.GetProgram()
  var unsettled map[tspath.PathKey]struct{}
  settled := s.globals == nil && !s.restart
  group := innercore.NewWorkGroup(innercore.WorkGroupConcurrency(prior.SingleThreaded()))
  for _, file := range program.GetSourceFiles() {
    replaced := prior.GetSourceFileByPath(file.PathKey())
    if replaced == nil || replaced == file || replaced.IsDeclarationFile || replaced.Text() == file.Text() {
      continue
    }
    info, ok := old.fileInfos.Load(replaced.PathKey())
    if !ok || info.Signature() != info.Version() {
      continue
    }
    if !settled {
      return
    }
    if unsettled == nil {
      unsettled = old.dependentsOfPendingChanges()
    }
    if _, skip := unsettled[replaced.PathKey()]; skip {
      continue
    }
    group.Queue(func() {
      if signature := declarationSignature(ctx, prior, old, replaced); signature != "" {
        *old.signature(info) = signature
      }
    })
  }
  WithInternalDeclarations(prior, group.RunAndWait)
}

// declarationSignature is the signature upstream's affected-file walk computes
// for file, or "" when file emits no declaration.
func declarationSignature(ctx context.Context, program *Program, snapshot incrementalSnapshot, file *innerast.SourceFile) string {
  signature := ""
  program.Emit(ctx, innercompiler.EmitOptions{
    TargetSourceFiles: []*innerast.SourceFile{file},
    EmitOnly:          innercompiler.EmitOnlyBuilderSignature,
    WriteFile: func(_ tspath.RootedFilePath, text string, data *innercompiler.WriteFileData) error {
      signature = incrementalComputeSignature(snapshot.pointer, file, text, data)
      return nil
    },
  })
  return signature
}

// trackGlobals records the changes of next over previous that can move the
// global scope. A removed global file has no signature to compare, so it
// restarts; a new one is recorded without a signature, which nothing equals.
func (s *ResidentDiagnostics) trackGlobals(previous, next incrementalSnapshot) {
  previous.fileInfos.Range(func(path tspath.PathKey, info *incremental.FileInfo) bool {
    if info.AffectsGlobalScope() {
      if _, kept := next.fileInfos.Load(path); !kept {
        s.restart = true
      }
    }
    return true
  })
  next.changedFiles.Range(func(path tspath.PathKey) bool {
    old, existed := previous.fileInfos.Load(path)
    current, exists := next.fileInfos.Load(path)
    if !(existed && old.AffectsGlobalScope()) && !(exists && current.AffectsGlobalScope()) {
      return true
    }
    if _, tracked := s.globals[path]; tracked {
      return true
    }
    if s.globals == nil {
      s.globals = make(map[tspath.PathKey]string)
    }
    if existed {
      s.globals[path] = old.Signature()
    } else {
      s.globals[path] = ""
    }
    return true
  })
}

// compare settles the wrapper's pending changes and removes every stored result
// this generation cannot repeat, so the query that follows checks the rest.
func (s *ResidentDiagnostics) compare(ctx context.Context) {
  if s.wrapper.Options().NoCheck.IsTrue() {
    return
  }
  snapshot := snapshotOf(s.wrapper)
  program := s.wrapper.GetProgram()
  before := make(map[tspath.PathKey]string)
  snapshot.changedFiles.Range(func(path tspath.PathKey) bool {
    if info, ok := snapshot.fileInfos.Load(path); ok {
      before[path] = info.Signature()
    }
    return true
  })
  WithInternalDeclarations(program, func() { incrementalCollectAllAffectedFiles(ctx, s.wrapper) })
  if ctx.Err() != nil {
    return
  }
  for path, before := range s.globals {
    if info, ok := snapshot.fileInfos.Load(path); !ok || info.Signature() != before {
      s.restart = true
      break
    }
  }
  if s.restart {
    snapshot.restart(program)
    s.whole = true
  } else {
    snapshot.dropStale(program)
  }
  s.recordMoved(program, snapshot, before)
  s.globals, s.restart = nil, false
  for _, file := range program.GetSourceFiles() {
    if _, stored := snapshot.semanticDiagnostics.Load(file.PathKey()); !stored {
      s.checked++
    }
  }
}

// recordMoved keeps which of the files this comparison settled changed their
// declarations, for MovedDeclarations. A restart compared nothing.
func (s *ResidentDiagnostics) recordMoved(program *Program, snapshot incrementalSnapshot, before map[tspath.PathKey]string) {
  current := weak.Make(program)
  if s.settled == current {
    return
  }
  s.base, s.settled, s.moved = s.settled, current, nil
  if s.restart {
    s.base = weak.Pointer[Program]{}
    return
  }
  for path, signature := range before {
    if info, ok := snapshot.fileInfos.Load(path); ok && info.Signature() != signature {
      if s.moved == nil {
        s.moved = make(map[tspath.PathKey]struct{})
      }
      s.moved[path] = struct{}{}
    }
  }
}

// WithInternalDeclarations runs compute while program's declaration output
// includes what stripInternal leaves out. Files of one Program use each other's
// internal declarations, so a signature without them would call a change to one
// no change. The option is restored when compute returns. No other consumer may
// emit program's declarations meanwhile.
//
// @evidence contracts/common.md#principled-implementation A signature decides what importers inside the Program observe, and those importers see internal declarations.
// @evidence contracts/common.md#clear-and-simple-design One scoped option change surrounds the compiler's own emit.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Source comments are not searched and no declaration is compared by text outside the emitter.
// @evidence contracts/common.md#meaningful-documentation Native prose states why the option is lifted, when it returns and the exclusive use it requires.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Changing a compiler option performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The caller's emit owns the work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The scope makes no reuse decision.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The previous value is restored on return and nothing is retained.
func WithInternalDeclarations(program *Program, compute func()) {
  options := program.Options()
  strip := options.StripInternal
  if !strip.IsTrue() {
    compute()
    return
  }
  options.StripInternal = innercore.TSFalse
  defer func() { options.StripInternal = strip }()
  compute()
}

// incrementalSnapshot reads the state upstream keeps unexported behind one
// wrapper. Each field is a pointer into that wrapper's own snapshot.
type incrementalSnapshot struct {
  pointer             unsafe.Pointer
  fileInfos           *collections.SyncMap[tspath.PathKey, *incremental.FileInfo]
  semanticDiagnostics *collections.SyncMap[tspath.PathKey, *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName]
  emitDiagnostics     *collections.SyncMap[tspath.PathKey, *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName]
  changedFiles        *collections.SyncSet[tspath.PathKey]
}

// incrementalLayout holds the offsets of the unexported fields read through
// incrementalSnapshot. A field that is absent or has another type is a compiler
// this file was not updated for, which stops the first use instead of reading
// unrelated memory.
var incrementalLayout = sync.OnceValue(func() (layout struct {
  snapshot, fileInfos, semanticDiagnostics, emitDiagnostics, changedFiles, references, signature, diagnostics uintptr
}) {
  wrapper := reflect.TypeFor[incremental.Program]()
  field := func(owner reflect.Type, name string, want reflect.Type) reflect.StructField {
    found, ok := owner.FieldByName(name)
    if !ok || (want != nil && found.Type != want) {
      panic(fmt.Sprintf("ttsc: incremental.%s.%s does not have the layout residentdiagnostics.go reads", owner.Name(), name))
    }
    return found
  }
  diagnosticsMap := reflect.TypeFor[collections.SyncMap[tspath.PathKey, *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName]]()
  pointer := field(wrapper, "snapshot", nil)
  layout.snapshot = pointer.Offset
  snapshot := pointer.Type.Elem()
  layout.fileInfos = field(snapshot, "fileInfos", reflect.TypeFor[collections.SyncMap[tspath.PathKey, *incremental.FileInfo]]()).Offset
  layout.semanticDiagnostics = field(snapshot, "semanticDiagnosticsPerFile", diagnosticsMap).Offset
  layout.emitDiagnostics = field(snapshot, "emitDiagnosticsPerFile", diagnosticsMap).Offset
  layout.changedFiles = field(snapshot, "changedFilesSet", reflect.TypeFor[collections.SyncSet[tspath.PathKey]]()).Offset
  layout.references = field(snapshot, "referencedMap", nil).Offset
  layout.signature = field(reflect.TypeFor[incremental.FileInfo](), "signature", reflect.TypeFor[string]()).Offset
  layout.diagnostics = field(reflect.TypeFor[incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName](), "diagnostics", reflect.TypeFor[[]*innerast.Diagnostic]()).Offset
  return layout
})

func snapshotOf(wrapper *incremental.Program) incrementalSnapshot {
  layout := incrementalLayout()
  pointer := *(*unsafe.Pointer)(unsafe.Add(unsafe.Pointer(wrapper), layout.snapshot))
  return incrementalSnapshot{
    pointer:             pointer,
    fileInfos:           (*collections.SyncMap[tspath.PathKey, *incremental.FileInfo])(unsafe.Add(pointer, layout.fileInfos)),
    semanticDiagnostics: (*collections.SyncMap[tspath.PathKey, *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName])(unsafe.Add(pointer, layout.semanticDiagnostics)),
    emitDiagnostics:     (*collections.SyncMap[tspath.PathKey, *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName])(unsafe.Add(pointer, layout.emitDiagnostics)),
    changedFiles:        (*collections.SyncSet[tspath.PathKey])(unsafe.Add(pointer, layout.changedFiles)),
  }
}

// signature addresses info's recorded signature.
func (incrementalSnapshot) signature(info *incremental.FileInfo) *string {
  return (*string)(unsafe.Add(unsafe.Pointer(info), incrementalLayout().signature))
}

// restart returns the snapshot to the state of a first generation: no stored
// result, and every signature its file's text hash.
func (s incrementalSnapshot) restart(program *Program) {
  s.semanticDiagnostics.Range(func(path tspath.PathKey, _ *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName) bool {
    s.semanticDiagnostics.Delete(path)
    return true
  })
  s.fileInfos.Range(func(_ tspath.PathKey, info *incremental.FileInfo) bool {
    *s.signature(info) = info.Version()
    return true
  })
  if program.Options().GetEmitDeclarations() {
    for _, file := range program.GetSourceFiles() {
      incrementalAddPendingEmit(s.pointer, file.PathKey(), incremental.GetFileEmitKind(program.Options()))
    }
  }
}

// dropStale removes the stored results that name a SourceFile program replaced.
// Upstream copies an unaffected file's diagnostics with their related locations
// unchanged, so an edit that keeps a declaration signature leaves its
// importers' diagnostics at positions in the old text.
func (s incrementalSnapshot) dropStale(program *Program) {
  offset := incrementalLayout().diagnostics
  stale := func(stored *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName) bool {
    return !namesCurrentFiles(program, *(*[]*innerast.Diagnostic)(unsafe.Add(unsafe.Pointer(stored), offset)))
  }
  s.semanticDiagnostics.Range(func(path tspath.PathKey, stored *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName) bool {
    if stale(stored) {
      s.semanticDiagnostics.Delete(path)
    }
    return true
  })
  s.emitDiagnostics.Range(func(path tspath.PathKey, stored *incremental.DiagnosticsOrBuildInfoDiagnosticsWithFileName) bool {
    if stale(stored) {
      incrementalAddPendingEmit(s.pointer, path, incremental.GetFileEmitKind(program.Options()))
    }
    return true
  })
}

// dependentsOfPendingChanges returns the files whose changes no query has
// compared yet, with every file that references one directly or transitively.
func (s incrementalSnapshot) dependentsOfPendingChanges() map[tspath.PathKey]struct{} {
  reached := make(map[tspath.PathKey]struct{})
  var queue []tspath.PathKey
  visit := func(path tspath.PathKey) {
    if _, seen := reached[path]; !seen {
      reached[path] = struct{}{}
      queue = append(queue, path)
    }
  }
  s.changedFiles.Range(func(path tspath.PathKey) bool {
    visit(path)
    return true
  })
  references := unsafe.Add(s.pointer, incrementalLayout().references)
  for len(queue) > 0 {
    path := queue[len(queue)-1]
    queue = queue[:len(queue)-1]
    for importer := range incrementalGetReferencedBy(references, path) {
      visit(importer)
    }
  }
  return reached
}

// namesCurrentFiles reports whether every SourceFile the diagnostics and their
// related locations name, at any depth, is program's own file at that path or
// the config file program was built from.
func namesCurrentFiles(program *Program, diagnostics []*innerast.Diagnostic) bool {
  for _, diagnostic := range diagnostics {
    file := diagnostic.File()
    if file != nil && program.GetSourceFileByPath(file.PathKey()) != file {
      config := program.CommandLine().ConfigFile
      if config == nil || config.SourceFile != file {
        return false
      }
    }
    if !namesCurrentFiles(program, diagnostic.RelatedInformation()) {
      return false
    }
  }
  return true
}

//go:linkname incrementalCollectAllAffectedFiles github.com/microsoft/TypeScript/tsc/internal/execute/incremental.collectAllAffectedFiles
func incrementalCollectAllAffectedFiles(ctx context.Context, program *incremental.Program)

// ttsc:receiver Program.snapshot
//go:linkname incrementalComputeSignature github.com/microsoft/TypeScript/tsc/internal/execute/incremental.(*snapshot).computeSignatureWithDiagnostics
func incrementalComputeSignature(snapshot unsafe.Pointer, file *innerast.SourceFile, text string, data *innercompiler.WriteFileData) string

// ttsc:receiver Program.snapshot
//go:linkname incrementalAddPendingEmit github.com/microsoft/TypeScript/tsc/internal/execute/incremental.(*snapshot).addFileToAffectedFilesPendingEmit
func incrementalAddPendingEmit(snapshot unsafe.Pointer, path tspath.PathKey, kind incremental.FileEmitKind)

// ttsc:receiver &Program.snapshot.referencedMap
//go:linkname incrementalGetReferencedBy github.com/microsoft/TypeScript/tsc/internal/execute/incremental.(*referenceMap).getReferencedBy
func incrementalGetReferencedBy(references unsafe.Pointer, path tspath.PathKey) iter.Seq[tspath.PathKey]
