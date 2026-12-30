package evidence

import (
  "slices"
  "sort"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

func scanTypeScriptInventoryAt(
  address artifactAddress,
  file *shimast.SourceFile,
) *artifactInventory {
  imports := collectImportBindings(file)
  defaults := collectDefaultExportBindings(file.Statements)
  locals := collectLocalExportNamesWithDefaults(file.Statements, defaults)
  unmarked := exportsUnmarkedDeclarations(file)
  inventory := &artifactInventory{
    Source:      file,
    Address:     address.Key,
    Path:        address.Display,
    Type:        artifactTypeScript,
    Imports:     imports,
    Exports:     collectModuleExportsWith(file, imports, locals, defaults, unmarked),
    UnitNodes:   map[string][]*shimast.Node{},
    UnitContent: map[string][]*shimast.Node{},
  }
  scan := newTypeScriptScan(file, inventory)
  scan.topExports = locals
  scan.collect(unmarked)
  withdrawHiddenHosts(inventory, scan.hosts)
  collectTypeScriptDeclarations(
    file,
    address.Key,
    address.Display,
    inventory,
    scan.hosts,
  )
  // Policy evaluation needs semantic host IDs, not the AST node associations
  // used to derive them. Declarations now retain those IDs directly, so release
  // the transient index before this inventory enters the immutable graph.
  inventory.UnitNodes = nil
  inventory.UnitContent = nil
  sort.Slice(inventory.Units, func(left int, right int) bool {
    if inventory.Units[left].Target != inventory.Units[right].Target {
      return inventory.Units[left].Target < inventory.Units[right].Target
    }
    return inventory.Units[left].Line < inventory.Units[right].Line
  })
  inventory.SemanticHash = computeInventorySemanticHash(inventory)
  inventory.HasSemanticHash = true
  return inventory
}

// withdrawHiddenHosts takes every declaration of a withdrawn identity out of
// the host set, once materialization has decided which identities are withdrawn.
//
// Withdrawal is a property of the **identity**, while `supportedHosts` is filled
// in one node at a time by whichever collector walked that container. Those two
// facts disagree whenever an identity spans more than one declaration and the
// author tagged only one of them, which is every overload run and every merged
// interface: the unit came out marked, and the untagged sibling stayed a host,
// so a declaration the author had taken out of the API went on discharging
// coverage and acting as an exclusion carrier. Measured on both shapes; both
// were silent, because the unit really was marked.
//
// Reconciling here rather than in each collector is what turns a list of
// witnesses into one rule. A per-container withdrawal index closes the container
// it indexes and nothing else, and there is one such container per declaration
// form. This runs once, over the identities the whole file produced, so it
// reaches a form nobody has written yet — but only as far as that form's
// unit-to-node association goes, which is the condition below and the one place
// this is not yet a closed class.
//
// A position is given up only when **every** identity that reaches it is
// withdrawn. One node can host several: `export var price: number, live:
// number` is two property identities sharing the statement TypeScript attaches
// their block to, and withdrawing one of them must not take the other's only
// host position with it. Judging per node alone did exactly that, and refused a
// citation on a public declaration nobody had tagged. The exemplar is `var`
// rather than `const` because a partial withdrawal needs a second declaration
// of one identity, which for `const` is `TS2451`.
//
// What this cannot reach is a host node no unit records, so a form that
// registers a position owes that position to its unit. The variable declarator
// was the one that did not, and a withdrawn variable identity kept it until
// `typeScriptScan.variables` began recording it. `documentedHosts` filters on
// the same association and was measured to answer identically either way, since
// it takes the first of a unit's *host* nodes and a declarator is a host only
// when its statement is one for the same symbol; the invariant is what was
// broken there rather than an observable answer.
//
// A second fault travelled with that one and has its own cause, which is why
// they are stated apart: a withdrawal tag read from a container is not the tag
// of the declarations
// inside it, so an inner declarator owes its own read, and recording the node
// would have left that exactly where it was.
//
// `documentedHosts` needs no equivalent: it skips a withdrawn unit before it
// ever consults the host set.
func withdrawHiddenHosts(
  inventory *artifactInventory,
  supportedHosts map[*shimast.Node]symbolSet,
) {
  type hostPosition struct {
    node   *shimast.Node
    symbol string
  }
  live := map[hostPosition]bool{}
  withdrawn := map[hostPosition]bool{}
  for _, unit := range inventory.Units {
    for _, node := range inventory.UnitNodes[unit.ID] {
      position := hostPosition{node: node, symbol: unit.Symbol}
      if unit.Hidden == "" {
        live[position] = true
        continue
      }
      withdrawn[position] = true
    }
  }
  for position := range withdrawn {
    if live[position] {
      continue
    }
    hosts := supportedHosts[position.node]
    if hosts == nil {
      continue
    }
    delete(hosts, position.symbol)
    if len(hosts) == 0 {
      delete(supportedHosts, position.node)
    }
  }
}

// typeScriptScan collects the public units of one file into its inventory, and
// the declarations that can host a citation.
type typeScriptScan struct {
  file       *shimast.SourceFile
  inventory  *artifactInventory
  topExports map[string][]exportedName
  // hosts holds the symbols that each declaration hosts.
  hosts map[*shimast.Node]symbolSet
  units map[string]*evidenceUnit
}

func newTypeScriptScan(file *shimast.SourceFile, inventory *artifactInventory) *typeScriptScan {
  return &typeScriptScan{
    file:      file,
    inventory: inventory,
    hosts:     map[*shimast.Node]symbolSet{},
    units:     map[string]*evidenceUnit{},
  }
}

// collect walks the whole file. implicit reports that the file publishes the
// declarations it does not mark.
func (scan *typeScriptScan) collect(implicit bool) {
  scan.statements(scan.file.Statements, typeScriptContainer{
    ambient:  scan.file.IsDeclarationFile,
    implicit: implicit,
  })
}

// typeScriptContainer is what a declaration takes from the one around it. The
// zero value is a file that is no declaration file.
type typeScriptContainer struct {
  // address holds the names that lead to the container, and unitID names it.
  address []string
  unitID  string
  // hidden carries the documentation tag by which an enclosing declaration
  // withdrew itself from the public surface. It is inherited rather than
  // recomputed, which is what makes `@internal` on a namespace reach every member
  // beneath it without each member repeating the tag.
  hidden string
  // ambient reports an ambient context, and implicit one that publishes the
  // declarations it does not mark.
  ambient  bool
  implicit bool
  // typeOnly reports that a type-only alias exposes the container, so nothing in
  // it can be reached as a value.
  typeOnly bool
}

// hiddenBy gives the container the tag of a declaration in it.
func (container typeScriptContainer) hiddenBy(tag string) typeScriptContainer {
  container.hidden = tag
  return container
}

// inside makes the container that a unit is for its own members.
func (container typeScriptContainer) inside(unit *evidenceUnit) typeScriptContainer {
  container.address, container.unitID = unit.Identity, unit.ID
  return container
}

// statements materializes the public units one statement list declares.
func (scan *typeScriptScan) statements(statements *shimast.NodeList, container typeScriptContainer) {
  var exports map[string][]exportedName
  if statements == scan.file.Statements && scan.topExports != nil {
    exports = scan.topExports
  } else {
    exports = collectLocalExportNames(statements)
  }
  hiddenNames := collectHiddenDeclarationNames(scan.file, statements)
  // Built on the first namespace this list holds rather than up front, so a
  // file declaring none pays nothing.
  var functionNames map[string]bool
  // The same, for the class an interface in this list may merge with.
  var classNames map[string]bool
  for _, statement := range statements.Nodes {
    switch statement.Kind {
    case shimast.KindInterfaceDeclaration:
      name := declarationName(statement.Name())
      targets := publicTypeScriptExports(statement, name, exports, true, container.implicit)
      if len(targets) == 0 {
        continue
      }
      declared := container.hiddenBy(hidingTagFor(container.hidden, hiddenNames, name))
      // An interface merged with a class declares that class's instance
      // members, so they take the instance address the class body form takes.
      // Addressing them from the bare name instead published `Sale.charge` for
      // a member reached as `Sale.prototype.charge`: a path no consumer can
      // walk, a second unit for a method the class already declared, and an
      // obligation that stayed owed however the real member was cited.
      //
      // The merge also brings the type-only rule with it. The members of an
      // interface no class merges with are type-space and project through a
      // type-only alias, a namespace or function partner included, but a
      // class-merged one's are reached through the class value that alias does
      // not expose, which is the address the class branch is already
      // suppressed for. Publishing them here would breach that guard at
      // exactly the address it exists to keep empty. What `target.TypeOnly`
      // reaches, and what it does not, is stated once on the class branch this
      // guard mirrors.
      if classNames == nil {
        classNames = collectClassDeclarationNames(statements)
      }
      mergedWithClass := classNames[name]
      for _, target := range targets {
        owner := declared.inside(scan.addUnit(statement, statement, "type", declared, target.Public))
        if mergedWithClass {
          if container.typeOnly || target.TypeOnly {
            continue
          }
          owner.address = qualifyTypeScriptName(owner.address, "prototype")
        }
        // Only the class merge makes these value-space. An interface's own
        // members are type-space and a type-only export publishes them.
        scan.propertyMembers(statement.AsInterfaceDeclaration().Members, owner, mergedWithClass)
      }
    case shimast.KindTypeAliasDeclaration:
      name := declarationName(statement.Name())
      targets := publicTypeScriptNames(statement, name, exports, true, container.implicit)
      if len(targets) == 0 {
        continue
      }
      declared := container.hiddenBy(hidingTagFor(container.hidden, hiddenNames, name))
      alias := statement.AsTypeAliasDeclaration()
      for _, name := range targets {
        unit := scan.addUnit(statement, statement, "type", declared, name)
        if alias.Type != nil && alias.Type.Kind == shimast.KindTypeLiteral {
          scan.propertyMembers(alias.Type.AsTypeLiteralNode().Members, declared.inside(unit), false)
        }
      }
    case shimast.KindFunctionDeclaration:
      if container.typeOnly {
        continue
      }
      name := typeScriptDeclarationName(statement)
      declared := container.hiddenBy(hidingTagFor(container.hidden, hiddenNames, name))
      for _, name := range publicTypeScriptNames(statement, name, exports, false, container.implicit) {
        scan.addUnit(statement, statement, "function", declared, name).markSpace(true)
      }
    case shimast.KindVariableStatement:
      if container.typeOnly {
        continue
      }
      scan.variables(statement, exports, container.hiddenBy(typeScriptHidingTag(scan.file, statement, container.hidden)))
    case shimast.KindClassDeclaration:
      name := typeScriptDeclarationName(statement)
      // A class name is type-space, so a type-only alias exposes it exactly
      // as it exposes an interface. What the alias withholds is the members:
      // `C.prototype.field` and `C.staticField` are paths through the class
      // *value*, and a type-only alias exposes no value to walk them from.
      //
      // This guard answers an export written in this file, where the
      // declaration kind is in hand: `target.TypeOnly` sees `export type { C }`
      // and `export { type C }` alike, and `container.typeOnly` sees a
      // type-only alias of an enclosing namespace. A re-export naming another
      // module has no such context and is answered at traversal time instead,
      // from `evidenceUnit.ValueSpace`, which is why these members are marked
      // there. The interface branch mirrors this guard for a class-merged
      // interface and points here for the reason.
      declared := container.hiddenBy(hidingTagFor(container.hidden, hiddenNames, name))
      for _, target := range publicTypeScriptExports(statement, name, exports, true, container.implicit) {
        unit := scan.addUnit(statement, statement, "type", declared, target.Public)
        if container.typeOnly || target.TypeOnly {
          continue
        }
        scan.classMembers(statement, declared.inside(unit))
      }
    case shimast.KindModuleDeclaration:
      name := declarationName(statement.Name())
      targets := publicTypeScriptExports(statement, name, exports, true, container.implicit)
      if len(targets) == 0 {
        continue
      }
      declared := container.hiddenBy(hidingTagFor(container.hidden, hiddenNames, name))
      // A namespace merged with a same-named function is that function's
      // static side, not an independent container. `get.path` is a
      // property of the `get` function value and `get.Output` is the type
      // its own signature spells; neither is authored contract, so the
      // merged namespace contributes its identity and nothing beneath it.
      // Selecting those members is also what promoted the namespace to an
      // addressable aggregate scope, where it collided with the function
      // unit of the same name and left the accessor with no spelling that
      // resolves.
      if functionNames == nil {
        functionNames = collectFunctionDeclarationNames(statements)
      }
      staticSide := functionNames[name]
      for _, target := range targets {
        members := declared.inside(scan.addUnit(statement, statement, "type", declared, target.Public))
        members.typeOnly = container.typeOnly || target.TypeOnly
        if !staticSide {
          scan.module(statement, members)
        }
      }
    }
  }
}

// collectFunctionDeclarationNames indexes the local names a statement list
// declares as functions, which is what a namespace in the same list merges with.
//
// A namespace merges only with a function, a class, or an enum in the same
// scope; a `const` or `let` of the same name is `TS2451`, measured against the
// pinned compiler. Only the function partner makes the namespace a static side
// that materializes nothing. A class partner keeps its namespace, because a
// companion namespace beside a class is authored contract — `namespace Sale`
// holding `Sale.IProps` beside `class Sale` — rather than the generated
// accessor machinery `get.path` and `get.Output` are. The collector has no enum
// case, so an enum partner reaches nothing either way.
//
// The name alone decides, without consulting export modifiers, because
// TypeScript refuses a merged declaration whose halves disagree on export
// (`TS2395`, measured). The whole list is indexed rather than only the
// statements already collected, because merging does not depend on which
// declaration is written first.
func collectFunctionDeclarationNames(
  statements *shimast.NodeList,
) map[string]bool {
  names := map[string]bool{}
  for _, statement := range statements.Nodes {
    if statement.Kind != shimast.KindFunctionDeclaration {
      continue
    }
    if name := declarationName(statement.Name()); name != "" {
      names[name] = true
    }
  }
  return names
}

// collectClassDeclarationNames indexes the local names a statement list
// declares as classes, which is what an interface in the same list merges with.
//
// The merge is what decides a member's address rather than its kind. An
// interface merged with a class describes that class's instance side, so
// `interface Sale { charge(): void }` beside `class Sale` declares the same
// member the class body would and takes the same `Sale.prototype.charge`
// address. A namespace is the other partner and adds statics instead, which is
// why only the interface case moves.
//
// The whole list is indexed rather than only the statements already collected,
// because merging does not depend on which declaration is written first, and
// export modifiers are not consulted for the reason
// `collectFunctionDeclarationNames` gives: TypeScript refuses a merge whose
// halves disagree on export.
func collectClassDeclarationNames(
  statements *shimast.NodeList,
) map[string]bool {
  names := map[string]bool{}
  for _, statement := range statements.Nodes {
    if statement.Kind != shimast.KindClassDeclaration {
      continue
    }
    if name := declarationName(statement.Name()); name != "" {
      names[name] = true
    }
  }
  return names
}

// variables materializes a variable statement's exported declarators. The
// container carries the tag of the statement.
//
// A variable is a function only when a `const` is initialized with a function
// value, and that is the inverse of the member rule in memberSymbol:
// here the annotation decides nothing, because a variable's declared type
// describes a value that already exists rather than stating a contract. The
// three conditions below are each load-bearing and each measured separately, at
// module and at namespace scope: a binding pattern's initializer belongs to the
// pattern rather than to any leaf, `let` and `var` are excluded whatever they
// hold, and the initializer is read syntactically because these rules run with
// no type checker.
// A declarator is both a host position and a unit node, and it has to be both.
// It was only the first: the host set held it while no unit recorded it, so
// nothing that walks from a unit to its declarations could see it. Two answers
// were wrong and both were silent. `withdrawHiddenHosts` could not take the
// position away from a withdrawn identity, so a declaration the author had
// removed from the API went on discharging coverage and carrying exclusions.
// And a citation written on it resolved to no semantic host, so
// `singleEvidencePerSymbol` counted the statement's identities as citing zero
// units while the same run reported the obligation satisfied.
//
// A third consumer reads the same association and was measured to answer
// identically either way. `hostNodesOf` keeps a unit's host nodes and takes the
// first, and a declarator is a host only when its statement is one for the same
// symbol, so `evidence/documented` always had the wrapper to look at. The
// invariant was broken there rather than the answer, which is reason enough:
// the next declaration form to register a position will not be so lucky.
//
// Its own withdrawal tag is read here for a separate fault rather than the same
// one: the statement wrapper's tag was taken for every declarator it holds, so
// `@internal` written on an inner declarator withdrew nothing. Recording the
// node closes the first two and leaves this one standing, which is why they are stated apart.
func (scan *typeScriptScan) variables(
  statement *shimast.Node,
  exports map[string][]exportedName,
  container typeScriptContainer,
) {
  variable := statement.AsVariableStatement()
  list := variable.DeclarationList.AsVariableDeclarationList()
  for _, declaration := range list.Declarations.Nodes {
    value := declaration.AsVariableDeclaration()
    symbol := "property"
    if !shimast.IsBindingPattern(declaration.Name()) &&
      shimast.IsConst(declaration) &&
      isFunctionValue(value.Initializer) {
      symbol = "function"
    }
    declared := container.hiddenBy(typeScriptHidingTag(scan.file, declaration, container.hidden))
    for _, binding := range bindingIdentifierNodes(declaration.Name()) {
      for _, name := range publicTypeScriptNames(statement, declarationName(binding), exports, false, container.implicit) {
        unit := scan.addUnit(binding, declaration, symbol, declared, name)
        unit.markSpace(true)
        // TypeScript attaches a variable's leading JSDoc to the statement
        // wrapper, so that is where a citation for this unit lives and the
        // wrapper is a position this identity owns. It is not this
        // identity's content: the same wrapper declares every sibling of
        // this declarator, and their text belongs to them.
        scan.inventory.recordUnitNode(unit.ID, statement)
        if container.hidden == "" {
          scan.addHost(statement, symbol)
        }
      }
    }
  }
}

// classMembers materializes the public contract a class declares.
//
// A method is a function unit and a field is a property unit, which is the
// mapping a reader already assumes: the class is the subject, its methods are
// what the subject does, and its fields are the measured facts it carries.
// `memberSymbol` owns the one exception, where a field written as a
// callable joins the methods, and "written as" is literal: see
// `isDirectFunctionType`.
// Every member hangs below the class unit, so a citation on the class
// acknowledges the members it selected.
//
// A constructor is not a unit of its own, now that the class is: construction
// is how the subject comes to be, and the subject already carries that
// obligation. It is still read, because the fields it declares through the
// parameter-property shorthand are the class's fields; `parameterProperties`
// takes those.
//
// Two shapes stay out entirely. An accessor, including an auto-accessor, is a
// get/set pair rather than a member variable, which is the exclusion the
// published contract has always stated. A member with no citable name — a
// private identifier, an index signature, a computed name, a static block — has
// no target an author could write.
func (scan *typeScriptScan) classMembers(statement *shimast.Node, class typeScriptContainer) {
  members := statement.AsClassDeclaration().Members
  // A member's own tag is read from the node in hand, and that is enough for
  // the unit: `addUnit` keeps the first tag any declaration of an
  // identity carries, so an overload run tagged on one half comes out marked
  // whichever half is written first. The host set is reconciled against those
  // identities afterwards by `withdrawHiddenHosts`, which is what stops the
  // untagged half of a withdrawn member from staying a claim host.
  //
  // The constructor is resolved separately and up front, because it is the one
  // container here that declares units without being one: its tag has to reach
  // the parameter properties rather than a member of its own, and no unit of
  // its own will carry it there.
  var constructor typeScriptContainer
  constructorResolved := false
  for _, member := range members.Nodes {
    // A constructor is judged before the public check, because its own
    // visibility is not its parameter properties'. A `private constructor`
    // closes construction from outside; `public readonly price` on one of its
    // parameters is still an instance field every holder of the object reads.
    if member.Kind == shimast.KindConstructor {
      // Resolved once per class rather than per declaration, so an overload
      // run does not rescan the member list for every signature it holds.
      if !constructorResolved {
        constructor = class.hiddenBy(constructorHidingTag(scan.file, members, class.hidden))
        constructorResolved = true
      }
      scan.parameterProperties(member, constructor)
      continue
    }
    if !isPublicClassMember(member) {
      continue
    }
    symbol := ""
    switch member.Kind {
    case shimast.KindMethodDeclaration:
      symbol = "function"
    case shimast.KindPropertyDeclaration:
      if member.ModifierFlags()&shimast.ModifierFlagsAccessor != 0 {
        continue
      }
      property := member.AsPropertyDeclaration()
      symbol = memberSymbol(property.Initializer, property.Type)
    default:
      continue
    }
    static := shimast.GetCombinedModifierFlags(member)&shimast.ModifierFlagsStatic != 0
    scan.addClassMember(member, symbol, static, class)
  }
}

// parameterProperties materializes the fields a constructor declares
// through the parameter-property shorthand.
//
// `constructor(public readonly price: number)` declares the same public
// instance field as `readonly price: number` written in the class body, and
// TypeScript attaches a leading documentation block to the parameter, so it is
// a real position a citation can live in. Reading only `class.Members` would
// leave the shorthand invisible while the body form was selected, which is one
// defect wearing two syntaxes.
//
// Every parameter property is an instance field. A constructor cannot be
// static, and TypeScript refuses a parameter property on an overload
// signature, so the implementation constructor is the only one that reaches
// here with any.
//
// The tag that `class` carries is the constructor's, already resolved across
// every declaration of it by `constructorHidingTag`. The constructor is the only
// container in this collector that declares units without being one, so
// forwarding the class's tag alone would leave `@internal` on a constructor
// inert while the same tag on a class or on the field itself withdraws.
func (scan *typeScriptScan) parameterProperties(constructor *shimast.Node, class typeScriptContainer) {
  for _, parameter := range constructor.Parameters() {
    if !isParameterProperty(parameter) {
      continue
    }
    if !isPublicClassMember(parameter) {
      continue
    }
    value := parameter.AsParameterDeclaration()
    // A parameter property is declared exactly once, so its own tag is the
    // only one below the constructor's and no identity index is needed.
    scan.addClassMember(parameter, memberSymbol(value.Initializer, value.Type), false, class)
  }
}

// constructorHidingTag resolves the withdrawal tag of a class's constructor
// across every declaration of it.
//
// An overload run is one constructor written several times, and the tag may sit
// on any of them: a signature is where a reader looks for the documentation,
// while only the implementation declares parameter properties. Reading the tag
// per node would make the withdrawal depend on which half the author documented,
// which is the source-order accident every other merged declaration in this
// collector already refuses.
func constructorHidingTag(
  file *shimast.SourceFile,
  members *shimast.NodeList,
  inherited string,
) string {
  if inherited != "" {
    return inherited
  }
  for _, member := range members.Nodes {
    if member.Kind != shimast.KindConstructor {
      continue
    }
    if tag := typeScriptHidingTag(file, member, ""); tag != "" {
      return tag
    }
  }
  return ""
}

// isParameterProperty reports whether a constructor parameter also declares a
// field, which is exactly what a property modifier says.
//
// The mask is TypeScript's own and holds five: the three accessibility
// modifiers, `readonly`, and `override`. Naming the familiar four is what a
// summary reaches for, and it is short by `override`, whose own meaning is
// about the base class rather than about the field, so it does not read as a
// field declaration at all. On a class extending one that declares `rate`,
// `constructor(override rate: number)` compiles, emits the assignment, and
// declares a public instance field. Take the mask rather than restating it;
// upstream's own comment beside the constant enumerates four.
func isParameterProperty(parameter *shimast.Node) bool {
  return shimast.GetCombinedModifierFlags(parameter)&
    shimast.ModifierFlagsParameterPropertyModifier != 0
}

// memberSymbol classifies one member variable by how it is written.
//
// Not by what it resolves to: an arrow or function initializer, or a type
// annotation spelled as a function type, makes a member a callable, and one
// annotated with an alias of that type does not. `isDirectFunctionType` says
// why.
//
// Spelled once because the answer may not depend on which syntax declared the
// member. A field in a class body, the same field written as a constructor
// parameter property, and the same member spelled on an interface or an
// object-shaped type alias are one contract in four spellings, and letting any
// of them classify separately is the syntax dependence this collector exists to
// remove. An interface once answered `property` to `charge: () => void` while a
// class answered `function`, so a `symbol: "function"` claim over a file of
// interfaces selected nothing, deactivated, and passed with no coverage.
func memberSymbol(initializer *shimast.Node, declared *shimast.Node) string {
  if isFunctionValue(initializer) || isDirectFunctionType(declared) {
    return "function"
  }
  return "property"
}

// addClassMember registers one public class member under the address that
// reaches it from the class.
//
// An instance member is addressed through `prototype` and a static member
// directly, because those are the two paths a consumer can actually write. The
// class unit is the parent, so the member is a structural descendant of the
// subject that declares it rather than a sibling of the class's neighbours.
// The withdrawal tag is this declaration's own or inherited from its class. A
// sibling declaration of the same identity may carry one this node does not;
// `addUnit` folds that into the unit, and `withdrawHiddenHosts` then takes this
// node out of the host set.
func (scan *typeScriptScan) addClassMember(node *shimast.Node, symbol string, static bool, class typeScriptContainer) {
  name := declarationName(node.Name())
  if name == "" {
    return
  }
  names := []string{"prototype", name}
  if static {
    names = names[1:]
  }
  declared := class.hiddenBy(typeScriptHidingTag(scan.file, node, class.hidden))
  scan.addUnit(node, node, symbol, declared, names...).markSpace(true)
}

func isPublicClassMember(node *shimast.Node) bool {
  flags := shimast.GetCombinedModifierFlags(node)
  return flags&shimast.ModifierFlagsPrivate == 0 &&
    flags&shimast.ModifierFlagsProtected == 0
}

func isFunctionValue(node *shimast.Node) bool {
  for node != nil {
    switch node.Kind {
    case shimast.KindArrowFunction, shimast.KindFunctionExpression:
      return true
    case shimast.KindParenthesizedExpression,
      shimast.KindAsExpression,
      shimast.KindSatisfiesExpression,
      shimast.KindNonNullExpression,
      shimast.KindTypeAssertionExpression:
      node = node.Expression()
    default:
      return false
    }
  }
  return false
}

// isDirectFunctionType reports whether a type annotation is written as a
// function type, rather than whether it resolves to one.
//
// Syntactic on purpose, and this is the sentence every summary of the class
// field rule gets wrong. `evidence/graph` declares `NeedsTypeChecker() false`,
// so nothing here can follow `type Handler = () => void` to its target: a field
// annotated `Handler` is a property, while the same field annotated
// `() => void` is a function. Parentheses are unwrapped because they change
// nothing a reader means; a constructor type, a union with a callable in it,
// and an alias are all left alone because resolving them is the checker's job.
//
// Anyone restating this as "a field that holds a function" has restated
// something else. Twice now, on shipped surfaces.
func isDirectFunctionType(node *shimast.Node) bool {
  for node != nil && node.Kind == shimast.KindParenthesizedType {
    parenthesized := node.AsParenthesizedTypeNode()
    node = parenthesized.Type
  }
  return node != nil && node.Kind == shimast.KindFunctionType
}

// module materializes what the body of a namespace declares. The container is the
// namespace itself.
func (scan *typeScriptScan) module(node *shimast.Node, container typeScriptContainer) {
  body := node.AsModuleDeclaration().Body
  if body == nil {
    return
  }
  container.ambient = container.ambient ||
    shimast.GetCombinedModifierFlags(node)&shimast.ModifierFlagsAmbient != 0
  switch body.Kind {
  case shimast.KindModuleBlock:
    statements := body.AsModuleBlock().Statements
    container.implicit = container.ambient && !listsExports(statements)
    scan.statements(statements, container)
  case shimast.KindModuleDeclaration:
    // `export namespace Outer.Inner {}` is represented as nested module
    // declarations; the inner declaration inherits the outer export.
    if name := declarationName(body.Name()); name != "" {
      // No citation reaches this position today. TypeScript attaches a leading
      // block to the outer declaration of a dotted namespace, so the tag on
      // `export namespace Outer.Inner {}` resolves through the outer host and
      // the inner one is written and never read.
      declared := container.hiddenBy(typeScriptHidingTag(scan.file, body, container.hidden))
      scan.module(body, declared.inside(scan.addUnit(body, body, "type", declared, name)))
    }
  }
}

// propertyMembers materializes the members an interface or an object-shaped type
// alias declares.
//
// This is the other half of the four-spelling rule `classMembers` owns,
// and the two must stay in step: a member signature is a function unit and a
// data member is a property unit, decided by `memberSymbol` from the annotation
// as spelled. The classification is single-sourced there, while the member-kind
// switch is written twice, once per container, so a kind added to one and not
// the other is the drift this pair is most exposed to.
//
// The allowlist and the name check are the exclusion, and both gates matter. A
// get or set signature is an accessor, which is a get/set pair rather than a
// member variable and stays out on every container. A call signature, a
// construct signature, and an index signature have no citable name, so an
// author could not write a target for one. A computed name passes the switch
// and is refused after it, for the same reason.
//
// That leaves a consequence worth stating rather than discovering: a
// call-signature-only `interface Handler { (input: string): void }` contributes
// no *member* unit, so a claim narrowed to `symbol: "function"` or `"property"`
// over a file of them selects no host and deactivates silently. The interface
// itself is still a `type` unit, so the default selector keeps such a claim
// active; the qualifier is the whole statement here, not a detail of it.
func (scan *typeScriptScan) propertyMembers(members *shimast.NodeList, owner typeScriptContainer, valueSpace bool) {
  for _, member := range members.Nodes {
    symbol := ""
    switch member.Kind {
    case shimast.KindPropertySignature:
      symbol = memberSymbol(nil, member.AsPropertySignatureDeclaration().Type)
    case shimast.KindMethodSignature:
      symbol = "function"
    default:
      continue
    }
    name := declarationName(member.Name())
    if name == "" {
      continue
    }
    declared := owner.hiddenBy(typeScriptHidingTag(scan.file, member, owner.hidden))
    scan.addUnit(member, member, symbol, declared, name).markSpace(valueSpace)
  }
}

// collectHiddenDeclarationNames indexes the local names a statement list
// withdraws from the public surface, by the tag that withdrew each.
//
// The index is over names rather than over nodes because declaration merging
// makes one name several declarations. `interface I` beside `namespace I` is
// one public identity and one unit, so a tag on either half withdraws the
// identity — and which half carries it is a matter of where the author wrote
// the comment. Reading only the node in hand would leave the identity
// withdrawn while its members stayed selected, depending on source order.
func collectHiddenDeclarationNames(
  file *shimast.SourceFile,
  statements *shimast.NodeList,
) map[string]string {
  var names map[string]string
  for _, statement := range statements.Nodes {
    name := typeScriptDeclarationName(statement)
    if name == "" {
      continue
    }
    tag := typeScriptHidingTag(file, statement, "")
    if tag == "" {
      continue
    }
    if names == nil {
      names = map[string]string{}
    }
    if names[name] == "" {
      names[name] = tag
    }
  }
  return names
}

// hidingTagFor answers for one local name, preferring an inherited tag.
func hidingTagFor(
  inherited string,
  names map[string]string,
  local string,
) string {
  if inherited != "" {
    return inherited
  }
  return names[local]
}

// typeScriptHidingTag reports the documentation tag that withdraws a
// declaration from the public surface, inheriting an enclosing one.
//
// An inherited tag wins outright and the node's own blocks are not consulted:
// once an ancestor is out of the surface, nothing beneath it can opt back in,
// and the cause an author has to be told about is the outermost tag.
func typeScriptHidingTag(
  file *shimast.SourceFile,
  node *shimast.Node,
  inherited string,
) string {
  if inherited != "" {
    return inherited
  }
  content := file.Text()
  for _, doc := range node.JSDoc(file) {
    comment, _ := documentationBlock(content, doc)
    if tag := commentHidingTag(comment); tag != "" {
      return tag
    }
  }
  return ""
}

// addUnit materializes one declaration of an identity, which names spell below
// its container. The declaration can host a citation unless a tag withdrew it.
//
// `named` is the node that names the identity here and answers for where it is
// reported. `content` is the node whose text is the identity's content at this
// declaration. They are the same node for every form whose declaration carries
// its own name, and they part for a variable, whose unit is named by a binding
// identifier inside a declarator. One declarator can name several identities:
// a destructuring pattern's leaves share it, and so do two aliases of one local
// in an export list.
func (scan *typeScriptScan) addUnit(
  named *shimast.Node,
  content *shimast.Node,
  symbol string,
  container typeScriptContainer,
  names ...string,
) *evidenceUnit {
  if container.hidden == "" {
    scan.addHost(content, symbol)
  }
  inventory := scan.inventory
  identity := qualifyTypeScriptName(container.address, names...)
  target := strings.Join(identity, ".")
  address := inventory.Address
  if address == "" {
    address = inventory.Path
  }
  id := "typescript:" + address + ":" + symbol + ":" + encodeTypeScriptIdentity(identity)
  // Recorded before the dedupe below, so a merged identity keeps every
  // declaration that spells it. `interface I` beside `namespace I` is one
  // unit and two nodes, and a rule asking where that unit's JSDoc may live
  // has to see both.
  inventory.recordUnitContent(id, content)
  if unit := scan.units[id]; unit != nil {
    // A merged identity is one unit, so one declaration marking itself
    // internal marks the identity. Both halves of `interface I` beside
    // `namespace I` name the same public thing, and honoring only the tagged
    // half would leave the identity half in and half out of the surface.
    if container.hidden != "" && unit.Hidden == "" {
      unit.Hidden = container.hidden
    }
    return unit
  }
  unit := &evidenceUnit{
    ID:       id,
    ParentID: container.unitID,
    Target:   target,
    Identity: identity,
    Type:     artifactTypeScript,
    Symbol:   symbol,
    Path:     inventory.Path,
    Line:     lineAtNode(named),
    Readable: "TypeScript " + symbol + " '" + target + "'",
    Hidden:   container.hidden,
  }
  scan.units[id] = unit
  inventory.Units = append(inventory.Units, unit)
  return unit
}

func (scan *typeScriptScan) addHost(node *shimast.Node, symbol string) {
  if scan.hosts[node] == nil {
    scan.hosts[node] = symbolSet{}
  }
  scan.hosts[node][symbol] = true
}

// lineAtNode stores a byte offset until declarations are scanned against the
// complete source text. A position inside the name is on the declaration
// itself, while both the parent and name full starts may include leading trivia.
//
// An identifier is its own name and reports none, so it answers from its own
// end rather than from the full start it would otherwise fall through to. A
// full start begins where the previous token ended, so it lies in the node's
// leading trivia rather than among its own tokens whenever any trivia sits
// between the two. A variable unit is created from its binding identifier and
// took that answer, which is a line above each leaf of a multi-line
// destructuring pattern and two above a declarator whose documentation block
// sits between it and the token before it.
//
// The last fallback is left as it was because no unit kind reaches it: every
// form is created either from a declaration that carries a name or from an
// identifier.
func lineAtNode(node *shimast.Node) int {
  if name := node.Name(); name != nil && name.End() > 0 {
    return name.End() - 1
  }
  if node.Kind == shimast.KindIdentifier && node.End() > 0 {
    return node.End() - 1
  }
  return node.Pos()
}

type exportedName struct {
  Public   string
  TypeOnly bool
  // IdentityOnly materializes a default's local declaration without
  // publishing its binding as a named export.
  IdentityOnly bool
  // ValueIdentity retains the value side needed by a default alias while
  // TypeOnly still describes this named export's public restriction.
  ValueIdentity bool
}

func collectLocalExportNames(
  statements *shimast.NodeList,
) map[string][]exportedName {
  return collectLocalExportNamesWithDefaults(statements, collectDefaultExportBindings(statements))
}

func collectLocalExportNamesWithDefaults(
  statements *shimast.NodeList,
  defaults map[string]exportedName,
) map[string][]exportedName {
  exports := map[string][]exportedName{}
  for _, statement := range statements.Nodes {
    for _, exported := range localExports(statement) {
      if exported.Public == "default" {
        continue
      }
      exports[exported.Local] = append(exports[exported.Local], exportedName{
        Public:   exported.Public,
        TypeOnly: exported.TypeOnly,
      })
    }
  }
  for local, binding := range defaults {
    if len(exports[local]) == 0 {
      binding.IdentityOnly = true
      exports[local] = []exportedName{binding}
    } else if !binding.TypeOnly {
      selected := 0
      for index, name := range exports[local] {
        current := exports[local][selected]
        if current.TypeOnly && !name.TypeOnly || current.TypeOnly == name.TypeOnly && name.Public < current.Public {
          selected = index
        }
      }
      exports[local][selected].ValueIdentity = true
    }
  }
  return exports
}

// exportsUnmarkedDeclarations reports whether a file publishes its top-level
// declarations without a modifier. A declaration file that is a module does, and
// one that is no module declares globals, which no import reaches.
func exportsUnmarkedDeclarations(file *shimast.SourceFile) bool {
  return file.IsDeclarationFile && file.ExternalModuleIndicator != nil && !listsExports(file.Statements)
}

// listsExports reports whether an ambient body holds an export declaration or
// assignment, `export {}` included. The compiler then exports only what the body
// marks or lists, and every declaration otherwise.
func listsExports(statements *shimast.NodeList) bool {
  return statements != nil && slices.ContainsFunc(statements.Nodes, func(statement *shimast.Node) bool {
    return statement != nil && (statement.Kind == shimast.KindExportDeclaration || statement.Kind == shimast.KindExportAssignment)
  })
}

// isExportedFrom reports whether a body exports a statement. An ambient body
// that exports unmarked declarations still keeps `declare global` and
// `declare module "m"` out, because they add to another scope.
func isExportedFrom(statement *shimast.Node, unmarked bool) bool {
  if !unmarked || statement.Kind != shimast.KindModuleDeclaration {
    return unmarked || isSyntacticallyExported(statement)
  }
  module := statement.AsModuleDeclaration()
  return module.Keyword != shimast.KindGlobalKeyword && module.Name().Kind != shimast.KindStringLiteral
}

func publicTypeScriptNames(
  node *shimast.Node,
  local string,
  exports map[string][]exportedName,
  allowTypeOnly bool,
  implicitlyExported bool,
) []string {
  projected := publicTypeScriptExports(
    node,
    local,
    exports,
    allowTypeOnly,
    implicitlyExported,
  )
  result := make([]string, 0, len(projected))
  for _, exported := range projected {
    result = append(result, exported.Public)
  }
  return result
}

func publicTypeScriptExports(
  node *shimast.Node,
  local string,
  exports map[string][]exportedName,
  allowTypeOnly bool,
  implicitlyExported bool,
) []exportedName {
  if local == "" {
    return nil
  }
  names := map[string]exportedName{}
  if isExportedFrom(node, implicitlyExported) {
    names[local] = exportedName{Public: local}
  }
  for _, exported := range exports[local] {
    if exported.ValueIdentity {
      exported.TypeOnly = false
    }
    if exported.TypeOnly && !allowTypeOnly {
      continue
    }
    current, exists := names[exported.Public]
    if !exists || current.TypeOnly && !exported.TypeOnly {
      names[exported.Public] = exported
    }
  }
  result := make([]string, 0, len(names))
  for name := range names {
    result = append(result, name)
  }
  sort.Strings(result)
  projected := make([]exportedName, 0, len(result))
  for _, name := range result {
    projected = append(projected, names[name])
  }
  return projected
}

func isSyntacticallyExported(node *shimast.Node) bool {
  return node != nil && shimast.GetCombinedModifierFlags(node)&shimast.ModifierFlagsExport != 0
}

func declarationName(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  switch node.Kind {
  case shimast.KindIdentifier,
    shimast.KindStringLiteral,
    shimast.KindNumericLiteral:
    name := node.Text()
    return name
  default:
    return ""
  }
}

// bindingIdentifierNodes returns the names that a declaration binds.
//
// A hole of an array pattern has no name. A name that the source lacks, as in
// `const { a: } = value`, is an identifier without text.
func bindingIdentifierNodes(node *shimast.Node) []*shimast.Node {
  if declarationName(node) != "" {
    return []*shimast.Node{node}
  }
  if node == nil || !shimast.IsBindingPattern(node) {
    return nil
  }
  pattern := node.AsBindingPattern()
  nodes := []*shimast.Node{}
  for _, element := range pattern.Elements.Nodes {
    nodes = append(nodes, bindingIdentifierNodes(element.Name())...)
  }
  return nodes
}

func qualifyTypeScriptName(prefix []string, names ...string) []string {
  qualified := make([]string, 0, len(prefix)+len(names))
  qualified = append(qualified, prefix...)
  qualified = append(qualified, names...)
  return qualified
}

func encodeTypeScriptIdentity(identity []string) string {
  var builder strings.Builder
  for _, segment := range identity {
    builder.WriteString(decimal(len(segment)))
    builder.WriteByte(':')
    builder.WriteString(segment)
    builder.WriteByte(';')
  }
  return builder.String()
}
