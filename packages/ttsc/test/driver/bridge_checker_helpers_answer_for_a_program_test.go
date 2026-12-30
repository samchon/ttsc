package driver_test

import (
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestBridgeCheckerHelpersAnswerForAProgram verifies the checker helpers a
// plugin calls read a loaded Program, and answer nothing without a checker or a
// subject.
//
// Several helpers reach an unexported function of the compiler, which ends the
// process when it is given nothing. A plugin asks about whatever node it meets,
// so an absent subject has to be an answer.
//
//  1. Load two modules with an import alias, an accessor and an index signature.
//  2. Follow the alias to its declaration and to the export it names.
//  3. Read index signatures, inherited members, property names and parameters.
//  4. Ask every guarded helper without a checker, then without a subject.
//
// @evidence contracts/testing.md#behavioral-verification Calls the helpers through the public shims with the nodes, symbols and types of a Program the driver loaded.
// @evidence contracts/testing.md#independent-expectations Expected declarations are found by kind and authored spelling, and every type text is literal.
// @evidence contracts/testing.md#distinguishing-cases An alias beside a plain symbol, a literal beside its wide type, a setter beside a getter and real subjects beside absent ones separate the answers.
// @evidence contracts/testing.md#execution-ownership One Go unit over a temporary project of two files; it starts no process.
func TestBridgeCheckerHelpersAnswerForAProgram(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"strict":true,"module":"esnext","moduleResolution":"bundler"},"files":["main.ts"]}`)
  writeProjectFile(t, root, "dep.ts", "export const value = 1;\n")
  writeProjectFile(t, root, "main.ts", "import { value as renamed } from \"./dep\";\n"+
    "export interface Shape { named: string; [key: `data-${string}`]: number }\n"+
    "export type Alias = (Shape | string);\n"+
    "export type Literal = \"literal\";\n"+
    "export type Count = 7;\n"+
    "export type Wide = string;\n"+
    "export class Box { get size(): number { return 1; } set size(next: number) {} }\n"+
    "export function run(first: string, ...others: number[]): string { return first + others.length + renamed; }\n")
  program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceNoEmit: true})
  if err != nil || len(diagnostics) != 0 || program == nil {
    t.Fatalf("load: %v %v", err, diagnostics)
  }
  t.Cleanup(func() { _ = program.Close() })
  main, dep := program.SourceFile(filepath.Join(root, "main.ts")), program.SourceFile(filepath.Join(root, "dep.ts"))
  if main == nil || dep == nil {
    t.Fatal("the Program lacks an authored file")
  }
  checker := program.Checker

  at := func(file *shimast.SourceFile, kind shimast.Kind, text string) *shimast.Node {
    t.Helper()
    var found *shimast.Node
    var visit func(node *shimast.Node) bool
    visit = func(node *shimast.Node) bool {
      if node.Kind == kind && shimast.NodeText(node) == text {
        found = node
        return true
      }
      return node.ForEachChild(visit)
    }
    visit(file.AsNode())
    if found == nil {
      t.Fatalf("no node of kind %v is written %q", kind, text)
    }
    return found
  }
  symbolOf := func(file *shimast.SourceFile, name string) *shimast.Symbol {
    t.Helper()
    symbol := checker.GetSymbolAtLocation(at(file, shimast.KindIdentifier, name))
    if symbol == nil {
      t.Fatalf("%s has no symbol", name)
    }
    return symbol
  }
  declared := func(name string) *shimchecker.Type {
    t.Helper()
    typ := shimchecker.Checker_getDeclaredTypeOfSymbol(checker, symbolOf(main, name))
    if typ == nil {
      t.Fatalf("%s declares no type", name)
    }
    return typ
  }

  specifier := at(main, shimast.KindImportSpecifier, "value as renamed")
  alias, value := symbolOf(main, "renamed"), symbolOf(dep, "value")
  if got := shimchecker.Checker_getDeclarationOfAliasSymbol(checker, alias); got != specifier {
    t.Errorf("the alias is declared by %q", shimast.NodeText(got))
  }
  if got := shimchecker.Checker_getDeclarationOfAliasSymbol(checker, value); got != nil {
    t.Errorf("a constant is an alias declared by %q", shimast.NodeText(got))
  }
  if got := shimchecker.Checker_getTargetOfImportSpecifier(checker, specifier); got != value {
    t.Errorf("the specifier names %v, want the constant of dep.ts", got)
  }
  union := at(main, shimast.KindUnionType, "Shape | string")
  if got := shimchecker.Checker_getAliasSymbolForTypeNode(checker, union); got != symbolOf(main, "Alias") {
    t.Errorf("the union is the body of %v, want Alias", got)
  }
  if got := shimchecker.Checker_getAliasSymbolForTypeNode(checker, at(main, shimast.KindTypeReference, "Shape")); got != nil {
    t.Errorf("a part of the union is the body of %v", got)
  }

  literal, count, wide := declared("Literal"), declared("Count"), declared("Wide")
  infos := shimchecker.Checker_getIndexInfosOfType(checker, declared("Shape"))
  if len(infos) != 1 || checker.TypeToString(infos[0].KeyType()) != "`data-${string}`" || checker.TypeToString(infos[0].ValueType()) != "number" {
    t.Errorf("Shape has the index signatures %v", infos)
  }
  info := shimchecker.NewIndexInfo(literal, count, true, union)
  if info.KeyType() != literal || info.ValueType() != count || !info.IsReadonly() || info.Declaration() != union {
    t.Errorf("the new index signature holds %v", info)
  }
  lengths := 0
  for _, property := range shimchecker.Checker_getApparentProperties(checker, literal) {
    if shimast.SymbolNameOf(property) == "length" {
      lengths++
    }
  }
  if lengths != 1 {
    t.Errorf("a string literal has %d members named length", lengths)
  }
  if !shimchecker.IsTypeUsableAsPropertyName(literal) || !shimchecker.IsTypeUsableAsPropertyName(count) || shimchecker.IsTypeUsableAsPropertyName(wide) {
    t.Error("a literal type was not told from its wide type as a property name")
  }
  if name, number := shimchecker.GetPropertyNameFromType(literal), shimchecker.GetPropertyNameFromType(count); name != "literal" || number != "7" {
    t.Errorf("the property names are %q and %q", name, number)
  }
  if got := shimchecker.GetSetAccessorValueParameter(at(main, shimast.KindSetAccessor, "set size(next: number) {}")); got != at(main, shimast.KindParameter, "next: number") {
    t.Errorf("the setter takes %q", shimast.NodeText(got))
  }
  if got := shimchecker.GetSetAccessorValueParameter(at(main, shimast.KindGetAccessor, "get size(): number { return 1; }")); got != nil {
    t.Errorf("the getter takes %q", shimast.NodeText(got))
  }

  run := symbolOf(main, "run")
  signatures := shimchecker.Checker_getSignaturesOfType(checker, shimchecker.Checker_getTypeOfSymbol(checker, run), shimchecker.SignatureKindCall)
  if len(signatures) != 1 {
    t.Fatalf("run has %d signatures", len(signatures))
  }
  if shimchecker.Checker_isPropertyAssignableTo(checker, run, value) || shimchecker.Checker_isValidClassMemberOverridePair(checker, run, run) {
    t.Error("members of two names were assignable, or a member overrode itself")
  }
  for label, subject := range map[string]struct {
    checker   *shimchecker.Checker
    typ       *shimchecker.Type
    symbol    *shimast.Symbol
    signature *shimchecker.Signature
    node      *shimast.Node
  }{
    "without a checker": {nil, literal, run, signatures[0], specifier},
    "without a subject": {checker, nil, nil, nil, nil},
  } {
    for helper, absent := range map[string]bool{
      "getRegularTypeOfLiteralType":      shimchecker.Checker_getRegularTypeOfLiteralType(subject.checker, subject.typ) == subject.typ,
      "typeToStringFullyQualified":       shimchecker.Checker_typeToStringFullyQualified(subject.checker, subject.typ, nil) == "",
      "symbolToValueString":              shimchecker.Checker_symbolToValueString(subject.checker, subject.symbol, nil) == "",
      "isSymbolAccessibleAsValue":        !shimchecker.Checker_isSymbolAccessibleAsValue(subject.checker, subject.symbol, subject.node),
      "isPropertyAssignableTo":           !shimchecker.Checker_isPropertyAssignableTo(subject.checker, subject.symbol, subject.symbol),
      "isValidClassMemberOverridePair":   !shimchecker.Checker_isValidClassMemberOverridePair(subject.checker, subject.symbol, value),
      "getSynchronousIterationYieldType": shimchecker.Checker_getSynchronousIterationYieldType(subject.checker, subject.typ) == nil,
      "getTargetOfImportSpecifier":       shimchecker.Checker_getTargetOfImportSpecifier(subject.checker, subject.node) == nil,
      "getAliasedSymbol":                 shimchecker.Checker_getAliasedSymbol(subject.checker, subject.symbol) == nil,
      "getExportsOfModule":               shimchecker.Checker_getExportsOfModule(subject.checker, subject.symbol) == nil,
      "resolveEntityName":                shimchecker.Checker_resolveEntityName(subject.checker, subject.node, shimast.SymbolFlagsValue, true, true, nil) == nil,
      "getBaseTypes":                     shimchecker.Checker_getBaseTypes(subject.checker, subject.typ) == nil,
      "getDeclaredTypeOfSymbol":          shimchecker.Checker_getDeclaredTypeOfSymbol(subject.checker, subject.symbol) == nil,
      "getMinArgumentCount":              shimchecker.Checker_getMinArgumentCount(subject.checker, subject.signature) == 0,
      "getSignaturesOfType":              shimchecker.Checker_getSignaturesOfType(subject.checker, subject.typ, shimchecker.SignatureKindCall) == nil,
      "getReturnTypeOfSignature":         shimchecker.Checker_getReturnTypeOfSignature(subject.checker, subject.signature) == nil,
      "getRestTypeOfSignature":           shimchecker.Checker_getRestTypeOfSignature(subject.checker, subject.signature) == nil,
      "instantiateType":                  shimchecker.Checker_instantiateType(subject.checker, subject.typ, nil) == nil,
    } {
      if !absent {
        t.Errorf("%s %s: an answer was given", helper, label)
      }
    }
  }
  if name := shimchecker.Checker_getPropertyNameForKnownSymbolName(nil, "iterator"); name != "" {
    t.Errorf("without a checker the iterator is named %q", name)
  }
  if symbol := shimchecker.Type_getTypeNameSymbol(nil); symbol != nil {
    t.Errorf("no type is named %v", symbol)
  }
  if shimchecker.Signature_parameterCount(nil) != 0 || shimchecker.Signature_parameters(nil) != nil || shimchecker.Signature_hasRestParameter(nil) {
    t.Error("no signature has parameters")
  }
  if shimchecker.Signature_parameterCount(signatures[0]) != 2 || !shimchecker.Signature_hasRestParameter(signatures[0]) || shimchecker.Checker_getMinArgumentCount(checker, signatures[0]) != 1 {
    t.Error("the signature of run lost a parameter")
  }
}
