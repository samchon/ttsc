package paths

import (
  "path"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

func init() {
  driver.RegisterPlugin(plugin{})
}

// plugin implements driver.ProgramPlugin for @ttsc/paths.
type plugin struct{}

// ApplyProgram rewrites tsconfig paths aliases to relative import specifiers
// across every source file in the program.
//
// It deliberately declares no dependency completeness, unlike its sibling
// utility plugins. Two of its inputs are outside the file it rewrites: which
// source files the program contains, since a specifier is rewritten only when a
// pattern target names one (resolveSource), and the checker, which decides
// whether a bare `require` is the module loader or a binding some ambient
// declaration introduced (isModuleLoader). A complete declaration would have to
// name those, and the second of them is exactly the global-scope set the
// declaration drops, so silence keeps the sound host-owned bound (samchon/ttsc#1263).
//
// The compiler answers each question that it decides itself: which pattern covers
// a name, where the output of a source goes, and what a recorded import resolved
// to. The rewriter adds which Program source a target names and writes the path
// between the two outputs.
//
// Principled implementation:
//
//  Program source membership and the Program's Checker determine eligible
//  module references. The best paths pattern and its substitutions come from
//  the compiler's matcher, and an output's name from the compiler's emitter.
//  The compiler's own resolution decides what a directory target names. Only
//  eligible module literals change; global ambient module names and locally
//  bound require calls retain their meaning. A name without a source or an
//  output stays as it is.
//
// Clear and simple design:
//
//  One rewriter owns the source index and the answers for this Program, and
//  there is none for a project that has no aliases or no output folder. Syntax
//  eligibility, alias resolution and output mapping are separate helpers.
//
// Prohibited implementation shortcuts:
//
//  Patterns and targets come from compiler options, and source membership comes
//  from the Program. Mutating owned AST string literals is the host's transform
//  protocol, not replacement of foreign methods or runtime globals.
//
// Meaningful documentation:
//
//  Native comments explain why dependency completeness is withheld and how
//  Checker facts delimit the rewrite. The comments of the helpers state source
//  membership, the order of the answers and which names stay.
//
// OS-neutral implementation:
//
//  Every path follows TypeScript-Go's path rules instead of those of the
//  operating system, and the keys of the source index use the Program's own
//  case policy.
//
// Efficient algorithms:
//
//  Construction indexes S source paths and parses P patterns once. Traversal
//  skips files without a mapped output path and otherwise visits N AST nodes
//  once, with one recursive closure per file. Each distinct specifier scans at
//  most P patterns once per Program, then the selected pattern's T targets;
//  each target performs a fixed number of hash lookups for recognized source
//  extensions and index names. A specifier whose first target is no Program
//  file reads the resolution the Program recorded for it; only a require call
//  in TypeScript has none and resolves once. Source indexing avoids scanning S
//  files for each candidate, and per-Program specifier and output-path caches
//  avoid repeating resolution for shared imports.
//
// Reuse equivalent work:
//
//  All file walks share the source index, parsed patterns, specifier/output-path
//  caches and Checker of the same Program. Their validity is restricted to
//  that invocation's source membership, options and semantic snapshot. A later
//  Program constructs a new rewriter. ResumeSourceTransform reuses a tree only
//  after that rewriter gave each of its specifiers the same text.
//
// Bound retention and release resources:
//
//  This synchronous invocation owns the rewriter. It retains one source entry
//  per Program file, one answer per alias and output, and the active traversal
//  stack. No global cache, handle or background task survives the call; those
//  references become reclaimable when ApplyProgram returns.
func (plugin) ApplyProgram(prog *driver.Program, _ driver.PluginContext) error {
  rewriter := newRewriter(prog)
  if rewriter == nil {
    return nil
  }
  for _, file := range prog.SourceFiles() {
    rewriter.apply(file)
  }
  return nil
}

// CheckProgram is ApplyProgram's analysis outcome: the rewrite never fails and
// reports no diagnostic, so an analysis-only check has nothing to learn from
// it. Answering without rewriting lets a resident check host keep its Program
// across watch cycles (samchon/ttsc#1864).
//
// Principled implementation:
//
//  ApplyProgram returns nil for every Program, so nil is its exact outcome.
//
// Clear and simple design:
//
//  One constant answer beside the rewriting hook.
//
// Prohibited implementation shortcuts:
//
//  No rewrite is skipped on an emitting path; only the analysis question is
//  answered without the mutation it does not need.
//
// Meaningful documentation:
//
//  The paragraph states why the answer is exact.
//
// OS-neutral implementation:
//
//  No path or filesystem operation runs.
//
// Efficient algorithms:
//
//  Constant time.
//
// Reuse equivalent work:
//
//  The unmodified Program stays reusable by its host.
//
// Bound retention and release resources:
//
//  Nothing is acquired.
func (plugin) CheckProgram(*driver.Program, driver.PluginContext) error {
  return nil
}

// SourceTransform projects path aliases onto new trees. The parsed Program
// stays unchanged, so a later generation can reuse it (samchon/ttsc#2161).
// An unchanged file is returned as itself. The checker is only read.
func (hook plugin) SourceTransform(ctx driver.PluginContext) (func(*shimast.SourceFile) *shimast.SourceFile, error) {
  project, _, err := hook.ResumeSourceTransform(ctx, nil)
  return project, err
}

// ResumeSourceTransform is SourceTransform for a later generation of one
// Program. An edit elsewhere can move an alias of an unchanged file, so every
// alias is resolved again. A file whose aliases lead where they did keeps its
// tree, and its consumer has nothing to print (samchon/ttsc#2805).
func (plugin) ResumeSourceTransform(ctx driver.PluginContext, previous any) (func(*shimast.SourceFile) *shimast.SourceFile, any, error) {
  prog := ctx.Program()
  if prog == nil {
    return nil, nil, nil
  }
  rewriter := newRewriter(prog)
  if rewriter == nil {
    return nil, nil, nil
  }
  before, _ := previous.(map[*shimast.SourceFile]projection)
  // Only the files of this generation stay in the state.
  after := map[*shimast.SourceFile]projection{}
  return func(file *shimast.SourceFile) *shimast.SourceFile {
    held, known := before[file]
    if !known {
      held = projection{specifiers: moduleSpecifiers(file), tree: file}
    }
    after[file] = rewriter.project(file, held)
    return after[file].tree
  }, after, nil
}

// projection is what one source file became.
type projection struct {
  // specifiers are the file's module references that an alias can spell. They
  // are a fact of its syntax, so one walk serves every generation.
  specifiers []moduleSpecifier

  // rewrites holds the new text of each specifier, or "" for one that stays. It
  // is nil while none was rewritten.
  rewrites []string

  // tree is the file with these rewrites, or the file itself without any.
  tree *shimast.SourceFile
}

// moduleSpecifier is a literal that names a module where its syntax stands.
type moduleSpecifier struct {
  // literal is the string or the template without substitutions.
  literal *shimast.Node

  // loader is the called name of a require call, whose meaning only the checker
  // of a generation knows. It is nil for every other reference.
  loader *shimast.Node
}

// moduleSpecifiers lists the module references of file outside its own
// directory tree, which is where an alias can lead.
func moduleSpecifiers(file *shimast.SourceFile) []moduleSpecifier {
  var out []moduleSpecifier
  walkModuleSpecifiers(file, func(literal, loader *shimast.Node) {
    if isStringLiteralLike(literal) && literal.Text() != "" && !shimtspath.PathIsRelative(literal.Text()) {
      out = append(out, moduleSpecifier{literal: literal, loader: loader})
    }
  })
  return out
}

// rewriter gives the aliases of one Program the paths of the outputs they lead
// to.
type rewriter struct {
  // checker identifies module-loader bindings in the owning Program.
  checker *shimchecker.Checker

  // program decides where an output goes.
  program *shimcompiler.Program

  // aliases is the paths table of the config.
  aliases *shimcompiler.PathMappings

  // basePath is the folder at which a relative target of the table starts.
  basePath string

  // caseSensitivity tells whether the Program parts two names by letter case.
  caseSensitivity shimtspath.CaseSensitivity

  // sourceFiles finds a source by its sourceKey. The sources of installed
  // packages, which have no output, are left out.
  sourceFiles map[string]*shimast.SourceFile

  // resolvedSpecs caches what the paths table says about a specifier, which is
  // the same for every file of this Program.
  resolvedSpecs map[string]resolvedSpec

  // resolvedOutputs caches the output of a source, or "" for one without any.
  resolvedOutputs map[*shimast.SourceFile]string

  // modules answers what the compiler resolves the specifier of one file to.
  modules *programModules
}

// resolvedSpec is the answer of the paths table for one specifier.
type resolvedSpec struct {
  // source is the Program source that the targets name, or nil without one.
  source *shimast.SourceFile
  // matched tells that a pattern covers the specifier.
  matched bool
  // first tells that source is the file of the first target itself.
  first bool
}

// programModules answers what the compiler resolves a specifier to, which
// depends on the place that writes it. An ES import may not name a directory or
// omit an extension, so the compiler can leave the paths table there and find an
// installed package where a CommonJS one gets a source. Packages are searched
// from the folder of the file.
type programModules struct {
  program *shimcompiler.Program
  // required keeps the answers for what the Program did not record.
  required map[moduleRequest]resolvedModule
}

type moduleRequest struct {
  folder    string
  specifier string
}

// resolvedModule names the file of a resolved specifier, or "" for an installed
// package.
type resolvedModule struct {
  file     shimtspath.RootedFilePath
  resolved bool
}

var (
  sourceLookupExtensions = []string{
    ".ts", ".tsx", ".mts", ".cts",
    ".js", ".jsx", ".mjs", ".cjs",
  }
  mjsLookupExtensions   = []string{".mts", ".mjs"}
  cjsLookupExtensions   = []string{".cts", ".cjs"}
  jsxLookupExtensions   = []string{".tsx", ".ts", ".jsx", ".js"}
  jsLookupExtensions    = []string{".ts", ".tsx", ".js", ".jsx"}
  knownSourceExtensions = []string{
    ".d.ts", ".d.mts", ".d.cts",
    ".ts", ".tsx", ".mts", ".cts",
    ".js", ".jsx", ".mjs", ".cjs",
  }
)

// newRewriter returns the rewriter of prog, or nil if the config has no aliases
// or no output folder. The plugin rewrites only what goes to such a folder.
func newRewriter(prog *driver.Program) *rewriter {
  program := prog.TSProgram
  options := program.Options()
  aliases := shimcompiler.PathMappingsOf(options)
  if aliases == nil || options.OutDir == "" {
    return nil
  }
  out := &rewriter{
    checker:         prog.Checker,
    program:         program,
    aliases:         aliases,
    basePath:        string(options.GetPathsBasePath(program.GetCurrentDirectory())),
    caseSensitivity: program.CaseSensitivity(),
    sourceFiles:     map[string]*shimast.SourceFile{},
    resolvedSpecs:   map[string]resolvedSpec{},
    resolvedOutputs: map[*shimast.SourceFile]string{},
    modules:         &programModules{program: program, required: map[moduleRequest]resolvedModule{}},
  }
  for _, file := range prog.SourceFiles() {
    // The compiler emits no source of an installed package, so an alias that
    // names one has no output to point at (samchon/ttsc#2381).
    if !program.IsSourceFileFromExternalLibrary(file) {
      out.sourceFiles[out.sourceKey(string(file.FileName()))] = file
    }
  }
  return out
}

// recorded returns the resolution that the Program holds for usage, a module name
// in importer. One name can lead to two modules in one file, because the compiler
// takes the mode from the syntax around the name: `import x = require()` is
// CommonJS in an ES module, and `import()` is none in a CommonJS file.
func (m *programModules) recorded(importer *shimast.SourceFile, usage *shimast.Node) resolvedModule {
  mode := m.program.GetDefaultResolutionModeForFile(importer)
  // A name that another plugin added has no syntax around it.
  if usage.Parent != nil && usage.Parent.Parent != nil {
    mode = m.program.GetModeForUsageLocation(importer, usage)
  }
  module := m.program.GetResolvedModule(importer, usage.Text(), mode)
  answer := resolvedModule{resolved: module.IsResolved()}
  if answer.resolved && !module.IsExternalLibraryImport {
    answer.file = module.ResolvedFileName
  }
  return answer
}

// requires resolves specifier as a require call of importer does. The Program
// records none in TypeScript.
func (m *programModules) requires(importer *shimast.SourceFile, specifier string) resolvedModule {
  request := moduleRequest{folder: shimtspath.GetDirectoryPath(string(importer.FileName())), specifier: specifier}
  answer, asked := m.required[request]
  if !asked {
    module := shimcompiler.ResolveModuleName(m.program, specifier, importer.FileName(), shimcore.ResolutionModeCommonJS)
    answer.resolved = module.IsResolved()
    if answer.resolved && !module.IsExternalLibraryImport {
      answer.file = module.ResolvedFileName
    }
    m.required[request] = answer
  }
  return answer
}

// project returns held for this generation: held itself while every specifier
// gets the text it got, and else file or a new tree with the new texts. The
// parsed nodes are not modified.
func (r *rewriter) project(file *shimast.SourceFile, held projection) projection {
  var rewrites []string
  if fromOut := r.outputPathForSource(file); fromOut != "" {
    fromDir := shimtspath.GetDirectoryPath(fromOut)
    for index, specifier := range held.specifiers {
      text := specifier.literal.Text()
      rewritten, ok := r.rewriteFromDir(fromDir, text, file, specifier.literal)
      if !ok || rewritten == text || specifier.loader != nil && !isModuleLoader(r.checker, specifier.loader) {
        continue
      }
      if rewrites == nil {
        rewrites = make([]string, len(held.specifiers))
      }
      rewrites[index] = rewritten
    }
  }
  if slices.Equal(rewrites, held.rewrites) {
    return held
  }
  held.rewrites, held.tree = rewrites, file
  if rewrites != nil {
    replacements := map[*shimast.Node]string{}
    for index, rewritten := range rewrites {
      if rewritten != "" {
        replacements[held.specifiers[index].literal] = rewritten
      }
    }
    held.tree = replaceLiterals(file, replacements)
  }
  return held
}

// replaceLiterals returns a copy of file with new texts for some literals. It
// shares every node that holds none of them.
func replaceLiterals(file *shimast.SourceFile, replacements map[*shimast.Node]string) *shimast.SourceFile {
  factory := shimast.NewNodeFactory(shimast.NodeFactoryHooks{})
  var visitor *shimast.NodeVisitor
  visitor = shimast.NewNodeVisitor(func(node *shimast.Node) *shimast.Node {
    if text, ok := replacements[node]; ok {
      var created *shimast.Node
      if node.Kind == shimast.KindNoSubstitutionTemplateLiteral {
        created = factory.NewNoSubstitutionTemplateLiteral(text, shimast.TokenFlagsNone)
      } else {
        created = factory.NewStringLiteral(text, shimast.TokenFlagsNone)
      }
      created.Flags |= shimast.NodeFlagsSynthesized
      created.Loc = shimcore.UndefinedTextRange()
      return created
    }
    return visitor.VisitEachChild(node)
  }, factory, shimast.NodeVisitorHooks{})
  return visitor.VisitSourceFile(file)
}

// apply rewrites all module specifiers in file that match a tsconfig paths pattern.
func (r *rewriter) apply(file *shimast.SourceFile) {
  fromOut := r.outputPathForSource(file)
  if fromOut == "" {
    return
  }
  fromDir := shimtspath.GetDirectoryPath(fromOut)
  visitModuleSpecifiers(file, r.checker, func(lit *shimast.Node) {
    if !isStringLiteralLike(lit) {
      return
    }
    spec := lit.Text()
    rewritten, ok := r.rewriteFromDir(fromDir, spec, file, lit)
    if ok && rewritten != spec {
      if lit.Kind == shimast.KindNoSubstitutionTemplateLiteral {
        // The printer prefers the raw text, which is still the alias.
        template := lit.AsNoSubstitutionTemplateLiteral()
        template.Text, template.RawText = rewritten, ""
      } else {
        lit.AsStringLiteral().Text = rewritten
      }
      lit.Flags |= shimast.NodeFlagsSynthesized
      lit.Loc = shimcore.UndefinedTextRange()
    }
  })
}

// isStringLiteralLike reports the two literals the compiler reads a module name
// from: a string, and a template without substitutions, as in import(`@lib/x`).
func isStringLiteralLike(node *shimast.Node) bool {
  return node != nil && (node.Kind == shimast.KindStringLiteral || node.Kind == shimast.KindNoSubstitutionTemplateLiteral)
}

// visitModuleSpecifiers calls visit for every literal module reference of file.
// The checker excludes the calls of a require that is not the module loader.
func visitModuleSpecifiers(file *shimast.SourceFile, checker *shimchecker.Checker, visit func(*shimast.Node)) {
  walkModuleSpecifiers(file, func(literal, loader *shimast.Node) {
    if loader == nil || isModuleLoader(checker, loader) {
      visit(literal)
    }
  })
}

// walkModuleSpecifiers recursively walks file, calling report for every module
// reference its syntax shows. Declarations whose literal is not a reference in
// the containing file are left out. The argument of a require call comes with
// the called name, because syntax does not tell what that name is.
//
// The recursion runs through one closure created per walk, not one per node:
// handing ForEachChild a fresh closure at every node would allocate once per
// AST node across the whole program on every apply pass.
func walkModuleSpecifiers(file *shimast.SourceFile, report func(literal, loader *shimast.Node)) {
  visit := func(literal *shimast.Node) { report(literal, nil) }
  if file == nil {
    return
  }
  var walk func(node *shimast.Node) bool
  walk = func(node *shimast.Node) bool {
    switch node.Kind {
    case shimast.KindImportDeclaration, shimast.KindJSImportDeclaration:
      // The parser turns an @import tag of a JavaScript file into the second
      // kind, and the declaration file prints it as an ordinary import.
      visit(node.AsImportDeclaration().ModuleSpecifier)
    case shimast.KindExportDeclaration:
      visit(node.AsExportDeclaration().ModuleSpecifier)
    case shimast.KindImportEqualsDeclaration:
      ref := node.AsImportEqualsDeclaration().ModuleReference
      if ref != nil && ref.Kind == shimast.KindExternalModuleReference {
        visit(ref.AsExternalModuleReference().Expression)
      }
    case shimast.KindImportType:
      arg := node.AsImportTypeNode().Argument
      if arg != nil && arg.Kind == shimast.KindLiteralType {
        visit(arg.AsLiteralTypeNode().Literal)
      }
    case shimast.KindModuleDeclaration:
      decl := node.AsModuleDeclaration()
      if file.ExternalModuleIndicator != nil && decl != nil {
        visit(decl.Name())
      }
    case shimast.KindCallExpression:
      call := node.AsCallExpression()
      if loader, ok := moduleSpecifierCall(call); ok && call.Arguments != nil && len(call.Arguments.Nodes) > 0 {
        report(call.Arguments.Nodes[0], loader)
      }
    }
    node.ForEachChild(walk)
    return false
  }
  walk(file.AsNode())
}

// moduleSpecifierCall reports whether call is a dynamic import() or calls a name
// require, which it returns for isModuleLoader to judge.
func moduleSpecifierCall(call *shimast.CallExpression) (loader *shimast.Node, ok bool) {
  if call == nil || call.Expression == nil {
    return nil, false
  }
  switch call.Expression.Kind {
  case shimast.KindImportKeyword:
    return nil, true
  case shimast.KindIdentifier:
    return call.Expression, call.Expression.Text() == "require"
  default:
    return nil, false
  }
}

// isModuleLoader reports whether expression names the CommonJS loader rather
// than a parameter, local, or imported binding named require. An unresolved
// bare require is the runtime CommonJS global; declared loaders are ambient.
func isModuleLoader(checker *shimchecker.Checker, expression *shimast.Node) bool {
  if checker == nil {
    return false
  }
  symbol := checker.GetSymbolAtLocation(expression)
  if symbol == nil {
    return true
  }
  return shimast.SymbolFlagsOf(symbol)&shimast.SymbolFlagsAlias == 0 &&
    shimast.SymbolValueDeclarationOf(symbol) != nil &&
    shimast.SymbolValueDeclarationOf(symbol).Flags&shimast.NodeFlagsAmbient != 0
}

// rewriteFromDir resolves the specifier of usage, a literal in importer, through
// the tsconfig paths table and returns its output path relative to fromDir, the
// importer's own output directory. Returns (specifier, false) when the specifier
// is relative or no paths pattern leads it to an emitted source. As in the
// compiler, a pattern may cover any name that does not start with ./ or ../, so
// "/@/*" and ".app/*" are aliases like any other.
func (r *rewriter) rewriteFromDir(fromDir string, specifier string, importer *shimast.SourceFile, usage *shimast.Node) (string, bool) {
  if specifier == "" || shimtspath.PathIsRelative(specifier) {
    return specifier, false
  }
  source := r.resolveSource(specifier, importer, usage)
  if source == nil {
    return specifier, false
  }
  targetOut := r.outputPathForSource(source)
  if targetOut == "" {
    return specifier, false
  }
  rel := shimtspath.GetRelativePathFromDirectory(fromDir, targetOut, shimtspath.CaseSensitive)
  // A name such as ".generated/client.js" starts with a dot and is not relative.
  if !strings.HasPrefix(rel, "../") {
    rel = "./" + rel
  }
  return rel, true
}

// resolveSource finds the source file that a tsconfig paths specifier
// resolves to, or nil. The targets of the best pattern are tried in order, with
// extension and index fallbacks.
//
// The file of the first target answers unless the compiler gave usage, the
// literal in importer, an installed package instead (programModules). Otherwise
// the compiler's answer comes first: only it knows whether an earlier target is a
// directory and which file the package.json there names. The layout rules answer
// what it leaves unresolved. A source of an installed package has no output, so
// its name stays as authored instead of naming a later target, which is another
// module. A declaration file only describes a module, so
// `["./types/*", "./src/*"]` goes on to the target that implements it
// (samchon/ttsc#2830).
func (r *rewriter) resolveSource(specifier string, importer *shimast.SourceFile, usage *shimast.Node) *shimast.SourceFile {
  spec := r.resolveSpec(specifier)
  if !spec.matched {
    return nil
  }
  answer := r.modules.recorded(importer, usage)
  if !answer.resolved && !spec.first {
    answer = r.modules.requires(importer, specifier)
  }
  if answer.resolved && answer.file == "" {
    return nil
  }
  if answer.resolved && !spec.first && !answer.file.IsDeclarationFile() {
    return r.sourceFiles[r.sourceKey(string(answer.file))]
  }
  return spec.source
}

// resolveSpec answers a specifier from the paths table and the Program's file
// names alone. A rooted target, such as one a `${configDir}` template expanded
// to, replaces the base.
func (r *rewriter) resolveSpec(specifier string) resolvedSpec {
  if cached, ok := r.resolvedSpecs[specifier]; ok {
    return cached
  }
  targets, matched := r.aliases.Targets(specifier)
  spec := resolvedSpec{matched: matched}
  for index, target := range targets {
    candidate := shimtspath.CombinePaths(r.basePath, target)
    if index == 0 {
      spec.source = r.lookupFile(candidate)
      spec.first = spec.source != nil
    }
    if spec.source == nil {
      spec.source = r.lookupSource(candidate)
    }
    if spec.source != nil {
      break
    }
  }
  r.resolvedSpecs[specifier] = spec
  return spec
}

// lookupSource returns the Program source that candidate names as a file or as a
// directory's index, or nil.
func (r *rewriter) lookupSource(candidate string) *shimast.SourceFile {
  if source := r.lookupFile(candidate); source != nil {
    return source
  }
  // The candidate itself is the directory name. Stripping its suffix here would
  // search a different directory.
  index := strings.TrimSuffix(normalizePath(candidate), "/") + "/index"
  for _, ext := range sourceLookupExtensions {
    if source := r.sourceFiles[r.sourceKey(index+ext)]; source != nil {
      return source
    }
  }
  return nil
}

// lookupFile returns the Program source file that candidate names, or nil.
// Explicit module-format suffixes restrict replacement to their own source
// family, as in TypeScript-Go's tryAddingExtensions, and an unrecognized suffix
// such as `.service` is part of the file name, so source extensions are appended
// to the whole candidate. A trailing separator names a directory, never the file
// beside it.
func (r *rewriter) lookupFile(candidate string) *shimast.SourceFile {
  if strings.HasSuffix(candidate, "/") {
    return nil
  }
  normalized := normalizePath(candidate)
  if source := r.sourceFiles[r.sourceKey(normalized)]; source != nil {
    return source
  }
  stem := stripKnownSourceExtension(normalized)
  extensions := sourceLookupExtensions
  switch strings.ToLower(path.Ext(normalized)) {
  case ".mjs", ".mts":
    extensions = mjsLookupExtensions
  case ".cjs", ".cts":
    extensions = cjsLookupExtensions
  case ".jsx", ".tsx":
    extensions = jsxLookupExtensions
  case ".js", ".ts":
    extensions = jsLookupExtensions
  case "":
  default:
    // An unrecognized suffix belongs to the file name, as in `./user.service`:
    // tsc appends the source extensions to the whole candidate, so the stem
    // must keep the suffix that recognized extensions lose.
    stem = normalized
  }
  for _, ext := range extensions {
    if source := r.sourceFiles[r.sourceKey(stem+ext)]; source != nil {
      return source
    }
  }
  return nil
}

// sourceKey gives a normalized path the letter case by which the Program compares
// file names.
func (r *rewriter) sourceKey(normalized string) string {
  return shimtspath.Canonicalize(r.caseSensitivity, normalized)
}

// outputPathForSource returns the file that the compiler prints for source, or ""
// if source lies outside the root folder of the project: the compiler refuses
// such a source, or prints it beside itself.
//
// The scripts count although the config may print declarations alone, because a
// declaration file names a module by its script. A source of a content mapper and
// a JSON file that is its own output have none; their place below the output
// folder answers.
func (r *rewriter) outputPathForSource(source *shimast.SourceFile) string {
  if cached, ok := r.resolvedOutputs[source]; ok {
    return cached
  }
  out := shimtspath.RootedFilePath("")
  if place, inside := r.caseSensitivity.RelativeFilePathFromDirectory(r.program.CommonSourceDirectory(), source.FileName()); inside {
    options := r.program.Options()
    out = shimcompiler.GetOutputPathsFor(source, options, r.program, shimcompiler.ForceEmitPaths{Js: true}).JsFilePath()
    if out == "" {
      out = options.OutDir.ResolveRelativeFile(place)
    }
  }
  r.resolvedOutputs[source] = string(out)
  return string(out)
}

// normalizePath resolves the dots of a path and spells it as TypeScript-Go does:
// with forward slashes, and with a trailing one only on a root.
func normalizePath(value string) string {
  normalized := shimtspath.NormalizePath(value)
  if shimtspath.GetRootLength(normalized) == len(normalized) {
    return normalized
  }
  return shimtspath.RemoveTrailingDirectorySeparator(normalized)
}

// stripKnownSourceExtension removes a recognized TypeScript or JavaScript file
// extension from value. Declaration extensions (.d.ts, .d.mts, .d.cts) are
// tried first. Falls back to stripping any extension via path.Ext.
func stripKnownSourceExtension(value string) string {
  lower := strings.ToLower(value)
  for _, ext := range knownSourceExtensions {
    if strings.HasSuffix(lower, ext) {
      return value[:len(value)-len(ext)]
    }
  }
  return strings.TrimSuffix(value, path.Ext(value))
}
