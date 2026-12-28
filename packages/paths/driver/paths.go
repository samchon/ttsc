package paths

import (
  "path"
  "slices"
  "sort"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"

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
// The rewriter uses the program's own Checker and filesystem case policy,
// following TypeScript-Go's module-pattern precedence and emit-path model.
// Its per-program source index and ordered patterns are reused by all file
// walks; the AST traversal closure is allocated once per walk. Consumer names
// do not select transforms, and native paths become slash-separated specifiers
// only after output mapping.
//
// Principled implementation:
//
//  Program source membership and the Program's Checker determine eligible
//  module references. Helpers commit to the compiler's best paths pattern,
//  preserve its substitution order and map recognized source extensions to
//  emitted extensions. The compiler's own resolution decides what a directory
//  target names. Only eligible module literals change; global ambient module
//  names and locally bound require calls retain their meaning. Failed source or
//  output mapping leaves the specifier unchanged.
//
// Clear and simple design:
//
//  One rewriter owns the configuration snapshot and source index for this
//  Program. Syntax eligibility, alias resolution and output mapping are
//  separate helpers, so compiler path policy has one owner rather than a
//  different implementation for each supported AST shape.
//
// Prohibited implementation shortcuts:
//
//  Pattern keys and substitution targets come from compiler options, and
//  source membership comes from the Program. Extension constants represent
//  emitted language formats; they do not identify consumers or expected
//  outputs. Mutating owned AST string literals is the host's transform
//  protocol, not replacement of foreign methods or runtime globals.
//
// Meaningful documentation:
//
//  Native comments explain why dependency completeness is withheld and how
//  Checker facts delimit the rewrite. Helper documentation describes pattern
//  precedence, source membership, root containment and extension semantics;
//  member comments identify the stored configuration and source index. Each
//  topic has its own paragraph, following the documentation skill.
//
// OS-neutral implementation:
//
//  Every path follows TypeScript-Go's path rules instead of those of the
//  operating system, and normalized keys use the Program filesystem's actual
//  case policy. Root containment compares those keys and keeps the original
//  suffix spelling. Common-root inference rejects disjoint volumes.
//
// Efficient algorithms:
//
//  Construction indexes S source paths and orders P patterns once. Traversal
//  skips files without a mapped output path and otherwise visits N AST nodes
//  once, with one recursive closure per file. Each distinct specifier scans at
//  most P patterns once per Program, then the selected pattern's T targets;
//  each target performs a fixed number of hash lookups for recognized source
//  extensions and index names. A specifier whose first target is no Program
//  file reads the resolution the Program recorded for it; only a require call
//  in TypeScript has none and resolves once. Pattern precedence requires
//  finding the best match; sorted first-match resolution avoids sorting at
//  every literal.
//  Source indexing avoids scanning S files for each candidate, and per-Program
//  specifier and output-path caches avoid repeating resolution for shared
//  imports.
//
// Reuse equivalent work:
//
//  All file walks share the source index, ordered paths, specifier/output-path
//  caches and Checker of the same Program. Their validity is restricted to
//  that invocation's source membership, options and semantic snapshot. A later
//  Program constructs a new rewriter. ResumeSourceTransform reuses a tree only
//  after that rewriter gave each of its specifiers the same text.
//
// Bound retention and release resources:
//
//  This synchronous invocation owns the rewriter. It retains one source
//  entry per Program file and copied configuration targets, plus the active
//  traversal stack. No global cache, handle or background task survives the
//  call; those references become reclaimable when ApplyProgram returns.
func (plugin) ApplyProgram(prog *driver.Program, _ driver.PluginContext) error {
  rewriter := newRewriter(prog)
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
  if len(rewriter.patterns) == 0 || rewriter.outDir == "" || rewriter.rootDir == "" {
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

// rewriter holds the resolved tsconfig paths configuration used to rewrite
// module specifiers across an entire program.
type rewriter struct {
  // checker identifies module-loader bindings in the owning Program.
  checker *shimchecker.Checker

  // basePath anchors substitutions under the compiler's paths base.
  basePath string

  // canonicalFileName applies the Program filesystem's case policy.
  canonicalFileName func(string) string

  // jsxPreserve selects .jsx output for JSX-family source files.
  jsxPreserve bool

  // outDir is the normalized destination directory; empty disables mapping.
  outDir string

  // patterns preserves substitution order within compiler-ranked patterns.
  patterns []pathPattern

  // rootDir anchors each source suffix placed beneath outDir.
  rootDir string

  // sourceFiles maps canonical source identities to original normalized names,
  // without the sources of installed packages, which have no output.
  sourceFiles map[string]string

  // resolvedSpecs caches what the paths table says about a specifier, which is
  // the same for every file of this Program.
  resolvedSpecs map[string]resolvedSpec

  // resolvedOutputs caches source -> emitted output path mappings for this Program.
  resolvedOutputs map[string]string

  // modules answers what the compiler resolves the specifier of one file to. It
  // is nil in a rewriter built without a Program.
  modules *programModules
}

// resolvedSpec is the answer of the paths table for one specifier.
type resolvedSpec struct {
  // source is the Program source that the targets name, or "" without one.
  source string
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
  file     string
  resolved bool
}

// pathPattern is a single tsconfig paths entry with its wildcard pattern and
// ordered list of substitution targets.
type pathPattern struct {
  // pattern is an exact specifier or a pattern with at most one wildcard.
  pattern string

  // targets contains substitution candidates in tsconfig declaration order.
  targets []string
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

// newRewriter builds a rewriter from the program's compiler options.
// Patterns are sorted by decreasing specificity (longer literal prefix first)
// so the most-specific match wins on overlapping patterns.
func newRewriter(prog *driver.Program) *rewriter {
  caseSensitivity := fileSystemCaseSensitivity(prog)
  out := &rewriter{
    canonicalFileName: func(text string) string { return shimtspath.Canonicalize(caseSensitivity, text) },
    sourceFiles:       map[string]string{},
    resolvedSpecs:     map[string]resolvedSpec{},
    resolvedOutputs:   map[string]string{},
  }
  if prog == nil || prog.ParsedConfig == nil || prog.ParsedConfig.ParsedConfig == nil || prog.ParsedConfig.ParsedConfig.CompilerOptions == nil {
    return out
  }
  out.checker = prog.Checker
  out.modules = &programModules{program: prog.TSProgram, required: map[moduleRequest]resolvedModule{}}
  options := prog.ParsedConfig.ParsedConfig.CompilerOptions
  cwd := prog.TSProgram.GetCurrentDirectory()
  out.basePath = normalizePath(string(options.GetPathsBasePath(cwd)))
  out.jsxPreserve = options.Jsx == shimcore.JsxEmitPreserve
  out.outDir = optionalPath(string(options.OutDir), string(cwd))
  out.rootDir = optionalPath(string(options.RootDir), string(cwd))
  files := prog.SourceFiles()
  fileNames := make([]string, 0, len(files))
  for _, file := range files {
    fileNames = append(fileNames, normalizePath(string(file.FileName())))
  }
  if out.rootDir == "" {
    out.rootDir = inferredRootDir(string(options.ConfigFilePath), fileNames, string(cwd), caseSensitivity)
  }
  for index, file := range files {
    // The compiler emits no source of an installed package, so an alias that
    // names one has no output to point at (samchon/ttsc#2381).
    if !prog.TSProgram.IsSourceFileFromExternalLibrary(file) {
      out.sourceFiles[out.sourceKey(fileNames[index])] = fileNames[index]
    }
  }
  if options.Paths != nil {
    for key, targets := range options.Paths.Entries() {
      out.patterns = append(out.patterns, pathPattern{
        pattern: key,
        targets: append([]string(nil), targets...),
      })
    }
  }
  orderPatterns(out.patterns)
  return out
}

// fileSystemCaseSensitivity reports the Program filesystem's case policy,
// defaulting to case-sensitive when the program carries no filesystem (bare
// rewriters built by unit tests).
func fileSystemCaseSensitivity(prog *driver.Program) shimtspath.CaseSensitivity {
  if prog == nil || prog.FS == nil {
    return shimtspath.CaseSensitive
  }
  return shimvfs.CaseSensitivityOf(prog.FS)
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
    answer.file = string(module.ResolvedFileName)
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
      answer.file = string(module.ResolvedFileName)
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
  if fromOut := r.outputPathForSource(string(file.FileName())); fromOut != "" {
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
  if r == nil || file == nil || len(r.patterns) == 0 || r.outDir == "" || r.rootDir == "" {
    return
  }
  fromOut := r.outputPathForSource(string(file.FileName()))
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
  targetSource, ok := r.resolveSource(specifier, importer, usage)
  if !ok {
    return specifier, false
  }
  targetOut := r.outputPathForSource(targetSource)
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
// resolves to. Patterns are pre-sorted into tsc's precedence order, and like
// tsc's tryLoadModuleUsingPaths the resolution commits to the first (best)
// matching pattern: only that pattern's substitution targets are tried, in
// order, with extension and index fallbacks. When none of them names a
// program source the specifier stays unrewritten — falling through to a
// weaker pattern would rewrite at a module the type checker never resolved.
// Each target is combined with the paths base the way TypeScript-Go combines
// it, so a rooted target, such as one a `${configDir}` template expanded to,
// replaces the base instead of being appended to it.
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
func (r *rewriter) resolveSource(specifier string, importer *shimast.SourceFile, usage *shimast.Node) (string, bool) {
  spec := r.resolveSpec(specifier)
  if !spec.matched {
    return "", false
  }
  if r.modules != nil {
    answer := r.modules.recorded(importer, usage)
    if !answer.resolved && !spec.first {
      answer = r.modules.requires(importer, specifier)
    }
    if answer.resolved && answer.file == "" {
      return "", false
    }
    if answer.resolved && !spec.first && !isDeclarationSource(answer.file) {
      source := r.sourceFiles[r.sourceKey(answer.file)]
      return source, source != ""
    }
  }
  return spec.source, spec.source != ""
}

// resolveSpec answers a specifier from the paths table and the Program's file
// names alone.
func (r *rewriter) resolveSpec(specifier string) resolvedSpec {
  if cached, ok := r.resolvedSpecs[specifier]; ok {
    return cached
  }
  spec := resolvedSpec{}
  for _, pattern := range r.patterns {
    star, ok := matchPattern(pattern.pattern, specifier)
    if !ok {
      continue
    }
    spec.matched = true
    basePath := normalizePath(r.basePath)
    for index, target := range pattern.targets {
      candidate := shimtspath.CombinePaths(basePath, strings.Replace(target, "*", star, 1))
      if index == 0 {
        spec.source, spec.first = r.lookupFile(candidate)
      }
      if spec.source == "" {
        spec.source, _ = r.lookupSource(candidate)
      }
      if spec.source != "" {
        break
      }
    }
    break
  }
  if r.resolvedSpecs != nil {
    r.resolvedSpecs[specifier] = spec
  }
  return spec
}

// lookupSource checks whether candidate corresponds to a Program source that
// can produce an output, as a file or as a directory's index.
func (r *rewriter) lookupSource(candidate string) (string, bool) {
  if source, ok := r.lookupFile(candidate); ok {
    return source, true
  }
  // The candidate itself is the directory name. Stripping its suffix here would
  // search a different directory.
  index := strings.TrimSuffix(normalizePath(candidate), "/") + "/index"
  for _, ext := range sourceLookupExtensions {
    if source, ok := r.sourceFiles[r.canonicalKey(index+ext)]; ok {
      return source, true
    }
  }
  return "", false
}

// lookupFile checks whether candidate names a Program source file that can
// produce an output. Explicit module-format suffixes restrict replacement to
// their own source family, as in TypeScript-Go's tryAddingExtensions, and an
// unrecognized suffix such as `.service` is part of the file name, so source
// extensions are appended to the whole candidate. A trailing separator names a
// directory, never the file beside it.
func (r *rewriter) lookupFile(candidate string) (string, bool) {
  if strings.HasSuffix(candidate, "/") {
    return "", false
  }
  normalized := normalizePath(candidate)
  if source, ok := r.sourceFiles[r.canonicalKey(normalized)]; ok {
    return source, true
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
    if source, ok := r.sourceFiles[r.canonicalKey(stem+ext)]; ok {
      return source, true
    }
  }
  return "", false
}

// isDeclarationSource reports inputs that type-check but emit no target file.
func isDeclarationSource(source string) bool {
  lower := strings.ToLower(source)
  return strings.HasSuffix(lower, ".d.ts") ||
    strings.HasSuffix(lower, ".d.mts") ||
    strings.HasSuffix(lower, ".d.cts")
}

// sourceKey applies the compiler host's filesystem identity rule to one path.
// Synthetic test rewriters leave canonicalFileName nil and retain the previous
// exact-key behavior.
func (r *rewriter) sourceKey(value string) string {
  return r.canonicalKey(normalizePath(value))
}

func (r *rewriter) canonicalKey(normalized string) string {
  if r.canonicalFileName == nil {
    return normalized
  }
  return r.canonicalFileName(normalized)
}

// outputPathForSource maps a source file path to its emitted output path under
// outDir, swapping the source extension for the appropriate JS extension. Returns
// "" when outDir or rootDir is unset, or when source is outside rootDir.
func (r *rewriter) outputPathForSource(source string) string {
  if r.outDir == "" || r.rootDir == "" {
    return ""
  }
  if r.resolvedOutputs != nil {
    if cached, ok := r.resolvedOutputs[source]; ok {
      return cached
    }
  }
  rel, ok := r.pathBelowRootDir(source)
  if !ok {
    if r.resolvedOutputs != nil {
      r.resolvedOutputs[source] = ""
    }
    return ""
  }
  out := normalizePath(shimtspath.CombinePaths(r.outDir, replaceSourceExtension(rel, emittedExtension(rel, r.jsxPreserve))))
  if r.resolvedOutputs != nil {
    r.resolvedOutputs[source] = out
  }
  return out
}

// pathBelowRootDir returns source's path below rootDir, decided the way
// TypeScript-Go places an output under outDir
// (`outputpaths.GetSourceFilePathInNewDir`): rootDir contains source by the
// compiler host's case rule, and the rest keeps the source's own spelling. A
// Program can spell a file the way a paths target named it, such as
// `SRC/DIRECTORY/index.ts` below `src`, so an operating system's own path
// comparison, case-sensitive on POSIX even on a case-insensitive volume, would
// place it outside rootDir.
func (r *rewriter) pathBelowRootDir(source string) (string, bool) {
  root := normalizePath(r.rootDir)
  if !strings.HasSuffix(root, "/") {
    root += "/"
  }
  file := normalizePath(source)
  if len(file) <= len(root) || file[len(root)-1] != '/' ||
    r.sourceKey(file[:len(root)]) != r.sourceKey(root) {
    return "", false
  }
  return file[len(root):], true
}

// emittedExtension returns the output-file extension that TypeScript-Go writes
// for a given Program source. TypeScript/JavaScript-family sources are
// transpiled to the matching JavaScript runtime extension. Non-transpiled
// assets that the compiler copies verbatim — such as `.json` sources pulled in
// by resolveJsonModule — keep their original extension, so a rewritten
// specifier names the file the compiler actually emits instead of an invented
// `.js` sibling that never exists on disk.
func emittedExtension(source string, jsxPreserve bool) string {
  ext := path.Ext(source)
  switch strings.ToLower(ext) {
  case ".ts", ".js":
    return ".js"
  case ".mts", ".mjs":
    return ".mjs"
  case ".cts", ".cjs":
    return ".cjs"
  case ".tsx", ".jsx":
    if jsxPreserve {
      return ".jsx"
    }
    return ".js"
  default:
    return ext
  }
}

// matchPattern matches specifier against a tsconfig paths pattern (which may
// contain at most one "*" wildcard). Returns the captured wildcard segment and
// true on a match, or ("", false) otherwise. Exact patterns are matched with
// simple equality. The length guard mirrors tsc's isPatternMatch: a specifier
// shorter than the pattern's literal halves combined can still satisfy both
// the prefix and suffix probes ("@lib/x" against "@lib/x*x"), and slicing the
// star capture out of it would panic on inverted bounds.
func matchPattern(pattern string, specifier string) (string, bool) {
  star := strings.IndexByte(pattern, '*')
  if star < 0 {
    return "", pattern == specifier
  }
  prefix := pattern[:star]
  suffix := pattern[star+1:]
  if strings.IndexByte(suffix, '*') >= 0 {
    // More than one wildcard is not a pattern at all in tsc
    // (TryParsePattern discards it), so it must never match here either.
    return "", false
  }
  if len(specifier) < len(prefix)+len(suffix) ||
    !strings.HasPrefix(specifier, prefix) ||
    !strings.HasSuffix(specifier, suffix) {
    return "", false
  }
  return specifier[len(prefix) : len(specifier)-len(suffix)], true
}

// orderPatterns sorts patterns in place into tsc's matchPatternOrExact
// precedence: exact patterns (no wildcard) first, then wildcard patterns by
// decreasing literal-prefix length. Ranking by total literal length instead
// would steer a specifier at a long-suffix pattern ("*-styles") even though
// tsc resolves it through the longer prefix ("@app/*"), making the rewriter
// disagree with the type checker's own module resolution. Ties keep the
// tsconfig's declaration order, matching tsc's first-longest-prefix-wins scan.
func orderPatterns(patterns []pathPattern) {
  sort.SliceStable(patterns, func(i, j int) bool {
    a, b := patterns[i].pattern, patterns[j].pattern
    aExact, bExact := !strings.Contains(a, "*"), !strings.Contains(b, "*")
    if aExact != bExact {
      return aExact
    }
    return patternPrefixLength(a) > patternPrefixLength(b)
  })
}

// patternPrefixLength returns the length of the literal text before the "*"
// wildcard, or the whole pattern length for exact patterns.
func patternPrefixLength(pattern string) int {
  if i := strings.IndexByte(pattern, '*'); i >= 0 {
    return i
  }
  return len(pattern)
}

// optionalPath resolves value as a path relative to cwd when it is non-empty
// and not already absolute. Returns "" when value is empty.
func optionalPath(value string, cwd string) string {
  if value == "" {
    return ""
  }
  return normalizePath(shimtspath.CombinePaths(cwd, value))
}

// inferredRootDir mirrors TypeScript-Go's GetCommonSourceDirectory fallback
// chain for a project without an explicit rootDir: the tsconfig's directory
// when the program was loaded from one, else the deepest directory shared by
// every input file. The rewriter must anchor output paths exactly where tsgo
// anchors its own emit, or the rewritten specifiers drift from the real
// output layout.
//
// A tsconfig-loaded Program always carries its config path, so the shared
// directory fallback serves only a Program built without one. That fallback
// intersects every file name it is given, whereas TypeScript-Go excludes
// declaration files; the caller passes the Program's full source list.
func inferredRootDir(configFilePath string, fileNames []string, currentDirectory string, caseSensitivity shimtspath.CaseSensitivity) string {
  if configFilePath != "" {
    return normalizePath(shimtspath.GetDirectoryPath(configFilePath))
  }
  return commonSourceDir(fileNames, currentDirectory, caseSensitivity)
}

// commonSourceDir mirrors TypeScript-Go's
// computeCommonSourceDirectoryOfFilenames: the deepest directory shared by
// every file, intersected per normalized path component under the host's case
// sensitivity. Returns "" when the files share no root at all — on Windows, a
// `files` list spanning two volumes — so the caller skips output mapping
// instead of guessing. The previous byte-oriented walk hung there (#310):
// once the shared prefix shrank to a volume root, filepath.Dir handed back
// the backslash form ("C:\") while the termination guard compared it against
// the slash-normalized cursor ("C:/"), re-normalizing the same directory
// forever.
func commonSourceDir(fileNames []string, currentDirectory string, caseSensitivity shimtspath.CaseSensitivity) string {
  var common []string
  for _, fileName := range fileNames {
    components := shimtspath.GetNormalizedPathComponents(fileName, currentDirectory)
    // The base file name is not part of the common directory path.
    components = components[:len(components)-1]
    if common == nil {
      common = components
      continue
    }
    shared := 0
    limit := min(len(common), len(components))
    for shared < limit &&
      shimtspath.Canonicalize(caseSensitivity, common[shared]) ==
        shimtspath.Canonicalize(caseSensitivity, components[shared]) {
      shared++
    }
    if shared == 0 {
      return ""
    }
    common = common[:shared]
  }
  if len(common) == 0 {
    return ""
  }
  return shimtspath.GetPathFromPathComponents(common)
}

// normalizePath resolves the dots of a path and spells it as TypeScript-Go does:
// with forward slashes, and with a trailing one only on a root. The driver uses
// the path rules of TypeScript-Go alone, so a path of one platform means the same
// on every other.
func normalizePath(value string) string {
  if value == "" {
    return ""
  }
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

// replaceSourceExtension strips the known source extension from value and
// appends ext, producing the output file name.
func replaceSourceExtension(value string, ext string) string {
  return stripKnownSourceExtension(value) + ext
}
