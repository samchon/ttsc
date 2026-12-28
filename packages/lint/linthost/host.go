// Bootstrap glue for the @ttsc/lint native binary.
//
// The lint host loads its Program itself instead of through driver.LoadProgram,
// because it observes every file the compiler reads and creates its rule checker
// only when a rule needs one. The pattern is the one of
// website/src/content/docs/development/concepts/tsgo.mdx. What both hosts do in
// the same way is imported from `packages/ttsc/driver` and its packages.
package linthost

import (
  "context"
  "errors"
  "fmt"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "sync/atomic"
  "weak"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/bundled"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  "github.com/microsoft/typescript-go/shim/tsoptions"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/cachedvfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/configoverlay"
)

var programLifecycleSequence atomic.Uint64

// semanticConfigPathEnv is the internal channel that identifies the
// user-authored config behind a generated wrapper.
const semanticConfigPathEnv = driver.SemanticConfigPathEnv

// program bundles the tsgo Program with the parsed config and an optional
// standalone checker for project rules and contributor file rules.
type program struct {
  cwd                   string
  inputObserver         *inputObservationFS
  inputReader           *projectInputReader
  configInputs          []configDependencyFingerprint
  workspaceConfigs      []string
  workspaceOwner        string
  workspaceUnknownRules []string
  // workspaceInputs maps each path workspace ownership consulted to its
  // observation; see consultedWorkspaceInputs.
  workspaceInputs map[string]string
  discovery       *pnpmDiscovery
  ownership       *workspaceOwnership
  importTargets   *importTargets
  // projectResults keeps the consumer's project rule results between the cycles
  // of a resident host; nil elsewhere.
  projectResults   *projectResults
  siblingStates    map[string]*siblingLintState
  reachedSiblings  map[string]struct{}
  affectedFn       func() affectedFileSet
  affectedComputed bool
  affected         affectedFileSet
  tsProgram        *shimcompiler.Program
  parsed           *tsoptions.ParsedCommandLine
  // hosts builds every generation's compiler host and owns the content-mapper
  // processes those hosts share on the TypeScript 7.1 target; close releases it.
  hosts   *shimcompiler.ProjectHosts
  checker *shimchecker.Checker
  // A borrowed checker already belongs to the transform host's Program.
  // File rules use it serially instead of borrowing a second lease.
  borrowedChecker bool
  identity        publicrule.ProjectIdentity
  projectCycle    *projectCycle
  // Resident reuse also requires the exact compiler argument observation.
  argumentIdentity  string
  argumentsReusable bool
  // projectRoots memoizes projectSourceFileNames, which resolves every
  // selected file's path and therefore costs filesystem work. The tsconfig
  // selection cannot change while one program is loaded — a config edit or a
  // new or removed file forces a full reload upstream rather than an
  // applyChange — while every read and every write consults the set at least
  // once per cycle, and a fix or format cascade repeats that per pass. A report
  // that can move a physical path drops it. Filled lazily under the same
  // single-threaded assumption projectCycle already makes, and read-only to its
  // callers.
  projectRoots map[string]struct{}
  // physicalPaths resolves the Program's files across resident cycles while
  // the Program stays alive; cleared on close.
  physicalPaths *physicalPaths
  // fileCache optionally supplies per-file AST lint caching for resident
  // check-serve cycles; nil in one-shot and LSP invocations.
  fileCache *residentFileLintCache
  // cycleMemo optionally shares per-cycle read-only memos across consumer and
  // sibling file passes inside one collectScopedLint invocation; nil outside.
  cycleMemo *cycleMemo
  // parsedFiles is the parse cache the Program was loaded over, which its
  // updates use too; nil outside resident check-serve.
  parsedFiles *shimcompiler.ParsedFileCache
  // lookups is what resolution asked the filesystem for this Program; nil
  // outside resident check-serve, which answers membership questions with it.
  lookups *programLookups
  // The editor can discard a buffer that selected the options or a package
  // entry without ever supplying a source file (#3324). Config reads follow
  // parsed, while module reads follow the current resolution graph.
  editorConfig  *editorDocuments
  editorModules *editorDocuments
  // Only a replacement graph or a moved link changes the names a held
  // editor buffer can supply. Ordinary source edits keep this index.
  editorBindings editorBindings
  // A package manifest can point at an imported document with a different
  // name. Share the reverse lookup while bindings and links hold (#3331).
  manifestAliases driver.ManifestAliases
  // A restored config lookup needs a fresh parse. Graph misses need only
  // a new Program. Match both against the current generation (#3396).
  configLookups shimcompiler.MissedLookups
  missed        shimcompiler.MissedMembers
  // process is the one the Program was loaded for, whose hosts its updates use.
  process *lintProcess
  // sourceFS is the filesystem updates read. Nil reads the operating system.
  // A resident editor sets an overlay so unsaved buffers and in-memory fix
  // passes reach the compiler without a project copy (#2177, #2178).
  sourceFS vfs.FS
  // retainIncremental makes programDiagnostics carry upstream per-file
  // semantic diagnostics from one Program generation to the next, as
  // `tsc --watch` does (#2011). Only resident check-serve sets it: a one-shot
  // load has no next generation to serve.
  retainIncremental bool
  // incremental carries the generation programDiagnostics last answered for and
  // keeps that generation's Program reachable until the next answer starts;
  // close drops it. A request that fails before answering, such as one
  // whose lint config does not load, keeps it, so the next answer still reuses
  // what that generation checked.
  incremental shimcompiler.ResidentDiagnostics
  // checkedFiles counts the files the latest programDiagnostics call
  // type-checked under retainIncremental; a repeated answer checks none.
  checkedFiles int
  // lintedFiles counts the files for which at least one file-rule pass ran in
  // the latest lint cycle.
  lintedFiles int
  // diagnostics is the compiler's sorted whole-Program report for the
  // generation diagnosticsOf names. Upstream skips the semantic stage when
  // asked again after its checking found a global diagnostic, so a
  // generation answers once and repeats that answer.
  diagnostics   []*shimast.Diagnostic
  diagnosticsOf *shimcompiler.Program
}

type loadProgramOptions struct {
  // A resident caller transfers the argument parse it just validated.
  arguments          *compilerArguments
  observeInputs      bool
  forceEmit          bool
  forceNoEmit        bool
  outDir             string
  semanticConfigPath string
  // needsRuleChecker builds the standalone checker with the Program, for a
  // command whose rules are sure to read it. ruleChecker builds a missing one.
  needsRuleChecker bool
  // singleThreaded mirrors `tsgo --singleThreaded`: one checker, serial
  // parse/check/emit.
  singleThreaded bool
  // checkers mirrors `tsgo --checkers`: type-checker pool size. Zero leaves
  // TypeScript-Go's default; ignored when singleThreaded is set.
  checkers int
  // tsgoArgs carries tsgo CLI flags the `ttsc` launcher forwarded (`--strict`,
  // `--target es2020`, …). They are parsed through TypeScript-Go's own
  // command-line parser into a CompilerOptions overlay that wins over the
  // tsconfig, exactly as tsgo's CLI merges them. Nil inherits the launcher
  // transport; an explicit empty slice suppresses it.
  tsgoArgs []string
  // tsgoArgsCwd anchors response and CLI option parsing without changing the
  // Program, rule-input or plugin project root. Inherited argv keeps its paired
  // transport base; an explicit array with no base retains cwd.
  tsgoArgsCwd     string
  projectIdentity publicrule.ProjectIdentity
  // batch opts this load into the compiler's batch-compilation hook when
  // TTSC_BATCH=1 is set. Only one-shot check sets this; resident paths leave it
  // false.
  batch bool
  // parsedFiles is the resident check process's parse cache. The load and
  // every later update of the Program take each file another Program of the
  // process parsed that still reads the same text under the same parse
  // options: the project's own previous generation, as tsc's watch builds its
  // next Program from the files it parsed, and the other projects the process
  // serves. Nil parses every file.
  parsedFiles *shimcompiler.ParsedFileCache
  // recordLookups keeps what the Program asked the filesystem, for a host that
  // answers whether a path outside the Program moves its membership.
  recordLookups bool
  // recordEditorDocuments tracks successful reads outside the source index
  // for the editor's dirty-buffer notifications.
  recordEditorDocuments bool
  // fs is the filesystem the Program and its updates read. Nil uses the
  // operating system. A resident editor passes the overlay that holds unsaved
  // buffers.
  fs vfs.FS
  // configOnly reads the project's configuration and builds no Program. The
  // result knows the selected files and the options, and has nothing to close.
  // Only a caller that parses each file by itself may set it.
  configOnly bool
  // process is the one the command runs in. Nil is a plain load.
  process *lintProcess
}

// loadProgram parses the given tsconfig and builds a Program. When
// needsRuleChecker is set, it also creates a standalone checker for lint rules.
// Mirrors the canonical bootstrap pattern documented in
// website/src/content/docs/development/concepts/tsgo.mdx. Launcher argv keeps its
// own cwd; nil inherits that transport and an empty array suppresses it.
// The forceEmit, forceNoEmit and outDir overrides are merged into the parsed config
// before the program is created so `--noEmit` and friends behave like
// they do in `ttsc check`.
func loadProgram(cwd, tsconfigPath string, options loadProgramOptions) (*program, []*shimast.Diagnostic, error) {
  if !filepath.IsAbs(cwd) {
    abs, err := filepath.Abs(cwd)
    if err != nil {
      return nil, nil, fmt.Errorf("loadProgram: cwd: %w", err)
    }
    cwd = abs
  }
  resolved := tsconfigPath
  if !filepath.IsAbs(resolved) {
    resolved = filepath.Join(cwd, resolved)
  }
  base := options.fs
  if base == nil {
    base = osvfs.FS()
  }
  cwdDir, ok := rootedDirectory(cwd)
  if !ok {
    return nil, nil, fmt.Errorf("loadProgram: cwd is not absolute: %s", cwd)
  }
  // A one-shot check never updates its Program.
  disk := base
  var recorder *shimcompiler.MissedLookupRecorder
  if !options.configOnly && !options.batch {
    recorder = shimcompiler.RecordMissedLookups(disk)
    base = recorder
  }
  var fs vfs.FS = bundled.WrapFS(cachedvfs.From(base))
  fs, resolved, err := configoverlay.Open(fs, cwd, resolved)
  if err != nil {
    return nil, nil, err
  }
  configFile, ok := shimtspath.TryRootedFilePathFromAbsolute(resolved)
  if !ok {
    return nil, nil, fmt.Errorf("loadProgram: tsconfig path is not absolute: %s", resolved)
  }

  var observer *inputObservationFS
  var reader *projectInputReader
  if options.observeInputs {
    observer = newInputObservationFS(fs)
    reader = newProjectInputReader(observer)
    fs = observer
  }
  arguments := options.arguments
  if arguments == nil {
    var err error
    arguments, err = prepareCompilerArguments(cwd, fs, options.tsgoArgs, options.tsgoArgsCwd)
    if err != nil {
      return nil, nil, err
    }
  }
  if len(arguments.diagnostics) > 0 {
    return nil, arguments.diagnostics, nil
  }
  argumentDir := arguments.directory
  commandLine := arguments.commandLine

  // The options the command line spelled out go beside the merged ones, as
  // TypeScript-Go's own command line passes them, so a forwarded reset such as
  // `--declarationDir null` overrides the config instead of vanishing.
  cliOptions := commandLine.CompilerOptions()
  if cliOptions == nil {
    cliOptions = &shimcore.CompilerOptions{}
  }
  var editorConfig, editorModules *editorDocuments
  configFS := fs
  if options.recordEditorDocuments {
    configFS, editorConfig = recordEditorDocuments(fs, true)
  }
  parsed, parseDiags := tsoptions.GetParsedCommandLineOfConfigFile(
    configFile,
    cliOptions,
    tsoptions.CommandLineRawOptions(commandLine),
    tsoptions.NewParseConfigHost(configFS, argumentDir),
    nil,
  )
  if parsed == nil {
    return nil, nil, fmt.Errorf("tsoptions: parsed command line was nil for %s", resolved)
  }
  parseDiags = append(parseDiags, parsed.GetConfigFileParsingDiagnostics()...)
  if len(parseDiags) > 0 {
    return nil, parseDiags, nil
  }
  if len(parsed.Errors) > 0 {
    return nil, parsed.Errors, nil
  }
  parsed, semanticDiags, err := parseSemanticConfig(parsed, options.semanticConfigPath, commandLine, configFS)
  if err != nil {
    return nil, nil, err
  }
  if len(semanticDiags) > 0 {
    return nil, semanticDiags, nil
  }
  if options.forceNoEmit {
    forceNoEmit(parsed)
  }
  if options.forceEmit {
    forceEmit(parsed)
  }
  if options.outDir != "" {
    overrideOutDir(cwdDir, parsed, options.outDir)
  }
  applyThreading(parsed, options.singleThreaded, options.checkers)
  if options.configOnly {
    return &program{cwd: cwd, parsed: parsed}, nil, nil
  }
  var manifests driver.ManifestAliases
  var configLookups shimcompiler.MissedLookups
  if recorder != nil {
    // Rebuilding only the Program leaves the parsed project's extends
    // choices intact, including their package manifests (#3370).
    configLookups = recorder.TakeConfig()
    manifests.Config = configLookups.Manifests
    // The argument directory precedes every response read. Preserve the
    // latter with the config across graph-only rebuilds (#3450).
    for i, path := range arguments.inputs {
      if i != 0 {
        manifests.Config = append(manifests.Config, shimtspath.RootedFilePathFromAbsolute(path))
      }
    }
  }
  // The parsed project decides whether its content mappers run, so the
  // Program's host is built only now, over the same filesystem.
  var lookups *programLookups
  if options.recordLookups {
    lookups = newProgramLookups(fs)
    fs = lookups
  }
  if options.recordEditorDocuments {
    fs, editorModules = recordEditorDocuments(fs, false)
  }
  hosts := options.process.openProjectHosts(parsed)
  // Until construction transfers ownership, even a panic must stop any
  // mappers started while binding or checking the Program (#3219).
  defer func() {
    if hosts != nil {
      _ = hosts.Close()
    }
  }()
  host := hosts.Host(cwdDir, fs, shimtspath.RootedDirectoryPath(bundled.LibPath()))

  var onProgramBound func()
  if options.batch {
    onProgramBound = options.process.beginBatchOnce()
  }

  // Semantic diagnostics and built-in file rules use the Program pool.
  // The standalone checker lets project rules query multiple files in one
  // type graph and preserves the checker shared by contributor file rules.
  tsProgram, constructionErr := shimcompiler.NewProgram(context.Background(), shimcompiler.NewProgramOptions(parsed, options.process.shareParsedFiles(options.parsedFiles, host), true))
  if constructionErr != nil {
    return nil, nil, constructionErr
  }
  if tsProgram == nil {
    return nil, nil, errors.New("compiler.NewProgram returned nil")
  }
  var missed shimcompiler.MissedMembers
  if recorder != nil {
    answers := recorder.Settle()
    manifests.Graph = answers.Manifests
    missed = answers.MembersWithConfig(tsProgram, disk, configLookups)
  }
  if onProgramBound != nil {
    tsProgram.BindSourceFiles()
    onProgramBound()
  }
  var checker *shimchecker.Checker
  if options.needsRuleChecker {
    checker, _ = shimchecker.NewChecker(tsProgram, nil)
  }
  loaded := &program{
    cwd:               cwd,
    inputObserver:     observer,
    inputReader:       reader,
    tsProgram:         tsProgram,
    parsed:            parsed,
    hosts:             hosts,
    checker:           checker,
    identity:          normalizeProjectIdentity(options.projectIdentity, cwd, resolved),
    argumentIdentity:  arguments.identity,
    argumentsReusable: arguments.reusable,
    parsedFiles:       options.parsedFiles,
    lookups:           lookups,
    editorConfig:      editorConfig,
    editorModules:     editorModules,
    configLookups:     configLookups,
    missed:            missed,
    manifestAliases:   manifests,
    process:           options.process,
    sourceFS:          options.fs,
  }
  hosts = nil
  return loaded, nil, nil
}

// shareParsedFiles wraps host over cache, or returns the host of the process
// itself when there is no cache.
func (p *lintProcess) shareParsedFiles(cache *shimcompiler.ParsedFileCache, host shimcompiler.CompilerHost) shimcompiler.CompilerHost {
  host = p.wrapCompilerHost(host)
  if cache == nil {
    return host
  }
  return shimcompiler.ShareParsedFiles(cache, host)
}

// parseSemanticConfig makes the user-authored config the parsed project when
// a generated wrapper extends it from a scratch directory. TypeScript-Go
// anchors resolution, automatic type discovery and the Program's current
// directory at the directory of the config file it parsed, so the wrapper must
// not become the project. The wrapper's merged options, which already carry the
// user config's own options, the overlay and the command line, take
// command-line precedence over a fresh parse of the user config; the command
// line's raw options keep its resets.
func parseSemanticConfig(wrapper *tsoptions.ParsedCommandLine, semanticConfigPath string, commandLine *tsoptions.ParsedCommandLine, fs vfs.FS) (*tsoptions.ParsedCommandLine, []*shimast.Diagnostic, error) {
  configured := strings.TrimSpace(semanticConfigPath)
  if configured == "" {
    return wrapper, nil, nil
  }
  if !filepath.IsAbs(configured) {
    return nil, nil, fmt.Errorf("linthost: semantic config path must be absolute: %s", configured)
  }
  semanticConfig, ok := shimtspath.TryRootedFilePathFromAbsolute(configured)
  if !ok {
    return nil, nil, fmt.Errorf("linthost: semantic config path cannot be rooted: %s", configured)
  }
  wrapperConfig := wrapper.CompilerOptions().ConfigFilePath
  if wrapperConfig != "" && shimtspath.CompareFilePaths(vfs.CaseSensitivityOf(fs), wrapperConfig, semanticConfig) == 0 {
    return wrapper, nil, nil
  }
  parsed, diagnostics := tsoptions.GetParsedCommandLineOfConfigFile(
    semanticConfig,
    wrapper.CompilerOptions().Clone(),
    tsoptions.CommandLineRawOptions(commandLine),
    tsoptions.NewParseConfigHost(fs, shimtspath.FileDirectory(semanticConfig)),
    nil,
  )
  if parsed == nil {
    return nil, nil, fmt.Errorf("tsoptions: parsed command line was nil for %s", string(semanticConfig))
  }
  diagnostics = append(diagnostics, parsed.GetConfigFileParsingDiagnostics()...)
  if len(diagnostics) > 0 {
    return nil, diagnostics, nil
  }
  if len(parsed.Errors) > 0 {
    return nil, parsed.Errors, nil
  }
  return parsed, nil, nil
}

func normalizeProjectIdentity(
  identity publicrule.ProjectIdentity,
  cwd string,
  configPath string,
) publicrule.ProjectIdentity {
  if identity.InvocationCwd == "" {
    identity.InvocationCwd = cwd
  }
  if identity.LogicalConfigPath == "" {
    identity.LogicalConfigPath = absoluteProjectPath(identity.InvocationCwd, configPath)
  }
  if identity.LogicalProjectRoot == "" {
    identity.LogicalProjectRoot = filepath.Dir(identity.LogicalConfigPath)
  }
  if identity.PhysicalConfigPath == "" {
    identity.PhysicalConfigPath = realProjectPath(absoluteProjectPath(cwd, configPath))
  }
  if identity.PhysicalProjectRoot == "" {
    identity.PhysicalProjectRoot = realProjectPath(cwd)
  }
  if identity.PluginConfigOrigin == "" {
    if origin := os.Getenv(pluginConfigDirEnv); origin != "" {
      identity.PluginConfigOrigin = absoluteProjectPath(identity.InvocationCwd, origin)
    }
  }
  identity.LifecycleID = nextLifecycleID()
  return identity
}

// nextLifecycleID distinguishes rule evaluations even when a resident request
// can keep the Program and its checker after an external input changes.
func nextLifecycleID() string {
  return fmt.Sprintf(
    "%d:%d",
    os.Getpid(),
    programLifecycleSequence.Add(1),
  )
}

func absoluteProjectPath(cwd string, target string) string {
  if filepath.IsAbs(target) {
    return filepath.Clean(target)
  }
  return filepath.Clean(filepath.Join(cwd, target))
}

func realProjectPath(target string) string {
  original := filepath.Clean(target)
  resolved := original
  seen := make(map[string]struct{})
  for range 255 {
    key := filepath.Clean(resolved)
    if _, exists := seen[key]; exists {
      return original
    }
    seen[key] = struct{}{}

    next, ok := resolveProjectPathAncestor(resolved)
    if !ok {
      return filepath.Clean(resolved)
    }
    resolved = next
  }
  return original
}

// resolveProjectPathAncestor resolves the nearest existing or symlink-like
// ancestor and reattaches the remaining path. Besides ordinary links, this
// lets Windows expand an 8.3 short-name ancestor even when the target itself
// has not been created yet. Some directory junctions are readable through
// os.Readlink while EvalSymlinks either leaves them unchanged or fails on their
// children, so both resolution paths are retained.
func resolveProjectPathAncestor(target string) (string, bool) {
  original := filepath.Clean(target)
  probe := original
  suffix := make([]string, 0)
  evaluateAncestor := true
  for {
    if evaluateAncestor {
      if evaluated, err := filepath.EvalSymlinks(probe); err == nil {
        // EvalSymlinks resolves the probe's complete ancestry. If it leaves
        // the spelling unchanged, retrying it on every parent cannot reveal
        // anything new; retain only the os.Readlink walk for junctions that
        // EvalSymlinks does not expose.
        evaluateAncestor = false
        candidate := filepath.Clean(evaluated)
        for i := len(suffix) - 1; i >= 0; i-- {
          candidate = filepath.Join(candidate, suffix[i])
        }
        candidate = filepath.Clean(candidate)
        if candidate != original {
          return candidate, true
        }
      }
    }
    if _, err := os.Readlink(probe); err == nil {
      destination := resolveDirLink(probe)
      for i := len(suffix) - 1; i >= 0; i-- {
        destination = filepath.Join(destination, suffix[i])
      }
      destination = filepath.Clean(destination)
      if destination != original {
        return destination, true
      }
    }
    parent := filepath.Dir(probe)
    if parent == probe {
      return "", false
    }
    suffix = append(suffix, filepath.Base(probe))
    probe = parent
  }
}

// runProjectCycle evaluates the project rules alone and returns the cycle,
// without walking a single file.
//
// A consumer wanting only project-rule output, such as a hint corpus, should
// not pay for a file walk whose findings it discards. Calls sharing the current
// memo use the same evaluation cycle; resident acquire resets it before a new
// request so that request evaluates its own engine settings. Retained project
// results, when the program carries them, stand as in runDocumentLintCycle,
// which evaluates the same population.
func (p *program) runProjectCycle(engine *Engine) *projectCycle {
  if p == nil || engine == nil {
    return nil
  }
  if p.projectCycle == nil {
    p.projectCycle = engine.evaluateProjectCycle(p.projectEvaluation(p.identity, p.userSourceFiles(), p.projectResults))
  }
  return p.projectCycle
}

// runLintCycle walks everything the invocation reads: the project's own sources
// and the TypeScript it imported. Every caller here reports its findings, so a
// source the type-check pass read must be able to produce one.
func (p *program) runLintCycle(engine *Engine) []*Finding {
  return p.runCycleOver(engine, p.userSourceFiles())
}

// runDocumentLintCycle evaluates project rules over the full lint source set
// and runs every file rule of the requested document. Other files are walked
// only by contributor rules that declare no cache scope, and only while a
// project rule can receive their reports (#2177). Built-in rules and rules
// with a declared cache scope stay on the requested document. Retained project
// results, when the program carries them, stand until a source, config, or
// declared input they read has moved.
func (p *program) runDocumentLintCycle(engine *Engine, target string) []*Finding {
  if p == nil || engine == nil {
    return nil
  }
  files := p.userSourceFiles()
  if p.projectCycle == nil {
    p.projectCycle = engine.evaluateProjectCycle(p.projectEvaluation(p.identity, files, p.projectResults))
  }
  targetFiles := p.matchingSourceFiles(files, target)
  var fileFindings []*Finding
  if len(targetFiles) > 0 {
    fileFindings = p.runFileRules(engine, targetFiles)
  }
  if engine.hasUncacheableRules && p.projectCycle.hasActiveReporters() {
    others := excludeSourceFiles(files, targetFiles)
    fileFindings = append(fileFindings, p.runLimitedFileRules(engine, others, uncacheableScope)...)
  }
  return append(p.projectCycle.finalize(), fileFindings...)
}

// excludeSourceFiles returns files without the pointers in drop.
func excludeSourceFiles(files, drop []*shimast.SourceFile) []*shimast.SourceFile {
  if len(drop) == 0 {
    return files
  }
  skip := make(map[*shimast.SourceFile]struct{}, len(drop))
  for _, file := range drop {
    skip[file] = struct{}{}
  }
  out := make([]*shimast.SourceFile, 0, len(files))
  for _, file := range files {
    if file == nil {
      continue
    }
    if _, omitted := skip[file]; omitted {
      continue
    }
    out = append(out, file)
  }
  return out
}

// runLimitedFileRules runs only the cache scopes in `only`. The file cache is
// left unused: a partial walk must not replace a document's full entry, and
// rules with no cache scope run on every request.
func (p *program) runLimitedFileRules(engine *Engine, files []*shimast.SourceFile, only ruleScopes) []*Finding {
  if p == nil || engine == nil || len(files) == 0 || only == 0 {
    return nil
  }
  var results publicrule.ProjectResultReader
  if p.projectCycle != nil {
    results = p.projectCycle.results
  }
  lint := p.packageLint(engine, files, p.cwd, results, nil, allFilesAffected())
  lint.only = only
  return lintPackages([]*packageLint{lint}, lintWorkers())[0]
}

// matchingSourceFiles selects every non-bundled file in files whose physical
// identity equals target's physical identity, preserving symlink/junction
// aliases while reusing the Program's physicalPaths memo only for its own
// SourceFiles.
func (p *program) matchingSourceFiles(files []*shimast.SourceFile, target string) []*shimast.SourceFile {
  want := canonicalProjectPath("", realProjectPath(absoluteProjectPath(p.cwd, target)))
  var matched []*shimast.SourceFile
  for _, file := range files {
    if file == nil {
      continue
    }
    name := string(file.FileName())
    if bundled.IsBundled(name) {
      continue
    }
    physical := p.resolvePhysicalPath(absoluteProjectPath(p.cwd, name))
    if canonicalProjectPath("", physical) == want {
      matched = append(matched, file)
    }
  }
  return matched
}

// runWriteScopedCycle walks the project's own sources alone. It serves the
// commands that edit files and report nothing: `format` and the LSP document
// fix and format verbs.
//
// Such a command must not rewrite a sibling package it merely imports, and it
// prints no diagnostic, so a finding outside the project has nowhere to go.
// Reading wider would spend a full walk, once per cascade pass, on findings the
// command discards. Scope is enforced by what these commands read rather than
// by filtering afterwards, which leaves projectWritableFindings to `fix` alone.
func (p *program) runWriteScopedCycle(engine *Engine) []*Finding {
  return p.runCycleOver(engine, p.projectSourceFiles())
}

// runDocumentWriteScopedCycle preserves the project's complete project-rule
// population and checker while walking file rules only on the document the
// command can edit. Sibling findings were discarded by the command after a
// full file walk; they cannot contribute an edit to this document. Project
// rules still see all project-owned files and retain their cross-file results.
// An update of the Program between two cascade passes drops its cycle, so fixes
// never reuse a project result from the preceding document state.
func (p *program) runDocumentWriteScopedCycle(engine *Engine, target *shimast.SourceFile) []*Finding {
  if p == nil || engine == nil || target == nil {
    return nil
  }
  if p.projectCycle == nil {
    p.projectCycle = engine.evaluateProjectCycle(p.projectEvaluation(p.identity, p.projectSourceFiles(), p.projectResults))
  }
  fileFindings := p.runFileRules(engine, []*shimast.SourceFile{target})
  return append(p.projectCycle.finalize(), fileFindings...)
}

// runCycleOver evaluates the project rules and the file rules over one file set,
// memoizing the current project cycle on the program. Calls sharing that memo
// do not re-evaluate a rule; resident acquire resets it before a new request.
// The caller owns the scope decision.
//
// The first evaluation fixes the population for that memo. A caller must not
// mix lint and write scopes while retaining it; a new resident request resets
// the memo before selecting its scope over the reused Program.
func (p *program) runCycleOver(engine *Engine, files []*shimast.SourceFile) []*Finding {
  if p == nil || engine == nil {
    return nil
  }
  run := p.consumerRun(engine, files)
  p.runPackages([]*packageRun{run})
  return run.findings
}

// packageRun is the project and file rules of one package in one cycle.
type packageRun struct {
  engine           *Engine
  files            []*shimast.SourceFile
  currentDirectory string
  cache            *residentFileLintCache
  affected         affectedFileSet
  // project is the evaluated project cycle. The run evaluates a missing one
  // from evaluation.
  project    *projectCycle
  evaluation *projectEvaluation
  findings   []*Finding
  // unwatched reports findings that only another run can confirm.
  unwatched bool
}

// consumerRun describes the checked project's own rules over files and
// evaluates its project rules unless this cycle already did.
func (p *program) consumerRun(engine *Engine, files []*shimast.SourceFile) *packageRun {
  if p.projectCycle == nil {
    p.projectCycle = engine.evaluateProjectCycle(p.projectEvaluation(p.identity, files, p.projectResults))
  }
  return &packageRun{
    engine:           engine,
    files:            files,
    currentDirectory: p.cwd,
    cache:            p.fileCache,
    affected:         p.consumerAffected(engine),
    project:          p.projectCycle,
  }
}

// runPackages runs every package's project rules, then the file rules of all
// packages over one set of workers, then finalizes the project results. A
// package whose file rules can read project state runs on its own, so another
// package's project rules cannot run between the two.
func (p *program) runPackages(runs []*packageRun) {
  batch := func(runs []*packageRun) {
    lints := make([]*packageLint, len(runs))
    for i, run := range runs {
      if run.project == nil {
        run.project = run.engine.evaluateProjectCycle(run.evaluation)
      }
      lints[i] = p.packageLint(run.engine, run.files, run.currentDirectory, run.project.results, run.cache, run.affected)
    }
    for i, findings := range lintPackages(lints, lintWorkers()) {
      runs[i].findings = append(runs[i].project.finalize(), findings...)
      runs[i].unwatched = lints[i].unwatched.Load()
      p.lintedFiles += int(lints[i].linted.Load())
    }
  }
  shared := make([]*packageRun, 0, len(runs))
  for _, run := range runs {
    if run.engine.readsProjectState() {
      batch([]*packageRun{run})
    } else {
      shared = append(shared, run)
    }
  }
  batch(shared)
}

// runFileRules borrows the same checker that checks each source for semantic
// diagnostics. The built-in rules consume types within the file walk. With
// file contributor rules that need a checker, the typed walks follow each other
// on the shared standalone checker, and every walk does when a rule can also
// read project-rule results.
func (p *program) runFileRules(engine *Engine, files []*shimast.SourceFile) []*Finding {
  var results publicrule.ProjectResultReader
  if p.projectCycle != nil {
    results = p.projectCycle.results
  }
  lint := p.packageLint(engine, files, p.cwd, results, p.fileCache, p.consumerAffected(engine))
  findings := lintPackages([]*packageLint{lint}, lintWorkers())[0]
  p.lintedFiles += int(lint.linted.Load())
  return findings
}

// consumerAffected returns the files whose cached type-scoped findings engine
// must recompute.
func (p *program) consumerAffected(engine *Engine) affectedFileSet {
  if p.fileCache == nil || (!engine.hasTypeScopedRules && !engine.observedReadsTypes) {
    return allFilesAffected()
  }
  return p.affectedFiles()
}

// packageLint describes engine's file rules over files anchored at
// currentDirectory with the supplied project results, optional per-file cache,
// and incremental affected-file set. The consumer and in-process sibling
// workspace packages use it on the same single Program. The cache first drops
// what it knows of files that a moved physical path can decide differently.
func (p *program) packageLint(
  engine *Engine,
  files []*shimast.SourceFile,
  currentDirectory string,
  results publicrule.ProjectResultReader,
  fileCache *residentFileLintCache,
  affected affectedFileSet,
) *packageLint {
  checkers := fileCheckers{standalone: p.ruleChecker}
  if p.tsProgram != nil && !p.borrowedChecker && engine.needsFileChecker && !engine.needsStandaloneFileChecker {
    ctx := context.Background()
    checkers.borrow = func(file *shimast.SourceFile) (*shimchecker.Checker, func()) {
      return p.tsProgram.GetTypeCheckerForFileExclusive(ctx, file)
    }
    checkers.owner = func(file *shimast.SourceFile) *shimchecker.Checker {
      checker, release := p.tsProgram.GetTypeCheckerForFile(ctx, file)
      release()
      return checker
    }
  }
  checkers.inOrder = engine.serial ||
    (p.tsProgram != nil && p.tsProgram.SingleThreaded()) ||
    (checkers.borrow == nil && engine.needsTypeChecker && engine.readsProjectState())
  cycle := p.cycleMemo
  if cycle == nil {
    cycle = &cycleMemo{targets: p.importTargets, inputs: p.inputReader}
  }
  var compiler ruleCompilerOptions
  if p.tsProgram != nil {
    compiler.options = p.tsProgram.Options()
  }
  if fileCache != nil {
    fileCache.follow(engine, p.linksFor(engine, files))
  }
  return &packageLint{
    engine:           engine,
    files:            files,
    checkers:         checkers,
    results:          results,
    currentDirectory: currentDirectory,
    cache:            fileCache,
    affected:         affected,
    cycle:            cycle,
    compiler:         compiler,
  }
}

// importTargetVersion is the version of the resident import target index.
func (p *program) importTargetVersion() uint64 {
  if p.importTargets == nil {
    return 0
  }
  return p.importTargets.version
}

func (p *program) affectedFiles() affectedFileSet {
  if p == nil || p.affectedFn == nil {
    return allFilesAffected()
  }
  if !p.affectedComputed {
    p.affected = p.affectedFn()
    p.affectedComputed = true
  }
  return p.affected
}

// ruleChecker returns the standalone checker of the current generation, and
// builds it for the first rule that needs one. Project rules run one after
// another and lintPackages asks before its workers start, so no two callers meet.
func (p *program) ruleChecker() *shimchecker.Checker {
  if p.checker == nil && p.tsProgram != nil && !p.borrowedChecker {
    p.checker, _ = shimchecker.NewChecker(p.tsProgram, nil)
  }
  return p.checker
}

// checkerForFile lends a checker that can read file, with its release. A host
// that borrowed its one checker lends that one.
func (p *program) checkerForFile(file *shimast.SourceFile) (*shimchecker.Checker, func()) {
  if p.borrowedChecker {
    return p.checker, nil
  }
  return p.tsProgram.GetTypeCheckerForFileExclusive(context.Background(), file)
}

// unknownRules returns the deduplicated, sorted union of consumer and
// in-process sibling workspace unknown rule names for the latest lint cycle.
func (p *program) unknownRules(engine *Engine) []string {
  consumer := engine.UnknownRules()
  if p == nil || len(p.workspaceUnknownRules) == 0 {
    return consumer
  }
  if len(consumer) == 0 {
    return p.workspaceUnknownRules
  }
  seen := make(map[string]struct{}, len(consumer)+len(p.workspaceUnknownRules))
  out := make([]string, 0, len(consumer)+len(p.workspaceUnknownRules))
  for _, name := range consumer {
    if _, dup := seen[name]; dup {
      continue
    }
    seen[name] = struct{}{}
    out = append(out, name)
  }
  for _, name := range p.workspaceUnknownRules {
    if _, dup := seen[name]; dup {
      continue
    }
    seen[name] = struct{}{}
    out = append(out, name)
  }
  slices.Sort(out)
  return out
}

// close drops the standalone lint checker and stops the project's
// content-mapper processes. Safe to call on a nil receiver and idempotent after
// the first call. A mapper that fails to stop has already been killed, and no
// lint result depends on its exit, so the close error is not reported.
func (p *program) close() {
  if p == nil {
    return
  }
  p.checker = nil
  p.physicalPaths = nil
  p.editorBindings = editorBindings{}
  p.fileCache = nil
  p.incremental = shimcompiler.ResidentDiagnostics{}
  p.diagnostics, p.diagnosticsOf = nil, nil
  _ = p.hosts.Close()
  p.hosts = nil
}

// physicalIndex returns the Program's path index. A cycle that created it can
// also answer config matches from it.
func (p *program) physicalIndex() *physicalPaths {
  if p.physicalPaths == nil {
    p.physicalPaths = newPhysicalPaths()
    p.sharePhysicalPaths()
  }
  return p.physicalPaths
}

func (p *program) sharePhysicalPaths() {
  if p.cycleMemo != nil {
    p.cycleMemo.freshPhysicalPaths = p.physicalPaths
  }
}

func (p *program) resolvePhysicalPath(absolute string) string {
  return p.physicalIndex().resolve(absolute)
}

// sourceFileByPath looks up an absolute path in the Program's source index.
// The compiler owns separator normalization and the filesystem case policy.
func (p *program) sourceFileByPath(absPath string) *shimast.SourceFile {
  file, _ := p.indexedSource(absPath)
  return file
}

// indexedSource reports whether the compiler indexed this path with the tree
// of a different package installation. Check before normalizing notifications
// to the tree's name or treating an input as external (samchon/ttsc#3077).
func (p *program) indexedSource(absPath string) (file *shimast.SourceFile, redirected bool) {
  if p == nil || p.tsProgram == nil {
    return nil, false
  }
  name, ok := shimtspath.TryRootedFilePathFromAbsolute(absPath)
  if !ok {
    return nil, false
  }
  key := shimcompiler.ProgramPathKey(p.tsProgram, name)
  file = p.tsProgram.GetSourceFileByPath(key)
  return file, file != nil && file.PathKey() != key
}

// sourceBatch lends the readings used for comparison to the compiler hosts
// built during this update. They can outlive the update, so release the map
// once the last construction has returned.
type sourceBatch struct {
  vfs.FS
  readings map[shimtspath.RootedFilePath]batchReading
}

type batchReading struct {
  text    string
  ok      bool
  changed bool
}

func (b *sourceBatch) ReadFile(name shimtspath.RootedFilePath) (string, bool) {
  if r, found := b.readings[name]; found {
    return r.text, r.ok
  }
  return b.FS.ReadFile(name)
}

func (b *sourceBatch) capture(file *shimast.SourceFile) batchReading {
  name := file.FileName()
  text, ok := b.FS.ReadFile(name)
  reading := batchReading{text: text, ok: ok, changed: true}
  // The batch can outlive this comparison until a sibling edit reloads the
  // graph. Lend the original input, including any mapper preamble (#3205).
  if ok {
    if held := shimast.SourceFileInputText(file); text == held {
      reading.text, reading.changed = held, false
    }
  }
  b.readings[name] = reading
  return reading
}

// decidesResolution reports whether the Program resolved modules or took its
// options from the content of the file at path, including package manifests,
// referenced configs, their bases and nested response files. Any source
// name can link to one of those files (#3450).
func (p *program) decidesResolution(path string) bool {
  name, ok := shimtspath.TryRootedFilePathFromAbsolute(path)
  if !ok {
    return strings.EqualFold(filepath.Base(path), "package.json")
  }
  return p.manifestAliases.IsResolutionInput(p.tsProgram, p.parsed, p.sourceDisk(), name)
}

// applyChangedSources resolves all notifications against the held Program.
// A redirect, a lost or renamed source, an undeclared input or a change to
// resolution needs a reload by the caller. No Program or physical index has
// changed on that return.
//
// Count real changes before making any copies (samchon/ttsc#3146). When the
// batch exceeds the budget, build directly from the same readings. A build
// also picks up all later edits. Count those still in the graph as updates.
func (p *program) applyChangedSources(paths []string, external map[string]struct{}) (updates, loads int, ok bool) {
  batch := &sourceBatch{FS: p.sourceDisk(), readings: make(map[shimtspath.RootedFilePath]batchReading, len(paths))}
  defer func() { batch.readings = nil }()
  respelled := newRespelledSources(p)
  named := make([]string, 0, len(paths))
  keys := make([]shimtspath.PathKey, 0, len(paths))
  changes := 0
  for _, path := range paths {
    file, redirected := p.indexedSource(path)
    if redirected {
      return 0, 0, false
    }
    if file == nil {
      if p.decidesResolution(path) {
        return 0, 0, false
      }
      if _, declared := external[canonicalProjectPath("", realProjectPath(path))]; !declared {
        return 0, 0, false
      }
      named = append(named, path)
      continue
    }
    name := file.FileName()
    if _, repeated := batch.readings[name]; repeated {
      continue
    }
    if respelled.has(file) {
      return 0, 0, false
    }
    reading := batch.capture(file)
    if !reading.ok {
      // Even a full UpdateProgram fallback keeps the old root list. Only
      // parsing the config again can drop a deleted wildcard root (#3161).
      return 0, 0, false
    }
    if reading.changed {
      if p.decidesResolution(string(name)) {
        return 0, 0, false
      }
      changes++
    }
    named = append(named, string(name))
    keys = append(keys, file.PathKey())
  }
  missed, config := p.missed.Recovered(batch, keys...)
  if config {
    return 0, 0, false
  }
  p.followPhysicalPaths(true, named)
  for _, key := range keys {
    file := p.tsProgram.GetSourceFileByPath(key)
    if file == nil {
      continue
    }
    if loads != 0 || (!missed && !batch.readings[file.FileName()].changed) {
      updates++
      continue
    }
    if p.applySource(file.FileName(), batch, missed || changes > driver.MaxBatchReplacements) {
      updates++
    } else {
      loads++
    }
  }
  return updates, loads, true
}

// followPhysicalPaths applies a report of changes to the physical paths the
// Program keeps. A moved link names no source, and a source can become a link to
// equal text, so neither waits for an update of the Program.
func (p *program) followPhysicalPaths(complete bool, changed []string) {
  moved := p.physicalPaths != nil && p.physicalPaths.follow(complete, changed)
  if moved {
    p.projectRoots = nil
    p.editorBindings = editorBindings{}
  }
  if moved || !complete {
    p.manifestAliases = driver.ManifestAliases{Config: p.manifestAliases.Config, Graph: p.manifestAliases.Graph}
  }
}

// rememberGeneration returns a function that puts the current generation back
// after updates, with the checkers and the compiler report that belong to it. A
// Program never changes, so it answers as before for the texts it was built
// from. The caller has put those texts back first.
func (p *program) rememberGeneration() (restore func()) {
  tsProgram, checker, lookups, missed := p.tsProgram, p.checker, p.lookups, p.missed
  editorModules, aliases := p.editorModules, p.manifestAliases
  bindings := p.editorBindings
  diagnostics, diagnosticsOf := p.diagnostics, p.diagnosticsOf
  return func() {
    if p.tsProgram == tsProgram {
      return
    }
    p.tsProgram, p.checker, p.lookups, p.missed = tsProgram, checker, lookups, missed
    p.editorModules, p.manifestAliases = editorModules, aliases
    p.editorBindings = bindings
    p.diagnostics, p.diagnosticsOf = diagnostics, diagnosticsOf
    p.projectCycle = nil
  }
}

// readSource reads a file through the program's overlay, or the operating
// system when the program has none.
func (p *program) readSource(name shimtspath.RootedFilePath) (string, bool) {
  return p.sourceDisk().ReadFile(name)
}

// sourceDisk is the filesystem this program updates from, without a cache.
func (p *program) sourceDisk() vfs.FS {
  if p != nil && p.sourceFS != nil {
    return p.sourceFS
  }
  return osvfs.FS()
}

// compilerHostFS is a fresh cache over the filesystem this program updates
// from. A fresh cache keeps an overlay Set visible and does not reuse a disk
// read from before that Set.
func (p *program) compilerHostFS() vfs.FS {
  return bundled.WrapFS(cachedvfs.From(p.sourceDisk()))
}

// replacedSources counts files whose SourceFile pointer changed. The parse
// cache returns the previous pointer when the text is unchanged, so a new
// pointer is a file this generation parsed. It reads the whole list, so only an
// observed command calls it.
func replacedSources(before, after []*shimast.SourceFile) int {
  previous := make(map[string]*shimast.SourceFile, len(before))
  for _, file := range before {
    if file != nil {
      previous[string(file.FileName())] = file
    }
  }
  parsed := 0
  for _, file := range after {
    if file == nil {
      continue
    }
    if previous[string(file.FileName())] != file {
      parsed++
    }
  }
  return parsed
}

// applyChange incrementally updates the resident Program for one changed file:
// tsgo re-parses only that file and reuses every other file's AST, and the
// standalone lint checker is dropped, for ruleChecker to build again. File
// checker leases always come from the current Program. The caller has already
// confirmed absPath is a known source file; a config edit or a new/removed file
// is handled by a full reload upstream, not here. tsgo returns a rebuilt Program
// when the edit reshaped the import graph, and that rebuilt Program is still
// correct, but callers use the reused flag to distinguish incremental updates
// from full Program reconstruction in product telemetry.
// It returns false, leaving the Program unchanged, when absPath has no rooted
// file name. A file whose disk text, read once more, equals the parsed text
// keeps the generation and returns true. One that was gone when the Program's
// imports were resolved, and is back, gets a new Program whatever its text is,
// since an update would keep those imports (samchon/ttsc#2884).
func (p *program) applyChange(absPath string) bool {
  if p == nil || p.tsProgram == nil {
    return false
  }
  file := p.findSourceFile(absPath)
  if p.physicalPaths != nil {
    names := []string{absoluteProjectPath(p.cwd, absPath)}
    if file != nil {
      names = append(names, absoluteProjectPath(p.cwd, string(file.FileName())))
    }
    p.physicalPaths.forget(names...)
  }
  disk := p.sourceDisk()
  if file == nil {
    cwd, ok := rootedDirectory(p.cwd)
    if !ok || absPath == "" {
      return false
    }
    return p.applySource(shimtspath.ToRootedFilePath(absPath, cwd), disk, false)
  }
  if p.missed.Has(disk, file.PathKey()) {
    return p.applySource(file.FileName(), disk, true)
  }
  batch := &sourceBatch{FS: disk, readings: make(map[shimtspath.RootedFilePath]batchReading, 1)}
  if !batch.capture(file).changed {
    return true
  }
  defer func() { batch.readings = nil }()
  return p.applySource(file.FileName(), batch, false)
}

// applySource installs a changed source from disk. A recovered lookup or a
// batch over the copy budget needs a fresh resolution of the whole Program.
func (p *program) applySource(name shimtspath.RootedFilePath, disk vfs.FS, rebuild bool) bool {
  recorder := shimcompiler.RecordMissedLookups(disk)
  var fs vfs.FS = bundled.WrapFS(cachedvfs.From(recorder))
  var lookups *programLookups
  if p.lookups != nil {
    lookups = newProgramLookups(fs)
    fs = lookups
  }
  var editorModules *editorDocuments
  if p.editorModules != nil {
    fs, editorModules = recordEditorDocuments(fs, false)
  }
  // The new host keeps the Program's content mappers, so a mapped file is
  // still transformed by the processes the first generation started.
  host := p.hosts.Host(shimtspath.RootedDirectoryPath(p.cwd), fs, shimtspath.RootedDirectoryPath(bundled.LibPath()))
  // An edit that moves imports reconstructs the Program; it takes every file
  // the process parsed that still reads the same, as tsc's watch does, rather
  // than parsing the whole Program again, and the changed file, once another
  // project of the process parsed its new text. The second result is the
  // changed file as parsed, returned so a host with a reference-counted parse
  // cache can release it; the weak cache needs no release.
  var newProg *shimcompiler.Program
  reused := false
  if shared := p.process.shareParsedFiles(p.parsedFiles, host); rebuild {
    // The context is never cancelled, the only error this call reports.
    newProg, _ = shimcompiler.NewProgram(context.Background(), shimcompiler.NewProgramOptions(p.parsed, shared, true))
  } else {
    key := shimcompiler.ProgramPathKey(p.tsProgram, name)
    newProg, _, reused = shimcompiler.UpdateProgram(p.tsProgram, key, shared)
  }
  if newProg != nil {
    // An updated generation cannot inherit a one-shot check's observed inputs.
    // Resident commands currently negotiate no check sidecar; keep an explicit
    // limitation if an observed Program is updated by an internal caller.
    if p.inputReader != nil {
      p.inputReader.Unavailable()
    }
    p.inputObserver = nil
    p.configInputs = nil
    p.tsProgram = newProg
    if reused && lookups != nil {
      p.lookups.merge(lookups)
    } else {
      p.lookups = lookups
    }
    if answers := recorder.Settle(); !reused {
      p.missed = answers.MembersWithConfig(newProg, p.sourceDisk(), p.configLookups)
      p.editorModules = editorModules
      p.editorBindings = editorBindings{}
      p.manifestAliases = driver.ManifestAliases{Config: p.manifestAliases.Config, Graph: answers.Manifests}
    }
    // The previous generation's answer would keep its Program reachable.
    p.diagnostics, p.diagnosticsOf = nil, nil
    if p.physicalPaths != nil && !reused {
      p.physicalPaths.advance()
    }
    p.checker = nil
  }
  // The prior cycle described the pre-edit Program; drop it so the next verb
  // re-evaluates its rules over the updated ASTs.
  p.projectCycle = nil
  return reused
}

// rootedDirectory gives an absolute native directory the compiler's rooted
// identity. A relative directory has no such identity, so it reports false
// instead of resolving against an implicit working directory.
func rootedDirectory(absolute string) (shimtspath.RootedDirectoryPath, bool) {
  path, ok := shimtspath.TryRootedPathFromAbsolute(absolute)
  if !ok {
    return "", false
  }
  return shimtspath.RootedDirectoryPathFromPath(path), true
}

// userSourceFiles returns the source files the lint engine reads for one cycle:
// the tsconfig-selected TS/JS roots plus every TypeScript source the Program
// pulled in through an import.
//
// The tsconfig file list alone is not the boundary. `ttsc` type-checks a
// first-party sibling workspace package that resolves to its own `src`, so a
// reporting pass restricted to the file list would hold a second, narrower view
// of the single Program the invocation loaded — the file is checked but never
// linted, and never reaches a project rule's ctx.Sources (samchon/ttsc#1065).
// A consumer cannot close that gap from configuration either: adding the
// sibling to `include` also changes what the project emits.
//
// The widening admits authored TypeScript only — `.ts`, `.tsx`, `.mts`, `.cts`
// that are not declaration files. Everything else stays selection-driven:
//   - a declaration file is typings rather than authored source, and the bundled
//     `lib.*.d.ts` set plus every published package's `.d.ts` reach
//     Program.SourceFiles() as well;
//   - JavaScript enters the Program only under `allowJs`, where the project's own
//     file list already selects the JS it owns;
//   - a JSON module carries no lint source at all.
//
// A project that selects any of those explicitly keeps them. The workspace
// check uses workspaceLintSourceFiles to apply its own package boundaries.
func (p *program) userSourceFiles() []*shimast.SourceFile {
  p.prepareWorkspacePaths()
  roots := p.projectSourceFileNames()
  out := make([]*shimast.SourceFile, 0)
  for _, file := range p.tsProgram.SourceFiles() {
    if file != nil && (p.selectedByProject(roots, string(file.FileName())) || isImportedLintSourceFile(file)) {
      out = append(out, file)
    }
  }
  return out
}

type workspaceSourcePartition struct {
  consumer []*shimast.SourceFile
  siblings map[string][]*shimast.SourceFile
}

// prepareWorkspacePaths resolves the files a new or rebuilt Program can lint
// before the partition asks for them one by one.
func (p *program) prepareWorkspacePaths() {
  index := p.physicalIndex()
  if index.ready() {
    // A borrowed Program can exchange imports without changing a single
    // reported directory. Compare names without keeping the lease (#3231).
    if !p.borrowedChecker {
      return
    }
    previous := index.borrowed.Value()
    if previous == p.tsProgram {
      return
    }
    if previous != nil && slices.EqualFunc(previous.SourceFiles(), p.tsProgram.SourceFiles(), func(a, b *shimast.SourceFile) bool {
      return a == b || a != nil && b != nil && a.FileName() == b.FileName()
    }) {
      index.borrowed = weak.Make(p.tsProgram)
      return
    }
    // Sibling match bases follow the packages reached by these imports.
    clear(index.bases)
  }
  var files []string
  for _, file := range p.tsProgram.SourceFiles() {
    if file == nil {
      continue
    }
    if name := string(file.FileName()); !bundled.IsBundled(name) && isLintSourceFileName(name) {
      files = append(files, absoluteProjectPath(p.cwd, name))
    }
  }
  workers := physicalPathWorkers()
  if p.tsProgram.SingleThreaded() {
    workers = 1
  }
  index.prepare(files, workers)
  if p.borrowedChecker {
    index.borrowed = weak.Make(p.tsProgram)
  }
  p.sharePhysicalPaths()
}

// partitionWorkspaceLintSources splits the Program's lintable sources into the
// consumer's own scope and per-sibling workspace buckets (keyed by sibling
// config path). The consumer's explicit roots, including declarations and
// JavaScript, always stay in consumer even when their directory belongs to a
// sibling. Implicit third-party node_modules sources are skipped.
func (p *program) partitionWorkspaceLintSources(
  assignImplicit func(physical string, caseSensitive bool) (ownerConfig string, skip bool),
) workspaceSourcePartition {
  p.prepareWorkspacePaths()
  roots := p.projectSourceFileNames()
  part := workspaceSourcePartition{
    consumer: make([]*shimast.SourceFile, 0),
  }
  caseSensitive := p.tsProgram.UseCaseSensitiveFileNames()
  for _, f := range p.tsProgram.SourceFiles() {
    if f == nil {
      continue
    }
    name := string(f.FileName())
    if bundled.IsBundled(name) {
      if _, ok := roots[name]; ok {
        part.consumer = append(part.consumer, f)
      }
      continue
    }
    absolute := absoluteProjectPath(p.cwd, name)
    if _, ok := roots[filepath.ToSlash(absolute)]; ok {
      part.consumer = append(part.consumer, f)
      continue
    }
    if !isLintSourceFileName(name) {
      continue
    }
    physical := p.resolvePhysicalPath(absolute)
    if _, ok := roots[filepath.ToSlash(physical)]; ok {
      part.consumer = append(part.consumer, f)
      continue
    }
    if !isImportedLintSourceFile(f) {
      continue
    }
    ownerConfig, skip := assignImplicit(physical, caseSensitive)
    if !skip {
      part.consumer = append(part.consumer, f)
      continue
    }
    if ownerConfig != "" {
      if part.siblings == nil {
        part.siblings = make(map[string][]*shimast.SourceFile)
      }
      part.siblings[ownerConfig] = append(part.siblings[ownerConfig], f)
    }
  }
  return part
}

// hasNodeModulesDirectory recognizes an installation directory by path
// component, using the active compiler filesystem's case policy.
func hasNodeModulesDirectory(name string, caseSensitive bool) bool {
  // Dir cleans native separators once. A UNC share belongs to the volume,
  // outside the directory components that identify an installation.
  dir := filepath.Dir(name)
  for component := range strings.SplitSeq(dir[len(filepath.VolumeName(dir)):], string(filepath.Separator)) {
    if component == "node_modules" || (!caseSensitive && strings.EqualFold(component, "node_modules")) {
      return true
    }
  }
  return false
}

// projectSourceFiles returns the Program's copy of the files the tsconfig itself
// selected — the project's own sources, the set `format` walks and the set any
// lint write stays inside.
func (p *program) projectSourceFiles() []*shimast.SourceFile {
  roots := p.projectSourceFileNames()
  out := make([]*shimast.SourceFile, 0, len(roots))
  for _, f := range p.tsProgram.SourceFiles() {
    if f == nil {
      continue
    }
    if !p.selectedByProject(roots, string(f.FileName())) {
      continue
    }
    out = append(out, f)
  }
  return out
}

// projectSourceFileNames returns the canonical paths of the TS/JS files the
// tsconfig itself selected. Native paths are indexed under both the configured
// spelling and the resolved one; bundled addresses retain their virtual identity.
//
// This is the narrow half of the boundary above. `format` reads nothing else at
// all, and `fix` reads wider but writes only here, because a project must not
// rewrite a sibling package's sources merely because it imports them. See
// projectWritableFindings.
//
// Both spellings are indexed because a project can be reached through a
// junction, a symlink, or a Windows 8.3 short name, and the Program need not
// report a file under the spelling the config used. Before the read scope
// widened, an alias mismatch merely dropped the file from every pass. Now it
// would leave the file readable and unwritable, turning a fixable diagnostic
// into one `fix` refuses to touch, so ownership resolves the alias.
//
// The compiler's bundled filesystem defines Realpath as identity. Its official
// IsBundled predicate keeps those addresses out of native normalization and
// filesystem probes. Native aliases retain both configured and physical keys.
// The selection is immutable for this loaded Program, so all projections share
// this index until reload. It retains at most two keys per selected syntax file.
func (p *program) projectSourceFileNames() map[string]struct{} {
  if p == nil {
    return map[string]struct{}{}
  }
  if p.projectRoots != nil {
    return p.projectRoots
  }
  out := make(map[string]struct{})
  if p.parsed != nil && p.parsed.ParsedConfig != nil {
    for _, fileName := range p.parsed.ParsedConfig.FileNames {
      if !isLintSourceFileName(string(fileName)) {
        continue
      }
      if bundled.IsBundled(string(fileName)) {
        out[string(fileName)] = struct{}{}
        continue
      }
      absolute := absoluteProjectPath(p.cwd, string(fileName))
      out[canonicalProjectPath(p.cwd, absolute)] = struct{}{}
      out[canonicalProjectPath(p.cwd, p.resolvePhysicalPath(absolute))] = struct{}{}
    }
  }
  p.projectRoots = out
  return out
}

// selectedByProject reports whether the tsconfig selected fileName, resolving
// a native path only when its own spelling misses. Bundled addresses belong to
// the compiler's virtual filesystem and cannot acquire native physical aliases.
//
// Indexing both spellings above already catches the ordinary link, so this
// fallback exists for a Program spelling that matches neither, such as a
// Windows 8.3 short name. It costs one resolution per unselected native file,
// paid by the imported set on every cycle, against the rule walk those
// same files are about to receive.
func (p *program) selectedByProject(
  roots map[string]struct{},
  fileName string,
) bool {
  if p == nil || len(roots) == 0 {
    return false
  }
  if bundled.IsBundled(fileName) {
    _, ok := roots[fileName]
    return ok
  }
  if _, ok := roots[canonicalProjectPath(p.cwd, fileName)]; ok {
    return true
  }
  resolved := p.resolvePhysicalPath(absoluteProjectPath(p.cwd, fileName))
  _, ok := roots[canonicalProjectPath(p.cwd, resolved)]
  return ok
}

// projectWritableFindings keeps the findings whose file this project may write:
// the ones sitting in a tsconfig-selected source, dropping every edit aimed at a
// source the Program reached only through an import.
//
// This is `fix`'s guard alone, because `fix` is the one command that must read
// wider than it writes: it prints the diagnostics that survive the cascade, so
// an imported source has to reach its report while its edit must not reach
// disk. The package that owns the file fixes it from its own run, under its own
// config. Commands that only write walk the narrow set to begin with. A finding
// without a source file (a project rule's detached report) never reaches disk
// either and is dropped with them.
func (p *program) projectWritableFindings(findings []*Finding) []*Finding {
  roots := p.projectSourceFileNames()
  out := make([]*Finding, 0, len(findings))
  for _, finding := range findings {
    if finding == nil || finding.File == nil {
      continue
    }
    if !p.selectedByProject(roots, string(finding.File.FileName())) {
      continue
    }
    out = append(out, finding)
  }
  return out
}

func canonicalProjectPath(cwd, fileName string) string {
  if !filepath.IsAbs(fileName) {
    fileName = filepath.Join(cwd, fileName)
  }
  return filepath.ToSlash(filepath.Clean(fileName))
}

// isImportedLintSourceFile reports whether a Program source file the tsconfig
// did not select is authored TypeScript the lint pass must still read.
func isImportedLintSourceFile(file *shimast.SourceFile) bool {
  if file == nil || file.IsDeclarationFile {
    return false
  }
  return isTypeScriptSourceFileName(string(file.FileName()))
}

// isLintSourceFileName reports whether a tsconfig-selected file is a lint/format
// source root. The project's own selection governs here, so both TypeScript and
// JavaScript qualify: a project that lists `.js` under `allowJs` owns it.
func isLintSourceFileName(fileName string) bool {
  switch strings.ToLower(filepath.Ext(fileName)) {
  case ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs":
    return true
  default:
    return false
  }
}

// isTypeScriptSourceFileName reports whether a path names TypeScript source.
// `.d.ts` shares the `.ts` extension, so callers pair this with the source
// file's IsDeclarationFile flag rather than reading the suffix twice.
func isTypeScriptSourceFileName(fileName string) bool {
  switch strings.ToLower(filepath.Ext(fileName)) {
  case ".ts", ".tsx", ".mts", ".cts":
    return true
  default:
    return false
  }
}

// programDiagnostics returns the bind + semantic diagnostics for the
// loaded program. Same surface tsgo's CLI prints when you run a regular
// `tsgo --noEmit`. With retainIncremental, unaffected files reuse the previous
// generation's semantic diagnostics as `tsc --watch` reuses them (#2011). A
// generation asked again, as a cycle without source changes asks it, repeats
// its first answer: upstream skips the semantic stage when asked again after
// its checking found a global diagnostic.
func (p *program) programDiagnostics() []*shimast.Diagnostic {
  if p == nil || p.tsProgram == nil {
    return nil
  }
  p.checkedFiles = 0
  if p.diagnosticsOf != p.tsProgram {
    p.diagnostics = p.computeProgramDiagnostics()
    p.diagnosticsOf = p.tsProgram
  }
  return slices.Clone(p.diagnostics)
}

// computeProgramDiagnostics asks upstream for the current generation's
// whole-Program report, sorted and deduplicated.
func (p *program) computeProgramDiagnostics() []*shimast.Diagnostic {
  ctx := context.Background()
  if !p.retainIncremental {
    raw := shimcompiler.GetDiagnosticsOfAnyProgram(
      ctx,
      p.tsProgram,
      nil,
      false,
      p.tsProgram.GetBindDiagnostics,
      p.tsProgram.GetSemanticDiagnostics,
    )
    p.checkedFiles = len(p.tsProgram.SourceFiles())
    return shimcompiler.SortAndDeduplicateDiagnostics(raw)
  }
  // An updated generation re-checks only what upstream marks affected and the
  // files whose stored diagnostics name a replaced file.
  raw := p.incremental.Diagnostics(ctx, p.tsProgram)
  p.checkedFiles = p.incremental.Checked()
  return shimcompiler.SortAndDeduplicateDiagnostics(raw)
}

// findSourceFile locates a source file in the program by absolute path.
// tsgo normalizes SourceFile.FileName() through tspath (forward slashes,
// resolved "."/".." segments); a bare filepath.ToSlash only swaps separator
// characters for the host OS, so a caller-supplied path with an unresolved
// "."/".." round-trip (or, on a POSIX host, backslash separators surviving
// from a Windows-authored path) could still fail to match here even after
// that conversion. Normalize both sides through tspath instead — the same gap
// this closes in ttsc's resident serve host (samchon/ttsc#319).
//
// The compiler's path index answers the exact spelling without the scan, which
// a cascade would otherwise repeat over the whole Program for each edited file.
func (p *program) findSourceFile(target string) *shimast.SourceFile {
  if p == nil || p.tsProgram == nil {
    return nil
  }
  want := shimtspath.NormalizePath(target)
  if file := p.sourceFileByPath(target); file != nil && shimtspath.NormalizePath(string(file.FileName())) == want {
    return file
  }
  for _, file := range p.tsProgram.SourceFiles() {
    if shimtspath.NormalizePath(string(file.FileName())) == want {
      return file
    }
  }
  // A Windows 8.3 cwd or another link alias can give the Program a different
  // spelling for the same physical file. Reconcile through physical identity
  // only after the exact path misses, preserving the logical spelling for
  // project-internal symlinks that the Program materialized under its own name.
  if matched := p.matchingSourceFiles(p.tsProgram.SourceFiles(), target); len(matched) > 0 {
    return matched[0]
  }
  return nil
}

// forceEmit clears the NoEmit and EmitDeclarationOnly flags so the
// program emits JavaScript even when the tsconfig says otherwise.
func forceEmit(parsed *tsoptions.ParsedCommandLine) {
  if parsed == nil || parsed.ParsedConfig == nil || parsed.ParsedConfig.CompilerOptions == nil {
    return
  }
  options := parsed.ParsedConfig.CompilerOptions
  options.NoEmit = shimcore.TSFalse
  options.EmitDeclarationOnly = shimcore.TSFalse
}

// forceNoEmit sets the NoEmit flag regardless of what the tsconfig
// specifies. Used by fix and check subcommands that must not write output
// files as a side effect of type-checking.
func forceNoEmit(parsed *tsoptions.ParsedCommandLine) {
  if parsed == nil || parsed.ParsedConfig == nil || parsed.ParsedConfig.CompilerOptions == nil {
    return
  }
  parsed.ParsedConfig.CompilerOptions.NoEmit = shimcore.TSTrue
}

// parseTsgoArgs runs forwarded tsgo CLI flags through TypeScript-Go's own
// command-line parser, yielding the parsed command line whose options
// loadProgram merges over the tsconfig — so a flag like `ttsc --strict` reaches
// the in-process lint program even though @ttsc/lint never shells out to
// `tsgo`. Returns nil when there are no forwarded flags.
func parseTsgoArgs(args []string, fs vfs.FS, cwd shimtspath.RootedDirectoryPath) (*tsoptions.ParsedCommandLine, []*shimast.Diagnostic) {
  if len(args) == 0 {
    return nil, nil
  }
  cli := tsoptions.ParseCommandLineAt(args, fs, cwd)
  if cli == nil {
    return nil, nil
  }
  if len(cli.Errors) > 0 {
    return nil, cli.Errors
  }
  return cli, nil
}

// applyThreading forwards the --singleThreaded / --checkers knobs onto the
// parsed compiler options. ttsc mirrors tsgo here: the values land in
// CompilerOptions, and both Program.SingleThreaded() and the checker pool read
// them from there. SingleThreaded wins over Checkers, matching the pool.
//
// Type-aware lint rules use their own standalone checker, so this pool size is
// preserved for the Program's semantic diagnostics. `--singleThreaded` still
// takes full effect across the Program and the serial type-aware lint walk.
func applyThreading(parsed *tsoptions.ParsedCommandLine, singleThreaded bool, checkers int) {
  if parsed == nil || parsed.ParsedConfig == nil || parsed.ParsedConfig.CompilerOptions == nil {
    return
  }
  options := parsed.ParsedConfig.CompilerOptions
  if singleThreaded {
    options.SingleThreaded = shimcore.TSTrue
  }
  if checkers > 0 {
    n := checkers
    options.Checkers = &n
  }
}

// overrideOutDir replaces the parsed config's OutDir with outDir, which the
// caller has checked is nonempty. Relative values resolve against cwd, and
// absolute values keep their location. The compiler stores the result as a
// rooted directory, which expresses the forward-slash form tsgo expects.
func overrideOutDir(cwd shimtspath.RootedDirectoryPath, parsed *tsoptions.ParsedCommandLine, outDir string) {
  if parsed == nil || parsed.ParsedConfig == nil || parsed.ParsedConfig.CompilerOptions == nil {
    return
  }
  parsed.ParsedConfig.CompilerOptions.OutDir = shimtspath.ToRootedDirectoryPath(outDir, cwd)
}

// projectEvaluation describes the project rules of one package in this cycle.
// Only an observed generation records their reads; nil results keeps none.
func (p *program) projectEvaluation(identity publicrule.ProjectIdentity, files []*shimast.SourceFile, results *projectResults) *projectEvaluation {
  evaluation := &projectEvaluation{
    identity: identity,
    files:    files,
    checker:  p.ruleChecker,
    reader:   p.inputReader,
    results:  results,
    memo:     p.cycleMemo,
  }
  if p.tsProgram != nil {
    evaluation.physical = p.physicalSource
    evaluation.modules = p.resolvedModule
    evaluation.program = p.tsProgram
    evaluation.links = func(engine *Engine) *pathLinks {
      p.prepareWorkspacePaths()
      return p.linksFor(engine, files)
    }
  }
  return evaluation
}

// resolvedModule returns the source file the Program resolved specifier to. The
// mode only decides which files a target may name, so any recorded one answers.
func (p *program) resolvedModule(importer string, specifier string) (string, bool) {
  source := p.sourceFileByPath(importer)
  if source == nil {
    return "", false
  }
  for _, mode := range []shimcore.ResolutionMode{shimcore.ResolutionModeNone, shimcore.ResolutionModeESM, shimcore.ResolutionModeCommonJS} {
    resolved := p.tsProgram.GetResolvedModule(source, specifier, mode)
    if !resolved.IsResolved() || resolved.IsExternalLibraryImport {
      continue
    }
    // A project reference resolves to its output and loads its source.
    if target := shimcompiler.SourceFileForResolvedModule(p.tsProgram, resolved); target != nil {
      return string(target.FileName()), true
    }
  }
  return "", false
}

// physicalSource resolves a file of the Program without links. The index answers
// every lintable file from one preparation per generation.
func (p *program) physicalSource(name string) string {
  absolute := absoluteProjectPath(p.cwd, name)
  if bundled.IsBundled(name) {
    return absolute
  }
  p.prepareWorkspacePaths()
  return p.resolvePhysicalPath(absolute)
}
