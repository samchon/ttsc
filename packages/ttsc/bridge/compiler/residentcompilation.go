// gen_shims:hand-maintained
//
// A resident `tsc -p <config>`: the compile, report and emit of upstream's
// command, answered from a Program that stays loaded between two edits.
package compiler

import (
  "context"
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
// @evidence contracts/common.md#principled-implementation The fields are what a tsc process takes from its surroundings: arguments, working directory, library directory, version, filesystem, environment and clock, and the program it is.
// @evidence contracts/common.md#clear-and-simple-design One value carries the command; nothing else about the caller reaches the compiler.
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
  // @evidence contracts/performance.md#bound-retention-and-release-resources The cache ends with the process, so a later compile reads the configs again.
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
  // @evidence contracts/performance.md#bound-retention-and-release-resources The record and the output end with the compile.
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
// @evidence contracts/common.md#clear-and-simple-design Four fields, one per fact a watch knows about its events.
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
  // One that the Program does not hold needs no load.
  External []string
  // Complete says that Paths misses no change.
  Complete bool
  // Invalidate asks for a load whatever Paths says.
  Invalidate bool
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
  // ProgramFiles names the files of a loaded Program in its own order. An
  // update in place keeps them and leaves this empty.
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
// A compile that knows every change updates the Program in place. Any other one
// reads the config again and builds a Program, which takes every file that
// still reads the same from the previous one.
//
// The incremental state also serves a project that keeps no build information.
// Only affected files are written then, as with `tsc --watch`: an output that
// somebody else deleted returns with the next change of its source.
//
// After an output that could not be written, the compile keeps nothing and
// leaves empty build information, so the next one checks and writes every file.
// tsc --incremental repeats the report instead and leaves the output as it is.
// Where a declaration follows the refused output of its source, it ends with a
// stack trace, and the answer here is the report a plain tsc prints.
//
// Other build information has the content tsc gives it, with three exceptions:
//
//   - A file can lack the declaration signature tsc records. The state withdraws
//     every signature after a change of options or of the global scope, and
//     computes one only for a comparison. Writing the declaration records it
//     again, so only a file that writes none stays without. The next build then
//     compares more, never less.
//   - In a project that writes no declarations, tsc can list more files for a
//     check while another file has a syntax error. It has no declaration to
//     compare that file with, so it lists every importer. The state here knows
//     that the declaration stayed and keeps their results. An edit that changes
//     the declaration marks the importers in both.
//   - tsc can repeat a diagnostic from build information that the edit outdated,
//     in its report too. It compares declarations as text, so it keeps the
//     results of the importers of a barrel whose target was deleted, and a place
//     in the old text of another file. The answer here is that of a build that
//     finds no build information.
//
// Commands that print something other than a build, that trace, or that run
// code of the project's packages are declined, and so is a config that cannot
// be read. A value is not safe for concurrent use.
//
// @evidence contracts/common.md#principled-implementation Parsing, Program construction, incremental state, report and emit are the calls upstream's command and watch make; the host only decides whether the held Program still stands.
// @evidence contracts/common.md#clear-and-simple-design One value owns the parsed config, the Program and its incremental state, and one method answers a cycle.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing upstream prints or writes is imitated: a command without an equal answer here is declined.
// @evidence contracts/common.md#meaningful-documentation Native prose states what is held, both kinds of compile, the deleted output and the declined commands.
// @evidence contracts/portability.md#os-neutral-implementation Every file operation goes through the given filesystem and path identity through its case policy.
// @evidenceExclude contracts/performance.md#efficient-algorithms Compile owns the processing strategy.
// @evidence contracts/performance.md#reuse-equivalent-work Program structure, parsed files, diagnostics and emit state move from one compile to the next under upstream's own proofs.
// @evidence contracts/performance.md#bound-retention-and-release-resources The host holds one parsed config and one Program with its incremental state, as tsc --watch does; each compile's filesystem cache ends with it, and Rest ends the checkers of the last one.
type ResidentCompilation struct {
  options ResidentCompilationOptions
  command *innertsoptions.ParsedCommandLine
  config  *innertsoptions.ParsedCommandLine
  program *Program
  // missed are the files of program that its resolutions did not find.
  missed MissedMembers
  state  ResidentDiagnostics
  // broken is true after a config that could not be read. The held Program then
  // belongs to the config before it.
  broken bool
  // rested is true while the held Program has made no checker since Rest.
  rested bool
  // recorded is the project's own build information as the last compile left it.
  recorded fileStamp
  // left is the state another process left, until the first load takes it.
  left string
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
// @evidence contracts/common.md#principled-implementation The held Program is updated only when every change is known and is the text of one of its sources that its resolutions found; the report and the emit then run over upstream's incremental state.
// @evidence contracts/common.md#clear-and-simple-design Follow or load, take the generation over, report and emit: four steps in one place.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Build information that another process wrote or deleted meanwhile replaces the held state instead of being overwritten.
// @evidence contracts/common.md#meaningful-documentation Native prose states the disk it answers for and the first call.
// @evidence contracts/portability.md#os-neutral-implementation Paths are converted by the compiler's own rooted conversion; one it refuses costs a load.
// @evidence contracts/performance.md#efficient-algorithms An edit of a source costs its parse, one hash and reference pass over the Program, and the check and emit of the files upstream marks; a load adds the config, every resolution and one read per file.
// @evidence contracts/performance.md#reuse-equivalent-work Files whose text did not change are neither parsed nor checked nor written again.
// @evidence contracts/performance.md#bound-retention-and-release-resources The previous Program is unreachable from the host before the new one is checked, and the cached answers of the disk are dropped on return.
func (c *ResidentCompilation) Compile(change ResidentChange) ResidentCompilationResult {
  ctx := context.Background()
  c.rested = false
  recorder := RecordMissedLookups(c.options.FS)
  disk := cachedvfs.From(recorder)
  defer disk.DisableAndClearCache()
  process := c.options.Start(&c.options, disk)
  host := &parsingHost{CompilerHost: innercompiler.NewCompilerHost(disk, tspath.RootedDirectoryPathFromAbsolute(c.options.LibraryDirectory), process.ExtendedConfigs(), nil, nil)}

  // --diagnostics prints a line for each step that took time. An update reads no
  // config and prints none for it.
  emit, started := ResidentEmit{}, process.Now()
  since := func() time.Duration { return process.Now().Sub(started) }
  program, loaded := c.follow(ctx, change, host)
  if program == nil {
    started = process.Now()
    if !c.configure(disk, process.ExtendedConfigs()) {
      return ResidentCompilationResult{Declined: true}
    }
    emit.ConfigTime = since()
    started = process.Now()
    program, loaded = loadOver(ctx, c.config, c.program, host), true
  }
  emit.ParseTime = since()
  // An update keeps every resolution, and so what they missed.
  if missed := recorder.Settle(); loaded {
    c.missed = missed.Members(program, c.options.FS)
  }

  started = process.Now()
  if recorded := c.buildInfo(); recorded != c.recorded {
    c.state.restore(incremental.ReadBuildInfoProgram(c.config, buildInfoPastRefusals{incremental.NewBuildInfoReader(host)}, host))
    c.state.plain = true
  }
  if left := c.left; left != "" {
    c.left = ""
    // A project that keeps build information by now is answered from its own.
    if !c.config.CompilerOptions().IsIncremental() {
      c.state.LoadBuildInfo(c.config, host, c.anchor(), []byte(left))
    }
  }
  read := since()
  c.program = program
  started = process.Now()
  c.state.begin(ctx, program)
  if c.config.CompilerOptions().IsIncremental() {
    emit.BuildInfoReadTime, emit.ChangesComputeTime = read, since()
  }

  view := &residentProgram{incrementalProgram: c.state.wrapper, state: &c.state}
  emit.Program, emit.View, emit.Command, emit.Config = program, view, c.command, c.config
  status, output := process.Emit(ctx, emit)
  c.recorded = c.buildInfo()
  checked := c.state.Checked()
  if view.refused {
    // The state counts the output as written.
    c.state.restore(nil)
  }

  var names []string
  if loaded {
    files := program.GetSourceFiles()
    names = make([]string, len(files))
    for index, file := range files {
      names[index] = file.FileName().AsString()
    }
  }
  return ResidentCompilationResult{
    Status:       status,
    Output:       output,
    ProgramFiles: names,
    Loaded:       loaded,
    Parsed:       int(host.parsed.Load()),
    Checked:      checked,
  }
}

// Holds reports whether the held Program can answer for path, and whether it
// read that file as the disk has it now: it was parsed from the same text, and
// no lookup that missed the file finds it by now.
//
// member is false for a path outside the Program, and for a package.json or a
// config that an import made a member: more than its text depends on it. After a
// config that could not be read, the held Program belongs to another one and
// answers for no path.
//
// @evidence contracts/common.md#principled-implementation The parsed text is compared with a new read of the uncached disk, and MissedMembers asks the failed lookups again.
// @evidence contracts/common.md#clear-and-simple-design One lookup, one read and two comparisons; nothing held changes.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No time or size stands for the text, and a file that cannot be read is not the same.
// @evidence contracts/common.md#meaningful-documentation Native prose states both results, the members it does not answer for and the broken config.
// @evidence contracts/portability.md#os-neutral-implementation The path is converted by the compiler's own rooted conversion and looked up under its case policy.
// @evidence contracts/performance.md#efficient-algorithms One indexed lookup and the read of one file; only a JSON member is compared with the configs.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The answer is about the disk as it is now, so none is kept.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The question retains nothing.
func (c *ResidentCompilation) Holds(path string) (member, same bool) {
  name, ok := tspath.TryRootedFilePathFromAbsolute(path)
  if !ok || c.program == nil || c.broken {
    return false, false
  }
  key := c.program.PathKeyForFileName(name)
  file := c.program.GetSourceFileByPath(key)
  if file == nil || c.configures(file) {
    return false, false
  }
  text, ok := c.options.FS.ReadFile(file.FileName())
  return true, ok && text == file.OriginalText() && !c.missed.Has(c.options.FS, key)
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

// Leave returns what a compilation of the same command in another process needs
// to go on from here, so that this one can end while nobody edits
// (samchon/ttsc#2893). left is upstream's own build information of the held
// state, for Resume. It is empty for a project that keeps build information,
// since the next process reads that file.
//
// leaves is false while no state says what the outputs were written from: before
// the first compile, after a config that could not be read, and after an output
// or build information that could not be written. The owner keeps this process
// then. A compilation that left still answers as before.
//
// @evidence contracts/common.md#principled-implementation Upstream writes its own state, and a state that does not describe the outputs is refused instead of written.
// @evidence contracts/common.md#clear-and-simple-design One value carries the state and one flag says whether the owner may end the process.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No field of the state is chosen here, and a failed serialization keeps the process instead of claiming an empty state.
// @evidence contracts/common.md#meaningful-documentation Native prose states both results, each refusal and what the call leaves behind.
// @evidence contracts/portability.md#os-neutral-implementation The state names its files relative to the config's directory, by upstream's own conversion.
// @evidence contracts/performance.md#efficient-algorithms One pass over the snapshot, and one declaration per file whose signature nobody computed yet, which the next edit of that file would need.
// @evidence contracts/performance.md#reuse-equivalent-work The next process neither checks nor writes a file that stayed the same.
// @evidence contracts/performance.md#bound-retention-and-release-resources The text belongs to the caller, and the checkers it needed go with the next Rest.
func (c *ResidentCompilation) Leave() (left string, leaves bool) {
  if c.program == nil || c.broken || !c.state.Settled() {
    return "", false
  }
  pending := snapshotOf(c.state.wrapper).buildInfoEmitPending
  if c.config.CompilerOptions().IsIncremental() {
    // Upstream clears it once the project's file says what the state holds.
    return "", !pending.Load()
  }
  c.rested = false
  // Upstream writes nothing while it takes an earlier document for current.
  pending.Store(true)
  document, err := c.state.WriteBuildInfo(context.Background(), c.anchor())
  if err != nil || len(document) == 0 {
    return "", false
  }
  return string(document), true
}

// Resume gives a compilation that has compiled nothing yet the state that Leave
// returned in another process, for the same command and compiler. The first
// compile loads the disk as it is, compares it with that state and then checks
// and writes only what moved meanwhile. A state that upstream does not accept
// counts as none, so that compile checks and writes every file.
//
// @evidence contracts/common.md#principled-implementation Upstream compares every file's text and references with the recorded ones, as tsc --incremental does with its own file.
// @evidence contracts/common.md#clear-and-simple-design The method keeps the text; the first load decides whether it serves.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is trusted without the load, and a refused state leaves no partial one.
// @evidence contracts/common.md#meaningful-documentation Native prose states the required command, what the compile does with the state and what a refused one costs.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The method keeps a text.
// @evidenceExclude contracts/performance.md#efficient-algorithms The method assigns one field.
// @evidence contracts/performance.md#reuse-equivalent-work The results of the process that left serve this one.
// @evidence contracts/performance.md#bound-retention-and-release-resources The text is released by the first load.
func (c *ResidentCompilation) Resume(left string) { c.left = left }

// anchor is the place the paths of a left state are relative to. Nothing is
// read or written there.
func (c *ResidentCompilation) anchor() string {
  return c.config.ConfigName().Directory().ResolveFile("ttsc.tsbuildinfo").AsString()
}

// Rest gives up the checkers of the held Program, which hold every type the last
// compile resolved. An owner calls it when no request waits. The parsed files,
// the resolutions and the incremental state stay, so the next compile answers
// as it would have and checks the same files.
//
// No later compile reads those types: upstream gives each generation checkers of
// its own. Only the declaration signature of a file that is edited for the first
// time is computed on the held Program, whose checkers are then made again.
//
// @evidence contracts/common.md#principled-implementation A checker belongs to one Program generation, so upstream's own reuse of a Program over the same files yields the same generation without them.
// @evidence contracts/common.md#clear-and-simple-design The compilation replaces its Program and has the state follow; when to rest is the owner's decision.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No checker is emptied in place, and a Program upstream refuses to reuse stays as it is.
// @evidence contracts/common.md#meaningful-documentation Native prose states what goes, what stays and the one later use that makes checkers again.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing is read from the disk.
// @evidence contracts/performance.md#efficient-algorithms One copy of the Program's file list and index; no file is parsed, bound or checked.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Compile owns what is reused.
// @evidence contracts/performance.md#bound-retention-and-release-resources The former Program and its checkers become unreachable from the host.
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

// follow moves the held Program to change, or returns nil when only the config
// can say what the Program is now. loaded reports that it had to be built,
// which an edit of the imports asks for.
func (c *ResidentCompilation) follow(ctx context.Context, change ResidentChange, host *parsingHost) (next *Program, loaded bool) {
  if c.program == nil || c.broken || change.Invalidate || !change.Complete {
    return nil, false
  }
  external := make(map[string]struct{}, len(change.External))
  for _, path := range change.External {
    external[path] = struct{}{}
  }
  type edit struct {
    options innerast.SourceFileParseOptions
    text    string
  }
  var edited []edit
  var members []tspath.PathKey
  for _, path := range change.Paths {
    name, ok := tspath.TryRootedFilePathFromAbsolute(path)
    if !ok {
      return nil, false
    }
    key := c.program.PathKeyForFileName(name)
    file := c.program.GetSourceFileByPath(key)
    if file == nil {
      if _, foreign := external[path]; foreign && !tspath.FileExtensionIs(name.AsString(), ".json") {
        continue
      }
      return nil, false
    }
    if c.configures(file) || c.respelled(file, name) {
      return nil, false
    }
    members = append(members, key)
    text, ok := host.FS().ReadFile(file.FileName())
    if !ok {
      return nil, false
    }
    if text != file.Text() {
      edited = append(edited, edit{file.ParseOptions(), text})
    }
  }
  // An update keeps the resolutions that missed a file, whatever its text.
  if c.missed.Has(c.options.FS, members...) {
    return nil, false
  }
  next = c.program
  for _, change := range edited {
    // The next Program takes this parse instead of reading the file again.
    parsedHost := &parsedFileHost{CompilerHost: host, file: host.parse(change.options, change.text)}
    if reused, _, ok := next.ReuseProgram(change.options.PathKey, parsedHost, nil, nil); ok {
      next = reused
      continue
    }
    // A Program built now reads every later edit of this change as well.
    return loadOver(ctx, c.config, next, parsedHost), true
  }
  return next, false
}

// respelled reports whether file's name changed in letter case alone, which a
// disk that ignores case shows as the same file with the same text. The compiler
// reports names and compares import spellings by case. Not every system's
// Realpath answers with the spelling on the disk, so the reported one counts too.
func (c *ResidentCompilation) respelled(file *innerast.SourceFile, reported tspath.RootedFilePath) bool {
  held := file.FileName().BaseName()
  for _, now := range []string{
    reported.BaseName(),
    tspath.RootedFilePathFromPath(c.options.FS.Realpath(file.FileName().AsPath())).BaseName(),
  } {
    if now != held && strings.EqualFold(now, held) {
      return true
    }
  }
  return false
}

// configures reports whether file, a member of the Program, also decides what
// the Program is: a package.json, or a config the project was parsed from. An
// update in place would keep what it decided.
func (c *ResidentCompilation) configures(file *innerast.SourceFile) bool {
  name := file.FileName()
  if !tspath.FileExtensionIs(name.AsString(), ".json") {
    return false
  }
  if strings.EqualFold(name.BaseName(), "package.json") {
    return true
  }
  identity := func(path tspath.RootedFilePath) tspath.PathKey {
    return c.program.PathKeyForFileName(tspath.RootedFilePathFromPath(c.options.FS.Realpath(path.AsPath())))
  }
  member, found := identity(name), false
  visit := func(config *innertsoptions.ParsedCommandLine) {
    if config == nil || config.ConfigFile == nil {
      return
    }
    found = found || identity(config.ConfigName()) == member
    for _, path := range config.ExtendedSourceFiles() {
      found = found || identity(path) == member
    }
  }
  visit(c.config)
  c.program.RangeResolvedProjectReference(func(_ tspath.PathKey, config *innertsoptions.ParsedCommandLine, _ *innertsoptions.ParsedCommandLine, _ int) bool {
    visit(config)
    return true
  })
  return found
}

// configure parses the command and its config as upstream's command does. It
// returns false for a command that is declined.
func (c *ResidentCompilation) configure(disk innervfs.FS, extended innertsoptions.ExtendedConfigCache) bool {
  command := innertsoptions.ParseCommandLine(c.options.Args, disk, tspath.RootedDirectoryPathFromAbsolute(c.options.CurrentDirectory))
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
func loadOver(ctx context.Context, config *innertsoptions.ParsedCommandLine, previous *Program, host innercompiler.CompilerHost) *Program {
  lending, release := LendParsedFiles(previous, host)
  defer release()
  // The context is never cancelled, the only error this call reports.
  program, _ := innercompiler.NewProgram(ctx, NewProgramOptions(config, lending, false))
  return program
}

// fileStamp tells two states of one file apart. The zero value is no file.
type fileStamp struct {
  size, modified int64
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
  return fileStamp{size: info.Size(), modified: info.ModTime().UnixNano()}
}

// incrementalProgram names the embedded field below. Under its own name it
// would hide the Program method compiler.ProgramLike asks for.
type incrementalProgram = incremental.Program

// residentProgram is upstream's incremental Program with the two stages that
// read the held state replaced by the state's own.
type residentProgram struct {
  *incrementalProgram
  state *ResidentDiagnostics
  // refused says that the emit left out an output that could not be written.
  refused bool
}

func (p *residentProgram) GetSemanticDiagnostics(ctx context.Context, file *innerast.SourceFile) []*innerast.Diagnostic {
  found := p.state.semantic(ctx, file)
  // The state may have replaced its wrapper, and the stages that follow need
  // what the present one holds.
  p.incrementalProgram = p.state.wrapper
  return found
}

func (p *residentProgram) Emit(ctx context.Context, options innercompiler.EmitOptions) (result *innercompiler.EmitResult) {
  p.state.settleChanges(ctx)
  result, p.refused = emitPastRefusals(ctx, p.incrementalProgram, options)
  return result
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
