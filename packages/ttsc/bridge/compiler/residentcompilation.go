// gen_shims:hand-maintained
//
// A resident `tsc -p <config>`: the compile, report and emit of upstream's
// command, answered from a Program that stays loaded between two edits.
package compiler

import (
  "context"
  "slices"
  "strings"
  "sync/atomic"
  "time"
  _ "unsafe"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/collections"
  innercompiler "github.com/microsoft/TypeScript/tsc/internal/compiler"
  innercore "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/execute/incremental"
  innerparser "github.com/microsoft/TypeScript/tsc/internal/parser"
  innertsoptions "github.com/microsoft/TypeScript/tsc/internal/tsoptions"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  innervfs "github.com/microsoft/TypeScript/tsc/internal/vfs"
  "github.com/microsoft/TypeScript/tsc/internal/vfs/cachedvfs"
)

// ResidentCompilationOptions is one `tsc` command that is run again and again.
//
// @evidence contracts/common.md#principled-implementation The fields are what a tsc process takes from its surroundings: arguments, working directory, library directory, version, filesystem, environment and clock, and the program it is. Retired alone tells the owner something a single process never meets.
// @evidence contracts/common.md#clear-and-simple-design One value carries the command and the one notice its owner can take; nothing else about the caller reaches the compiler.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No compiler option is restated here, since the arguments alone decide them.
// @evidence contracts/common.md#meaningful-documentation Each field says what it stands for in a tsc process.
// @evidence contracts/portability.md#os-neutral-implementation The filesystem and environment are passed in, so a caller can state any platform's.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type holds data.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work ResidentCompilation owns reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type acquires nothing.
type ResidentCompilationOptions struct {
  // Args are the arguments of tsc, `-p <config>` among them.
  Args []string
  // CurrentDirectory is the absolute directory tsc runs in.
  CurrentDirectory string
  // LibraryDirectory is the absolute directory of the compiler's lib.*.d.ts.
  LibraryDirectory string
  // Version is the compiler's version, which build information records. Empty
  // keeps the version this source was built with.
  Version string
  // FS is the disk, without a cache. Each compile caches what it asks.
  FS innervfs.FS
  // Environment reads one environment variable of the tsc process.
  Environment func(name string) (string, bool)
  // Now is the clock of the tsc process. Without one it is the machine's.
  Now func() time.Time
  // Start begins the tsc process of one compile on disk. command.Start is the
  // only implementation. It is given, because every plugin build compiles this
  // package and must not compile upstream's command with it.
  Start func(options *ResidentCompilationOptions, disk innervfs.FS) ResidentProcess
  // Retired, when set, runs inside a compile that loads another Program, once
  // the held one is unreachable. What the next Program borrows is all that is
  // left of it. A replacement of every checked source gives it up before the
  // next is parsed. Any other load compares the two first, so it runs before
  // the next one is checked. It must not call the compilation.
  Retired func()
}

// ResidentProcess is the tsc process one compile stands for: its clock, what it
// has read and upstream's command functions.
//
// @evidence contracts/common.md#principled-implementation The methods are those of a tsc process that a compile asks; what upstream's command does with a Program stays upstream's.
// @evidence contracts/common.md#clear-and-simple-design One interface separates the held Program from the command around it.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Neither side restates a step of the other.
// @evidence contracts/common.md#meaningful-documentation The type and each method say what they stand for.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type declares methods.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type declares methods.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work ResidentCompilation owns reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A compile holds its process only until it returns.
type ResidentProcess interface {
  // Now is the clock of the process.
  //
  // @evidence contracts/common.md#principled-implementation Every step is timed by the one clock that upstream's statistics read.
  // @evidence contracts/common.md#clear-and-simple-design One reading without arguments.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts The clock is asked; no time is carried over from another compile.
  // @evidence contracts/common.md#meaningful-documentation The comment says whose clock it is.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation The implementation reads the clock.
  // @evidenceExclude contracts/performance.md#efficient-algorithms The method declares one reading.
  // @evidenceExclude contracts/performance.md#reuse-equivalent-work A clock reading is not reused.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A time holds nothing.
  Now() time.Time
  // ExtendedConfigs holds the extended configs that this process has read.
  //
  // @evidence contracts/common.md#principled-implementation It is upstream's own cache type, which the config parser and the compiler host both ask.
  // @evidence contracts/common.md#clear-and-simple-design One accessor of one cache.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts No config text is kept beside the cache.
  // @evidence contracts/common.md#meaningful-documentation The comment says what the cache holds and for whom.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation Upstream keys the cache by its own paths.
  // @evidenceExclude contracts/performance.md#efficient-algorithms The method returns a held value.
  // @evidence contracts/performance.md#reuse-equivalent-work A config that several configs extend is parsed once for each compile.
  // @evidence contracts/performance.md#bound-retention-and-release-resources The Program's host can retain this cache independently of the process. Each new compile starts with a fresh cache.
  ExtendedConfigs() innertsoptions.ExtendedConfigCache
  // Emit checks and writes the Program, and returns tsc's exit status and what
  // tsc prints.
  //
  // @evidence contracts/common.md#principled-implementation The implementation calls the function that upstream's command calls.
  // @evidence contracts/common.md#clear-and-simple-design One record in, and tsc's two results out.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts Status and text are upstream's and are not derived from the diagnostics here.
  // @evidence contracts/common.md#meaningful-documentation The comment names both results.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation The Program writes through the filesystem it was given.
  // @evidenceExclude contracts/performance.md#efficient-algorithms Upstream owns the check and the emit.
  // @evidence contracts/performance.md#reuse-equivalent-work The view in the record answers for files that did not change.
  // @evidence contracts/performance.md#bound-retention-and-release-resources The record ends with the compile. The caller owns the output string.
  Emit(ctx context.Context, emit ResidentEmit) (status int, output string)
}

// ResidentEmit is a Program that is ready to be checked and written.
//
// @evidence contracts/common.md#principled-implementation The fields are what upstream's command hands to its own emit function.
// @evidence contracts/common.md#clear-and-simple-design One flat record.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Both command lines are the parsed ones; no option is copied out of them.
// @evidence contracts/common.md#meaningful-documentation Each field says what it is where its name does not.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type holds data.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type holds data.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work ResidentCompilation owns reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The record ends with the call that takes it.
type ResidentEmit struct {
  Program *Program
  // View answers the diagnostics of Program and emits it.
  View ProgramLike
  // Command is the parsed command line and Config the config it names.
  Command, Config *innertsoptions.ParsedCommandLine
  // The times are what the steps before took, and zero for a step left out.
  ConfigTime, ParseTime, BuildInfoReadTime, ChangesComputeTime time.Duration
}

// ResidentChange names what changed since the previous compile.
//
// @evidence contracts/common.md#principled-implementation Only a complete list of changes proves that every other file is as it was.
// @evidence contracts/common.md#clear-and-simple-design The watch supplies its event facts and the ordered list its client can reuse.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The zero value claims nothing, so a caller that knows nothing gets a full load.
// @evidence contracts/common.md#meaningful-documentation Each field says what it promises.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type holds data.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type holds data.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work ResidentCompilation owns reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type acquires nothing.
type ResidentChange struct {
  // Paths are the absolute paths that changed, appeared or left.
  Paths []string
  // External are those of Paths that somebody other than the compiler reads.
  // Only paths outside both the Program and its resolution inputs can be skipped.
  External []string
  // Complete says that Paths misses no change.
  Complete bool
  // Invalidate asks for a load whatever Paths says.
  Invalidate bool
  // ListedFiles is the ordered file list the caller still holds. A load
  // can omit an identical nonempty list. It cannot skip the load itself.
  ListedFiles []string
}

// ResidentCompilationResult is the answer of one compile.
//
// @evidence contracts/common.md#principled-implementation Status and Output are what the tsc process would have ended with and printed.
// @evidence contracts/common.md#clear-and-simple-design One flat record, with the counts beside the answer.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A command this host does not serve is declined instead of answered in part.
// @evidence contracts/common.md#meaningful-documentation Each field states its meaning and when it is empty.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type holds data.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type holds data.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work ResidentCompilation owns reuse.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The record belongs to the caller and holds no Program.
type ResidentCompilationResult struct {
  // Declined says that nothing was compiled, reported or written, and that the
  // caller has to run tsc itself.
  Declined bool
  // Status is tsc's exit status.
  Status int
  // Output is what tsc prints to its standard output.
  Output string
  // ProgramFiles names the files of a loaded Program in its own order.
  // It is nil for an update in place or an exact match with a nonempty
  // ListedFiles. A load that removes the last file returns an empty slice.
  ProgramFiles []string
  // Loaded says that a Program was built instead of updated in place.
  Loaded bool
  // Parsed counts the files this compile parsed and Checked those it checked.
  Parsed, Checked int
}

// ResidentCompilation answers one `tsc -p <config>` command again after each
// edit. It holds the Program and upstream's incremental state between compiles,
// as `tsc --watch` does, and reports and emits through the same upstream
// functions the command itself calls. So an edit costs the files it affects.
//
// A compile that knows every change updates a small set of sources in place.
// A large edit or a change of imports builds one Program over the same config.
// An incomplete change reads the config again. Each build takes every file
// that still reads the same from the previous Program.
//
// An invalidation, an incomplete list, recovery from a missing or unreadable
// config or a report naming the project's build information reads that
// document again even if its metadata did not move.
// A complete source-only change needs just the metadata checks.
//
// The incremental state also serves a project that keeps no build information.
// Only affected files are written then, as with `tsc --watch`: an output that
// somebody else deleted returns with the next change of its source. Where tsc
// --watch leaves the JavaScript of a file as it was although a declaration it
// follows moved behind a re-export, it is written here (samchon/ttsc#2912).
//
// After an output that could not be written, the compile keeps nothing and
// leaves empty build information, so the next one checks and writes every file.
// tsc --incremental repeats the report instead and leaves the output as it is.
// Where a declaration follows the refused output of its source, it ends with a
// stack trace, and the answer here is the report a plain tsc prints.
//
// Other build information has the content tsc gives it, with four exceptions:
//
//   - A file can lack the declaration signature tsc records. The state withdraws
//     every signature after a change of options or of the global scope, and
//     computes one only for a comparison. Writing the declaration records it
//     again, so only a file that writes none stays without. Under stripInternal
//     that signature leaves out what importers see, so a file with an internal
//     member stays without as well once it is not written. The next build then
//     compares more, never less.
//   - In a project that writes no declarations, tsc can list more files for a
//     check while another file has a syntax error. It has no declaration to
//     compare that file with, so it lists every importer. The state here knows
//     that the declaration stayed and keeps their results. An edit that changes
//     the declaration marks the importers in both.
//   - tsc can repeat a diagnostic from build information that the edit outdated,
//     in its report too. It compares declarations as text, so it keeps the
//     results of the importers of a barrel whose target was deleted, or of an
//     internal member that was, and a place in the old text of another file. The
//     answer here is that of a build that finds no build information.
//   - While noEmit or noEmitOnError holds the outputs back, a file can wait for
//     its JavaScript that tsc lists for its declaration alone, or not at all.
//
// Commands that print something other than a build, that trace, or that run
// code of the project's packages are declined, and so is a config that cannot
// be read. A value is not safe for concurrent use.
//
// @evidence contracts/common.md#principled-implementation Parsing, Program construction, incremental state, report and emit are the calls upstream's command and watch make; the host only decides whether the held Program still stands.
// @evidence contracts/common.md#clear-and-simple-design One value owns the parsed config, the Program and its incremental state, and one method answers a cycle.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing upstream prints or writes is imitated: a command without an equal answer here is declined.
// @evidence contracts/common.md#meaningful-documentation Native prose states what is held, both kinds of compile, the deleted output, the outputs tsc --watch leaves outdated and the declined commands.
// @evidence contracts/portability.md#os-neutral-implementation Every file operation goes through the given filesystem and path identity through its case policy.
// @evidenceExclude contracts/performance.md#efficient-algorithms Compile owns the processing strategy.
// @evidence contracts/performance.md#reuse-equivalent-work Program structure, parsed files, diagnostics and emit state move from one compile to the next under upstream's own proofs.
// @evidence contracts/performance.md#bound-retention-and-release-resources The host holds one parsed config and one Program with its incremental state, as tsc --watch does; each compile's filesystem cache ends with it, and Rest ends the checkers of the last one.
type ResidentCompilation struct {
  options ResidentCompilationOptions
  command *innertsoptions.ParsedCommandLine
  config  *innertsoptions.ParsedCommandLine
  program *Program
  // A graph rebuild can keep the parsed config. Match its earlier misses
  // against the new members (#3396) and keep its manifest reads (#3370).
  configLookups MissedLookups
  configInputs  []tspath.RootedFilePath
  missed        MissedMembers
  inputs        map[tspath.PathKey]struct{}
  state         ResidentDiagnostics
  // broken is true after a config that could not be read. The held Program then
  // belongs to the config before it.
  broken bool
  // rested suppresses another Rest until a compile may need checkers.
  rested bool
  // globalsClear records an empty global stage before semantic checking.
  // Rest preserves the same files, resolutions and options.
  globalsClear bool
  // In-place updates preserve check eligibility. Count only until no
  // in-place batch can replace every checked source (#3424).
  checkedSources int
  // recorded is the project's own build information as the last compile left it.
  recorded fileStamp
}

// NewResidentCompilation returns a host that has compiled nothing yet.
//
// @evidence contracts/common.md#principled-implementation The version is set before any Program exists, because build information is accepted and written under it.
// @evidence contracts/common.md#clear-and-simple-design One constructor stores the command.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is loaded ahead of a request.
// @evidence contracts/common.md#meaningful-documentation Native prose states that no work was done.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Construction performs no native operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms Construction assigns fields.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Construction shares nothing.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources ResidentCompilation states what it holds.
func NewResidentCompilation(options ResidentCompilationOptions) *ResidentCompilation {
  if options.Version != "" {
    compilerVersion = options.Version
  }
  return &ResidentCompilation{options: options}
}

// Compile answers the command for the disk as it is now. change names what
// moved since the previous call; the first call loads whatever it says.
//
// @evidence contracts/common.md#principled-implementation Updates require known source changes and recheck missed resolutions. Reading the config proved that its spelling names a file, so the command's directory probe cannot identify a missing alias while that config holds.
// @evidence contracts/common.md#clear-and-simple-design Follow or load, take the generation over, report and emit: four steps in one place.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Build information that another process wrote or deleted meanwhile replaces the held state instead of being overwritten.
// @evidence contracts/common.md#meaningful-documentation Native prose states the disk it answers for and the first call.
// @evidence contracts/portability.md#os-neutral-implementation Paths are converted by the compiler's own rooted conversion; one it refuses costs a load.
// @evidence contracts/performance.md#efficient-algorithms A load filters directory misses before indexing and counts checked sources and matches resolution aliases through the cached disk while listing names. Small edits copy the index once per changed text up to a fixed limit. Only those edits need inspection for complete replacement. Larger batches resolve the graph once and can detach old trees in two linear passes. A fixed check records other replaced modules while collecting pending signatures on a possible large reload. Above the replacement limit it scans current files and prior edges at most once if any signature remains. It queues each replaced module at most once to skip old emits with no surviving reader. Leaving a fixed check materializes deferred outputs in one pass unless upstream supplied a fresh or restored snapshot.
// @evidence contracts/performance.md#reuse-equivalent-work Equal text shares its held parse across the replacement limit. Only the unchanged generation can reuse a clear global stage. A settled noEmit command without statistics or build information can preserve rest through cached diagnostics. The command still reports and emits on each request. A reload compares an acknowledged list in order and copies its prefix only at the first mismatch. In-place edits preserve membership, script kinds and check directives. A fixed check can keep the loaded graph and start fresh when no checked text survives or a full semantic restart is already known. Partial updates compare declarations only while results can survive. Fixed checks skip the extra script walk.
// @evidence contracts/performance.md#bound-retention-and-release-resources A fixed check can release the old Program, checkers and changed trees before parsing a full replacement, and tells its owner at that point. Every other load tells it after the comparison. Its reading table holds at most one entry per prior source until construction finishes. The reader index and traversal queue expire after filtering and each has at most one entry per replaced module. A fixed check keeps the pending output queue only while declaration checks can still need it.
func (c *ResidentCompilation) Compile(change ResidentChange) ResidentCompilationResult {
  ctx := context.Background()
  wasFixed := c.state.fixedCheckOnly
  recorder := RecordMissedLookups(c.options.FS)
  disk := &residentSourceFS{FS: cachedvfs.From(recorder)}
  defer disk.DisableAndClearCache()
  process := c.options.Start(&c.options, disk)
  host := &parsingHost{CompilerHost: innercompiler.NewCompilerHost(disk, tspath.RootedDirectoryPathFromAbsolute(c.options.LibraryDirectory), process.ExtendedConfigs(), nil, nil)}

  // --diagnostics prints a line for each step that took time. An update reads no
  // config and prints none for it.
  emit, started := ResidentEmit{}, process.Now()
  since := func() time.Duration { return process.Now().Sub(started) }
  // A late addition or removal can require fresh configuration after the
  // first edits were read. Keep those observations for this compile (#3139).
  var program *Program
  var loaded bool
  var replaced []*innerast.SourceFile
  var readings map[tspath.PathKey]sourceReading
  // A complete report covers only the interval since the previous call.
  // After a declined config load both the Program and its build information
  // predate that interval. configure clears broken on recovery (#3156).
  if c.broken {
    change.Complete = false
  }
  if c.program != nil && change.Complete && !change.Invalidate {
    if len(change.Paths) != 0 {
      readings = make(map[tspath.PathKey]sourceReading)
    }
    program, loaded, replaced = c.follow(ctx, change, host, readings)
  }
  if program == nil {
    started = process.Now()
    if !c.configure(disk, process.ExtendedConfigs()) {
      return ResidentCompilationResult{Declined: true}
    }
    c.configLookups = recorder.TakeConfig()
    c.configInputs = append(c.configLookups.Manifests, c.configInputs...)
    // The command asks whether -p names a directory before reading the
    // config. Its exact file spelling cannot be a dangling directory while
    // this config holds. Keep every other alias for member edits (#3229).
    config := c.config.ConfigName().AsPath()
    c.configLookups.Directories = slices.DeleteFunc(c.configLookups.Directories, func(directory tspath.RootedDirectoryPath) bool {
      return directory.AsPath() == config
    })
    emit.ConfigTime = since()
    started = process.Now()
    program, loaded = loadOver(ctx, c.config, c.program, host, readings), true
  }
  emit.ParseTime = since()
  // The load may have retired the held Program already.
  retires := loaded && c.program != nil
  // An update keeps every resolution, and so what they missed.
  if missed := recorder.Settle(); loaded {
    c.missed = missed.MembersWithConfig(program, c.options.FS, c.configLookups)
    c.inputs = missed.ResolutionInputs(program, c.config, disk, c.configInputs)
  }

  started = process.Now()
  restored := c.restoreRequired(program, change, loaded, disk)
  if restored {
    replaced = nil
    c.state.restore(readBuildInfoProgram(c.config, buildInfoPastRefusals{incremental.NewBuildInfoReader(host)}, host))
    c.state.plain = true
  } else if (loaded && replacesEveryCheckedSource(c.program, program)) || c.replacedAllChecks(replaced) {
    replaced = nil
    c.state.restore(nil)
  }
  read := since()
  if program != c.program {
    c.globalsClear = false
    c.rested = false
  } else if c.rested {
    // A settled wrapper of this Program skips advance and signature work.
    // Outputs, build information and statistics can ask the Program for
    // checkers outside the diagnostic stages observed by the view (#3547).
    options := program.Options()
    c.rested = c.state.Settled() && options.NoEmit.IsTrue() && !options.IsIncremental() &&
      !options.Diagnostics.IsTrue() && !options.ExtendedDiagnostics.IsTrue()
  }
  c.program = program
  started = process.Now()
  c.state.begin(ctx, program, replaced...)
  if restored {
    c.state.forgetStrippedSignatures()
  } else if wasFixed && !c.state.fixedCheckOnly && !c.state.initial {
    // Build information can become visible without a file to restore.
    // Recreate the current queue as computeProgramFileChanges does, including
    // declaration checks in case a new error blocks them (#3292, #3306).
    if kinds := incremental.GetFileEmitKind(program.Options()); kinds != 0 {
      snapshot := snapshotOf(c.state.wrapper)
      snapshot.pendingEmit.Clear()
      for _, file := range program.GetSourceFiles() {
        snapshot.markOutputs(file.PathKey(), kinds, nil)
      }
    }
  }
  if c.config.CompilerOptions().IsIncremental() {
    emit.BuildInfoReadTime, emit.ChangesComputeTime = read, since()
  }
  // The comparison finished with the former Program and removed diagnostic
  // links to its replaced trees. Collect before checking again (#3440, #3510).
  if retires && c.options.Retired != nil {
    c.options.Retired()
  }

  view := &residentProgram{
    incrementalProgram: c.state.wrapper,
    state:              &c.state,
    globalsClear:       c.globalsClear,
    rested:             c.rested,
  }
  emit.Program, emit.View, emit.Command, emit.Config = program, view, c.command, c.config
  status, output := process.Emit(ctx, emit)
  c.globalsClear = view.globalsClear
  // Only Diagnostics clients ask for paths and moved declarations. Here
  // recovery and script scheduling have already taken what they need (#3263).
  c.state.checkedPaths, c.state.moved = nil, nil
  // writeMoved has finished comparing the extra outputs (#3268).
  c.state.reached = nil
  c.recorded = c.buildInfo()
  checked := c.state.Checked()
  c.rested = view.rested && checked == 0
  if view.refused {
    // The state counts the output as written.
    c.state.restore(nil)
  } else if c.state.fixedCheckOnly && (!program.Options().GetEmitDeclarations() || view.declarationsChecked) {
    // The declaration pass consumed DtsErrors and kept the diagnostics in
    // their own cache. Only unwritable outputs remain. An earlier error can
    // skip that pass, leaving checks for the repair (#3292, #3306).
    snapshotOf(c.state.wrapper).pendingEmit.Clear()
  }

  var names []string
  if loaded {
    files := program.GetSourceFiles()
    // A reload can keep the same files even when every text changed.
    // Compare while counting and copy the matched prefix only on a miss.
    if len(change.ListedFiles) == 0 || len(change.ListedFiles) != len(files) {
      names = make([]string, len(files))
    }
    c.checkedSources = 0
    count := c.state.fixedCheckOnly && !program.Options().NoCheck.IsTrue()
    // This pass supplies every eligible source's physical key, including
    // independent aliases of missed files. Later batches need no probes.
    for index, file := range files {
      // A source and a resolution input can be separate links to a
      // third name. Join them while the load's realpath cache is live.
      // Only the alias keys survive. An edit needs no new link walk.
      physical := program.CaseSensitivity().PathKey(disk.Realpath(file.FileName().AsPath()))
      if _, shared := c.inputs[physical]; shared || strings.EqualFold(physical.BaseName(), "package.json") {
        c.inputs[file.PathKey()] = struct{}{}
      }
      if physical != file.PathKey() {
        if c.missed.aliases == nil {
          c.missed.aliases = make(map[tspath.PathKey]tspath.PathKey)
        }
        c.missed.aliases[file.PathKey()] = physical
      }
      name := file.FileName().AsString()
      if names == nil && change.ListedFiles[index] != name {
        names = make([]string, len(files))
        copy(names, change.ListedFiles[:index])
      }
      if names != nil {
        names[index] = name
      }
      if count && c.checkedSources <= maxFileReplacements && !program.SkipTypeChecking(file, true) {
        c.checkedSources++
      }
    }
  }
  disk.aliases = c.missed.aliases
  return ResidentCompilationResult{
    Status:       status,
    Output:       output,
    ProgramFiles: names,
    Loaded:       loaded,
    Parsed:       int(host.parsed.Load()),
    Checked:      checked,
  }
}

// A successful ReuseProgram keeps the same check directives, script kinds
// and project membership. Each replaced source occurs once. A skipped edit
// cannot stand for a checked source that kept its old text (#3424).
func (c *ResidentCompilation) replacedAllChecks(replaced []*innerast.SourceFile) bool {
  remaining := c.checkedSources
  if remaining == 0 || len(replaced) < remaining {
    return false
  }
  for _, file := range replaced {
    if !c.program.SkipTypeChecking(file, true) {
      remaining--
    }
  }
  return remaining == 0
}

// A check with no output or build information can start from the loaded
// Program when no checked text survives. Comparing declarations then has
// no diagnostics to save and can rebuild the previous checkers after Rest
// (#3138). A reported path alone says nothing about whether its text moved.
func replacesEveryCheckedSource(previous, current *Program) bool {
  options := current.Options()
  if previous == nil || !options.NoEmit.IsTrue() || options.IsIncremental() || options.Build.IsTrue() || options.NoCheck.IsTrue() {
    return false
  }
  checked := false
  for _, file := range current.GetSourceFiles() {
    if current.SkipTypeChecking(file, true) {
      continue
    }
    checked = true
    old := previous.GetSourceFileByPath(file.PathKey())
    if old == file || old != nil && old.Text() == file.Text() {
      return false
    }
  }
  return checked
}

// Holds reports whether the held Program can answer for path, and whether it
// read that file as the disk has it now: its spelling and text still match,
// and no lookup that missed the file finds it by now.
//
// member is false for a path outside the Program, a path redirected to another
// installation of a package, and a package.json or config that an import made
// a member. After a config that could not be read, the held Program belongs to
// another one and answers for no path.
//
// @evidence contracts/common.md#principled-implementation The parsed text is compared with a new read of the uncached disk, and MissedMembers asks the failed lookups again.
// @evidence contracts/common.md#clear-and-simple-design One lookup, one read and two comparisons; nothing held changes.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No time or size stands for the text, and a file that cannot be read is not the same.
// @evidence contracts/common.md#meaningful-documentation Native prose states both results, the members it does not answer for and the broken config.
// @evidence contracts/portability.md#os-neutral-implementation The path is converted by the compiler's own rooted conversion and looked up under its case policy.
// @evidence contracts/performance.md#efficient-algorithms One indexed lookup and at most one read. The current resolution index includes source aliases.
// @evidence contracts/performance.md#reuse-equivalent-work Membership shares the manifest index while the Program keeps its resolutions.
// @evidence contracts/performance.md#bound-retention-and-release-resources Only the current config and graph retain manifest names. The next load retires the index of renamed targets.
func (c *ResidentCompilation) Holds(path string) (member, same bool) {
  return c.Membership([]string{path})
}

// Membership answers one question about several paths. A changed member
// decides the answer even beside an unknown path. Otherwise the answer is
// known only when the Program can answer for every path (#3133).
//
// @evidence contracts/common.md#principled-implementation The held spelling and text must still agree and a previously missed lookup must still fail.
// @evidence contracts/common.md#clear-and-simple-design Holds and the compile server use the same decision for one path or many.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A known change outweighs an unknown candidate in either order.
// @evidence contracts/common.md#meaningful-documentation The summary states which mixed batches have a known answer.
// @evidence contracts/portability.md#os-neutral-implementation Distinct rooted spellings still reach the compiler's own case and redirect checks.
// @evidence contracts/performance.md#efficient-algorithms Read each distinct eligible name once. Probe missed lookups in one batch across both resolution phases. Resolution input checks are keyed lookups.
// @evidence contracts/performance.md#reuse-equivalent-work Equal names share their source read. Siblings share ancestor probes across both phases. Members share the resolution input index.
// @evidence contracts/performance.md#bound-retention-and-release-resources Candidate names and keys live only for this question. Renamed manifest targets remain indexed until the next load.
func (c *ResidentCompilation) Membership(paths []string) (known, same bool) {
  if c.program == nil || c.broken || len(paths) == 0 {
    return false, false
  }
  known = true
  var one [1]tspath.PathKey
  members := one[:0]
  var seen map[tspath.RootedFilePath]struct{}
  if len(paths) > 1 {
    members = make([]tspath.PathKey, 0, len(paths))
    seen = make(map[tspath.RootedFilePath]struct{}, len(paths))
  }
  for _, path := range paths {
    name, ok := tspath.TryRootedFilePathFromAbsolute(path)
    if !ok {
      known = false
      continue
    }
    if seen != nil {
      if _, found := seen[name]; found {
        continue
      }
      seen[name] = struct{}{}
    }
    key := c.program.PathKeyForFileName(name)
    file := c.program.GetSourceFileByPath(key)
    if file == nil || !c.canFollow(key, file) {
      known = false
      continue
    }
    if c.missed.Respelled(c.program, c.options.FS, file, name) {
      return true, false
    }
    if text, ok := c.options.FS.ReadFile(file.FileName()); !ok || text != file.OriginalText() {
      return true, false
    }
    members = append(members, key)
  }
  if c.missed.Has(c.options.FS, members...) {
    return true, false
  }
  return known, known
}

// UnresolvedLookups says where the compiler looks now for the imports the held
// Program could not resolve. known is false while no Program is held that
// belongs to the present config.
//
// @evidence contracts/common.md#principled-implementation The held Program is the one the last answer reported, so the lookups are those of its unresolved imports.
// @evidence contracts/common.md#clear-and-simple-design The method lends the held Program and the disk to UnresolvedLookupsOf.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Without a Program that stands for the config it says so and names nothing.
// @evidence contracts/common.md#meaningful-documentation The prose states whose imports are meant and when nothing is known.
// @evidence contracts/portability.md#os-neutral-implementation The compile's own filesystem answers.
// @evidence contracts/performance.md#efficient-algorithms Each path is asked once for all imports of the call.
// @evidence contracts/performance.md#reuse-equivalent-work The held Program saves the compiler process that would load it again (samchon/ttsc#2895).
// @evidence contracts/performance.md#bound-retention-and-release-resources The cache of the disk ends with the call.
func (c *ResidentCompilation) UnresolvedLookups() (lookups UnresolvedLookups, known bool) {
  if c.program == nil || c.broken {
    return UnresolvedLookups{}, false
  }
  return UnresolvedLookupsOf(c.program, cachedvfs.From(c.options.FS)), true
}

// Rest gives up the checkers of the held Program, which hold every type the last
// compile resolved. An owner calls it when no request waits. The parsed files,
// the resolutions and the incremental state stay, so the next compile answers
// as it would have and checks the same files.
//
// An unchanged check that only reads cached diagnostics can keep the rested
// Program. A later query for globals, declaration signatures or statistics
// can create checkers again. If upstream refuses reuse, the Program stays.
//
// @evidence contracts/common.md#principled-implementation A checker belongs to one Program generation, so upstream's own reuse of a Program over the same files yields the same generation without them.
// @evidence contracts/common.md#clear-and-simple-design The compilation replaces its Program and has the state follow; when to rest is the owner's decision.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No checker is emptied in place, and a Program upstream refuses to reuse stays as it is.
// @evidence contracts/common.md#meaningful-documentation The comment describes state retained across rest, reuse failure and later uses of checkers.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing is read from the disk.
// @evidence contracts/performance.md#efficient-algorithms A successful replacement copies the file list, path index and package cache once. No file is parsed, bound or checked.
// @evidence contracts/performance.md#reuse-equivalent-work Rest returns immediately until Compile encounters a new generation or possible checker work.
// @evidence contracts/performance.md#bound-retention-and-release-resources Successful reuse releases the former Program and its checkers from the host. A refusal retains that one Program.
func (c *ResidentCompilation) Rest() {
  if c.program == nil || c.rested {
    return
  }
  c.rested = true
  if fresh := withoutCheckers(c.program); fresh != nil {
    c.state.replaceProgram(c.program, fresh)
    c.program = fresh
  }
}

// withoutCheckers returns a Program over program's files that has made no
// checker yet, or nil when upstream does not reuse program.
func withoutCheckers(program *Program) *Program {
  host := program.Host()
  // The host of an earlier replacement answers one file of that one.
  if replaced, ok := host.(*parsedFileHost); ok {
    host = replaced.CompilerHost
  }
  for _, file := range program.GetSourceFiles() {
    if file.ContentMapper() != "" {
      continue
    }
    if fresh, _, ok := program.ReuseProgram(file.PathKey(), &parsedFileHost{CompilerHost: host, file: file}, nil, nil); ok {
      return fresh
    }
  }
  return nil
}

// Each upstream ReuseProgram copies the file list and path index. Limit those
// copies to 32 pointers and 32 index entries per project file across a batch
// (about 1 KiB of payload per file on a 64-bit host). Beyond that, resolve the
// graph once from the same readings (samchon/ttsc#3066).
const maxFileReplacements = 32

// follow moves the held Program to change, or returns nil when only the config
// can say what the Program is now. Only a successful series of plain
// file replacements supplies the old files to the signature comparison.
func (c *ResidentCompilation) follow(ctx context.Context, change ResidentChange, host *parsingHost, readings map[tspath.PathKey]sourceReading) (next *Program, loaded bool, replaced []*innerast.SourceFile) {
  external := make(map[string]struct{}, len(change.External))
  for _, path := range change.External {
    external[path] = struct{}{}
  }
  mapped := false
  var members []tspath.PathKey
  for _, path := range change.Paths {
    name, ok := tspath.TryRootedFilePathFromAbsolute(path)
    if !ok {
      return nil, false, nil
    }
    key := c.program.PathKeyForFileName(name)
    // Coalesce exact repeats. Two spellings of one key need a new listing
    // even when the first notification still named the held file.
    if reading, read := readings[key]; read {
      if reading.name != name {
        return nil, false, nil
      }
      continue
    }
    file := c.program.GetSourceFileByPath(key)
    if file == nil {
      if _, foreign := external[path]; foreign && !tspath.FileExtensionIs(name.AsString(), ".json") {
        if _, input := c.inputs[key]; !input {
          physical := c.program.CaseSensitivity().PathKey(host.FS().Realpath(name.AsPath()))
          if _, input := c.inputs[physical]; !input {
            continue
          }
        }
      }
      return nil, false, nil
    }
    if !c.canFollow(key, file) || c.missed.Respelled(c.program, c.options.FS, file, name) {
      return nil, false, nil
    }
    members = append(members, key)
    text, ok := host.FS().ReadFile(file.FileName())
    if !ok {
      return nil, false, nil
    }
    // Compare before storing the reading so equal disk copies can go
    // immediately (#3197, #3411). The loader then reuses the decision.
    // Only the replacement list stops at the reload boundary (#3106).
    reading := sourceReading{file: file, name: file.FileName(), text: text}
    if held := file.Text(); text == held {
      reading.text = held
    } else {
      if file.ContentMapper() == "" {
        reading.file = nil
      } else {
        mapped = true
      }
      if len(replaced) <= maxFileReplacements {
        replaced = append(replaced, file)
      }
    }
    readings[key] = reading
  }
  // An update keeps the resolutions that missed a file, whatever its text.
  if c.missed.Has(c.options.FS, members...) {
    return nil, false, nil
  }
  if len(replaced) > maxFileReplacements {
    if c.state.fixedCheckOnly && replacesHeldTexts(c.program, readings) {
      // Rest still shares every old tree. A private check with no surviving
      // checked text has no comparison or output to carry over (#3307, #3369).
      // Lend the skipped files directly, including any the batch did not read.
      for _, file := range c.program.GetSourceFiles() {
        key := file.PathKey()
        if _, ok := readings[key]; !ok {
          readings[key] = sourceReading{file: file}
        }
      }
      replaced = nil
      c.state.restore(nil)
      c.program = nil
      // Nothing of the former generation is reachable, and nothing of the
      // next exists. Later the heap holds both (#3063).
      if c.options.Retired != nil {
        c.options.Retired()
      }
    }
    return loadOver(ctx, c.config, c.program, host, readings), true, nil
  }
  next = c.program
  for _, file := range replaced {
    key := file.PathKey()
    // The next Program takes this parse instead of reading the file again.
    reading := readings[key]
    reading.file = host.parse(file.ParseOptions(), reading.text)
    readings[key] = reading
    parsedHost := &parsedFileHost{CompilerHost: host, file: reading.file}
    if reused, _, ok := next.ReuseProgram(key, parsedHost, nil, nil); ok {
      next = reused
      continue
    }
    return loadOver(ctx, c.config, next, host, readings), true, nil
  }
  // A content mapper can replace supplemental files as well.
  if mapped {
    replaced = nil
  }
  return next, false, replaced
}

// replacesHeldTexts checks the old membership before a large batch loads.
// A mapped file needs the mapper's own read, even when checking skips it.
func replacesHeldTexts(program *Program, readings map[tspath.PathKey]sourceReading) bool {
  if program.Options().NoCheck.IsTrue() {
    return false
  }
  checked := false
  for _, file := range program.GetSourceFiles() {
    if file.ContentMapper() != "" {
      return false
    }
    if program.SkipTypeChecking(file, true) {
      continue
    }
    // Before the first parse, a reading without a tree proves an edit.
    reading, read := readings[file.PathKey()]
    if !read || reading.name != file.FileName() || reading.file != nil {
      return false
    }
    checked = true
  }
  return checked
}

// canFollow reports whether the source text can answer for key. A package
// redirect indexes another installation's file under this key (#3067).
// A manifest or config decides more than the source text alone.
func (c *ResidentCompilation) canFollow(key tspath.PathKey, file *innerast.SourceFile) bool {
  _, input := c.inputs[key]
  return file.PathKey() == key && !input && !strings.EqualFold(file.FileName().BaseName(), "package.json")
}

// commandInputs sees exactly the response files read by upstream, including
// nested arguments. It lends the parser the same filesystem as the load.
type commandInputs struct {
  innervfs.FS
  files []tspath.RootedFilePath
}

func (d *commandInputs) ReadFile(path tspath.RootedFilePath) (string, bool) {
  text, ok := d.FS.ReadFile(path)
  if ok {
    d.files = append(d.files, path)
  }
  return text, ok
}

// configure parses the command and its config as upstream's command does. It
// returns false for a command that is declined.
func (c *ResidentCompilation) configure(disk innervfs.FS, extended innertsoptions.ExtendedConfigCache) bool {
  arguments := &commandInputs{FS: disk}
  command := innertsoptions.ParseCommandLine(c.options.Args, arguments, tspath.RootedDirectoryPathFromAbsolute(c.options.CurrentDirectory))
  options := command.CompilerOptions()
  if len(command.Errors) != 0 || options.Project == "" || len(command.FileNames()) != 0 || !servesOptions(options) {
    return c.decline()
  }
  config := tspath.RootedFilePathFromPath(options.Project)
  if directory := tspath.RootedDirectoryPathFromPath(options.Project); disk.DirectoryExists(directory) {
    config = directory.ResolveFile("tsconfig.json")
  }
  // A config that cannot be read compiles nothing, so what the outputs were
  // written from still stands, and so does the held Program.
  c.broken = true
  if !disk.FileExists(config) {
    return false
  }
  var raw *collections.OrderedMap[string, any]
  if given, ok := command.Raw.(*collections.OrderedMap[string, any]); ok {
    raw = &collections.OrderedMap[string, any]{}
    raw.Set("compilerOptions", given)
  }
  key := disk.CaseSensitivity().PathKey(config.AsPath())
  parsed, fatal := innertsoptions.GetParsedCommandLineOfConfigFilePath(config, key, options, raw, innertsoptions.NewDefaultParseConfigHost(disk), extended)
  if len(fatal) != 0 {
    return false
  }
  if !servesOptions(parsed.CompilerOptions()) {
    return c.decline()
  }
  c.command, c.config, c.broken = command, parsed, false
  c.configInputs = arguments.files
  // Only the command can rule out future script writes. A config or
  // response file can enable them again. Build information also carries
  // pending writes to other commands, even under noEmit (#3289).
  c.state.fixedCheckOnly = options.NoEmit.IsTrue() && parsed.CompilerOptions().NoEmit.IsTrue() &&
    !parsed.CompilerOptions().IsIncremental() &&
    !slices.ContainsFunc(c.options.Args, func(arg string) bool { return strings.HasPrefix(arg, "@") })
  return true
}

// decline forgets what is held. The caller's tsc writes the outputs now, and
// the held state would not know what they were written from.
func (c *ResidentCompilation) decline() bool {
  *c = ResidentCompilation{options: c.options}
  return false
}

// servesOptions reports whether a compile with options is an ordinary build
// whose whole effect this host has.
func servesOptions(options *innercore.CompilerOptions) bool {
  for _, other := range []innercore.Tristate{
    options.All,
    options.Build,
    options.Help,
    options.Init,
    options.ListFilesOnly,
    options.RunExternalCode,
    options.ShowConfig,
    options.TraceResolution,
    options.Version,
    options.Watch,
  } {
    if other.IsTrue() {
      return false
    }
  }
  return options.GenerateTrace == "" && options.PprofDir == ""
}

// loadOver builds the Program of config, taking every file previous parsed that
// still reads the same.
func loadOver(ctx context.Context, config *innertsoptions.ParsedCommandLine, previous *Program, host *parsingHost, readings map[tspath.PathKey]sourceReading) *Program {
  lending, release := LendParsedFiles(previous, host)
  defer release()
  if len(readings) != 0 {
    batch := &batchHost{CompilerHost: lending, parser: host, readings: readings}
    defer func() { batch.readings = nil }()
    lending = batch
  }
  // The context is never cancelled, the only error this call reports.
  program, _ := innercompiler.NewProgram(ctx, NewProgramOptions(config, lending, false))
  return program
}

// sourceReading holds the exact spelling and bytes observed for a path key.
// A plain file is present only when its parse matches those bytes. Changed
// text has no parse until the host makes one. A mapped file directs the
// loader back to its mapper. An empty name lends an unread candidate whose
// text still needs checking.
type sourceReading struct {
  file *innerast.SourceFile
  name tspath.RootedFilePath
  text string
}

// batchHost lends the readings until construction ends. A file the new graph
// omits costs no parse. A different name needs its own read. A new module
// detection mode needs a new parse of the same observation (#3196).
type batchHost struct {
  innercompiler.CompilerHost
  parser   *parsingHost
  readings map[tspath.PathKey]sourceReading
}

func (h *batchHost) GetSourceFile(options innerast.SourceFileParseOptions) *innerast.SourceFile {
  reading, ok := h.readings[options.PathKey]
  if !ok || reading.file != nil && reading.file.ContentMapper() != "" {
    return h.CompilerHost.GetSourceFile(options)
  }
  if reading.name == "" {
    if reading.file.ParseOptions() != options {
      return h.CompilerHost.GetSourceFile(options)
    }
    var read sourceRead
    read.observe(h.parser, options)
    if read.exists && read.text == reading.file.Text() {
      return reading.file
    }
    return read.load(h.parser, options)
  }
  if reading.name != options.FileName {
    return h.CompilerHost.GetSourceFile(options)
  }
  if reading.file != nil && reading.file.ParseOptions() == options {
    return reading.file
  }
  return h.parser.parse(options, reading.text)
}

// fileStamp records the selected document and its metadata. A matching stamp
// alone cannot prove that another writer left the contents intact.
type fileStamp struct {
  name           tspath.RootedFilePath
  size, modified int64
}

// restoreRequired honors change reports even when a writer preserved both
// the size and timestamp (samchon/ttsc#3081). A project without a document
// keeps its in-memory state unless a previously recorded document disappeared.
func (c *ResidentCompilation) restoreRequired(program *Program, change ResidentChange, loaded bool, disk innervfs.FS) bool {
  current := c.buildInfo()
  if current != c.recorded {
    return true
  }
  if current.name == "" {
    return false
  }
  if change.Invalidate || !change.Complete {
    return true
  }
  if len(change.Paths) == 0 {
    return false
  }
  key := program.PathKeyForFileName(current.name)
  // A successful in-place update already proved every non-external path is
  // a member. Usually the build information is outside the source graph.
  if !loaded && len(change.External) == 0 && program.GetSourceFileByPath(key) == nil {
    return false
  }
  // A watcher can report the target of a linked directory or a second
  // spelling of it. Resolve only paths outside the source graph, using the
  // current compile's realpath cache for both sides of the comparison.
  var document tspath.PathKey
  resolved := false
  for _, path := range change.Paths {
    name, ok := tspath.TryRootedFilePathFromAbsolute(path)
    if !ok {
      return true
    }
    reported := program.PathKeyForFileName(name)
    if reported == key {
      return true
    }
    if program.GetSourceFileByPath(reported) != nil {
      continue
    }
    if !resolved {
      document = disk.CaseSensitivity().PathKey(disk.Realpath(current.name.AsPath()))
      resolved = true
    }
    if disk.CaseSensitivity().PathKey(disk.Realpath(name.AsPath())) == document {
      return true
    }
  }
  return false
}

// buildInfo stamps the build information the project keeps for itself, asking
// the disk and not a compile's cache.
func (c *ResidentCompilation) buildInfo() fileStamp {
  name := c.config.GetBuildInfoFileName()
  if name == "" {
    return fileStamp{}
  }
  info := c.options.FS.Stat(name.AsPath())
  if info == nil {
    return fileStamp{}
  }
  return fileStamp{name: name, size: info.Size(), modified: info.ModTime().UnixNano()}
}

// incrementalProgram names the embedded field below. Under its own name it
// would hide the Program method compiler.ProgramLike asks for.
type incrementalProgram = incremental.Program

// residentProgram serves the command from its held incremental state.
type residentProgram struct {
  *incrementalProgram
  state        *ResidentDiagnostics
  globalsClear bool
  // Diagnostic stages can need checkers even with no file checks (#3547).
  rested bool
  // refused says that the emit left out an output that could not be written.
  refused bool
  // declarationsChecked records a full pass even when it found errors.
  declarationsChecked bool
}

// Checking can add globals to the pool after this stage. Upstream caches
// them with the file that raised them. Asking the pool again would stop
// the command before it reads those file results (#3523).
func (p *residentProgram) GetGlobalDiagnostics(ctx context.Context) []*innerast.Diagnostic {
  if p.globalsClear {
    return nil
  }
  p.rested = false
  found := p.incrementalProgram.GetGlobalDiagnostics(ctx)
  p.globalsClear = len(found) == 0 && ctx.Err() == nil
  return found
}

func (p *residentProgram) GetSemanticDiagnostics(ctx context.Context, file *innerast.SourceFile) []*innerast.Diagnostic {
  // Recovery queries globals before deciding whether to check more files.
  if len(p.state.unlocated) != 0 {
    p.rested = false
  }
  found := p.state.semantic(ctx, file)
  // The state may have replaced its wrapper, and the stages that follow need
  // what the present one holds.
  p.incrementalProgram = p.state.wrapper
  return found
}

func (p *residentProgram) GetDeclarationDiagnostics(ctx context.Context, file *innerast.SourceFile) []*innerast.Diagnostic {
  if p.rested {
    // An empty queue serves only cached declaration errors. Size would
    // count every pending output, including scripts held under noEmit.
    for range snapshotOf(p.incrementalProgram).pendingEmit.Range {
      p.rested = false
      break
    }
  }
  found := p.incrementalProgram.GetDeclarationDiagnostics(ctx, file)
  if p.state.fixedCheckOnly && file == nil && ctx.Err() == nil && p.state.Settled() {
    p.declarationsChecked = true
  }
  return found
}

func (p *residentProgram) Emit(ctx context.Context, options innercompiler.EmitOptions) (result *innercompiler.EmitResult) {
  p.state.settleChanges(ctx)
  // The compiler's ordinary noEmit path may write build information, but
  // cannot write source outputs or replace their declaration signatures.
  // Pending files can span the whole project on every save (#3092).
  if p.Options().NoEmit.IsTrue() && !options.ForceEmit && options.EmitOnly != innercompiler.EmitOnlyBuilderSignature {
    result, p.refused = emitPastRefusals(ctx, p.incrementalProgram, options)
    return result
  }
  if len(p.state.reached) != 0 {
    options.WriteFile = p.writeMoved(options.WriteFile)
  }
  signatures := p.state.internalSignatures()
  result, p.refused = emitPastRefusals(ctx, p.incrementalProgram, options)
  for info, signature := range signatures {
    *snapshotOf(p.incrementalProgram).signature(info) = signature
  }
  return result
}

// writeMoved wraps write, or the write of the Program's host when it is nil, so
// that an output of a file the state marked beyond upstream's own marks is
// written only if the disk has another text. Whoever watches the outputs would
// otherwise see all of them change after an edit that moved one.
func (p *residentProgram) writeMoved(write innercompiler.WriteFile) innercompiler.WriteFile {
  disk := p.Program().Host().FS()
  if write == nil {
    write = func(name tspath.RootedFilePath, text string, _ *innercompiler.WriteFileData) error {
      return disk.WriteFile(name, text)
    }
  }
  return func(name tspath.RootedFilePath, text string, data *innercompiler.WriteFileData) error {
    // Build information belongs to no file.
    if data.SourceFile != nil {
      if _, reached := p.state.reached[data.SourceFile.PathKey()]; reached {
        if held, ok := disk.ReadFile(name); ok && held == text {
          return nil
        }
      }
    }
    return write(name, text, data)
  }
}

// The Program keeps the source aliases for subsequent lookup indexes
// after the per-compile disk cache is cleared (#3556).
type residentSourceFS struct {
  *cachedvfs.FS
  aliases map[tspath.PathKey]tspath.PathKey
}

// parsingHost counts the files its host parses.
type parsingHost struct {
  innercompiler.CompilerHost
  parsed atomic.Int64
}

func (h *parsingHost) GetSourceFile(options innerast.SourceFileParseOptions) *innerast.SourceFile {
  h.parsed.Add(1)
  return h.CompilerHost.GetSourceFile(options)
}

// parse parses a text that was read already, as the compiler's own host does
// with the text it reads.
func (h *parsingHost) parse(options innerast.SourceFileParseOptions, text string) *innerast.SourceFile {
  h.parsed.Add(1)
  return innerparser.ParseSourceFile(options, text, innercore.EnsureScriptKindFromFileName(options.FileName))
}

// parsedFileHost answers one file with the parse that was already made of it.
type parsedFileHost struct {
  innercompiler.CompilerHost
  file *innerast.SourceFile
}

func (h *parsedFileHost) GetSourceFile(options innerast.SourceFileParseOptions) *innerast.SourceFile {
  if options == h.file.ParseOptions() {
    return h.file
  }
  return h.CompilerHost.GetSourceFile(options)
}

// compilerVersion is the version upstream's release build sets with a linker
// flag. Build information of another version is not read.
//
//go:linkname compilerVersion github.com/microsoft/TypeScript/tsc/internal/core.version
var compilerVersion string
