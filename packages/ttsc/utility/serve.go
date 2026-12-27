package utility

import (
  "bufio"
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "os"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
)

// serveRequest is one newline-delimited request the resident host reads from its
// input stream. It is either a transform request (File set) for the transformed
// TypeScript of a file, or an update request (Update or Updates set) that
// applies new in-memory content and re-transforms the project once.
type serveRequest struct {
  Content string          `json:"content"`
  File    string          `json:"file"`
  Update  string          `json:"update"`
  Updates []serveFileEdit `json:"updates,omitempty"`
}

// serveFileEdit is one file in an updateFiles batch.
type serveFileEdit struct {
  File    string `json:"file"`
  Content string `json:"content"`
}

// serveResponse is the reply to a transform request: the transformed TypeScript
// for the requested file and whether the resident program had it.
type serveResponse struct {
  TypeScript string `json:"typescript"`
  Found      bool   `json:"found"`

  // ObservationsComplete is false when the committed generation declared a
  // public observation boundary unavailable. Absence supplies no complete proof.
  ObservationsComplete *bool `json:"observationsComplete,omitempty"`
}

// serveUpdateResponse is the reply to an update request: whether re-transforming
// the project with the new content succeeded. A false reply leaves the previous
// transform in place (for example the edit introduced a type error); the host's
// diagnostics are written to stderr.
type serveUpdateResponse struct {
  Updated bool `json:"updated"`

  // ObservationsComplete describes the committed generation, including the
  // retained generation when an update fails. Only explicit false is emitted.
  ObservationsComplete *bool `json:"observationsComplete,omitempty"`

  // CheckedFiles, ProgramLoads and Prints count the work of this update
  // (samchon/ttsc#2166).
  CheckedFiles int `json:"checkedFiles,omitempty"`
  ProgramLoads int `json:"programLoads,omitempty"`
  Prints       int `json:"prints,omitempty"`
}

// RunServe is the resident transform host. It transforms the whole project once
// (the expensive compile plus linked-plugin pass) over an in-memory overlay,
// then answers nonblank newline-delimited request lines with one JSON reply to
// out, until in reaches EOF:
//
//   - {"file":"<path>"} returns that file's transformed TypeScript, printed
//     on its first request in a generation.
//   - {"update":"<path>","content":"<text>"} applies new content for the file
//     and re-transforms, so subsequent transform requests reflect the edit.
//   - {"updates":[{"file":"<path>","content":"<text>"}]} applies several files
//     as one generation, accepted or rejected as a whole. An empty array
//     revalidates the generation without changing the overlay.
//
// One resident process answers a request stream without recompiling the project
// per call and reflects edits without respawning the host. Each rebuild loads a
// fresh Program that takes the committed generation's parsed files wherever
// they still read the same text, so an edit re-parses the edited file rather
// than the whole project and its default libraries. Sharing one host across
// separate worker processes (a Metro worker pool) is not supported.
//
// in and out are explicit so the request loop is testable; the utility-host
// command wires them to os.Stdin and os.Stdout. Both must be usable nonnil
// streams; the caller owns closing them.
// A process-wide compilation snapshot is refused at startup because it would
// freeze reads across updates. Startup, read and response-write failures exit
// with status 2. A mapper shutdown failure rejects the pending update before
// it can replace the previous output.
// Well-formed file/update replies preserve explicit incomplete observations
// from the committed generation; malformed JSON receives an empty not-found
// response without that field. Neither omission nor a cached reply establishes
// complete input observation or continuing equivalence with external files.
//
// @evidence contracts/common.md#principled-implementation Requests share committed transformed text and its explicit observation limitation; each accepted edit loads a fresh Program and applies the linked plugins to it, taking only parsed files whose text still matches from a committed Program that lends them, while a failed edit restores the previous overlay, output and limitation state.
// @evidence contracts/common.md#clear-and-simple-design One overlay, one committed generation (transformed text and its Program), and one request loop own the resident protocol.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Mutated ASTs are not reused as clean compiler input: a Program whose linked ProgramPlugins ran or whose check plugins mutate lends nothing, through the driver's own LendFrom rule. Failed responses do not return success, and failed edits do not leave poisoned overlay state.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain request forms, committed caching, updates, stream termination and the observation limitation's meaning following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Overlay keys use the compiler's native cwd resolution and actual filesystem case policy; input and output are explicit stream boundaries.
// @evidence contracts/performance.md#efficient-algorithms A file request is one lookup by key and, the first time in a generation, one print; a generation's first request also indexes its sources. An update builds one Program for its whole batch, parses only files whose text no lending Program holds, checks the files upstream finds affected and applies the linked hooks to every file. A batch that changes nothing replays the recorded inputs instead.
// @evidence contracts/performance.md#reuse-equivalent-work Repeated file requests share the committed text until an update replaces it, and an update proven to change no input keeps the generation. A rebuild takes the committed Program's parsed files whose text is unchanged, default libraries included, when its plugins left the ASTs clean; equivalent mutable AST work is not presumed safe across edits.
// @evidence contracts/performance.md#bound-retention-and-release-resources The committed Program stays open, holding its checker lease, until a later rebuild commits or the stream ends, while its content-mapper processes stop once its rebuild commits; a failed rebuild closes its own Program. Only a successful rebuild replaces the prior text cache, while a failed edit restores its overlay entry and retains committed output. Current output and overlay values for all distinct edited paths live until the stream ends, with old/new cache and request/JSON buffers overlapping during updates. There is no line, edited-path or output-byte cap; callers retain stream and any writer-buffer ownership, and lease Close does not immediately destroy all graph memory. A residentmemory.Releaser returns garbage to the OS once the host idles after its first build or an answer, and between answers once its heap outgrew the last release; the end of the stream cancels a release that waits.
func RunServe(in io.Reader, out io.Writer, args []string) int {
  return serveSources(in, out, os.Stderr, args, nil, newAnswerMemory())
}

// serveSources is RunServe with its error stream, its linked implementations
// (hostOptions' linked) and the releaser of its answers as values.
func serveSources(in io.Reader, out, errOut io.Writer, args []string, linked []any, memory *residentmemory.Releaser) (status int) {
  opts, ok := parseHostOptions("serve", args, out, errOut)
  if !ok {
    return 2
  }
  opts.linked = linked
  opts.incrementalDiagnostics = true
  overlay := driver.NewOverlayFS(driver.DefaultFS())
  opts.fs = overlay
  observationsIncomplete := false
  opts.observationsIncomplete = &observationsIncomplete
  state := &serveState{opts: opts, overlay: overlay}
  defer func() {
    status = reportProgramFinalization(errOut, status, state.close())
  }()
  if !state.build() {
    return 2
  }
  // An idle host returns the garbage of its first build and of its answers, as
  // check-serve does (samchon/ttsc#2334). A return cancels a waiting release.
  defer memory.BeforeRequest()
  memory.AfterAnswer()
  encoder := json.NewEncoder(out)
  // ReadString imposes no line-length limit. An update request carries a whole
  // file's content on one line, so the line is as large as that content; a
  // bufio.Scanner cap would be an arbitrary ceiling at which the resident host
  // dies, and there is no such natural ceiling on source size.
  reader := bufio.NewReader(in)
  for {
    raw, err := reader.ReadString('\n')
    if line := strings.TrimSpace(raw); line != "" {
      memory.BeforeRequest()
      if writeErr := state.handle(line, encoder); writeErr != nil {
        fmt.Fprintf(errOut, "ttsc utility serve: write error: %v\n", writeErr)
        return 2
      }
      memory.AfterAnswer()
    }
    if err != nil {
      if err != io.EOF {
        fmt.Fprintf(errOut, "ttsc utility serve: read error: %v\n", err)
        return 2
      }
      return 0
    }
  }
}

// serveState is the resident host's committed generation: the transformed
// Program and the texts requested from it so far. The Program stays open so a
// request can print a file and the next rebuild can take the files it parsed
// that still read the same text (driver.LoadProgramOptions.LendFrom), as tsc's
// watch builds its next Program; a Program whose linked plugins may have changed
// its ASTs lends nothing, so such a rebuild parses every file.
type serveState struct {
  opts    hostOptions
  overlay *driver.OverlayFS
  // cache holds the printed texts and sources the transformed trees by key.
  cache   map[string]string
  sources map[string]*shimast.SourceFile
  // lender is the committed generation's Program, closed once a later
  // generation commits or the stream ends.
  lender *driver.Program
  loads  int
  prints int
}

// handle answers one request line. A successful update commits a rebuilt
// generation; a failed one keeps the committed generation. Response encoding
// errors terminate the outer request loop.
func (s *serveState) handle(line string, encoder *json.Encoder) error {
  var req serveRequest
  if err := json.Unmarshal([]byte(line), &req); err != nil {
    return encoder.Encode(serveResponse{})
  }
  if req.Update != "" {
    req.Updates = append(req.Updates, serveFileEdit{File: req.Update, Content: req.Content})
  }
  if req.Updates != nil {
    return encoder.Encode(s.update(req.Updates))
  }
  key := apiOutputKey(s.opts.cwd, resolveServePath(s.opts.cwd, req.File))
  text, found := s.printed(key)
  return encoder.Encode(serveResponse{
    TypeScript: text, Found: found, ObservationsComplete: serveObservationCompleteness(s.opts),
  })
}

// update applies edits as one generation: every text is in the overlay before
// the single rebuild, and a rejected batch restores all of them, so files that
// compile only together are accepted together (samchon/ttsc#2166).
//
// A batch that gives every file the text the committed Program already holds
// keeps that generation when nothing else it read has changed on disk either.
//
// Any other batch loads a Program and does not move the committed one. The
// request says nothing about the rest of the disk, so only a load that asks
// every config, manifest and import again finds what else changed, and a
// rejected batch needs the committed Program as it was.
func (s *serveState) update(edits []serveFileEdit) serveUpdateResponse {
  type saved struct {
    path, text string
    had        bool
  }
  previous := make([]saved, 0, len(edits))
  paths := make([]string, 0, len(edits))
  for _, edit := range edits {
    path := resolveServePath(s.opts.cwd, edit.File)
    paths = append(paths, path)
    text, had := s.overlay.Get(path)
    previous = append(previous, saved{path, text, had})
    s.overlay.Set(path, edit.Content)
  }
  loads, prints := s.loads, s.prints
  checked := 0
  // Both the comparison and the load must meet the disk as it is now.
  s.overlay.Renew()
  updated := s.lender != nil && s.lender.InputsAreCurrentAfter(s.overlay, paths...)
  if !updated {
    if updated = s.build(); updated {
      checked = s.lender.CheckedFiles()
    }
  }
  if !updated {
    // Two edits may name one file, by one spelling or by two that the overlay
    // takes for the same, so the earliest text goes back last
    // (samchon/ttsc#2503).
    for _, edit := range slices.Backward(previous) {
      if edit.had {
        s.overlay.Set(edit.path, edit.text)
      } else {
        s.overlay.Unset(edit.path)
      }
    }
  }
  return serveUpdateResponse{
    Updated: updated, ObservationsComplete: serveObservationCompleteness(s.opts),
    CheckedFiles: checked, ProgramLoads: s.loads - loads, Prints: s.prints - prints,
  }
}

// printed returns one file's transformed text, printing it the first time it
// is requested in this generation (samchon/ttsc#2166).
func (s *serveState) printed(key string) (string, bool) {
  if text, found := s.cache[key]; found {
    return text, true
  }
  if s.sources == nil {
    s.sources = map[string]*shimast.SourceFile{}
    for _, file := range s.lender.SourceFiles() {
      s.sources[apiOutputKey(s.opts.cwd, string(file.FileName()))] = file
    }
  }
  file, found := s.sources[key]
  if !found {
    return "", false
  }
  text := shimprinter.EmitSourceFile(shimprinter.NewPrinter(shimprinter.PrinterOptions{}, shimprinter.PrintHandlers{}, nil), file)
  s.cache[key] = text
  s.prints++
  return text, true
}

// build transforms the whole project over the current overlay state, lending
// it the committed generation's parsed files, and commits the result when it
// succeeds. A failed build leaves the committed generation in place.
//
// It does not name what the plugins of a failed load had read, as check-serve
// does (samchon/ttsc#2836), because nobody keeps the failure: the first one ends
// the host, and after a later one the next update loads again.
func (s *serveState) build() bool {
  opts := s.opts
  opts.lendFrom = s.lender
  prog, ok := transformServeProgram(opts)
  if !ok {
    return false
  }
  s.loads++
  err := prog.ReleaseContentMappers()
  if err == nil && s.lender != nil {
    err = s.lender.Close()
  }
  if err != nil {
    reportProgramFinalization(opts.stderr, 0, errors.Join(err, prog.Close()))
    return false
  }
  if opts.observationsIncomplete != nil {
    *opts.observationsIncomplete = prog.PluginObservationsIncomplete()
  }
  s.cache, s.sources, s.lender = map[string]string{}, nil, prog
  return true
}

// close releases the committed generation's Program.
func (s *serveState) close() error {
  if s.lender == nil {
    return nil
  }
  lender := s.lender
  s.lender = nil
  return lender.Close()
}

// serveObservationCompleteness exposes only an explicit limitation. A nil result
// does not establish that every input was observed.
func serveObservationCompleteness(opts hostOptions) *bool {
  if opts.observationsIncomplete == nil || !*opts.observationsIncomplete {
    return nil
  }
  complete := false
  return &complete
}

// transformServeProgram loads, checks and transforms the project over the
// current overlay. The caller owns the Program. A failed transform closes it
// and returns none.
func transformServeProgram(opts hostOptions) (*driver.Program, bool) {
  prog, _, ok := loadUtilityProgram(opts)
  if !ok {
    return nil, false
  }
  if err := prog.ApplyLinkedPlugins(); err != nil {
    fmt.Fprintln(opts.stderr, err)
    reportProgramFinalization(opts.stderr, 2, prog.Close())
    return nil, false
  }
  return prog, true
}

// resolveServePath turns a request's file into a normalized absolute path, the
// same form TypeScript-Go's own SourceFile.FileName() and the OverlayFS key
// already use, so apiOutputKey and overlay lookups match regardless of how the
// caller spelled the path. tspath.ResolvePath discards cwd and normalizes in
// place when file is already rooted, so one call covers both request cases.
func resolveServePath(cwd, file string) string {
  return shimtspath.ResolvePath(cwd, file)
}
