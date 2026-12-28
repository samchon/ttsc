package ast

import (
  "slices"
  "testing"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/binder"
  "github.com/microsoft/TypeScript/tsc/internal/core"
)

// TestDeclarationHelpersReadParsedSyntax verifies the bridged class, module and
// symbol helpers answer with the declarations of the parsed source.
//
// Every helper is one forwarding call. Two of them with exchanged targets or
// arguments still compile, and a plugin would then read the wrong declaration.
//
//  1. Read the heritage, fields and accessor pairs of a class.
//  2. Read module names, module indicators, imports and implied formats.
//  3. Classify syntax and evaluate a value once per file.
//  4. Bind the file and read the tables and links of its symbols.
//
// @evidence contracts/testing.md#behavioral-verification Calls each bridged helper on nodes and symbols the compiler's parser and binder produced and asserts the returned node, table entry or verdict.
// @evidence contracts/testing.md#independent-expectations Expected nodes are found by their kind and authored spelling, and formats and counts are literal.
// @evidence contracts/testing.md#distinguishing-cases A base beside an interface, static beside instance accessors, indicators beside a plain statement and local beside exported symbols separate neighbouring helpers.
// @evidence contracts/testing.md#execution-ownership In-package Go unit that parses and binds strings in memory.
func TestDeclarationHelpersReadParsedSyntax(t *testing.T) {
  file := parseForTest("/declarations.ts", `import { a } from "./a";
import legacy = require("./legacy");
export * from "./all";
declare module "ambient" {}
namespace Plain {}
void import("./lazy");
export class Derived extends Base<string> implements One, Two {
  field = 1;
  bare;
  get pair() { return 1; }
  set pair(value) {}
  static get pair() { return 2; }
  ["dynamic"]() {}
}
export const exported = { "__proto__": null, key: function () {} };
const picked = exported.key, indexed = exported["key"];
`, core.ScriptKindTS)
  at := func(kind Kind, text string) *Node { return written(t, file, kind, text) }

  class := file.Statements.Nodes[6]
  base := at(innerast.KindExpressionWithTypeArguments, "Base<string>")
  first := at(innerast.KindExpressionWithTypeArguments, "One")
  second := at(innerast.KindExpressionWithTypeArguments, "Two")
  for label, lists := range map[string][2][]*Node{
    "implemented by keyword": {GetHeritageElements(class, innerast.KindImplementsKeyword), {first, second}},
    "extended":               {GetExtendsHeritageClauseElements(class), {base}},
    "implemented":            {GetImplementsHeritageClauseElements(class), {first, second}},
  } {
    if !slices.Equal(lists[0], lists[1]) {
      t.Errorf("%s: %d elements, want %d", label, len(lists[0]), len(lists[1]))
    }
  }
  if TryGetClassExtendingExpressionWithTypeArguments(base) != class || TryGetClassExtendingExpressionWithTypeArguments(first) != nil {
    t.Error("the extending class was not told from an implementing one")
  }
  if owner, implements := TryGetClassImplementingOrExtendingHeritageClauseElement(first); owner != class || !implements {
    t.Errorf("One is implemented by %s (implements=%v)", describe(owner), implements)
  }
  field, bare := at(innerast.KindPropertyDeclaration, "field = 1;"), at(innerast.KindPropertyDeclaration, "bare;")
  if !IsInitializedProperty(field) || IsInitializedProperty(bare) || IsInitializedProperty(class.Members()[2]) {
    t.Error("an initialized field was not told from a bare one or an accessor")
  }
  getter, setter, static := class.Members()[2], class.Members()[3], class.Members()[4]
  pair := AllAccessorDeclarations{
    FirstAccessor: getter, SecondAccessor: setter,
    SetAccessor: setter.AsSetAccessorDeclaration(), GetAccessor: getter.AsGetAccessorDeclaration(),
  }
  if got := GetAllAccessorDeclarations(class.Members(), setter); got != pair {
    t.Errorf("the pair of the setter is %+v, want %+v", got, pair)
  }
  if got := GetAllAccessorDeclarations(class.Members(), static); got.FirstAccessor != static || got.SecondAccessor != nil {
    t.Errorf("the static accessor was paired: %+v", got)
  }
  if got := GetAllAccessorDeclarationsForDeclaration(getter, []*Node{getter, setter}); got != pair {
    t.Errorf("the pair among the declarations is %+v, want %+v", got, pair)
  }

  lazy := at(innerast.KindCallExpression, `import("./lazy")`)
  modules := map[*Node]*Node{
    file.Statements.Nodes[0]: at(innerast.KindStringLiteral, `"./a"`),
    file.Statements.Nodes[1]: at(innerast.KindStringLiteral, `"./legacy"`),
    file.Statements.Nodes[2]: at(innerast.KindStringLiteral, `"./all"`),
    lazy:                     at(innerast.KindStringLiteral, `"./lazy"`),
  }
  for importer, specifier := range modules {
    if got := GetExternalModuleName(importer); got != specifier {
      t.Errorf("%s names %s", describe(importer), describe(got))
    }
    if got := TryGetImportFromModuleSpecifier(specifier); got != importer {
      t.Errorf("%s is imported by %s", describe(specifier), describe(got))
    }
  }
  if got := GetExternalModuleName(file.Statements.Nodes[3]); got != at(innerast.KindStringLiteral, `"ambient"`) {
    t.Errorf("the ambient module is named %s", describe(got))
  }
  if got := GetExternalModuleName(file.Statements.Nodes[4]); got != nil {
    t.Errorf("a namespace is named %s", describe(got))
  }
  indicators := make([]bool, 0, len(file.Statements.Nodes))
  for _, statement := range file.Statements.Nodes {
    indicators = append(indicators, IsExternalModuleIndicator(statement))
  }
  if want := []bool{true, true, true, false, false, false, true, true, false}; !slices.Equal(indicators, want) {
    t.Errorf("module indicators %v, want %v", indicators, want)
  }
  only := []*Node{modules[lazy]}
  SetImportsOfSourceFile(file, only)
  if !slices.Equal(file.Imports(), only) {
    t.Errorf("the file imports %v", file.Imports())
  }
  for _, format := range []struct {
    file, manifest string
    emitted        core.ModuleKind
    implied, want  core.ResolutionMode
  }{
    {"/a.ts", "", core.ModuleKindNodeNext, core.ModuleKindESNext, core.ModuleKindESNext},
    {"/a.ts", "", core.ModuleKindESNext, core.ModuleKindESNext, core.ModuleKindNone},
    {"/a.mts", "", core.ModuleKindCommonJS, core.ModuleKindESNext, core.ModuleKindESNext},
    {"/a.ts", "commonjs", core.ModuleKindESNext, core.ModuleKindCommonJS, core.ModuleKindCommonJS},
  } {
    got := GetImpliedNodeFormatForEmitWorker(parseForTest(format.file, "", core.ScriptKindTS).FileName(), format.emitted, SourceFileMetaData{PackageJsonType: format.manifest, ImpliedNodeFormat: format.implied})
    if got != format.want {
      t.Errorf("format of %+v: %v", format, got)
    }
  }

  exported := at(innerast.KindVariableDeclaration, `exported = { "__proto__": null, key: function () {} }`)
  proto, key := at(innerast.KindPropertyAssignment, `"__proto__": null`), at(innerast.KindPropertyAssignment, "key: function () {}")
  body := at(innerast.KindModuleBlock, "{}")
  access, element := at(innerast.KindPropertyAccessExpression, "exported.key"), at(innerast.KindElementAccessExpression, `exported["key"]`)
  predicates := map[string]struct {
    holds func(*Node) bool
    is    *Node
    isNot *Node
  }{
    "named evaluation":  {IsNamedEvaluationSource, key, proto},
    "the proto setter":  {IsProtoSetter, proto.Name(), key.Name()},
    "a property":        {IsPropertyAssignment, key, field},
    "a field":           {IsPropertyDeclaration, field, key},
    "a module block":    {IsModuleBlock, body, class},
    "a string":          {IsStringLiteral, proto.Name(), key.Name()},
    "a property access": {IsPropertyAccessExpression, access, element},
    "an element access": {IsElementAccessExpression, element, access},
  }
  for label, predicate := range predicates {
    if !predicate.holds(predicate.is) || predicate.holds(predicate.isNot) {
      t.Errorf("%s was not told from its neighbour", label)
    }
  }
  script := parseForTest("/typedef.js", "/** @typedef {string} Text */\nexport const value = 1;\n", core.ScriptKindJS)
  var alias *Node
  for _, statement := range script.Statements.Nodes {
    if statement.Kind == innerast.KindJSTypeAliasDeclaration {
      alias = statement
    }
  }
  if alias == nil || !IsImplicitlyExportedJSDocDeclaration(alias) || IsImplicitlyExportedJSDocDeclaration(class) {
    t.Errorf("the typedef %s was not told from a class", describe(alias))
  }
  if !IsAmbientModuleSymbolName(`"ambient"`) || IsAmbientModuleSymbolName("Plain") {
    t.Error("a quoted module name was not told from a namespace")
  }
  if got := NodeText(parseForTest("/empty.ts", "", core.ScriptKindTS).EndOfFileToken); got != "" {
    t.Errorf("the end of an empty file is written %q", got)
  }
  answers, others := NewSourceFileDataKey[int](), NewSourceFileDataKey[int]()
  computed := 0
  compute := func(*SourceFile) int { computed++; return computed }
  if one, again, other := file.GetOrComputeData(answers, compute), file.GetOrComputeData(answers, compute), file.GetOrComputeData(others, compute); one != 1 || again != 1 || other != 2 {
    t.Errorf("two keys kept %d, %d and %d", one, again, other)
  }

  binder.BindSourceFile(file)
  local := GetLocals(file.AsNode()).Get("exported")
  published := SymbolExportsOf(file.AsNode().Symbol()).Get("exported")
  if local == nil || published == nil || published != exported.Symbol() || SymbolExportSymbolOf(local) != published || SymbolExportSymbolOf(published) != nil {
    t.Errorf("the local %v does not lead to the exported %v", local, published)
  }
  members := SymbolMembersOf(class.Symbol())
  if members.Get("field") != field.Symbol() || members.Get("exported") != nil {
    t.Error("the class does not hold its own field")
  }
  if flags := SymbolCheckFlagsOf(published); flags != 0 {
    t.Errorf("a bound symbol has check flags %v", flags)
  }
  transient := innerast.NewSymbol()
  transient.SetCheckFlags(innerast.CheckFlagsReadonly)
  if flags := SymbolCheckFlagsOf(transient); flags != innerast.CheckFlagsReadonly {
    t.Errorf("a transient symbol has check flags %v", flags)
  }
}
