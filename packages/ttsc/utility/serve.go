package utility

import (
  "bufio"
  "encoding/json"
  "fmt"
  "io"
  "os"
  "strings"

  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// serveRequest is one newline-delimited request the resident host reads from its
// input stream. It is either a transform request (File set) for the transformed
// TypeScript of a file, or an update request (Update set) that applies new
// in-memory content for a file and re-transforms the project.
type serveRequest struct {
  Content string           `json:"content"`
  File    string           `json:"file"`
  Update  string           `json:"update"`
  Updates []serveFileEdit  `json:"updates,omitempty"`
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
// caches every file's transformed text, then answers nonblank newline-delimited
// request lines with one JSON reply to out, until in reaches EOF:
//
//   - {"file":"<path>"} returns that file's transformed TypeScript.
//   - {"update":"<path>","content":"<text>"} applies new content for the file
//     and re-transforms, so subsequent transform requests reflect the edit.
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
// Read or response-write failure terminates the request stream with status 2.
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
// @evidence contracts/performance.md#efficient-algorithms File requests use one current-text map lookup after request-line reading, JSON decoding and lexical path/key processing; response encoding and stream work grow with returned text bytes. Updates load and diagnose a fresh whole program, parsing only files whose text no lending Program holds, apply generation-latched hooks and print all resident source files, including upstream trivia/handler work, because program hooks can mutate resident ASTs. This is not constant request work or compilation limited to the edited file.
// @evidence contracts/performance.md#reuse-equivalent-work Repeated file requests share the committed cache until an update replaces it. A rebuild takes the committed Program's parsed files whose text is unchanged, default libraries included, when its plugins left the ASTs clean; equivalent mutable AST work is not presumed safe across edits.
// @evidence contracts/performance.md#bound-retention-and-release-resources The committed Program stays open, holding its checker lease, until a later rebuild commits or the stream ends, while its content-mapper processes stop once its rebuild commits; a failed rebuild closes its own Program. Only a successful rebuild replaces the prior text cache, while a failed edit restores its overlay entry and retains committed output. Current output and overlay values for all distinct edited paths live until the stream ends, with old/new cache and request/JSON buffers overlapping during updates. There is no line, edited-path or output-byte cap; callers retain stream and any writer-buffer ownership, and lease Close does not immediately destroy all graph memory.
func RunServe(in io.Reader, out io.Writer, args []string) int {
  opts, ok := parseHostOptions("serve", args, out, os.Stderr)
  if !ok {
    return 2
  }
  opts.incrementalDiagnostics = true
  overlay := driver.NewOverlayFS(driver.DefaultFS())
  opts.fs = overlay
  observationsIncomplete := false
  opts.observationsIncomplete = &observationsIncomplete
  state := &serveState{opts: opts, overlay: overlay}
  defer state.close()
  if !state.build() {
    return 2
  }
  encoder := json.NewEncoder(out)
  // ReadString imposes no line-length limit. An update request carries a whole
  // file's content on one line, so the line is as large as that content; a
  // bufio.Scanner cap would be an arbitrary ceiling at which the resident host
  // dies, and there is no such natural ceiling on source size.
  reader := bufio.NewReader(in)
  for {
    raw, err := reader.ReadString('\n')
    if line := strings.TrimSpace(raw); line != "" {
      if writeErr := state.handle(line, encoder); writeErr != nil {
        fmt.Fprintf(os.Stderr, "ttsc utility serve: write error: %v\n", writeErr)
        return 2
      }
    }
    if err != nil {
      if err != io.EOF {
        fmt.Fprintf(os.Stderr, "ttsc utility serve: read error: %v\n", err)
        return 2
      }
      return 0
    }
  }
}

// serveState is the resident host's committed generation: the transformed text
// of every source, and the Program that produced it. That Program stays open
// only so the next rebuild can take the files it parsed that still read the
// same text (driver.LoadProgramOptions.LendFrom), as tsc's watch builds its next
// Program; a Program whose linked plugins may have changed its ASTs lends
// nothing, so such a rebuild parses every file, as it did before.
type serveState struct {
  opts    hostOptions
  overlay *driver.OverlayFS
  cache   map[string]string
  // lender is the committed generation's Program, closed once a later
  // generation commits or the stream ends.
  lender  *driver.Program
  loads   int
  checked int
  prints  int
}

// handle answers one request line. A successful update commits a rebuilt
// generation; a failed one keeps the committed generation. Response encoding
// errors terminate the outer request loop.
func (s *serveState) handle(line string, encoder *json.Encoder) error {
  var req serveRequest
  if err := json.Unmarshal([]byte(line), &req); err != nil {
    return encoder.Encode(serveResponse{})
  }
  if req.Update != "" || len(req.Updates) != 0 {
    edits := req.Updates
    if req.Update != "" {
      edits = append(edits, serveFileEdit{File: req.Update, Content: req.Content})
    }
    previous := map[string]struct {
      text string
      had  bool
    }{}
    unchanged := true
    for _, edit := range edits {
      abs := resolveServePath(s.opts.cwd, edit.File)
      prev, had := s.overlay.Get(abs)
      previous[abs] = struct {
        text string
        had  bool
      }{prev, had}
      if !had || prev != edit.Content {
        unchanged = false
      }
      s.overlay.Set(abs, edit.Content)
    }
    if unchanged && s.lender != nil {
      return encoder.Encode(serveUpdateResponse{
        Updated: true, ObservationsComplete: serveObservationCompleteness(s.opts),
      })
    }
    beforeLoads := s.loads
    beforePrints := s.prints
    if s.build() {
      return encoder.Encode(serveUpdateResponse{
        Updated: true, ObservationsComplete: serveObservationCompleteness(s.opts),
        CheckedFiles: s.checked, ProgramLoads: s.loads - beforeLoads, Prints: s.prints - beforePrints,
      })
    }
    for abs, saved := range previous {
      if saved.had {
        s.overlay.Set(abs, saved.text)
      } else {
        s.overlay.Unset(abs)
      }
    }
    return encoder.Encode(serveUpdateResponse{
      Updated: false, ObservationsComplete: serveObservationCompleteness(s.opts),
    })
  }
  key := apiOutputKey(s.opts.cwd, resolveServePath(s.opts.cwd, req.File))
  text, found := s.printed(key)
  return encoder.Encode(serveResponse{
    TypeScript: text, Found: found, ObservationsComplete: serveObservationCompleteness(s.opts),
  })
}

// printed returns one file's transformed text, printing it the first time it
// is requested in this generation (samchon/ttsc#2166).
func (s *serveState) printed(key string) (string, bool) {
  if text, found := s.cache[key]; found {
    return text, true
  }
  if s.lender == nil {
    return "", false
  }
  printer := shimprinter.NewPrinter(shimprinter.PrinterOptions{}, shimprinter.PrintHandlers{}, nil)
  for _, file := range s.lender.SourceFiles() {
    if apiOutputKey(s.opts.cwd, string(file.FileName())) != key {
      continue
    }
    text := shimprinter.EmitSourceFile(printer, file)
    if s.cache == nil {
      s.cache = map[string]string{}
    }
    s.cache[key] = text
    s.prints++
    return text, true
  }
  return "", false
}

// build transforms the whole project over the current overlay state, lending
// it the committed generation's parsed files, and commits the result when it
// succeeds. A failed build leaves the committed generation in place.
func (s *serveState) build() bool {
  opts := s.opts
  opts.lendFrom = s.lender
  cache, prog, ok := buildServeCache(opts)
  if !ok {
    return false
  }
  s.loads++
  s.checked = prog.CheckedFiles()
  s.close()
  _ = prog.ReleaseContentMappers()
  s.cache, s.lender = cache, prog
  return true
}

// close releases the committed generation's Program.
func (s *serveState) close() {
  if s.lender != nil {
    _ = s.lender.Close()
    s.lender = nil
  }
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

// buildServeCache runs the whole-project transform once over the current overlay
// state and returns the transformed text keyed exactly like the transform
// subcommand's JSON envelope, with the Program that produced it, which the
// caller owns. A failed transform closes its Program and returns none.
func buildServeCache(opts hostOptions) (map[string]string, *driver.Program, bool) {
  prog, _, ok := loadUtilityProgram(opts)
  if !ok {
    return nil, nil, false
  }
  if err := prog.ApplyLinkedPlugins(); err != nil {
    fmt.Fprintln(os.Stderr, err)
    _ = prog.Close()
    return nil, nil, false
  }
  cache := map[string]string{}
  if opts.observationsIncomplete != nil {
    *opts.observationsIncomplete = prog.PluginObservationsIncomplete()
  }
  return cache, prog, true
}

// resolveServePath turns a request's file into a normalized absolute path, the
// same form TypeScript-Go's own SourceFile.FileName() and the OverlayFS key
// already use, so apiOutputKey and overlay lookups match regardless of how the
// caller spelled the path. tspath.ResolvePath discards cwd and normalizes in
// place when file is already rooted, so one call covers both request cases.
func resolveServePath(cwd, file string) string {
  return shimtspath.ResolvePath(cwd, file)
}
