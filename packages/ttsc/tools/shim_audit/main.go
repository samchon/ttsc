// Package main is a mechanical completeness auditor for the typescript-go
// shim (`packages/ttsc/shim/*`).
//
// Background. ttsc re-exports typescript-go's `internal/*` packages through the
// shim so plugin authors (typia, nestia, third-party rules) never touch Go
// internals. A missing re-export is an ttsc bug, not a plugin bug — yet they
// keep being discovered one reactive report at a time. This tool computes the
// shortfall mechanically instead.
//
// The invariant. The shim should be TRANSITIVELY CLOSED over the operations of
// the types it already exposes. If the shim already aliases an upstream type T,
// then everything a plugin can *reach* starting from T should also be reachable
// through the shim. Four closure rules are checked:
//
//   - ENUM   every exported const whose type is an already-exposed enum type
//     must be re-exported. (This is the `SignatureKindConstruct` class.
//     `SignatureKind` is exposed but only `...Call` is, so
//     `...Construct` is a deterministic gap.)
//   - FUNC   every exported package-level func whose params and results are all
//     already-reachable types must be reachable. (A plugin holding those
//     types could call it, but can't.)
//   - ESCAPE every exported named type that appears in the signature of an
//     already-exposed operation but is not itself aliased. (A plugin can
//     obtain the value but cannot name its type.)
//   - PRODUCER every pointer-like compiler object consumed by a public shim
//     operation must be obtainable from an explicit root or a public operation
//     whose compiler-object inputs and receiver are themselves obtainable. A
//     type alias alone only makes the object nameable; it provides no value.
//
// What it deliberately does NOT find: UNEXPORTED helpers a plugin needs by name
// (e.g. `(*Checker).getMinArgumentCount`). Those are invisible to
// closure and must come from the consumer-demand scan. The audit prints the
// unexported method/func pool of exposed types as a triage list so the demand
// side has a bounded candidate set.
//
// Usage. This is its own Go module, so run it from its own directory (or via
// `pnpm --filter ttsc shim:audit [mode]`, which is what CI uses):
//
//  cd packages/ttsc/tools/shim_audit
//  go run . -anchor ../../bridge/ast -shim ../../bridge           # human report
//  go run . -md     -anchor ../../bridge/ast -shim ../../bridge   # markdown report
//  go run . -fix    -anchor ../../bridge/ast -shim ../../bridge   # regenerate enum closure
//  go run . -check  -anchor ../../bridge/ast -shim ../../bridge   # CI gate
//
// Only public declarations establish which compiler types and operations a
// plugin can name. Private references do not contribute to the surface.
package main

import (
  "bytes"
  "encoding/json"
  "flag"
  "fmt"
  "go/ast"
  "go/format"
  "go/parser"
  "go/token"
  "go/types"
  "maps"
  "os"
  "path/filepath"
  "regexp"
  "slices"
  "sort"
  "strings"

  "golang.org/x/tools/go/packages"
)

// defaultInternalPrefix is the compiler's internal tree.
const defaultInternalPrefix = "github.com/microsoft/TypeScript/tsc/internal/"

// internalPrefix is the internal tree of the target being audited (-internal).
var internalPrefix = defaultInternalPrefix

// shimDirs maps each full re-export shim directory to its upstream internal
// package suffix. Kept explicit (rather than globbed) so a new shim dir is a
// conscious add.
var shimDirs = map[string]string{
  "stringutil":       "stringutil",
  "ast":              "ast",
  "bundled":          "bundled",
  "checker":          "checker",
  "compiler":         "compiler",
  "core":             "core",
  "diagnosticwriter": "diagnosticwriter",
  "lsp":              "lsp",
  "parser":           "parser",
  "printer":          "printer",
  "scanner":          "scanner",
  "transformers":     "transformers",
  "tsoptions":        "tsoptions",
  "tspath":           "tspath",
  "vfs":              "vfs",
  "vfs/cachedvfs":    "vfs/cachedvfs",
  "vfs/osvfs":        "vfs/osvfs",
}

// linknameShimDirs maps deliberately partial bridges: go:linkname ones, and
// compiler/command, which only the native helper imports. They are scanned for
// their actual references and are covered by the directory gate, but do not
// claim to re-export every public symbol in the upstream package.
var linknameShimDirs = map[string]string{
  "astnav":           "astnav",
  "compiler/command": "compiler/command",
}

// auditOnlyInternal lists upstream internal packages that shim sources
// reference — go:linkname targets and blank imports that compile them into
// consumer binaries — without owning a shim directory of their own. They are
// loaded for type information so the shim import scan can resolve them; their
// exported surface then enters the ratcheted reachable-gap scan like any other
// loaded package, so unneeded helpers are accepted into baseline.json rather
// than silently skipped.
var auditOnlyInternal = []string{
  // shim/compiler/incremental.go linknames the incremental engine's
  // reference-graph functions (getReferencedFiles, fileAffectsGlobalScope).
  "execute/incremental",
}

// reachable groups upstream symbol names by package suffix.
type reachable map[string]map[string]bool

func (r reachable) has(pkg, name string) bool {
  m := r[pkg]
  return m != nil && m[name]
}
func (r reachable) add(pkg, name string) {
  if r[pkg] == nil {
    r[pkg] = map[string]bool{}
  }
  r[pkg][name] = true
}

// flowType identifies an internal compiler object in the public wrapper flow.
// Package suffixes retain nested shim ownership (for example vfs/osvfs).
type flowType struct {
  pkg  string
  name string
}

// producerSurface records the public shim operations that consume and
// produce pointer-like compiler objects. Values are operation names so a gap
// explains which public wrapper requires the missing producer.
type producerSurface struct {
  consumed   map[flowType]map[string]bool
  produced   map[flowType]map[string]bool
  operations []operationFlow
}

// operationFlow keeps results conditional on every compiler-object input and,
// for methods, an obtainable receiver. Flattening results into the unconditional
// producer set would let rootless function or method cycles satisfy the audit.
type operationFlow struct {
  receiver *flowType
  consumed map[flowType]map[string]bool
  produced map[flowType]map[string]bool
}

// localFlowDefinition resolves named callback and container contracts declared
// by the shim itself. Alias definitions preserve the surrounding pointer state;
// defined types expose their callable/container underlying shape but are not
// mistaken for the internal named type they were declared from.
type localFlowDefinition struct {
  expression ast.Expr
  aliases    map[string]string
  alias      bool
}

type localFlowVisit struct {
  name        string
  direction   flowDirection
  pointerLike bool
}

func newProducerSurface() producerSurface {
  return producerSurface{
    consumed: map[flowType]map[string]bool{},
    produced: map[flowType]map[string]bool{},
  }
}

func (s producerSurface) add(direction flowDirection, typ flowType, operation string) {
  target := s.consumed
  if direction == flowProduce {
    target = s.produced
  }
  if target[typ] == nil {
    target[typ] = map[string]bool{}
  }
  target[typ][operation] = true
}

type flowDirection uint8

const (
  flowConsume flowDirection = iota
  flowProduce
)

func opposite(direction flowDirection) flowDirection {
  if direction == flowConsume {
    return flowProduce
  }
  return flowConsume
}

// linknameRe captures the trailing symbol name of a go:linkname target like
// `...internal/checker.(*Checker).getMinArgumentCount` or `...checker.foo`.
var linknameRe = newLinknameRe(defaultInternalPrefix)

// newLinknameRe matches go:linkname targets below one compiler's internal tree.
func newLinknameRe(prefix string) *regexp.Regexp {
  return regexp.MustCompile(`(?m)^//go:linkname\s+\S+\s+` +
    regexp.QuoteMeta(prefix) +
    `([A-Za-z0-9_/]+)\.(?:\(\*?[A-Za-z0-9_]+\)\.)?([A-Za-z0-9_]+)`)
}

// shimSurface keeps candidate exports until the compiler packages are loaded.
// The linked functions have a separate signature check in checkLinknameSignatures.
type shimSurface struct {
  reachable
  functions  reachable
  candidates map[*ast.Ident]flowType
  files      map[string][]*ast.File
  fset       *token.FileSet
  producers  *producerSurface
}

func (s shimSurface) has(pkg, name string) bool {
  return s.reachable.has(pkg, name) || s.functions.has(pkg, name)
}

// scanShimReachable collects export candidates in one parse per file.
func scanShimReachable(shimRoot string) (shimSurface, error) {
  r := shimSurface{
    functions: reachable{}, candidates: map[*ast.Ident]flowType{},
    files: map[string][]*ast.File{}, fset: token.NewFileSet(),
  }
  scanDir := func(dir, owner string) error {
    paths, err := shimSourceFiles(filepath.Join(shimRoot, dir))
    if err != nil {
      return err
    }
    for _, p := range paths {
      f, err := parser.ParseFile(r.fset, p, nil, parser.SkipObjectResolution|parser.ParseComments)
      if err != nil {
        return fmt.Errorf("%s: %w", p, err)
      }
      // alias map: local import name -> internal pkg suffix
      alias := map[string]string{}
      for _, imp := range f.Imports {
        path := strings.Trim(imp.Path.Value, `"`)
        if !strings.HasPrefix(path, internalPrefix) {
          continue
        }
        suffix := strings.TrimPrefix(path, internalPrefix)
        name := suffix[strings.LastIndex(suffix, "/")+1:]
        if imp.Name != nil {
          name = imp.Name.Name
        }
        alias[name] = suffix
      }
      r.collectFunctions(f, owner, alias)
      r.files[owner] = append(r.files[owner], f)
    }
    return nil
  }
  for dir, owner := range shimDirs {
    if err := scanDir(dir, owner); err != nil {
      return shimSurface{}, err
    }
  }
  for dir, owner := range linknameShimDirs {
    if err := scanDir(dir, owner); err != nil {
      return shimSurface{}, err
    }
  }
  return r, nil
}

// collectFunctions records public forwarders, aliases and linked functions.
// A method or a private helper supplies no package export (samchon/ttsc#3079).
func (s shimSurface) collectFunctions(file *ast.File, owner string, imports map[string]string) {
  linked := map[string]bool{}
  for _, decl := range file.Decls {
    switch d := decl.(type) {
    case *ast.FuncDecl:
      if d.Recv == nil && d.Name.IsExported() {
        if d.Body == nil {
          linked[d.Name.Name] = true
        } else {
          s.collectForwarder(d, owner, imports)
        }
      }
    case *ast.GenDecl:
      if d.Tok != token.VAR {
        continue
      }
      for _, spec := range d.Specs {
        values := spec.(*ast.ValueSpec)
        for i, name := range values.Names {
          if !name.IsExported() || i >= len(values.Values) {
            continue
          }
          sel, ok := ast.Unparen(values.Values[i]).(*ast.SelectorExpr)
          if !ok {
            continue
          }
          if id, ok := ast.Unparen(sel.X).(*ast.Ident); ok && imports[id.Name] != "" {
            s.candidates[name] = flowType{pkg: imports[id.Name], name: sel.Sel.Name}
          }
        }
      }
    }
  }
  for _, group := range file.Comments {
    for _, comment := range group.List {
      if !strings.HasPrefix(comment.Text, "//go:linkname") {
        continue
      }
      if match := linknameRe.FindStringSubmatch(comment.Text); match != nil {
        fields := strings.Fields(comment.Text)
        if linked[fields[1]] && !strings.Contains(fields[2], ".(") {
          s.functions.add(match[1], match[2])
        }
      }
    }
  }
}

// collectForwarder ties the public name to its own call. Separate references
// elsewhere in the package cannot establish that connection (samchon/ttsc#3339).
func (s shimSurface) collectForwarder(fn *ast.FuncDecl, owner string, imports map[string]string) {
  if fn.Type.TypeParams != nil || len(fn.Body.List) != 1 {
    return
  }
  var expr ast.Expr
  switch stmt := fn.Body.List[0].(type) {
  case *ast.ReturnStmt:
    if len(stmt.Results) != 1 {
      return
    }
    expr = stmt.Results[0]
  case *ast.ExprStmt:
    expr = stmt.X
  default:
    return
  }
  call, ok := ast.Unparen(expr).(*ast.CallExpr)
  if !ok {
    return
  }
  sel, ok := ast.Unparen(call.Fun).(*ast.SelectorExpr)
  if !ok || sel.Sel.Name != fn.Name.Name {
    return
  }
  pkg, ok := ast.Unparen(sel.X).(*ast.Ident)
  if !ok || imports[pkg.Name] != owner {
    return
  }
  i := 0
  variadic := false
  for _, field := range fn.Type.Params.List {
    _, variadic = field.Type.(*ast.Ellipsis)
    if len(field.Names) == 0 || i+len(field.Names) > len(call.Args) {
      return
    }
    for _, name := range field.Names {
      arg, ok := ast.Unparen(call.Args[i]).(*ast.Ident)
      if !ok || arg.Name != name.Name || name.Name == pkg.Name {
        return
      }
      i++
    }
  }
  if i != len(call.Args) || variadic != call.Ellipsis.IsValid() {
    return
  }
  // A named result can shadow the import just like a parameter.
  if fn.Type.Results != nil {
    for _, field := range fn.Type.Results.List {
      for _, name := range field.Names {
        if name.Name == pkg.Name {
          return
        }
      }
    }
  }
  s.candidates[fn.Name] = flowType{pkg: owner, name: fn.Name.Name}
}

// bridgeImports reuses the exact packages that supplied the compiler
// signatures. Loading another copy would give named types different identities.
type bridgeImports map[string]*types.Package

func (imports bridgeImports) include(pkg *types.Package) {
  if imports[pkg.Path()] != nil {
    return
  }
  imports[pkg.Path()] = pkg
  for _, imported := range pkg.Imports() {
    imports.include(imported)
  }
}

func (imports bridgeImports) Import(path string) (*types.Package, error) {
  if pkg := imports[path]; pkg != nil {
    return pkg, nil
  }
  return nil, fmt.Errorf("package %q is outside the compiler graph", path)
}

// resolveExports checks the declarations of all target files together. Go
// permits widening a result to any and assigning a function to an interface.
// Neither preserves the signature a plugin can call (#3474).
func (s *shimSurface) resolveExports(inner map[string]*packages.Package) {
  if len(s.files) == 0 {
    return
  }
  imports := bridgeImports{"unsafe": types.Unsafe}
  for _, pkg := range inner {
    imports.include(pkg.Types)
  }
  // The native module check diagnoses build errors. Here a missing import
  // or a declaration for another platform must not stop independent exports
  // from being checked. Only a resolved, identical signature proves coverage.
  config := types.Config{
    Importer: imports, IgnoreFuncBodies: true, DisableUnusedImportCheck: true,
    Error: func(error) {},
  }
  s.reachable = reachable{}
  functions := reachable{}
  for pkg, names := range s.functions {
    functions[pkg] = maps.Clone(names)
  }
  s.functions = functions
  for owner, files := range s.files {
    info := types.Info{Defs: map[*ast.Ident]types.Object{}}
    bridge, _ := config.Check("bridge/"+owner, s.fset, files, &info)
    for id, obj := range info.Defs {
      if obj == nil || !obj.Exported() || obj.Parent() != bridge.Scope() {
        continue
      }
      if name, ok := obj.(*types.TypeName); ok {
        if alias, ok := name.Type().(*types.Alias); ok {
          s.collectAlias(alias)
        }
        continue
      }
      target, ok := s.candidates[id]
      if !ok || inner[target.pkg] == nil {
        continue
      }
      fn, ok := inner[target.pkg].Types.Scope().Lookup(target.name).(*types.Func)
      if ok && types.Identical(obj.Type().Underlying(), fn.Signature()) {
        functions.add(target.pkg, target.name)
      }
    }
  }
}

// Follow public aliases through private names as gen_facade.newAliasIndex
// does. A specialization only names one instance of a generic type.
func (s shimSurface) collectAlias(export *types.Alias) {
  for t := export.Rhs(); ; {
    var target *types.TypeParamList
    var args *types.TypeList
    switch value := t.(type) {
    case *types.Alias:
      target, args = value.TypeParams(), value.TypeArgs()
    case *types.Named:
      target, args = value.TypeParams(), value.TypeArgs()
    default:
      return
    }
    if pkg, name, internal := namedInfo(t); internal && coversType(export, target, args) {
      s.add(pkg, name)
    }
    alias, ok := t.(*types.Alias)
    if !ok {
      return
    }
    t = alias.Rhs()
  }
}

// coversType checks that the bridge forwards its parameters in order and
// accepts every argument the target allows. Instantiating in reverse also
// substitutes references between parameters in dependent constraints (#3557).
func coversType(export *types.Alias, target *types.TypeParamList, args *types.TypeList) bool {
  params := export.TypeParams()
  if params.Len() != args.Len() || params.Len() != target.Len() {
    return false
  }
  if params.Len() == 0 {
    return true
  }
  reverse := make([]types.Type, params.Len())
  for i := range params.Len() {
    if !types.Identical(params.At(i), args.At(i)) {
      return false
    }
    reverse[i] = target.At(i)
  }
  _, err := types.Instantiate(nil, export, reverse, true)
  return err == nil
}

// scanShimEnumExports records constants that an owning shim actually publishes.
// References inside another shim's functions do not make an enum member public.
// Generation excludes its previous output so rewriting a family preserves all
// required members instead of writing only additions since the previous run.
func scanShimEnumExports(shimRoot string, includeGenerated bool) (reachable, error) {
  exports := reachable{}
  fset := token.NewFileSet()
  for dir, suffix := range shimDirs {
    paths, err := shimSourceFiles(filepath.Join(shimRoot, dir))
    if err != nil {
      return nil, err
    }
    for _, filename := range paths {
      if !includeGenerated && filepath.Base(filename) == "enums_gen.go" {
        continue
      }
      file, err := parser.ParseFile(fset, filename, nil, parser.SkipObjectResolution)
      if err != nil {
        return nil, err
      }
      aliases := map[string]bool{}
      for _, imp := range file.Imports {
        if strings.Trim(imp.Path.Value, `"`) != internalPrefix+suffix {
          continue
        }
        name := filepath.Base(suffix)
        if imp.Name != nil {
          name = imp.Name.Name
        }
        aliases[name] = true
      }
      for _, declaration := range file.Decls {
        group, ok := declaration.(*ast.GenDecl)
        if !ok || group.Tok != token.CONST {
          continue
        }
        for _, specification := range group.Specs {
          values := specification.(*ast.ValueSpec)
          for index, name := range values.Names {
            if !name.IsExported() || index >= len(values.Values) {
              continue
            }
            selector, ok := values.Values[index].(*ast.SelectorExpr)
            if !ok {
              continue
            }
            qualifier, ok := selector.X.(*ast.Ident)
            if ok && aliases[qualifier.Name] {
              exports.add(suffix, selector.Sel.Name)
            }
          }
        }
      }
    }
  }
  return exports, nil
}

// scanShimProducerSurface parses normal shim source and models value flow over
// exported package functions and methods. A pointer to an internal named type is a
// compiler-owned graph object: parameters consume one and results produce one.
// Callback variance is reversed for callback parameters and preserved for
// callback results, so an input callback's arguments count as values produced
// by the shim rather than values the plugin must somehow manufacture.
func scanShimProducerSurface(shimRoot string, inner map[string]*packages.Package) (producerSurface, error) {
  surface := newProducerSurface()
  localTypes := map[string]map[string]localFlowDefinition{}
  sources := map[string]map[string][]byte{}
  for dir, suffix := range shimDirs {
    paths, err := shimSourceFiles(filepath.Join(shimRoot, dir))
    if err != nil {
      return producerSurface{}, err
    }
    for _, path := range paths {
      src, err := os.ReadFile(path)
      if err != nil {
        return producerSurface{}, err
      }
      if sources[suffix] == nil {
        sources[suffix] = map[string][]byte{}
      }
      sources[suffix][path] = src
      imports, err := internalImportAliases(src, path)
      if err != nil {
        return producerSurface{}, err
      }
      for _, importedSuffix := range imports {
        if inner[importedSuffix] != nil {
          continue
        }
        if suffix == "compiler" && importedSuffix == "batch" && isPrivateCompilerBatchAdapter(src, path) {
          continue
        }
        return producerSurface{}, fmt.Errorf("%s: internal package %s has no loaded type information", path, importedSuffix)
      }
      definitions, err := scanLocalFlowDefinitions(src, path)
      if err != nil {
        return producerSurface{}, err
      }
      if localTypes[suffix] == nil {
        localTypes[suffix] = map[string]localFlowDefinition{}
      }
      for name, definition := range definitions {
        localTypes[suffix][name] = definition
      }
    }
  }
  for suffix, files := range sources {
    for path, src := range files {
      if err := scanProducerFile(src, path, suffix, localTypes[suffix], inner, &surface); err != nil {
        return producerSurface{}, err
      }
    }
  }
  return surface, nil
}

// isPrivateCompilerBatchAdapter identifies implementation code compiled only
// with a declared compiler's batch package. It exposes no declarations that
// could carry an unknown type into the pinned compiler's producer surface.
func isPrivateCompilerBatchAdapter(src []byte, filename string) bool {
  header, _, _ := bytes.Cut(src, []byte("\n"))
  if string(bytes.TrimSpace(header)) != "//go:build ttsc_compiler_batch" {
    return false
  }
  file, err := parser.ParseFile(token.NewFileSet(), filename, src, parser.SkipObjectResolution)
  if err != nil {
    return false
  }
  for _, decl := range file.Decls {
    switch node := decl.(type) {
    case *ast.FuncDecl:
      if node.Recv != nil || ast.IsExported(node.Name.Name) {
        return false
      }
    case *ast.GenDecl:
      if node.Tok != token.IMPORT {
        return false
      }
    default:
      return false
    }
  }
  return true
}

func scanLocalFlowDefinitions(src []byte, filename string) (map[string]localFlowDefinition, error) {
  aliases, err := internalImportAliases(src, filename)
  if err != nil {
    return nil, err
  }
  file, err := parser.ParseFile(token.NewFileSet(), filename, src, parser.SkipObjectResolution)
  if err != nil {
    return nil, fmt.Errorf("%s: %w", filename, err)
  }
  definitions := map[string]localFlowDefinition{}
  for _, decl := range file.Decls {
    gen, ok := decl.(*ast.GenDecl)
    if !ok || gen.Tok != token.TYPE {
      continue
    }
    for _, spec := range gen.Specs {
      typ, ok := spec.(*ast.TypeSpec)
      if !ok {
        continue
      }
      definitions[typ.Name.Name] = localFlowDefinition{
        expression: typ.Type,
        aliases:    aliases,
        alias:      typ.Assign.IsValid(),
      }
    }
  }
  return definitions, nil
}

func internalImportAliases(src []byte, filename string) (map[string]string, error) {
  file, err := parser.ParseFile(token.NewFileSet(), filename, src, parser.SkipObjectResolution)
  if err != nil {
    return nil, fmt.Errorf("%s: %w", filename, err)
  }
  aliases := map[string]string{}
  for _, imp := range file.Imports {
    path := strings.Trim(imp.Path.Value, `"`)
    if !strings.HasPrefix(path, internalPrefix) {
      continue
    }
    importedSuffix := strings.TrimPrefix(path, internalPrefix)
    name := importedSuffix[strings.LastIndex(importedSuffix, "/")+1:]
    if imp.Name != nil {
      name = imp.Name.Name
    }
    aliases[name] = importedSuffix
  }
  return aliases, nil
}

func scanProducerFile(src []byte, filename, suffix string, localTypes map[string]localFlowDefinition, inner map[string]*packages.Package, surface *producerSurface) error {
  file, err := parser.ParseFile(token.NewFileSet(), filename, src, parser.SkipObjectResolution)
  if err != nil {
    return fmt.Errorf("%s: %w", filename, err)
  }
  aliases, err := internalImportAliases(src, filename)
  if err != nil {
    return err
  }
  for _, decl := range file.Decls {
    fn, ok := decl.(*ast.FuncDecl)
    if !ok || !ast.IsExported(fn.Name.Name) {
      continue
    }
    operation := suffix + "." + fn.Name.Name
    if fn.Recv != nil && len(fn.Recv.List) > 0 {
      operation = suffix + "." + receiverTypeName(fn.Recv.List[0].Type) + "." + fn.Name.Name
    }
    operationSurface := newProducerSurface()
    collectFieldFlow(fn.Type.Params, aliases, localTypes, inner, flowConsume, false, operation, operationSurface)
    collectFieldFlow(fn.Type.Results, aliases, localTypes, inner, flowProduce, false, operation, operationSurface)
    if len(operationSurface.consumed) == 0 && len(operationSurface.produced) == 0 {
      continue
    }
    surface.operations = append(surface.operations, operationFlow{
      consumed: operationSurface.consumed,
      produced: operationSurface.produced,
    })
  }
  return nil
}

func receiverTypeName(expr ast.Expr) string {
  switch receiver := expr.(type) {
  case *ast.Ident:
    return receiver.Name
  case *ast.StarExpr:
    return receiverTypeName(receiver.X)
  case *ast.IndexExpr:
    return receiverTypeName(receiver.X)
  case *ast.IndexListExpr:
    return receiverTypeName(receiver.X)
  default:
    return "receiver"
  }
}

func collectFieldFlow(fields *ast.FieldList, aliases map[string]string, localTypes map[string]localFlowDefinition, inner map[string]*packages.Package, direction flowDirection, pointerLike bool, operation string, surface producerSurface) {
  collectFieldFlowSeen(fields, aliases, localTypes, inner, direction, pointerLike, operation, surface, map[localFlowVisit]bool{})
}

func collectFieldFlowSeen(fields *ast.FieldList, aliases map[string]string, localTypes map[string]localFlowDefinition, inner map[string]*packages.Package, direction flowDirection, pointerLike bool, operation string, surface producerSurface, seen map[localFlowVisit]bool) {
  if fields == nil {
    return
  }
  for _, field := range fields.List {
    collectTypeFlowSeen(field.Type, aliases, localTypes, inner, direction, pointerLike, operation, surface, seen)
  }
}

func collectTypeFlowSeen(expr ast.Expr, aliases map[string]string, localTypes map[string]localFlowDefinition, inner map[string]*packages.Package, direction flowDirection, pointerLike bool, operation string, surface producerSurface, seen map[localFlowVisit]bool) {
  switch node := expr.(type) {
  case *ast.StarExpr:
    collectTypeFlowSeen(node.X, aliases, localTypes, inner, direction, true, operation, surface, seen)
  case *ast.ArrayType:
    collectTypeFlowSeen(node.Elt, aliases, localTypes, inner, direction, false, operation, surface, seen)
  case *ast.Ellipsis:
    collectTypeFlowSeen(node.Elt, aliases, localTypes, inner, direction, false, operation, surface, seen)
  case *ast.MapType:
    collectTypeFlowSeen(node.Key, aliases, localTypes, inner, direction, false, operation, surface, seen)
    collectTypeFlowSeen(node.Value, aliases, localTypes, inner, direction, false, operation, surface, seen)
  case *ast.ChanType:
    collectTypeFlowSeen(node.Value, aliases, localTypes, inner, direction, false, operation, surface, seen)
  case *ast.ParenExpr:
    collectTypeFlowSeen(node.X, aliases, localTypes, inner, direction, pointerLike, operation, surface, seen)
  case *ast.IndexExpr:
    collectTypeFlowSeen(node.X, aliases, localTypes, inner, direction, pointerLike, operation, surface, seen)
    collectTypeFlowSeen(node.Index, aliases, localTypes, inner, direction, false, operation, surface, seen)
  case *ast.IndexListExpr:
    collectTypeFlowSeen(node.X, aliases, localTypes, inner, direction, pointerLike, operation, surface, seen)
    for _, index := range node.Indices {
      collectTypeFlowSeen(index, aliases, localTypes, inner, direction, false, operation, surface, seen)
    }
  case *ast.FuncType:
    collectFieldFlowSeen(node.Params, aliases, localTypes, inner, opposite(direction), false, operation, surface, seen)
    collectFieldFlowSeen(node.Results, aliases, localTypes, inner, direction, false, operation, surface, seen)
  case *ast.InterfaceType:
    collectFieldFlowSeen(node.Methods, aliases, localTypes, inner, direction, false, operation, surface, seen)
  case *ast.Ident:
    definition, local := localTypes[node.Name]
    if !local {
      return
    }
    visit := localFlowVisit{name: node.Name, direction: direction, pointerLike: pointerLike}
    if seen[visit] {
      return
    }
    seen[visit] = true
    collectTypeFlowSeen(definition.expression, definition.aliases, localTypes, inner, direction, definition.alias && pointerLike, operation, surface, seen)
  case *ast.SelectorExpr:
    qualifier, ok := node.X.(*ast.Ident)
    if !ok || !ast.IsExported(node.Sel.Name) {
      return
    }
    importedSuffix, internal := aliases[qualifier.Name]
    if !internal {
      return
    }
    typ := flowType{pkg: importedSuffix, name: node.Sel.Name}
    if pointerLike {
      surface.add(direction, typ, operation)
    } else if pkg := inner[importedSuffix]; pkg != nil && pkg.Types != nil {
      if typeName, ok := pkg.Types.Scope().Lookup(node.Sel.Name).(*types.TypeName); ok {
        collectGoTypeFlow(typeName.Type(), direction, false, operation, surface)
      }
    }
  }
}

// isShimSource selects production Go files across all target platforms.
// Tests and names ignored by Go cannot define the public bridge (#3080).
func isShimSource(entry os.DirEntry) bool {
  name := entry.Name()
  return !entry.IsDir() && !strings.HasPrefix(name, ".") && !strings.HasPrefix(name, "_") &&
    strings.HasSuffix(name, ".go") && !strings.HasSuffix(name, "_test.go")
}

// shimSourceFiles returns production files in name order. A partial tree may
// omit registered directories. A directory that exists must be readable.
func shimSourceFiles(dir string) ([]string, error) {
  entries, err := os.ReadDir(dir)
  if os.IsNotExist(err) {
    return nil, nil
  }
  if err != nil {
    return nil, err
  }
  var paths []string
  for _, entry := range entries {
    if isShimSource(entry) {
      paths = append(paths, filepath.Join(dir, entry.Name()))
    }
  }
  return paths, nil
}

// checkShimDirCoverage fails if any sub-directory of the shim root (at ANY
// depth) that contains non-test Go source is not registered as either a full
// re-export or an intentionally partial go:linkname bridge. This keeps the
// audit's package list honest: a newly-added shim — including a NESTED package
// like vfs/osvfs that a non-recursive, immediate-children scan would miss —
// cannot escape the gate by omission.
func checkShimDirCoverage(shimRoot string) error {
  var unmapped []string
  var walk func(dir, rel string) error
  walk = func(dir, rel string) error {
    entries, err := os.ReadDir(dir)
    if err != nil {
      return err
    }
    if rel != "" && !isRegisteredShimDir(rel) {
      for _, entry := range entries {
        if isShimSource(entry) {
          unmapped = append(unmapped, rel)
          break
        }
      }
    }
    for _, e := range entries {
      if !e.IsDir() {
        continue
      }
      childRel := e.Name()
      if rel != "" {
        childRel = rel + "/" + e.Name()
      }
      if err := walk(filepath.Join(dir, e.Name()), childRel); err != nil {
        return err
      }
    }
    return nil
  }
  if err := walk(shimRoot, ""); err != nil {
    return err
  }
  if len(unmapped) > 0 {
    sort.Strings(unmapped)
    return fmt.Errorf("shim dir(s) not registered for audit coverage: %s\n"+
      "  add a full re-export to shimDirs or a deliberate bridge to linknameShimDirs in tools/shim_audit/main.go", strings.Join(unmapped, ", "))
  }
  return nil
}

func isRegisteredShimDir(dir string) bool {
  if _, ok := shimDirs[dir]; ok {
    return true
  }
  _, ok := linknameShimDirs[dir]
  return ok
}

// loadInner loads the upstream internal packages via go/types, anchored in a
// shim module that requires typescript-go (same trick gen_shims uses).
func loadInner(anchorDir string) (map[string]*packages.Package, error) {
  var full []string
  expected := map[string]bool{}
  for _, suffix := range shimDirs {
    full = append(full, internalPrefix+suffix)
    expected[suffix] = true
  }
  for _, suffix := range auditOnlyInternal {
    full = append(full, internalPrefix+suffix)
    expected[suffix] = true
  }
  loaded, err := packages.Load(&packages.Config{
    Dir:  anchorDir,
    Mode: packages.LoadTypes | packages.NeedDeps | packages.NeedImports,
  }, full...)
  if err != nil {
    return nil, err
  }
  indexed, errored := indexInternalPackages(loaded)
  // A package that fails to load (or is missing entirely) must FAIL the audit,
  // never be silently skipped — otherwise a load error in any environment turns
  // the gate into a no-op that passes blind.
  failures := map[string]string{}
  for suffix := range expected {
    if _, ok := indexed[suffix]; ok {
      continue
    }
    failures[suffix] = errored[suffix]
    if failures[suffix] == "" {
      failures[suffix] = "did not load"
    }
  }
  if len(failures) > 0 {
    failed := make([]string, 0, len(failures))
    for suffix, message := range failures {
      failed = append(failed, suffix+": "+message)
    }
    sort.Strings(failed)
    return nil, fmt.Errorf("%d internal package(s) failed to load (audit would be incomplete):\n  %s",
      len(failed), strings.Join(failed, "\n  "))
  }
  roots := map[string]*packages.Package{}
  for suffix := range expected {
    roots[suffix] = indexed[suffix]
  }
  return roots, nil
}

// indexInternalPackages includes dependency packages because public contracts
// in a registered shim package can name callback/container types declared in an
// unregistered internal dependency. Dropping such a package would make the AST
// producer scan silently stop at the selector.
func indexInternalPackages(roots []*packages.Package) (map[string]*packages.Package, map[string]string) {
  indexed := map[string]*packages.Package{}
  errored := map[string]string{}
  visited := map[*packages.Package]bool{}
  var visit func(*packages.Package)
  visit = func(pkg *packages.Package) {
    if pkg == nil || visited[pkg] {
      return
    }
    visited[pkg] = true
    if strings.HasPrefix(pkg.PkgPath, internalPrefix) {
      suffix := strings.TrimPrefix(pkg.PkgPath, internalPrefix)
      switch {
      case len(pkg.Errors) > 0:
        errored[suffix] = pkg.Errors[0].Error()
      case pkg.Types == nil:
        errored[suffix] = "type information did not load"
      default:
        indexed[suffix] = pkg
      }
    }
    for _, imported := range pkg.Imports {
      visit(imported)
    }
  }
  for _, root := range roots {
    visit(root)
  }
  return indexed, errored
}

// namedInfo returns the defining package suffix and name of a named OR
// alias-to-named type, when it is a typescript-go internal type. Handling
// *types.Alias matters: an enum declared `type PragmaKindFlags = uint8` (a Go
// type alias to a basic) gives its member consts an *types.Alias type, and a
// bare *types.Named assertion would drop them — leaving a partial re-export of
// that partially re-exported enum invisible to the zero-tolerance ENUM check.
func namedInfo(t types.Type) (pkgSuffix, name string, ok bool) {
  var obj *types.TypeName
  switch n := t.(type) {
  case *types.Named:
    obj = n.Obj()
  case *types.Alias:
    obj = n.Obj()
  default:
    return "", "", false
  }
  if obj.Pkg() == nil {
    return "", "", false
  }
  path := obj.Pkg().Path()
  if !strings.HasPrefix(path, internalPrefix) {
    return "", "", false
  }
  return strings.TrimPrefix(path, internalPrefix), obj.Name(), true
}

// An exposed alias can name a handle without exposing its representation.
// Follow other aliases one step at a time so an intermediate public name
// survives, including TableRef = Table = *TableData (samchon/ttsc#3378).
func exposedAlias(alias *types.Alias, r reachable) bool {
  pkg, name, internal := namedInfo(alias)
  if internal {
    return r.has(pkg, name)
  }
  return alias.Obj().Pkg() != nil && alias.Obj().Exported()
}

// isReachable reports whether a plugin holding only shim-exposed types could
// name/produce a value of type t.
func isReachable(t types.Type, r reachable, seen map[types.Type]bool) bool {
  if seen[t] {
    return true
  }
  seen[t] = true
  switch x := t.(type) {
  case *types.Basic:
    return true
  case *types.Alias:
    return exposedAlias(x, r) || isReachable(x.Rhs(), r, seen)
  case *types.Pointer:
    return isReachable(x.Elem(), r, seen)
  case *types.Slice:
    return isReachable(x.Elem(), r, seen)
  case *types.Array:
    return isReachable(x.Elem(), r, seen)
  case *types.Map:
    return isReachable(x.Key(), r, seen) && isReachable(x.Elem(), r, seen)
  case *types.Chan:
    return isReachable(x.Elem(), r, seen)
  case *types.Interface:
    return true // error / empty interface in practice
  case *types.Signature:
    return tupleReachable(x.Params(), r) && tupleReachable(x.Results(), r)
  case *types.TypeParam:
    return false
  case *types.Named:
    o := x.Obj()
    if o.Pkg() == nil {
      return true // builtin error etc.
    }
    path := o.Pkg().Path()
    if strings.HasPrefix(path, internalPrefix) {
      suffix := strings.TrimPrefix(path, internalPrefix)
      if _, shimmed := pkgIsShimmed(suffix); shimmed {
        return r.has(suffix, o.Name())
      }
      return false // internal pkg we do not shim at all
    }
    return o.Exported() // external module type the plugin can import directly
  default:
    return false
  }
}

func tupleReachable(t *types.Tuple, r reachable) bool {
  if t == nil {
    return true
  }
  for i := 0; i < t.Len(); i++ {
    if !isReachable(t.At(i).Type(), r, map[types.Type]bool{}) {
      return false
    }
  }
  return true
}

func pkgIsShimmed(suffix string) (string, bool) {
  for dir, s := range shimDirs {
    if s == suffix {
      return dir, true
    }
  }
  return "", false
}

// commonPrefix returns the longest common string prefix of names ("" if the
// slice is empty or the names share no prefix).
func commonPrefix(names []string) string {
  if len(names) == 0 {
    return ""
  }
  p := names[0]
  for _, n := range names[1:] {
    for !strings.HasPrefix(n, p) {
      p = p[:len(p)-1]
      if p == "" {
        return ""
      }
    }
  }
  return p
}

// attachUntypedConsts groups untyped exported consts into enum families by name.
// go/types reports a bit-reuse const like `ObjectFlagsContainsSpread = 1 << 22`
// as a plain int (no enum type), so its family must be recovered from the name.
// Each enum offers two candidate prefixes: its TYPE NAME, and — when distinct
// and >=3 chars — the common prefix of its already-typed members (the
// abbreviation case: OuterExpressionKinds' members are OEK*, including the
// untyped OEKExcludeJSDocTypeAssertion that carries no OuterExpressionKinds
// prefix). A const joins the family of its LONGEST matching prefix; a match must
// extend the prefix with an uppercase letter (a member-name boundary). Returns
// enum-type-name -> attached const names.
func attachUntypedConsts(enumNames []string, typedMembers map[string][]string, untyped []string) map[string][]string {
  type cand struct{ prefix, enum string }
  var cands []cand
  for _, en := range enumNames {
    cands = append(cands, cand{en, en})
    if lcp := commonPrefix(typedMembers[en]); len(lcp) >= 3 &&
      !strings.HasPrefix(lcp, en) && !strings.HasPrefix(en, lcp) {
      cands = append(cands, cand{lcp, en})
    }
  }
  sort.Slice(cands, func(i, j int) bool {
    if len(cands[i].prefix) != len(cands[j].prefix) {
      return len(cands[i].prefix) > len(cands[j].prefix)
    }
    if cands[i].prefix != cands[j].prefix {
      return cands[i].prefix < cands[j].prefix
    }
    return cands[i].enum < cands[j].enum
  })
  out := map[string][]string{}
  for _, cn := range untyped {
    for _, c := range cands {
      if len(cn) > len(c.prefix) && strings.HasPrefix(cn, c.prefix) &&
        cn[len(c.prefix)] >= 'A' && cn[len(c.prefix)] <= 'Z' {
        out[c.enum] = append(out[c.enum], cn)
        break
      }
    }
  }
  return out
}

// Finding kinds.
type finding struct {
  kind   string // ENUM / FUNC / ESCAPE / PRODUCER
  pkg    string
  symbol string
  detail string
}

func main() {
  md := flag.Bool("md", false, "emit markdown report")
  fix := flag.Bool("fix", false, "write enums_gen.go closing every exposed enum family (Layer 1)")
  check := flag.Bool("check", false, "CI gate: exit non-zero on any TIER-1 enum gap or any TIER-2/3 gap outside the baseline")
  writeBaseline := flag.Bool("write-baseline", false, "(re)generate the baseline of accepted TIER-2/3 gaps")
  baselinePath := flag.String("baseline", "baseline.json", "path to the accepted-gap baseline")
  anchor := flag.String("anchor", "./bridge/ast", "module dir anchoring the compiler require")
  shimRoot := flag.String("shim", "./bridge", "bridge root directory")
  internal := flag.String("internal", defaultInternalPrefix, "internal import prefix of the audited compiler target")
  flag.Parse()
  internalPrefix = *internal
  linknameRe = newLinknameRe(internalPrefix)

  // A shim directory that is not registered for audit coverage would silently
  // escape every check — close that hole before doing anything else.
  if err := checkShimDirCoverage(*shimRoot); err != nil {
    fmt.Fprintln(os.Stderr, "shim_audit:", err)
    os.Exit(2)
  }
  // A linked declaration whose signature drifted from its compiler target
  // still links, then corrupts arguments at run time; refuse it outright.
  if err := checkLinknameSignatures(*shimRoot, loadBridge); err != nil {
    fmt.Fprintln(os.Stderr, "shim_audit:", err)
    os.Exit(2)
  }

  r, err := scanShimReachable(*shimRoot)
  if err != nil {
    fmt.Fprintln(os.Stderr, "shim_audit:", err)
    os.Exit(1)
  }
  enumExports, err := scanShimEnumExports(*shimRoot, !*fix)
  if err != nil {
    fmt.Fprintln(os.Stderr, "shim_audit:", err)
    os.Exit(1)
  }
  inner, err := loadInner(*anchor)
  if err != nil {
    fmt.Fprintln(os.Stderr, "shim_audit:", err)
    os.Exit(1)
  }
  rootPackages := make([]*packages.Package, 0, len(inner))
  for _, pkg := range inner {
    rootPackages = append(rootPackages, pkg)
  }
  typeGraph, _ := indexInternalPackages(rootPackages)
  producerSurface, err := scanShimProducerSurface(*shimRoot, typeGraph)
  if err != nil {
    fmt.Fprintln(os.Stderr, "shim_audit:", err)
    os.Exit(1)
  }

  familyExports, err := scanShimEnumExports(*shimRoot, true)
  if err != nil {
    fmt.Fprintln(os.Stderr, "shim_audit:", err)
    os.Exit(1)
  }
  r.producers = &producerSurface
  findings, pool := analyze(r, inner, enumExports, familyExports)
  producerSurface = canonicalizeProducerSurface(producerSurface, typeGraph)

  switch {
  case *fix:
    if err := runFix(findings, *shimRoot); err != nil {
      fmt.Fprintln(os.Stderr, "shim_audit:", err)
      os.Exit(1)
    }
  case *writeBaseline:
    runWriteBaseline(findings, *baselinePath)
  case *check:
    runCheck(findings, producerSurface, *baselinePath)
  default:
    producerEvaluation := evaluateProducerSurface(producerSurface, nil)
    report(dedupe(append(findings, producerEvaluation.gaps...)), pool, *md)
  }
}

type producerEvaluation struct {
  gaps      []finding
  usedRoots map[string]bool
}

// evaluateProducerSurface computes the obtainable compiler-object set to a
// fixed point. Package operations are exposed immediately and methods after
// their receiver is obtainable, but either unlocks results only after every
// compiler-object input is obtainable. Explicit baseline roots participate in
// the same graph without exempting downstream objects.
func evaluateProducerSurface(surface producerSurface, roots map[string]string) producerEvaluation {
  reachable := map[flowType]bool{}
  for typ := range surface.produced {
    reachable[typ] = true
  }
  allTypes := map[flowType]bool{}
  for typ := range surface.consumed {
    allTypes[typ] = true
  }
  for typ := range surface.produced {
    allTypes[typ] = true
  }
  for _, operation := range surface.operations {
    if operation.receiver != nil {
      allTypes[*operation.receiver] = true
    }
    for typ := range operation.consumed {
      allTypes[typ] = true
    }
    for typ := range operation.produced {
      allTypes[typ] = true
    }
  }
  usedRoots := map[string]bool{}
  for key, rationale := range roots {
    if strings.TrimSpace(rationale) == "" {
      continue
    }
    typ, ok := parseProducerExemptionKey(key)
    if !ok || !allTypes[typ] || reachable[typ] {
      continue
    }
    reachable[typ] = true
    usedRoots[key] = true
  }

  consumed := map[flowType]map[string]bool{}
  mergeFlows := func(target map[flowType]map[string]bool, flows map[flowType]map[string]bool) {
    for typ, operations := range flows {
      if target[typ] == nil {
        target[typ] = map[string]bool{}
      }
      for operation := range operations {
        target[typ][operation] = true
      }
    }
  }
  mergeFlows(consumed, surface.consumed)
  exposed := make([]bool, len(surface.operations))
  callable := make([]bool, len(surface.operations))
  for changed := true; changed; {
    changed = false
    for index, operation := range surface.operations {
      if !exposed[index] {
        if operation.receiver != nil && !reachable[*operation.receiver] {
          continue
        }
        exposed[index] = true
        changed = true
        mergeFlows(consumed, operation.consumed)
      }
      if callable[index] {
        continue
      }
      requirementsMet := true
      for typ := range operation.consumed {
        if !reachable[typ] {
          requirementsMet = false
          break
        }
      }
      if !requirementsMet {
        continue
      }
      callable[index] = true
      changed = true
      for typ := range operation.produced {
        if !reachable[typ] {
          reachable[typ] = true
        }
      }
    }
  }

  var findings []finding
  for typ, operations := range consumed {
    if reachable[typ] {
      continue
    }
    names := make([]string, 0, len(operations))
    for operation := range operations {
      names = append(names, operation)
    }
    sort.Strings(names)
    findings = append(findings, finding{
      kind:   "PRODUCER",
      pkg:    typ.pkg,
      symbol: typ.name,
      detail: "consumed by " + strings.Join(names, ", ") + " but no reachable public shim operation produces it",
    })
  }
  return producerEvaluation{gaps: dedupe(findings), usedRoots: usedRoots}
}

func parseProducerExemptionKey(key string) (flowType, bool) {
  separator := strings.LastIndexByte(key, '.')
  if separator <= 0 || separator == len(key)-1 {
    return flowType{}, false
  }
  return flowType{pkg: key[:separator], name: key[separator+1:]}, true
}

func canonicalizeProducerSurface(surface producerSurface, inner map[string]*packages.Package) producerSurface {
  canonical := newProducerSurface()
  copyDirection := func(direction flowDirection, flows map[flowType]map[string]bool) {
    for typ, operations := range flows {
      typ = canonicalFlowType(typ, inner)
      for operation := range operations {
        canonical.add(direction, typ, operation)
      }
    }
  }
  copyDirection(flowConsume, surface.consumed)
  copyDirection(flowProduce, surface.produced)
  for _, operation := range surface.operations {
    converted := operationFlow{
      consumed: map[flowType]map[string]bool{},
      produced: map[flowType]map[string]bool{},
    }
    if operation.receiver != nil {
      receiver := canonicalFlowType(*operation.receiver, inner)
      converted.receiver = &receiver
    }
    copyOperationDirection := func(target map[flowType]map[string]bool, flows map[flowType]map[string]bool) {
      for typ, operations := range flows {
        typ = canonicalFlowType(typ, inner)
        if target[typ] == nil {
          target[typ] = map[string]bool{}
        }
        for operation := range operations {
          target[typ][operation] = true
        }
      }
    }
    copyOperationDirection(converted.consumed, operation.consumed)
    copyOperationDirection(converted.produced, operation.produced)
    canonical.operations = append(canonical.operations, converted)
  }
  return canonical
}

func canonicalFlowType(typ flowType, inner map[string]*packages.Package) flowType {
  pkg := inner[typ.pkg]
  if pkg == nil || pkg.Types == nil {
    return typ
  }
  named, ok := pkg.Types.Scope().Lookup(typ.name).(*types.TypeName)
  if !ok {
    return typ
  }
  if pkgSuffix, name, ok := namedInfo(compilerObject(named.Type())); ok {
    return flowType{pkg: pkgSuffix, name: name}
  }
  return typ
}

// A caller can store a returned handle (Table = *Data) in a variable
// and pass &handle to a *Table parameter. Both need the Data producer.
// Stop at a defined type even if its underlying type is a pointer (#3378).
func compilerObject(t types.Type) types.Type {
  target := types.Unalias(t)
  for {
    pointer, ok := target.(*types.Pointer)
    if !ok {
      return target
    }
    target = types.Unalias(pointer.Elem())
  }
}

// addExposedMethodFlow checks the full method set, including promoted methods,
// and records producer edges when the caller supplies a surface. Resolve each
// receiver once across aliases such as Expression and Node. Prefer the exposed
// definition, then the first exposed alias in package and name order (#3378).
func addExposedMethodFlow(r reachable, inner map[string]*packages.Package, surface *producerSurface) (findings, pool []finding) {
  seen := map[*types.Named]bool{}
  for _, suffix := range slices.Sorted(maps.Keys(inner)) {
    scope := inner[suffix].Types.Scope()
    for _, name := range scope.Names() {
      typeName, ok := scope.Lookup(name).(*types.TypeName)
      if !ok || !r.has(suffix, name) {
        continue
      }
      named, ok := compilerObject(typeName.Type()).(*types.Named)
      if !ok {
        continue
      }
      // Only internal objects share a canonical receiver in the flow graph.
      if owner, target, internal := namedInfo(named); internal {
        if seen[named] || (typeName != named.Obj() && named.TypeArgs().Len() == 0 && inner[owner] != nil && r.has(owner, target)) {
          continue
        }
        seen[named] = true
      }
      receiverType := flowType{pkg: suffix, name: name}
      if record, ok := named.Underlying().(*types.Struct); ok && surface != nil {
        // Node.FlowNodeData exposes FlowNodeBase.FlowNode, which in turn
        // exposes FlowNode.Antecedents. A field requires its owner, so
        // cycles among fields cannot introduce a new root (#3378).
        var fields producerSurface
        for i := 0; i < record.NumFields(); i++ {
          field := record.Field(i)
          if !field.Exported() {
            continue
          }
          pointer, ok := types.Unalias(field.Type()).(*types.Pointer)
          if !ok {
            continue
          }
          owner, target, ok := namedInfo(compilerObject(pointer.Elem()))
          if !ok {
            continue
          }
          if fields.produced == nil {
            fields.produced = map[flowType]map[string]bool{}
          }
          fields.add(flowProduce, flowType{pkg: owner, name: target}, suffix+"."+name+"."+field.Name())
        }
        if len(fields.produced) != 0 {
          surface.operations = append(surface.operations, operationFlow{receiver: &receiverType, produced: fields.produced})
        }
      }
      receiver := types.Type(named)
      if _, isInterface := named.Underlying().(*types.Interface); !isInterface {
        receiver = types.NewPointer(named)
      }
      methods := types.NewMethodSet(receiver)
      for i := 0; i < methods.Len(); i++ {
        method, ok := methods.At(i).Obj().(*types.Func)
        if !ok {
          continue
        }
        if !method.Exported() {
          if isUsefulUnexported(method, r) {
            pool = append(pool, finding{"UNEXPORTED", suffix,
              name + "." + method.Name(), sigString(method.Signature())})
          }
          continue
        }
        signature := method.Signature()
        operation := suffix + "." + name + "." + method.Name()
        for _, esc := range escapingTypes(signature, r) {
          findings = append(findings, finding{"ESCAPE", esc[0], esc[1],
            "appears in exposed " + operation + " but is not aliased"})
        }
        if surface == nil {
          continue
        }
        methodSurface := newProducerSurface()
        collectGoTupleFlow(signature.Params(), flowConsume, operation, methodSurface)
        collectGoTupleFlow(signature.Results(), flowProduce, operation, methodSurface)
        if len(methodSurface.consumed) == 0 && len(methodSurface.produced) == 0 {
          continue
        }
        // Key the dependency to the exposed outer type, not the declaring
        // receiver of a promoted method: callers need an outer value to invoke
        // the selected method and never manufacture an embedded implementation
        // receiver directly.
        surface.operations = append(surface.operations, operationFlow{
          receiver: &receiverType,
          consumed: methodSurface.consumed,
          produced: methodSurface.produced,
        })
      }
    }
  }
  return findings, pool
}

func collectGoTupleFlow(tuple *types.Tuple, direction flowDirection, operation string, surface producerSurface) {
  collectGoTupleFlowSeen(tuple, direction, operation, surface, map[flowVisit]bool{})
}

type flowVisit struct {
  typ         types.Type
  direction   flowDirection
  pointerLike bool
}

func collectGoTupleFlowSeen(tuple *types.Tuple, direction flowDirection, operation string, surface producerSurface, seen map[flowVisit]bool) {
  if tuple == nil {
    return
  }
  for i := 0; i < tuple.Len(); i++ {
    collectGoTypeFlowSeen(tuple.At(i).Type(), direction, false, operation, surface, seen)
  }
}

func collectGoTypeFlow(typ types.Type, direction flowDirection, pointerLike bool, operation string, surface producerSurface) {
  collectGoTypeFlowSeen(typ, direction, pointerLike, operation, surface, map[flowVisit]bool{})
}

func collectGoTypeFlowSeen(typ types.Type, direction flowDirection, pointerLike bool, operation string, surface producerSurface, seen map[flowVisit]bool) {
  visit := flowVisit{typ: typ, direction: direction, pointerLike: pointerLike}
  if seen[visit] {
    return
  }
  seen[visit] = true
  switch current := typ.(type) {
  case *types.Alias:
    collectGoTypeFlowSeen(types.Unalias(current), direction, pointerLike, operation, surface, seen)
  case *types.Pointer:
    collectGoTypeFlowSeen(current.Elem(), direction, true, operation, surface, seen)
  case *types.Slice:
    collectGoTypeFlowSeen(current.Elem(), direction, false, operation, surface, seen)
  case *types.Array:
    collectGoTypeFlowSeen(current.Elem(), direction, false, operation, surface, seen)
  case *types.Map:
    collectGoTypeFlowSeen(current.Key(), direction, false, operation, surface, seen)
    collectGoTypeFlowSeen(current.Elem(), direction, false, operation, surface, seen)
  case *types.Chan:
    collectGoTypeFlowSeen(current.Elem(), direction, false, operation, surface, seen)
  case *types.Signature:
    collectGoTupleFlowSeen(current.Params(), opposite(direction), operation, surface, seen)
    collectGoTupleFlowSeen(current.Results(), direction, operation, surface, seen)
  case *types.Interface:
    current.Complete()
    for i := 0; i < current.NumMethods(); i++ {
      signature, ok := current.Method(i).Type().(*types.Signature)
      if !ok {
        continue
      }
      collectGoTupleFlowSeen(signature.Params(), opposite(direction), operation, surface, seen)
      collectGoTupleFlowSeen(signature.Results(), direction, operation, surface, seen)
    }
  case *types.Named:
    if pointerLike {
      if pkg, name, ok := namedInfo(current); ok {
        surface.add(direction, flowType{pkg: pkg, name: name}, operation)
      }
    }
    if args := current.TypeArgs(); args != nil {
      for i := 0; i < args.Len(); i++ {
        collectGoTypeFlowSeen(args.At(i), direction, false, operation, surface, seen)
      }
    }
    switch underlying := current.Underlying().(type) {
    case *types.Interface, *types.Signature, *types.Slice, *types.Array, *types.Map, *types.Chan, *types.Pointer:
      collectGoTypeFlowSeen(underlying, direction, false, operation, surface, seen)
    }
  }
}

// analyze runs the upstream closure checks plus the unexported demand-pool scan and
// returns the deduped findings and pool.
func analyze(surface shimSurface, inner map[string]*packages.Package, enumExports, familyExports reachable) (findings, unexportedPool []finding) {
  surface.resolveExports(inner)
  r := surface.reachable
  findings, unexportedPool = addExposedMethodFlow(r, inner, surface.producers)
  for suffix, pkg := range inner {
    scope := pkg.Types.Scope()
    for name := range familyExports[suffix] {
      if _, exists := scope.Lookup(name).(*types.Const); !exists {
        findings = append(findings, finding{"ENUM_REMOVED", suffix, name, "previous public constant is absent from current upstream; resolve its migration before generation"})
      }
    }

    // CHECK 1 (ENUM): consts of an exposed enum type that are not re-exported.
    // Two passes so we also catch family members that upstream declares as
    // UNTYPED ints (e.g. `ObjectFlagsContainsSpread = 1 << 22`, which reuses
    // a bit position and drops the `ObjectFlags` annotation). go/types sees
    // those as plain ints, so a strict type-based grouping silently misses
    // them — a real blind spot the closure check must not have.
    constsByType := map[string][]string{} // "pkg.Type" -> member const names
    typeKey := map[string][2]string{}     // "pkg.Type" -> {pkgSuffix, typeName}

    // Seed a family for every exported named basic (int/string) type in this
    // package, keyed by the TYPE — not by whether any of its consts happens to
    // be typed. This is essential: an enum whose members are ALL untyped (every
    // member `= iota` / `1<<n` with no annotation, e.g. printer's
    // GeneratedIdentifierFlags) would otherwise never register as a family, and
    // a partial re-export of exactly that class would pass the gate.
    var enumNames []string
    for _, name := range scope.Names() {
      tn, ok := scope.Lookup(name).(*types.TypeName)
      if !ok || !tn.Exported() {
        continue
      }
      // Underlying() resolves through both *types.Named and *types.Alias, so an
      // enum declared as a basic type alias (`type PragmaKindFlags = uint8`) is
      // seeded as a family just like a defined type — otherwise its untyped
      // members would attach to nothing.
      if _, isBasic := tn.Type().Underlying().(*types.Basic); isBasic {
        enumNames = append(enumNames, name)
      }
    }

    var basicConsts []string // exported consts with an unnamed basic type
    for _, name := range scope.Names() {
      c, ok := scope.Lookup(name).(*types.Const)
      if !ok || !c.Exported() {
        continue
      }
      if ps, tn, ok := namedInfo(c.Type()); ok {
        key := ps + "." + tn
        constsByType[key] = append(constsByType[key], name)
        typeKey[key] = [2]string{ps, tn}
      } else if _, isBasic := c.Type().Underlying().(*types.Basic); isBasic {
        basicConsts = append(basicConsts, name)
      }
    }
    // Attach each untyped const to its enum family by name. attachUntypedConsts
    // matches the longest of each enum's prefixes — the type name, plus the
    // abbreviation prefix shared by its typed members — so untyped+unprefixed
    // members (e.g. OuterExpressionKinds' OEKExcludeJSDocTypeAssertion = 1<<6)
    // are not silently dropped from the enum-closure check.
    typedMembers := make(map[string][]string, len(enumNames))
    for _, en := range enumNames {
      typedMembers[en] = constsByType[suffix+"."+en]
    }
    for en, consts := range attachUntypedConsts(enumNames, typedMembers, basicConsts) {
      key := suffix + "." + en
      constsByType[key] = append(constsByType[key], consts...)
      typeKey[key] = [2]string{suffix, en}
    }
    for key, names := range constsByType {
      tk := typeKey[key]
      // Tier by partial exposure: an enum with SOME members already
      // re-exported but not all is the near-certain bug class
      // (e.g. SignatureKindCall present, SignatureKindConstruct absent).
      // An enum with zero members exposed is a deliberate type-only
      // aliasing choice — report it, but at INFO.
      var exposed, missing int
      for _, n := range names {
        if enumExports.has(suffix, n) {
          exposed++
        } else {
          missing++
        }
      }
      kind := "ENUM"
      detail := "member of exposed enum " + tk[1]
      previouslyExposed := false
      for _, name := range names {
        if familyExports.has(suffix, name) {
          previouslyExposed = true
          break
        }
      }
      // A bridge can expose members without publishing the type itself.
      // Generation must still preserve every sibling of that family.
      if !r.has(tk[0], tk[1]) && exposed == 0 && !previouslyExposed {
        continue
      }
      if exposed == 0 && !previouslyExposed {
        kind = "ENUM?"
        detail += " (type-only: NO members exposed — likely intentional)"
      } else {
        detail += fmt.Sprintf(" (PARTIAL: %d/%d members exposed — missing siblings)", exposed, exposed+missing)
      }
      for _, n := range names {
        if !enumExports.has(suffix, n) {
          findings = append(findings, finding{kind, suffix, n, detail})
        }
      }
    }

    // CHECK 2 (FUNC) + CHECK 3 (ESCAPE) over exported package-level funcs.
    for _, name := range scope.Names() {
      obj := scope.Lookup(name)
      fn, ok := obj.(*types.Func)
      if !ok || !fn.Exported() {
        continue
      }
      sig := fn.Signature()
      if sig.Recv() != nil || sig.TypeParams() != nil {
        continue
      }
      // An inferred function variable can return a value whose type no
      // bridge names. Check the signature even for covered functions (#3474).
      for _, esc := range escapingTypes(sig, r) {
        findings = append(findings, finding{"ESCAPE", esc[0], esc[1],
          "appears in exported func " + name + " but is not aliased"})
      }
      // FUNC: every param/result already reachable — usable but not exposed.
      if !surface.has(suffix, name) && tupleReachable(sig.Params(), r) && tupleReachable(sig.Results(), r) {
        findings = append(findings, finding{"FUNC", suffix, name,
          "all params/results already reachable — usable but not exposed"})
      }
    }
  }

  return dedupe(findings), dedupe(unexportedPool)
}

// escapingTypes returns [pkg,name] of exported internal named types in a
// signature that are not reachable through the shim.
func escapingTypes(sig *types.Signature, r reachable) [][2]string {
  var out [][2]string
  collect := func(t *types.Tuple) {
    if t == nil {
      return
    }
    for i := 0; i < t.Len(); i++ {
      walkNamed(t.At(i).Type(), r, func(ps, tn string, exported bool) {
        if exported && !r.has(ps, tn) {
          if _, ok := pkgIsShimmed(ps); ok {
            out = append(out, [2]string{ps, tn})
          }
        }
      })
    }
  }
  collect(sig.Params())
  collect(sig.Results())
  return out
}

// walkNamed visits the internal named types syntactically reachable from t and
// calls fn for each, descending pointers, slices, arrays, maps and channels —
// the shapes tsgo's exported signatures actually use. By design (TIER-3 escape
// detection is best-effort, ratcheted by baseline.json — not the airtight enum
// layer) it does NOT descend into struct fields, interface/func element types,
// or a generic Named's type arguments; an escaping type reachable only through
// one of those is left to the baseline.
func walkNamed(t types.Type, r reachable, fn func(ps, tn string, exported bool)) {
  switch x := t.(type) {
  case *types.Alias:
    if !exposedAlias(x, r) {
      walkNamed(x.Rhs(), r, fn)
    }
  case *types.Pointer:
    walkNamed(x.Elem(), r, fn)
  case *types.Slice:
    walkNamed(x.Elem(), r, fn)
  case *types.Array:
    walkNamed(x.Elem(), r, fn)
  case *types.Map:
    walkNamed(x.Key(), r, fn)
    walkNamed(x.Elem(), r, fn)
  case *types.Chan:
    walkNamed(x.Elem(), r, fn)
  case *types.Named:
    if ps, tn, ok := namedInfo(x); ok {
      fn(ps, tn, x.Obj().Exported())
    }
  }
}

// isUsefulUnexported keeps unexported methods whose params/results are all
// reachable — i.e. ones a plugin could actually call if linknamed.
func isUsefulUnexported(m *types.Func, r reachable) bool {
  sig := m.Signature()
  if sig.TypeParams() != nil {
    return false
  }
  return tupleReachable(sig.Params(), r) && tupleReachable(sig.Results(), r)
}

func sigString(sig *types.Signature) string {
  return strings.ReplaceAll(types.TypeString(sig, func(p *types.Package) string {
    return p.Name()
  }), "func", "")
}

func dedupe(in []finding) []finding {
  // Keep the lexicographically smallest detail per key so the report text is
  // deterministic when a type is reached through more than one path (map
  // iteration order would otherwise flap the human-readable detail). The
  // gate/baseline key is kind|pkg|symbol only, so this never affects pass/fail.
  idx := map[string]int{}
  var out []finding
  for _, f := range in {
    k := f.kind + "|" + f.pkg + "|" + f.symbol
    if i, ok := idx[k]; ok {
      if f.detail < out[i].detail {
        out[i].detail = f.detail
      }
      continue
    }
    idx[k] = len(out)
    out = append(out, f)
  }
  sort.Slice(out, func(i, j int) bool {
    if out[i].pkg != out[j].pkg {
      return out[i].pkg < out[j].pkg
    }
    if out[i].kind != out[j].kind {
      return out[i].kind < out[j].kind
    }
    return out[i].symbol < out[j].symbol
  })
  return out
}

// tierOf maps a finding kind to a confidence tier. Tier 1 is the near-certain
// bug class; higher tiers are progressively noisier candidate pools.
func tierOf(kind string) int {
  switch kind {
  case "ENUM", "ENUM_REMOVED": // public enum closure and migration failures
    return 1
  case "FUNC", "PRODUCER": // callable ops and constructible object flow
    return 2
  case "ESCAPE": // type returned by an exposed op but not aliased
    return 3
  default: // ENUM? type-only enums
    return 4
  }
}

func report(findings, pool []finding, md bool) {
  tiers := map[int][]finding{}
  for _, f := range findings {
    t := tierOf(f.kind)
    tiers[t] = append(tiers[t], f)
  }
  h := func(s string) {
    if md {
      fmt.Printf("\n## %s\n\n", s)
    } else {
      fmt.Printf("\n=== %s ===\n", s)
    }
  }
  row := func(f finding) {
    if md {
      fmt.Printf("| %s | %s | `%s` | %s |\n", f.kind, f.pkg, f.symbol, f.detail)
    } else {
      fmt.Printf("[%-5s] %s.%s — %s\n", f.kind, f.pkg, f.symbol, f.detail)
    }
  }
  thead := func() {
    if md {
      fmt.Printf("| Kind | Pkg | Symbol | Detail |\n|------|-----|--------|--------|\n")
    }
  }

  if md {
    fmt.Printf("# Shim closure audit\n\n")
  } else {
    fmt.Printf("=== Shim closure audit ===\n")
  }
  fmt.Printf("Tier 1 ENUM-COMPATIBILITY (near-certain bugs): %d | Tier 2 FUNC/PRODUCER: %d | Tier 3 ESCAPE: %d | Tier 4 type-only enums: %d | Unexported demand pool: %d\n",
    len(tiers[1]), len(tiers[2]), len(tiers[3]), len(tiers[4]), len(pool))

  h("TIER 1 — public enum closure and upstream migration")
  thead()
  for _, f := range tiers[1] {
    row(f)
  }

  h("TIER 2 — reachable funcs and consumed compiler objects without producers")
  thead()
  for _, f := range tiers[2] {
    row(f)
  }

  h("TIER 3 — escaping types (produced by an exposed op but not aliased)")
  thead()
  for _, f := range tiers[3] {
    row(f)
  }

  // Tier 4 (type-only enums) and the unexported pool are large/low-signal:
  // summarize by package rather than dumping every line.
  h("TIER 4 — type-only enums (no members exposed; likely intentional) — counts by pkg")
  fmt.Print(countByPkg(tiers[4]))

  h("UNEXPORTED demand pool (closure-invisible — needs consumer/agent signal) — counts by pkg")
  fmt.Print(countByPkg(pool))
  if !md {
    fmt.Printf("(re-run with a grep, e.g. `| grep '\\.getMin'`, to inspect specific candidates)\n")
  }
}

func countByPkg(in []finding) string {
  c := map[string]int{}
  for _, f := range in {
    c[f.pkg]++
  }
  keys := make([]string, 0, len(c))
  for k := range c {
    keys = append(keys, k)
  }
  sort.Strings(keys)
  var b strings.Builder
  for _, k := range keys {
    fmt.Fprintf(&b, "  %-16s %d\n", k, c[k])
  }
  return b.String()
}

// findingKey is the stable identity of a gap, used for baseline membership.
func findingKey(f finding) string { return f.kind + "|" + f.pkg + "|" + f.symbol }

// baselineFile is the on-disk schema of accepted TIER-2/3 gaps. TIER-1 enum
// gaps are never baselined. Producer gaps require a separate, reasoned root or
// ownership-boundary exemption because accepting an ordinary symbol gap must
// not waive object constructibility.
type baselineFile struct {
  Note               string            `json:"note"`
  Accepted           []string          `json:"accepted"`
  ProducerExemptions map[string]string `json:"producer_exemptions,omitempty"`
}

type baselineEvaluation struct {
  enumGaps       []finding
  enumRemovals   []finding
  newGaps        []finding
  producerGaps   []finding
  invalidReasons []string
  staleAccepted  int
  staleProducers []string
}

func evaluateBaseline(findings []finding, baseline baselineFile, usedProducerRoots map[string]bool) baselineEvaluation {
  accepted := map[string]bool{}
  for _, key := range baseline.Accepted {
    accepted[key] = true
  }
  evaluation := baselineEvaluation{}
  liveAccepted := map[string]bool{}
  for _, f := range findings {
    switch f.kind {
    case "ENUM":
      evaluation.enumGaps = append(evaluation.enumGaps, f)
    case "ENUM_REMOVED":
      evaluation.enumRemovals = append(evaluation.enumRemovals, f)
    case "FUNC", "ESCAPE":
      key := findingKey(f)
      liveAccepted[key] = true
      if !accepted[key] {
        evaluation.newGaps = append(evaluation.newGaps, f)
      }
    case "PRODUCER":
      evaluation.producerGaps = append(evaluation.producerGaps, f)
    }
  }
  for key := range accepted {
    if !liveAccepted[key] {
      evaluation.staleAccepted++
    }
  }
  for key, rationale := range baseline.ProducerExemptions {
    if strings.TrimSpace(rationale) == "" {
      evaluation.invalidReasons = append(evaluation.invalidReasons, key)
    }
    if !usedProducerRoots[key] {
      evaluation.staleProducers = append(evaluation.staleProducers, key)
    }
  }
  sort.Strings(evaluation.invalidReasons)
  sort.Strings(evaluation.staleProducers)
  return evaluation
}

// shimPackageName reads the package clause independently of the previous
// enum output so an incorrect generated package can be repaired.
func shimPackageName(dir string) (string, error) {
  paths, err := shimSourceFiles(dir)
  if err != nil {
    return "", err
  }
  fset := token.NewFileSet()
  for _, p := range paths {
    if filepath.Base(p) == "enums_gen.go" {
      continue
    }
    f, err := parser.ParseFile(fset, p, nil, parser.PackageClauseOnly)
    if err != nil {
      return "", err
    }
    return f.Name.Name, nil
  }
  return filepath.Base(dir), nil
}

// runFix writes shim/<pkg>/enums_gen.go for every package carrying TIER-1 enum
// gaps, re-exporting each missing member so the family is complete. Const
// re-exports carry no behavior and no ABI risk, so closing the whole family is
// always safe — and makes a partially re-exported enum family structurally impossible.
//
// A generated member handed over to an authored export no longer belongs in
// the output. Remove an obsolete file only when all of its members remain
// authored exports; an upstream removal is not silently accepted here.
func runFix(findings []finding, shimRoot string) error {
  var removed []string
  for _, f := range findings {
    if f.kind == "ENUM_REMOVED" {
      removed = append(removed, f.pkg+"."+f.symbol)
    }
  }
  if len(removed) != 0 {
    sort.Strings(removed)
    return fmt.Errorf("refusing enum generation: previous public constants absent from upstream: %s; resolve their migration first", strings.Join(removed, ", "))
  }
  byPkg := map[string][]string{}
  for _, f := range findings {
    if f.kind == "ENUM" {
      byPkg[f.pkg] = append(byPkg[f.pkg], f.symbol)
    }
  }
  authored, err := scanShimEnumExports(shimRoot, false)
  if err != nil {
    fmt.Fprintln(os.Stderr, "shim_audit:", err)
    os.Exit(1)
  }
  withGenerated, err := scanShimEnumExports(shimRoot, true)
  if err != nil {
    fmt.Fprintln(os.Stderr, "shim_audit:", err)
    os.Exit(1)
  }
  for dir, suffix := range shimDirs {
    if len(byPkg[suffix]) != 0 {
      continue
    }
    complete := len(withGenerated[suffix]) != 0
    for member := range withGenerated[suffix] {
      if !authored[suffix][member] {
        complete = false
        break
      }
    }
    if !complete {
      continue
    }
    filename := filepath.Join(shimRoot, dir, "enums_gen.go")
    if err := os.Remove(filename); err == nil {
      fmt.Printf("shim_audit: removed obsolete %s\n", filename)
    } else if !os.IsNotExist(err) {
      fmt.Fprintln(os.Stderr, "shim_audit:", err)
      os.Exit(1)
    }
  }
  if len(byPkg) == 0 {
    fmt.Println("shim_audit: no enum-family gaps remain")
    return nil
  }
  pkgs := make([]string, 0, len(byPkg))
  for p := range byPkg {
    pkgs = append(pkgs, p)
  }
  sort.Strings(pkgs)
  for _, pkg := range pkgs {
    names := byPkg[pkg]
    sort.Strings(names)
    dir := filepath.Join(shimRoot, pkg)
    pkgName, err := shimPackageName(dir)
    if err != nil {
      return err
    }
    alias := "inner" + pkgName
    var b strings.Builder
    b.WriteString("// Code generated by packages/ttsc/tools/shim_audit -fix. DO NOT EDIT.\n//\n")
    b.WriteString("// Completes every exposed enum family: re-exports each member not already\n")
    b.WriteString("// re-exported elsewhere in the shim package, so a plugin that can name the\n")
    b.WriteString("// enum type can name all of its values. Prevents a partially re-exported\n")
    b.WriteString("// family (a sibling const silently missing). Regenerate after a typescript-go bump with\n")
    b.WriteString("// `pnpm --filter ttsc shim:audit -fix`.\n\n")
    fmt.Fprintf(&b, "package %s\n\n", pkgName)
    fmt.Fprintf(&b, "import %s %q\n\n", alias, internalPrefix+pkg)
    b.WriteString("const (\n")
    for _, n := range names {
      fmt.Fprintf(&b, "\t%s = %s.%s\n", n, alias, n)
    }
    b.WriteString(")\n")
    out := filepath.Join(dir, "enums_gen.go")
    formatted, err := format.Source([]byte(b.String()))
    if err != nil {
      fmt.Fprintf(os.Stderr, "shim_audit: format %s: %v\n", out, err)
      formatted = []byte(b.String())
    }
    // Match the repo's gofmt-2spaces convention (see .vscode/gofmt-2spaces.sh)
    // so a later `pnpm format` does not churn these generated files.
    formatted = bytes.ReplaceAll(formatted, []byte("\t"), []byte("  "))
    if err := os.WriteFile(out, formatted, 0o644); err != nil {
      fmt.Fprintln(os.Stderr, "shim_audit:", err)
      os.Exit(1)
    }
    fmt.Printf("shim_audit: wrote %s (%d members)\n", out, len(names))
  }
  return nil
}

// runWriteBaseline records the current TIER-2/3 gaps as accepted, so the gate
// fails only on NEW ones. Producer exemptions are preserved rather than
// inferred: each root needs an explicit human rationale.
func runWriteBaseline(findings []finding, path string) {
  var keys []string
  for _, f := range findings {
    if f.kind == "FUNC" || f.kind == "ESCAPE" {
      keys = append(keys, findingKey(f))
    }
  }
  sort.Strings(keys)
  producerExemptions := map[string]string{}
  if existing, err := os.ReadFile(path); err == nil {
    var baseline baselineFile
    if err := json.Unmarshal(existing, &baseline); err != nil {
      fmt.Fprintf(os.Stderr, "shim_audit: parse %s: %v\n", path, err)
      os.Exit(2)
    }
    producerExemptions = baseline.ProducerExemptions
  }
  data, err := json.MarshalIndent(baselineFile{
    Note:               "Accepted TIER-2 (reachable funcs) and TIER-3 (escaping types) shim gaps. The gate fails on any gap NOT listed here; expose a symbol and remove its line, or run -write-baseline to accept new ones deliberately. TIER-1 enum and PRODUCER gaps are zero-tolerance; producer_exemptions must name genuine roots or ownership boundaries with non-empty rationales.",
    Accepted:           keys,
    ProducerExemptions: producerExemptions,
  }, "", "  ")
  if err != nil {
    fmt.Fprintln(os.Stderr, "shim_audit:", err)
    os.Exit(1)
  }
  if err := os.WriteFile(path, append(data, '\n'), 0o644); err != nil {
    fmt.Fprintln(os.Stderr, "shim_audit:", err)
    os.Exit(1)
  }
  fmt.Printf("shim_audit: wrote %s (%d accepted gaps)\n", path, len(keys))
}

// runCheck is the CI gate. It fails on any TIER-1 enum gap, any unreasoned
// producer gap, or any TIER-2/3 gap not present in the baseline.
func runCheck(findings []finding, surface producerSurface, path string) {
  baseline := baselineFile{}
  if data, err := os.ReadFile(path); err == nil {
    if err := json.Unmarshal(data, &baseline); err != nil {
      fmt.Fprintf(os.Stderr, "shim_audit: parse %s: %v\n", path, err)
      os.Exit(2)
    }
  } else {
    fmt.Fprintf(os.Stderr, "shim_audit: WARNING no baseline at %s; treating all func/type and producer gaps as new\n", path)
  }

  producerEvaluation := evaluateProducerSurface(surface, baseline.ProducerExemptions)
  findings = dedupe(append(findings, producerEvaluation.gaps...))
  evaluation := evaluateBaseline(findings, baseline, producerEvaluation.usedRoots)
  // Non-failing hygiene note: baseline lines that no longer match a gap (the
  // symbol got exposed) are dead weight; the ratchet stays safe but suggest a prune.
  if evaluation.staleAccepted > 0 {
    fmt.Fprintf(os.Stderr, "shim_audit: note: %d baseline entr(y/ies) no longer match a gap; prune with -write-baseline\n", evaluation.staleAccepted)
  }
  if len(evaluation.staleProducers) > 0 {
    fmt.Fprintf(os.Stderr, "shim_audit: note: unused producer exemptions: %s\n", strings.Join(evaluation.staleProducers, ", "))
  }

  if len(evaluation.enumGaps) == 0 && len(evaluation.enumRemovals) == 0 && len(evaluation.newGaps) == 0 &&
    len(evaluation.producerGaps) == 0 && len(evaluation.invalidReasons) == 0 {
    fmt.Println("shim_audit: OK — exposed enums, reachable symbols, and compiler-object producers are closed")
    return
  }
  if len(evaluation.enumGaps) > 0 {
    fmt.Fprintf(os.Stderr, "\nshim_audit: FAIL — %d enum-family member(s) of an EXPOSED enum are not re-exported.\n", len(evaluation.enumGaps))
    fmt.Fprintf(os.Stderr, "  This is a partially re-exported enum family. Fix mechanically: `pnpm --filter ttsc shim:audit -fix`.\n")
    for _, f := range evaluation.enumGaps {
      fmt.Fprintf(os.Stderr, "    ENUM   %s.%s\n", f.pkg, f.symbol)
    }
  }
  if len(evaluation.enumRemovals) > 0 {
    fmt.Fprintf(os.Stderr, "\nshim_audit: FAIL — %d previous public constant(s) are absent from upstream. Resolve their migration before generation.\n", len(evaluation.enumRemovals))
    for _, f := range evaluation.enumRemovals {
      fmt.Fprintf(os.Stderr, "    ENUM_REMOVED %s.%s\n", f.pkg, f.symbol)
    }
  }
  if len(evaluation.newGaps) > 0 {
    fmt.Fprintf(os.Stderr, "\nshim_audit: FAIL — %d new reachable gap(s) not in the baseline.\n", len(evaluation.newGaps))
    fmt.Fprintf(os.Stderr, "  Expose them in the shim, or accept deliberately: `pnpm --filter ttsc shim:audit -write-baseline`.\n")
    for _, f := range evaluation.newGaps {
      fmt.Fprintf(os.Stderr, "    %-6s %s.%s — %s\n", f.kind, f.pkg, f.symbol, f.detail)
    }
  }
  if len(evaluation.producerGaps) > 0 {
    fmt.Fprintf(os.Stderr, "\nshim_audit: FAIL — %d consumed compiler object(s) have no public producer.\n", len(evaluation.producerGaps))
    fmt.Fprintf(os.Stderr, "  Add a general exported producer, or document a genuine root or ownership boundary in producer_exemptions.\n")
    for _, f := range evaluation.producerGaps {
      fmt.Fprintf(os.Stderr, "    PRODUCER %s.%s — %s\n", f.pkg, f.symbol, f.detail)
    }
  }
  if len(evaluation.invalidReasons) > 0 {
    fmt.Fprintf(os.Stderr, "\nshim_audit: FAIL — %d producer exemption(s) have an empty rationale.\n", len(evaluation.invalidReasons))
    for _, key := range evaluation.invalidReasons {
      fmt.Fprintf(os.Stderr, "    PRODUCER-EXEMPTION %s\n", key)
    }
  }
  fmt.Fprintln(os.Stderr)
  os.Exit(1)
}
