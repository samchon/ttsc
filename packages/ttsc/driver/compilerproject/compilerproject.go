// Package compilerproject parses the project that a host builds a Program from.
package compilerproject

import (
  "strings"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/core"
  "github.com/microsoft/typescript-go/shim/tsoptions"
  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// ParseArguments parses the compiler flags that the launcher forwarded, such as
// `--strict`, as the compiler parses its own command line. Response files are
// read through fs, and relative values start at directory.
//
// Without flags both results are nil. With a finding the command line is nil.
//
// @evidence contracts/common.md#principled-implementation The compiler's own parser reads the flags, so each has the meaning, the types and the findings that tsc gives it.
// @evidence contracts/common.md#clear-and-simple-design One function serves every host that builds a Program in its own process.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A command line with a finding is withheld, so no host builds a project from the part that was understood.
// @evidence contracts/common.md#meaningful-documentation The comment states the anchor of relative values and what each nil means.
// @evidence contracts/portability.md#os-neutral-implementation The caller's file system reads the response files, and the compiler roots the paths.
// @evidence contracts/performance.md#efficient-algorithms One pass over the flags and the response files that they name.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A host that keeps the command line keeps the proof of its inputs with it.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The results belong to the caller.
func ParseArguments(args []string, fs vfs.FS, directory tspath.RootedDirectoryPath) (*tsoptions.ParsedCommandLine, []*ast.Diagnostic) {
  if len(args) == 0 {
    return nil, nil
  }
  commandLine := tsoptions.ParseCommandLineAt(args, fs, directory)
  if len(commandLine.Errors) > 0 {
    return nil, commandLine.Errors
  }
  return commandLine, nil
}

// SemanticConfig returns the compiler's name of the config that a generated
// wrapper stands for. Nothing but spaces means that no wrapper is in use and
// gives an empty name. The error names the text and not the caller.
//
// @evidence contracts/common.md#principled-implementation pathidentity.Rooted decides, so a path on which the system and the compiler disagree is refused before it reaches the compiler.
// @evidence contracts/common.md#clear-and-simple-design A host converts the text once and hands Parse a name that cannot fail.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A relative path is refused and never completed by a working directory.
// @evidence contracts/common.md#meaningful-documentation The comment states the empty value and what the host adds to the error.
// @evidence contracts/portability.md#os-neutral-implementation The absolute form is that of the running system.
// @evidence contracts/performance.md#efficient-algorithms One scan of the text and no file system query.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The conversion costs less than a lookup of its answer.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func SemanticConfig(path string) (tspath.RootedFilePath, error) {
  path = strings.TrimSpace(path)
  if path == "" {
    return "", nil
  }
  rooted, err := pathidentity.Rooted(path)
  if err != nil {
    return "", err
  }
  return tspath.RootedFilePathFromPath(rooted), nil
}

// Settings holds what a host decides about a project beside its config. The
// zero value takes the config as it is.
//
// @evidence contracts/common.md#principled-implementation Each field is a decision of an invocation, which wins over the config without changing it.
// @evidence contracts/common.md#clear-and-simple-design The hosts fill one value, and Parse alone knows the order.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No field names a host or a consumer.
// @evidence contracts/common.md#meaningful-documentation The comment of each field states what it changes and which of two fields wins.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The paths are the compiler's own rooted names.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type performs no operation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The type performs no operation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type borrows the command line of its host.
type Settings struct {
  // CommandLine wins over the config. ParseArguments gives it, and nil means
  // that there is none.
  CommandLine *tsoptions.ParsedCommandLine

  // SemanticConfig is the project's own config if the parsed one is a generated
  // wrapper of it. Empty means that the parsed config is the project's own.
  SemanticConfig tspath.RootedFilePath

  // ForceNoEmit sets noEmit.
  ForceNoEmit bool

  // ForceEmit clears noEmit and emitDeclarationOnly, so a Program prints
  // JavaScript whatever the config says. It wins over ForceNoEmit.
  ForceEmit bool

  // OutDir replaces the output folder unless it is empty.
  OutDir tspath.RootedDirectoryPath

  // SingleThreaded gives the Program one thread and one checker. It wins over
  // Checkers, as it does in the compiler.
  SingleThreaded bool

  // Checkers is the size of the checker pool. Zero leaves it to the compiler.
  Checkers int
}

// Parse returns the project of config under settings, or the compiler's
// findings and no project. A config that cannot be read is such a finding.
//
// The compiler takes the command line in two forms. The merged options cannot
// carry a reset: `--declarationDir null` leaves its field empty, which the merge
// reads as not given, and the folder of the config survives. The options as they
// were spelled go beside them and carry it (samchon/ttsc#1430).
//
// A generated wrapper extends the project's own config from a temporary folder.
// The compiler starts module resolution, automatic type packages and the current
// directory of a Program at the folder of the config that it parsed, so the
// wrapper must not be the project. Its merged options hold those of the project's
// config, its own and those of the command line. They win over a new parse of the
// project's config, whose place the result then has.
//
// @evidence contracts/common.md#principled-implementation Both parses hand the compiler the merged and the spelled options, as its own command line does, and the forced options come after every option that a file or a flag gives.
// @evidence contracts/common.md#clear-and-simple-design One function owns the order of the steps, and the host owns what a finding or a missing config means to its user.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A project with a finding is withheld, so no host continues with a part of a config.
// @evidence contracts/common.md#meaningful-documentation The comment states why two forms of the options and two parses are needed.
// @evidence contracts/portability.md#os-neutral-implementation The caller's file system answers every question and decides whether the letter case tells two configs apart.
// @evidence contracts/performance.md#efficient-algorithms One parse of the config, and one more only behind a wrapper.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller's file system shares the reads of the two parses.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The results belong to the caller.
func Parse(fs vfs.FS, config tspath.RootedFilePath, settings Settings) (*tsoptions.ParsedCommandLine, []*ast.Diagnostic) {
  options := settings.CommandLine.CompilerOptions()
  if options == nil {
    options = &core.CompilerOptions{}
  }
  parsed, diagnostics := parse(fs, config, options, settings.CommandLine)
  if parsed == nil {
    return nil, diagnostics
  }
  if own := settings.SemanticConfig; own != "" && tspath.CompareFilePaths(vfs.CaseSensitivityOf(fs), config, own) != 0 {
    parsed, diagnostics = parse(fs, own, parsed.CompilerOptions().Clone(), settings.CommandLine)
    if parsed == nil {
      return nil, diagnostics
    }
  }
  settings.apply(parsed.ParsedConfig.CompilerOptions)
  return parsed, nil
}

// parse reads one config below options, which win over it.
func parse(fs vfs.FS, config tspath.RootedFilePath, options *core.CompilerOptions, commandLine *tsoptions.ParsedCommandLine) (*tsoptions.ParsedCommandLine, []*ast.Diagnostic) {
  // The directory of a parse host serves a relative config alone.
  host := tsoptions.NewParseConfigHost(fs, tspath.FileDirectory(config))
  parsed, diagnostics := tsoptions.GetParsedCommandLineOfConfigFile(config, options, tsoptions.CommandLineRawOptions(commandLine), host, nil)
  if parsed != nil {
    // Read failures come beside the result. The errors of the text and then
    // those of the options belong to it.
    diagnostics = append(diagnostics, parsed.GetConfigFileParsingDiagnostics()...)
  }
  if len(diagnostics) > 0 {
    return nil, diagnostics
  }
  return parsed, nil
}

// apply writes what the host forces over the options of the parsed project.
func (s Settings) apply(options *core.CompilerOptions) {
  if s.ForceNoEmit {
    options.NoEmit = core.TSTrue
  }
  if s.ForceEmit {
    options.NoEmit = core.TSFalse
    options.EmitDeclarationOnly = core.TSFalse
  }
  if s.OutDir != "" {
    options.OutDir = s.OutDir
  }
  // The compiler reads both from its options, as after its own command line.
  if s.SingleThreaded {
    options.SingleThreaded = core.TSTrue
  }
  if s.Checkers > 0 {
    options.Checkers = &s.Checkers
  }
}
