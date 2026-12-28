package linthost

import "testing"

// TestFixNoWrapperObjectTypesSkipsUserShadowedName verifies the rules about
// global type names leave a name alone that a scope around the reference binds.
//
// Rewriting such a reference changes its type: `Number` in `class Box<Number>`
// is the caller's type argument (#2375). The guard reads syntax only. It also
// declines beside a value or an import of the same name, whose type meaning it
// does not resolve.
//
//  1. Declare `String` in each form a file, namespace, block, switch or type
//     parameter list has, and require no finding from
//     typescript/no-wrapper-object-types.
//  2. Give typescript/no-unsafe-function-type the same source with `Function`.
//  3. Declare the name in a scope that does not hold the reference, and require
//     the finding. The wrapper rule rewrites the reference alone.
//  4. Leave each other wrapper unbound, and require its own primitive.
//
// @evidence contracts/testing.md#behavioral-verification Both rules run through the engine, and the wrapper rule's edit is applied to the source.
// @evidence contracts/testing.md#independent-expectations TypeScript's scoping of types and type parameters decides which declaration a reference names.
// @evidence contracts/testing.md#distinguishing-cases Every binding form stands beside declarations in sibling scopes, which do not shadow, so neither a guard limited to the file nor one that takes any declaration anywhere passes.
// @evidence contracts/testing.md#execution-ownership The sources are parsed in process without a Program.
func TestFixNoWrapperObjectTypesSkipsUserShadowedName(t *testing.T) {
  const wrapper, function = "typescript/no-wrapper-object-types", "typescript/no-unsafe-function-type"
  for name, source := range map[string]func(string) string{
    "type alias":       func(n string) string { return "type " + n + " = { length: number }; let v: " + n + ";" },
    "interface":        func(n string) string { return "interface " + n + " {} let v: " + n + ";" },
    "class":            func(n string) string { return "class " + n + " {} let v: " + n + ";" },
    "enum":             func(n string) string { return "enum " + n + " { A } let v: " + n + ";" },
    "function":         func(n string) string { return "function " + n + "() {} let v: " + n + ";" },
    "namespace":        func(n string) string { return "namespace " + n + " { export const a = 1; } let v: " + n + ";" },
    "variable":         func(n string) string { return "const " + n + " = 1; let v: " + n + ";" },
    "object pattern":   func(n string) string { return "const { a: { " + n + " } } = o; let v: " + n + ";" },
    "array pattern":    func(n string) string { return "const [, " + n + "] = o; let v: " + n + ";" },
    "default import":   func(n string) string { return "import " + n + " from \"./m\"; let v: " + n + ";" },
    "namespace import": func(n string) string { return "import * as " + n + " from \"./m\"; let v: " + n + ";" },
    "named import":     func(n string) string { return "import { X as " + n + " } from \"./m\"; let v: " + n + ";" },
    "import equals":    func(n string) string { return "import " + n + " = require(\"./m\"); let v: " + n + ";" },
    "class parameter":  func(n string) string { return "class Box<" + n + "> { value: " + n + "; }" },
    "class expression": func(n string) string { return "const Box = class<" + n + "> { value: " + n + "; };" },
    "class own name":   func(n string) string { return "const Box = class " + n + " { value: " + n + "; };" },
    "interface parameter": func(n string) string {
      return "interface Box<A, " + n + "> { value: " + n + "; }"
    },
    "alias parameter":    func(n string) string { return "type Box<" + n + "> = " + n + "[];" },
    "function parameter": func(n string) string { return "function f<" + n + ">(v: " + n + ") {}" },
    "arrow parameter":    func(n string) string { return "const f = <" + n + ",>(v: " + n + ") => v;" },
    "method parameter":   func(n string) string { return "class A { f<" + n + ">(): " + n + "; }" },
    "signature parameter": func(n string) string {
      return "interface A { f<" + n + ">(v: " + n + "): void; }"
    },
    "class around a decorated member": func(n string) string {
      return "class Box<" + n + "> { @d<" + n + ">() a; }"
    },
    "method around a decorated class": func(n string) string {
      return "class A { f<" + n + ">() { @d<" + n + ">() class B {} } }"
    },
    "function type parameter": func(n string) string { return "type F = <" + n + ">(v: " + n + ") => void;" },
    "mapped type":             func(n string) string { return "type M<T> = { [" + n + " in keyof T]: " + n + " };" },
    "inferred type": func(n string) string {
      return "type A<T> = T extends { a: (infer " + n + ")[] } ? { b: " + n + " } : never;"
    },
    "inferred beside a nested condition": func(n string) string {
      return "type A<T> = T extends (T extends infer U ? infer " + n + " : 1) ? " + n + " : never;"
    },
    "function body": func(n string) string {
      return "function f() { type " + n + " = 1; return () => { let v: " + n + "; }; }"
    },
    "namespace body": func(n string) string {
      return "namespace A { interface " + n + " {} export let v: " + n + "; }"
    },
    "another switch clause": func(n string) string {
      return "switch (x) { case 1: type " + n + " = 1; break; default: let v: " + n + "; }"
    },
  } {
    t.Run(name, func(t *testing.T) {
      assertRuleSkipsSource(t, wrapper, source("String"))
      assertRuleSkipsSource(t, function, source("Function"))
    })
  }

  for name, source := range map[string]func(string) string{
    "no declaration":    func(n string) string { return "let v: " + n + ";" },
    "sibling block":     func(n string) string { return "{ type Function = 1; type String = 1; } let v: " + n + ";" },
    "sibling class":     func(n string) string { return "class A<Function, String> {} let v: " + n + ";" },
    "sibling namespace": func(n string) string { return "namespace A { class Function {} class String {} } let v: " + n + ";" },
    "false branch": func(n string) string {
      return "type A<T> = T extends [infer Function, infer String] ? 1 : " + n + ";"
    },
    "nested condition": func(n string) string {
      return "type A<T> = T extends (T extends [infer Function, infer String] ? 1 : 2) ? " + n + " : 3;"
    },
    "other imports": func(n string) string {
      return "import \"./m\"; import a from \"./m\"; import * as b from \"./m\"; import { String as c, Function as d } from \"./m\"; let v: " + n + ";"
    },
    // A decorator and a computed name stand outside what they belong to.
    "class behind its decorator": func(n string) string {
      return "@d<" + n + ">() class A<Function, String> {}"
    },
    "method behind its decorator": func(n string) string {
      return "class A { @d<" + n + ">() m<Function, String>() {} }"
    },
    "method around a decorated parameter": func(n string) string {
      return "class A { m<Function, String>(@d<" + n + ">() a) {} }"
    },
    "method behind its computed name": func(n string) string {
      return "class A { [f<" + n + ">()]<Function, String>() {} }"
    },
    "other names": func(n string) string { return "type Strings = 1; function f<T>() { let v: " + n + "; }" },
  } {
    t.Run("reported beside "+name, func(t *testing.T) {
      assertFixSnapshot(t, wrapper, source("String"), source("string"))
      assertReportOnlySnapshot(t, function, source("Function"))
    })
  }

  for wrapped, primitive := range map[string]string{"Number": "number", "Boolean": "boolean", "Symbol": "symbol", "BigInt": "bigint"} {
    t.Run("unbound "+wrapped, func(t *testing.T) {
      assertFixSnapshot(t, wrapper, "let v: "+wrapped+";", "let v: "+primitive+";")
    })
  }
}
