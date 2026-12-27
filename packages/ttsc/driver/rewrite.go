// Package driver: post-emit rewriter.
//
// tsgo emits `.js` with plugin-owned call expressions preserved as-is because
// the compile-time transformer stage is hosted outside the native compiler.
// This file implements an emit-time rewrite pattern: it intercepts tsgo's Emit() via its WriteFile callback, locates each
// previously-recognized plugin call in the emitted JS, and replaces the call
// expression with the JS the native consumer produced.
//
// The caller registers an ordered list of Rewrite values per source file.
// The unmodified upstream JavaScript parser identifies executable calls and
// emitted import declarations; replacements splice those original byte ranges
// without treating literal or comment contents as executable call sites.
package driver

import (
  "context"
  "errors"
  "fmt"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "sync"
  "weak"

  "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// Rewrite describes one emit-time patch: the replacement JS fragment a linked
// plugin generated for one recognized call. When
// RootName names a default or namespace import, emit examines matching emitted
// import/require declarations, including collision-suffixed names. A unique
// applicable binding selects that alias; absent or ambiguous candidates fall
// back to the source root spelling rather than certifying emitted identity.
//
// @evidence contracts/common.md#principled-implementation Descriptors carry caller-recognized source-call replacements; emit attempts emitted import-alias association and otherwise uses its documented source-root fallback, without independently validating descriptor contents or certifying every binding.
// @evidence contracts/common.md#clear-and-simple-design One descriptor separates source identity, call path, replacement text, and argument consumption.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Import collision suffixes are resolved from emitted declarations rather than hardcoded numeric guesses.
// @evidence contracts/common.md#meaningful-documentation Native prose explains production and imported-root binding following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The descriptor holds AST and call data; registration and output association own native path operations.
// @evidenceExclude contracts/performance.md#efficient-algorithms The descriptor performs no matching algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The descriptor coordinates no repeated work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Caller-owned descriptor values acquire no external resource or resident cache.
type Rewrite struct {
  File          *ast.SourceFile
  RootName      string
  Namespaces    []string
  Method        string
  Replacement   string
  ConsumeParens bool
}

// RewriteSet groups rewrites by slash-normalized AST filename, preserving
// registration order. Callers supply the source-call order required by emit;
// the container neither sorts positions nor validates descriptor contents.
//
// @evidence contracts/common.md#principled-implementation Per-file descriptor lists preserve registration order for the emit cursor; correct source-call ordering and descriptor contents remain the registering caller's responsibility.
// @evidence contracts/common.md#clear-and-simple-design One path-to-list map stores registrations; emit-local state is not mixed into it.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Registrations describe recognized source calls rather than fixture-only output patches.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies file grouping and order following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Registration uses slash-normalized native source filenames, shared with emitted-output association.
// @evidenceExclude contracts/performance.md#efficient-algorithms Add and emit helpers own registration and matching strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Emit-local descriptor caches own reuse rather than this registration type.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the set's lifetime; no external lease or process-global cache is acquired.
type RewriteSet struct {
  byPath map[string][]Rewrite
}

// NewRewriteSet returns an empty set.
//
// @evidence contracts/common.md#principled-implementation An initialized map supports explicit source-call registration without a global mutable registry.
// @evidence contracts/common.md#clear-and-simple-design Construction allocates only the per-set path map.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No descriptors are prepopulated for test cases or named packages.
// @evidence contracts/common.md#meaningful-documentation Native prose states empty construction following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Map allocation performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms This constructor selects no collection-processing algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work It owns no repeated-work coordinator.
// @evidence contracts/performance.md#bound-retention-and-release-resources Construction transfers an empty map to the caller-owned set. Later registrations retain source AST references, descriptor slices and strings without a cap or removal API; releasing the set drops its ownership, while other consumers may retain the same values. No native handle is acquired.
func NewRewriteSet() *RewriteSet { return &RewriteSet{byPath: map[string][]Rewrite{}} }

// Add registers a rewrite under its source file's slash-normalized filename.
// It preserves registration order, without sorting by call position or
// validating that the caller's filename is absolute.
//
// @evidence contracts/common.md#principled-implementation A descriptor with no source is ignored; other descriptors append under their supplied AST filename. Callers must register recognized calls in the order expected by emitted-call matching; this operation does not validate or sort them.
// @evidence contracts/common.md#clear-and-simple-design One nil guard, key normalization, and append own registration.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The map key comes from the source AST, not an inferred output basename.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies source-path registration following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation filepath.ToSlash normalizes actual native filenames without guessing host separators.
// @evidence contracts/performance.md#efficient-algorithms Filename slash conversion and key hashing process path bytes before appending to one source list, without scanning other registered files. Slice growth may copy that list's descriptors and map growth depends on the distinct source-key population.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Registration owns no shared computation or cache validity decision.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each append retains descriptor/source-AST references and supplied slices/strings in the set. Registration count and retained bytes have no configured bound or removal API; ownership ends when the caller releases the set, without releasing independently retained aliases or native handles.
func (rs *RewriteSet) Add(r Rewrite) {
  if r.File == nil {
    return
  }
  path := filepath.ToSlash(string(r.File.FileName()))
  rs.byPath[path] = append(rs.byPath[path], r)
}

// Len returns the total number of rewrites across every file.
//
// @evidence contracts/common.md#principled-implementation The count includes every registered file list rather than treating file count as call count.
// @evidence contracts/common.md#clear-and-simple-design One map pass sums list lengths without another maintained counter.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Counts derive from registrations with no assumed calls per file.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes total rewrites from files following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Counting map entries performs no native operation.
// @evidence contracts/performance.md#efficient-algorithms Each file list contributes its constant-time length without visiting individual rewrite entries.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The count owns no shared computation coordinator.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Counting creates no retained state or resource.
func (rs *RewriteSet) Len() int {
  n := 0
  for _, rws := range rs.byPath {
    n += len(rws)
  }
  return n
}

// RewriteSentinel is the exact header comment inserted after the directive
// prologue, preserving a byte-order mark and interpreter directive. Re-emitting
// output with that header marker is a no-op; application data and comments
// outside the header do not establish already-rewritten state.
const RewriteSentinel = "/* @ttsc-rewritten */"

// EmitAll runs tsgo's emitter, patching every registered plugin-owned call in
// the output. Writer and patch errors become native write diagnostics.
// The separate error reports failure to admit the program, run a linked
// hook or isolate a new check. A nil writer selects DefaultWriteFile.
//
// `writeFile` does not need to be concurrency-safe: emit() funnels every
// invocation through one mutex, so the callback never runs on two goroutines
// at once even when the native program uses parallel emission.
//
// @evidence contracts/common.md#principled-implementation Whole-program rewrites delegate to one emit owner that qualifies linked-hook failures and serializes callback state.
// @evidence contracts/common.md#clear-and-simple-design A nil target selects whole-program work without duplicating output policy.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The common emit path prevents a separate whole-program shortcut from bypassing rewrites or linked hooks.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain result errors, default writer, and callback serialization following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Delegated emission uses native lexical output containment and the program's reported case policy; the default writer uses native filesystem APIs, while custom destination effects remain caller-owned.
// @evidence contracts/performance.md#efficient-algorithms Whole-program native generation and callback source association, upstream parsing and ordered call selection process source, registered-path and output bytes. The callback mutex serializes rewriting and destination work, including arbitrary caller writer costs; diagnostic conversion adds returned findings/text work.
// @evidence contracts/performance.md#reuse-equivalent-work Loaded sources and linked hooks serve the generation. A gate after a global finding and any emit before a resident incremental report need separate checkers. Each affected output is parsed once per invocation.
// @evidence contracts/performance.md#bound-retention-and-release-resources Emit-local cursors grow with encountered source keys; each callback temporarily owns one parsed output and its executable-call ranges without a configured byte or call cap. Local ownership ends on return, while native program/checker state, supplied descriptors, writer effects and returned results remain with their owners; Close releases a checker lease rather than all those values or disk output.
func (p *Program) EmitAll(rs *RewriteSet, writeFile shimcompiler.WriteFile) (*shimcompiler.EmitResult, []Diagnostic, error) {
  return p.emit(rs, nil, writeFile)
}

// EmitAllRaw runs TypeScript-Go emit without ttsc output-text rewrites.
// It returns an error if a new gate cannot run with independent checkers.
//
// `writeFile` does not need to be concurrency-safe: like EmitAll, EmitAllRaw
// funnels every invocation through one mutex, so the callback never runs on
// two goroutines at once even when the native program uses parallel emission.
// This is the contract a plugin's output rewriter relies on — it is the
// emit-stage phase ttsc guarantees runs single-threaded (a plugin's WriteFile
// is the standard place to carry per-file cursors or an output map), so ttsc
// owns the serialization rather than pushing goroutine-safety onto every
// plugin author. See the emit-concurrency contract in the plugin docs.
// A watch-owned writer may leave an already identical file in place; that
// successful output remains in EmittedFiles. Rejected outDir paths are marked
// skipped and do not appear there.
//
// @evidence contracts/common.md#principled-implementation Native emission honors linked program hooks, compiler incremental-output policy, and output containment while omitting only ttsc text rewrites.
// @evidence contracts/common.md#clear-and-simple-design One serialized writer callback wraps the compiler emit owner and shared diagnostic conversion.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Compiler emission is not patched or replaced with expected-output text; rejected outDir writes are marked skipped, while identical existing watch outputs remain successful emitted files.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes raw output and guaranteed callback serialization following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Native containment resolves compiler paths with its case policy, and DefaultWriteFile uses native filesystem APIs.
// @evidence contracts/performance.md#efficient-algorithms Native generation processes the current program and emitted text; serialized callbacks add lexical path-containment and default filesystem or arbitrary caller-writer costs. Result diagnostics require conversion. Native threading policy remains selected by the loaded program, with no measured claim that callback serialization is inexpensive.
// @evidence contracts/performance.md#reuse-equivalent-work Emission shares the loaded sources and linked-hook outcome. A gated project reports before its hooks, so neither the gate nor a later report parses again. A gate after a global finding and any emit before a resident incremental report need their own pool over those sources.
// @evidence contracts/performance.md#bound-retention-and-release-resources This call adds no persistent output cache or checker lease. Native program/checker state and returned output/diagnostic data remain reachable through their respective owners; writer handles, retained buffers or disk artifacts follow the selected writer's policy. Program.Close releases its checker lease, not all program state or destination output.
func (p *Program) EmitAllRaw(writeFile shimcompiler.WriteFile) (*shimcompiler.EmitResult, []Diagnostic, error) {
  if p == nil || p.TSProgram == nil {
    return nil, nil, errors.New("driver: nil program")
  }
  if err := p.checkBeforeHooks(false); err != nil {
    return nil, nil, err
  }
  if err := p.ApplyLinkedPlugins(); err != nil {
    return nil, nil, err
  }
  program, err := p.programForEmit(false)
  if err != nil {
    return nil, nil, err
  }
  return p.emitAllRaw(program, writeFile)
}

func (p *Program) emitAllRaw(program *shimcompiler.Program, writeFile shimcompiler.WriteFile) (*shimcompiler.EmitResult, []Diagnostic, error) {
  // Native emission may invoke WriteFile concurrently under its selected
  // threading policy. Serialize the whole callback
  // under wfMu so a plugin's output rewriter sees one writer at a time: a
  // callback that mutates shared state (e.g. @nestia/core's per-file rewrite
  // cursors and runtime-alias cache) could otherwise race. Writer work and
  // lock contention are included in emission cost; this does not change the
  // native generation threading policy.
  var wfMu sync.Mutex
  wf := func(fileName shimtspath.RootedFilePath, text string, data *shimcompiler.WriteFileData) error {
    wfMu.Lock()
    defer wfMu.Unlock()
    if p.outputEscapesOutDir(fileName) {
      // Marking a rejected path skipped keeps it out of EmittedFiles. An
      // existing identical output is still an emitted result and stays listed.
      if data != nil {
        data.SkippedDtsWrite = true
      }
      return nil
    }
    if writeFile != nil {
      return writeFile(fileName, text, data)
    }
    return DefaultWriteFile(string(fileName), text)
  }
  result, err := p.emitProgram(program, shimcompiler.EmitOptions{
    WriteFile: wf,
  })
  if err != nil {
    return nil, nil, err
  }
  return result, p.convertProgramDiagnostics(result.Diagnostics), nil
}

// EmitIncremental checks and emits only the files upstream's incremental engine
// marks affected relative to buildInfoBytes, writing newly emitted outputs and
// updated build information through writeFile. Corrupt, empty or incompatible
// build information falls back cleanly to a complete check and emit.
//
// Returns the emit result, whole-program diagnostics (matching Diagnostics plus
// emit diagnostics) and the exact number of files semantically checked in this
// call (0 when NoCheck is enabled). A Program whose linked plugins mutated ASTs
// cannot reuse text-keyed build information and runs with empty buildInfoBytes.
// Failure to isolate checking returns an error before writing any output.
//
// @evidence contracts/common.md#principled-implementation The compiler builds references and checks over the sources as loaded. The trees that the plugins left supply the output.
// @evidence contracts/common.md#clear-and-simple-design Both build information paths share the same incremental wrapper and diagnostic filter.
// @evidence contracts/common.md#prohibited-implementation-shortcuts AST-mutating plugins discard buildInfoBytes rather than trusting source text over mutated trees, and invalid build info falls back to full compilation.
// @evidence contracts/common.md#meaningful-documentation Native prose states affected-file scope, fallback cases, checked-file count semantics and the clean-AST guard.
// @evidence contracts/portability.md#os-neutral-implementation Containment uses the Program's reported case policy and lexical outDir check; buildInfoBytes stays in memory without platform path assumptions.
// @evidence contracts/performance.md#efficient-algorithms Checks and emits only upstream's affected files when buildInfoBytes matches; falls back to whole-program compilation on a miss. Serialized writeFile adds constant mutex and lexical containment checks per written output.
// @evidence contracts/performance.md#reuse-equivalent-work Reuses upstream per-file semantic diagnostics and emit signatures from buildInfoBytes across processes under upstream's version, reference, signature and option proof.
// @evidence contracts/performance.md#bound-retention-and-release-resources The incremental wrapper lives only for this call; written outputs transfer to writeFile and returned diagnostics belong to the caller.
func (p *Program) EmitIncremental(buildInfoBytes []byte, writeFile shimcompiler.WriteFile) (*shimcompiler.EmitResult, []Diagnostic, int, error) {
  if p == nil || p.TSProgram == nil {
    return nil, nil, 0, errors.New("driver: nil program")
  }
  if err := p.checkBeforeHooks(true); err != nil {
    return nil, nil, 0, err
  }
  if err := p.ApplyLinkedPlugins(); err != nil {
    return nil, nil, 0, err
  }
  program, err := p.programForEmit(true)
  if err != nil {
    return nil, nil, 0, err
  }
  var wfMu sync.Mutex
  wf := func(fileName shimtspath.RootedFilePath, text string, data *shimcompiler.WriteFileData) error {
    wfMu.Lock()
    defer wfMu.Unlock()
    if p.outputEscapesOutDir(fileName) {
      if data != nil {
        data.SkippedDtsWrite = true
      }
      return nil
    }
    if writeFile != nil {
      return writeFile(fileName, text, data)
    }
    return DefaultWriteFile(string(fileName), text)
  }
  result, rawDiags, checked, err := p.emitWithBuildInfo(program, shimcompiler.EmitOptions{WriteFile: wf}, true, buildInfoBytes)
  if err != nil {
    return nil, nil, 0, err
  }
  return result, p.convertProgramDiagnostics(rawDiags), checked, nil
}

// EmitFile emits the current source named by target. A nil target selects
// the whole program. The noEmitOnError gate covers only this file and judges
// its source as loaded, even after a linked hook edited it (#3554). The writer
// uses the imports resolved before the hooks ran (#2911, #3517). A missing
// file or a refused check returns an error. Writer errors become diagnostics.
//
// @evidence contracts/common.md#principled-implementation Targeted emission uses the same rewrite, failure, and writer policy as whole-program emission.
// @evidence contracts/common.md#clear-and-simple-design One target parameter delegates to the shared emit owner.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No special single-file path bypasses registered hooks or containment.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies single-source emission and shared policy following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Delegated output containment uses native lexical compiler paths and its reported case policy; the default native writer and caller-supplied writer retain their own destination semantics.
// @evidence contracts/performance.md#efficient-algorithms A gate or pending incremental report costs one file list and index copy. The first gate after a hook parses the project sources again unless a clean report exists. Rewriting processes registered paths and emitted text under the writer lock.
// @evidence contracts/performance.md#reuse-equivalent-work Independent gates cannot share late globals. Linked writes need the original checker to retain alias targets and value references even after a plugin removes their uses. Rewrites share cursors within one emit.
// @evidence contracts/performance.md#bound-retention-and-release-resources Only the invocation owns the temporary checker pool and rewrite cursors. Returned findings, writer data and original sources can outlive it without a byte cap.
func (p *Program) EmitFile(rs *RewriteSet, target *ast.SourceFile, writeFile shimcompiler.WriteFile) (*shimcompiler.EmitResult, []Diagnostic, error) {
  return p.emit(rs, target, writeFile)
}

func (p *Program) emit(rs *RewriteSet, target *ast.SourceFile, writeFile shimcompiler.WriteFile) (*shimcompiler.EmitResult, []Diagnostic, error) {
  if p == nil || p.TSProgram == nil {
    return nil, nil, errors.New("driver: nil program")
  }
  // One file needs no report of the others.
  if target == nil {
    if err := p.checkBeforeHooks(false); err != nil {
      return nil, nil, err
    }
  }
  if err := p.ApplyLinkedPlugins(); err != nil {
    return nil, nil, err
  }
  if rs == nil {
    rs = NewRewriteSet()
  }
  cursors := map[string]int{}
  sources := p.rewrittenOutputs(rs)
  // Native emission may invoke this WriteFile callback concurrently under its
  // selected threading policy. Serialize the
  // whole callback body under wfMu: the `cursors` map would otherwise trip
  // `fatal error: concurrent map writes`, and the wrapped `writeFile` (which a
  // caller may back with its own non-thread-safe state, e.g. api-compile's
  // output map) must likewise see one writer at a time. Rewriting, destination
  // work and lock contention remain part of this emission's cost.
  var wfMu sync.Mutex
  wf := func(fileName shimtspath.RootedFilePath, text string, data *shimcompiler.WriteFileData) error {
    wfMu.Lock()
    defer wfMu.Unlock()
    if p.outputEscapesOutDir(fileName) {
      // See EmitAllRaw: rejected paths are absent from EmittedFiles, while an
      // existing identical watch output remains a successful result.
      if data != nil {
        data.SkippedDtsWrite = true
      }
      return nil
    }
    // Only the script of a registered source is patched. Build information keeps
    // its native bytes even when its name looks like a script.
    patched := text
    if source, ok := sources[shimcompiler.ProgramPathKey(p.TSProgram, fileName)]; ok {
      var err error
      patched, err = applyRewrites(string(fileName), text, source, rs, cursors)
      if err != nil {
        return err
      }
    }
    if writeFile != nil {
      return writeFile(fileName, patched, data)
    }
    return DefaultWriteFile(string(fileName), patched)
  }

  var result *shimcompiler.EmitResult
  if target == nil {
    program, err := p.programForEmit(false)
    if err != nil {
      return nil, nil, err
    }
    result, err = p.emitProgram(program, shimcompiler.EmitOptions{WriteFile: wf})
    if err != nil {
      return nil, nil, err
    }
  } else {
    // The checker pool indexes the original source, even when SourceFiles
    // supplied a projected tree. A missing target must never emit everything.
    file := p.TSProgram.GetSourceFile(target.FileName())
    if file == nil {
      return nil, nil, fmt.Errorf("driver: unknown emit source %q", target.FileName())
    }
    var err error
    result, err = p.emitFile(shimcompiler.TargetedEmitOptions(file, wf))
    if err != nil {
      return nil, nil, fmt.Errorf("driver: file emit: %w", err)
    }
  }
  return result, p.convertProgramDiagnostics(result.Diagnostics), nil
}

func (p *Program) emitFile(emit shimcompiler.EmitOptions) (*shimcompiler.EmitResult, error) {
  options := p.TSProgram.Options()
  if options.NoEmit.IsTrue() || !options.NoEmitOnError.IsTrue() || p.transformed {
    program, err := p.programForEmit(false)
    if err != nil {
      return nil, err
    }
    return p.emitPlain(program, emit)
  }
  checking, err := p.incremental.IndependentProgram(p.TSProgram)
  if err != nil {
    return nil, err
  }
  return p.emitPlain(checking, emit)
}

// Even an unguarded declaration emit can raise a global. Until the first
// resident report, keep its checker pool free of globals from an emit. Its
// snapshot must name the very program the next edit will advance (#3517).
//
// Only the loaded checker knows the import targets and uses from before a hook
// edited the trees, so it writes them. sourceGate and emitWithBuildInfo choose
// who checks them.
func (p *Program) programForEmit(checks bool) (*shimcompiler.Program, error) {
  options := p.TSProgram.Options()
  if p.transformed || !checks && options.NoEmit.IsTrue() {
    return p.TSProgram, nil
  }
  if p.IncrementalDiagnostics() && p.wholeDiagnosticsOf != p.TSProgram {
    return p.incremental.IndependentProgram(p.TSProgram)
  }
  program := p.TSProgram
  if checks || options.NoEmitOnError.IsTrue() {
    var err error
    program, err = p.checkingProgram()
    if err != nil {
      return nil, err
    }
  }
  if program == p.TSProgram {
    p.usedForEmit = weak.Make(program)
  }
  return program, nil
}

// emitProgram runs one whole-program emit, taking tsgo's
// incremental lane when the resolved compiler options ask for build
// information.
//
// tsgo's own CLI branches the same way, `performIncrementalCompilation` vs
// `performCompilation` on `CompilerOptions.IsIncremental()`, in
// `internal/execute`, which a host constructing its Program in-process never
// enters. Without this branch `incremental`, `composite`, and `tsBuildInfoFile`
// would parse and resolve and then have no effect: a plugin-carrying project
// would emit its JavaScript without build information. The containment guard
// exempts the compiler-selected state artifact regardless of its extension.
//
// A single-file emit stays on the plain lane. Build information describes a
// whole program, and tsgo's incremental program returns early on a
// single-file request without writing any, so routing it there would
// only add a snapshot computation nothing reads.
//
// The compiler's own noEmitOnError gate knows nothing of the findings this
// driver withholds. When only those closed it, both lanes ask for the
// declaration errors the withheld findings hid, and emit with the option off
// when there are none (samchon/ttsc#2462).
func (p *Program) emitProgram(program *shimcompiler.Program, emit shimcompiler.EmitOptions) (*shimcompiler.EmitResult, error) {
  if p.emitsBuildInfo() {
    result, _, _, err := p.emitWithBuildInfo(program, emit, false, nil)
    return result, err
  }
  return p.emitPlain(program, emit)
}

// Only parsed trees can reuse a text-keyed snapshot. A fresh snapshot
// still needs the parsed module names to collect references (#3536).
func (p *Program) emitWithBuildInfo(program *shimcompiler.Program, emit shimcompiler.EmitOptions, check bool, previous []byte) (*shimcompiler.EmitResult, []*ast.Diagnostic, int, error) {
  ctx := context.Background()
  if len(previous) != 0 && p.astsClean() {
    result, diagnostics, checked := shimcompiler.EmitFromBuildInfoFiltered(ctx, program, p.ParsedConfig, previous, emit, filterDiagnostics)
    return result, diagnostics, checked, nil
  }
  state := shimcompiler.ResidentDiagnostics{Report: filterDiagnostics}
  var parsedNames, prepare func() func()
  if len(p.imports) != 0 {
    parsedNames = p.checkImports
    prepare = func() func() { return p.declarationImports(program, emit) }
  }
  checking := program
  if p.transformed {
    options := program.Options()
    if check || !options.NoEmit.IsTrue() && options.NoEmitOnError.IsTrue() {
      // Build information cannot record a plugin's own error.
      if len(p.queried) != 0 {
        if closed, err := p.sourceGate(ctx, nil); err != nil || closed != nil {
          if err != nil {
            return nil, nil, 0, err
          }
          return closed, closed.Diagnostics, 0, nil
        }
      }
      var err error
      checking, err = p.checkingProgram()
      if err != nil {
        return nil, nil, 0, err
      }
    }
    defer p.forgetAnswers()
  }
  result, diagnostics, checked := state.EmitWithDeclarationImports(ctx, checking, program, emit, check, parsedNames, prepare)
  return result, diagnostics, checked, nil
}

// forgetAnswers runs after a pass that printed edited trees. A lookup by an
// edited name or an inserted declaration can leave findings of its own on the
// loaded checker, which the next check would take for the source's (#3554).
func (p *Program) forgetAnswers() {
  p.answered = weak.Pointer[shimcompiler.Program]{}
}

// Trees that no hook edited go through the compiler's own gate, with one
// checker pool for every stage.
func (p *Program) emitPlain(program *shimcompiler.Program, emit shimcompiler.EmitOptions) (*shimcompiler.EmitResult, error) {
  ctx := context.Background()
  options := program.Options()
  if p.transformed {
    defer p.forgetAnswers()
    if options.NoEmit.IsTrue() || !options.NoEmitOnError.IsTrue() {
      return p.emitNative(ctx, program, emit), nil
    }
    if closed, err := p.sourceGate(ctx, emit.TargetSourceFiles); err != nil || closed != nil {
      return closed, err
    }
    return p.emitPastGate(ctx, program, emit), nil
  }
  result := p.emitNative(ctx, program, emit)
  if !result.EmitSkipped || options.NoEmit.IsTrue() || !options.NoEmitOnError.IsTrue() || !onlyWithheld(result.Diagnostics) {
    return result, nil
  }
  if closed := p.closedGate(ctx, program, emit.TargetSourceFiles); closed != nil {
    return closed, nil
  }
  return p.emitPastGate(ctx, program, emit), nil
}

func (p *Program) emitPastGate(ctx context.Context, program *shimcompiler.Program, emit shimcompiler.EmitOptions) *shimcompiler.EmitResult {
  options := program.Options()
  options.NoEmitOnError = shimcore.TSFalse
  defer func() { options.NoEmitOnError = shimcore.TSTrue }()
  return p.emitNative(ctx, program, emit)
}

// The declaration-only view of an augmentation must not elide the runtime
// binding. Both passes retain the selected targets and serialized writer.
func (p *Program) emitNative(ctx context.Context, program *shimcompiler.Program, emit shimcompiler.EmitOptions) *shimcompiler.EmitResult {
  if len(p.imports) == 0 || program.Options().NoEmit.IsTrue() && emit.EmitOnly != shimcompiler.EmitOnlyBuilderSignature {
    return program.Emit(ctx, emit)
  }
  restore := p.declarationImports(program, emit)
  if restore == nil {
    return program.Emit(ctx, emit)
  }
  declarations := func() *shimcompiler.EmitResult {
    defer restore()
    options := emit
    if options.EmitOnly == shimcompiler.EmitAll {
      options.EmitOnly = shimcompiler.EmitOnlyDts
    }
    return program.Emit(ctx, options)
  }()
  if ctx.Err() != nil {
    return nil
  }
  if emit.EmitOnly != shimcompiler.EmitAll || program.Options().EmitDeclarationOnly.IsTrue() {
    return declarations
  }
  emit.EmitOnly = shimcompiler.EmitOnlyJs
  scripts := program.Emit(ctx, emit)
  if ctx.Err() != nil {
    return nil
  }
  return shimcompiler.CombineEmitResults([]*shimcompiler.EmitResult{declarations, scripts})
}

// emitsBuildInfo reports whether this program's resolved options ask tsgo to
// write build information.
//
// The question is delegated to `CompilerOptions.IsIncremental`, the same
// predicate tsgo's own CLI branches on, rather than restated as
// `Incremental || Composite` here: a second copy of the rule is a second thing
// to keep in step with upstream.
func (p *Program) emitsBuildInfo() bool {
  if p == nil || p.TSProgram == nil {
    return false
  }
  options := p.TSProgram.Options()
  if options == nil {
    return false
  }
  return options.IsIncremental()
}

// DefaultWriteFile is the default disk writer used when EmitAll's caller does not
// supply a custom WriteFile callback. Existing files are normally truncated; a
// watch child setting TTSC_WATCH_WRITE_IF_CHANGED=1 preserves byte-identical
// regular output files instead. A failed write can leave partial output.
// Requested creation modes are subject to the native platform and umask, and
// do not replace existing file permissions.
//
// @evidence contracts/common.md#principled-implementation The watch-only opt-in compares an existing writable regular output before deciding whether native writing is needed; all other writes use the original directory and file operations.
// @evidence contracts/common.md#clear-and-simple-design One opt-in decision selects the unchanged-output check or the original writer.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Native file identity and bytes decide whether to skip; unknown state falls back to the original writer and its errors.
// @evidence contracts/common.md#meaningful-documentation Native prose states normal truncation, watch opt-in, partial failure and permission behavior.
// @evidence contracts/portability.md#os-neutral-implementation filepath.Dir, os.MkdirAll and os.WriteFile preserve native path and permission behavior; the optional check uses native file identity rather than path spelling.
// @evidence contracts/performance.md#efficient-algorithms Normal writes retain one directory creation and file write. Watch writes add metadata and streamed comparison of up to the existing output size, then write only when content differs or safe comparison fails; no prior-output cache is retained.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each emit write is requested independently; this writer owns no cross-emit reuse coordinator.
// @evidence contracts/performance.md#bound-retention-and-release-resources The optional comparison closes its one read/write handle before return or fallback; os.WriteFile owns and closes the later write handle. No output buffer or handle survives this call, while created directories and partial or completed files remain on disk.
func DefaultWriteFile(fileName, text string) error {
  return writeFileWithWatchMode(fileName, text, os.Getenv("TTSC_WATCH_WRITE_IF_CHANGED") == "1")
}

func defaultWriteFile(fileName, text string) error {
  if dir := filepath.Dir(fileName); dir != "" {
    if err := os.MkdirAll(dir, 0o755); err != nil {
      return err
    }
  }
  return os.WriteFile(fileName, []byte(text), 0o644)
}

// parseRewriteOutput uses the same unmodified upstream parser as native
// compilation. A single tree supplies executable call ranges, emitted import
// declarations and the directive/header boundary; inert literal and comment
// text never becomes an executable call candidate. The parser reads JSX in every
// JavaScript file, so a .jsx output needs no kind of its own.
func parseRewriteOutput(outputName, text string) *ast.SourceFile {
  parseName := filepath.ToSlash(outputName)
  if !filepath.IsAbs(outputName) {
    parseName = "/" + strings.TrimPrefix(parseName, "/")
  }
  return shimparser.ParseSourceFile(ast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute(parseName)}, text, shimcore.ScriptKindJS)
}

// rewriteHeaderStart preserves the byte-order mark and interpreter directive.
// The upstream scanner supplies the shebang extent rather than a second lexer.
func rewriteHeaderStart(text string) int {
  pos := 0
  if strings.HasPrefix(text, "\uFEFF") {
    pos = len("\uFEFF")
  }
  pos += len(shimscanner.GetShebang(text[pos:]))
  return pos
}

// rewriteDirectiveEnd returns the end of the complete directive prologue.
// Comments do not interrupt directives, but a nonliteral statement does.
func rewriteDirectiveEnd(file *ast.SourceFile) int {
  pos := rewriteHeaderStart(file.Text())
  if file.Statements != nil {
    for _, statement := range file.Statements.Nodes {
      if !isRewriteDirective(statement) {
        break
      }
      pos = statement.End()
    }
  }
  return pos
}

func isRewriteDirective(statement *ast.Node) bool {
  return statement != nil && statement.Kind == ast.KindExpressionStatement &&
    statement.AsExpressionStatement().Expression.Kind == ast.KindStringLiteral
}

// hasRewriteSentinel recognizes the exact first header comment, including
// earlier outputs whose marker preceded all directives or followed use strict.
// A string, template, line comment, larger block comment or body comment cannot
// establish this state. Directive boundaries come from the parsed source tree.
func hasRewriteSentinel(file *ast.SourceFile) bool {
  text := file.Text()
  at := func(pos int) bool {
    pos = shimscanner.SkipTriviaEx(text, pos, &shimscanner.SkipTriviaOptions{StopAtComments: true})
    return strings.HasPrefix(text[pos:], RewriteSentinel)
  }
  if at(rewriteHeaderStart(text)) {
    return true
  }
  if file.Statements != nil {
    for _, statement := range file.Statements.Nodes {
      if !isRewriteDirective(statement) {
        break
      }
      if at(statement.End()) {
        return true
      }
    }
  }
  return false
}

// insertSentinel keeps all directives, a byte-order mark and any shebang in
// place. The original parsed tree remains valid for this header boundary:
// directive statements contain no executable calls that rewrites can change.
func insertSentinel(text string, file *ast.SourceFile) string {
  if hasRewriteSentinel(file) {
    return text
  }
  pos := rewriteDirectiveEnd(file)
  if strings.HasPrefix(text[pos:], "\r\n") {
    pos += 2
  } else if strings.HasPrefix(text[pos:], "\n") || strings.HasPrefix(text[pos:], "\r") {
    pos++
  }
  prefix := text[:pos]
  if pos > 0 && prefix != "\uFEFF" && prefix[len(prefix)-1] != '\n' && prefix[len(prefix)-1] != '\r' {
    prefix += "\n"
  }
  return prefix + RewriteSentinel + "\n" + text[pos:]
}

// emittedRewriteCall holds original-output byte ranges. Non-consuming rewrites
// end at the callee so argument trivia and nested calls remain available;
// consuming rewrites cover the complete native-parsed call expression.
type emittedRewriteCall struct {
  start     int
  calleeEnd int
  end       int
  path      string
}

func collectEmittedRewriteCalls(file *ast.SourceFile) []emittedRewriteCall {
  calls := []emittedRewriteCall{}
  var visit func(*ast.Node)
  visit = func(node *ast.Node) {
    if node == nil {
      return
    }
    if node.Kind == ast.KindCallExpression {
      call := node.AsCallExpression()
      if call.QuestionDotToken == nil {
        if path := rewriteCallPath(call.Expression); path != "" {
          calls = append(calls, emittedRewriteCall{
            start:     shimscanner.GetTokenPosOfNode(node, file, false),
            calleeEnd: call.Expression.End(), end: node.End(), path: path,
          })
        }
      }
    }
    node.ForEachChild(func(child *ast.Node) bool {
      visit(child)
      return false
    })
  }
  file.ForEachChild(func(node *ast.Node) bool { visit(node); return false })
  return calls
}

// rewriteCallPath compares complete identifier/property chains, so an
// identifier substring or a property of another receiver cannot match a root.
// The parser resolves Unicode identifiers and property-segment trivia.
func rewriteCallPath(node *ast.Node) string {
  segments := []string{}
  for node != nil && node.Kind == ast.KindPropertyAccessExpression {
    access := node.AsPropertyAccessExpression()
    if access.QuestionDotToken != nil {
      return ""
    }
    name := identifierName(access.Name())
    if name == "" {
      return ""
    }
    segments = append(segments, name)
    node = access.Expression
  }
  root := identifierName(node)
  if root == "" || len(segments) == 0 {
    return ""
  }
  segments = append(segments, root)
  for left, right := 0, len(segments)-1; left < right; left, right = left+1, right-1 {
    segments[left], segments[right] = segments[right], segments[left]
  }
  return strings.Join(segments, ".")
}

func rewriteCallPaths(rewrite Rewrite, aliases []string) []string {
  suffix := "." + rewrite.Method
  if len(rewrite.Namespaces) != 0 {
    suffix = "." + strings.Join(rewrite.Namespaces, ".") + suffix
  }
  paths := make([]string, 0, len(aliases))
  for _, alias := range aliases {
    paths = append(paths, alias+suffix)
  }
  return paths
}

// applyRewrites parses only a JavaScript output, the one srcPath compiles to,
// then selects executable calls in registration order against the original
// immutable text. One forward traversal and builder avoid reparsing replacement
// fragments and copying the complete output for each descriptor. A consuming
// replacement skips its removed descendants; a callee-only replacement retains
// them.
func applyRewrites(outputName, text, srcPath string, rs *RewriteSet, cursors map[string]int) (string, error) {
  switch strings.ToLower(filepath.Ext(outputName)) {
  case ".js", ".jsx", ".mjs", ".cjs":
  default:
    return text, nil
  }
  rewrites := rs.byPath[srcPath]
  pos := cursors[srcPath]
  if pos >= len(rewrites) {
    return text, nil
  }
  file := parseRewriteOutput(outputName, text)
  if hasRewriteSentinel(file) {
    return text, nil
  }
  if len(file.Diagnostics()) != 0 {
    return "", fmt.Errorf("driver: invalid emitted JavaScript while locating plugin call in %s", outputName)
  }
  calls := collectEmittedRewriteCalls(file)
  emittedBindings := collectEmittedImportBindings(file)
  aliasesByRoot := map[string][]string{}
  pathsByHead := map[string][]string{}
  var out strings.Builder
  out.Grow(len(text))
  copiedThrough, callIndex := 0, 0
  for pos < len(rewrites) {
    r := rewrites[pos]
    aliases, cached := aliasesByRoot[r.RootName]
    if !cached {
      aliases = rewriteAliases(r, emittedBindings)
      aliasesByRoot[r.RootName] = aliases
    }
    head := r.RootName + "\x00" + strings.Join(r.Namespaces, "\x00") + "\x00" + r.Method
    paths, cached := pathsByHead[head]
    if !cached {
      paths = rewriteCallPaths(r, aliases)
      pathsByHead[head] = paths
    }
    found := false
    for callIndex < len(calls) {
      call := calls[callIndex]
      callIndex++
      if call.start < copiedThrough || !slices.Contains(paths, call.path) {
        continue
      }
      out.WriteString(text[copiedThrough:call.start])
      out.WriteString(r.Replacement)
      copiedThrough = call.calleeEnd
      if r.ConsumeParens {
        copiedThrough = call.end
      }
      found = true
      break
    }
    if !found {
      preview := text
      if len(preview) > 400 {
        preview = preview[:400] + "…"
      }
      return "", fmt.Errorf("driver: could not locate %s.%s(…) call in %s (tried roots %v; preview: %q)", joinRootAndNamespaces(r), r.Method, outputName, aliases, preview)
    }
    pos++
  }
  out.WriteString(text[copiedThrough:])
  cursors[srcPath] = pos
  return insertSentinel(out.String(), file), nil
}

// rewrittenOutputs maps the script output of each registered source to that
// source, by the output path the compiler writes. An output's name alone does
// not tell its source: `src/index.ts` and `src/deep/index.ts` both end in
// `index.js`. The compiler writes no output that two sources share.
func (p *Program) rewrittenOutputs(rs *RewriteSet) map[shimtspath.PathKey]string {
  sources := map[shimtspath.PathKey]string{}
  host := &pluginEmitHost{program: p.TSProgram}
  for source, rewrites := range rs.byPath {
    output := shimcompiler.OutputPathsFor(rewrites[0].File, p.TSProgram.Options(), host).JsFilePath()
    if output != "" {
      sources[shimcompiler.ProgramPathKey(p.TSProgram, output)] = source
    }
  }
  return sources
}

type emittedImportKind uint8

const (
  emittedImportDirect emittedImportKind = iota
  emittedImportDefault
  emittedImportNamespace
  emittedImportRetainedDefault
  emittedImportRetainedNamespace
)

type emittedImportBinding struct {
  name string
  kind emittedImportKind
}

// collectEmittedImportBindings recovers the identifiers TypeScript-Go
// actually assigned to top-level CommonJS imports in one emitted JavaScript
// file. The source-level import name is not enough: the emitter owns collision
// suffixes and may choose any free number. Parsing the emitted declarations
// keeps alias discovery coupled to that output instead of guessing a maximum.
func collectEmittedImportBindings(file *ast.SourceFile) map[string][]emittedImportBinding {
  bindings := map[string][]emittedImportBinding{}
  if file == nil || file.Statements == nil {
    return bindings
  }
  for _, statement := range file.Statements.Nodes {
    if statement == nil {
      continue
    }
    if statement.Kind == ast.KindImportDeclaration {
      collectRetainedImportBinding(bindings, statement.AsImportDeclaration())
      continue
    }
    if statement.Kind != ast.KindVariableStatement {
      continue
    }
    variables := statement.AsVariableStatement()
    if variables == nil || variables.DeclarationList == nil {
      continue
    }
    declarations := variables.DeclarationList.AsVariableDeclarationList()
    if declarations == nil || declarations.Declarations == nil {
      continue
    }
    for _, declaration := range declarations.Declarations.Nodes {
      if declaration == nil {
        continue
      }
      variable := declaration.AsVariableDeclaration()
      if variable == nil {
        continue
      }
      name := identifierName(variable.Name())
      module, kind, ok := emittedRequireModule(variable.Initializer)
      if name == "" || !ok {
        continue
      }
      bindings[module] = append(bindings[module], emittedImportBinding{name: name, kind: kind})
    }
  }
  return bindings
}

func collectRetainedImportBinding(bindings map[string][]emittedImportBinding, declaration *ast.ImportDeclaration) {
  if declaration == nil || declaration.ImportClause == nil {
    return
  }
  module, ok := stringLiteralValue(declaration.ModuleSpecifier)
  if !ok {
    return
  }
  clause := declaration.ImportClause.AsImportClause()
  if clause == nil {
    return
  }
  if name := identifierName(clause.Name()); name != "" {
    bindings[module] = append(bindings[module], emittedImportBinding{name: name, kind: emittedImportRetainedDefault})
  }
  if clause.NamedBindings == nil || clause.NamedBindings.Kind != ast.KindNamespaceImport {
    return
  }
  namespace := clause.NamedBindings.AsNamespaceImport()
  if namespace == nil {
    return
  }
  if name := identifierName(namespace.Name()); name != "" {
    bindings[module] = append(bindings[module], emittedImportBinding{name: name, kind: emittedImportRetainedNamespace})
  }
}

// emittedRequireModule recognizes the declaration shapes TypeScript-Go owns
// for CommonJS imports: a direct require or a require wrapped in its
// __importDefault/__importStar helper. User calls with other wrappers are not
// import declarations and therefore cannot become rewrite aliases.
func emittedRequireModule(node *ast.Node) (string, emittedImportKind, bool) {
  node = unwrapParentheses(node)
  if node == nil || node.Kind != ast.KindCallExpression {
    return "", emittedImportDirect, false
  }
  call := node.AsCallExpression()
  if call == nil || call.QuestionDotToken != nil || call.Arguments == nil || len(call.Arguments.Nodes) != 1 {
    return "", emittedImportDirect, false
  }
  if identifierName(call.Expression) == "require" {
    module, ok := stringLiteralValue(call.Arguments.Nodes[0])
    return module, emittedImportDirect, ok
  }
  helper := callExpressionName(call.Expression)
  if helper != "__importDefault" && helper != "__importStar" {
    return "", emittedImportDirect, false
  }
  module, _, ok := emittedRequireModule(call.Arguments.Nodes[0])
  if !ok {
    return "", emittedImportDirect, false
  }
  if helper == "__importDefault" {
    return module, emittedImportDefault, true
  }
  return module, emittedImportNamespace, true
}

func callExpressionName(node *ast.Node) string {
  node = unwrapParentheses(node)
  if name := identifierName(node); name != "" {
    return name
  }
  if node == nil || node.Kind != ast.KindPropertyAccessExpression {
    return ""
  }
  access := node.AsPropertyAccessExpression()
  if access == nil {
    return ""
  }
  return identifierName(access.Name())
}

func unwrapParentheses(node *ast.Node) *ast.Node {
  for node != nil && node.Kind == ast.KindParenthesizedExpression {
    expression := node.AsParenthesizedExpression()
    if expression == nil || expression.Expression == nil {
      return nil
    }
    node = expression.Expression
  }
  return node
}

func identifierName(node *ast.Node) string {
  if node == nil || node.Kind != ast.KindIdentifier {
    return ""
  }
  identifier := node.AsIdentifier()
  if identifier == nil {
    return ""
  }
  return identifier.Text
}

func stringLiteralValue(node *ast.Node) (string, bool) {
  if node == nil || node.Kind != ast.KindStringLiteral {
    return "", false
  }
  literal := node.AsStringLiteral()
  if literal == nil {
    return "", false
  }
  return literal.Text, true
}

type sourceImportKind uint8

const (
  sourceImportDefault sourceImportKind = iota
  sourceImportNamespace
  sourceImportEquals
)

type sourceImport struct {
  module string
  kind   sourceImportKind
}

// rewriteAliases binds one source import to the identifiers recovered from its
// emitted require declaration. Retained ESM imports and non-import roots keep
// their source spelling; CommonJS imports use only emitter-owned bindings so a
// nearby identifier cannot be mistaken for the plugin call.
func rewriteAliases(r Rewrite, emittedBindings map[string][]emittedImportBinding) []string {
  imported, ok := sourceImportForRoot(r.File, r.RootName)
  if !ok {
    return []string{r.RootName + ".default", r.RootName}
  }
  retainedKind := emittedImportRetainedDefault
  if imported.kind == sourceImportNamespace {
    retainedKind = emittedImportRetainedNamespace
  }
  if imported.kind != sourceImportEquals {
    for _, binding := range emittedBindings[imported.module] {
      if binding.name == r.RootName && binding.kind == retainedKind {
        return []string{r.RootName}
      }
    }
  }
  candidates := []emittedImportBinding{}
  preferred := []emittedImportBinding{}
  sourceBindings := sourceTopLevelVariableNames(r.File)
  wantKind := emittedImportDirect
  switch imported.kind {
  case sourceImportDefault:
    wantKind = emittedImportDefault
  case sourceImportNamespace:
    wantKind = emittedImportNamespace
  }
  for _, binding := range emittedBindings[imported.module] {
    if _, sourceOwned := sourceBindings[binding.name]; sourceOwned {
      continue
    }
    if !emittedNameForRoot(binding.name, r.RootName) {
      continue
    }
    candidates = append(candidates, binding)
    if binding.kind == wantKind {
      preferred = append(preferred, binding)
    }
  }
  var binding emittedImportBinding
  switch {
  case len(preferred) == 1:
    binding = preferred[0]
  case len(preferred) > 1:
    return []string{r.RootName}
  case len(candidates) == 1:
    binding = candidates[0]
  case len(candidates) > 1:
    return []string{r.RootName}
  default:
    // An ESM emit retains the source binding instead of creating a require.
    return []string{r.RootName}
  }
  if imported.kind == sourceImportDefault {
    return []string{binding.name + ".default"}
  }
  return []string{binding.name}
}

func sourceImportForRoot(file *ast.SourceFile, root string) (sourceImport, bool) {
  if file == nil || file.Statements == nil {
    return sourceImport{}, false
  }
  for _, statement := range file.Statements.Nodes {
    if statement == nil {
      continue
    }
    switch statement.Kind {
    case ast.KindImportDeclaration:
      declaration := statement.AsImportDeclaration()
      if declaration == nil || declaration.ImportClause == nil {
        continue
      }
      clause := declaration.ImportClause.AsImportClause()
      if clause == nil {
        continue
      }
      if identifierName(clause.Name()) == root {
        module, ok := stringLiteralValue(declaration.ModuleSpecifier)
        return sourceImport{module: module, kind: sourceImportDefault}, ok
      }
      if clause.NamedBindings != nil && clause.NamedBindings.Kind == ast.KindNamespaceImport {
        namespace := clause.NamedBindings.AsNamespaceImport()
        if namespace != nil && identifierName(namespace.Name()) == root {
          module, ok := stringLiteralValue(declaration.ModuleSpecifier)
          return sourceImport{module: module, kind: sourceImportNamespace}, ok
        }
      }
    case ast.KindImportEqualsDeclaration:
      declaration := statement.AsImportEqualsDeclaration()
      if declaration == nil || identifierName(declaration.Name()) != root || declaration.ModuleReference == nil ||
        declaration.ModuleReference.Kind != ast.KindExternalModuleReference {
        continue
      }
      reference := declaration.ModuleReference.AsExternalModuleReference()
      if reference != nil {
        module, ok := stringLiteralValue(reference.Expression)
        return sourceImport{module: module, kind: sourceImportEquals}, ok
      }
    }
  }
  return sourceImport{}, false
}

func sourceTopLevelVariableNames(file *ast.SourceFile) map[string]struct{} {
  names := map[string]struct{}{}
  if file == nil || file.Statements == nil {
    return names
  }
  for _, statement := range file.Statements.Nodes {
    if statement == nil || statement.Kind != ast.KindVariableStatement {
      continue
    }
    variables := statement.AsVariableStatement()
    if variables == nil || variables.DeclarationList == nil {
      continue
    }
    declarations := variables.DeclarationList.AsVariableDeclarationList()
    if declarations == nil || declarations.Declarations == nil {
      continue
    }
    for _, declaration := range declarations.Declarations.Nodes {
      if declaration == nil {
        continue
      }
      variable := declaration.AsVariableDeclaration()
      if variable == nil {
        continue
      }
      if name := identifierName(variable.Name()); name != "" {
        names[name] = struct{}{}
      }
    }
  }
  return names
}

func emittedNameForRoot(name, root string) bool {
  if name == root {
    return true
  }
  suffix := strings.TrimPrefix(name, root+"_")
  if suffix == "" || suffix == name {
    return false
  }
  for _, ch := range suffix {
    if ch < '0' || ch > '9' {
      return false
    }
  }
  return true
}

// joinRootAndNamespaces returns the human-readable "root.ns1.ns2" form of
// the rewrite's call head, used in error messages only.
func joinRootAndNamespaces(r Rewrite) string {
  if len(r.Namespaces) == 0 {
    return r.RootName
  }
  return r.RootName + "." + strings.Join(r.Namespaces, ".")
}
