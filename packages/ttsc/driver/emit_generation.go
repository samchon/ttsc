package driver

import (
  "context"
  "errors"
  "maps"
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"
)

// errReadOnlyProgram refuses a hook that would change a kept Program.
var errReadOnlyProgram = errors.New("driver: linked plugins cannot change a Program loaded with ReadOnly")

// EmitGeneration builds a Program for one emit of p's current state, so a
// resident host can keep p while linked plugins change what they emit
// (samchon/ttsc#2312). p must have been loaded with ReadOnly. The caller closes
// the result before it closes or advances p.
//
// The generation takes p's declaration files, which no plugin may change, and
// parses the project's own sources again unless no linked plugin changes trees.
// Both read each file as the text p was parsed from. So a file that changed
// after p was checked is not written unchecked (samchon/ttsc#2882).
//
// A one-shot build checks the whole Program before its plugins run, and its
// emit then reads what that check resolved: a rewritten specifier no longer
// names the module its import was resolved to. When every tree-changing plugin
// projects source text, the imports are all that must be resolved first, and
// resolveImports does so as in a build without a check. Any other plugin may ask
// more, as noEmitOnError and build information do, and then the whole generation
// is checked before it is returned; CheckedFiles counts those files.
//
// The caller takes the diagnostics from p, whose answer costs only the files an
// edit affects.
//
// @evidence contracts/common.md#principled-implementation The compiler's own checker resolves the unmodified trees before any plugin changes them, the order of a one-shot build.
// @evidence contracts/common.md#clear-and-simple-design One owner builds the disposable generation; the kept Program answers diagnostics and is never emitted.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Plugins qualify by the hooks they implement, not by name, and an unknown hook gets the whole check.
// @evidence contracts/common.md#meaningful-documentation Native prose states ownership, what is shared, and why resolution precedes the plugins.
// @evidence contracts/portability.md#os-neutral-implementation Files come from the kept Program, or through its filesystem and compiler host; no path is interpreted here.
// @evidence contracts/performance.md#efficient-algorithms Each project source is parsed at most once without another disk read. An unknown plugin, noEmitOnError or build information costs a whole check. For a projecting plugin an `import()` call costs a dropped emit, or a check of its file if declarations are written.
// @evidence contracts/performance.md#reuse-equivalent-work Declaration files, options and content mappers of the kept Program serve the generation.
// @evidence contracts/performance.md#bound-retention-and-release-resources Close releases the generation's checker; the kept Program still owns the shared files and mapper processes.
func (p *Program) EmitGeneration() (*Program, error) {
  if p == nil || p.TSProgram == nil {
    return nil, errors.New("driver: nil program")
  }
  if !p.readOnly {
    return nil, errors.New("driver: an emit generation needs a Program loaded with ReadOnly")
  }
  plugins, err := loadLinkedPluginState(p.plugins.cwd, p.plugins.tsconfig, &p.plugins.entries, p.plugins.registry)
  if err != nil {
    return nil, err
  }
  // The preamble hooks ran for p, in this same process environment.
  p.plugins.inputs.mu.Lock()
  plugins.inputs.environment = maps.Clone(p.plugins.inputs.environment)
  p.plugins.inputs.mu.Unlock()

  generation, err := p.newEmitGeneration(plugins, plugins.changesTrees())
  if err != nil {
    return nil, err
  }
  generation.resolveBeforePlugins()
  return generation, nil
}

// A callback can close over the loaded Program. During a mutating check or
// emit, its checker and source accessors must all see the private trees.
func (p *Program) enterPrivateGeneration() (func(), error) {
  generation, err := p.newEmitGeneration(p.plugins, true)
  if err != nil {
    return nil, err
  }
  previous := *p
  *p = *generation
  return func() {
    p.checkerRelease()
    *p = previous
  }, nil
}

// A callback supplied at emit time needs the same source isolation as a
// linked hook. Keep the declaration files shared in either case (#3544).
func (p *Program) newEmitGeneration(plugins linkedPluginState, private bool) (*Program, error) {
  program, host, err := p.parseAgain(private)
  if err != nil {
    return nil, err
  }
  checker, release := program.GetTypeChecker(context.Background())
  generation := &Program{
    TSProgram:      program,
    ParsedConfig:   p.ParsedConfig,
    Checker:        checker,
    checkerRelease: release,
    Host:           host,
    mapped:         p.mapped,
    FS:             p.FS,
    inputObserver:  p.inputObserver,
    SourcePreamble: p.SourcePreamble,
    plugins:        plugins,
  }
  if !private {
    generation.sharedSources = 1
  }
  return generation, nil
}

// parseAgain builds a Program from the texts p was parsed from. A private one
// shares only p's declaration files, which no plugin may change.
func (p *Program) parseAgain(private bool) (*shimcompiler.Program, shimcompiler.CompilerHost, error) {
  host := projectHost(p.hosts, p.plugins.cwd, parsedTexts{FS: p.compilerFS(), program: p.TSProgram})
  lent, endLending := shimcompiler.LendParsedFiles(p.TSProgram, host)
  if private {
    lent = &declarationHost{CompilerHost: host, lent: lent, program: p.TSProgram}
  }
  program, err := createProgramFromConfig(p.ParsedConfig, lent)
  endLending()
  if err != nil {
    return nil, nil, err
  }
  return program, host, nil
}

// resolveBeforePlugins has the checker resolve on the parsed trees what an emit
// after the plugins reads. Files that no check covers are left to
// resolveImports, which every emit runs before the plugins.
func (p *Program) resolveBeforePlugins() {
  options := p.TSProgram.Options()
  if options.NoEmit.IsTrue() || !p.plugins.changesTrees() {
    return
  }
  ctx := context.Background()
  // A report that ends before the semantic stage checks no file, and a one-shot
  // build then resolves only what resolveImports does.
  if len(p.TSProgram.GetConfigFileParsingDiagnostics()) != 0 ||
    len(p.TSProgram.GetSyntacticDiagnostics(ctx, nil)) != 0 ||
    len(p.TSProgram.GetProgramDiagnostics()) != 0 ||
    len(p.TSProgram.GetGlobalDiagnostics(ctx)) != 0 {
    return
  }
  if !p.plugins.projectsSourceText() || options.NoEmitOnError.IsTrue() || p.emitsBuildInfo() {
    for _, file := range p.TSProgram.SourceFiles() {
      if !p.TSProgram.SkipTypeChecking(file, false) {
        p.checkedFiles++
      }
    }
    // The gate of the emit repeats this report after the hooks ran.
    p.wholeDiagnostics, p.wholeDiagnosticsOf = p.compilerDiagnostics(ctx, p.TSProgram), p.TSProgram
    return
  }
  // A declaration names a type by a module that its file imports, and the
  // checker keeps that choice. Asked before the plugins, it chose by imports that
  // a one-shot build no longer sees when it writes the same declaration.
  if options.GetEmitDeclarations() {
    return
  }
  var files []*shimast.SourceFile
  resolved := true
  for _, file := range shimcompiler.SourceFilesToEmit(&pluginEmitHost{program: p.TSProgram, checker: p.Checker}) {
    if !p.TSProgram.SkipTypeChecking(file, false) {
      files = append(files, file)
      resolved = resolveFileImports(p.Checker, file) && resolved
    }
  }
  if resolved {
    return
  }
  // resolveImports would check each file with an `import()` call for the type of
  // that call. JavaScript output needs no such type, so an emit whose output is
  // dropped resolves the imports instead.
  p.TSProgram.Emit(ctx, shimcompiler.EmitOptions{
    TargetSourceFiles: files,
    WriteFile:         func(shimtspath.RootedFilePath, string, *shimcompiler.WriteFileData) error { return nil },
  })
  p.markResolved()
}

// resolveReexports has the declaration emitter mark what every re-export names
// while the trees still hold the specifiers the Program resolved.
//
// The compiler marks a file once, before it first prints its declarations, and
// resolves the module of each `export { … } from` again to do so. After a plugin
// has rewritten that specifier the lookup fails and leaves TS2307 on the
// checker, which noEmitOnError then answers by withholding the build
// (samchon/ttsc#2457).
//
// The caller runs the returned function once the plugins are done. It marks
// what the other exports of those files name, which need no module, so an export
// that a plugin added or removed is judged as the plugin left it.
func (p *Program) resolveReexports() (finish func()) {
  finish = func() {}
  if p.TSProgram == nil || p.Checker == nil {
    return finish
  }
  options := p.TSProgram.Options()
  if options.NoEmit.IsTrue() || !options.GetEmitDeclarations() {
    return finish
  }
  resolver := p.Checker.NewEmitResolver(shimprinter.NewEmitContext())
  factory := shimast.NewNodeFactory(shimast.NodeFactoryHooks{})
  var marked []*shimast.SourceFile
  for file := range p.eachSourceFile {
    if !slices.ContainsFunc(file.Imports(), func(specifier *shimast.Node) bool {
      return specifier.Parent != nil && specifier.Parent.Kind == shimast.KindExportDeclaration
    }) {
      continue
    }
    statements := file.Statements
    file.Statements = factory.NewNodeList(exportStatements(statements.Nodes, true))
    resolver.PrecalculateDeclarationEmitVisibility(file)
    file.Statements = statements
    marked = append(marked, file)
  }
  return func() {
    for _, file := range marked {
      // The compiler has this file as marked. A file of its own holds the rest.
      rest := factory.NewSourceFile(file.ParseOptions(), "", factory.NewNodeList(exportStatements(file.Statements.Nodes, false)), nil)
      resolver.PrecalculateDeclarationEmitVisibility(rest.AsSourceFile())
    }
  }
}

// exportStatements selects the `export … from` statements, or all others. An
// ambient module declaration can hold both, so its own statements stand for it.
func exportStatements(statements []*shimast.Node, reexports bool) []*shimast.Node {
  var selected []*shimast.Node
  for _, statement := range statements {
    if statement.Kind == shimast.KindModuleDeclaration && statement.Name().Kind == shimast.KindStringLiteral {
      if body := statement.Body(); body != nil {
        selected = append(selected, exportStatements(body.Statements(), reexports)...)
      }
      continue
    }
    if (statement.Kind == shimast.KindExportDeclaration && statement.ModuleSpecifier() != nil) == reexports {
      selected = append(selected, statement)
    }
  }
  return selected
}

// changesTrees reports whether a linked hook may change syntax trees in place
// during a build.
func (state linkedPluginState) changesTrees() bool {
  return state.hasBuildHook(func(plugin any) bool {
    _, program := plugin.(ProgramPlugin)
    _, emit := plugin.(EmitTransformPlugin)
    return program || emit
  })
}

// projectsSourceText reports whether every hook changesTrees names also states
// its effect as a source projection. Such a plugin rewrites or removes source
// text and adds no question about types.
func (state linkedPluginState) projectsSourceText() bool {
  return !state.hasBuildHook(func(plugin any) bool {
    if _, emit := plugin.(EmitTransformPlugin); emit {
      return true
    }
    _, program := plugin.(ProgramPlugin)
    _, projection := plugin.(sourceTransformPlugin)
    return program && !projection
  })
}

func (state linkedPluginState) hasBuildHook(matches func(plugin any) bool) bool {
  for index := range state.entries {
    if runs, _ := state.transformScopes.hooks(index); !runs {
      continue
    }
    if plugin, ok := state.pluginAt(index); ok && matches(plugin) {
      return true
    }
  }
  return false
}

// parsedTexts reads each file of a kept Program as the text it was parsed from,
// and every other file from the disk. The compiler can answer a path with the
// file of another one, whose text is not that of the path.
type parsedTexts struct {
  shimvfs.FS
  program *shimcompiler.Program
}

func (fs parsedTexts) ReadFile(path shimtspath.RootedFilePath) (string, bool) {
  if file := fs.program.GetSourceFile(path); file != nil && file.FileName() == path {
    return shimast.SourceFileInputText(file), true
  }
  return fs.FS.ReadFile(path)
}

// declarationHost lends a kept Program's declaration files and parses every
// other file.
type declarationHost struct {
  shimcompiler.CompilerHost
  lent    shimcompiler.CompilerHost
  program *shimcompiler.Program
}

func (h *declarationHost) GetSourceFile(opts shimast.SourceFileParseOptions) *shimast.SourceFile {
  if held := h.program.GetSourceFileByPath(opts.PathKey); held != nil && held.IsDeclarationFile {
    return h.lent.GetSourceFile(opts)
  }
  return h.CompilerHost.GetSourceFile(opts)
}
