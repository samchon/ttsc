// Package command runs upstream's tsc command functions for a resident compile.
//
// It stands apart from the compiler bridge because every plugin build compiles
// that one. Only the prebuilt helper runs a command, so only it imports this
// package and upstream's command with it.
package command

import (
  "context"
  "errors"
  "io"
  "strings"
  "time"

  "github.com/microsoft/TypeScript/tsc/internal/execute/tsc"
  "github.com/microsoft/TypeScript/tsc/internal/tsoptions"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs"
  "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// Start begins the tsc process of one compile on disk. It is what
// ResidentCompilationOptions.Start takes.
//
// @evidence contracts/common.md#principled-implementation The process is upstream's own System over the given options, and its emit is the function upstream's command calls.
// @evidence contracts/common.md#clear-and-simple-design One constructor of one type.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing upstream prints or decides is imitated.
// @evidence contracts/common.md#meaningful-documentation Native prose names the option that takes it.
// @evidence contracts/portability.md#os-neutral-implementation Disk, environment and clock come from the options, so a caller can state any platform's.
// @evidenceExclude contracts/performance.md#efficient-algorithms Construction assigns fields and reads the clock.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work ResidentCompilation owns reuse.
// @evidence contracts/performance.md#bound-retention-and-release-resources The compiler host can hold the extended configs beyond one compile. Their separate allocation lets the command go while its output string belongs to the caller.
func Start(options *compiler.ResidentCompilationOptions, disk vfs.FS) compiler.ResidentProcess {
  started := &process{options: options, disk: disk, configs: &tsc.ExtendedConfigCache{}}
  started.start = started.Now()
  return started
}

// process is a tsc process. Its output is no terminal, like that of a tsc whose
// output a launcher reads.
type process struct {
  options *compiler.ResidentCompilationOptions
  disk    vfs.FS
  output  strings.Builder
  // The held Program keeps this cache through its host. An interior
  // pointer would keep the command and its entire report alive too (#3263).
  configs *tsc.ExtendedConfigCache
  start   time.Time
}

var _ tsc.System = (*process)(nil)

func (p *process) Writer() io.Writer       { return &p.output }
func (p *process) ErrorWriter() io.Writer  { return &p.output }
func (p *process) FS() vfs.FS              { return p.disk }
func (p *process) WriteOutputIsTTY() bool  { return false }
func (p *process) GetWidthOfTerminal() int { return 0 }
func (p *process) DefaultLibraryPath() tspath.RootedDirectoryPath {
  return tspath.RootedDirectoryPathFromAbsolute(p.options.LibraryDirectory)
}
func (p *process) GetCurrentDirectory() tspath.RootedDirectoryPath {
  return tspath.RootedDirectoryPathFromAbsolute(p.options.CurrentDirectory)
}
func (p *process) GetEnvironmentVariable(name string) (string, bool) {
  if p.options.Environment == nil {
    return "", false
  }
  return p.options.Environment(name)
}
func (p *process) Spawn([]string, string, io.Writer) (io.ReadWriteCloser, error) {
  return nil, errors.New("ttsc: a resident compile starts no process")
}
func (p *process) Now() time.Time {
  if p.options.Now != nil {
    return p.options.Now()
  }
  return time.Now()
}
func (p *process) SinceStart() time.Duration { return p.Now().Sub(p.start) }

func (p *process) ExtendedConfigs() tsoptions.ExtendedConfigCache { return p.configs }

func (p *process) Emit(ctx context.Context, emit compiler.ResidentEmit) (int, string) {
  locale := emit.Command.Locale()
  result, _ := tsc.EmitAndReportStatistics(ctx, tsc.EmitInput{
    Sys:                p,
    ProgramLike:        emit.View,
    Program:            emit.Program,
    Config:             emit.Config,
    ReportDiagnostic:   tsc.CreateDiagnosticReporter(p, &p.output, locale, emit.Command.CompilerOptions()),
    ReportErrorSummary: tsc.CreateReportErrorSummary(p, locale, emit.Config.CompilerOptions()),
    Writer:             &p.output,
    CompileTimes: &tsc.CompileTimes{
      ConfigTime:         emit.ConfigTime,
      ParseTime:          emit.ParseTime,
      BuildInfoReadTime:  emit.BuildInfoReadTime,
      ChangesComputeTime: emit.ChangesComputeTime,
    },
  })
  return int(result.Status), p.output.String()
}
