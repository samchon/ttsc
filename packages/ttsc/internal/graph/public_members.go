package graph

import (
  "sort"
  "strconv"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/globalinputs"
)

// maxPublicMemberTypes bounds the types one file's public surface may reach. A
// recursive generic alias reaches a new type at every step and never ends.
const maxPublicMemberTypes = 20000

// PublicMemberIdentities lists the nodes that other files reach through the
// types a file makes public, in the order of those types.
//
// A declaration file prints an inferred object or class type by its members and
// leaves out who declares them. `const impl = { run() {} }` returned by an
// exported function therefore keeps its public shape when impl is renamed or
// another object takes its place, while the node behind `make().run` moves.
// Together with the shape, this answer tells whether another file's edges still
// name existing nodes.
//
// The walk enters object types and the classes and interfaces of this file. It
// stops at a class, interface, enum or namespace of another file, which the
// shape prints by name. A surface that reaches too many types answers with the
// file's text, so every edit counts as public.
//
// @evidence contracts/common.md#principled-implementation The checker's resolved types say which declarations a caller reaches, and each one is named exactly as the graph names its node.
// @evidence contracts/common.md#clear-and-simple-design One recursive walk from the exported symbols writes one comparable text.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No name pattern decides reach, and an unbounded surface is treated as moved rather than assumed equal.
// @evidence contracts/common.md#meaningful-documentation The comment gives the shape's gap, an example, the walk's limits and the answer beyond them.
// @evidence contracts/performance.md#efficient-algorithms Each reached type is visited once, its properties are sorted by name, and maxPublicMemberTypes bounds the population.
// @evidence contracts/performance.md#reuse-equivalent-work Types come from the generation's own checker, which keeps what it resolved for the later projection.
// @evidence contracts/performance.md#bound-retention-and-release-resources The visited set and the text live for one call, and the returned string holds no compiler object.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Compiler file names are used as opaque identities; no path is built or opened.
func PublicMemberIdentities(prog *driver.Program, file *shimast.SourceFile) string {
  return publicMemberIdentities(prog, file, maxPublicMemberTypes)
}

// publicMemberIdentities is PublicMemberIdentities for a surface of at most
// limit types.
func publicMemberIdentities(prog *driver.Program, file *shimast.SourceFile, limit int) string {
  walk := &publicMemberWalk{
    limit:   limit,
    checker: prog.Checker,
    file:    file,
    seen:    map[*shimchecker.Type]int{},
    modules: map[*shimast.Symbol]bool{},
  }
  if module := walk.checker.GetSymbolAtLocation(file.AsNode()); module != nil {
    walk.exports(module)
  }
  // Other files see every top-level name of a script and every name of an
  // augmentation without an export.
  walk.statements(file.Statements.Nodes, globalinputs.AffectsProgramWideTypes(file))
  if walk.exceeded {
    return file.Text()
  }
  return walk.out.String()
}

type publicMemberWalk struct {
  limit    int
  checker  *shimchecker.Checker
  file     *shimast.SourceFile
  seen     map[*shimchecker.Type]int
  modules  map[*shimast.Symbol]bool
  out      strings.Builder
  exceeded bool
}

// exports walks what a module or namespace exports from this file. A namespace
// can export itself.
func (w *publicMemberWalk) exports(module *shimast.Symbol) {
  if w.modules[module] {
    return
  }
  w.modules[module] = true
  exports := append([]*shimast.Symbol{}, shimchecker.Checker_getExportsOfModule(w.checker, module)...)
  sortSymbols(exports)
  for _, symbol := range exports {
    if shimast.SymbolFlagsOf(symbol)&shimast.SymbolFlagsAlias != 0 {
      symbol = shimchecker.Checker_getAliasedSymbol(w.checker, symbol)
    }
    if symbol != nil && w.declares(symbol) {
      w.symbol(symbol)
    }
  }
}

// statements walks the exported expressions of a statement list, and with all
// every declaration too.
func (w *publicMemberWalk) statements(statements []*shimast.Node, all bool) {
  for _, statement := range statements {
    switch {
    case statement.Kind == shimast.KindExportAssignment:
      w.visit(w.checker.GetTypeAtLocation(statement.AsExportAssignment().Expression))
    case !all:
    case statement.Kind == shimast.KindModuleDeclaration:
      w.statements(moduleStatements(statement), true)
    case statement.Kind == shimast.KindVariableStatement:
      for _, declaration := range variableBindings(statement) {
        w.visit(w.checker.GetTypeAtLocation(declaration.Name()))
      }
    case statement.Symbol() != nil:
      w.symbol(statement.Symbol())
    }
  }
}

// symbol walks what a name means as a value and as a type.
func (w *publicMemberWalk) symbol(symbol *shimast.Symbol) {
  w.out.WriteString(strconv.Quote(simpleName(symbol)))
  flags := shimast.SymbolFlagsOf(symbol)
  if flags&shimast.SymbolFlagsValue != 0 {
    w.visit(shimchecker.Checker_getTypeOfSymbol(w.checker, symbol))
  }
  if flags&(shimast.SymbolFlagsClass|shimast.SymbolFlagsInterface|shimast.SymbolFlagsTypeAlias) != 0 {
    w.visit(shimchecker.Checker_getDeclaredTypeOfSymbol(w.checker, symbol))
  }
  if flags&shimast.SymbolFlagsModule != 0 {
    w.exports(symbol)
  }
}

func (w *publicMemberWalk) visit(t *shimchecker.Type) {
  if t == nil || w.exceeded {
    return
  }
  union := t.Flags()&shimchecker.TypeFlagsUnionOrIntersection != 0
  if !union && t.Flags()&shimchecker.TypeFlagsObject == 0 {
    return
  }
  // A type met again repeats what its first visit wrote.
  if index, visited := w.seen[t]; visited {
    w.out.WriteString("^" + strconv.Itoa(index))
    return
  }
  if len(w.seen) == w.limit {
    w.exceeded = true
    return
  }
  w.seen[t] = len(w.seen)
  w.out.WriteString("{")
  defer w.out.WriteString("}")
  if union {
    for _, part := range t.Types() {
      w.visit(part)
    }
    return
  }
  symbol := t.Symbol()
  if t.ObjectFlags()&shimchecker.ObjectFlagsReference != 0 {
    for _, argument := range w.checker.GetTypeArguments(t) {
      w.visit(argument)
    }
    // The arguments cannot change who declares a member, so the generic
    // declaration answers for all its instances. A tuple declares none.
    if target := t.Target(); target != t {
      if symbol != nil {
        w.visit(target)
      }
      return
    }
  }
  if symbol != nil && w.namedElsewhere(symbol) {
    return
  }
  properties := append([]*shimast.Symbol{}, w.checker.GetPropertiesOfType(t)...)
  sortSymbols(properties)
  for _, property := range properties {
    w.out.WriteString(strconv.Quote(simpleName(property)) + strconv.Quote(memberIdentity(property)))
    w.visit(shimchecker.Checker_getTypeOfSymbol(w.checker, property))
  }
  for _, index := range w.checker.GetIndexInfosOfType(t) {
    w.visit(index.ValueType())
  }
  for _, kind := range []shimchecker.SignatureKind{shimchecker.SignatureKindCall, shimchecker.SignatureKindConstruct} {
    for _, signature := range w.checker.GetSignaturesOfType(t, kind) {
      w.out.WriteString("(")
      for _, parameter := range signature.Parameters() {
        w.visit(shimchecker.Checker_getTypeOfSymbol(w.checker, parameter))
      }
      w.out.WriteString(")")
      w.visit(w.checker.GetReturnTypeOfSignature(signature))
    }
  }
}

// namedElsewhere reports a type that the shape prints by name and another file
// declares. A class expression has no name to print.
func (w *publicMemberWalk) namedElsewhere(symbol *shimast.Symbol) bool {
  const named = shimast.SymbolFlagsClass | shimast.SymbolFlagsInterface | shimast.SymbolFlagsEnum | shimast.SymbolFlagsValueModule
  if shimast.SymbolFlagsOf(symbol)&named == 0 || w.declares(symbol) {
    return false
  }
  for _, declaration := range shimast.SymbolDeclarationsOf(symbol) {
    if declaration.Kind == shimast.KindClassExpression {
      return false
    }
  }
  return true
}

// declares reports whether the walked file holds a declaration of symbol.
func (w *publicMemberWalk) declares(symbol *shimast.Symbol) bool {
  for _, declaration := range shimast.SymbolDeclarationsOf(symbol) {
    if shimast.GetSourceFileOfNode(declaration) == w.file {
      return true
    }
  }
  return false
}

// memberIdentity is the id of the node a member's declaration has, or "" for a
// member declared inside a function, which has none.
func memberIdentity(property *shimast.Symbol) string {
  declaration := declarationNode(property)
  if declaration == nil {
    return ""
  }
  owner := declaration.Parent
  if isParameterProperty(declaration) {
    owner = owner.Parent
  }
  for ; owner != nil; owner = owner.Parent {
    if isFunctionLike(owner) {
      return ""
    }
  }
  return nodeID(string(shimast.GetSourceFileOfNode(declaration).FileName()), qualifiedName(property), symbolNodeKind(property))
}

// sortSymbols orders symbols by the name the source gives them.
func sortSymbols(symbols []*shimast.Symbol) {
  sort.SliceStable(symbols, func(left, right int) bool {
    return simpleName(symbols[left]) < simpleName(symbols[right])
  })
}
