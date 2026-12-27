package lspserver

import (
  "bytes"
  "context"
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "net/url"
  "os"
  "path/filepath"
  "sort"
  "strings"
  "sync"
  "sync/atomic"
  "time"
  "unicode/utf16"
  "unicode/utf8"
)

// ErrCommandNotHandled is returned by PluginSource.ExecuteCommand for commands
// ttsc does not own. The proxy asks PluginSource only for ids it advertised in
// CommandIDs; if that call still returns ErrCommandNotHandled, the advertised
// command is treated as a local command failure rather than a late upstream
// fallback.
var ErrCommandNotHandled = errors.New("lsp: command not handled by ttsc")

// ErrLSPPluginSelectionChanged ends the current native host after a watched
// config dependency changes which source plugins the JavaScript launcher must
// rebuild. A fresh editor-managed process reruns descriptor discovery before it
// creates the next LSP stream.
var ErrLSPPluginSelectionChanged = errors.New(
  "ttscserver: plugin selection input changed; restart required",
)

const (
  methodPublishDiagnostics     = "textDocument/publishDiagnostics"
  methodInitialize             = "initialize"
  methodDidOpen                = "textDocument/didOpen"
  methodDidChange              = "textDocument/didChange"
  methodDidSave                = "textDocument/didSave"
  methodDidClose               = "textDocument/didClose"
  methodCodeAction             = "textDocument/codeAction"
  methodExecuteCommand         = "workspace/executeCommand"
  methodCancelRequest          = "$/cancelRequest"
  methodFormatting             = "textDocument/formatting"
  methodCompletion             = "textDocument/completion"
  methodCompletionResolve      = "completionItem/resolve"
  methodInitialized            = "initialized"
  methodExit                   = "exit"
  methodShutdown               = "shutdown"
  methodPluginSelectionChanged = "ttsc/pluginSelectionChanged"

  // methodDidChangeWatchedFiles is the only notification an editor sends for a
  // file it does not have open: a tsconfig edit, a generated file, a branch
  // switch. The repository's own VS Code client registers a watcher for
  // `**/{tsconfig,jsconfig}*.json`, which its documentSelector excludes, so
  // those edits can reach ttsc through no other notification.
  methodDidChangeWatchedFiles = "workspace/didChangeWatchedFiles"
  // methodDidChangeConfiguration is the editor's own settings changing. The
  // proxy forwards it untouched and reads it only as a signal that a plugin's
  // completion corpus may have gone stale, since a rule can be enabled there.
  methodDidChangeConfiguration = "workspace/didChangeConfiguration"
  // methodLogMessage carries server-side notices to the editor's output
  // channel. The proxy uses it for state the user has to act on and no other
  // LSP message can express.
  methodLogMessage = "window/logMessage"
)

// lspMessageTypeInfo is the LSP MessageType for an informational log message.
const lspMessageTypeInfo = 3

// formatDocumentCommand is the ttsc-owned workspace command that the lint
// sidecar advertises for whole-document formatting. The textDocument/formatting
// handler routes the cached editor buffer through this command so formatOnSave
// formats the live (possibly dirty) buffer rather than the on-disk file.
const formatDocumentCommand = "ttsc.format.document"

// utf8BOM is the UTF-8 byte-order mark (U+FEFF, bytes EF BB BF). It is stripped
// from both the on-disk bytes and the editor buffer before a clean/dirty
// comparison so a BOM present on only one side does not read as an edit.
const utf8BOM = "\uFEFF"

// ProxyOptions wires the byte-level proxy together. ttscserver creates
// the upstream pipes around `tsgo --lsp --stdio` and hands the proxy
// editor stdio plus those pipe ends.
//
// Run owns one source session and invokes Close once for an io.Closer source on
// cancellation or completion. This does not certify that custom Close joins its
// work. Transport owners must close blocked streams on cancellation.
//
// @evidence contracts/common.md#principled-implementation Separate editor and upstream streams model both directions; optional source/provider values and advertisement policy preserve contribution ownership.
// @evidence contracts/common.md#clear-and-simple-design One options value injects dependencies without global transport or provider mutation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Command prefixing is explicit host registry policy and supported provider injection replaces no foreign methods.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs document source lifetime, transport cancellation and optional capability policy with member spacing under the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation io streams abstract native transport; OS-dependent stream closability remains the transport owner's explicit responsibility.
// @evidenceExclude contracts/performance.md#efficient-algorithms Options choose no processing algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Source and proxy operations own computation sharing.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This dependency value executes no acquisition or release; Run and transport/source owners perform cleanup under their own lifetime contracts.
type ProxyOptions struct {
  // EditorIn supplies client frames; its owner must unblock native reads when
  // cancellation requires the editor pump to return.
  EditorIn io.Reader

  // EditorOut receives serialized client-bound frames.
  EditorOut io.Writer

  // UpstreamIn receives frames consumed by the upstream LSP process.
  UpstreamIn io.Writer

  // UpstreamOut supplies frames produced by the upstream LSP process.
  UpstreamOut io.Reader

  // Source provides plugin contributions; nil selects NullPluginSource.
  Source PluginSource

  // SuppressExecuteCommandProvider keeps ttsc command ids out of the
  // initialize response for clients that register wrapper commands themselves.
  SuppressExecuteCommandProvider bool

  // SuppressedExecuteCommandIDs filters specific ttsc command ids out of the
  // initialize response while leaving other PluginSource command ids advertised.
  SuppressedExecuteCommandIDs []string

  // ExecuteCommandIDPrefix is prepended to advertised command ids. Hosts that
  // run multiple proxy instances in one global command registry use this to
  // avoid collisions; incoming prefixed ids are mapped back before dispatch.
  ExecuteCommandIDPrefix string
}

// Proxy bridges the editor and an upstream tsgo LSP process, intercepting
// the message types ttsc cares about (publishDiagnostics merge, code
// action augmentation, executeCommand for ttsc-owned commands).
//
// One instance serves one session. Tracked editor requests have response and
// cancellation cleanup; proxy-originated client callbacks have separate response
// and send-failure cleanup. A peer that never responds may leave an entry for
// the session. Closing a document discards its text and diagnostic request.
// Pending edits observe changes only from registration to reply or cancellation.
// Closing a document revokes even an action that had no buffer at registration.
// A save or watched file change retires edits that rely on its disk text,
// even through another spelling of its file URI. A formatter that received
// the live buffer still answers for that buffer (#3376, #3473).
// A disk reply waits for the full batch if a save needs comparison.
// An intervening change ends the previous save's protection against duplicate
// notifications, even if a later write restores its text and timestamp.
//
// @evidence contracts/common.md#principled-implementation Pending IDs distinguish strings from numbers. Both diagnostic issuers use one session sequence so retirement revokes even a first unpublished answer across reopen. Disk replies check observations after all changes in a batch, including a command's targets first named in its result. Live formatting depends on the buffer alone.
// @evidence contracts/common.md#clear-and-simple-design Locks separate frame serialization, request correlation, diagnostic state and watcher reconciliation; helpers own method-specific wire handling.
// @evidence contracts/common.md#prohibited-implementation-shortcuts UTF-16 negotiation aligns the compiler and plugin protocols at initialization rather than applying compensating position patches per response.
// @evidence contracts/common.md#meaningful-documentation Native prose states session scope and historical-state retention; field paragraphs identify lock ownership under the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Native disk and URI boundaries use shared decoding/path APIs, while protocol positions and CRLF framing do not depend on native text conventions.
// @evidenceExclude contracts/performance.md#efficient-algorithms Run and method handlers choose processing algorithms; this type represents protected state.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Query and refresh owners establish sharing validity rather than the state declaration.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Run and handlers own cleanup. Diagnostic generations cover open documents and pending answers. Edit observers belong to live requests. A peer that never replies or cancels can retain an observer.
type Proxy struct {
  sourceCloseOnce                sync.Once
  editorIn                       io.Reader
  editorOut                      io.Writer
  upstreamIn                     io.Writer
  upstreamOut                    io.Reader
  source                         PluginSource
  suppressExecuteCommandProvider bool
  suppressedExecuteCommandIDs    map[string]struct{}
  executeCommandIDPrefix         string

  writeMu         sync.Mutex // serializes WriteFrame calls to editorOut
  upstreamWriteMu sync.Mutex // serializes writes to upstreamIn
  asyncErrCh      chan error

  // selectionTick asks for a check of the polled selection inputs. Without one a
  // session checks every second.
  selectionTick <-chan time.Time

  // Polling and editor notifications may both find a stale selection. Every
  // shutdown path waits for the result of the same editor write.
  pluginSelectionChangeOnce sync.Once
  pluginSelectionChangeErr  error

  // editorExit records that the editor sent the LSP `exit` notification.
  // RunLSPServer reads it to decide whether a failed upstream process is a
  // fault to report or the expected end of an editor-requested shutdown; see
  // editorRequestedExit.
  editorExit atomic.Bool

  // editorShutdown records that the editor sent the LSP `shutdown` request,
  // which decides the status an `exit` ends the session with; see
  // editorRequestedShutdown.
  editorShutdown atomic.Bool

  pendingMu      sync.Mutex
  pendingActions map[string]pendingCodeActionRequest

  // pendingCompletions holds the plugin items computed for a forwarded
  // completion request, keyed by request id, until upstream answers it.
  pendingCompletions map[string]pendingCompletionRequest

  // pendingLocal holds the requests the proxy answers itself, keyed by request
  // id, until one side writes the reply.
  pendingLocal          map[string]*localRequest
  pendingClientRequests map[string]func(Envelope)
  pendingInitialize     map[string]struct{}
  clientRequestSequence atomic.Uint64

  capabilityMu               sync.Mutex
  upstreamCodeActionProvider bool

  // initializeAnswered records that the editor has received the augmented
  // capabilities, which is what makes a later trigger character "late".
  initializeAnswered bool

  // advertisedCompletionTriggers is the trigger set the editor was told about:
  // tsgo's own characters plus whatever the corpus contributed at that moment.
  // A refresh that produces a trigger outside this set cannot reach the editor
  // without a restart, so the proxy says so once per character.
  advertisedCompletionTriggers map[string]struct{}

  reportedCompletionTriggers map[string]struct{}
  projectInputWatchDynamic   bool
  projectInputWatchRelative  bool

  // diagnosticsMu guards the diagnostics and document state below, and is
  // never held across a frame write. A writer that decides a frame from this
  // state holds writeMu across the decision and the write, which keeps frames
  // in the order their decisions were made, and releases diagnosticsMu before
  // the write blocks on an editor that is not reading yet: the editor pump
  // takes diagnosticsMu for every document notification before it forwards
  // the notification upstream, and must never wait on a publication.
  diagnosticsMu sync.Mutex

  upstreamDiagnostics   map[string]cachedDiagnostics
  pluginDiagnostics     map[string]cachedDiagnostics
  projectDiagnostics    cachedDiagnostics
  projectDiagnosticsURI string
  // upstreamSpellings holds the address the editor knows each configuration by
  // that upstream names in another way. See shownURILocked.
  upstreamSpellings           map[string]string
  projectDiagnosticGeneration uint64
  diagnosticSequence          uint64
  diagnosticGeneration        map[string]uint64
  documentGeneration          map[string]map[*editObservation]bool
  dirtyDocuments              map[string]string // editor URI to disk key
  dirtyEditKeys               map[string]int    // dirty buffers per disk key
  dirtyVersions               map[string]*int

  // The editor pump can drop diagnosticsMu to compare a saved file. Only a
  // disk reply arriving in that interval needs a channel to await the batch.
  comparingSaves bool
  editsWaiting   chan struct{}

  // documentText caches the live editor buffer per uri so the
  // textDocument/formatting handler can format the in-memory text instead
  // of the on-disk file. didOpen / full-sync didChange seed it with the full
  // text, and incremental (ranged) didChange replaces only the lines an edit
  // touches, so it tracks the live buffer (see cacheDidChangeText).
  // didClose evicts the entry; a ranged change with no cached base, or a
  // position the proxy cannot map, also drops the entry so the formatting
  // handler falls back to a disk read. Guarded by diagnosticsMu like the
  // other per-uri document state.
  documentText map[string]*documentLines

  // openDocuments holds the documents the editor has open, and openedDocuments
  // counts how many it opened. pluginState counts the changes that can move the
  // findings of every document, following is the request that brings one of them
  // up to date, and savesInProgress counts the saved documents still waiting
  // for their own answer. See followOpenDocuments.
  openDocuments   map[string]*openDocument
  openedDocuments uint64
  pluginState     uint64
  following       followingAnswer
  savesInProgress int

  openDocumentsRefresh coalescingRefresh

  // decodeParams reads the params of a document notification; nil is
  // json.Unmarshal.
  decodeParams func([]byte, any) error

  // savedDocuments holds the last save by disk key until a different disk event
  // or a close. Only the editor pump reads and writes these records.
  savedDocuments map[string]savedDocument

  // starting is true from `initialized` until the editor says something that
  // can follow a change. See statesStartConfiguration.
  starting bool

  projectRefreshMu                   sync.Mutex
  projectRefreshTimer                *time.Timer
  projectDiagnosticsRefresh          coalescingRefresh
  pendingProjectDiagnosticGeneration uint64
  projectDiagnosticRefreshPending    bool
  pendingProjectDiagnosticAllOwners  bool
  pendingProjectDiagnosticOwners     map[string]struct{}

  projectInputWatchMu                     sync.Mutex
  projectInputWatchReady                  bool
  projectInputWatchDesired                projectInputWatchRegistration
  projectInputWatchActive                 projectInputWatchRegistration
  projectInputWatchStaleIDs               []string
  projectInputWatchPending                bool
  projectInputWatchFailedSignature        string
  projectInputWatchUnregisterRetryBlocked bool
  projectInputWatchWarningSent            bool
  projectInputWatchRegistrationSequence   uint64
}

type pendingCodeActionRequest struct {
  uri        string
  rng        LSPRange
  ctx        LSPCodeActionContext
  generation *editObservation
}

type pendingExecuteCommandRequest struct {
  args       []json.RawMessage
  values     map[string]struct{}
  generation *editObservation
}

// An editObservation belongs to a single request. An action or formatter
// names its URI up front. A command can first name a target in its answer,
// so it watches all documents (the empty key) and remembers which changed
// while it ran. No command needs a copy of earlier editor history (#3352).
type editObservation struct {
  uri      string
  key      string
  buffered bool
  changed  map[string]bool
}

type cachedDiagnostics struct {
  version     *int
  diagnostics []json.RawMessage
}

type completionHintObserverSource interface {
  SetCompletionHintsObserver(func())
}

type projectInputObserverSource interface {
  SetProjectInputsObserver(func())
}

// NewProxy returns a Proxy ready to Run. A nil source selects NullPluginSource.
// The instance serves one session and takes its source's Close responsibility.
// Optional observer setters are invoked during construction; an embedding that
// never runs the proxy must arrange their removal and source closure itself.
//
// @evidence contracts/common.md#principled-implementation Initialized maps represent empty correlation and diagnostic state; optional observers connect later source publications to the same proxy session.
// @evidence contracts/common.md#clear-and-simple-design Constructor dependency capture leaves transport startup to Run and native execution to the source.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nil source is the explicit no-plugin state; optional interfaces preserve older source capabilities without replacing methods.
// @evidence contracts/common.md#meaningful-documentation Native prose documents nil default, one-session use and source closure ownership, following the documentation skill.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Construction captures injected streams and protocol policy without opening native paths or processes.
// @evidence contracts/performance.md#efficient-algorithms Suppressed command IDs are scanned and hashed once, including their string bytes, into a caller-independent set; empty maps and one buffered error channel add fixed setup. Optional observer setters are synchronous delegated calls whose custom-source cost is not bounded here.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Construction captures dependencies; serving operations coordinate source and refresh reuse.
// @evidence contracts/performance.md#bound-retention-and-release-resources Source-held observers can retain the proxy even after the embedding drops its reference. Run teardown removes those registrations and attempts source closure once, ignoring its error; previously copied callbacks and their spawned tasks are not joined by removal. Constructing without Run leaves removal and closure with the embedding. Suppressed string bytes and later session populations have no constructor-imposed budget.
func NewProxy(opts ProxyOptions) *Proxy {
  source := opts.Source
  if source == nil {
    source = NullPluginSource{}
  }
  proxy := &Proxy{
    editorIn:                       opts.EditorIn,
    editorOut:                      opts.EditorOut,
    upstreamIn:                     opts.UpstreamIn,
    upstreamOut:                    opts.UpstreamOut,
    source:                         source,
    suppressExecuteCommandProvider: opts.SuppressExecuteCommandProvider,
    suppressedExecuteCommandIDs:    commandIDSet(opts.SuppressedExecuteCommandIDs),
    executeCommandIDPrefix:         opts.ExecuteCommandIDPrefix,
    asyncErrCh:                     make(chan error, 1),
    pendingActions:                 make(map[string]pendingCodeActionRequest),
    pendingLocal:                   make(map[string]*localRequest),
    pendingClientRequests:          make(map[string]func(Envelope)),
    pendingInitialize:              make(map[string]struct{}),
    upstreamCodeActionProvider:     true,
    upstreamDiagnostics:            make(map[string]cachedDiagnostics),
    upstreamSpellings:              make(map[string]string),
    pluginDiagnostics:              make(map[string]cachedDiagnostics),
    diagnosticGeneration:           make(map[string]uint64),
    documentGeneration:             make(map[string]map[*editObservation]bool),
    dirtyDocuments:                 make(map[string]string),
    dirtyEditKeys:                  make(map[string]int),
    dirtyVersions:                  make(map[string]*int),
    documentText:                   make(map[string]*documentLines),
  }
  // Optional-interface assertion for the same reason pluginCompletionHints uses
  // one: a source that publishes no corpus, NullPluginSource included, simply
  // never reports one changing.
  if observed, ok := source.(completionHintObserverSource); ok {
    observed.SetCompletionHintsObserver(proxy.completionHintsRefreshed)
  }
  if observed, ok := source.(projectInputObserverSource); ok {
    observed.SetProjectInputsObserver(func() {
      go proxy.projectInputsRefreshed()
    })
  }
  if overlays, ok := source.(documentOverlaySource); ok {
    overlays.SetDocumentOverlayProvider(proxy.documentOverlays)
  }
  return proxy
}

// documentOverlaySource is the resident daemon's dirty-buffer input.
type documentOverlaySource interface {
  SetDocumentOverlayProvider(func() []DocumentOverlay)
}

// documentOverlays lists buffers the editor has not saved. The daemon lints
// those texts from an overlay and does not write them to disk.
func (p *Proxy) documentOverlays() []DocumentOverlay {
  if p == nil {
    return nil
  }
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  if len(p.dirtyDocuments) == 0 || len(p.documentText) == 0 {
    return nil
  }
  overlays := make([]DocumentOverlay, 0, len(p.dirtyDocuments))
  for uri := range p.dirtyDocuments {
    text, ok := p.documentText[uri]
    if !ok {
      continue
    }
    overlays = append(overlays, DocumentOverlay{URI: uri, Text: text.String()})
  }
  return overlays
}

// Run waits for the two pump results, except that upstream completion after
// an editor exit notification can end the session while the editor pump is
// still blocked. ErrFrameClosed, context.Canceled and os.ErrClosed are omitted
// from the returned first error. Context cancellation requests source shutdown;
// interrupting blocked injected streams remains their owner's responsibility.
// Sessions with byte paths or Go workspace inputs periodically recheck their
// native evidence after initialization without depending on editor events.
//
// Once the editor has sent `exit` and the upstream has ended, Run returns
// without waiting for the editor's stream to close: `exit` ends the session,
// so the return does not require closing an injected editor stream to interrupt
// its read. This exception is not a join of that remaining pump.
//
// @evidence contracts/common.md#principled-implementation Two pumps dispatch complete frames; generation guards reject stale contributions and initialized position negotiation fixes UTF-16 before live buffer conversions.
// @evidence contracts/common.md#clear-and-simple-design Method helpers separate correlation, local contributions and passthrough; one source-close boundary coordinates cancellation and completion.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Local answers require actual command/capability ownership; malformed unsupported payloads pass through rather than being repaired into expected responses. Older optional sources use explicit interface capability checks.
// @evidence contracts/common.md#meaningful-documentation Native paragraphs explain stream termination and the editor-exit exception, following the documentation skill.
// @evidence contracts/portability.md#os-neutral-implementation Native disk reads and physical input matching stay behind path helpers; negotiated UTF-16 and protocol URI spelling remain distinct from native bytes and path case capability.
// @evidence contracts/performance.md#efficient-algorithms Each pump frames and parses an envelope before routing; handlers also decode method payloads and can marshal rewritten responses. A timer exists for selections with POSIX byte paths, workspace or compiler metadata, and for plugins with a binary file. Each initialized tick checks the plugin binaries, the compiler files, the byte-path files and directory groups, including source listings, and rotates through up to 512 workspace metadata entries, stopping at the first mismatch. Text scans, producer calls, native input probes and registration reconciliation retain their input-dependent costs.
// @evidence contracts/performance.md#reuse-equivalent-work Each watcher batch checks a saved file at most once across equivalent URIs. Pending edits and diagnostic refresh share that answer. Dirty buffers and observers keep their disk key until retirement. Disk replies arriving during comparison share one channel until the batch finishes checking edits. A conflicting event retires the save before another batch. The session retains live text, producer corpora and diagnostic publications under their document and producer guards. Actual cache validity and native execution remain with their owners.
// @evidence contracts/performance.md#bound-retention-and-release-resources Single-document requests hold one observer each. Each live command holds its argument strings and a set of distinct URIs changed during its execution. Changes visit only active commands. Completion or cancellation releases the observation even when a cancelled source keeps working. Session correlation, text and diagnostics have no general byte budget. Teardown stops timer and scheduler admission and requests source closure once. Running callbacks, copied observers and local tasks are not joined. Injected streams may block indefinitely. The editor-exit exception can return before its pump completes. Closure errors are ignored.
func (p *Proxy) Run(ctx context.Context) error {
  stopSourceCancellation := context.AfterFunc(ctx, p.shutdownResidentPlugins)
  defer stopSourceCancellation()
  defer p.stopProjectDiagnosticRefresh()
  defer p.shutdownResidentPlugins()
  defer p.openDocumentsRefresh.close()
  editorDone := make(chan error, 1)
  upstreamDone := make(chan error, 1)
  go func() { editorDone <- p.pumpEditorToUpstream(ctx) }()
  go func() { upstreamDone <- p.pumpUpstreamToEditor(ctx) }()

  polledSelectionTick := p.selectionTick
  var polledSelectionCurrent func() bool
  if source, ok := p.source.(interface{ polledPluginSelectionCheck() func() bool }); ok {
    polledSelectionCurrent = source.polledPluginSelectionCheck()
    if polledSelectionCurrent != nil && polledSelectionTick == nil {
      ticker := time.NewTicker(time.Second)
      defer ticker.Stop()
      polledSelectionTick = ticker.C
    }
  }
  var first error
  editorPending, upstreamPending := true, true
  for editorPending || upstreamPending {
    var err error
    select {
    case err = <-editorDone:
      editorPending = false
    case err = <-upstreamDone:
      upstreamPending = false
    case err = <-p.asyncErrCh:
    case <-polledSelectionTick:
      p.projectInputWatchMu.Lock()
      ready := p.projectInputWatchReady
      p.projectInputWatchMu.Unlock()
      if first == nil && ready && ctx.Err() == nil && !polledSelectionCurrent() {
        err = p.writePluginSelectionChanged()
        if err == nil {
          err = ErrLSPPluginSelectionChanged
        }
      }
    }
    // RunLSPServer closes the editor input itself when the session ends, and a
    // read that closing ends reports os.ErrClosed: ttsc's own teardown, not a
    // fault of the session.
    if first == nil && err != nil && !errors.Is(err, ErrFrameClosed) && !errors.Is(err, context.Canceled) && !errors.Is(err, os.ErrClosed) {
      first = err
      p.closeAfterPumpError()
    }
    if !upstreamPending && p.editorRequestedExit() {
      break
    }
  }
  return first
}

// closeAfterPumpError unblocks the opposite pump after one side reports a hard
// transport error. In production RunLSPServer passes closeable pipe ends, and
// tests may pass plain readers/writers where the assertions close streams
// themselves.
func (p *Proxy) closeAfterPumpError() {
  closeIfCloser(p.editorIn)
  closeIfCloser(p.upstreamOut)
  closeIfCloser(p.upstreamIn)
}

// pumpEditorToUpstream reads frames from the editor, decides whether to
// forward verbatim or handle locally (executeCommand for ttsc commands,
// codeAction request bookkeeping), and writes the chosen frame. When the
// editor closes its end (ErrFrameClosed) the pump closes the upstream
// writer so tsgo's server-side Read returns EOF and its Run loop drains;
// without that nudge tsgo would wait forever for more input.
func (p *Proxy) pumpEditorToUpstream(_ context.Context) error {
  fr := NewFrameReader(p.editorIn)
  for {
    _, body, err := fr.Read()
    if err != nil {
      if errors.Is(err, ErrFrameClosed) {
        p.closeUpstreamInput()
      }
      return err
    }
    env, parseErr := ParseEnvelope(body)
    if parseErr != nil {
      if forwardErr := p.writeUpstreamFrame(body); forwardErr != nil {
        return forwardErr
      }
      continue
    }
    handled, handleErr := p.handleEditorEnvelope(env, body)
    if handleErr != nil {
      return handleErr
    }
    if handled {
      continue
    }
    if err := p.writeUpstreamFrame(constrainInitializePositionEncoding(env, body)); err != nil {
      return err
    }
    if env.IsNotification() && env.Method == methodInitialized {
      go p.projectInputWatchInitialized()
    }
    // Nothing follows `exit` upstream. Ending its input lets a runner that
    // waits for its stdin to drain before returning, as exec.Cmd.Wait does,
    // finish once tsgo has quit, instead of waiting on this pump.
    if env.IsNotification() && env.Method == methodExit {
      p.closeUpstreamInput()
    }
  }
}

// closeUpstreamInput closes the upstream writer (if it is also an
// io.Closer) so the upstream process reads io.EOF and exits its read loop.
// We type-assert because the public ProxyOptions surface promises only
// io.Writer; RunLSPServer always passes an *io.PipeWriter in practice.
func (p *Proxy) closeUpstreamInput() {
  if closer, ok := p.upstreamIn.(io.Closer); ok {
    _ = closer.Close()
  }
}

// handleEditorEnvelope returns true if the envelope was fully processed
// locally (responded to without forwarding upstream).
func (p *Proxy) handleEditorEnvelope(env Envelope, body []byte) (bool, error) {
  if env.IsResponse() && p.handleClientRequestResponse(env) {
    return true, nil
  }
  startConfiguration := p.statesStartConfiguration(env)
  switch env.Method {
  case methodInitialize:
    if env.IsRequest() {
      p.rememberInitializeRequest(env)
    }
  case methodDidOpen:
    if env.IsNotification() {
      if opened, ok := p.decodeDocumentNotification(env); ok {
        p.cacheDidOpenText(opened)
        p.rememberOpenDocument(opened.TextDocument.URI)
        if err := p.publishPluginDiagnosticsForDidOpen(opened); err != nil {
          return false, err
        }
      }
    }
  case methodDidSave:
    if env.IsNotification() {
      if saved, ok := p.decodeDocumentNotification(env); ok {
        p.followFileOfDocument(saved)
      } else {
        // A save that names no document may be any document.
        p.forgetDiskEdits()
        p.invalidateResidentPluginsForURIs()
        p.movePluginState()
        p.refreshPluginCompletionHints()
        p.followOpenDocuments()
        p.resumePendingProjectDiagnosticRefresh()
      }
    }
  case methodDidChangeConfiguration:
    if env.IsNotification() && !startConfiguration {
      // A rule can be enabled from editor settings, so the corpus may have gone
      // stale. Watched-file changes schedule the same refresh, but from inside
      // invalidateForWatchedFileChanges, which knows whether anything actually
      // changed.
      p.refreshPluginCompletionHints()
      p.refreshProjectInputs()
    }
  case methodDidChange:
    if env.IsNotification() {
      // No resident invalidation for an unsaved text: disk is unchanged, so the
      // warm Program (built from disk) stays valid, and plugin diagnostics and
      // code actions are suppressed while dirty anyway. didSave updates the
      // Program incrementally once the edit reaches disk. No corpus refresh
      // either, for the same reason plus a sharper one: a refresh spawns a
      // sidecar per plugin, and completion is on the live-buffer hot path.
      changed, ok := p.decodeDocumentNotification(env)
      if uri := changed.TextDocument.URI; uri != "" {
        if ok {
          p.cacheDidChangeText(changed)
        } else {
          // The edit is lost, so the cached text is no longer the buffer.
          p.evictDocumentText(uri)
        }
        // The findings on the screen belong to the text before the edit.
        if err := p.markDocumentDirty(uri, changed.TextDocument.Version); err != nil {
          return false, err
        }
        // An editor that reloads a changed file, or undoes every edit, sends an
        // edit and no save.
        if ok && p.documentHasTextOfFile(uri) {
          p.followFileOfDocument(changed)
        }
      }
    }
  case methodDidClose:
    if env.IsNotification() {
      if closed, ok := p.decodeDocumentNotification(env); ok {
        unsaved := p.isDocumentDirty(closed.TextDocument.URI)
        p.evictDocumentText(closed.TextDocument.URI)
        delete(p.savedDocuments, editKey(closed.TextDocument.URI))
        p.clearDocumentDiagnostics(closed.TextDocument.URI)
        if unsaved {
          // Plugins answered about the other documents from the text that the
          // editor just gave up.
          p.movePluginState()
          p.refreshPluginCompletionHints()
          p.followOpenDocuments()
        }
      }
      p.resumePendingProjectDiagnosticRefresh()
    }
  case methodDidChangeWatchedFiles:
    if env.IsNotification() {
      // Refresh before the notification reaches tsgo, so no read that races
      // this frame can still be answered from the pre-change snapshot. The
      // notification itself keeps flowing upstream.
      if err := p.invalidateForWatchedFileChanges(env); err != nil {
        return false, err
      }
    }
  case methodExecuteCommand:
    if env.IsRequest() {
      return p.tryExecuteCommand(env)
    }
  case methodFormatting:
    if env.IsRequest() {
      return p.handleFormattingRequest(env)
    }
  case methodCodeAction:
    if env.IsRequest() {
      return p.handleCodeActionRequest(env)
    }
  case methodCompletion:
    return p.handleCompletionRequest(env)
  case methodCompletionResolve:
    return p.handleCompletionResolveRequest(env)
  case methodShutdown:
    if env.IsRequest() {
      p.editorShutdown.Store(true)
    }
  case methodExit:
    if env.IsNotification() {
      p.editorExit.Store(true)
    }
  case methodCancelRequest:
    // $/cancelRequest names an in-flight id the editor has given up on.
    // The proxy answers a request of its own for that id and drops what it
    // remembers of a forwarded one, then lets the notification continue to
    // upstream.
    p.cancelRequest(env)
  }
  return false, nil
}

// positionEncodingUTF16 is the one LSP PositionEncodingKind ttscserver speaks.
//
// LSP 3.17 negotiates the encoding of `Position.character` per session: the
// client offers `general.positionEncodings`, the server picks one, and every
// position on that session is counted in the winner. tsgo selects `utf-8`
// whenever a client offers it, but ttsc computes positions of its own — the
// incremental buffer cache, plugin completion, and the lint sidecar's
// diagnostic, fix, suggestion and formatting ranges — and every one of those
// counts UTF-16 code units. Because the sidecar protocol
// carries no encoding field, a session negotiated as `utf-8` would put tsgo's
// half of each response on byte columns and ttsc's half on UTF-16 columns.
//
// ttscserver therefore settles the negotiation instead of tracking it, and
// constrains the session to UTF-16 (see constrainInitializePositionEncoding).
// UTF-16 is the LSP default and the encoding every conforming client supports,
// so no client loses a capability; what is given up is tsgo's byte-oriented fast
// path, which costs one line scan per converted position inside tsgo.
const positionEncodingUTF16 = "utf-16"

// constrainInitializePositionEncoding narrows the client's position-encoding
// offer to UTF-16 before the initialize request is forwarded upstream, so the
// encoding tsgo selects — and therefore the one it advertises back through the
// proxy to the client — is the encoding every ttsc-owned conversion counts.
//
// It is deliberately a no-op for any envelope that is not an initialize request,
// and for any offer that names no encoding other than UTF-16: an absent, null,
// empty, or UTF-16-only list already means UTF-16, and rewriting it to say the
// same thing would change bytes on the wire for nothing. Every other offer has
// its list replaced rather than filtered, so no third encoding can be selected
// either.
func constrainInitializePositionEncoding(env Envelope, body []byte) []byte {
  if env.Method != methodInitialize || !env.IsRequest() || len(env.Params) == 0 {
    return body
  }
  params := map[string]json.RawMessage{}
  if json.Unmarshal(env.Params, &params) != nil {
    return body
  }
  capabilities := map[string]json.RawMessage{}
  if raw, ok := params["capabilities"]; !ok || json.Unmarshal(raw, &capabilities) != nil {
    return body
  }
  general := map[string]json.RawMessage{}
  if raw, ok := capabilities["general"]; !ok || json.Unmarshal(raw, &general) != nil {
    return body
  }
  raw, ok := general["positionEncodings"]
  if !ok {
    return body
  }
  var offered []string
  if json.Unmarshal(raw, &offered) != nil {
    return body
  }
  if !offersEncodingOtherThanUTF16(offered) {
    // Absent, null, empty, and UTF-16-only offers all already mean UTF-16.
    return body
  }
  constrained, err := json.Marshal([]string{positionEncodingUTF16})
  if err != nil {
    return body
  }
  // Preserve sibling JSON values in the rebuilt parameter subtrees. Marshaling
  // can change their byte spelling/whitespace and serializes the parsed Envelope;
  // only the earlier pass-through branches preserve the complete original bytes.
  general["positionEncodings"] = constrained
  encodedGeneral, err := json.Marshal(general)
  if err != nil {
    return body
  }
  capabilities["general"] = encodedGeneral
  encodedCapabilities, err := json.Marshal(capabilities)
  if err != nil {
    return body
  }
  params["capabilities"] = encodedCapabilities
  encodedParams, err := json.Marshal(params)
  if err != nil {
    return body
  }
  env.Params = encodedParams
  encoded, err := json.Marshal(env)
  if err != nil {
    return body
  }
  return encoded
}

// offersEncodingOtherThanUTF16 reports whether a client's position-encoding
// offer could select anything but UTF-16. An absent, null, or empty list already
// means the LSP default, so those offers are left exactly as the client wrote
// them rather than rewritten to say the same thing.
func offersEncodingOtherThanUTF16(offered []string) bool {
  for _, encoding := range offered {
    if encoding != positionEncodingUTF16 {
      return true
    }
  }
  return false
}

// editorRequestedExit reports whether the editor sent the LSP `exit`
// notification.
//
// After `exit` the upstream process is required to terminate, and the status it
// terminates with is not ttscserver's to report. tsgo makes that distinction
// load-bearing rather than theoretical: its `exit` handler returns io.EOF, which
// cancels its dispatch loop, and whether its process ends 0 or 1 depends on
// whether that cancellation or the closed stdin reaches its errgroup first. The
// editor sees the same clean quit either way, so ttscserver must not turn one
// side of that race into a failed server.
func (p *Proxy) editorRequestedExit() bool {
  return p.editorExit.Load()
}

// editorRequestedShutdown reports whether the editor sent the LSP `shutdown`
// request. The specification ends the session after `exit` with status 0
// when `shutdown` came first and 1 when it did not.
func (p *Proxy) editorRequestedShutdown() bool {
  return p.editorShutdown.Load()
}

func (p *Proxy) rememberInitializeRequest(env Envelope) {
  key := env.IDKey()
  if key == "" {
    return
  }
  var params struct {
    Capabilities struct {
      Workspace struct {
        DidChangeWatchedFiles struct {
          DynamicRegistration    bool `json:"dynamicRegistration"`
          RelativePatternSupport bool `json:"relativePatternSupport"`
        } `json:"didChangeWatchedFiles"`
      } `json:"workspace"`
    } `json:"capabilities"`
  }
  if json.Unmarshal(env.Params, &params) == nil {
    p.capabilityMu.Lock()
    p.projectInputWatchDynamic =
      params.Capabilities.Workspace.DidChangeWatchedFiles.DynamicRegistration
    p.projectInputWatchRelative =
      params.Capabilities.Workspace.DidChangeWatchedFiles.RelativePatternSupport
    p.capabilityMu.Unlock()
  }
  p.pendingMu.Lock()
  defer p.pendingMu.Unlock()
  p.pendingInitialize[key] = struct{}{}
}

// localRequest is a request upstream does not answer, or no longer: one the
// proxy handles alone, or a code action whose upstream answer the proxy holds
// while it adds the plugins' actions.
type localRequest struct {
  id     json.RawMessage
  cancel context.CancelFunc
  edit   *editObservation
  // held is the upstream answer, nil for a request the proxy handles alone.
  held []byte
}

// beginLocalRequest registers env as a local request. The context ends when the
// editor cancels it, and finish reports whether the caller still owes the reply.
// The caller holds pendingMu.
func (p *Proxy) beginLocalRequest(env Envelope, held []byte, edit *editObservation) (request context.Context, finish func() bool) {
  request, cancel := context.WithCancel(context.Background())
  key := env.IDKey()
  if key == "" {
    return request, func() bool { cancel(); return true }
  }
  local := &localRequest{id: env.ID, cancel: cancel, held: held, edit: edit}
  p.pendingLocal[key] = local
  return request, func() bool {
    cancel()
    p.pendingMu.Lock()
    defer p.pendingMu.Unlock()
    if p.pendingLocal[key] != local {
      return false
    }
    delete(p.pendingLocal, key)
    return true
  }
}

// cancelRequest ends the pending request whose id the editor cancelled. LSP
// requires a reply to a cancelled request too, so a local one is answered here:
// with the upstream answer it holds, or with RequestCancelled
// (samchon/ttsc#2300). The notification still flows to upstream, which answers
// the requests it has. The id is keyed through the shared normalizer so a cancel
// for `1.0` deletes an entry stored under `1` (and vice versa for
// string-vs-numeric encodings).
func (p *Proxy) cancelRequest(env Envelope) {
  var params struct {
    ID json.RawMessage `json:"id"`
  }
  if err := json.Unmarshal(env.Params, &params); err != nil {
    return
  }
  key := idKeyFromRaw(params.ID)
  if key == "" {
    return
  }
  p.pendingMu.Lock()
  local := p.pendingLocal[key]
  action, forwarded := p.pendingActions[key]
  delete(p.pendingLocal, key)
  delete(p.pendingActions, key)
  delete(p.pendingInitialize, key)
  // Completion is cancelled constantly — every keystroke supersedes the last
  // request — so a pending entry that outlived its cancel would leak per
  // character typed.
  delete(p.pendingCompletions, key)
  p.pendingMu.Unlock()
  if forwarded {
    p.releaseEdit(action.generation)
  }
  if local == nil {
    return
  }
  local.cancel()
  p.releaseEdit(local.edit)
  if local.held != nil {
    p.reportAsyncError(p.writeEditorFrame(local.held))
    return
  }
  p.reportAsyncError(p.writeErrorCode(local.id, lspRequestCancelled, "the request was cancelled"))
}

func (p *Proxy) handleCodeActionRequest(env Envelope) (bool, error) {
  pending, ok := p.decodeCodeActionRequest(env)
  if !ok {
    return false, nil
  }
  if p.isDocumentDirty(pending.uri) {
    if !p.shouldForwardCodeActionRequest(pending) {
      return true, p.writeResult(env.ID, []LSPCodeAction{})
    }
    return false, nil
  }
  if !p.shouldForwardCodeActionRequest(pending) {
    pending.generation = p.documentGenerationFor(pending.uri)
    p.pendingMu.Lock()
    request, finish := p.beginLocalRequest(env, nil, pending.generation)
    p.pendingMu.Unlock()
    go func() {
      defer p.releaseEdit(pending.generation)
      if !p.isDocumentCleanAt(pending.generation) {
        if !finish() {
          return
        }
        p.reportAsyncError(p.writeResult(env.ID, []LSPCodeAction{}))
        return
      }
      actions := p.sourceCodeActions(request, pending)
      if !p.isDocumentCleanAt(pending.generation) {
        actions = []LSPCodeAction{}
      }
      if !finish() {
        return
      }
      p.reportAsyncError(p.writeLocalCodeActionsResultIfCurrent(env.ID, actions, pending))
    }()
    return true, nil
  }
  key := env.IDKey()
  if key == "" {
    return false, nil
  }
  pending.generation = p.documentGenerationFor(pending.uri)
  p.pendingMu.Lock()
  defer p.pendingMu.Unlock()
  p.pendingActions[key] = pending
  return false, nil
}

type codeActionPositionWire struct {
  Line      *int `json:"line"`
  Character *int `json:"character"`
}

type codeActionRangeWire struct {
  Start *codeActionPositionWire `json:"start"`
  End   *codeActionPositionWire `json:"end"`
}

// decodeCodeActionRequest extracts the request payload so the matching
// response from upstream can be augmented with ttsc-owned code actions
// for the same range.
func (p *Proxy) decodeCodeActionRequest(env Envelope) (pendingCodeActionRequest, bool) {
  var params struct {
    TextDocument struct {
      URI string `json:"uri"`
    } `json:"textDocument"`
    Range   *codeActionRangeWire `json:"range"`
    Context LSPCodeActionContext `json:"context"`
  }
  if err := json.Unmarshal(env.Params, &params); err != nil {
    return pendingCodeActionRequest{}, false
  }
  if params.TextDocument.URI == "" || params.Range == nil ||
    params.Range.Start == nil || params.Range.End == nil ||
    params.Range.Start.Line == nil || params.Range.Start.Character == nil ||
    params.Range.End.Line == nil || params.Range.End.Character == nil {
    return pendingCodeActionRequest{}, false
  }
  rng := LSPRange{
    Start: LSPPosition{
      Line:      *params.Range.Start.Line,
      Character: *params.Range.Start.Character,
    },
    End: LSPPosition{
      Line:      *params.Range.End.Line,
      Character: *params.Range.End.Character,
    },
  }
  if rng.Start.Line < 0 || rng.Start.Character < 0 ||
    rng.End.Line < 0 || rng.End.Character < 0 ||
    rng.Start.Line > rng.End.Line ||
    (rng.Start.Line == rng.End.Line && rng.Start.Character > rng.End.Character) {
    return pendingCodeActionRequest{}, false
  }
  return pendingCodeActionRequest{
    uri: params.TextDocument.URI,
    rng: rng,
    ctx: params.Context,
  }, true
}

func (p *Proxy) shouldForwardCodeActionRequest(pending pendingCodeActionRequest) bool {
  p.capabilityMu.Lock()
  upstreamProvidesCodeActions := p.upstreamCodeActionProvider
  p.capabilityMu.Unlock()
  return upstreamProvidesCodeActions && !p.isPluginOnlyCodeActionRequest(pending.ctx)
}

func (p *Proxy) isPluginOnlyCodeActionRequest(ctx LSPCodeActionContext) bool {
  if len(ctx.Only) == 0 {
    return false
  }
  kinds := p.pluginOnlyCodeActionKinds()
  for _, kind := range p.pluginCodeActionKinds() {
    if kind != "" {
      kinds[kind] = struct{}{}
    }
  }
  for _, kind := range ctx.Only {
    if _, ok := kinds[kind]; !ok {
      return false
    }
  }
  return true
}

func (p *Proxy) pluginOnlyCodeActionKinds() map[string]struct{} {
  kinds := map[string]struct{}{
    "source.fixAll.ttsc": {},
  }
  if p.ownsCommand(formatDocumentCommand) {
    kinds["source.format"] = struct{}{}
  }
  return kinds
}

// tryExecuteCommand handles workspace/executeCommand requests whose command id
// is registered with the PluginSource. Returns true for locally owned commands
// and false when the command is not ttsc-owned and should flow to upstream tsgo.
func (p *Proxy) tryExecuteCommand(env Envelope) (bool, error) {
  var params struct {
    Command   string            `json:"command"`
    Arguments []json.RawMessage `json:"arguments,omitempty"`
  }
  if err := json.Unmarshal(env.Params, &params); err != nil {
    return false, nil
  }
  command := p.sourceCommandID(params.Command)
  if !p.ownsCommand(command) {
    return false, nil
  }
  pending := pendingExecuteCommandRequest{args: params.Arguments}
  pending.values = commandArgumentStrings(params.Arguments)
  p.diagnosticsMu.Lock()
  if p.argumentsChangedLocked(pending) {
    p.diagnosticsMu.Unlock()
    return true, p.writeResult(env.ID, nil)
  }
  pending.generation = p.observeEditLocked("")
  p.diagnosticsMu.Unlock()
  p.pendingMu.Lock()
  request, finish := p.beginLocalRequest(env, nil, pending.generation)
  p.pendingMu.Unlock()
  go p.completeExecuteCommand(request, finish, env, command, pending)
  return true, nil
}

func (p *Proxy) completeExecuteCommand(request context.Context, finish func() bool, env Envelope, command string, pending pendingExecuteCommandRequest) {
  edit, err := p.sourceExecuteCommand(request, command, pending.args, false, "", false)
  if !finish() {
    p.releaseEdit(pending.generation)
    return
  }
  if errors.Is(err, ErrCommandNotHandled) {
    p.releaseEdit(pending.generation)
    p.reportAsyncError(p.writeError(env.ID, fmt.Sprintf("ttsc command %q was advertised but not handled", command)))
    return
  }
  if err != nil {
    p.reportAsyncError(p.writeExecuteCommandErrorIfClean(env.ID, pending, fmt.Sprintf("ttsc command %q failed: %v", command, err)))
    return
  }
  // The WorkspaceEdit is returned inside the executeCommand response instead
  // of being sent as a workspace/applyEdit server→client request. ttsc owns
  // both ends (its VS Code extension), so the extension applies the edit on
  // its side. Sticking to one direction avoids tracking the proxy's own
  // outgoing request ids for this path.
  p.reportAsyncError(p.writeExecuteCommandResultIfClean(env.ID, pending, edit))
}

// contentExecutor is the optional capability a PluginSource exposes to format an
// in-memory buffer instead of the on-disk file. NativePluginSource implements it
// by piping the buffer to the sidecar's stdin with --content-stdin; sources that
// do not implement it fall back to plain ExecuteCommand (disk).
type contentExecutor interface {
  ExecuteCommandWithContent(command string, args []json.RawMessage, content string, hasContent bool) (*LSPWorkspaceEdit, error)
}

// requestSource is the optional capability of a source that stops working for an
// editor request once its context ends. A source without it is asked unless the
// request was already cancelled, and then runs to its end.
type requestSource interface {
  codeActionsFor(request context.Context, uri string, rng LSPRange, ctx LSPCodeActionContext) []LSPCodeAction
  executeCommandFor(request context.Context, command string, args []json.RawMessage, content string, hasContent bool) (*LSPWorkspaceEdit, error)
}

func (p *Proxy) sourceCodeActions(request context.Context, pending pendingCodeActionRequest) []LSPCodeAction {
  if request.Err() != nil {
    return nil
  }
  if source, ok := p.source.(requestSource); ok {
    return source.codeActionsFor(request, pending.uri, pending.rng, pending.ctx)
  }
  return p.source.CodeActions(pending.uri, pending.rng, pending.ctx)
}

// sourceExecuteCommand runs command for request. buffered lets a contentExecutor
// choose between content and the disk by hasContent.
func (p *Proxy) sourceExecuteCommand(request context.Context, command string, args []json.RawMessage, buffered bool, content string, hasContent bool) (*LSPWorkspaceEdit, error) {
  if err := request.Err(); err != nil {
    return nil, err
  }
  if source, ok := p.source.(requestSource); ok {
    return source.executeCommandFor(request, command, args, content, hasContent)
  }
  if source, ok := p.source.(contentExecutor); ok && buffered {
    return source.ExecuteCommandWithContent(command, args, content, hasContent)
  }
  return p.source.ExecuteCommand(command, args)
}

// handleFormattingRequest answers textDocument/formatting for the ttsc-owned
// document formatter. Unlike the workspace/executeCommand path, this handler
// intentionally formats the live (possibly dirty) editor buffer: it reads the
// cached buffer text and passes it to the sidecar so formatOnSave works before
// the file is written to disk. Dirty state itself does not reject formatting,
// but a subsequent edit or close revokes the captured document generation.
// Cancellation shares the registry of local requests.
//
// When ttsc does not own ttsc.format.document the request is forwarded to
// upstream tsgo (return false). The handler never surfaces an error to the
// editor: on any failure it replies with an empty TextEdit array so a failed
// formatter cannot break the save.
func (p *Proxy) handleFormattingRequest(env Envelope) (bool, error) {
  if !p.ownsCommand(formatDocumentCommand) {
    return false, nil
  }
  var params struct {
    TextDocument struct {
      URI string `json:"uri"`
    } `json:"textDocument"`
  }
  if err := json.Unmarshal(env.Params, &params); err != nil || params.TextDocument.URI == "" {
    return false, nil
  }
  uri := params.TextDocument.URI
  p.diagnosticsMu.Lock()
  content := ""
  buffer, hasContent := p.documentText[uri]
  if hasContent {
    content = buffer.String()
  }
  generation := p.observeEditLocked(uri)
  if hasContent {
    // A plain PluginSource always executes against disk, even if the
    // proxy has a buffer. Match sourceExecuteCommand's dispatch.
    switch p.source.(type) {
    case requestSource, contentExecutor:
      generation.buffered = true
    }
  }
  p.diagnosticsMu.Unlock()
  p.pendingMu.Lock()
  request, finish := p.beginLocalRequest(env, nil, generation)
  p.pendingMu.Unlock()
  go p.completeFormattingRequest(request, finish, env, uri, generation, content, hasContent)
  return true, nil
}

func (p *Proxy) completeFormattingRequest(request context.Context, finish func() bool, env Envelope, uri string, generation *editObservation, content string, hasContent bool) {
  defer p.releaseEdit(generation)
  // hasContent distinguishes "the proxy has a buffer to format in-memory" from
  // "no buffer; let the sidecar read disk". An empty cached buffer is a valid
  // document state (the user cleared the file), so the empty string must NOT be
  // overloaded as the no-buffer sentinel: a cache hit always yields
  // hasContent=true even when the buffer is "".
  if !hasContent {
    if file, fileOK := filePathFromURI(uri); fileOK {
      if disk, err := os.ReadFile(file); err == nil {
        // Preserve the existing disk-fallback behavior: pipe the disk bytes
        // via stdin so the sidecar formats exactly what the proxy read.
        content = string(disk)
        hasContent = true
      }
    }
  }
  // A formatter failure must never break the editor's save: reply with an
  // empty TextEdit[] regardless of the error. The NativePluginSource already
  // logs the underlying sidecar failure to its own stderr writer, so the proxy
  // does not need a separate log sink here.
  edit, err := p.executeFormatCommand(request, uri, content, hasContent)
  if !finish() {
    return
  }
  edits := []LSPTextEdit{}
  if err == nil {
    edits = formattingTextEdits(edit, uri)
  }
  // As with local code actions and executeCommand, serialize the generation
  // decision with the frame write, without holding document state across I/O.
  p.lockEditReply(generation)
  defer p.writeMu.Unlock()
  if !p.documentGeneration[generation.key][generation] {
    edits = []LSPTextEdit{}
  }
  p.diagnosticsMu.Unlock()
  p.reportAsyncError(p.writeResultLocked(env.ID, edits))
}

// executeFormatCommand runs ttsc.format.document against the supplied buffer
// text. The single command argument is the document uri, matching the
// executeCommand path the sidecar already implements; --content-stdin makes the
// sidecar format the piped text instead of the disk file when the source
// supports it.
func (p *Proxy) executeFormatCommand(request context.Context, uri string, content string, hasContent bool) (*LSPWorkspaceEdit, error) {
  arg, _ := json.Marshal(uri)
  args := []json.RawMessage{arg}
  return p.sourceExecuteCommand(request, formatDocumentCommand, args, true, content, hasContent)
}

// formattingTextEdits projects a WorkspaceEdit returned by the formatter onto
// the LSP textDocument/formatting response shape: the array of TextEdits that
// target uri. A nil edit or a no-op (no changes for uri) yields an empty,
// non-nil slice so the editor always receives a valid TextEdit[].
func formattingTextEdits(edit *LSPWorkspaceEdit, uri string) []LSPTextEdit {
  if edit == nil {
    return []LSPTextEdit{}
  }
  edits, ok := edit.Changes[uri]
  if !ok || edits == nil {
    return []LSPTextEdit{}
  }
  return edits
}

// ownsCommand reports whether command is registered with the PluginSource
// and should be handled locally rather than forwarded to upstream tsgo.
func (p *Proxy) ownsCommand(command string) bool {
  for _, id := range p.source.CommandIDs() {
    if id == command {
      return true
    }
  }
  return false
}

func (p *Proxy) sourceCommandID(command string) string {
  if p.executeCommandIDPrefix == "" || !strings.HasPrefix(command, p.executeCommandIDPrefix) {
    return command
  }
  unprefixed := strings.TrimPrefix(command, p.executeCommandIDPrefix)
  if p.ownsCommand(unprefixed) {
    return unprefixed
  }
  return command
}

// commandArgumentStrings collects candidate URIs once, including nested
// arguments and editor documents with a scheme other than file.
func commandArgumentStrings(args []json.RawMessage) map[string]struct{} {
  var values map[string]struct{}
  var collect func(any)
  collect = func(value any) {
    switch v := value.(type) {
    case string:
      if values == nil {
        values = make(map[string]struct{})
      }
      values[editKey(v)] = struct{}{}
    case []any:
      for _, item := range v {
        collect(item)
      }
    case map[string]any:
      for _, item := range v {
        collect(item)
      }
    }
  }
  for _, arg := range args {
    var value any
    if json.Unmarshal(arg, &value) == nil {
      collect(value)
    }
  }
  return values
}

// argumentsChangedLocked checks the current dirty state at admission and
// publication. Once admitted, a command also sees edits followed by a save.
func (p *Proxy) argumentsChangedLocked(pending pendingExecuteCommandRequest) bool {
  if pending.generation != nil && !p.documentGeneration[""][pending.generation] {
    return true
  }
  for key := range pending.values {
    if p.dirtyEditKeys[key] != 0 || pending.generation != nil && pending.generation.changed[key] {
      return true
    }
  }
  return false
}

func (p *Proxy) workspaceEditTargetsChangedLocked(edit *LSPWorkspaceEdit, generation *editObservation) bool {
  if edit == nil {
    return false
  }
  for uri := range edit.Changes {
    key := editKey(uri)
    if p.dirtyEditKeys[key] != 0 || generation.changed[key] {
      return true
    }
  }
  return false
}

// lockEditReply takes writeMu then diagnosticsMu for the final decision.
// An unresolved save can precede a deletion elsewhere in the same batch.
// Release both locks while waiting so other frames and live formatting
// can proceed. A second batch may have started before we return (#3376).
func (p *Proxy) lockEditReply(observation *editObservation) {
  for {
    p.writeMu.Lock()
    p.diagnosticsMu.Lock()
    if !p.comparingSaves || observation.buffered {
      return
    }
    if p.editsWaiting == nil {
      p.editsWaiting = make(chan struct{})
    }
    done := p.editsWaiting
    p.diagnosticsMu.Unlock()
    p.writeMu.Unlock()
    <-done
  }
}

// editKey groups disk requests by decoded file path. Keep the original URI
// for the editor, live buffers and documents outside the file scheme.
func editKey(uri string) string {
  if len(uri) >= 5 && strings.EqualFold(uri[:5], "file:") {
    if path, ok := filePathFromURI(uri); ok {
      return projectInputFileURI(path)
    }
  }
  return uri
}

// observeEditLocked registers the exact request, including one for a URI
// that never opened. An old reply cannot match a reopened URI (#3352).
func (p *Proxy) observeEditLocked(uri string) *editObservation {
  key := editKey(uri)
  observation := &editObservation{uri: uri, key: key}
  if p.documentGeneration[key] == nil {
    p.documentGeneration[key] = make(map[*editObservation]bool)
  }
  p.documentGeneration[key][observation] = true
  return observation
}

// releaseEdit is idempotent. A cancellation can retire an observation before
// the plugin returns, even if another request already uses the same ID.
func (p *Proxy) releaseEdit(observation *editObservation) {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  p.releaseEditLocked(observation)
}

func (p *Proxy) releaseEditLocked(observation *editObservation) {
  observers := p.documentGeneration[observation.key]
  delete(observers, observation)
  if len(observers) == 0 {
    delete(p.documentGeneration, observation.key)
  }
  observation.changed = nil
}

func (p *Proxy) forgetDiskEdits() {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  p.savedDocuments = nil
  p.revokeEditsLocked("", "")
}

// Revoke before resident invalidation can release an older answer. A missing
// key puts every disk request in doubt. Only a change to the named buffer
// can revoke a formatter that received its text.
func (p *Proxy) revokeEditsLocked(key, bufferURI string) {
  if key == "" {
    for _, observers := range p.documentGeneration {
      for observation := range observers {
        if !observation.buffered {
          p.releaseEditLocked(observation)
        }
      }
    }
    return
  }
  for observation := range p.documentGeneration[key] {
    if !observation.buffered || observation.uri == bufferURI {
      p.releaseEditLocked(observation)
    }
  }
  p.recordCommandChangeLocked(key)
}

// Commands seeing their first change together can share every subsequent
// change. Releasing one drops its reference without clearing the others' set.
func (p *Proxy) recordCommandChangeLocked(key string) {
  var first map[string]bool
  for command := range p.documentGeneration[""] {
    if command.changed == nil {
      if first == nil {
        first = make(map[string]bool)
      }
      command.changed = first
    }
    command.changed[key] = true
  }
}

// pumpUpstreamToEditor reads frames from the upstream tsgo server,
// augments publishDiagnostics and codeAction responses, and forwards
// every other frame untouched. The loop terminates on Read error; ctx
// propagation happens through pipe closure by RunLSPServer's deferred
// cleanup goroutines.
func (p *Proxy) pumpUpstreamToEditor(_ context.Context) error {
  fr := NewFrameReader(p.upstreamOut)
  for {
    _, body, err := fr.Read()
    if err != nil {
      return err
    }
    env, parseErr := ParseEnvelope(body)
    if parseErr != nil {
      if forwardErr := p.writeEditorFrame(body); forwardErr != nil {
        return forwardErr
      }
      continue
    }
    if env.IsNotification() && env.Method == methodPublishDiagnostics {
      publishPlugin, err := p.passUpstreamDiagnostics(env, body)
      if err != nil {
        return err
      }
      if publishPlugin != nil {
        go publishPlugin()
      }
      continue
    }
    augmented := p.augmentUpstream(env, body)
    if augmented == nil {
      continue
    }
    if err := p.writeEditorFrame(augmented); err != nil {
      return err
    }
  }
}

// augmentUpstream returns the (possibly rewritten) body to forward. For
// codeAction responses tied to a remembered request it appends ttsc actions.
//
// Cancellation and response are handled in two independent goroutines
// (pumpEditorToUpstream owns $/cancelRequest, pumpUpstreamToEditor owns
// response augmentation). A cancel that comes first leaves nothing to augment,
// and the upstream answer passes as it is. One that comes while the plugins work
// writes the held upstream answer, and the augmented one is dropped.
func (p *Proxy) augmentUpstream(env Envelope, body []byte) []byte {
  if env.IsResponse() {
    key := env.IDKey()
    if key == "" {
      return body
    }
    p.pendingMu.Lock()
    pending, ok := p.pendingActions[key]
    var request context.Context
    var finish func() bool
    if ok {
      delete(p.pendingActions, key)
      request, finish = p.beginLocalRequest(env, body, pending.generation)
    }
    _, pendingInitialize := p.pendingInitialize[key]
    if pendingInitialize {
      delete(p.pendingInitialize, key)
    }
    completions, hasCompletions := p.pendingCompletions[key]
    if hasCompletions {
      delete(p.pendingCompletions, key)
    }
    p.pendingMu.Unlock()
    if hasCompletions {
      return mergeCompletionResponseWithRequest(body, completions)
    }
    if pendingInitialize {
      if augmented, augOk := p.augmentInitializeResult(env); augOk {
        return augmented
      }
    }
    if ok {
      go p.completeCodeActionResponse(request, finish, env, body, pending)
      return nil
    }
  }
  return body
}

func (p *Proxy) completeCodeActionResponse(request context.Context, finish func() bool, env Envelope, body []byte, pending pendingCodeActionRequest) {
  defer p.releaseEdit(pending.generation)
  if augmented, ok := p.appendCodeActions(request, env, pending); ok {
    if !finish() {
      return
    }
    p.reportAsyncError(p.writeAugmentedCodeActionFrameIfCurrent(pending, augmented, body))
    return
  }
  if !finish() {
    return
  }
  p.reportAsyncError(p.writeEditorFrame(body))
}

// passUpstreamDiagnostics writes a publication of upstream to the editor, and
// returns the request that asks the plugins about its document, or nil when the
// document has an unsaved text or the editor refused the frame.
//
// The editor replaces everything it shows under an address with each
// publication. Upstream publishes the findings of a configuration file, and an
// empty list whenever it loads that project, so its frame takes along what ttsc
// shows there: the findings of the project would vanish otherwise
// (samchon/ttsc#2927). A frame that has no companion passes byte for byte.
func (p *Proxy) passUpstreamDiagnostics(env Envelope, body []byte) (func(), error) {
  var params struct {
    URI         string            `json:"uri"`
    Version     *int              `json:"version,omitempty"`
    Diagnostics []json.RawMessage `json:"diagnostics"`
  }
  if err := json.Unmarshal(env.Params, &params); err != nil || params.URI == "" {
    return nil, p.writeEditorFrame(body)
  }
  p.writeMu.Lock()
  defer p.writeMu.Unlock()
  p.diagnosticsMu.Lock()
  uri := p.shownURILocked(params.URI)
  _, dirty := p.dirtyDocuments[uri]
  if !dirty || p.describesUnsavedTextLocked(uri, params.Version) {
    p.rememberUpstreamDiagnosticsLocked(uri, params.Version, params.Diagnostics)
  }
  if own := p.ownDiagnosticsLocked(uri, params.Version); uri != params.URI || len(own) != 0 {
    body = p.publishDiagnosticsBody(uri, params.Version, append(params.Diagnostics, own...))
  }
  if dirty {
    p.diagnosticsMu.Unlock()
    return nil, WriteFrame(p.editorOut, body)
  }
  // A concurrent close must revoke this request with its cached publication.
  generation, projectGeneration := p.nextDiagnosticsGenerationsLocked(uri)
  p.diagnosticsMu.Unlock()
  if err := WriteFrame(p.editorOut, body); err != nil {
    // The pump stops on a failed write. Its plugin request will never run,
    // but a save could already have issued another one (#3367).
    p.diagnosticsMu.Lock()
    if p.diagnosticGeneration[uri] == generation {
      delete(p.diagnosticGeneration, uri)
    }
    p.diagnosticsMu.Unlock()
    return nil, err
  }
  return func() {
    p.publishMergedPluginDiagnostics(uri, params.Version, true, generation, projectGeneration)
  }, nil
}

// shownURILocked returns the address the editor knows a document of upstream by.
//
// Upstream escapes a path in its own way and may spell its letters differently,
// while ttsc publishes a project under the spelling the editor opened it with.
// An editor that compares paths takes both for one document and shows the later
// publication alone, and one that compares text lists the file twice. Both
// sources therefore share the address of ttsc. A spelling stays known once it
// was seen, so that the last clearing of a deleted configuration still finds it,
// and writeProjectDiagnosticsIfCurrent moves it when the project's address does.
func (p *Proxy) shownURILocked(uri string) string {
  if shown, known := p.upstreamSpellings[uri]; known {
    return shown
  }
  if uri == p.projectDiagnosticsURI || !namesSameFile(uri, p.projectDiagnosticsURI) {
    return uri
  }
  p.upstreamSpellings[uri] = p.projectDiagnosticsURI
  return p.projectDiagnosticsURI
}

// namesSameFile reports whether two addresses name one file. Paths that differ
// in the case of letters alone do so when the file system says it, because a
// folder can distinguish case on every platform.
func namesSameFile(left string, right string) bool {
  leftPath, leftOK := filePathFromURI(left)
  rightPath, rightOK := filePathFromURI(right)
  if !leftOK || !rightOK || !strings.EqualFold(leftPath, rightPath) {
    return false
  }
  if leftPath == rightPath {
    return true
  }
  leftFile, leftErr := os.Stat(leftPath)
  rightFile, rightErr := os.Stat(rightPath)
  return leftErr == nil && rightErr == nil && os.SameFile(leftFile, rightFile)
}

func (p *Proxy) publishPluginDiagnosticsForSavedDocument(params documentNotification) {
  generation, projectGeneration := p.nextDiagnosticsGenerations(params.TextDocument.URI)
  p.diagnosticsMu.Lock()
  p.savesInProgress++
  p.diagnosticsMu.Unlock()
  go func() {
    p.publishMergedPluginDiagnostics(params.TextDocument.URI, params.TextDocument.Version, false, generation, projectGeneration)
    p.diagnosticsMu.Lock()
    p.savesInProgress--
    p.diagnosticsMu.Unlock()
    p.followOpenDocuments()
  }()
}

func (p *Proxy) publishPluginDiagnosticsForDidOpen(params documentNotification) error {
  if !documentTextMatchesDisk(params.TextDocument.URI, params.TextDocument.Text) {
    return p.markDocumentDirty(params.TextDocument.URI, params.TextDocument.Version)
  }
  p.markDocumentClean(params.TextDocument.URI)
  // A clean open is a disk-snapshot boundary, not merely a diagnostics trigger.
  // The buffer equalling disk right now says nothing about when the warm Program
  // last read that file: the document may have been closed across a branch
  // switch, a `git pull`, a generator run, or an edit in a second editor.
  // Refresh the resident plugin Program for this document before the
  // asynchronous Diagnostics call below is scheduled, so the published findings
  // describe the text the editor just opened.
  //
  // The dirty branch above deliberately does not invalidate: it withdraws the
  // plugins' findings and reports nothing until the buffer reaches disk, so
  // there is no stale answer to prevent.
  p.invalidateResidentPluginsForURIs(params.TextDocument.URI)
  generation, projectGeneration := p.nextDiagnosticsGenerations(params.TextDocument.URI)
  go p.publishMergedPluginDiagnostics(params.TextDocument.URI, params.TextDocument.Version, false, generation, projectGeneration)
  return nil
}

func (p *Proxy) publishMergedPluginDiagnostics(uri string, version *int, adoptCachedVersion bool, generation uint64, projectGeneration uint64) {
  if !p.startDiagnosticsRequest(uri, generation) {
    return
  }
  diagnostics := p.source.Diagnostics(LSPDocumentVersion{
    URI:     uri,
    Version: version,
  })
  p.reportAsyncError(p.writePluginDiagnosticsIfCurrent(uri, version, adoptCachedVersion, generation, diagnostics.Document))
  if diagnostics.Project != nil && !p.hasDirtyDocuments() &&
    !p.followingAnswerTellsNoProjectNews(uri, generation, diagnostics.Project) {
    writeResult, err := p.writeProjectDiagnosticsIfCurrent(
      diagnostics.Project,
      projectGeneration,
      false,
    )
    p.reportAsyncError(err)
    if writeResult.frameWritten &&
      p.recordPendingProjectDiagnosticOwnersRefreshed(
        projectGeneration,
        diagnostics.projectUpdatedProducers,
      ) {
      p.completePendingProjectDiagnosticRefresh(projectGeneration)
    }
  }
}

// writePluginDiagnosticsIfCurrent keeps the findings of plugins for one document
// and publishes them with what else the editor shows there, unless a newer
// request or an unsaved text revoked them. Findings that were empty and stay so
// need no frame.
//
// The findings are kept only together with their frame. Kept without it, they
// would pass for shown, and an empty answer after them would leave older
// findings on the screen.
func (p *Proxy) writePluginDiagnosticsIfCurrent(
  uri string,
  version *int,
  adoptCachedVersion bool,
  generation uint64,
  diagnostics []LSPDiagnostic,
) error {
  if uri == "" {
    return nil
  }
  rawDiagnostics := marshalLSPDiagnostics(diagnostics)
  p.writeMu.Lock()
  defer p.writeMu.Unlock()
  p.diagnosticsMu.Lock()
  cached := p.upstreamDiagnostics[uri]
  _, dirty := p.dirtyDocuments[uri]
  if dirty || generation == 0 || p.diagnosticGeneration[uri] != generation {
    p.diagnosticsMu.Unlock()
    return nil
  }
  // Upstream also publishes for files the editor never opens. No close
  // notification will retire their completed requests (#3346).
  if p.openDocuments[uri] == nil {
    delete(p.diagnosticGeneration, uri)
  }
  if version != nil && cached.version != nil && *version != *cached.version {
    p.diagnosticsMu.Unlock()
    return nil
  }
  hadDiagnostics := len(p.pluginDiagnostics[uri].diagnostics) > 0
  if len(rawDiagnostics) == 0 {
    if !hadDiagnostics {
      p.diagnosticsMu.Unlock()
      return nil
    }
    delete(p.pluginDiagnostics, uri)
  } else {
    p.pluginDiagnostics[uri] = cachedDiagnostics{
      version:     copyIntPtr(version),
      diagnostics: rawDiagnostics,
    }
  }
  if adoptCachedVersion && cached.version != nil {
    version = cached.version
  }
  body := p.publishDiagnosticsBody(uri, version, p.mergedDiagnosticsLocked(uri))
  p.diagnosticsMu.Unlock()
  return WriteFrame(p.editorOut, body)
}

func (p *Proxy) writeProjectDiagnosticsIfCurrent(
  publication *LSPProjectDiagnostics,
  generation uint64,
  publishEmpty bool,
) (projectDiagnosticsWriteResult, error) {
  if publication == nil || publication.URI == "" {
    return projectDiagnosticsWriteResult{}, nil
  }
  rawDiagnostics := marshalProjectDiagnostics(publication)
  p.writeMu.Lock()
  defer p.writeMu.Unlock()
  p.diagnosticsMu.Lock()
  if p.projectDiagnosticGeneration != generation ||
    len(p.dirtyDocuments) != 0 {
    p.diagnosticsMu.Unlock()
    return projectDiagnosticsWriteResult{}, nil
  }

  var frames [][]byte
  previousURI := p.projectDiagnosticsURI
  previousHadDiagnostics := len(p.projectDiagnostics.diagnostics) > 0
  changedURI := previousURI != "" && previousURI != publication.URI
  if changedURI {
    p.projectDiagnosticsURI = ""
    p.projectDiagnostics = cachedDiagnostics{}
    frames = append(frames, p.publishDiagnosticsBody(previousURI, nil, p.mergedDiagnosticsLocked(previousURI)))
  }

  p.projectDiagnosticsURI = publication.URI
  p.projectDiagnostics = cachedDiagnostics{diagnostics: copyRawDiagnostics(rawDiagnostics)}
  if previousURI != publication.URI {
    // The spellings upstream uses for this file lead to its present address. One
    // of another file keeps its last address, for the clearing of a deleted one.
    delete(p.upstreamSpellings, publication.URI)
    for spelling, shown := range p.upstreamSpellings {
      if namesSameFile(shown, publication.URI) {
        p.upstreamSpellings[spelling] = publication.URI
      }
    }
    // What upstream published before this address was known moves to it.
    for uri, cached := range p.upstreamDiagnostics {
      if p.shownURILocked(uri) == uri {
        continue
      }
      delete(p.upstreamDiagnostics, uri)
      p.upstreamDiagnostics[publication.URI] = cached
      if len(cached.diagnostics) != 0 {
        frames = append(frames, p.publishDiagnosticsBody(uri, nil, nil))
      }
    }
  }
  if len(rawDiagnostics) == 0 &&
    !publishEmpty &&
    !previousHadDiagnostics &&
    len(frames) == 0 {
    p.diagnosticsMu.Unlock()
    return projectDiagnosticsWriteResult{accepted: true}, nil
  }
  frames = append(frames, p.publishDiagnosticsBody(publication.URI, nil, p.mergedDiagnosticsLocked(publication.URI)))
  p.diagnosticsMu.Unlock()
  for _, frame := range frames {
    if err := WriteFrame(p.editorOut, frame); err != nil {
      return projectDiagnosticsWriteResult{}, err
    }
  }
  return projectDiagnosticsWriteResult{
    accepted:     true,
    frameWritten: true,
  }, nil
}

type projectDiagnosticsWriteResult struct {
  accepted     bool
  frameWritten bool
}

// marshalProjectDiagnostics drops the ranges, because a finding of the whole
// project has no place in the text of its configuration.
func marshalProjectDiagnostics(publication *LSPProjectDiagnostics) []json.RawMessage {
  diagnostics := append([]LSPDiagnostic(nil), publication.Diagnostics...)
  for index := range diagnostics {
    diagnostics[index].Range = LSPRange{}
  }
  return marshalLSPDiagnostics(diagnostics)
}

func marshalLSPDiagnostics(diagnostics []LSPDiagnostic) []json.RawMessage {
  rawDiagnostics := make([]json.RawMessage, 0, len(diagnostics))
  for _, diagnostic := range diagnostics {
    raw, _ := json.Marshal(diagnostic)
    rawDiagnostics = append(rawDiagnostics, raw)
  }
  return rawDiagnostics
}

func (p *Proxy) mergedDiagnosticsLocked(uri string) []json.RawMessage {
  return append(copyRawDiagnostics(p.upstreamDiagnostics[uri].diagnostics), p.ownDiagnosticsLocked(uri, nil)...)
}

// ownDiagnosticsLocked returns the findings that ttsc shows beside those of
// upstream: the plugins' for the document, and those of the project whose
// configuration it is. Findings of the document that belong to another version
// than the asked one stay out.
func (p *Proxy) ownDiagnosticsLocked(uri string, version *int) []json.RawMessage {
  var own []json.RawMessage
  if document := p.pluginDiagnostics[uri]; version == nil || document.version == nil || *version == *document.version {
    own = append(own, copyRawDiagnostics(document.diagnostics)...)
  }
  if p.projectDiagnosticsURI == uri {
    own = append(own, copyRawDiagnostics(p.projectDiagnostics.diagnostics)...)
  }
  return own
}

func (p *Proxy) writeLocalCodeActionsResultIfCurrent(id json.RawMessage, actions []LSPCodeAction, pending pendingCodeActionRequest) error {
  p.lockEditReply(pending.generation)
  defer p.writeMu.Unlock()
  if !p.isDocumentCleanAtLocked(pending.generation) {
    actions = []LSPCodeAction{}
  }
  actions = p.rewriteCodeActionCommands(actions)
  p.diagnosticsMu.Unlock()
  return p.writeResultLocked(id, actions)
}

func (p *Proxy) writeAugmentedCodeActionFrameIfCurrent(pending pendingCodeActionRequest, augmented []byte, fallback []byte) error {
  p.lockEditReply(pending.generation)
  defer p.writeMu.Unlock()
  frame := augmented
  if !p.isDocumentCleanAtLocked(pending.generation) {
    frame = fallback
  }
  p.diagnosticsMu.Unlock()
  return WriteFrame(p.editorOut, frame)
}

func (p *Proxy) publishDiagnosticsBody(uri string, version *int, diagnostics []json.RawMessage) []byte {
  if diagnostics == nil {
    diagnostics = []json.RawMessage{}
  }
  rawParams, _ := json.Marshal(struct {
    URI         string            `json:"uri"`
    Version     *int              `json:"version,omitempty"`
    Diagnostics []json.RawMessage `json:"diagnostics"`
  }{
    URI:         uri,
    Version:     version,
    Diagnostics: diagnostics,
  })
  body, _ := json.Marshal(Envelope{
    JSONRPC: "2.0",
    Method:  methodPublishDiagnostics,
    Params:  rawParams,
  })
  return body
}

func (p *Proxy) clearDocumentDiagnostics(uri string) {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  p.forgetUpstreamDiagnosticsLocked(uri)
  delete(p.pluginDiagnostics, uri)
  key := p.forgetDirtyLocked(uri)
  delete(p.openDocuments, uri)
  delete(p.diagnosticGeneration, uri)
  p.revokeEditsLocked(key, uri)
}

// cacheDidOpenText stores the buffer text the editor opened so the
// formatting handler can format the live document. didOpen always carries the
// full text, so the cache is unconditionally trustworthy here.
func (p *Proxy) cacheDidOpenText(params documentNotification) {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  // A pending disk request can predate the first buffer for this URI.
  p.revokeEditsLocked(editKey(params.TextDocument.URI), params.TextDocument.URI)
  p.documentText[params.TextDocument.URI] = newDocumentLines(params.TextDocument.Text)
}

// cacheDidChangeText refreshes the buffer cache from a didChange notification.
// LSP delivers contentChanges either as full-document replacements (no range)
// or incremental range edits (a range present). The proxy does not control the
// advertised textDocumentSync kind — tsgo owns the initialize response and ttsc
// only augments code-action/executeCommand capabilities — so a client may send
// either shape. VS Code with tsgo uses incremental sync, so save-time
// formatting depends on applying ranged edits to the cache: a full replacement
// (Range == nil) overwrites the cached text, and a ranged change splices into
// the currently cached text so the cache always reflects the live buffer.
//
// A ranged change can only be applied when a base entry already exists for the
// uri (seeded by didOpen or a prior full replacement). If a ranged change
// arrives with no base — never opened, or a gap left the cache stale — the
// proxy cannot patch reliably, so it drops the entry and the formatting handler
// falls back to reading disk.
func (p *Proxy) cacheDidChangeText(params documentNotification) {
  if len(params.ContentChanges) == 0 {
    return
  }
  uri := params.TextDocument.URI
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  text := p.documentText[uri]
  for _, change := range params.ContentChanges {
    if change.Range == nil {
      // Full-document replacement: overwrite the cached text wholesale. A
      // subsequent ranged change in the same notification patches this value.
      text = newDocumentLines(change.Text)
      p.documentText[uri] = text
      continue
    }
    // Without a trustworthy base there is nothing to patch, and a position the
    // proxy cannot map (out of range, malformed) means the cache and the editor
    // have diverged. Drop the entry so the next format reads disk instead of a
    // corrupted buffer.
    if text == nil || !text.replace(*change.Range, change.Text) {
      delete(p.documentText, uri)
      return
    }
  }
}

// lspPositionWire and lspRangeWire decode an LSP Position/Range from a
// didChange contentChange. They are local decode shapes so cacheDidChangeText
// can splice ranged edits into the cached buffer.
type lspPositionWire struct {
  Line      int `json:"line"`
  Character int `json:"character"`
}

type lspRangeWire struct {
  Start lspPositionWire `json:"start"`
  End   lspPositionWire `json:"end"`
}

// lspPositionToByteOffset converts an LSP Position into a byte offset into text.
//
// LSP Position.character is counted in the session's negotiated
// PositionEncodingKind, which constrainInitializePositionEncoding pins to UTF-16
// for every ttscserver session — so it is a UTF-16 code-unit offset here, not a
// byte or rune offset: a rune in the astral planes (>= U+10000) counts as two
// UTF-16 code units. The walk advances line by line over '\n' and '\r\n' endings
// to the target line, then advances `character` UTF-16 code units within that
// line and returns the corresponding byte index.
//
// Decision on out-of-range positions: when line/character point past the end of
// the text the function returns (len, false) rather than clamping — the caller
// treats !ok as a cache/editor divergence and drops the cache so formatting
// reads disk. A character that lands exactly at the line's end (e.g. the column
// just past the last code unit, which editors send for an end-of-line cursor)
// is in range and maps to the byte index of the line ending or end of text.
func lspPositionToByteOffset(text string, pos lspPositionWire) (int, bool) {
  if pos.Line < 0 || pos.Character < 0 {
    return len(text), false
  }
  i := 0
  line := 0
  // Advance to the start of the target line.
  for line < pos.Line {
    if i >= len(text) {
      return len(text), false
    }
    r, size := utf8.DecodeRuneInString(text[i:])
    if r == utf8.RuneError && size == 0 {
      return len(text), false
    }
    if r == '\r' {
      i += size
      if i < len(text) && text[i] == '\n' {
        i++
      }
      line++
      continue
    }
    if r == '\n' {
      i += size
      line++
      continue
    }
    i += size
  }
  // Advance `character` UTF-16 code units within the target line.
  units := 0
  for units < pos.Character {
    if i >= len(text) {
      return len(text), false
    }
    r, size := utf8.DecodeRuneInString(text[i:])
    if r == utf8.RuneError && size == 0 {
      return len(text), false
    }
    if r == '\n' || r == '\r' {
      // The character offset ran past the end of this line's content. LSP
      // clients should not address columns beyond the line, so treat it as a
      // divergence rather than silently wrapping onto the next line.
      return i, false
    }
    n := utf16.RuneLen(r)
    if n <= 0 {
      n = 1
    }
    units += n
    i += size
  }
  return i, true
}

// evictDocumentText drops the cached buffer for a closed document so a later
// reopen does not format against the previous session's text.
func (p *Proxy) evictDocumentText(uri string) {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  delete(p.documentText, uri)
}

// cachedDocumentText returns the cached buffer text for uri and whether an
// entry was present.
func (p *Proxy) cachedDocumentText(uri string) (string, bool) {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  text, ok := p.documentText[uri]
  if !ok {
    return "", false
  }
  return text.String(), true
}

// cachedLinePrefix returns the cached text between the start of a position's
// line and the position. Unlike cachedDocumentText it does not put an edited
// document together, which a completion request would cost at every keystroke.
func (p *Proxy) cachedLinePrefix(uri string, position lspPositionWire) (string, bool) {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  text, ok := p.documentText[uri]
  if !ok {
    return "", false
  }
  return text.linePrefix(position)
}

// markDocumentDirty records that the editor's text of a document is not the one
// on disk, and withdraws the plugins' findings for it. What else is shown under
// the address stays: the findings of a project do not depend on the unsaved text
// of its configuration.
func (p *Proxy) markDocumentDirty(uri string, version *int) error {
  if !p.markDocumentDirtyURI(uri, version) {
    return nil
  }
  p.writeMu.Lock()
  defer p.writeMu.Unlock()
  p.diagnosticsMu.Lock()
  body := p.publishDiagnosticsBody(uri, version, p.mergedDiagnosticsLocked(uri))
  p.diagnosticsMu.Unlock()
  return WriteFrame(p.editorOut, body)
}

// markDocumentDirtyURI reports whether plugins had findings for the document.
func (p *Proxy) markDocumentDirtyURI(uri string, version *int) bool {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  previous := p.pluginDiagnostics[uri]
  key, dirty := p.dirtyDocuments[uri]
  if !dirty {
    key = editKey(uri)
    p.dirtyDocuments[uri] = key
    p.dirtyEditKeys[key]++
  }
  if version != nil {
    copied := *version
    p.dirtyVersions[uri] = &copied
  } else {
    delete(p.dirtyVersions, uri)
  }
  delete(p.pluginDiagnostics, uri)
  p.forgetUpstreamDiagnosticsLocked(uri)
  delete(p.diagnosticGeneration, uri)
  p.projectDiagnosticGeneration++
  p.revokeEditsLocked(key, uri)
  return len(previous.diagnostics) > 0
}

func (p *Proxy) forgetDirtyLocked(uri string) string {
  key, dirty := p.dirtyDocuments[uri]
  if !dirty {
    return editKey(uri)
  }
  p.dirtyEditKeys[key]--
  if p.dirtyEditKeys[key] == 0 {
    delete(p.dirtyEditKeys, key)
  }
  delete(p.dirtyDocuments, uri)
  delete(p.dirtyVersions, uri)
  return key
}

func (p *Proxy) markDocumentClean(uri string) {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  p.revokeEditsLocked(p.forgetDirtyLocked(uri), "")
}

func (p *Proxy) isDocumentDirty(uri string) bool {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  _, ok := p.dirtyDocuments[uri]
  return ok
}

func (p *Proxy) documentGenerationFor(uri string) *editObservation {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  return p.observeEditLocked(uri)
}

func (p *Proxy) isDocumentCleanAt(generation *editObservation) bool {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  return p.isDocumentCleanAtLocked(generation)
}

func (p *Proxy) isDocumentCleanAtLocked(generation *editObservation) bool {
  return p.dirtyEditKeys[generation.key] == 0 && p.documentGeneration[generation.key][generation]
}

// forgetUpstreamDiagnosticsLocked drops what upstream said about a text that is
// no longer the document's. Its findings of a configuration belong to the
// project instead of a text, and stay on the screen until upstream replaces
// them.
func (p *Proxy) forgetUpstreamDiagnosticsLocked(uri string) {
  if uri != p.projectDiagnosticsURI {
    delete(p.upstreamDiagnostics, uri)
  }
}

// describesUnsavedTextLocked reports whether a publication of upstream still
// holds for a document with unsaved text: it names the version of that text, or
// it is about the configuration of the project, which upstream publishes
// without a version.
func (p *Proxy) describesUnsavedTextLocked(uri string, version *int) bool {
  if version == nil {
    return uri == p.projectDiagnosticsURI
  }
  dirtyVersion := p.dirtyVersions[uri]
  return dirtyVersion != nil && *dirtyVersion == *version
}

func documentTextMatchesDisk(uri string, text string) bool {
  file, ok := filePathFromURI(uri)
  if !ok {
    return false
  }
  disk, err := os.ReadFile(file)
  if err != nil {
    return false
  }
  // Editors commonly strip a leading UTF-8 BOM from the buffer text they send
  // while it stays on disk (or add one the disk lacks). A raw byte compare would
  // then misclassify an unedited file as dirty and suppress plugin diagnostics
  // until the first save, so a single leading BOM is dropped from both sides.
  return strings.TrimPrefix(string(disk), utf8BOM) == strings.TrimPrefix(text, utf8BOM)
}

func filePathFromURI(raw string) (string, bool) {
  parsed, err := url.Parse(raw)
  if err != nil || parsed.Scheme != "file" {
    return "", false
  }
  path := parsed.Path
  // RFC 8089 gives localhost the same local meaning as an absent authority.
  if parsed.Host != "" && !strings.EqualFold(parsed.Host, "localhost") {
    path = "//" + parsed.Host + path
  }
  if path == "" {
    return "", false
  }
  if os.PathSeparator == '\\' && strings.HasPrefix(path, "/") && len(path) >= 3 && path[2] == ':' {
    path = path[1:]
  }
  abs, err := filepath.Abs(path)
  if err != nil {
    return "", false
  }
  return abs, true
}

func (p *Proxy) nextDiagnosticsGenerations(uri string) (uint64, uint64) {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  return p.nextDiagnosticsGenerationsLocked(uri)
}

func (p *Proxy) nextDiagnosticsGenerationsLocked(uri string) (uint64, uint64) {
  p.projectDiagnosticGeneration++
  return p.nextDocumentDiagnosticLocked(uri), p.projectDiagnosticGeneration
}

// nextDocumentDiagnosticLocked issues a session-wide number under diagnosticsMu.
// Zero is the absent request. Reopening a URI after retirement must never reuse
// its first request number, even across the two issuers (#3346).
func (p *Proxy) nextDocumentDiagnosticLocked(uri string) uint64 {
  p.diagnosticSequence++
  if p.diagnosticSequence == 0 {
    p.diagnosticSequence++
  }
  p.diagnosticGeneration[uri] = p.diagnosticSequence
  return p.diagnosticSequence
}

func (p *Proxy) augmentInitializeResult(env Envelope) ([]byte, bool) {
  sourceCommands := p.source.CommandIDs()
  commands := p.advertisedCommandIDs(sourceCommands)
  if env.IsErrorResponse() {
    return nil, false
  }
  var result map[string]any
  if err := json.Unmarshal(env.Result, &result); err != nil {
    return nil, false
  }
  if result == nil {
    return nil, false
  }
  caps, ok := result["capabilities"].(map[string]any)
  if !ok || caps == nil {
    caps = map[string]any{}
    result["capabilities"] = caps
  }
  codeActionProvider := caps["codeActionProvider"]
  p.setUpstreamCodeActionProvider(codeActionProvider)
  codeActionKinds := p.pluginCodeActionKinds()
  changed := false
  if (len(sourceCommands) > 0 || len(codeActionKinds) > 0) && codeActionProvider == nil {
    caps["codeActionProvider"] = pluginCodeActionProviderValue(codeActionKinds)
    changed = true
  } else if codeActionProviderBool, ok := codeActionProvider.(bool); ok && !codeActionProviderBool && (len(sourceCommands) > 0 || len(codeActionKinds) > 0) {
    caps["codeActionProvider"] = pluginCodeActionProviderValue(codeActionKinds)
    changed = true
  } else if provider, ok := codeActionProvider.(map[string]any); ok && len(codeActionKinds) > 0 {
    provider["codeActionKinds"] = mergeCommandIDs(provider["codeActionKinds"], codeActionKinds)
    caps["codeActionProvider"] = provider
    changed = true
  }
  if len(commands) > 0 {
    provider, _ := caps["executeCommandProvider"].(map[string]any)
    if provider == nil {
      provider = map[string]any{}
    }
    provider["commands"] = mergeCommandIDs(provider["commands"], commands)
    caps["executeCommandProvider"] = provider
    changed = true
  }
  // Merge the plugin's trigger characters into tsgo's completionProvider
  // rather than replacing it. tsgo already advertises `.`, `"`, `'`, backtick,
  // `/`, `@`, `<`, and `#`, and that list is what wakes its own completion —
  // substituting a plugin's would silence the compiler's suggestions to make
  // room for a rule's. When upstream advertises nothing, synthesize the
  // provider so the editor asks at all.
  triggers := p.pluginCompletionTriggerCharacters()
  // Record what the editor ends up being told before the merge rewrites it, so a
  // corpus that arrives after this response can tell whether its trigger already
  // reached the client. Recorded on every initialize, including the one where
  // the corpus is still empty.
  p.rememberAdvertisedCompletionTriggers(caps["completionProvider"], triggers)
  if len(triggers) > 0 {
    provider, _ := caps["completionProvider"].(map[string]any)
    if provider == nil {
      provider = map[string]any{}
    }
    provider["triggerCharacters"] = mergeCommandIDs(provider["triggerCharacters"], triggers)
    caps["completionProvider"] = provider
    changed = true
  }
  // Advertise documentFormattingProvider when ttsc owns the document
  // formatter so editors send textDocument/formatting (formatOnSave). The
  // proxy intercepts that method and formats the live buffer, so it forces
  // the capability on even if upstream tsgo already advertised one — tsgo's
  // formatter would otherwise format the on-disk file and lose unsaved edits.
  if p.ownsCommand(formatDocumentCommand) {
    if existing, ok := caps["documentFormattingProvider"].(bool); !ok || !existing {
      caps["documentFormattingProvider"] = true
      changed = true
    }
  }
  if !changed {
    return nil, false
  }
  env.Result, _ = json.Marshal(result)
  body, _ := json.Marshal(env)
  return body, true
}

func (p *Proxy) advertisedCommandIDs(commands []string) []string {
  if p.suppressExecuteCommandProvider || len(commands) == 0 {
    return nil
  }
  out := make([]string, 0, len(commands))
  for _, command := range commands {
    if p.shouldAdvertiseCommandID(command) {
      out = append(out, p.advertisedCommandID(command))
    }
  }
  return out
}

func (p *Proxy) shouldAdvertiseCommandID(command string) bool {
  if p.suppressExecuteCommandProvider || command == "" {
    return false
  }
  _, suppressed := p.suppressedExecuteCommandIDs[command]
  return !suppressed
}

func (p *Proxy) advertisedCommandID(command string) string {
  if p.executeCommandIDPrefix == "" {
    return command
  }
  return p.executeCommandIDPrefix + command
}

func (p *Proxy) rewriteCodeActionCommands(actions []LSPCodeAction) []LSPCodeAction {
  if len(actions) == 0 || p.executeCommandIDPrefix == "" {
    return actions
  }
  rewritten := make([]LSPCodeAction, len(actions))
  for i, action := range actions {
    rewritten[i] = p.rewriteCodeActionCommand(action)
  }
  return rewritten
}

func (p *Proxy) rewriteCodeActionCommand(action LSPCodeAction) LSPCodeAction {
  if action.Command == nil ||
    p.executeCommandIDPrefix == "" ||
    !p.ownsCommand(action.Command.Command) ||
    !p.shouldAdvertiseCommandID(action.Command.Command) {
    return action
  }
  command := *action.Command
  command.Command = p.advertisedCommandID(command.Command)
  action.Command = &command
  return action
}

func commandIDSet(commands []string) map[string]struct{} {
  if len(commands) == 0 {
    return nil
  }
  out := make(map[string]struct{}, len(commands))
  for _, command := range commands {
    if command != "" {
      out[command] = struct{}{}
    }
  }
  return out
}

func pluginCodeActionProviderValue(kinds []string) any {
  if len(kinds) == 0 {
    return true
  }
  return map[string]any{
    "codeActionKinds": mergeCommandIDs(nil, kinds),
  }
}

func (p *Proxy) pluginCodeActionKinds() []string {
  type codeActionKindSource interface {
    CodeActionKinds() []string
  }
  if source, ok := p.source.(codeActionKindSource); ok {
    return source.CodeActionKinds()
  }
  return nil
}

// pluginCompletionHints returns the corpus a plugin published, or nil when the
// source does not offer one.
//
// Optional-interface assertion for the same reason CodeActionKinds uses it: a
// PluginSource that predates this — NullPluginSource included — must keep
// compiling and must contribute nothing rather than break.
//
// The callers only read the corpus, and every completion request needs it, so
// the shipped source lends its published one instead of a copy.
func (p *Proxy) pluginCompletionHints() []LSPCompletionHint {
  if native, ok := p.source.(*NativePluginSource); ok {
    return native.publishedCompletionHints()
  }
  type completionHintSource interface {
    CompletionHints() []LSPCompletionHint
  }
  if source, ok := p.source.(completionHintSource); ok {
    return source.CompletionHints()
  }
  return nil
}

// pluginCompletionTriggerCharacters returns the characters that should wake the
// editor for a plugin hint.
//
// The last character of each After is what the user types to reach the hint, so
// that is what must be advertised. These are MERGED into whatever tsgo already
// advertises, never substituted: tsgo's own list drives its completion, and
// replacing it would silence the compiler's suggestions to make room for a
// plugin's.
func (p *Proxy) pluginCompletionTriggerCharacters() []string {
  hints := p.pluginCompletionHints()
  characters := make([]string, 0, len(hints))
  for _, hint := range hints {
    if hint.After == "" {
      continue
    }
    trigger, _ := utf8.DecodeLastRuneInString(hint.After)
    characters = append(characters, string(trigger))
  }
  return characters
}

// refreshPluginCompletionHints asks the source to rediscover its corpus after an
// editor event that can invalidate it. Optional-interface assertion for the same
// reason pluginCompletionHints uses one: a source with no corpus to refresh —
// NullPluginSource, or one built before this — is simply unaffected.
//
// The call returns immediately; the source owns the scheduling, coalescing, and
// staleness rules, so the editor's notification is never held behind a plugin.
func (p *Proxy) refreshPluginCompletionHints() {
  type completionHintRefresher interface {
    RefreshCompletionHints()
  }
  if source, ok := p.source.(completionHintRefresher); ok {
    source.RefreshCompletionHints()
  }
}

// completionHintsRefreshed runs after the source finishes a corpus refresh.
//
// Items from the new corpus need nothing here: completion reads the corpus per
// request, so a refreshed corpus is live the moment it is stored. Trigger
// characters are the exception. They were merged into the initialize response,
// which the editor has already consumed, and LSP's only way to change them
// afterwards is client/registerCapability — which in VS Code adds a SECOND
// completion provider beside the static one instead of amending it, so every
// item tsgo returns would be offered twice. Rather than corrupt the compiler's
// own list to advertise a character, the proxy says once, per character, that
// this one needs a restart. Everything else about the hint already works: the
// items appear on Ctrl+Space and after any trigger the editor already knows.
func (p *Proxy) completionHintsRefreshed() {
  for _, character := range p.takeUnadvertisedCompletionTriggers() {
    p.reportAsyncError(p.writeLateCompletionTriggerNotice(character))
  }
}

// takeUnadvertisedCompletionTriggers returns the corpus trigger characters the
// editor was never told about, marking each as reported so a later refresh that
// still carries it stays quiet. Nothing is reported before the editor has the
// initialize response, because until then every trigger is still in time.
func (p *Proxy) takeUnadvertisedCompletionTriggers() []string {
  triggers := p.pluginCompletionTriggerCharacters()
  if len(triggers) == 0 {
    return nil
  }
  p.capabilityMu.Lock()
  defer p.capabilityMu.Unlock()
  if !p.initializeAnswered {
    return nil
  }
  var late []string
  for _, character := range triggers {
    if _, advertised := p.advertisedCompletionTriggers[character]; advertised {
      continue
    }
    if _, reported := p.reportedCompletionTriggers[character]; reported {
      continue
    }
    if p.reportedCompletionTriggers == nil {
      p.reportedCompletionTriggers = map[string]struct{}{}
    }
    p.reportedCompletionTriggers[character] = struct{}{}
    late = append(late, character)
  }
  return late
}

// rememberAdvertisedCompletionTriggers records the completion trigger set the
// editor is about to receive: upstream tsgo's characters plus the ones the
// corpus contributed while initialize was in flight. Recorded even when the
// corpus added nothing, because that is exactly the session where a later
// refresh has something new to say.
func (p *Proxy) rememberAdvertisedCompletionTriggers(upstream any, added []string) {
  advertised := map[string]struct{}{}
  if provider, ok := upstream.(map[string]any); ok {
    if existing, ok := provider["triggerCharacters"].([]any); ok {
      for _, value := range existing {
        if character, ok := value.(string); ok && character != "" {
          advertised[character] = struct{}{}
        }
      }
    }
  }
  for _, character := range added {
    if character != "" {
      advertised[character] = struct{}{}
    }
  }
  p.capabilityMu.Lock()
  defer p.capabilityMu.Unlock()
  p.advertisedCompletionTriggers = advertised
  p.initializeAnswered = true
}

// writeLateCompletionTriggerNotice tells the editor's output channel that one
// trigger character arrived too late to be advertised. window/logMessage rather
// than window/showMessage: this is a state the user may want to act on, not an
// interruption of what they are doing.
func (p *Proxy) writeLateCompletionTriggerNotice(character string) error {
  params, err := json.Marshal(map[string]any{
    "type": lspMessageTypeInfo,
    "message": fmt.Sprintf(
      "ttscserver: a plugin now publishes completion after %q, which was not advertised when this session started. "+
        "The items are available on explicit completion (Ctrl+Space); restart the language server to have the editor open them on that character.",
      character,
    ),
  })
  if err != nil {
    return nil
  }
  body, err := json.Marshal(Envelope{JSONRPC: "2.0", Method: methodLogMessage, Params: params})
  if err != nil {
    return nil
  }
  return p.writeEditorFrame(body)
}

func (p *Proxy) setUpstreamCodeActionProvider(value any) {
  provides := true
  if boolValue, ok := value.(bool); ok {
    provides = boolValue
  } else if value == nil {
    provides = false
  }
  p.capabilityMu.Lock()
  defer p.capabilityMu.Unlock()
  p.upstreamCodeActionProvider = provides
}

// residentInvalidator is the optional capability a PluginSource exposes to
// refresh its warm compiler state. Optional-interface assertion for the same
// reason pluginCodeActionKinds uses one: a PluginSource without a resident
// daemon (NullPluginSource, or one built before this) is simply unaffected.
type residentInvalidator interface {
  InvalidateResidentPrograms(...string)
}

func (p *Proxy) residentInvalidator() (residentInvalidator, bool) {
  source, ok := p.source.(residentInvalidator)
  return source, ok
}

// invalidateResidentPluginsForURIs names the documents that changed on disk so
// the daemon updates exactly those files incrementally. Calling it with no URI
// is the deliberate full-reload request for a change the host cannot localize.
func (p *Proxy) invalidateResidentPluginsForURIs(uris ...string) {
  if source, ok := p.residentInvalidator(); ok {
    source.InvalidateResidentPrograms(uris...)
  }
}

type watchedResidentInvalidator interface {
  InvalidateResidentProgramsForWatchedChanges(
    changedURIs []string,
    externalURIs []string,
  )
}

type ownedWatchedResidentInvalidator interface {
  InvalidateResidentProgramsForOwnedWatchedChanges(
    changedURIs []string,
    externalURIs []string,
    externalOwners map[string][]string,
  )
}

func (p *Proxy) invalidateResidentPluginsForWatchedChanges(
  changedURIs []string,
  externalURIs []string,
  externalOwners map[string][]string,
) {
  if source, ok := p.source.(ownedWatchedResidentInvalidator); ok {
    source.InvalidateResidentProgramsForOwnedWatchedChanges(
      changedURIs,
      externalURIs,
      externalOwners,
    )
    return
  }
  if source, ok := p.source.(watchedResidentInvalidator); ok {
    source.InvalidateResidentProgramsForWatchedChanges(
      changedURIs,
      externalURIs,
    )
    return
  }
  p.invalidateResidentPluginsForURIs(changedURIs...)
}

// LSP FileChangeType. Only `changed` names an edit to a file whose place in the
// project is unchanged; created and deleted both reshape the root set, which a
// per-file UpdateProgram cannot express.
const (
  fileChangeTypeCreated = 1
  fileChangeTypeChanged = 2
  fileChangeTypeDeleted = 3
)

// invalidateForWatchedFileChanges refreshes the resident plugin Program for a
// workspace/didChangeWatchedFiles batch, which is the only notification carrying
// an on-disk change to a file the editor does not have open.
//
// A batch the proxy can localize — every entry a plain `changed` event on a file
// that is not project configuration — travels as changed URIs so the daemon
// re-parses just those files. Anything else drops the warm Program wholesale:
// a created or deleted file changes the root set, and a tsconfig/jsconfig edit
// changes the compiler options and the file selection, neither of which a
// per-file update can express. A batch the proxy cannot decode is treated the
// same conservative way, because an unread change is indistinguishable from an
// unlocalizable one.
//
// A deleted document additionally withdraws whatever ttsc last published for it,
// because refreshing the Program alone would leave the findings on screen: an
// open document's content belongs to the client rather than to disk, so the
// compiler has no reason to republish for that URI and trigger the merge that
// would replace them.
func (p *Proxy) invalidateForWatchedFileChanges(env Envelope) error {
  var params struct {
    Changes []struct {
      URI  string `json:"uri"`
      Type *int   `json:"type"`
      echo bool
    } `json:"changes"`
  }
  if len(env.Params) == 0 || json.Unmarshal(env.Params, &params) != nil || params.Changes == nil {
    p.forgetDiskEdits()
    p.invalidateResidentPluginsForURIs()
    p.movePluginState()
    p.refreshPluginCompletionHints()
    p.followOpenDocuments()
    return nil
  }
  if len(params.Changes) == 0 {
    // The editor reported no change; dropping warm state here would throw away
    // the residency the daemon exists to provide for nothing. A corpus refresh
    // is skipped for the same reason and at higher cost: it spawns a sidecar
    // per plugin, each loading its own Program.
    return nil
  }
  // Retire every contradicted save, including later entries after a change
  // already requires a refresh. Otherwise restoring a previous version can
  // look like a duplicate save to the next command (#3376).
  p.diagnosticsMu.Lock()
  if len(p.documentGeneration) != 0 || len(p.savedDocuments) != 0 {
    echoes := make(map[string]bool)
    commands := len(p.documentGeneration[""]) != 0
    for index, change := range params.Changes {
      if change.URI == "" {
        p.savedDocuments = nil
        p.revokeEditsLocked("", "")
        break
      }
      key := editKey(change.URI)
      if saved, ok := p.savedDocuments[key]; ok {
        if change.Type != nil && *change.Type == fileChangeTypeChanged {
          if echoes[key] {
            params.Changes[index].echo = true
            continue
          }
          p.comparingSaves = true
          p.diagnosticsMu.Unlock()
          repeated := saved.matches(change.URI)
          p.diagnosticsMu.Lock()
          if repeated {
            echoes[key] = true
            params.Changes[index].echo = true
            continue
          }
        }
        delete(p.savedDocuments, key)
      }
      if commands || len(p.documentGeneration[key]) != 0 {
        p.revokeEditsLocked(key, "")
      }
      if len(p.documentGeneration) == 0 && len(p.savedDocuments) == 0 {
        break
      }
    }
    p.comparingSaves = false
    if p.editsWaiting != nil {
      close(p.editsWaiting)
      p.editsWaiting = nil
    }
  }
  p.diagnosticsMu.Unlock()
  matchers := p.projectInputMatchers()
  for _, change := range params.Changes {
    if projectInputReloadMatchesChange(matchers, change.URI, change.Type) {
      if err := p.writePluginSelectionChanged(); err != nil {
        return err
      }
      return ErrLSPPluginSelectionChanged
    }
  }
  uris := make([]string, 0, len(params.Changes))
  externalURIs := make([]string, 0, len(params.Changes))
  externalSet := make(map[string]struct{}, len(params.Changes))
  externalOwners := make(map[string][]string, len(params.Changes))
  affectedProjectDiagnosticOwners := map[string]struct{}{}
  allProjectDiagnosticOwners := false
  var deleted []string
  localizable := true
  for _, change := range params.Changes {
    if change.URI != "" && change.Type != nil && *change.Type == fileChangeTypeDeleted {
      deleted = append(deleted, change.URI)
    }
    ownerScope, matched := projectInputOwnerScope(matchers, change.URI)
    if matched {
      ownerScope = projectDiagnosticScopeForWatchedInput(
        change.URI,
        ownerScope,
      )
      externalSet[change.URI] = struct{}{}
      if ownerScope.all {
        allProjectDiagnosticOwners = true
        externalOwners[change.URI] = nil
      } else {
        owners := ownerScope.list()
        externalOwners[change.URI] = owners
        for _, owner := range owners {
          affectedProjectDiagnosticOwners[owner] = struct{}{}
        }
      }
      if externalWatchedChangeRetainsProgram(change.URI, change.Type) {
        externalURIs = append(externalURIs, change.URI)
        uris = append(uris, change.URI)
      } else {
        localizable = false
      }
      continue
    }
    if !watchedFileChangeIsLocalizable(change.URI, change.Type) {
      localizable = false
      continue
    }
    uris = append(uris, change.URI)
  }
  if !localizable || len(uris) == 0 {
    p.invalidateResidentPluginsForURIs()
  } else {
    p.invalidateResidentPluginsForWatchedChanges(
      uris,
      externalURIs,
      externalOwners,
    )
  }
  // A completion corpus projects the whole Program, so it cannot be invalidated
  // per URI the way the resident daemon's is: any reported change can change it,
  // and the findings of every open document. The refresh and the requests of a
  // save already read what the watcher tells of that save.
  moved := false
  for _, change := range params.Changes {
    if change.echo {
      continue
    }
    _, external := externalSet[change.URI]
    if change.URI == "" || external || isProjectConfigURI(change.URI) || watchedURIHasProgramInputExtension(change.URI) {
      moved = true
      p.movePluginState()
      p.refreshPluginCompletionHints()
      break
    }
  }
  if len(externalSet) > 0 {
    p.refreshProjectInputs()
    p.scheduleProjectDiagnosticRefresh(projectDiagnosticOwnerScope{
      all:    allProjectDiagnosticOwners,
      owners: affectedProjectDiagnosticOwners,
    })
  }
  if err := p.withdrawPluginDiagnosticsForDeletedDocument(deleted...); err != nil {
    return err
  }
  if moved {
    p.followOpenDocuments()
  }
  return nil
}

// A watcher can spell a deleted document differently from the compiler.
// Match each pending request and displayed finding once per batch by disk
// key. Clear each displayed URI with its own remaining diagnostics (#3563).
func (p *Proxy) withdrawPluginDiagnosticsForDeletedDocument(uris ...string) error {
  if len(uris) == 0 {
    return nil
  }
  p.writeMu.Lock()
  defer p.writeMu.Unlock()
  p.diagnosticsMu.Lock()
  if len(p.diagnosticGeneration) == 0 && len(p.pluginDiagnostics) == 0 {
    p.diagnosticsMu.Unlock()
    return nil
  }
  deleted := make(map[string]bool, len(uris))
  for _, uri := range uris {
    deleted[editKey(uri)] = true
  }
  for uri := range p.diagnosticGeneration {
    if _, displayed := p.pluginDiagnostics[uri]; !displayed && deleted[editKey(uri)] {
      delete(p.diagnosticGeneration, uri)
    }
  }
  var displayed []string
  for uri, findings := range p.pluginDiagnostics {
    if deleted[editKey(uri)] {
      delete(p.diagnosticGeneration, uri)
      delete(p.pluginDiagnostics, uri)
      if len(findings.diagnostics) != 0 {
        displayed = append(displayed, uri)
      }
    }
  }
  p.diagnosticsMu.Unlock()
  sort.Strings(displayed)
  for _, uri := range displayed {
    p.diagnosticsMu.Lock()
    body := p.publishDiagnosticsBody(uri, nil, p.mergedDiagnosticsLocked(uri))
    p.diagnosticsMu.Unlock()
    if err := WriteFrame(p.editorOut, body); err != nil {
      return err
    }
  }
  return nil
}

// watchedFileChangeIsLocalizable reports whether one watched-file entry can be
// delivered to the resident daemon as a changed URI, rather than forcing it to
// drop the warm Program and reload.
func watchedFileChangeIsLocalizable(uri string, changeType *int) bool {
  if uri == "" || changeType == nil {
    return false
  }
  switch *changeType {
  case fileChangeTypeChanged:
    // A configuration edit can change the compiler options and the selected root
    // files at once, which is not a single-file update however it is spelled.
    return !isProjectConfigURI(uri)
  case fileChangeTypeCreated, fileChangeTypeDeleted:
    // The root set moved, which tsgo's per-file UpdateProgram cannot express.
    return false
  default:
    // A FileChangeType outside the enum LSP defines.
    return false
  }
}

type projectInputMatcher interface {
  ProjectInputMatchesURI(string) bool
}

type projectInputReloadMatcher interface {
  ProjectInputReloadMatchesURI(string) bool
}

type projectInputReloadChangeMatcher interface {
  ProjectInputReloadMatchesChange(string, *int) bool
}

type projectInputOwnerMatcher interface {
  ProjectInputOwnersForURI(string) []string
}

type projectDiagnosticOwnerScope struct {
  all    bool
  owners map[string]struct{}
}

func projectDiagnosticScopeForWatchedInput(
  uri string,
  scope projectDiagnosticOwnerScope,
) projectDiagnosticOwnerScope {
  if watchedURIHasProgramInputExtension(uri) {
    return projectDiagnosticOwnerScope{all: true}
  }
  return scope
}

func (scope projectDiagnosticOwnerScope) list() []string {
  owners := make([]string, 0, len(scope.owners))
  for owner := range scope.owners {
    owners = append(owners, owner)
  }
  sort.Strings(owners)
  return owners
}

// projectInputMatchers is what matches one batch of changes: a view that asks
// the filesystem each question once, or the source itself when it has none.
func (p *Proxy) projectInputMatchers() any {
  if source, ok := p.source.(interface{ projectInputView() *projectInputView }); ok {
    return source.projectInputView()
  }
  return p.source
}

func projectInputOwnerScope(
  matchers any,
  uri string,
) (projectDiagnosticOwnerScope, bool) {
  if source, ok := matchers.(projectInputOwnerMatcher); ok {
    owners := source.ProjectInputOwnersForURI(uri)
    if len(owners) != 0 {
      scope := projectDiagnosticOwnerScope{owners: map[string]struct{}{}}
      for _, owner := range owners {
        scope.owners[owner] = struct{}{}
      }
      return scope, true
    }
  }
  source, ok := matchers.(projectInputMatcher)
  if !ok || !source.ProjectInputMatchesURI(uri) {
    return projectDiagnosticOwnerScope{}, false
  }
  return projectDiagnosticOwnerScope{all: true}, true
}

func projectInputReloadMatchesChange(
  matchers any,
  uri string,
  changeType *int,
) bool {
  if source, ok := matchers.(projectInputReloadChangeMatcher); ok {
    return source.ProjectInputReloadMatchesChange(uri, changeType)
  }
  source, ok := matchers.(projectInputReloadMatcher)
  return ok && source.ProjectInputReloadMatchesURI(uri)
}

func (p *Proxy) writePluginSelectionChanged() error {
  p.pluginSelectionChangeOnce.Do(func() {
    body, err := json.Marshal(Envelope{
      JSONRPC: "2.0",
      Method:  methodPluginSelectionChanged,
      Params:  json.RawMessage(`{"reason":"projectInputChanged"}`),
    })
    if err == nil {
      err = p.writeEditorFrame(body)
    }
    p.pluginSelectionChangeErr = err
  })
  return p.pluginSelectionChangeErr
}

func (p *Proxy) refreshProjectInputs() {
  type projectInputRefresher interface {
    RefreshProjectInputs()
  }
  if source, ok := p.source.(projectInputRefresher); ok {
    source.RefreshProjectInputs()
  }
}

type projectDiagnosticsSource interface {
  ProjectDiagnostics() *LSPProjectDiagnostics
}

type ownedProjectDiagnosticsSource interface {
  ProjectDiagnosticsForOwners([]string) projectDiagnosticsRefreshResult
}

// scheduleProjectDiagnosticRefresh debounces external-input events and
// invalidates the prior generation immediately. One in-flight computation may
// finish, but its generation can no longer publish after a newer event.
func (p *Proxy) scheduleProjectDiagnosticRefresh(
  scope projectDiagnosticOwnerScope,
) {
  if _, owned := p.source.(ownedProjectDiagnosticsSource); !owned {
    if _, legacy := p.source.(projectDiagnosticsSource); !legacy {
      return
    }
  }
  if !scope.all && len(scope.owners) == 0 {
    if _, owned := p.source.(ownedProjectDiagnosticsSource); !owned {
      return
    }
  }
  // Generation ownership and pending scope form one transaction. Resume uses
  // the same diagnostics -> refresh lock order, so neither path can overwrite
  // the other's newer pending generation between the two assignments.
  p.diagnosticsMu.Lock()
  p.projectRefreshMu.Lock()
  p.projectDiagnosticGeneration++
  generation := p.projectDiagnosticGeneration
  p.pendingProjectDiagnosticGeneration = generation
  p.projectDiagnosticRefreshPending = true
  if scope.all {
    p.pendingProjectDiagnosticAllOwners = true
    p.pendingProjectDiagnosticOwners = nil
  } else if !p.pendingProjectDiagnosticAllOwners {
    if p.pendingProjectDiagnosticOwners == nil {
      p.pendingProjectDiagnosticOwners = map[string]struct{}{}
    }
    for owner := range scope.owners {
      p.pendingProjectDiagnosticOwners[owner] = struct{}{}
    }
  }
  p.armProjectDiagnosticRefreshLocked()
  p.projectRefreshMu.Unlock()
  p.diagnosticsMu.Unlock()
}

func (p *Proxy) armProjectDiagnosticRefreshLocked() {
  if p.projectRefreshTimer != nil {
    p.projectRefreshTimer.Stop()
  }
  p.projectRefreshTimer = time.AfterFunc(60*time.Millisecond, func() {
    p.projectDiagnosticsRefresh.schedule(
      p.refreshProjectDiagnostics,
    )
  })
}

func (p *Proxy) pendingProjectDiagnosticScopeLocked() projectDiagnosticOwnerScope {
  scope := projectDiagnosticOwnerScope{
    all:    p.pendingProjectDiagnosticAllOwners,
    owners: map[string]struct{}{},
  }
  for owner := range p.pendingProjectDiagnosticOwners {
    scope.owners[owner] = struct{}{}
  }
  return scope
}

func (p *Proxy) recordPendingProjectDiagnosticOwnersRefreshed(
  generation uint64,
  refreshed map[string]struct{},
) bool {
  p.projectRefreshMu.Lock()
  defer p.projectRefreshMu.Unlock()
  if !p.projectDiagnosticRefreshPending ||
    generation < p.pendingProjectDiagnosticGeneration ||
    p.pendingProjectDiagnosticAllOwners ||
    len(p.pendingProjectDiagnosticOwners) == 0 {
    return false
  }
  for owner := range refreshed {
    delete(p.pendingProjectDiagnosticOwners, owner)
  }
  return len(p.pendingProjectDiagnosticOwners) == 0
}

func (p *Proxy) refreshProjectDiagnostics(uint64) {
  p.projectRefreshMu.Lock()
  generation := p.pendingProjectDiagnosticGeneration
  pending := p.projectDiagnosticRefreshPending
  scope := p.pendingProjectDiagnosticScopeLocked()
  p.projectRefreshMu.Unlock()
  if !pending {
    return
  }
  if p.hasDirtyDocuments() {
    return
  }
  refresh := projectDiagnosticsRefreshResult{complete: true}
  if source, ok := p.source.(ownedProjectDiagnosticsSource); ok {
    owners := scope.list()
    if scope.all {
      owners = nil
    }
    refresh = source.ProjectDiagnosticsForOwners(owners)
  } else if source, ok := p.source.(projectDiagnosticsSource); ok {
    refresh.publication = source.ProjectDiagnostics()
    refresh.complete =
      refresh.publication != nil && refresh.publication.URI != ""
    refresh.selected = 1
  } else {
    return
  }
  if refresh.selected == 0 {
    if refresh.complete {
      p.completePendingProjectDiagnosticRefresh(generation)
    }
    return
  }
  if refresh.publication == nil || refresh.publication.URI == "" {
    return
  }
  // The editor can retain a project diagnostic from before this proxy
  // generation. An external-input refresh therefore publishes an explicit
  // empty replacement even when the in-process cache was already empty.
  writeResult, err := p.writeProjectDiagnosticsIfCurrent(
    refresh.publication,
    generation,
    true,
  )
  p.reportAsyncError(err)
  if err != nil || p.hasDirtyDocuments() {
    return
  }
  if writeResult.frameWritten {
    ownersComplete :=
      !scope.all &&
        p.recordPendingProjectDiagnosticOwnersRefreshed(
          generation,
          refresh.refreshed,
        )
    if refresh.complete || ownersComplete {
      p.completePendingProjectDiagnosticRefresh(generation)
    }
    return
  }
  // A document diagnostics request may have advanced the project generation
  // without publishing project diagnostics, for example when parse diagnostics
  // caused the sidecar to omit its project result. Retain and rerun the direct
  // refresh instead of treating that rejected write as a successful clear.
  if !writeResult.accepted {
    p.resumePendingProjectDiagnosticRefresh()
  }
}

func (p *Proxy) completePendingProjectDiagnosticRefresh(generation uint64) {
  p.projectRefreshMu.Lock()
  defer p.projectRefreshMu.Unlock()
  if !p.projectDiagnosticRefreshPending ||
    generation < p.pendingProjectDiagnosticGeneration {
    return
  }
  p.projectDiagnosticRefreshPending = false
  p.pendingProjectDiagnosticAllOwners = false
  p.pendingProjectDiagnosticOwners = nil
  if p.projectRefreshTimer != nil {
    p.projectRefreshTimer.Stop()
    p.projectRefreshTimer = nil
  }
}

func (p *Proxy) stopProjectDiagnosticRefresh() {
  p.projectRefreshMu.Lock()
  defer p.projectRefreshMu.Unlock()
  if p.projectRefreshTimer != nil {
    p.projectRefreshTimer.Stop()
    p.projectRefreshTimer = nil
  }
  p.projectDiagnosticRefreshPending = false
  p.pendingProjectDiagnosticAllOwners = false
  p.pendingProjectDiagnosticOwners = nil
  p.projectDiagnosticsRefresh.close()
}

func (p *Proxy) resumePendingProjectDiagnosticRefresh() {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  if len(p.dirtyDocuments) != 0 {
    return
  }
  p.projectRefreshMu.Lock()
  defer p.projectRefreshMu.Unlock()
  if p.projectDiagnosticRefreshPending {
    p.projectDiagnosticGeneration++
    p.pendingProjectDiagnosticGeneration = p.projectDiagnosticGeneration
    p.armProjectDiagnosticRefreshLocked()
  }
}

func (p *Proxy) hasDirtyDocuments() bool {
  p.diagnosticsMu.Lock()
  defer p.diagnosticsMu.Unlock()
  return len(p.dirtyDocuments) > 0
}

func externalWatchedChangeRetainsProgram(
  uri string,
  changeType *int,
) bool {
  if uri == "" || changeType == nil || isProjectConfigURI(uri) {
    return false
  }
  if _, ok := filePathFromURI(uri); !ok {
    return false
  }
  switch *changeType {
  case fileChangeTypeChanged:
    // Package metadata changes module resolution without changing the declared
    // input population. Ordinary data JSON remains a warm external update.
    return !watchedURIIsPackageJSON(uri)
  case fileChangeTypeCreated, fileChangeTypeDeleted:
    // A declared path may also satisfy a compiler root, module resolution, or
    // another compiler-recognized extension. Only those membership changes
    // cold-load the Program; data-only topology remains safely localizable.
    return !watchedURIHasProgramInputExtension(uri)
  default:
    return false
  }
}

func watchedURIIsPackageJSON(uri string) bool {
  location, ok := filePathFromURI(uri)
  return ok && strings.EqualFold(filepath.Base(location), "package.json")
}

func watchedURIHasProgramInputExtension(uri string) bool {
  // A literal file suffix can rule out a Program input without allocating
  // a parsed URL per data file. Resolve escapes, queries and path cleanup
  // through the same native path conversion as every positive match.
  if strings.HasPrefix(uri, "file:///") && !strings.ContainsAny(uri, "?#") {
    ext := filepath.Ext(uri)
    if len(ext) > 1 && !strings.Contains(ext, "%") && !strings.HasSuffix(ext, " ") && !isProgramInputExtension(ext) {
      return false
    }
  }
  location, ok := filePathFromURI(uri)
  return ok && isProgramInputExtension(filepath.Ext(location))
}

func isProgramInputExtension(ext string) bool {
  // Compare without allocating a lowercase copy per scoped URI (#3349).
  // Source suffixes are ASCII. JSON has always accepted Unicode folds too.
  switch len(ext) {
  case 3:
    return strings.EqualFold(ext, ".ts") || strings.EqualFold(ext, ".js")
  case 4:
    return strings.EqualFold(ext, ".tsx") || strings.EqualFold(ext, ".mts") || strings.EqualFold(ext, ".cts") ||
      strings.EqualFold(ext, ".jsx") || strings.EqualFold(ext, ".mjs") || strings.EqualFold(ext, ".cjs")
  default:
    return strings.EqualFold(ext, ".json")
  }
}

// isProjectConfigURI reports whether uri names a TypeScript project
// configuration file — `tsconfig.json`, `jsconfig.json`, and the
// `tsconfig.<name>.json` spellings the VS Code client watches. Such an edit can
// change the compiler options and the root file set at once, so it is never
// localizable to a single source file.
func isProjectConfigURI(uri string) bool {
  path := uri
  if parsed, err := url.Parse(uri); err == nil && parsed.Path != "" {
    path = parsed.Path
  }
  name := strings.ToLower(path)
  if index := strings.LastIndexAny(name, "/\\"); index >= 0 {
    name = name[index+1:]
  }
  if !strings.HasSuffix(name, ".json") {
    return false
  }
  return strings.HasPrefix(name, "tsconfig") || strings.HasPrefix(name, "jsconfig")
}

// shutdownResidentPlugins kills any resident plugin daemons on server teardown.
// The children also exit on their own when the parent closes their stdin at
// process exit, so this is the graceful path, not the only one.
func (p *Proxy) shutdownResidentPlugins() {
  p.sourceCloseOnce.Do(func() {
    // Release source-held references to this completed proxy. A callback
    // already copied by an in-flight refresh may still finish independently.
    if observed, ok := p.source.(completionHintObserverSource); ok {
      observed.SetCompletionHintsObserver(nil)
    }
    if observed, ok := p.source.(projectInputObserverSource); ok {
      observed.SetProjectInputsObserver(nil)
    }
    if source, ok := p.source.(io.Closer); ok {
      _ = source.Close()
      return
    }
    type residentShutdown interface{ shutdownResidents() }
    if source, ok := p.source.(residentShutdown); ok {
      source.shutdownResidents()
    }
  })
}

func mergeCommandIDs(existing any, additions []string) []string {
  seen := map[string]struct{}{}
  out := make([]string, 0, len(additions))
  switch list := existing.(type) {
  case []any:
    for _, value := range list {
      if id, ok := value.(string); ok && id != "" {
        seen[id] = struct{}{}
        out = append(out, id)
      }
    }
  case []string:
    for _, id := range list {
      if id != "" {
        seen[id] = struct{}{}
        out = append(out, id)
      }
    }
  }
  for _, id := range additions {
    if id == "" {
      continue
    }
    if _, ok := seen[id]; ok {
      continue
    }
    seen[id] = struct{}{}
    out = append(out, id)
  }
  return out
}

func (p *Proxy) rememberUpstreamDiagnosticsLocked(uri string, version *int, diagnostics []json.RawMessage) {
  // A version still guards a late answer even after upstream clears its list.
  if version == nil && len(diagnostics) == 0 {
    delete(p.upstreamDiagnostics, uri)
    return
  }
  p.upstreamDiagnostics[uri] = cachedDiagnostics{
    version:     copyIntPtr(version),
    diagnostics: copyRawDiagnostics(diagnostics),
  }
}

func copyIntPtr(value *int) *int {
  if value == nil {
    return nil
  }
  copied := *value
  return &copied
}

func copyRawDiagnostics(diagnostics []json.RawMessage) []json.RawMessage {
  copied := make([]json.RawMessage, len(diagnostics))
  for i, diagnostic := range diagnostics {
    copied[i] = append(json.RawMessage(nil), diagnostic...)
  }
  return copied
}

// appendCodeActions adds ttsc-owned code actions to a forwarded
// codeAction response. The response body is either an array of actions
// or null; we preserve that shape so editors that special-case null
// keep working. The function refuses to splice into error responses
// (JSON-RPC §5.1 forbids both `result` and `error` on the same frame)
// and into non-array results (the LSP base protocol mandates an array
// or null for codeAction; anything else means upstream returned a
// shape ttsc cannot splice into, so the proxy forwards verbatim
// rather than corrupting it).
func (p *Proxy) appendCodeActions(request context.Context, env Envelope, pending pendingCodeActionRequest) ([]byte, bool) {
  if env.IsErrorResponse() {
    return nil, false
  }
  if !p.isDocumentCleanAt(pending.generation) {
    return nil, false
  }
  trimmed := bytes.TrimSpace(env.Result)
  if len(trimmed) > 0 && trimmed[0] != '[' && !bytes.Equal(trimmed, []byte("null")) {
    return nil, false
  }
  actions := p.sourceCodeActions(request, pending)
  if !p.isDocumentCleanAt(pending.generation) {
    return nil, false
  }
  if len(actions) == 0 {
    return nil, false
  }
  var existing []json.RawMessage
  if len(trimmed) > 0 && !bytes.Equal(trimmed, []byte("null")) {
    _ = json.Unmarshal(trimmed, &existing)
  }
  for _, action := range actions {
    action = p.rewriteCodeActionCommand(action)
    raw, _ := json.Marshal(action)
    existing = append(existing, raw)
  }
  env.Result, _ = json.Marshal(existing)
  body, _ := json.Marshal(env)
  return body, true
}

// writeEditorFrame serializes body under writeMu so concurrent calls from
// pumpEditorToUpstream (local command responses) and pumpUpstreamToEditor
// (forwarded upstream frames) do not interleave partial writes.
func (p *Proxy) writeEditorFrame(body []byte) error {
  p.writeMu.Lock()
  defer p.writeMu.Unlock()
  return WriteFrame(p.editorOut, body)
}

func (p *Proxy) writeUpstreamFrame(body []byte) error {
  p.upstreamWriteMu.Lock()
  defer p.upstreamWriteMu.Unlock()
  return WriteFrame(p.upstreamIn, body)
}

func (p *Proxy) reportAsyncError(err error) {
  if err == nil || errors.Is(err, ErrFrameClosed) || errors.Is(err, context.Canceled) {
    return
  }
  select {
  case p.asyncErrCh <- err:
  default:
  }
}

// writeResult sends a JSON-RPC success response with the given result to
// the editor. A nil result is marshalled as JSON null.
func (p *Proxy) writeResult(id json.RawMessage, result any) error {
  rawResult, _ := json.Marshal(result)
  env := Envelope{JSONRPC: "2.0", ID: id, Result: rawResult}
  body, _ := json.Marshal(env)
  return p.writeEditorFrame(body)
}

func (p *Proxy) writeExecuteCommandResultIfClean(id json.RawMessage, pending pendingExecuteCommandRequest, edit *LSPWorkspaceEdit) error {
  p.lockEditReply(pending.generation)
  defer p.writeMu.Unlock()
  dirty := p.argumentsChangedLocked(pending) || p.workspaceEditTargetsChangedLocked(edit, pending.generation)
  p.releaseEditLocked(pending.generation)
  p.diagnosticsMu.Unlock()
  if dirty || edit == nil {
    return p.writeResultLocked(id, nil)
  }
  return p.writeResultLocked(id, edit)
}

func (p *Proxy) writeExecuteCommandErrorIfClean(id json.RawMessage, pending pendingExecuteCommandRequest, message string) error {
  p.lockEditReply(pending.generation)
  defer p.writeMu.Unlock()
  stale := p.argumentsChangedLocked(pending)
  if !stale && len(pending.generation.changed) != 0 {
    // A failure without a file argument has no narrower set of targets.
    stale = true
    for value := range pending.values {
      if strings.HasPrefix(value, "file://") {
        stale = false
        break
      }
    }
  }
  p.releaseEditLocked(pending.generation)
  p.diagnosticsMu.Unlock()
  if stale {
    return p.writeResultLocked(id, nil)
  }
  return p.writeErrorLocked(id, message)
}

func (p *Proxy) writeResultLocked(id json.RawMessage, result any) error {
  rawResult, _ := json.Marshal(result)
  env := Envelope{JSONRPC: "2.0", ID: id, Result: rawResult}
  body, _ := json.Marshal(env)
  return WriteFrame(p.editorOut, body)
}

// jsonRPCInternalError is the JSON-RPC 2.0 reserved error code for
// "Internal error" (spec §5.1).
const jsonRPCInternalError = -32603

// lspRequestCancelled is the LSP error code of a request the client cancelled.
const lspRequestCancelled = -32800

// writeError sends a JSON-RPC error response to the editor. message is
// embedded verbatim in the error object; callers are responsible for
// keeping it concise and safe to surface in editor UI.
func (p *Proxy) writeError(id json.RawMessage, message string) error {
  p.writeMu.Lock()
  defer p.writeMu.Unlock()
  return p.writeErrorLocked(id, message)
}

func (p *Proxy) writeErrorLocked(id json.RawMessage, message string) error {
  return p.writeErrorCodeLocked(id, jsonRPCInternalError, message)
}

func (p *Proxy) writeErrorCode(id json.RawMessage, code int, message string) error {
  p.writeMu.Lock()
  defer p.writeMu.Unlock()
  return p.writeErrorCodeLocked(id, code, message)
}

func (p *Proxy) writeErrorCodeLocked(id json.RawMessage, code int, message string) error {
  errPayload, _ := json.Marshal(struct {
    Code    int    `json:"code"`
    Message string `json:"message"`
  }{Code: code, Message: message})
  env := Envelope{JSONRPC: "2.0", ID: id, Error: errPayload}
  body, _ := json.Marshal(env)
  return WriteFrame(p.editorOut, body)
}
