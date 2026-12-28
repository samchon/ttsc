package linthost

import (
  "bytes"
  "context"
  "crypto/sha256"
  "encoding/json"
  "errors"
  "fmt"
  "maps"
  "path/filepath"
  "slices"
  "sync"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/bundled"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// lspResidency is what the lsp-serve daemon keeps between its requests: the
// rules, the Programs and the editor's lint state of its one project. The
// daemon owns the value and hands it to every request. The zero value is every
// one-shot verb, which loads for itself and keeps nothing.
type lspResidency struct {
  rules    *residentRuleCache
  programs *residentProgramCache
  editor   *editorLintState
}

func newLSPResidency() lspResidency {
  return lspResidency{
    rules:    &residentRuleCache{},
    programs: newResidentProgramCache(),
    editor:   newEditorLintState(),
  }
}

// editorLintState is the editor's part of the daemon's state. The daemon
// serves one project, so one parse cache and one overlay are enough. A nil
// state is every one-shot verb: those build a fresh engine and read the
// operating system.
//
// Linting and formatting run on two engines. A check state belongs to one
// engine and drops its findings when that engine changes, so each engine has
// a state of its own (#2271). The embedded one belongs to the lint engine.
//
// The overlay is the editor's unsaved text. Fix and format commands borrow the
// resident Program, write their passes into the overlay, and put the previous
// text back before returning. The resident Program does not keep a pass the
// editor has not saved (#2178).
type editorLintState struct {
  LoadedProgramCheckState
  overlay *driver.OverlayFS
  parsed  *shimcompiler.ParsedFileCache
  // overlaid holds the overlay's buffers by the path the editor names.
  overlaid map[string]overlaidBuffer
  // owners selects one buffer for each canonical spelling in the overlay.
  owners map[string]string

  lintEngine *Engine
  lintGen    uint64

  format       LoadedProgramCheckState
  formatEngine *Engine
  formatGen    uint64
  // formatOptions are the format defaults formatEngine was built with. They
  // follow the document's folder, its language and the editor settings, which
  // the generation of the lint config does not cover.
  formatOptions RuleOptionsMap
  // settledFormats holds the texts a format command returned or left alone.
  settledFormats *settledFormats
}

// overlaidBuffer is one buffer with every path the overlay holds it under. A
// linked folder or a Windows 8.3 name gives the Program another spelling than
// the editor's, and the overlay compares spellings (#2391).
type overlaidBuffer struct {
  text  string
  paths []string
}

// followChanges applies the reported changes to the states of both engines.
func (s *editorLintState) followChanges(complete bool, changed []string) {
  s.LoadedProgramCheckState.followChanges(complete, changed)
  s.format.followChanges(complete, changed)
}

// lspCommandWork is one command's copy, load and per-pass parse counts. A
// command on a Program counts the parses behind each writing pass, and one that
// formats a text alone the parse in front of every pass.
type lspCommandWork struct {
  Copied int
  Loads  int
  Parsed []int
}

func (w *lspCommandWork) copyFile() {
  if w != nil {
    w.Copied++
  }
}

func (w *lspCommandWork) load() {
  if w != nil {
    w.Loads++
  }
}

func (w *lspCommandWork) parsed(n int) {
  if w != nil {
    w.Parsed = append(w.Parsed, n)
  }
}

// cascadePass is the program update that followed one writing pass.
type cascadePass struct {
  Parsed  int
  Loads   int
  Updates int
}

func newEditorLintState() *editorLintState {
  return &editorLintState{
    overlay:        driver.NewOverlayFS(osvfs.FS()),
    parsed:         shimcompiler.NewParsedFileCache(),
    overlaid:       map[string]overlaidBuffer{},
    owners:         map[string]string{},
    settledFormats: newSettledFormats(),
  }
}

// loadOptions lets a load read the overlay and take the files the daemon
// parsed before.
func (s *editorLintState) loadOptions(options loadProgramOptions) loadProgramOptions {
  if s == nil {
    return options
  }
  options.fs = s.overlay
  options.recordEditorDocuments = true
  if options.parsedFiles == nil {
    options.parsedFiles = s.parsed
  }
  return options
}

// loadEditorRules loads the project's rules and, inside the daemon, the
// generation that lets an engine be kept while they stand. A generation of
// zero proves nothing, so an engine built from it serves one request.
func loadEditorRules(opts *lspCommandOptions, format bool) (RuleResolver, uint64, error) {
  var rules RuleResolver
  var generation uint64
  var err error
  if memo := opts.resident.rules; memo == nil {
    rules, err = loadRules(opts.pluginsJSON, opts.cwd, opts.tsconfig)
  } else {
    rules, generation, err = memo.acquire(opts.pluginsJSON, opts.cwd, opts.tsconfig)
  }
  rules, err = orFormatDefaults(rules, err, format)
  return rules, generation, err
}

// orFormatDefaults lets a format request run without a lint config, because the
// documented format defaults need none. Every other load error stands.
func orFormatDefaults(rules RuleResolver, err error, format bool) (RuleResolver, error) {
  if format && errors.Is(err, errNoLintConfigFile) {
    return RuleConfig{}, nil
  }
  return rules, err
}

// lintEngineFor returns the daemon's lint engine for this generation of rules,
// or a fresh engine outside the daemon and without a proved generation.
func (s *editorLintState) lintEngineFor(rules RuleResolver, generation uint64, cwd string) *Engine {
  if s == nil || generation == 0 {
    return newDocumentEngine(rules, false, cwd)
  }
  if s.lintEngine == nil || s.lintGen != generation {
    s.lintEngine = newDocumentEngine(rules, false, cwd)
    s.lintGen = generation
  }
  return s.lintEngine
}

// formatEngineFor returns the engine that formats target. The daemon keeps one
// while both the rules and the format defaults of the document stand.
//
// target is the editor's document even when cwd is a temporary copy, because
// the defaults follow the settings beside the document.
func (s *editorLintState) formatEngineFor(rules RuleResolver, generation uint64, target string, cwd string) (*Engine, error) {
  resolver, err := newFormatCommandResolver(rules, filepath.Dir(target), vscodeLanguageID(target))
  if err != nil {
    return nil, err
  }
  if s == nil || generation == 0 {
    return newDocumentEngine(resolver, true, cwd), nil
  }
  if s.formatEngine == nil || s.formatGen != generation ||
    !equalRuleOptions(s.formatOptions, resolver.defaultOptions) {
    s.formatEngine = newDocumentEngine(resolver, true, cwd)
    s.formatGen = generation
    s.formatOptions = resolver.defaultOptions
  }
  return s.formatEngine, nil
}

func equalRuleOptions(left, right RuleOptionsMap) bool {
  return maps.EqualFunc(left, right, func(a, b json.RawMessage) bool {
    return bytes.Equal(a, b)
  })
}

func newDocumentEngine(rules RuleResolver, format bool, cwd string) *Engine {
  engine := newEngineWithResolver(rules, format)
  engine.SetCurrentDirectory(cwd)
  return engine
}

// commandEngine returns the rules and the engine of a fix or format command on
// target.
func commandEngine(opts *lspCommandOptions, target string) (RuleResolver, *Engine, error) {
  format := opts.command == commandFormatDocument
  rules, generation, err := loadEditorRules(opts, format)
  if err != nil {
    return nil, nil, err
  }
  if !format {
    engine := opts.resident.editor.lintEngineFor(rules, generation, opts.cwd)
    return rules, engine, engine.ConfigError()
  }
  engine, err := opts.resident.editor.formatEngineFor(rules, generation, target, opts.cwd)
  if err != nil {
    return nil, nil, err
  }
  return rules, engine, engine.ConfigError()
}

// bindEditorCycle attaches the file cache, project results and dependency graph
// the daemon keeps for one of its two engines. The returned function detaches
// them. Outside the daemon it is a no-op.
func (s *editorLintState) bindEditorCycle(prog *program, engine *Engine, format bool) func() {
  if s == nil || prog == nil || engine == nil {
    return func() {}
  }
  state := &s.LoadedProgramCheckState
  if format {
    state = &s.format
  }
  state.prepareLintCycle(prog, engine, nil)
  return func() { state.finishLintCycle(prog) }
}

// syncOverlays makes the resident overlay match the editor's dirty buffers.
// A buffer whose text is already parsed does not build a generation. A path
// the Program never queried stays on the overlay for the next load.
//
// held names further dirty buffers whose text an earlier request brought. The
// result is false when one of them is not here, so its text is missing. The
// cached programs follow their sources and the documents they resolved with.
func (s *editorLintState) syncOverlays(programs *residentProgramCache, overlays []serveOverlay, held ...string) bool {
  if s == nil || s.overlay == nil {
    return false
  }
  want := make(map[string]string, len(overlays)+len(held))
  complete := true
  for _, uri := range held {
    path, err := filePathFromURI(uri)
    if err != nil || path == "" {
      continue
    }
    buffer, known := s.overlaid[path]
    if !known {
      complete = false
      continue
    }
    want[path] = buffer.text
  }
  for _, item := range overlays {
    path, err := filePathFromURI(item.URI)
    if err != nil || path == "" {
      continue
    }
    want[path] = item.Text
  }
  var changed []string
  for path := range s.overlaid {
    if _, keep := want[path]; !keep {
      changed = append(changed, s.discard(path)...)
    }
  }
  discarded := len(changed) != 0
  for path, text := range want {
    held, known := s.overlaid[path]
    if known && held.text == text {
      if discarded {
        // A discarded owner may have shadowed any surviving buffer.
        s.publishBuffer(path, held)
      }
      continue
    }
    var spellings []string
    if !known {
      spellings = programs.spellings(path)
    }
    changed = append(changed, s.hold(path, text, spellings)...)
  }
  if len(changed) == 0 || programs == nil {
    return complete
  }
  applied := programs.applyKnownSources(changed)
  if len(applied) > 0 {
    s.followChanges(true, applied)
  }
  return complete
}

// heldText returns the unsaved text of the document at uri, and false when the
// daemon holds none.
func (s *editorLintState) heldText(uri string) (string, bool) {
  path, err := filePathFromURI(uri)
  if s == nil || err != nil {
    return "", false
  }
  held, known := s.overlaid[path]
  return held.text, known
}

// hold returns the spellings this buffer supplies. A shadowed edit stays
// available for a later close without replaying the winner's readers.
func (s *editorLintState) hold(path, text string, spellings []string) []string {
  paths := s.overlaid[path].paths
  if len(paths) == 0 {
    paths = []string{path}
  }
  if len(spellings) != 0 {
    paths = append(paths, spellings...)
    slices.Sort(paths[1:])
    paths = slices.Compact(paths)
  }
  held := overlaidBuffer{text: text, paths: paths}
  s.overlaid[path] = held
  return s.publishBuffer(path, held)
}

func (s *editorLintState) overlayKey(path string) string {
  return shimtspath.Canonicalize(vfs.CaseSensitivityOf(s.overlay), shimtspath.NormalizePath(path))
}

// Direct buffers own their spelling. Among equal claims the lexically first
// editor path wins, independently of map iteration or the last edit (#3570).
func (s *editorLintState) publishBuffer(path string, held overlaidBuffer) []string {
  direct := s.overlayKey(path)
  var written []string
  for _, spelling := range held.paths {
    key := s.overlayKey(spelling)
    if owner, taken := s.owners[key]; taken && owner != path {
      own, prior := key == direct, key == s.overlayKey(owner)
      if prior && !own || prior == own && owner < path {
        continue
      }
    }
    s.owners[key] = path
    s.overlay.Set(spelling, held.text)
    if len(held.paths) == 1 {
      return held.paths
    }
    written = append(written, spelling)
  }
  return written
}

// discard removes the buffer of path under every spelling, and returns them.
func (s *editorLintState) discard(path string) []string {
  held := s.overlaid[path]
  delete(s.overlaid, path)
  for _, spelling := range held.paths {
    key := s.overlayKey(spelling)
    if s.owners[key] == path {
      delete(s.owners, key)
      s.overlay.Unset(spelling)
    }
  }
  return held.paths
}

// resetProgramSpellings retires names before a cold load (#3162) and binds
// the buffers to the new sources after a graph replacement (#3570). Report
// only spellings whose effective contents changed.
func (s *editorLintState) resetProgramSpellings(live map[string]*program) []string {
  if s == nil || len(s.overlaid) == 0 {
    return nil
  }
  type previous struct {
    text string
    set  bool
  }
  before := map[string]previous{}
  for path, held := range s.overlaid {
    names := programSpellings(live, path)
    if slices.Equal(held.paths[1:], names) {
      continue
    }
    for _, group := range [][]string{held.paths[1:], names} {
      for _, spelling := range group {
        if _, seen := before[spelling]; !seen {
          text, set := s.overlay.Get(spelling)
          before[spelling] = previous{text, set}
        }
      }
    }
    held.paths = append([]string{path}, names...)
    s.overlaid[path] = held
  }
  if len(before) == 0 {
    return nil
  }
  for spelling := range before {
    delete(s.owners, s.overlayKey(spelling))
    s.overlay.Unset(spelling)
  }
  for path, held := range s.overlaid {
    s.publishBuffer(path, held)
  }
  var changed []string
  for spelling, prior := range before {
    if text, set := s.overlay.Get(spelling); set != prior.set || text != prior.text {
      changed = append(changed, spelling)
    }
  }
  return changed
}

var errOverlayCycle = errors.New("editor buffers repeatedly changed project resolution")

// The buffers stay fixed during acquisition. Their owners identify the
// effective overlay even when a pair of imports alternates between graphs.
// The first change needs no fingerprint. Keep only a digest per later step.
type overlayProgress map[[sha256.Size]byte]struct{}

func (p *overlayProgress) repeated(s *editorLintState) bool {
  if *p == nil {
    *p = overlayProgress{}
    return false
  }
  hash := sha256.New()
  for _, name := range slices.Sorted(maps.Keys(s.owners)) {
    hash.Write([]byte(name))
    hash.Write([]byte{0})
    hash.Write([]byte(s.owners[name]))
    hash.Write([]byte{0})
  }
  var key [sha256.Size]byte
  hash.Sum(key[:0])
  _, seen := (*p)[key]
  (*p)[key] = struct{}{}
  return seen
}

// alignOverlays runs under the cache lock. Applying a newly reached buffer
// can introduce another import, so follow each replacement graph in turn.
func (c *residentProgramCache) alignOverlays(s *editorLintState) bool {
  var progress overlayProgress
  for s != nil {
    dirty := false
    for _, prog := range c.entries {
      if !prog.editorBindings.aligned {
        prog.editorBindings.aligned = true
        dirty = true
      }
    }
    if !dirty {
      return true
    }
    changed := s.resetProgramSpellings(c.entries)
    if len(changed) == 0 {
      return true
    }
    if progress.repeated(s) {
      c.invalidateLocked()
      return false
    }
    if applied := c.applyKnownSourcesLocked(changed); len(applied) != 0 {
      s.followChanges(true, applied)
    }
  }
  return true
}

// spellings returns the names the cached Programs have for the file at path.
func (c *residentProgramCache) spellings(path string) []string {
  if c == nil {
    return nil
  }
  c.mu.Lock()
  defer c.mu.Unlock()
  return programSpellings(c.entries, path)
}

// editorBindings keeps only the additional source spellings, indexed by
// physical file. The compiler's own index covers the physical name itself.
type editorBindings struct {
  aligned bool
  aliases map[string][]string
}

func programSpellings(live map[string]*program, path string) []string {
  if len(live) == 0 {
    return nil
  }
  var target string
  var names []string
  for _, prog := range live {
    if prog.editorBindings.aliases == nil {
      prog.prepareWorkspacePaths()
      aliases := map[string][]string{}
      for _, file := range prog.tsProgram.SourceFiles() {
        if file == nil || bundled.IsBundled(string(file.FileName())) {
          continue
        }
        name := absoluteProjectPath(prog.cwd, string(file.FileName()))
        if physical := prog.resolvePhysicalPath(name); physical != name {
          aliases[physical] = append(aliases[physical], name)
        }
      }
      prog.editorBindings.aliases = aliases
    }
    if target == "" {
      if file := prog.sourceFileByPath(path); file != nil && filepath.Clean(string(file.FileName())) == path {
        target = prog.resolvePhysicalPath(path)
      } else {
        target = realProjectPath(path)
      }
    }
    if target != path && prog.sourceFileByPath(target) != nil {
      names = append(names, target)
    }
    for _, alias := range prog.editorBindings.aliases[target] {
      if alias != path {
        names = append(names, alias)
      }
    }
  }
  slices.Sort(names)
  return slices.Compact(names)
}

// editorDocuments records the queries an overlay can change. Each canonical
// name holds a presence answer until a document read supplies a digest. The
// config keeps its own answers across graph replacements without retaining a
// compiler host. Each replacement releases the previous graph's queries.
type editorDocuments struct {
  sensitivity shimtspath.CaseSensitivity
  files       sync.Map // canonical overlay name -> bool or [sha256.Size]byte
}

// editorDocumentFS observes file queries through a single compiler cache.
type editorDocumentFS struct {
  vfs.FS
  config bool
  reads  *editorDocuments
}

func recordEditorDocuments(fs vfs.FS, config bool) (vfs.FS, *editorDocuments) {
  reads := &editorDocuments{sensitivity: vfs.CaseSensitivityOf(fs)}
  return editorDocumentFS{FS: fs, config: config, reads: reads}, reads
}

func (d *editorDocuments) key(path string) string {
  return shimtspath.Canonicalize(d.sensitivity, shimtspath.NormalizePath(path))
}

// Resolution can skip a candidate without reading it. An unsaved file can
// satisfy that query even though the directory on disk has not changed
// (#3355). A later existence check must keep a recorded document digest.
func (fs editorDocumentFS) FileExists(path shimtspath.RootedFilePath) bool {
  exists := fs.FS.FileExists(path)
  fs.reads.files.LoadOrStore(fs.reads.key(string(path)), exists)
  return exists
}

// Config parsing can open a base under any name. During module resolution
// the source index covers successful code reads. Record misses even when
// the compiler read directly without checking existence first.
func (fs editorDocumentFS) ReadFile(path shimtspath.RootedFilePath) (string, bool) {
  text, ok := fs.FS.ReadFile(path)
  if !ok {
    // A readable overlay also supersedes a failed read after a positive
    // existence check. Every override supplies both presence and text.
    fs.reads.files.Store(fs.reads.key(string(path)), false)
  } else if fs.config || isJSONDocument(string(path)) {
    key := fs.reads.key(string(path))
    previous, _ := fs.reads.files.Load(key)
    if _, recorded := previous.([sha256.Size]byte); !recorded {
      fs.reads.files.Store(key, sha256.Sum256([]byte(text)))
    }
  }
  return text, ok
}

// changedEditorDocument checks only this changed name. A presence probe in
// one phase cannot stand for a content read in the other.
func (p *program) changedEditorDocument(path string) bool {
  if p.editorConfig == nil {
    return false
  }
  name, ok := shimtspath.TryRootedFilePathFromAbsolute(path)
  if !ok {
    return false
  }
  key := p.editorConfig.key(path)
  for _, queries := range []*editorDocuments{p.editorConfig, p.editorModules} {
    before, known := queries.files.Load(key)
    if !known {
      continue
    }
    if present, probe := before.(bool); probe {
      if p.sourceDisk().FileExists(name) != present {
        return true
      }
    } else if text, ok := p.readSource(name); !ok || sha256.Sum256([]byte(text)) != before.([sha256.Size]byte) {
      return true
    }
  }
  return false
}

// applyKnownSources updates cached programs for sources and inputs that
// selected their options or modules, even without a JSON import (#3324).
func (c *residentProgramCache) applyKnownSources(paths []string) []string {
  if c == nil || len(paths) == 0 {
    return nil
  }
  c.mu.Lock()
  defer c.mu.Unlock()
  return c.applyKnownSourcesLocked(paths)
}

func (c *residentProgramCache) applyKnownSourcesLocked(paths []string) []string {
  applied := make([]string, 0, len(paths))
  seen := map[string]struct{}{}
  for key, prog := range c.entries {
    known := make([]string, 0, len(paths))
    for _, path := range paths {
      if prog.sourceFileByPath(path) == nil && !prog.changedEditorDocument(path) {
        continue
      }
      known = append(known, path)
      if _, repeated := seen[path]; !repeated {
        applied = append(applied, path)
        seen[path] = struct{}{}
      }
    }
    if len(known) == 0 {
      continue
    }
    if _, _, ok := prog.applyChangedSources(known, nil); !ok {
      prog.close()
      delete(c.entries, key)
    }
  }
  return applied
}

// lspOverlayCommand runs a fix or format cascade on an overlay over the real
// project. A warm daemon borrows its Program and restores the previous buffer
// before returning, so a pass the editor has not applied does not become the
// resident text. A cold command loads one private Program. Rules that declare
// no cache scope do not use this path: they can read the document from disk,
// and the temporary project is what makes that read see the pass.
func lspOverlayCommand(
  opts *lspCommandOptions,
  target string,
  original string,
  sourceOverlay *string,
  engine *Engine,
) (*lspWorkspaceEdit, int) {
  stderr := opts.stderrWriter()
  start := original
  if sourceOverlay != nil {
    start = *sourceOverlay
  }
  prog, restore, release, code := borrowOverlayProgram(opts, target, start, engine)
  if code != 0 || prog == nil {
    return nil, code
  }
  defer release()
  defer restore()

  maxPasses := maxFixPasses
  if opts.command == commandFormatDocument {
    maxPasses = maxFormatPasses
  }
  state := &LoadedProgramCheckState{}
  converged := false
  for pass := 0; pass < maxPasses; pass++ {
    state.prepareLintCycle(prog, engine, nil)
    targetFile := prog.findSourceFile(target)
    if targetFile == nil {
      state.finishLintCycle(prog)
      fmt.Fprintf(stderr, "@ttsc/lint: LSP %s: target source file %s is not in the program\n", opts.command, target)
      return nil, 2
    }
    // Every pass, saved or dirty: a broken text has only a guessed tree, and a
    // rule's own edit can break one that arrived whole.
    if len(prog.tsProgram.GetSyntacticDiagnostics(context.Background(), targetFile)) > 0 {
      state.finishLintCycle(prog)
      return nil, 0
    }
    findings := filterFindingsForPath(prog.runDocumentWriteScopedCycle(engine, targetFile), target)
    state.finishLintCycle(prog)
    if opts.command == commandFormatDocument {
      findings = filterFormatFindings(findings)
    } else {
      findings = filterLintFindings(findings)
    }
    next, fixed := applyFindingFixesToText(shimast.SourceFileInputText(targetFile), findings)
    if fixed == 0 {
      converged = true
      break
    }
    if err := setCommandText(prog, target, next); err != nil {
      fmt.Fprintf(stderr, "@ttsc/lint: %v\n", err)
      return nil, 2
    }
    before := prog.tsProgram
    prog.applyChange(target)
    if work := opts.process.commands(); work != nil {
      work.parsed(replacedSources(before.SourceFiles(), prog.tsProgram.SourceFiles()))
    }
  }
  if !converged {
    fmt.Fprintf(stderr, "@ttsc/lint: LSP %s cascade did not converge after %d passes\n", opts.command, maxPasses)
    return nil, 2
  }
  file := prog.findSourceFile(target)
  if file == nil {
    return nil, 2
  }
  return workspaceEditForFullDocument(opts.uri, original, shimast.SourceFileInputText(file)), 0
}

// borrowOverlayProgram returns the program a command mutates, a restore that
// puts a borrowed resident program back, and a release for a private program.
func borrowOverlayProgram(
  opts *lspCommandOptions,
  target string,
  start string,
  engine *Engine,
) (prog *program, restore func(), release func(), code int) {
  restore = func() {}
  release = func() {}
  if editor := opts.resident.editor; opts.resident.programs != nil && editor != nil && editor.overlay != nil {
    acquired, diags, _, err := acquireProgram(opts, engine.needsStandalone)
    if err == nil && len(diags) == 0 && acquired != nil && acquired.sourceFS == editor.overlay {
      putBack := acquired.rememberGeneration()
      paths := overlayPathsForProgram(acquired, target)
      type override struct {
        text string
        set  bool
      }
      previous := make([]override, len(paths))
      for i, path := range paths {
        previous[i].text, previous[i].set = editor.overlay.Get(path)
      }
      // The caller cannot defer restoration until this first update returns.
      ready := false
      defer func() {
        if !ready {
          restore()
        }
      }()
      restore = func() {
        for i, path := range paths {
          if previous[i].set {
            editor.overlay.Set(path, previous[i].text)
          } else {
            editor.overlay.Unset(path)
          }
        }
        putBack()
        if ready {
          // The saved text can have moved while the command ran.
          acquired.applyChange(target)
        }
      }
      for _, path := range paths {
        editor.overlay.Set(path, start)
      }
      acquired.applyChange(target)
      ready = true
      return acquired, restore, release, 0
    }
  }
  overlay := driver.NewOverlayFS(osvfs.FS())
  for _, path := range lspOverlaySourcePaths(opts.cwd, target) {
    overlay.Set(path, start)
  }
  opts.process.commands().load()
  loaded, diags, err := loadProgram(opts.cwd, opts.tsconfig, loadProgramOptions{
    fs:               overlay,
    forceNoEmit:      true,
    needsRuleChecker: engine.needsStandalone,
    parsedFiles:      shimcompiler.NewParsedFileCache(),
    projectIdentity:  opts.projectIdentity,
    process:          opts.process,
  })
  if err != nil {
    fmt.Fprintf(opts.stderrWriter(), "@ttsc/lint: %v\n", err)
    return nil, restore, release, 2
  }
  if len(diags) > 0 || loaded == nil {
    if loaded != nil {
      loaded.close()
    }
    return nil, restore, release, 0
  }
  release = loaded.close
  return loaded, restore, release, 0
}

// lspOverlaySourcePaths names the logical target and every alias spelling a
// Program loaded from cwd may use, so an overlay set before the Program exists
// reaches a Windows 8.3 cwd or a linked project root as well as the URI path.
func lspOverlaySourcePaths(cwd string, target string) []string {
  paths := []string{}
  seen := map[string]struct{}{}
  add := func(path string) {
    if path == "" {
      return
    }
    clean := filepath.Clean(path)
    if _, ok := seen[clean]; ok {
      return
    }
    seen[clean] = struct{}{}
    paths = append(paths, clean)
  }
  add(target)
  physicalCwd := realProjectPath(cwd)
  physicalTarget := realProjectPath(target)
  if rel, ok := projectRelativePath(physicalCwd, physicalTarget); ok {
    add(filepath.Join(cwd, rel))
    add(filepath.Join(physicalCwd, rel))
  }
  add(physicalTarget)
  return paths
}

// overlayPathsForProgram pairs a caller spelling with the Program's own source
// spelling when a Windows 8.3 or linked alias makes the two paths differ.
func overlayPathsForProgram(prog *program, path string) []string {
  paths := []string{path}
  if prog != nil {
    if file := prog.findSourceFile(path); file != nil {
      name := filepath.Clean(string(file.FileName()))
      if name != filepath.Clean(path) {
        paths = append(paths, name)
      }
    }
  }
  return paths
}

// setCommandText writes only the temporary compiler view. A spelling with
// an override may belong to another dirty buffer (#3163).
func setCommandText(prog *program, path string, text string) error {
  overlay, ok := prog.sourceFS.(*driver.OverlayFS)
  if !ok || overlay == nil {
    return errOverlayMissing
  }
  for _, entry := range overlayPathsForProgram(prog, path) {
    overlay.Set(entry, text)
  }
  return nil
}

var errOverlayMissing = fmt.Errorf("@ttsc/lint: command program has no overlay filesystem")
