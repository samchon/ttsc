package lspserver

import (
  "bufio"
  "context"
  "encoding/json"
  "fmt"
  "os"
  "os/exec"
  "strings"
  "sync"
  "sync/atomic"
  "time"
)

// The verbs that load a Program. The resident daemon answers every other read
// verb too: the static lists, asked once at startup, start the daemon that the
// first hints refresh needs anyway, and project-inputs uses its rule memo.
// lsp-execute-command is sent here as well. The daemon borrows its Program
// for rules that declare a cache scope and falls back inside the daemon when
// a rule does not.
const (
  serveVerbDiagnostics        = "lsp-diagnostics"
  serveVerbProjectDiagnostics = "lsp-project-diagnostics"
  serveVerbCodeActions        = "lsp-code-actions"
  serveVerbHints              = "lsp-hints"
)

// serveClientRequest mirrors linthost's serveLSPRequest: the base project
// options travel as the daemon's argv, only the per-verb fields per request.
type serveClientRequest struct {
  Verb           string                 `json:"verb"`
  URI            string                 `json:"uri,omitempty"`
  RangeJSON      string                 `json:"rangeJson,omitempty"`
  ContextJSON    string                 `json:"contextJson,omitempty"`
  Invalidate     bool                   `json:"invalidate,omitempty"`
  Changed        []string               `json:"changed,omitempty"`
  External       []string               `json:"external,omitempty"`
  Command        string                 `json:"command,omitempty"`
  ArgumentsJSON  string                 `json:"argumentsJson,omitempty"`
  Content        string                 `json:"content,omitempty"`
  HasContent     bool                   `json:"hasContent,omitempty"`
  ContentOverlay string                 `json:"contentOverlay,omitempty"`
  Overlays       []serveDocumentOverlay `json:"overlays,omitempty"`
  HeldOverlays   []string               `json:"heldOverlays,omitempty"`
}

// nameContent replaces the content of a command by the name of the unsaved
// document that carries the same text in this request. The document is the one
// the command's first argument names. A text that differs, because the editor
// changed the document in between, stays in the request.
func (req *serveClientRequest) nameContent(buffers []serveDocumentOverlay) {
  if !req.HasContent {
    return
  }
  var arguments []string
  if err := json.Unmarshal([]byte(req.ArgumentsJSON), &arguments); err != nil || len(arguments) == 0 {
    return
  }
  for _, buffer := range buffers {
    if buffer.URI == arguments[0] && buffer.Text == req.Content {
      req.ContentOverlay, req.Content, req.HasContent = buffer.URI, "", false
      return
    }
  }
}

// serveDocumentOverlay is one dirty editor buffer sent to the resident daemon.
type serveDocumentOverlay struct {
  URI  string `json:"uri"`
  Text string `json:"text"`
}

// DocumentOverlay is the proxy's view of a dirty buffer.
//
// @evidence contracts/common.md#principled-implementation The URI and the text are what the editor sent, so the daemon reads the same buffer.
// @evidence contracts/common.md#clear-and-simple-design Two fields carry one buffer.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The type makes no claim about the file on disk.
// @evidence contracts/common.md#meaningful-documentation The comment names whose view the value is.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Conversion from URI to native path belongs to the daemon.
// @evidenceExclude contracts/performance.md#efficient-algorithms A record has no algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A record shares no work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the strings.
type DocumentOverlay struct {
  URI  string
  Text string
}

// serveClientResponse mirrors linthost's serveLSPResponse: the verb's JSON
// result verbatim, the exit code the one-shot verb would have returned, and
// the stderr text of a failed verb, which a daemon before it omits.
// KeepsOverlays says that the daemon holds the text of every overlay the request
// named, if any; a daemon that cannot be told of an unchanged one by name omits
// it.
type serveClientResponse struct {
  Result        json.RawMessage `json:"result"`
  Code          int             `json:"code"`
  Error         string          `json:"error,omitempty"`
  KeepsOverlays bool            `json:"keepsOverlays,omitempty"`
}

// residentSidecar is one long-lived `@ttsc/lint lsp-serve` child. It answers a
// serialized stream of verb requests over stdin/stdout, holding a warm Program
// across them, instead of the source respawning the sidecar per verb.
type residentSidecar struct {
  // turn holds one value while a request uses the pipe, and every field below
  // that names no other lock belongs to its holder. Waiting requests get it in
  // the order they came. See takeTurn.
  turn chan struct{}

  // pendingMu guards the changes that wait for the next request, so that a
  // notification queues one without waiting for the turn.
  pendingMu        sync.Mutex
  process          *residentProcess
  stdout           *bufio.Reader
  everServed       atomic.Bool
  stopClosingPipes func() bool

  // overlays holds the unsaved texts the running child has, by URI. It is empty
  // while the child has not said that it keeps them.
  overlays map[string]string

  // keepsOverlays is what the plugin's child last said: it holds the texts of
  // unsaved documents and can be told of one by name. That is a property of the
  // plugin binary, so it outlives the child, and the first request to the next
  // one relies on it for a text the same request carries.
  keepsOverlays bool

  // invalidate piggybacks a full "drop the warm Program" onto the next request,
  // set for a change the proxy cannot localize.
  invalidate bool

  // changed piggybacks the document URIs that changed on disk onto the next
  // request, so the daemon updates the warm Program incrementally rather than
  // rebuilding it.
  changed    []string
  changedSet map[string]struct{}

  // external identifies changed entries that are declared ProjectRule inputs,
  // allowing an unknown non-Program path to retain the warm Program.
  external    []string
  externalSet map[string]struct{}
}

func newResidentSidecar() *residentSidecar {
  return &residentSidecar{turn: make(chan struct{}, 1)}
}

// takeTurn waits until the pipe is free. It reports false, without the turn,
// once the request ended.
func (sc *residentSidecar) takeTurn(request context.Context) bool {
  select {
  case sc.turn <- struct{}{}:
  case <-request.Done():
    return false
  }
  // A request that ended while it got the turn may have been chosen either way.
  if request.Err() != nil {
    sc.giveTurn()
    return false
  }
  return true
}

func (sc *residentSidecar) giveTurn() { <-sc.turn }

// serveRun routes a serve-able verb through the plugin's resident daemon.
// It returns served=false to tell the caller to fall back to the spawn-per-verb
// path: a sidecar that predates lsp-serve, a spawn failure, or a pipe that broke
// mid-session all degrade to exec rather than losing the verb. served=true with
// an error mirrors a nonzero one-shot exit — the daemon answered and the verb
// failed — so the caller logs and skips exactly as it does for exec.
func (s *NativePluginSource) serveRun(request context.Context, plugin NativeLSPPluginEntry, verb string, args []string) ([]byte, bool, error) {
  return s.servePrepared(request, plugin, serveRequestFromArgs(verb, args))
}

// servePrepared sends one already built request through the resident daemon.
func (s *NativePluginSource) servePrepared(request context.Context, plugin NativeLSPPluginEntry, req serveClientRequest) ([]byte, bool, error) {
  if s == nil || strings.TrimSpace(plugin.Binary) == "" {
    return nil, false, nil
  }
  key := pluginKey(plugin, s.projectContextJSON)
  s.residentMu.Lock()
  if s.closed {
    s.residentMu.Unlock()
    return nil, true, context.Canceled
  }
  if s.serveUnsupported[key] {
    s.residentMu.Unlock()
    return nil, false, nil
  }
  sc := s.residents[key]
  if sc == nil {
    sc = newResidentSidecar()
    if s.residents == nil {
      s.residents = map[string]*residentSidecar{}
    }
    s.residents[key] = sc
  }
  s.residentMu.Unlock()
  return s.finishServe(request, plugin, key, sc, req)
}

func (s *NativePluginSource) finishServe(
  request context.Context,
  plugin NativeLSPPluginEntry,
  key string,
  sc *residentSidecar,
  req serveClientRequest,
) ([]byte, bool, error) {
  response, err := sc.call(request, s, plugin, req)
  if request.Err() != nil {
    return nil, true, request.Err()
  }
  if err != nil {
    // Could not talk to the daemon. If it never once answered, treat lsp-serve
    // as unsupported and stop trying — every sidecar built before this verb
    // rejects it, and retrying would spawn-and-fail per request forever. If it
    // had been answering, the pipe broke; leave it eligible to respawn next
    // call. Either way this call falls back to a fresh spawn so the verb still
    // works.
    s.residentMu.Lock()
    if !sc.everServed.Load() {
      if s.serveUnsupported == nil {
        s.serveUnsupported = map[string]bool{}
      }
      s.serveUnsupported[key] = true
    }
    s.residentMu.Unlock()
    return nil, false, nil
  }
  return nativeResidentResult(plugin, req.Verb, response)
}

// call sends one request to the daemon and reads its reply, serializing access
// to the single pipe. It spawns the child on first use or after a death. The
// computation has no deadline, but replies have a byte limit and session
// cancellation closes the pipes independently of this mutex.
// A request whose editor gave it up while it waited for the pipe is not sent
// (samchon/ttsc#2300); one that is being answered runs to its end, since the
// next reply on the pipe is its own.
//
// The unsaved documents are read with the turn held and after the queued
// changes were detached, never before the wait (samchon/ttsc#2886). A save
// queues its change before its document stops being unsaved, so whatever comes
// between both reads reaches this request or stays queued for the next one. The
// other order would send a text the save had already replaced.
func (sc *residentSidecar) call(request context.Context, s *NativePluginSource, plugin NativeLSPPluginEntry, req serveClientRequest) (serveClientResponse, error) {
  if !sc.takeTurn(request) {
    return serveClientResponse{}, request.Err()
  }
  defer sc.giveTurn()
  if sc.process == nil {
    if err := sc.spawn(s, plugin); err != nil {
      return serveClientResponse{}, err
    }
  }
  sc.pendingMu.Lock()
  if sc.invalidate {
    req.Invalidate = true
    sc.invalidate = false
  }
  if len(sc.changed) > 0 {
    req.Changed = sc.changed
    sc.changed = nil
  }
  if len(sc.external) > 0 {
    req.External = sc.external
    sc.external = nil
  }
  sc.changedSet = nil
  sc.externalSet = nil
  sc.pendingMu.Unlock()
  buffers := s.unsavedDocuments()
  if sc.keepsOverlays {
    req.nameContent(buffers)
  }
  req.Overlays, req.HeldOverlays = sc.unsentOverlays(buffers)
  line, err := json.Marshal(req)
  if err != nil {
    return serveClientResponse{}, err
  }
  line = append(line, '\n')
  if _, err := sc.process.stdin.Write(line); err != nil {
    sc.kill()
    return serveClientResponse{}, err
  }

  // Include a bounded envelope allowance around the one-shot result limit.
  // ReadSlice avoids retaining arbitrary output from a malformed daemon.
  const replyLimit = nativePluginCommandStdoutLimit + 1024
  var reply []byte
  for {
    fragment, readErr := sc.stdout.ReadSlice('\n')
    if len(reply)+len(fragment) > replyLimit {
      sc.kill()
      return serveClientResponse{}, fmt.Errorf("resident reply exceeds %d bytes", replyLimit)
    }
    reply = append(reply, fragment...)
    if readErr == bufio.ErrBufferFull {
      continue
    }
    if readErr != nil {
      sc.kill()
      return serveClientResponse{}, readErr
    }
    break
  }
  response, err := decodeNativeResidentReply(reply)
  if err != nil {
    sc.kill()
    return serveClientResponse{}, err
  }
  sc.everServed.Store(true)
  sc.overlays = nil
  sc.keepsOverlays = response.KeepsOverlays
  if response.KeepsOverlays {
    sc.overlays = make(map[string]string, len(buffers))
    for _, buffer := range buffers {
      sc.overlays[buffer.URI] = buffer.Text
    }
  }
  return response, nil
}

// unsentOverlays parts the dirty buffers into those whose text the child does
// not have and the URIs of those it already holds. The caller has the turn.
func (sc *residentSidecar) unsentOverlays(buffers []serveDocumentOverlay) (unsent []serveDocumentOverlay, held []string) {
  for _, buffer := range buffers {
    if text, known := sc.overlays[buffer.URI]; known && text == buffer.Text {
      held = append(held, buffer.URI)
    } else {
      unsent = append(unsent, buffer)
    }
  }
  return unsent, held
}

// spawn starts the resident child with the base project args and the lsp-serve
// verb; per-verb fields travel per request. The caller has the turn.
func (sc *residentSidecar) spawn(s *NativePluginSource, plugin NativeLSPPluginEntry) error {
  allArgs := []string{
    "lsp-serve",
    "--cwd=" + s.cwd,
    "--tsconfig=" + s.tsconfig,
    "--plugins-json=" + s.pluginsJSON,
  }
  if plugin.ProjectContextArgs && strings.TrimSpace(s.projectContextJSON) != "" {
    allArgs = append(allArgs, "--project-context-json="+s.projectContextJSON)
  }
  ctx := s.commandContext()
  if err := ctx.Err(); err != nil {
    return err
  }
  cmd := exec.CommandContext(ctx, plugin.Binary, allArgs...)
  cmd.WaitDelay = time.Second
  cmd.Dir = s.cwd
  cmd.Env = os.Environ()
  // Drain the child's stderr to the source log so its pipe cannot fill and block
  // the child, and so a resident rule panic is still visible.
  cmd.Stderr = residentStderr{s: s, label: pluginLabel(plugin)}
  process, err := s.operations().start(cmd)
  if err != nil {
    return err
  }
  sc.process = process
  sc.stdout = bufio.NewReader(process.stdout)
  sc.stopClosingPipes = context.AfterFunc(ctx, func() {
    _ = process.stdin.Close()
    _ = process.stdout.Close()
  })
  return nil
}

// kill terminates the child and clears its handles so the next call respawns.
// The caller has the turn.
func (sc *residentSidecar) kill() {
  if sc.stopClosingPipes != nil {
    sc.stopClosingPipes()
    sc.stopClosingPipes = nil
  }
  if sc.process != nil {
    _ = sc.process.stdin.Close()
    _ = sc.process.stdout.Close()
    sc.process.retire()
  }
  sc.process = nil
  sc.stdout = nil
  sc.overlays = nil
}

// InvalidateResidentPrograms queues supplied changed URIs for existing residents,
// or queues full invalidation when no URI was supplied. The next serialized
// request carries this state; daemon processing determines whether updates apply.
// This method sends no immediate message and does not certify URI validity,
// saved bytes, a successful reload or notifications for every changed input.
//
// @evidence contracts/common.md#principled-implementation Supplied URIs queue incremental notifications; no supplied URI queues the full-invalidation flag for the next serialized request. These transitions do not independently validate URI contents, saved bytes or successful daemon updates.
// @evidence contracts/common.md#clear-and-simple-design A pending-state lock lets notifications queue invalidation independently of the serialized request stream.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Absent localization explicitly selects full invalidation instead of inventing a changed-file list. Callers and daemon processing still determine whether supplied URIs describe topology changes requiring a reload.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain empty versus localized invalidation, following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Protocol URIs pass to the native daemon unchanged; daemon processing owns native file updates and executable argv remains platform-neutral exec input.
// @evidence contracts/performance.md#efficient-algorithms The resident table is copied once, then every resident examines the supplied URI list under its pending lock. Hashing depends on URI bytes even for repeated entries; absent dedup maps can also reindex existing queue contents. Full invalidation clears a fixed set of fields per resident and neither branch waits on the rule-execution lock.
// @evidence contracts/performance.md#reuse-equivalent-work Pending notifications piggyback on a later read; exact URI-string deduplication is not physical alias merging or proof of fresh Program state. Caller notification coverage and daemon update semantics authorize any retained Program reuse.
// @evidence contracts/performance.md#bound-retention-and-release-resources Lists/sets are detached when a request is prepared, not after an acknowledged update, or cleared by full invalidation. queuedChangeLimit caps the unique URIs; repeated entries are still processed without accumulating duplicate keys. Detached requests can retain their strings while waiting. Close requests cancellation and resident cleanup rather than certifying all work has terminated.
func (s *NativePluginSource) InvalidateResidentPrograms(changedURIs ...string) {
  if s == nil {
    return
  }
  s.residentMu.Lock()
  residents := make([]*residentSidecar, 0, len(s.residents))
  for _, sc := range s.residents {
    residents = append(residents, sc)
  }
  s.residentMu.Unlock()
  for _, sc := range residents {
    if len(changedURIs) > 0 {
      sc.queueChanges(changedURIs, nil)
    } else {
      sc.pendingMu.Lock()
      sc.queueInvalidation()
      sc.pendingMu.Unlock()
    }
  }
}

// InvalidateResidentProgramsForWatchedChanges distinguishes declared external
// inputs from ordinary watched files so the sidecar can retain its Program for
// data-only changes while still rebuilding fresh ProjectRule state.
//
// @evidence contracts/common.md#principled-implementation Nil ownership for each external URI preserves the legacy all-transport invalidation meaning.
// @evidence contracts/common.md#clear-and-simple-design The owner-aware operation implements routing for both legacy and scoped entries.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Missing owner information is treated conservatively rather than guessed from a filename.
// @evidence contracts/common.md#meaningful-documentation Native prose explains external versus Program input meaning, following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation The delegated operation keeps protocol URIs separate from daemon-native path resolution.
// @evidence contracts/performance.md#efficient-algorithms A nil map already broadcasts every external URI, so the wrapper allocates nothing before delegating routing and queue work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The delegated operation owns warm Program validity.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Resident queues belong to the delegated operation.
func (s *NativePluginSource) InvalidateResidentProgramsForWatchedChanges(
  changedURIs []string,
  externalURIs []string,
) {
  s.InvalidateResidentProgramsForOwnedWatchedChanges(changedURIs, externalURIs, nil)
}

// InvalidateResidentProgramsForOwnedWatchedChanges sends data-only external
// changes to existing transports selected by the supplied owner map; missing or
// nil owners select all, and an empty owner list selects none. Recognized source
// and JSON extensions override narrower ownership and reach every resident.
// Selection does not certify physical snapshot ownership or successful updates;
// each daemon decides how the queued change affects its own Program.
//
// @evidence contracts/common.md#principled-implementation Supplied owner keys scope external data notifications; missing/nil keys select all and empty lists select none. Source/JSON extension heuristics broaden routing across all residents rather than certifying actual compiler membership or snapshot ownership.
// @evidence contracts/common.md#clear-and-simple-design Each resident stages its own external names. Ordinary names are filtered once for the whole snapshot.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Conservative extension-based routing does not use expected producer answers. It is a notification policy, not an independently complete measurement of every compiler input kind.
// @evidence contracts/common.md#meaningful-documentation Native prose explains why Program inputs override narrower external ownership, following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation file URI parsing and native extension APIs classify inputs while the daemon resolves filesystem identity; no blind OS-based path folding is used.
// @evidence contracts/performance.md#efficient-algorithms Each distinct name in a routing window visits its listed owners or broadcasts to the resident snapshot. The proxy supplies external names in change order. Unordered overlap can require another external scan per window of candidate ordinary names.
// @evidence contracts/performance.md#reuse-equivalent-work Unselected external notifications leave unrelated queues untouched; selected lists are transmitted with a later read. Native freshness still depends on complete caller notifications and daemon processing, not merely on owner-map membership or equal URI strings.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each resident stages at most half the queue limit in external names. Shared sets hold at most two queue lengths of ordinary candidates and one queue of recently routed names. Names reference caller strings of variable size. Detached pending requests can still retain their names.
func (s *NativePluginSource) InvalidateResidentProgramsForOwnedWatchedChanges(
  changedURIs []string,
  externalURIs []string,
  externalOwners map[string][]string,
) {
  if s == nil {
    return
  }
  if len(externalURIs) == 0 {
    // The direct operation treats an empty argument list as a full reload.
    if len(changedURIs) != 0 {
      s.InvalidateResidentPrograms(changedURIs...)
    }
    return
  }
  type batch struct {
    sc       *residentSidecar
    external []string
    seen     map[string]struct{}
    overflow bool
  }
  s.residentMu.Lock()
  residents := make(map[string]*batch, len(s.residents))
  for key, sc := range s.residents {
    residents[key] = &batch{sc: sc}
  }
  s.residentMu.Unlock()
  remaining := len(residents)
  if remaining == 0 {
    return
  }
  add := func(b *batch, uri string) {
    if b == nil || b.overflow {
      return
    }
    if _, duplicate := b.seen[uri]; duplicate {
      return
    }
    // Each external name also occupies a slot in the changed list.
    if len(b.external) == queuedChangeLimit/2 {
      b.overflow = true
      b.external, b.seen = nil, nil
      remaining--
      return
    }
    if b.seen == nil {
      b.seen = make(map[string]struct{})
    }
    b.seen[uri] = struct{}{}
    b.external = append(b.external, uri)
  }
  var byOwner map[string]*batch
  routed := make(map[string]struct{})
  for _, uri := range externalURIs {
    if remaining == 0 {
      break
    }
    if _, duplicate := routed[uri]; duplicate {
      continue
    }
    // Ownership is fixed for the batch. Skip repeated parsing and owner walks
    // within a window. Each recipient still deduplicates across windows.
    if len(routed) == queuedChangeLimit {
      clear(routed)
    }
    routed[uri] = struct{}{}
    owners, scoped := externalOwners[uri]
    if !scoped || owners == nil || watchedURIHasProgramInputExtension(uri) {
      for _, b := range residents {
        add(b, uri)
      }
      continue
    }
    if byOwner == nil && len(owners) != 0 {
      byOwner = make(map[string]*batch)
      for _, plugin := range s.plugins {
        key := pluginKey(plugin, s.projectContextJSON)
        if b := residents[key]; b != nil {
          byOwner[key] = b
        }
      }
    }
    for _, owner := range owners {
      add(byOwner[owner], uri)
      if remaining == 0 {
        break
      }
    }
  }
  var ordinary []string
  if remaining != 0 {
    ordinary = ordinaryResidentChanges(changedURIs, externalURIs)
  }
  for _, b := range residents {
    if b.overflow || len(ordinary)+2*len(b.external) > queuedChangeLimit {
      b.sc.pendingMu.Lock()
      b.sc.queueInvalidation()
      b.sc.pendingMu.Unlock()
    } else if len(ordinary)+len(b.external) != 0 {
      b.sc.queueChanges(ordinary, b.external)
    }
  }
}

// ordinaryResidentChanges keeps first occurrences outside the external list.
// More than a queue of confirmed names suffices to invalidate every resident.
func ordinaryResidentChanges(changed, external []string) []string {
  seen := make(map[string]struct{})
  var ordinary []string
  // Other callers can reorder or repeat an external name in changed. Filter
  // those candidates in bounded windows without indexing the external batch.
  filter := func() {
    if len(ordinary) == 0 {
      return
    }
    for _, uri := range external {
      delete(seen, uri)
    }
    kept := ordinary[:0]
    for _, uri := range ordinary {
      if _, ok := seen[uri]; ok {
        kept = append(kept, uri)
      }
    }
    ordinary = kept
  }
  next := 0
  for _, uri := range changed {
    // The proxy supplies external as an ordered subsequence of changed.
    if next < len(external) && uri == external[next] {
      next++
      continue
    }
    if _, duplicate := seen[uri]; duplicate {
      continue
    }
    seen[uri] = struct{}{}
    ordinary = append(ordinary, uri)
    if len(ordinary) == 2*queuedChangeLimit {
      filter()
      if len(ordinary) > queuedChangeLimit {
        return ordinary
      }
    }
  }
  filter()
  return ordinary
}

// queuedChangeLimit is the most URIs a sidecar keeps for its next request.
const queuedChangeLimit = 1024

// queueChanges records ordinary URIs first and external URIs in both lists.
// It preserves first-seen order without blocking on an executing
// rule. A queued full invalidation supersedes incremental notifications; actual
// disk capture and reload success belong to the daemon handling that request.
// More URIs than queuedChangeLimit become a full invalidation, so an editor that
// asks nothing for long does not gather them without end (samchon/ttsc#2877).
func (sc *residentSidecar) queueChanges(ordinary, external []string) {
  sc.pendingMu.Lock()
  defer sc.pendingMu.Unlock()
  if sc.invalidate {
    return
  }
  if sc.changedSet == nil {
    sc.changedSet = make(map[string]struct{}, min(queuedChangeLimit, len(sc.changed)+len(ordinary)+len(external)))
    for _, uri := range sc.changed {
      sc.changedSet[uri] = struct{}{}
    }
  }
  if len(external) != 0 && sc.externalSet == nil {
    sc.externalSet = make(map[string]struct{}, min(queuedChangeLimit, len(sc.external)+len(external)))
    for _, uri := range sc.external {
      sc.externalSet[uri] = struct{}{}
    }
  }
  add := func(uri string, names *[]string, seen map[string]struct{}) bool {
    if _, exists := seen[uri]; exists {
      return true
    }
    if len(sc.changed)+len(sc.external) >= queuedChangeLimit {
      sc.queueInvalidation()
      return false
    }
    seen[uri] = struct{}{}
    *names = append(*names, uri)
    return true
  }
  for _, uri := range ordinary {
    if !add(uri, &sc.changed, sc.changedSet) {
      return
    }
  }
  for _, uri := range external {
    if !add(uri, &sc.changed, sc.changedSet) || !add(uri, &sc.external, sc.externalSet) {
      return
    }
  }
}

// queueInvalidation makes the next request reload everything, for which no name
// is needed. The caller holds sc.pendingMu.
func (sc *residentSidecar) queueInvalidation() {
  sc.invalidate = true
  sc.changed, sc.external = nil, nil
  sc.changedSet, sc.externalSet = nil, nil
}

// shutdownResidents revokes starts and requests cancellation before attempting
// each detached resident's cleanup. Closing protocol pipes does not certify
// completion of one-shot work, refresh tasks or descendant processes.
func (s *NativePluginSource) shutdownResidents() {
  if s == nil {
    return
  }
  s.residentMu.Lock()
  s.closed = true
  if s.cancelProcesses != nil {
    s.cancelProcesses()
  }
  residents := s.residents
  s.residents = map[string]*residentSidecar{}
  s.residentMu.Unlock()
  s.hintsRefresh.close()
  s.projectInputsRefresh.close()
  for _, sc := range residents {
    sc.takeTurn(context.Background())
    sc.kill()
    sc.giveTurn()
  }
}

// serveRequestFromArgs rebuilds a serve request from the same `--flag=value`
// argv the spawn-per-verb path passes, so the two transports share one call
// shape at the source's verb methods.
func serveRequestFromArgs(verb string, args []string) serveClientRequest {
  req := serveClientRequest{Verb: verb}
  for _, arg := range args {
    switch {
    case strings.HasPrefix(arg, "--uri="):
      req.URI = strings.TrimPrefix(arg, "--uri=")
    case strings.HasPrefix(arg, "--range-json="):
      req.RangeJSON = strings.TrimPrefix(arg, "--range-json=")
    case strings.HasPrefix(arg, "--context-json="):
      req.ContextJSON = strings.TrimPrefix(arg, "--context-json=")
    }
  }
  return req
}

// residentStderr forwards a resident child's stderr to the source log line by
// line, so it interleaves cleanly with the source's own logging.
type residentStderr struct {
  s     *NativePluginSource
  label string
}

func (w residentStderr) Write(p []byte) (int, error) {
  for _, line := range strings.Split(strings.TrimRight(string(p), "\n"), "\n") {
    if strings.TrimSpace(line) == "" {
      continue
    }
    w.s.log("%s (resident): %s", w.label, line)
  }
  return len(p), nil
}
