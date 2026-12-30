package linthost

import (
  "encoding/json"
  "fmt"
  "io"
  "os"
  "slices"
  "strings"
  "sync"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/vfs/cachedvfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  "github.com/samchon/ttsc/packages/ttsc/driver/residenthost"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
)

// residentProgramCache holds one loaded Program per (cwd, tsconfig) slot,
// qualified by the current argument observation. A resident daemon pays the cold
// NewProgram parse+bind once and reuses it across LSP verbs until a document
// change invalidates the cache. The first verb whose rules read a checker builds
// it over that Program (see program.ruleChecker). The per-verb rule walk is
// re-run each time (see acquire) because different verbs resolve different rule
// sets.
//
// The lsp-serve loop owns one for the life of the daemon. A one-shot verb has
// none, so acquireProgram loads for it. The loop is single-threaded, but the
// mutex keeps the invariant explicit and cheap.
type residentProgramCache struct {
  mu      sync.Mutex
  entries map[string]*program
}

func newResidentProgramCache() *residentProgramCache {
  return &residentProgramCache{entries: map[string]*program{}}
}

// residentProgramKey identifies one cached Program.
func residentProgramKey(opts *lspCommandOptions) string {
  return opts.cwd + "\x00" + opts.tsconfig
}

// acquire returns a warm Program for the key, building and caching it on a miss.
// On a hit it resets the memoized project cycle so the caller's engine — which
// may differ from the engine that first warmed this Program (a lint verb versus
// a format verb) — re-evaluates its own project and file rules over the reused
// ASTs and checker. The returned close func is a no-op: a cached Program
// outlives the verb and is released only by invalidate or daemon exit.
//
// One project keeps one Program, whether or not a verb's rules read a checker.
// Argument and response-file observations are refreshed before a hit; a changed
// or incomplete profile retires the old slot instead of accumulating versions.
func (c *residentProgramCache) acquire(opts *lspCommandOptions) (*program, []*shimast.Diagnostic, func(), error) {
  arguments, err := prepareCompilerArguments(opts.cwd, cachedvfs.From(osvfs.FS()), nil, "")
  if err != nil {
    return nil, nil, noopClose, err
  }
  if len(arguments.diagnostics) != 0 {
    return nil, arguments.diagnostics, noopClose, nil
  }
  key := residentProgramKey(opts)
  c.mu.Lock()
  defer c.mu.Unlock()
  if previous := c.entries[key]; previous != nil &&
    (!arguments.reusable || !previous.argumentsReusable || previous.argumentIdentity != arguments.identity) {
    previous.close()
    delete(c.entries, key)
  }
  editor := opts.resident.editor
  if prog := c.entries[key]; prog == nil || !prog.editorBindings.aligned {
    // Either a disk report or a buffer edit can replace the import graph.
    if !c.alignOverlays(editor) {
      return nil, nil, noopClose, errOverlayCycle
    }
  }
  if prog, ok := c.entries[key]; ok {
    // Drop the prior verb's project-cycle memo so this verb's engine re-runs.
    prog.projectCycle = nil
    prog.identity.LifecycleID = nextLifecycleID()
    return prog, nil, noopClose, nil
  }
  editor.resetProgramSpellings(c.entries)
  var retries overlayProgress
  for {
    prog, diags, err := loadProgram(opts.cwd, opts.tsconfig, editor.loadOptions(loadProgramOptions{
      arguments:          arguments,
      forceNoEmit:        true,
      projectIdentity:    opts.projectIdentity,
      semanticConfigPath: opts.semanticConfigPath,
      process:            opts.process,
    }))
    if err != nil {
      return nil, nil, noopClose, err
    }
    if len(diags) > 0 || prog == nil {
      // Invalid compiler arguments or an invalid tsconfig (a save mid-edit)
      // give no Program to cache. The next verb loads again.
      return prog, diags, noopClose, nil
    }
    c.entries[key] = prog
    if !c.alignOverlays(editor) {
      return nil, nil, noopClose, errOverlayCycle
    }
    if c.entries[key] != nil {
      return prog, nil, noopClose, nil
    }
    // A newly bound buffer selected compiler options or modules. Load
    // again with that spelling already installed before resolution. A
    // config that selects and then excludes its own alias can cycle.
    if retries.repeated(editor) {
      return nil, nil, noopClose, errOverlayCycle
    }
  }
}

// invalidate releases every cached Program. Called when the editor signals that
// a document in the project changed on disk (didSave) or opened, so the next
// verb rebuilds against current source.
func (c *residentProgramCache) invalidate() {
  c.mu.Lock()
  defer c.mu.Unlock()
  c.invalidateLocked()
}

func (c *residentProgramCache) invalidateLocked() {
  for key, prog := range c.entries {
    prog.close()
    delete(c.entries, key)
  }
}

func noopClose() {}

// applyChanges incrementally updates every cached Program for the changed files,
// or drops an entry for a full reload when a changed path is not one of its
// source files — a config edit, or a new or removed file, which tsgo's
// per-file UpdateProgram cannot express and a fresh load handles correctly.
func (c *residentProgramCache) applyChanges(
  paths []string,
  external map[string]struct{},
) {
  if len(paths) == 0 {
    return
  }
  c.mu.Lock()
  defer c.mu.Unlock()
  for key, prog := range c.entries {
    if _, _, ok := prog.applyChangedSources(paths, external); !ok {
      prog.close()
      delete(c.entries, key)
    }
  }
}

// acquireProgram returns the Program an LSP verb should lint over, plus the
// close func the verb must defer. Outside a resident daemon it builds a fresh
// Program and returns its real close. Inside a daemon it returns the warm
// cached Program and a no-op close. With needsChecker a fresh Program brings the
// checker the verb's rules read; the cached one builds it for the first reader.
func acquireProgram(
  opts *lspCommandOptions,
  needsChecker bool,
) (*program, []*shimast.Diagnostic, func(), error) {
  if programs := opts.resident.programs; programs != nil {
    return programs.acquire(opts)
  }
  prog, diags, err := loadProgram(opts.cwd, opts.tsconfig, loadProgramOptions{
    forceNoEmit:        true,
    needsRuleChecker:   needsChecker,
    projectIdentity:    opts.projectIdentity,
    semanticConfigPath: opts.semanticConfigPath,
    process:            opts.process,
  })
  if prog == nil {
    return prog, diags, noopClose, err
  }
  return prog, diags, prog.close, err
}

// serveLSPRequest is one newline-delimited request the resident daemon reads.
// The base project options (cwd, tsconfig, plugins-json, project-context) are
// fixed for the daemon's life and arrive as RunLSPServe's argv; only the
// per-verb fields travel per request.
type serveLSPRequest struct {
  Verb        string `json:"verb"`
  URI         string `json:"uri,omitempty"`
  RangeJSON   string `json:"rangeJson,omitempty"`
  ContextJSON string `json:"contextJson,omitempty"`
  // Invalidate drops the warm Program before serving. The client sends it for a
  // change it cannot localize, so the request that carries it rebuilds.
  Invalidate bool `json:"invalidate,omitempty"`
  // Changed carries document URIs that changed on disk (a didSave), so the warm
  // Program is updated incrementally — re-parsing only those files — before
  // serving, instead of rebuilt from scratch. The sidecar owns the URI-to-path
  // conversion so the spelling matches its own source-file names. A file the
  // Program does not already hold as a source (a config edit, a new or removed
  // file) drops the entry for a full reload instead, and so does a URI that
  // cannot be read.
  Changed []string `json:"changed,omitempty"`
  // External marks changed URIs that belong to declared ProjectRule inputs.
  // Unknown external files invalidate fresh rule state but not the TypeScript
  // Program; a path that is also a source file still updates incrementally.
  External []string `json:"external,omitempty"`
  // Command, ArgumentsJSON, Content and HasContent carry lsp-execute-command.
  // Content is the unsaved document. HasContent distinguishes an empty buffer
  // from a command that should read the file.
  Command       string `json:"command,omitempty"`
  ArgumentsJSON string `json:"argumentsJson,omitempty"`
  Content       string `json:"content,omitempty"`
  HasContent    bool   `json:"hasContent,omitempty"`
  // ContentOverlay names the document of Overlays or HeldOverlays whose text is
  // the content, instead of Content and HasContent. A client may do so only
  // after a reply with KeepsOverlays.
  ContentOverlay string         `json:"contentOverlay,omitempty"`
  Overlays       []serveOverlay `json:"overlays,omitempty"`
  // HeldOverlays names the dirty buffers whose text is the one an earlier
  // request brought, so the client does not send it again. A client may do so
  // only after a reply with KeepsOverlays.
  HeldOverlays []string `json:"heldOverlays,omitempty"`
}

// serveOverlay is one dirty editor buffer. The daemon keeps it on the resident
// overlay until a later request names that URI in neither Overlays nor
// HeldOverlays.
type serveOverlay struct {
  URI  string `json:"uri"`
  Text string `json:"text"`
}

// serveLSPResponse is the reply to one request: the verb's JSON result verbatim
// (the same bytes the one-shot verb would print) and the exit code that verb
// would have returned. A nonzero code with a null result means the verb failed;
// the client falls back rather than treating it as an empty answer. Error is
// what the failed request wrote to stderr, the text the one-shot verb's stderr
// would carry, so a client reports the same failure either way.
type serveLSPResponse struct {
  Result json.RawMessage `json:"result"`
  Code   int             `json:"code"`
  Error  string          `json:"error,omitempty"`
  // PendingSources comes with every graph-nodes result: the absolute globs of
  // the sources whose change can add to it, an empty list for any source, or
  // null for a complete result. Other replies leave the member out.
  PendingSources json.RawMessage `json:"pendingSources,omitempty"`
  // KeepsOverlays says that the daemon now holds the text of every buffer the
  // request named, so the next one may name an unchanged buffer alone. The
  // reply to a request that named none carries it too, so a client knows what
  // it may do before the first buffer changes.
  KeepsOverlays bool `json:"keepsOverlays,omitempty"`
}

// serveReply writes the one reply of a request.
type serveReply struct {
  encoder       *json.Encoder
  report        *serveRequestStderr
  keepsOverlays bool
}

func (r *serveReply) send(response serveLSPResponse) error {
  response.KeepsOverlays = r.keepsOverlays
  return r.encoder.Encode(response)
}

func (r *serveReply) failed(code int) error {
  return r.send(serveLSPResponse{Code: code, Error: r.report.message()})
}

// serveErrorLimit bounds the stderr text one reply carries; the daemon's own
// stderr still receives all of it.
const serveErrorLimit = 64 * 1024

// serveRequestStderr keeps the first serveErrorLimit bytes one request wrote to
// stderr, for its reply. A verb may write from several goroutines.
type serveRequestStderr struct {
  mu        sync.Mutex
  text      strings.Builder
  truncated bool
}

func (w *serveRequestStderr) Write(p []byte) (int, error) {
  w.mu.Lock()
  defer w.mu.Unlock()
  room := serveErrorLimit - w.text.Len()
  if len(p) > room {
    w.truncated = true
    w.text.Write(p[:max(room, 0)])
  } else {
    w.text.Write(p)
  }
  return len(p), nil
}

// message is the reply's error text: what the request wrote, trimmed.
func (w *serveRequestStderr) message() string {
  w.mu.Lock()
  defer w.mu.Unlock()
  text := strings.TrimSpace(w.text.String())
  if text != "" && w.truncated {
    text += " (stderr truncated)"
  }
  return text
}

// RunLSPServe is the resident @ttsc/lint LSP daemon. It keeps a warm Program
// and answers newline-delimited verb requests read from in by writing one JSON
// reply per line to out, until in reaches EOF.
//
// Only the read verbs run resident here. lsp-diagnostics and lsp-hints (one per
// save) and lsp-code-actions (one per cursor) are the hot path and reuse the
// warm Program, as do lsp-project-diagnostics and graph-nodes; project-inputs
// builds no Program and reuses only the rule memo; lsp-command-ids and
// lsp-code-action-kinds answer their static lists; an invalidate control drops
// the Program. lsp-execute-command borrows that Program through an overlay
// when every rule declares a cache scope, and still copies a temporary
// project when a rule does not, because that rule can read the document
// from disk.
//
// in and out are explicit so the loop is testable; dispatch wires them to
// os.Stdin and os.Stdout.
//
// Requests run serially under fixed project options. Each session owns its
// caches. The daemon drops warm Program references when invalidated, superseded
// or stopped. Callers supply nonnil streams. Startup, input and reply-write
// failures return 2; verb failures are returned in the reply.
//
// @evidence contracts/common.md#principled-implementation Explicit read verbs preserve one-shot result semantics while fixed project options and compiler-compatible source transitions determine warm Program reuse; write commands keep their separate temporary-workspace ownership.
// @evidence contracts/common.md#clear-and-simple-design One serial protocol loop owns caches and dispatch; per-verb computation retains its existing responsibility and project-cycle state is reset at acquisition.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Compiler incremental updates and explicit reloads handle supported source transitions; a rule that needs a checker gets one over the Program at hand, so a missing checker is never disguised.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes resident read verbs, one-shot writes, streams, resource release and failure channels; paragraphs and tags follow documentation guidance.
// @evidence contracts/portability.md#os-neutral-implementation Changed file URIs pass through native URI conversion and physical project identity helpers, so source matching uses compiler paths instead of assumed drive spelling or case folding.
// @evidence contracts/performance.md#efficient-algorithms Each line is read and parsed, and changed/external URI bytes are normalized before the chosen verb. For each retained Program, the compiler's path index resolves changed sources. Each distinct source is considered for an update once and checked in the current Program after preceding updates. Unknown paths may need a physical path lookup. Compiler and verb workloads remain input-dependent, and marshaling and encoding add payload bytes and buffers.
// @evidence contracts/performance.md#reuse-equivalent-work Fixed session options define Program keys, and caller-reported compatible changed sources use compiler updates; unknown non-external topology changes drop entries, and the first reader of a generation builds its standalone checker. Acquisition clears the previous project-cycle memo before each reused evaluation. Rule-config memo reuse separately validates recorded config files, dependency fingerprints and auto-discovery topology. Omitted changes or incorrect external classifications are not independently discovered by this protocol, and effectful verb results have no address-only cache.
// @evidence contracts/performance.md#bound-retention-and-release-resources Within the supported single fixed-project session, one current Program entry is retained; updates/invalidation/exit drop standalone checkers and references. The latest project-cycle memo can remain until the next acquisition/update/invalidation. The rule memo holds one resolver snapshot, while executable config caches retain separate process/disk history without eviction here. The caches belong to the session, whose end closes the Program, and streams remain caller-owned. Once the daemon idles for residentmemory.IdlePeriod after an answer, a residentmemory.Releaser returns the garbage of its answers to the OS, and a request or the end of the session cancels a release that has not started. Input/response, Program and dependency bytes have no fixed cap or caller deadline; blocked streams/evaluators can keep the synchronous session alive.
func RunLSPServe(in io.Reader, out io.Writer, args []string) int {
  return theProcess.runLSPServeWithIO(in, out, os.Stderr, args)
}

func (p *lintProcess) runLSPServeWithIO(in io.Reader, out, errOut io.Writer, args []string) int {
  return p.serveLSPRequests(in, out, errOut, args, residentmemory.New(nil, residentmemory.IdlePeriod))
}

// serveLSPRequests answers the requests of in until it ends, as
// residenthost.Serve reads them. An editor leaves the daemon idle between edits,
// and a graph session leaves it with no Program at all, so memory hears of each
// request and of each answer.
func (p *lintProcess) serveLSPRequests(in io.Reader, out, errOut io.Writer, args []string, memory *residentmemory.Releaser) int {
  base, ok := parseLSPCommandOptionsWithIO("lsp-serve", args, errOut)
  if !ok {
    return 2
  }
  base.process = p
  base.resident = newLSPResidency()
  defer base.resident.programs.invalidate()
  encoder := json.NewEncoder(out)
  err := residenthost.Serve(in, "read error", memory, func(line string) error {
    if err := handleServeLSPLine(line, base, encoder); err != nil {
      return fmt.Errorf("write error: %w", err)
    }
    return nil
  })
  if err != nil {
    fmt.Fprintf(errOut, "@ttsc/lint lsp-serve: %v\n", err)
    return 2
  }
  return 0
}

// handleServeLSPLine answers one request line. A panic inside a rule cycle is
// contained so one bad request drops to a nonzero code rather than taking down
// the daemon and every document with it — the resident analog of the one-shot
// process's isolation.
func handleServeLSPLine(line string, base *lspCommandOptions, encoder *json.Encoder) (writeErr error) {
  report := &serveRequestStderr{}
  stderr := io.MultiWriter(base.stderrWriter(), report)
  reply := &serveReply{encoder: encoder, report: report}
  defer func() {
    if recovered := recover(); recovered != nil {
      fmt.Fprintf(stderr, "@ttsc/lint lsp-serve: request panicked: %v\n", recovered)
      // The client reports each change once, and the panic may have come before
      // the Programs and the kept results took this report.
      base.resident.programs.invalidate()
      if editor := base.resident.editor; editor != nil {
        editor.followChanges(false, nil)
      }
      writeErr = reply.failed(2)
    }
  }()
  var req serveLSPRequest
  if err := json.Unmarshal([]byte(line), &req); err != nil {
    fmt.Fprintf(stderr, "@ttsc/lint lsp-serve: invalid request: %v\n", err)
    return reply.failed(2)
  }
  if req.Invalidate {
    // The Program only. The rule memo validates itself against the files it was
    // loaded from, so it needs no help from a client — and dropping it here
    // would re-evaluate the project's configuration on exactly the requests
    // that carry this control, which is every request from a consumer that
    // cannot localize a source change. That is the cost the memo exists to
    // remove.
    base.resident.programs.invalidate()
  }
  if editor := base.resident.editor; editor != nil {
    if req.Invalidate || len(req.Changed) > 0 {
      // A kept project result stands until something it read moved. The editor
      // reports only the files it watches, so any report asks for the recorded
      // reads again instead of certifying that nothing else moved.
      editor.followChanges(false, nil)
    }
    // Drop buffers the editor no longer marks dirty before a disk update, so
    // the update reads the saved text rather than the buffer it replaced.
    kept := editor.syncOverlays(base.resident.programs, req.Overlays, req.HeldOverlays...)
    reply.keepsOverlays = kept
  }
  if len(req.Changed) > 0 {
    // A document that is no file, such as an unsaved one, is no source either.
    files := slices.DeleteFunc(slices.Clone(req.Changed), isVirtualDocument)
    if paths, ok := changedPaths(files); ok {
      base.resident.programs.applyChanges(paths, externalPaths(req.External))
    } else {
      base.resident.programs.invalidate()
    }
  }
  if len(req.HeldOverlays) > 0 && !reply.keepsOverlays {
    // The changes above are applied, because the client reports each one once.
    // An answer over the saved text would pass for one over the unsaved text.
    fmt.Fprintln(stderr, "@ttsc/lint lsp-serve: the request names an unsaved document whose text was never sent")
    return reply.failed(2)
  }
  opts := *base
  opts.stderr = stderr
  opts.uri = req.URI
  opts.rangeJSON = req.RangeJSON
  opts.contextJSON = req.ContextJSON
  switch req.Verb {
  case "lsp-diagnostics":
    result, code := computeLSPDiagnostics(&opts)
    return reply.result(result, code, nil)
  case "lsp-project-diagnostics":
    result, code := computeLSPProjectDiagnostics(&opts)
    return reply.result(result, code, nil)
  case "lsp-code-actions":
    result, code := computeLSPCodeActions(&opts)
    return reply.result(result, code, nil)
  case "lsp-hints":
    result, code := computeLSPHints(&opts)
    return reply.result(result, code, nil)
  case "graph-nodes":
    // Neither of these describes a document, so neither carries a uri. They
    // describe the project, and they join the daemon for the reason the other
    // read verbs did: a consumer that asks them again whenever a file it
    // watches moves would otherwise pay a process, a plugin load, and a Program
    // for every edit.
    published, code := computeGraphNodes(&opts)
    pending, err := json.Marshal(published.pending)
    if err != nil {
      return err
    }
    return reply.result(published.nodes, code, pending)
  case "project-inputs":
    result, code := computeProjectInputs(&opts)
    return reply.result(result, code, nil)
  case "lsp-command-ids":
    return reply.result(lspCommandIDs(), 0, nil)
  case "lsp-code-action-kinds":
    return reply.result(lspCodeActionKinds(), 0, nil)
  case "lsp-execute-command":
    opts.command = req.Command
    opts.argumentsJSON = req.ArgumentsJSON
    opts.contentStdin = req.HasContent
    if req.HasContent {
      content := req.Content
      opts.inlineContent = &content
    } else if req.ContentOverlay != "" {
      content, known := base.resident.editor.heldText(req.ContentOverlay)
      if !known {
        // Without the text the command would edit the saved file.
        fmt.Fprintln(stderr, "@ttsc/lint lsp-serve: the request formats an unsaved document whose text was never sent")
        return reply.failed(2)
      }
      opts.contentStdin = true
      opts.inlineContent = &content
    }
    result, code := executeLSPCommand(&opts, nil)
    return reply.result(result, code, nil)
  case "":
    // A bare invalidate carries no verb; acknowledge it.
    return reply.send(serveLSPResponse{Code: 0})
  default:
    fmt.Fprintf(stderr, "@ttsc/lint lsp-serve: unknown verb %q\n", req.Verb)
    return reply.failed(2)
  }
}

// isVirtualDocument reports whether an editor keeps the document at uri outside
// the file system, as it does with `untitled:` and `git:`. A URI without a
// valid multi-character RFC 3986 scheme (including single-letter Windows drive
// prefixes like `C:\...` and POSIX paths containing colons like `/tmp/a:b`) is
// treated as a filesystem path, not a virtual document.
func isVirtualDocument(uri string) bool {
  scheme, _, found := strings.Cut(uri, ":")
  if !found || len(scheme) < 2 || strings.EqualFold(scheme, "file") {
    return false
  }
  first := scheme[0]
  if !((first >= 'a' && first <= 'z') || (first >= 'A' && first <= 'Z')) {
    return false
  }
  for i := 1; i < len(scheme); i++ {
    c := scheme[i]
    if !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '+' || c == '-' || c == '.') {
      return false
    }
  }
  return true
}

// result marshals a verb result and writes it with its code, and a failed
// verb's stderr text. A marshal failure degrades to a nonzero code rather than
// a malformed line.
func (r *serveReply) result(result any, code int, pendingSources json.RawMessage) error {
  if code != 0 {
    return r.failed(code)
  }
  raw, err := json.Marshal(result)
  if err != nil {
    return r.send(serveLSPResponse{Code: 2, Error: "@ttsc/lint lsp-serve: " + err.Error()})
  }
  return r.send(serveLSPResponse{Result: raw, Code: 0, PendingSources: pendingSources})
}
