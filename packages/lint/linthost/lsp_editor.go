package linthost

import (
  "context"
  "fmt"
  "path/filepath"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// editorLintState is the one resident lint state of the lsp-serve process.
// The daemon serves one project, so one engine, file cache, project-result
// store, parse cache and overlay are enough. A nil state is every one-shot
// verb: those builds a fresh engine and reads the operating system.
//
// The overlay is the editor's unsaved text. Fix and format commands borrow the
// resident Program, write their passes into the overlay, and put the previous
// text back before returning. The resident Program does not keep a pass the
// editor has not saved (#2178).
type editorLintState struct {
  LoadedProgramCheckState
  overlay  *driver.OverlayFS
  parsed   *shimcompiler.ParsedFileCache
  overlaid map[string]string

  lintEngine   *Engine
  lintGen      uint64
  formatEngine *Engine
  formatGen    uint64
}

// editorLint is installed only by RunLSPServe.
var editorLint *editorLintState

// commandWork collects copy and parse counts for the LSP command under test.
// Production leaves it nil.
var commandWork *lspCommandWork

// lspCommandWork is one command's copy, load and per-pass parse counts.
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

// cascadeObserved receives one entry per CLI fix or format refresh.
// Production leaves it nil.
var cascadeObserved *[]cascadePass

// cascadePass is the program update that followed one writing pass.
type cascadePass struct {
  Parsed  int
  Loads   int
  Updates int
}

func beginEditorLint() {
  editorLint = &editorLintState{
    overlay:  driver.NewOverlayFS(osvfs.FS()),
    parsed:   shimcompiler.NewParsedFileCache(),
    overlaid: map[string]string{},
  }
}

func endEditorLint() {
  editorLint = nil
}

func applyEditorLoadOptions(options loadProgramOptions) loadProgramOptions {
  if editorLint == nil {
    return options
  }
  options.fs = editorLint.overlay
  if options.parsedFiles == nil {
    options.parsedFiles = editorLint.parsed
  }
  return options
}

// engineFor returns the daemon's engine for this resolver generation, or a
// fresh engine outside the daemon and whenever the generation cannot be
// proved. format selects the resolver that includes format defaults.
func engineFor(rules RuleResolver, generation uint64, format bool, cwd string) *Engine {
  if editorLint == nil || generation == 0 {
    return newDocumentEngine(rules, cwd)
  }
  if format {
    if editorLint.formatEngine != nil && editorLint.formatGen == generation {
      return editorLint.formatEngine
    }
    editorLint.formatEngine = newDocumentEngine(rules, cwd)
    editorLint.formatGen = generation
    return editorLint.formatEngine
  }
  if editorLint.lintEngine != nil && editorLint.lintGen == generation {
    return editorLint.lintEngine
  }
  editorLint.lintEngine = newDocumentEngine(rules, cwd)
  editorLint.lintGen = generation
  return editorLint.lintEngine
}

func newDocumentEngine(rules RuleResolver, cwd string) *Engine {
  engine := NewEngineWithResolver(rules)
  engine.SetCurrentDirectory(cwd)
  return engine
}

// loadEditorRules loads the command resolver and, inside the daemon, the
// generation that lets the engine be kept while that resolver stands.
func loadEditorRules(
  pluginsJSON string,
  cwd string,
  tsconfigPath string,
  formatTarget string,
  includeFormatDefaults bool,
) (RuleResolver, uint64, error) {
  if residentRules == nil || editorLint == nil {
    rules, err := loadLSPCommandRules(pluginsJSON, cwd, tsconfigPath, formatTarget, includeFormatDefaults)
    return rules, 0, err
  }
  rules, generation, err := residentRules.acquire(pluginsJSON, cwd, tsconfigPath)
  if err != nil || !includeFormatDefaults {
    return rules, generation, err
  }
  wrapped, err := newFormatCommandResolver(rules, filepath.Dir(formatTarget), vscodeLanguageID(formatTarget))
  return wrapped, generation, err
}

// bindEditorCycle attaches the daemon's file cache, project results and
// dependency graph for one request. The returned function detaches them.
// Outside the daemon it is a no-op.
func bindEditorCycle(prog *program, engine *Engine) func() {
  if editorLint == nil || prog == nil || engine == nil {
    return func() {}
  }
  editorLint.prepareLintCycle(prog, engine, nil)
  return func() { editorLint.finishLintCycle(prog) }
}

// syncOverlays makes the resident overlay match the editor's dirty buffers.
// A buffer whose text is already parsed does not build a generation. A path
// the Program does not contain is kept on the overlay for the next load and
// is not treated as a topology change.
func (s *editorLintState) syncOverlays(overlays []serveOverlay) {
  if s == nil || s.overlay == nil {
    return
  }
  want := make(map[string]string, len(overlays))
  for _, item := range overlays {
    path, err := filePathFromURI(item.URI)
    if err != nil || path == "" {
      continue
    }
    want[path] = item.Text
  }
  var changed []string
  for path := range s.overlaid {
    if _, keep := want[path]; keep {
      continue
    }
    s.overlay.Unset(path)
    delete(s.overlaid, path)
    changed = append(changed, path)
  }
  for path, text := range want {
    if s.overlaid[path] == text {
      continue
    }
    s.overlay.Set(path, text)
    s.overlaid[path] = text
    changed = append(changed, path)
  }
  if len(changed) == 0 || residentPrograms == nil {
    return
  }
  applied := residentPrograms.applyKnownSources(changed)
  if len(applied) > 0 {
    s.followChanges(true, applied)
  }
}

// applyKnownSources updates cached programs for paths they already contain.
// An unknown path stays on the overlay until a load can see it; it does not
// drop the Program the way a config edit does. A buffer of a known file that
// decides resolution, such as an imported package.json, does drop it.
func (c *residentProgramCache) applyKnownSources(paths []string) []string {
  if c == nil || len(paths) == 0 {
    return nil
  }
  c.mu.Lock()
  defer c.mu.Unlock()
  applied := make([]string, 0, len(paths))
  seen := map[string]struct{}{}
  for key, prog := range c.entries {
    known := make([]string, 0, len(paths))
    for _, path := range paths {
      if prog.sourceFileByPath(path) == nil {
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

// noteCopiedFile records one file the temp-workspace command copied.
func noteCopiedFile() {
  commandWork.copyFile()
}

// lspTryOverlayCommand handles a command whose rules all declare a cache
// scope. handled is false when a rule declares none, so the caller keeps the
// temporary project those rules can read.
func lspTryOverlayCommand(
  opts *lspCommandOptions,
  target string,
  original string,
  sourceOverlay *string,
) (*lspWorkspaceEdit, int, bool) {
  stderr := opts.stderrWriter()
  rules, err := loadLSPCommandRules(
    opts.pluginsJSON,
    opts.cwd,
    opts.tsconfig,
    target,
    opts.command == commandFormatDocument,
  )
  if err != nil {
    fmt.Fprintln(stderr, err)
    return nil, 2, true
  }
  engine := newEngineWithResolver(rules, opts.command == commandFormatDocument)
  if err := engine.ConfigError(); err != nil {
    fmt.Fprintln(stderr, err)
    return nil, 2, true
  }
  engine.SetCurrentDirectory(opts.cwd)
  if engine.hasUncacheableRules {
    return nil, 0, false
  }
  edit, code := lspOverlayCommand(opts, target, original, sourceOverlay, engine)
  return edit, code, true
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
    if sourceOverlay != nil && pass == 0 &&
      len(prog.tsProgram.GetSyntacticDiagnostics(context.Background(), targetFile)) > 0 {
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
    if err := setOverlayText(prog, target, next); err != nil {
      fmt.Fprintf(stderr, "@ttsc/lint: %v\n", err)
      return nil, 2
    }
    before := append([]*shimast.SourceFile(nil), prog.tsProgram.SourceFiles()...)
    prog.applyChange(target)
    parsed := 0
    if prog.tsProgram != nil {
      parsed = replacedSources(before, prog.tsProgram.SourceFiles())
    }
    commandWork.parsed(parsed)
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
  if residentPrograms != nil && editorLint != nil && editorLint.overlay != nil {
    acquired, diags, _, err := acquireProgram(opts, engine.needsStandalone)
    if err == nil && len(diags) == 0 && acquired != nil && acquired.sourceFS != nil {
      prev, had := editorLint.overlay.Get(target)
      if err := setOverlayText(acquired, target, start); err != nil {
        return nil, restore, release, 2
      }
      acquired.applyChange(target)
      restore = func() {
        if had {
          _ = setOverlayText(acquired, target, prev)
        } else {
          unsetOverlayText(acquired, target)
        }
        acquired.applyChange(target)
      }
      return acquired, restore, release, 0
    }
  }
  overlay := driver.NewOverlayFS(osvfs.FS())
  for _, path := range lspOverlaySourcePaths(opts.cwd, target) {
    overlay.Set(path, start)
  }
  commandWork.load()
  loaded, diags, err := loadProgram(opts.cwd, opts.tsconfig, loadProgramOptions{
    fs:               overlay,
    forceNoEmit:      true,
    needsRuleChecker: engine.needsStandalone,
    parsedFiles:      shimcompiler.NewParsedFileCache(),
    projectIdentity:  opts.projectIdentity,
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

// setOverlayText stores text for the path the compiler reads. The resident
// overlay and a private program's source filesystem are the same OverlayFS
// the host was loaded over.
func setOverlayText(prog *program, path string, text string) error {
  overlay, ok := prog.sourceFS.(*driver.OverlayFS)
  if !ok || overlay == nil {
    return errOverlayMissing
  }
  for _, entry := range overlayPathsForProgram(prog, path) {
    overlay.Set(entry, text)
  }
  if editorLint != nil && editorLint.overlay == overlay {
    editorLint.overlaid[path] = text
  }
  return nil
}

// unsetOverlayText removes every spelling setOverlayText wrote for path.
func unsetOverlayText(prog *program, path string) {
  if prog == nil {
    return
  }
  overlay, ok := prog.sourceFS.(*driver.OverlayFS)
  if !ok || overlay == nil {
    return
  }
  for _, entry := range overlayPathsForProgram(prog, path) {
    overlay.Unset(entry)
  }
  if editorLint != nil && editorLint.overlay == overlay {
    delete(editorLint.overlaid, path)
  }
}

var errOverlayMissing = fmt.Errorf("@ttsc/lint: command program has no overlay filesystem")
