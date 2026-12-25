// Library entry for the @ttsc/lint native engine.
//
// The native `@ttsc/lint` CLI lives at `packages/lint/plugin` and is a thin
// wrapper that calls `linthost.Main(os.Args[1:])`. Other consumers (e.g. the
// ttsc.dev playground wasm) link `linthost` directly and dispatch through the
// same entrypoint so the subcommand surface stays in one place.
package linthost

import (
  "fmt"
  "io"
  "os"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// Version is the build banner string the `version` subcommand prints.
// Overridden at link time via
// `-ldflags "-X github.com/samchon/ttsc/packages/lint/linthost.Version=..."`.
// Defaults to `"dev"` so local Go builds and `go test` runs print a
// distinguishable value without depending on the release pipeline.
var Version = "dev"

// Main dispatches the lint plugin subcommands. `args` is the argv tail after
// the binary name (i.e. `os.Args[1:]`). The return value is the exit code the
// caller should propagate to the OS (`os.Exit`) or the host (`Plugin.Run`).
//
// Recognized verbs: `version` / `-v` / `--version`, `check`, `check-serve`,
// `fix`, `format`, `build`, `transform`, `project-inputs`, `graph-nodes`, and
// the `lsp-*` protocol commands consumed by ttscserver. Anything else is a
// usage error (exit code 2).
//
// @evidence contracts/common.md#principled-implementation The argv tail selects the canonical command route and its returned exit code, with unknown verbs producing the documented usage failure.
// @evidence contracts/common.md#clear-and-simple-design The public entry delegates to one command dispatcher shared by native consumers.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Command names are the supported CLI discriminants, and contributor registration uses its normal bootstrap rather than patched dispatch.
// @evidence contracts/common.md#meaningful-documentation Native prose states argument ownership, supported verbs and exit-code propagation; paragraphs and tags follow documentation guidance.
// @evidence contracts/portability.md#os-neutral-implementation Main forwards argv elements rather than constructing shell text. Selected commands own native cwd/config/source paths, filesystem or process operations and host-specific representations; browser-supported routing and writer injection do not remove those delegated boundaries. This dispatcher neither guesses file identity from OS names nor rewrites path case.
// @evidence contracts/performance.md#efficient-algorithms Command selection has a fixed set of verb branches plus input/output string bytes. Valid project routes also wait for shared contributor bootstrap, whose first execution inspects and sorts registered metadata and installs adapters, then pay the chosen command's parsing, project/config and diagnostic or emit work. No constant bound for the complete dispatched invocation is claimed.
// @evidence contracts/performance.md#reuse-equivalent-work Valid routes share completed or in-flight contributor initialization through sync.Once because immutable init-time registries determine the same installed adapters. Each selected command retains its own config/Program reuse premises; returned exit codes or matching argv alone do not justify replaying effectful commands. Version and rejected verbs skip bootstrap.
// @evidence contracts/performance.md#bound-retention-and-release-resources Argv and output streams remain caller/process-owned. Bootstrap installs process-lifetime contributor adapters with no unregister or count cap; the selected command owns Program, temporary files, evaluator children or resident sessions and their release. The dispatcher returns that command's exit code and introduces no independent command-state cache, resource cap or cancellation deadline.
func Main(args []string) int {
  return run(args)
}

// MainWithIO dispatches browser-owned project commands with explicit command
// output streams. Shared contributor bootstrap can still report invalid or
// colliding registrations to process-global stderr. Native-only mutation and
// LSP commands retain Main as their CLI entrypoint.
//
// @evidence contracts/common.md#principled-implementation Explicit command output streams and browser-supported check/build/transform routes preserve command writer ownership; nil writers discard command output and unavailable verbs fail. Shared bootstrap warnings remain a process-level channel.
// @evidence contracts/common.md#clear-and-simple-design One browser dispatcher passes stream ownership directly to the existing project commands.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The narrower command surface is a documented host boundary rather than process-global stdout replacement.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes command-owned streams, process-level bootstrap warnings and the native mutation/LSP entry; separated tags follow documentation guidance.
// @evidence contracts/portability.md#os-neutral-implementation MainWithIO forwards argv elements rather than constructing shell text. Selected commands own native cwd/config/source paths, filesystem or process operations and host-specific representations; browser-supported routing and writer injection do not remove those delegated boundaries. This dispatcher neither guesses file identity from OS names nor rewrites path case.
// @evidence contracts/performance.md#efficient-algorithms Command selection has a fixed set of verb branches plus input/output string bytes. Valid project routes also wait for shared contributor bootstrap, whose first execution inspects and sorts registered metadata and installs adapters, then pay the chosen command's parsing, project/config and diagnostic or emit work. No constant bound for the complete dispatched invocation is claimed.
// @evidence contracts/performance.md#reuse-equivalent-work Valid routes share completed or in-flight contributor initialization through sync.Once because immutable init-time registries determine the same installed adapters. Each selected command retains its own config/Program reuse premises; returned exit codes or matching argv alone do not justify replaying effectful commands. Version and rejected verbs skip bootstrap.
// @evidence contracts/performance.md#bound-retention-and-release-resources Argv and output streams remain caller/process-owned. Bootstrap installs process-lifetime contributor adapters with no unregister or count cap; the selected command owns Program, temporary files, evaluator children or resident sessions and their release. The dispatcher returns that command's exit code and introduces no independent command-state cache, resource cap or cancellation deadline.
func MainWithIO(args []string, stdout, stderr io.Writer) int {
  return MainWithFiles(args, stdout, stderr, nil)
}

// ParsedFiles is what a host in one process keeps between its commands: a parse
// cache, and the files that keep the cache's weak references alive.
//
// @evidence contracts/common.md#principled-implementation The compiler's cache proves each shared file by its parse options and current text; Keep supplies the strong reference a host without a resident Program lacks.
// @evidence contracts/common.md#clear-and-simple-design Two methods name what the engine needs, so the package does not depend on its host.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The interface carries no claim that a file is unchanged; the cache compares the text.
// @evidence contracts/common.md#meaningful-documentation The comment states who keeps the files and why two methods are needed.
// @evidenceExclude contracts/performance.md#efficient-algorithms An interface chooses no algorithm.
// @evidence contracts/performance.md#reuse-equivalent-work Every command of one host takes the files an earlier command parsed.
// @evidence contracts/performance.md#bound-retention-and-release-resources The host decides how long the kept files live; the engine holds none after its command.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The interface touches no path.
type ParsedFiles interface {
  // Cache is the parse cache, or nil to parse every file.
  //
  // @evidence contracts/common.md#principled-implementation The host hands out one cache, so all commands compare a file with the same earlier tree.
  // @evidence contracts/common.md#clear-and-simple-design The accessor returns the cache; which Program may use it stays with the engine.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts A host without a cache says so by nil, and the engine makes none up.
  // @evidence contracts/common.md#meaningful-documentation The comment states the value and what nil means.
  // @evidenceExclude contracts/performance.md#efficient-algorithms The method returns a value the host holds.
  // @evidence contracts/performance.md#reuse-equivalent-work A command takes the files that an earlier command of the host parsed.
  // @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The cache holds files weakly; Keep owns the strong list.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation The method touches no path.
  Cache() *shimcompiler.ParsedFileCache
  // Keep holds the files of the Program that a command loaded.
  //
  // @evidence contracts/common.md#principled-implementation The cache refers to files weakly, so the host's strong list decides what the next command still finds.
  // @evidence contracts/common.md#clear-and-simple-design A command hands over its file list once, after it loaded its Program.
  // @evidence contracts/common.md#prohibited-implementation-shortcuts The engine hands over trees as they were parsed, because a changed one would be served as parsed text.
  // @evidence contracts/common.md#meaningful-documentation The comment states which files the host receives.
  // @evidenceExclude contracts/performance.md#efficient-algorithms The method passes one slice.
  // @evidence contracts/performance.md#reuse-equivalent-work Files that no Program holds any more survive between two commands.
  // @evidence contracts/performance.md#bound-retention-and-release-resources The host owns the list and decides when to release it.
  // @evidenceExclude contracts/portability.md#os-neutral-implementation The method touches no path.
  Keep(files []*shimast.SourceFile)
}

// MainWithFiles is MainWithIO for a host that shares parsed files among its
// commands. A nil files shares nothing.
//
// @evidence contracts/common.md#principled-implementation Each project command loads its own Program over the host's cache and hands its files back, so a command sees the current filesystem and still parses only what changed.
// @evidence contracts/common.md#clear-and-simple-design MainWithIO is this dispatcher without files, so the routes exist once.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The files are an argument of the call rather than package state another host could meet.
// @evidence contracts/common.md#meaningful-documentation The comment states the difference to MainWithIO and the meaning of nil.
// @evidence contracts/portability.md#os-neutral-implementation It forwards argv elements and constructs no shell text; the selected commands own native paths and the filesystem.
// @evidence contracts/performance.md#efficient-algorithms Command selection has a fixed set of branches; a load compares the text of each file and parses the changed ones.
// @evidence contracts/performance.md#reuse-equivalent-work Files with the same parse options and text are parsed once for all commands of the host.
// @evidence contracts/performance.md#bound-retention-and-release-resources The host owns the kept files and the streams; the command owns its Program and releases it before it returns.
func MainWithFiles(args []string, stdout, stderr io.Writer, files ParsedFiles) int {
  if stdout == nil {
    stdout = io.Discard
  }
  if stderr == nil {
    stderr = io.Discard
  }
  if len(args) == 0 {
    fmt.Fprintln(stderr, "@ttsc/lint: command required (expected check|build|transform|version)")
    return 2
  }
  switch args[0] {
  case "-v", "--version", "version":
    fmt.Fprintf(stdout, "@ttsc/lint %s\n", Version)
    return 0
  case "check":
    registerContributorsOnce()
    return theProcess.checkProject(args[1:], stdout, stderr, nil, files)
  case "build":
    registerContributorsOnce()
    return theProcess.buildProject(args[1:], stdout, stderr, files)
  case "transform":
    registerContributorsOnce()
    return theProcess.transformFile(args[1:], stdout, stderr, files)
  default:
    fmt.Fprintf(stderr, "@ttsc/lint: command %q is unavailable in the browser host\n", args[0])
    return 2
  }
}

// run is the package-local dispatcher invoked by Main.
func run(args []string) int {
  return theProcess.runWithIO(args, os.Stdin, os.Stdout, os.Stderr)
}

// runWithIO dispatches every lint subcommand with explicit standard streams so
// callers and in-process tests can observe output without replacing
// process-global os.Stdin, os.Stdout or os.Stderr.
func (p *lintProcess) runWithIO(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
  if stdin == nil {
    stdin = strings.NewReader("")
  }
  if stdout == nil {
    stdout = io.Discard
  }
  if stderr == nil {
    stderr = io.Discard
  }
  if len(args) == 0 {
    fmt.Fprintln(stderr, "@ttsc/lint: command required (expected check|fix|format|build|transform|lsp-*|version)")
    return 2
  }
  switch args[0] {
  case "-v", "--version", "version":
    // Don't pay contributor-registration cost for the version banner.
    fmt.Fprintf(stdout, "@ttsc/lint %s\n", Version)
    return 0
  case "check", "check-serve", "fix", "format", "build", "transform", "project-inputs", "lsp-command-ids", "lsp-code-action-kinds", "lsp-diagnostics", "lsp-project-diagnostics", "lsp-code-actions", "lsp-execute-command", "lsp-hints", "graph-nodes", "lsp-serve":
  default:
    fmt.Fprintf(stderr, "@ttsc/lint: unknown command %q\n", args[0])
    return 2
  }
  // Wire init-time contributor rules into the engine's dispatch table once,
  // after every package init has settled. See contrib_adapter.go.
  registerContributorsOnce()
  switch args[0] {
  case "check":
    return p.checkProject(args[1:], stdout, stderr, nil, nil)
  case "check-serve":
    return p.runCheckServeWithIO(stdin, stdout, stderr, args[1:])
  case "fix":
    return p.runFixWithIO(args[1:], stdout, stderr)
  case "format":
    return p.runFormatWithIO(args[1:], stdout, stderr)
  case "build":
    return p.buildProject(args[1:], stdout, stderr, nil)
  case "transform":
    return p.transformFile(args[1:], stdout, stderr, nil)
  case "project-inputs":
    return runProjectInputsWithIO(args[1:], stdout, stderr)
  case "lsp-command-ids":
    return runLSPCommandIDsWithIO(args[1:], stdout, stderr)
  case "lsp-code-action-kinds":
    return runLSPCodeActionKindsWithIO(args[1:], stdout, stderr)
  case "lsp-diagnostics":
    return p.runLSPDiagnosticsWithIO(args[1:], stdout, stderr)
  case "lsp-project-diagnostics":
    return p.runLSPProjectDiagnosticsWithIO(args[1:], stdout, stderr)
  case "lsp-code-actions":
    return p.runLSPCodeActionsWithIO(args[1:], stdout, stderr)
  case "lsp-execute-command":
    return p.runLSPExecuteCommandWithIO(args[1:], stdin, stdout, stderr)
  case "lsp-hints":
    return p.runLSPHintsWithIO(args[1:], stdout, stderr)
  case "graph-nodes":
    return p.runGraphNodesWithIO(args[1:], stdout, stderr)
  case "lsp-serve":
    return p.runLSPServeWithIO(stdin, stdout, stderr, args[1:])
  }
  return 2
}
