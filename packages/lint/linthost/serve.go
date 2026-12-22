package linthost

import (
  "bufio"
  "encoding/json"
  "fmt"
  "io"
  "os"
  "strings"
  "sync"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/vfs/cachedvfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// residentPrograms is the warm-Program cache the resident lsp-serve loop
// installs for the life of the daemon. It is nil in every one-shot verb
// invocation, so acquireProgram falls straight through to loadProgram and the
// spawn-per-verb path behaves byte-identically to before. Only RunLSPServe sets
// it, and the serve loop is single-threaded, but the mutex keeps the invariant
// explicit and cheap.
var residentPrograms *residentProgramCache

// residentProgramCache holds one loaded Program per (cwd, tsconfig, checker)
// slot, qualified by the current argument observation. A resident daemon pays
// the cold NewProgram parse+bind and the standalone
// checker build once, then reuses them across LSP verbs until a document change
// invalidates the cache. The expensive work is the parse+bind+checker; the
// per-verb rule walk is re-run each time (see acquire) because different verbs
// resolve different rule sets.
type residentProgramCache struct {
  mu      sync.Mutex
  entries map[string]*program
}

func newResidentProgramCache() *residentProgramCache {
  return &residentProgramCache{entries: map[string]*program{}}
}

// residentProgramKey identifies one cached Program. The checker suffix keeps a
// checker-free Program from being handed to a verb whose rules read one.
func residentProgramKey(opts *lspCommandOptions, needsChecker bool) string {
  key := opts.cwd + "\x00" + opts.tsconfig + "\x00"
  if needsChecker {
    key += "checker"
  }
  return key
}

// acquire returns a warm Program for the key, building and caching it on a miss.
// On a hit it resets the memoized project cycle so the caller's engine — which
// may differ from the engine that first warmed this Program (a lint verb versus
// a format verb) — re-evaluates its own project and file rules over the reused
// ASTs and checker. The returned close func is a no-op: a cached Program
// outlives the verb and is released only by invalidate or daemon exit.
//
// One project keeps one Program. A checker-bearing Program answers a verb that
// needs no checker, and a verb that does need one releases the checker-free
// entry it supersedes, so the daemon's memory does not depend on which verb the
// editor happened to ask for first.
// Argument and response-file observations are refreshed before a hit; a changed
// or incomplete profile retires the old slot instead of accumulating versions.
func (c *residentProgramCache) acquire(
  opts *lspCommandOptions,
  needsChecker bool,
) (*program, []*shimast.Diagnostic, func(), error) {
  arguments, err := prepareCompilerArguments(opts.cwd, cachedvfs.From(osvfs.FS()), nil, "")
  if err != nil {
    return nil, nil, noopClose, err
  }
  if len(arguments.diagnostics) != 0 {
    return nil, arguments.diagnostics, noopClose, nil
  }
  key := residentProgramKey(opts, needsChecker)
  c.mu.Lock()
  defer c.mu.Unlock()
  for _, candidate := range []string{residentProgramKey(opts, false), residentProgramKey(opts, true)} {
    if previous := c.entries[candidate]; previous != nil &&
      (!arguments.reusable || !previous.argumentsReusable || previous.argumentIdentity != arguments.identity) {
      previous.close()
      delete(c.entries, candidate)
    }
  }
  if prog, ok := c.entries[key]; ok {
    // Drop the prior verb's project-cycle memo so this verb's engine re-runs.
    prog.projectCycle = nil
    prog.identity.LifecycleID = nextLifecycleID()
    return prog, nil, noopClose, nil
  }
  if !needsChecker {
    // A Program that has a checker satisfies a verb that needs none. Without
    // this the daemon would hold two Programs for one project as soon as a
    // checker-free verb (lsp-hints, whose publishers declined a checker) joined
    // a checker-bearing one (lsp-diagnostics with a type-aware rule enabled) —
    // doubling the memory the resident cache exists to bound.
    if prog, ok := c.entries[residentProgramKey(opts, true)]; ok {
      prog.projectCycle = nil
      prog.identity.LifecycleID = nextLifecycleID()
      return prog, nil, noopClose, nil
    }
  }
  load := func() (*program, []*shimast.Diagnostic, error) {
    return loadProgram(opts.cwd, opts.tsconfig, applyEditorLoadOptions(loadProgramOptions{
      arguments:          arguments,
      forceNoEmit:        true,
      needsRuleChecker:   needsChecker,
      projectIdentity:    opts.projectIdentity,
      semanticConfigPath: opts.semanticConfigPath,
    }))
  }
  prog, diags, err := load()
  if err == nil && len(diags) == 0 && prog != nil && !editorLint.alignOverlays(prog) {
    prog.close()
    prog, diags, err = load()
  }
  if err != nil {
    return nil, nil, noopClose, err
  }
  if len(diags) > 0 || prog == nil {
    // Invalid compiler arguments or an invalid tsconfig (a save mid-edit) give
    // no Program to cache, so the next verb loads again. tsgo owns these
    // diagnostics.
    return prog, diags, noopClose, nil
  }
  if needsChecker {
    // The checker-free entry for this project, if one exists, is now redundant:
    // every verb that could use it can use this one. Releasing it here is what
    // keeps the invariant at one Program per project in both arrival orders.
    // Requests are served serially by the RunLSPServe loop, so no verb still
    // holds the Program being closed.
    plain := residentProgramKey(opts, false)
    if previous, ok := c.entries[plain]; ok {
      previous.close()
      delete(c.entries, plain)
    }
  }
  c.entries[key] = prog
  return prog, nil, noopClose, nil
}

// invalidate releases every cached Program. Called when the editor signals that
// a document in the project changed on disk (didSave) or opened, so the next
// verb rebuilds against current source.
func (c *residentProgramCache) invalidate() {
  c.mu.Lock()
  defer c.mu.Unlock()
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
// close func the verb must defer. Outside a resident daemon (residentPrograms
// nil) it builds a fresh Program exactly as before and returns its real close,
// so the spawn-per-verb path is unchanged. Inside a daemon it returns the warm
// cached Program and a no-op close.
func acquireProgram(
  opts *lspCommandOptions,
  needsChecker bool,
) (*program, []*shimast.Diagnostic, func(), error) {
  if residentPrograms != nil {
    return residentPrograms.acquire(opts, needsChecker)
  }
  prog, diags, err := loadProgram(opts.cwd, opts.tsconfig, loadProgramOptions{
    forceNoEmit:        true,
    needsRuleChecker:   needsChecker,
    projectIdentity:    opts.projectIdentity,
    semanticConfigPath: opts.semanticConfigPath,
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
  // file) drops the entry for a full reload instead.
  Changed []string `json:"changed,omitempty"`
  // External marks changed URIs that belong to declared ProjectRule inputs.
  // Unknown external files invalidate fresh rule state but not the TypeScript
  // Program; a path that is also a source file still updates incrementally.
  External []string `json:"external,omitempty"`
  // Command, ArgumentsJSON, Content and HasContent carry lsp-execute-command.
  // Content is the unsaved document. HasContent distinguishes an empty buffer
  // from a command that should read the file.
  Command       string         `json:"command,omitempty"`
  ArgumentsJSON string         `json:"argumentsJson,omitempty"`
  Content       string         `json:"content,omitempty"`
  HasContent    bool           `json:"hasContent,omitempty"`
  Overlays      []serveOverlay `json:"overlays,omitempty"`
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
  // reply to a request that named none leaves the member out.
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

// RunLSPServe is the resident @ttsc/lint LSP daemon. It installs a warm-Program
// cache and answers newline-delimited verb requests read from in by writing one
// JSON reply per line to out, until in reaches EOF.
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
// Requests run serially under fixed project options. Only one resident session
// may install these process-global caches at a time. The daemon drops warm
// Program references when invalidated, superseded or stopped. Callers supply nonnil
// streams. Startup, input and reply-write failures return 2; verb failures are
// returned in the reply.
//
// @evidence contracts/common.md#principled-implementation Explicit read verbs preserve one-shot result semantics while fixed project options and compiler-compatible source transitions determine warm Program reuse; write commands keep their separate temporary-workspace ownership.
// @evidence contracts/common.md#clear-and-simple-design One serial protocol loop owns caches and dispatch; per-verb computation retains its existing responsibility and project-cycle state is reset at acquisition.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Compiler incremental updates and explicit reloads handle supported source transitions; a checker-bearing Program legitimately serves checker-free requests without disguising missing checker capability.
// @evidence contracts/common.md#meaningful-documentation Native prose distinguishes resident read verbs, one-shot writes, streams, resource release and failure channels; paragraphs and tags follow documentation guidance.
// @evidence contracts/portability.md#os-neutral-implementation Changed file URIs pass through native URI conversion and physical project identity helpers, so source matching uses compiler paths instead of assumed drive spelling or case folding.
// @evidence contracts/performance.md#efficient-algorithms Each line is read and parsed, and changed/external URI bytes are normalized before the chosen verb. For each retained Program, the compiler's path index resolves changed sources. Each distinct source is considered for an update once and checked in the current Program after preceding updates. Unknown paths may need a physical path lookup. Compiler and verb workloads remain input-dependent, and marshaling and encoding add payload bytes and buffers.
// @evidence contracts/performance.md#reuse-equivalent-work Fixed session options define Program keys, and caller-reported compatible changed sources use compiler updates; unknown non-external topology changes drop entries and checker-bearing entries satisfy checker-free requests. Acquisition clears the previous project-cycle memo before each reused evaluation. Rule-config memo reuse separately validates recorded config files, dependency fingerprints and auto-discovery topology. Omitted changes or incorrect external classifications are not independently discovered by this protocol, and effectful verb results have no address-only cache.
// @evidence contracts/performance.md#bound-retention-and-release-resources Within the supported single fixed-project session, one current Program entry is retained; upgrades/invalidation/exit drop standalone checkers and references. The latest project-cycle memo can remain until the next acquisition/update/invalidation. The rule memo holds one resolver snapshot, while executable config caches retain separate process/disk history without eviction here. Deferred session cleanup clears the global caches, and streams remain caller-owned. Input/response, Program and dependency bytes have no fixed cap or caller deadline; blocked streams/evaluators can keep the synchronous session alive.
func RunLSPServe(in io.Reader, out io.Writer, args []string) int {
  return runLSPServeWithIO(in, out, os.Stderr, args)
}

func runLSPServeWithIO(in io.Reader, out, errOut io.Writer, args []string) int {
  if in == nil {
    in = strings.NewReader("")
  }
  if out == nil {
    out = io.Discard
  }
  if errOut == nil {
    errOut = io.Discard
  }
  base, ok := parseLSPCommandOptionsWithIO("lsp-serve", args, errOut)
  if !ok {
    return 2
  }
  residentPrograms = newResidentProgramCache()
  residentRules = &residentRuleCache{}
  beginEditorLint()
  defer func() {
    residentPrograms.invalidate()
    residentPrograms = nil
    residentRules = nil
    endEditorLint()
  }()
  encoder := json.NewEncoder(out)
  // ReadString imposes no line-length limit: a request is small, but keeping the
  // same reader shape as utility/serve.go avoids an arbitrary ceiling if a
  // future field carries buffer text.
  reader := bufio.NewReader(in)
  for {
    raw, err := reader.ReadString('\n')
    if line := strings.TrimSpace(raw); line != "" {
      if err := handleServeLSPLine(line, base, encoder); err != nil {
        fmt.Fprintf(errOut, "@ttsc/lint lsp-serve: write error: %v\n", err)
        return 2
      }
    }
    if err != nil {
      if err != io.EOF {
        fmt.Fprintf(errOut, "@ttsc/lint lsp-serve: read error: %v\n", err)
        return 2
      }
      return 0
    }
  }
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
    residentPrograms.invalidate()
  }
  if editorLint != nil {
    if req.Invalidate || len(req.Changed) > 0 {
      // A kept project result stands until something it read moved. The editor
      // reports only the files it watches, so any report asks for the recorded
      // reads again instead of certifying that nothing else moved.
      editorLint.followChanges(false, nil)
    }
    // Drop buffers the editor no longer marks dirty before a disk update, so
    // the update reads the saved text rather than the buffer it replaced.
    kept := editorLint.syncOverlays(req.Overlays, req.HeldOverlays...)
    reply.keepsOverlays = kept && len(req.Overlays)+len(req.HeldOverlays) > 0
  }
  if len(req.Changed) > 0 {
    paths := make([]string, 0, len(req.Changed))
    external := make(map[string]struct{}, len(req.External))
    for _, uri := range req.External {
      if path, err := filePathFromURI(uri); err == nil {
        external[canonicalProjectPath("", realProjectPath(path))] = struct{}{}
      }
    }
    for _, uri := range req.Changed {
      if path, err := filePathFromURI(uri); err == nil {
        paths = append(paths, path)
      }
    }
    residentPrograms.applyChanges(paths, external)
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
