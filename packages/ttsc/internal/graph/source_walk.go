package graph

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// sourceWalk is the one descent through the declarations of a source: which of
// them have a node, and which node owns each use written there.
//
// Every pass of the build reads these lists. While each pass descended by
// itself, a declaration that one of them knew and another did not left uses
// without an owner or edges without their node (samchon/ttsc#4010,
// samchon/ttsc#4011).
type sourceWalk struct {
  file *shimast.SourceFile
  path string

  // declarations are the declarations with a node, each before what it holds.
  declarations []sourceDeclaration

  // uses are the subtrees whose calls, reads and types belong to a node. A
  // subtree can belong to several: a property and its class both own it.
  uses []sourceUse
}

// sourceDeclaration is a declaration that has a node.
type sourceDeclaration struct {
  id   string
  name string
  kind NodeKind
  node *shimast.Node

  // closure marks a function declared inside another one.
  closure bool
}

// sourceUse is a subtree and the id of a node that owns what it uses.
type sourceUse struct {
  owner string
  node  *shimast.Node
}

// walkSource walks one source file.
func walkSource(file *shimast.SourceFile) *sourceWalk {
  walk := &sourceWalk{file: file, path: string(file.FileName())}
  walk.statements(file.Statements.Nodes)
  return walk
}

// statements walks the top level of a file, or the body of a namespace.
func (w *sourceWalk) statements(statements []*shimast.Node) {
  for _, statement := range statements {
    switch statement.Kind {
    case shimast.KindFunctionDeclaration:
      w.owned(statement, NodeFunction)
      // A function declared inside a function is still a name the runtime calls.
      // Much of the ecosystem writes its engine as closures inside a factory
      // (Vue's renderer chain lives inside `baseCreateRenderer`), so skipping
      // them would leave a blank where the flow the index exists to describe
      // sits. A closure ranks below the surface it hangs under and never takes a
      // tour seed; it answers when asked for by name.
      //
      // The bodies stay out. A closure is a node with edges, not source text.
      w.closures(statement)
    case shimast.KindClassDeclaration:
      w.members(w.named(statement, NodeClass), statement)
    case shimast.KindInterfaceDeclaration:
      w.members(w.named(statement, NodeInterface), statement)
    case shimast.KindTypeAliasDeclaration:
      w.members(w.owned(statement, NodeTypeAlias), statement)
    case shimast.KindEnumDeclaration:
      // A member initializer can call a function (`enum E { A = base() }`).
      w.owned(statement, NodeEnum)
    case shimast.KindVariableStatement:
      for _, binding := range variableBindings(statement) {
        w.variable(binding)
      }
    case shimast.KindModuleDeclaration:
      // `namespace X { … }`: its members are declarations in their own right. The
      // namespace itself is a grouping container, not a referenceable symbol the
      // graph models as a node.
      w.statements(moduleStatements(statement))
    default:
      // A statement that declares nothing still runs: a test suite's
      // `describe(() => it(() => schema.parse(x)))`, an entry file's
      // `bootstrap()`, a registration side effect. No declaration owns those
      // calls, so attributing edges to owners alone would drop every one of
      // them, and with them every test the graph could point at. The module
      // runs them, so the module owns them.
      w.use(moduleID(w.path), statement)
    }
  }
}

// variable walks one binding of a variable statement (`const a = 1, b = 2` has
// two) with the class, the object or the function that it holds.
//
// A destructuring pattern declares several names and is no node of its own. The
// module runs its initializer, as it runs a statement without a declaration, and
// owns every use in it. The members of a class written there keep their nodes,
// unless the binding has no name that tells them from those of another class.
func (w *sourceWalk) variable(binding *shimast.Node) {
  id := w.owned(binding, NodeVariable)
  if id == "" {
    w.use(moduleID(w.path), binding)
  }
  held := &sourceWalk{path: w.path}
  if class := boundClassExpression(binding); class != nil && classExpressionOwner(class) != "" {
    held.members(id, class)
  }
  held.objectMembers(binding.Initializer())
  held.closures(binding)
  w.declarations = append(w.declarations, held.declarations...)
  if id != "" {
    w.uses = append(w.uses, held.uses...)
  }
}

// members walks a class, an interface or the literal of a type alias, whose node
// is owner.
//
// A callable member owns its uses alone, so a call made inside one method is not
// confused with another's. A property shares them with owner: a question about
// `Class.prop` is precise, and one about the class keeps its dependencies. Any
// other member belongs to owner.
func (w *sourceWalk) members(owner string, statement *shimast.Node) {
  for _, member := range classMembers(statement) {
    id, kind := "", memberKind(member)
    if name := methodName(member.Symbol()); name != "" && kind != "" {
      id = w.declare(name, kind, member)
    }
    w.closures(member)
    if id != "" {
      w.use(id, member)
    }
    if id == "" || kind != NodeMethod {
      w.use(owner, member)
    }
  }
  // The references on the declaration itself rather than in a member belong to
  // the type node: a decorator factory call (`@Injectable()`), a type parameter
  // constraint (`<T extends Base>`), and a heritage type argument
  // (`extends Base<Payload>`).
  for _, decorator := range statement.Decorators() {
    w.use(owner, decorator)
  }
  for _, parameter := range statement.TypeParameters() {
    w.use(owner, parameter)
  }
  for _, clause := range heritageClauses(statement) {
    w.use(owner, clause)
  }
}

// objectMembers walks the statically named properties of an object literal, or
// nothing for another initializer. A nested literal uses its property as the
// next owner; a dynamic key supplies no stable identity.
func (w *sourceWalk) objectMembers(initializer *shimast.Node) {
  object := objectLiteralInitializer(initializer)
  if object == nil {
    return
  }
  for _, property := range object.Properties.Nodes {
    name, ok := objectDeclarationName(property)
    if !ok {
      continue
    }
    _, kind, _ := objectMemberIdentity(property)
    w.use(w.declare(name, kind, property), property)
    w.closures(property)
    if property.Kind == shimast.KindPropertyAssignment {
      w.objectMembers(property.Initializer())
    }
  }
}

// closures walks the functions a declaration's body declares, and those they
// declare in turn. A closure owns its direct uses, and the enclosing callable
// keeps them too, in the subtree it owns.
//
// A factory that closes over its state and returns local functions is how much of
// the ecosystem writes its engine: Vue's `patch`, `mountElement`, and
// `setupRenderEffect` are locals of `baseCreateRenderer`; a curried validator's
// real parse is a local of the function that binds its error class. Recording only
// what a file declares at its top level would leave that code out of the graph
// entirely.
//
// Only functions are recorded. A local `const i = 0` is a value, not a place code
// runs, and the graph would drown in them.
func (w *sourceWalk) closures(declaration *shimast.Node) {
  for _, closure := range ClosuresIn(declaration) {
    name, kind, ok := closureIdentity(closure)
    if !ok {
      continue
    }
    id := w.declare(name, kind, closure)
    w.declarations[len(w.declarations)-1].closure = true
    w.use(id, closure)
    w.closures(closure)
  }
}

// owned declares a statement or binding that owns its whole subtree. It answers
// the id of its node, or "" for one without a name.
func (w *sourceWalk) owned(node *shimast.Node, kind NodeKind) string {
  id := w.named(node, kind)
  if id != "" {
    w.use(id, node)
  }
  return id
}

// named declares a statement or binding under the name of its symbol. It answers
// the id of its node, or "" for one that the checker did not bind to a single
// named symbol: a destructuring pattern, or a declaration in the middle of an
// edit.
func (w *sourceWalk) named(node *shimast.Node, kind NodeKind) string {
  symbol := node.Symbol()
  if symbol == nil || shimast.SymbolNameOf(symbol) == "" {
    return ""
  }
  return w.declare(qualifiedName(symbol), kind, node)
}

func (w *sourceWalk) declare(name string, kind NodeKind, node *shimast.Node) string {
  id := nodeID(w.path, name, kind)
  w.declarations = append(w.declarations, sourceDeclaration{id: id, name: name, kind: kind, node: node})
  return id
}

func (w *sourceWalk) use(owner string, node *shimast.Node) {
  w.uses = append(w.uses, sourceUse{owner: owner, node: node})
}

// variableBindings returns the bindings of a variable statement.
func variableBindings(statement *shimast.Node) []*shimast.Node {
  return statement.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes
}

// moduleID is the node id of the file's module — the owner of what its top-level
// statements do.
func moduleID(path string) string {
  return nodeID(path, path, NodeModule)
}

// memberKind is the kind of node that a member of a class or interface has, or
// "" for a member that the graph does not model.
func memberKind(member *shimast.Node) NodeKind {
  switch member.Kind {
  case shimast.KindMethodDeclaration, shimast.KindMethodSignature,
    shimast.KindConstructor, shimast.KindGetAccessor, shimast.KindSetAccessor:
    return NodeMethod
  case shimast.KindPropertyDeclaration, shimast.KindPropertySignature, shimast.KindParameter:
    return NodeVariable
  }
  return ""
}

// classOf returns the class that a declaration is or holds, or nil.
func classOf(declaration *shimast.Node) *shimast.Node {
  switch declaration.Kind {
  case shimast.KindClassDeclaration:
    return declaration
  case shimast.KindVariableDeclaration:
    return boundClassExpression(declaration)
  }
  return nil
}

// closureIdentity returns the name and the kind of the node that a closure has,
// or false for one without an identity (see ClosureName).
func closureIdentity(closure *shimast.Node) (string, NodeKind, bool) {
  name, ok := ClosureName(closure)
  if closure.Kind == shimast.KindVariableDeclaration {
    return name, NodeVariable, ok
  }
  return name, NodeFunction, ok
}
