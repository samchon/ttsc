// Package compileserve answers one `tsc -p <config>` command again after each
// edit of a watch, from a Program that stays loaded (samchon/ttsc#2601).
package compileserve

import (
  "bufio"
  "encoding/json"
  "fmt"
  "io"
  "os"
  "runtime/debug"
  "strings"
  "sync"

  "github.com/microsoft/TypeScript/tsc/shim/compiler/command"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
)

// request is one watch cycle: what changed since the cycle before.
type request struct {
  Invalidate bool     `json:"invalidate,omitempty"`
  Changed    []string `json:"changed,omitempty"`
  External   []string `json:"external,omitempty"`
  Complete   bool     `json:"complete,omitempty"`
  // Candidates asks, in place of a compile, whether the held Program read these
  // absolute paths otherwise than the disk has them (samchon/ttsc#2881).
  Candidates []string `json:"candidates,omitempty"`
  // Lookups asks, in place of a compile, where the compiler looks for what the
  // held Program could not resolve (samchon/ttsc#2895).
  Lookups bool `json:"lookups,omitempty"`
  // Leave asks, in place of a compile, for what the next process needs to go on
  // from the held state, so that this one can end (samchon/ttsc#2893).
  Leave bool `json:"leave,omitempty"`
  // State is what a process of the same command answered to Leave. Only the
  // first compile takes it.
  State string `json:"state,omitempty"`
}

// telemetry says how the resident Program served the cycle.
type telemetry struct {
  PID            int  `json:"pid"`
  ProgramLoads   int  `json:"programLoads"`
  ProgramUpdates int  `json:"programUpdates"`
  Reused         bool `json:"reused"`
  ParsedFiles    int  `json:"parsedFiles"`
  CheckedFiles   int  `json:"checkedFiles"`
}

// response has the shape every resident host answers with, so that the launcher
// drives them through one transport.
type response struct {
  // Declined says that the launcher has to start the compiler for this cycle. A
  // compile that panicked may have written some outputs before.
  Declined  bool      `json:"declined,omitempty"`
  Status    int       `json:"status"`
  Stdout    string    `json:"stdout"`
  Stderr    string    `json:"stderr"`
  Telemetry telemetry `json:"telemetry"`
  // AnswersCandidates tells the launcher that it may ask for Candidates.
  AnswersCandidates bool `json:"answersCandidates,omitempty"`
  // Membership answers Candidates: "moved", "same" or "unknown".
  Membership string `json:"membership,omitempty"`
  // AnswersLookups tells the launcher that it may ask for Lookups.
  AnswersLookups bool `json:"answersLookups,omitempty"`
  // Lookups answers Lookups. A host that holds no Program leaves it out.
  Lookups *shimcompiler.UnresolvedLookups `json:"lookups,omitempty"`
  // AnswersLeave tells the launcher that it may ask to Leave.
  AnswersLeave bool `json:"answersLeave,omitempty"`
  // Left answers Leave with the state for the next process. It is empty when the
  // project keeps that state itself, and left out when this process has to stay.
  Left *string `json:"left,omitempty"`
  // ProgramFiles names the files of a Program that was loaded. An update keeps
  // them, so its answer has ProgramFilesUnchanged instead.
  ProgramFiles          []string `json:"programFiles,omitempty"`
  ProgramFilesUnchanged bool     `json:"programFilesUnchanged,omitempty"`
}

// state holds the compilation and counts how it was served.
type state struct {
  // mutex keeps a release, which starts on its own goroutine, out of a request.
  // A release that waited for a request rests what the request left.
  mutex sync.Mutex
  // foreign is true when the installed compiler is not the one linked here.
  foreign     bool
  options     shimcompiler.ResidentCompilationOptions
  compilation *shimcompiler.ResidentCompilation
  loads       int
  updates     int
  // named is true when the answer to the last load named files.
  named bool
}

// Run serves the command until in ends. args are the installed compiler's
// executable, its version, the upstream commit it was built from and the
// arguments it would be started with. The executable is not started: its
// directory holds the default libraries.
//
// It reads one JSON request per line and writes one JSON answer per request.
// Every request is declined when this program holds the compiler of another
// commit, and so is a command it cannot answer as the compiler would. A request
// with candidates compiles nothing and compares the held texts of those paths,
// and the lookups that missed them, with the disk. One with lookups compiles
// nothing either and says where the compiler looks for what the last compile
// left unresolved. One with leave answers the held state, which the first
// compile of another process takes, so that this one can end. Exit status 2
// reports wrong arguments or a failed stream; a failed compile travels in its
// answer.
//
// @evidence contracts/common.md#principled-implementation The compile runs through upstream's own command functions with the installed compiler's version and libraries; this package only carries requests and answers.
// @evidence contracts/common.md#clear-and-simple-design Run reads what the process has, serve owns the stream and state owns the one compilation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The commit linked here decides whether it is the installed compiler, not a version that looks alike. A panic is answered by declining, so the launcher's own compiler run reports the truth, and the state that panicked is dropped.
// @evidence contracts/common.md#meaningful-documentation Native prose states the arguments, the protocol, the declined command and the exit statuses.
// @evidence contracts/portability.md#os-neutral-implementation The executable's links are resolved by the compiler's own filesystem, as the compiler does to find its libraries.
// @evidence contracts/performance.md#efficient-algorithms Beside the compile, a cycle decodes and encodes one line.
// @evidence contracts/performance.md#reuse-equivalent-work One compilation serves every cycle of a watch.
// @evidence contracts/performance.md#bound-retention-and-release-resources The process holds one compilation. Once it idles, the compilation gives up its checkers and the freed memory returns to the system.
func Run(args []string, in io.Reader, out io.Writer, stderr io.Writer) int {
  if len(args) < 4 {
    fmt.Fprintln(stderr, "ttsc compile-serve: needs the compiler's executable, version, commit and arguments")
    return 2
  }
  directory, err := os.Getwd()
  if err != nil {
    fmt.Fprintf(stderr, "ttsc compile-serve: %v\n", err)
    return 2
  }
  disk := osvfs.FS()
  executable, ok := shimtspath.TryRootedPathFromAbsolute(args[0])
  if !ok {
    fmt.Fprintf(stderr, "ttsc compile-serve: %q is not an absolute path\n", args[0])
    return 2
  }
  build, _ := debug.ReadBuildInfo()
  return serve(&state{
    foreign: !holdsCompiler(build, args[2]),
    options: shimcompiler.ResidentCompilationOptions{
      Args:             args[3:],
      CurrentDirectory: directory,
      LibraryDirectory: libraryDirectory(disk, executable),
      Version:          args[1],
      FS:               disk,
      Environment:      os.LookupEnv,
      Start:            command.Start,
    },
  }, in, out, stderr)
}

// compilerModule is upstream's Go module.
const compilerModule = "github.com/microsoft/TypeScript/tsc"

// commitDigits is how much of a commit a Go pseudo-version ends with.
const commitDigits = 12

// holdsCompiler reports whether build was linked with upstream's module as it is
// at commit. Go records the module's version in every program, and upstream has
// no release tags for it, so the version names the commit.
func holdsCompiler(build *debug.BuildInfo, commit string) bool {
  if build == nil {
    return false
  }
  for _, module := range build.Deps {
    if module.Path != compilerModule {
      continue
    }
    digits := module.Version[strings.LastIndexByte(module.Version, '-')+1:]
    return module.Replace == nil && len(digits) == commitDigits && strings.HasPrefix(commit, digits)
  }
  return false
}

// libraryDirectory is where the compiler looks for lib.*.d.ts: beside its
// executable, after every link to it is followed.
func libraryDirectory(disk shimvfs.FS, executable shimtspath.RootedPath) string {
  return disk.Realpath(executable).Directory().AsString()
}

// serve runs the request loop for one command.
func serve(held *state, in io.Reader, out io.Writer, stderr io.Writer) int {
  // The end of the loop cancels a release that has not started and joins no
  // running one: exit returns the memory anyway.
  memory := residentmemory.New(func() {
    held.rest()
    debug.FreeOSMemory()
  }, residentmemory.IdlePeriod)
  defer memory.BeforeRequest()
  encoder := json.NewEncoder(out)
  reader := bufio.NewReader(in)
  for {
    raw, readErr := reader.ReadString('\n')
    if line := strings.TrimSpace(raw); line != "" {
      memory.BeforeRequest()
      if err := encoder.Encode(held.handle(line, stderr)); err != nil {
        fmt.Fprintf(stderr, "ttsc compile-serve: write error: %v\n", err)
        return 2
      }
      memory.AfterAnswer()
    }
    if readErr == io.EOF {
      return 0
    }
    if readErr != nil {
      fmt.Fprintf(stderr, "ttsc compile-serve: read error: %v\n", readErr)
      return 2
    }
  }
}

// rest drops what the last compile left and no later one reads. A request that
// arrives meanwhile waits for it, but not for the collection that follows.
func (s *state) rest() {
  s.mutex.Lock()
  defer s.mutex.Unlock()
  if s.compilation != nil {
    s.compilation.Rest()
  }
}

// handle answers one request line. A line that is no request, or a compile that
// panics, is declined and leaves nothing loaded.
func (s *state) handle(line string, stderr io.Writer) (answer response) {
  s.mutex.Lock()
  defer s.mutex.Unlock()
  defer func() {
    if recovered := recover(); recovered != nil {
      fmt.Fprintf(stderr, "ttsc compile-serve: request panicked: %v\n", recovered)
      s.compilation, answer = nil, response{Declined: true}
    }
    answer.Telemetry.PID = os.Getpid()
    answer.Telemetry.ProgramLoads = s.loads
    answer.Telemetry.ProgramUpdates = s.updates
  }()
  var asked request
  if err := json.Unmarshal([]byte(line), &asked); err != nil {
    fmt.Fprintf(stderr, "ttsc compile-serve: invalid request: %v\n", err)
    s.compilation = nil
    return response{Declined: true}
  }
  if s.foreign {
    return response{Declined: true}
  }
  if len(asked.Candidates) != 0 {
    return response{AnswersCandidates: true, Membership: s.membership(asked.Candidates)}
  }
  if asked.Lookups {
    return response{AnswersLookups: true, Lookups: s.lookups()}
  }
  if asked.Leave {
    return response{AnswersLeave: true, Left: s.leave()}
  }
  if s.compilation == nil {
    s.compilation = shimcompiler.NewResidentCompilation(s.options)
    s.compilation.Resume(asked.State)
  }
  result := s.compilation.Compile(shimcompiler.ResidentChange{
    Paths:      asked.Changed,
    External:   asked.External,
    Complete:   asked.Complete,
    Invalidate: asked.Invalidate,
  })
  if result.Declined {
    return response{Declined: true}
  }
  if result.Loaded {
    s.loads++
    s.named = len(result.ProgramFiles) != 0
  } else {
    s.updates++
  }
  return response{
    Status:                result.Status,
    Stdout:                result.Output,
    AnswersCandidates:     true,
    AnswersLookups:        true,
    AnswersLeave:          true,
    ProgramFiles:          result.ProgramFiles,
    ProgramFilesUnchanged: !result.Loaded && s.named,
    Telemetry: telemetry{
      Reused:       !result.Loaded,
      ParsedFiles:  result.Parsed,
      CheckedFiles: result.Checked,
    },
  }
}

// membership answers moved when the held Program read or missed a candidate that
// the disk has otherwise by now, and same when it read all of them so. A path
// outside the Program is unknown: this host cannot say whether another load
// would have it. So is a config or a manifest inside, which decides more than
// its own text.
func (s *state) membership(candidates []string) string {
  if s.compilation == nil {
    return "unknown"
  }
  answer := "same"
  for _, path := range candidates {
    if member, same := s.compilation.Holds(path); !member {
      answer = "unknown"
    } else if !same {
      return "moved"
    }
  }
  return answer
}

// leave asks the held compilation for the state the next process goes on from,
// or answers nothing when this process has to stay.
func (s *state) leave() *string {
  if s.compilation == nil {
    return nil
  }
  if left, leaves := s.compilation.Leave(); leaves {
    return &left
  }
  return nil
}

// lookups asks the held compilation what its Program left unresolved, or
// answers nothing when it holds none.
func (s *state) lookups() *shimcompiler.UnresolvedLookups {
  if s.compilation == nil {
    return nil
  }
  if found, known := s.compilation.UnresolvedLookups(); known {
    return &found
  }
  return nil
}
