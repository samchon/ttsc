package driver_test

import (
  "fmt"
  "path/filepath"
  "regexp"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// nodeReplacement answers the node standing in for node. nil descends into it,
// and node itself keeps it without a visit below.
type nodeReplacement func(ec *shimprinter.EmitContext, node *shimast.Node) *shimast.Node

// loweredSource is one source file of a lane: what its plugin does to it and
// what its JavaScript has to say. `{0}`, `{1}`, … in the expected text stand for
// the names the bindings of the row captured, which must all differ.
type loweredSource struct {
  name     string
  source   string
  replace  nodeReplacement
  inject   func(ec *shimprinter.EmitContext, dep *shimast.Node, node *shimast.Node) *shimast.Node
  tail     func(ec *shimprinter.EmitContext) *shimast.Node
  bindings []string
  want     []string
  lack     []string
}

// transform runs the plugin of the row and counts the nodes it replaced.
func (row loweredSource) transform(ec *shimprinter.EmitContext, file *shimast.SourceFile, replaced *int) *shimast.SourceFile {
  f := ec.Factory
  replace := row.replace
  statements := []*shimast.Node{}
  if row.inject != nil {
    dep := f.NewUniqueNameEx("dep", shimprinter.AutoGenerateOptions{
      Flags: shimprinter.GeneratedIdentifierFlagsOptimistic | shimprinter.GeneratedIdentifierFlagsFileLevel,
    })
    clause := f.NewImportClause(shimast.KindUnknown, nil, f.NewNamespaceImport(dep))
    statements = append(statements, f.NewImportDeclaration(nil, clause, f.NewStringLiteral("./dep", 0), nil))
    replace = func(ec *shimprinter.EmitContext, node *shimast.Node) *shimast.Node {
      return row.inject(ec, dep, node)
    }
  }
  if replace != nil {
    var visitor *shimast.NodeVisitor
    visitor = ec.NewNodeVisitor(func(node *shimast.Node) *shimast.Node {
      if node == nil {
        return node
      }
      if next := replace(ec, node); next != nil {
        if next != node {
          *replaced++
        }
        return next
      }
      return visitor.VisitEachChild(node)
    })
    file = visitor.VisitSourceFile(file)
  }
  if row.inject == nil && row.tail == nil {
    return file
  }
  statements = append(statements, file.Statements.Nodes...)
  if row.tail != nil {
    *replaced++
    statements = append(statements, row.tail(ec))
  }
  return f.UpdateSourceFile(file, f.NewNodeList(statements), file.EndOfFileToken).AsSourceFile()
}

// TestEmitPluginTransformKeepsWhatTheCompilerLowers verifies that the builtin
// transforms still do their whole work on a file a plugin has rewritten.
//
// The driver builds the builtin chain from the parse tree and runs it over the
// tree the plugin left. Marks read from the wrong tree, parents overwritten
// while a container is rebuilt, or a lost original link each break one shape of
// output only: an alias without its `require`, a namespace without its export, an
// enum without its object. So every shape stands in one Program per module and
// target, where each file has its own plugin.
//
//  1. Rebuild references to a named, default, namespace, `import =` and
//     decorator import, remove the last use of one, and inject imports beside
//     authored ones.
//  2. Rewrite one value beside, or deep inside, each construct the compiler
//     lowers.
//  3. Require each binding under the name its use has, every writeback, and no
//     erased syntax.
//
// @evidence contracts/testing.md#behavioral-verification EmitWithPluginTransformer emits every row with its own plugin, whose replacements are counted, and the JavaScript handed to the writer is read.
// @evidence contracts/testing.md#independent-expectations Members, modules and replacement values are written beside each source; a captured name only ties a binding to its use.
// @evidence contracts/testing.md#distinguishing-cases Each import form, both module formats, rebuilt, removed, injected and unlinked references, walked, untouched and nested containers, and type-only syntax stand apart, with the erased text rejected beside the kept one.
// @evidence contracts/testing.md#execution-ownership The driver unit loads three small Programs in this process and closes them; no JavaScript runs and no host is built.
func TestEmitPluginTransformKeepsWhatTheCompilerLowers(t *testing.T) {
  literal := func(from string, to string) nodeReplacement {
    return func(ec *shimprinter.EmitContext, node *shimast.Node) *shimast.Node {
      if node.Kind == shimast.KindNumericLiteral && node.Text() == from {
        return ec.Factory.NewNumericLiteral(to, 0)
      }
      return nil
    }
  }
  // relinked rebuilds the reference under a parent of the kind as a fresh
  // identifier which only its original link ties to the import.
  relinked := func(name string, parent shimast.Kind) nodeReplacement {
    return func(ec *shimprinter.EmitContext, node *shimast.Node) *shimast.Node {
      if node.Kind == shimast.KindIdentifier && node.Text() == name && node.Parent != nil && node.Parent.Kind == parent {
        fresh := ec.Factory.NewIdentifier(name)
        ec.SetOriginal(fresh, node)
        return fresh
      }
      return nil
    }
  }
  injectedFoo := func(ec *shimprinter.EmitContext, dep *shimast.Node, node *shimast.Node) *shimast.Node {
    if node.Kind == shimast.KindNumericLiteral && node.Text() == "0" {
      return ec.Factory.NewPropertyAccessExpression(dep, nil, ec.Factory.NewIdentifier("foo"), shimast.NodeFlagsNone)
    }
    return nil
  }
  isCallOf := func(node *shimast.Node, name string) bool {
    if node.Kind != shimast.KindCallExpression {
      return false
    }
    callee := node.AsCallExpression().Expression
    return callee != nil && callee.Kind == shimast.KindIdentifier && callee.Text() == name
  }
  independent := shimast.NewNodeFactory(shimast.NodeFactoryHooks{})
  required := `const (\w+) = [^\n]*require\("\./dep"\)`

  lanes := []struct {
    name    string
    options string
    rows    []loweredSource
  }{
    {
      name:    "commonjs",
      options: `"module": "commonjs", "target": "es2020", "esModuleInterop": true, "experimentalDecorators": true`,
      rows: []loweredSource{
        {
          name:   "named",
          source: "import { foo } from \"./dep\";\nexport const a = foo;\n",
          // The whole declaration is rebuilt around the linked leaf.
          replace: func(ec *shimprinter.EmitContext, node *shimast.Node) *shimast.Node {
            if node.Kind != shimast.KindVariableDeclaration {
              return nil
            }
            f := ec.Factory
            declaration := node.AsVariableDeclaration()
            foo := f.NewIdentifier("foo")
            ec.SetOriginal(foo, declaration.Initializer)
            sum := f.NewBinaryExpression(nil, foo, nil, f.NewToken(shimast.KindPlusToken), f.NewNumericLiteral("41", 0))
            return f.UpdateVariableDeclaration(declaration, declaration.Name(), declaration.ExclamationToken, declaration.Type, sum)
          },
          bindings: []string{required},
          want:     []string{"exports.a = {0}.foo + 41;"},
        },
        {
          name:     "default",
          source:   "import dep from \"./dep\";\nexport const a = dep.run();\n",
          replace:  relinked("dep", shimast.KindPropertyAccessExpression),
          bindings: []string{required},
          want:     []string{"exports.a = {0}.default.run();"},
        },
        {
          name:     "namespace",
          source:   "import * as ns from \"./dep\";\nexport const a = ns.foo;\n",
          replace:  relinked("ns", shimast.KindPropertyAccessExpression),
          bindings: []string{required},
          want:     []string{"exports.a = {0}.foo;"},
        },
        {
          name:    "equals",
          source:  "import dep = require(\"./dep\");\nexport const a = dep.foo;\n",
          replace: relinked("dep", shimast.KindPropertyAccessExpression),
          want:    []string{`const dep = require("./dep")`, "exports.a = dep.foo;"},
        },
        {
          name:   "decorator",
          source: "import { Route } from \"./dep\";\nexport class Controller {\n  @Route()\n  get(): number {\n    return 1;\n  }\n}\n",
          // The call is fresh and only its callee is linked; the lowering moves
          // it out of the class.
          replace: func(ec *shimprinter.EmitContext, node *shimast.Node) *shimast.Node {
            if !isCallOf(node, "Route") {
              return nil
            }
            route := ec.Factory.NewIdentifier("Route")
            ec.SetOriginal(route, node.AsCallExpression().Expression)
            return ec.Factory.NewCallExpression(route, nil, nil, ec.Factory.NewNodeList(nil), shimast.NodeFlagsNone)
          },
          bindings: []string{required},
          want:     []string{"__decorate([", "{0}.Route"},
        },
        {
          name:   "removed",
          source: "import { foo } from \"./dep\";\nexport const a = foo;\n",
          replace: func(ec *shimprinter.EmitContext, node *shimast.Node) *shimast.Node {
            if node.Kind == shimast.KindIdentifier && node.Text() == "foo" && node.Parent != nil && node.Parent.Kind == shimast.KindVariableDeclaration {
              return ec.Factory.NewNumericLiteral("42", 0)
            }
            return nil
          },
          want: []string{`require("./dep")`, "exports.a = 42;"},
        },
        {
          // A reference without an original does not bring back an import that
          // only a type used; a plugin adds its own.
          name:   "unlinked",
          source: "import { Foo } from \"./dep\";\nexport const a: Foo | null = null;\n",
          tail: func(ec *shimprinter.EmitContext) *shimast.Node {
            f := ec.Factory
            member := f.NewPropertyAccessExpression(f.NewIdentifier("Foo"), nil, f.NewIdentifier("bar"), shimast.NodeFlagsNone)
            return f.NewExpressionStatement(f.NewCallExpression(member, nil, nil, f.NewNodeList(nil), shimast.NodeFlagsNone))
          },
          want: []string{"Foo.bar()"},
          lack: []string{`require("./dep")`},
        },
        {
          name: "injected",
          source: "import D from \"./dft\";\nimport * as S from \"./star\";\nimport { Shape } from \"./types\";\n" +
            "export const a = 0;\nexport const b = D.m();\nexport const c = S.s;\nexport const d: Shape = { kind: \"x\" };\n",
          inject: injectedFoo,
          bindings: []string{
            `const (\w+) = __importStar\(require\("\./dep"\)\);`,
            `const (\w+) = __importDefault\(require\("\./dft"\)\);`,
            `const (\w+) = __importStar\(require\("\./star"\)\);`,
          },
          want: []string{
            "var __importStar =", "var __importDefault =",
            "exports.a = {0}.foo;", "exports.b = {1}.default.m();", "exports.c = {2}.s;",
          },
          lack: []string{`require("./types")`, "Shape"},
        },
        {
          // The call comes from a factory outside of the emit context, the name
          // of the import from the context.
          name:   "mixed",
          source: "export const a = 0;\n",
          inject: func(_ *shimprinter.EmitContext, dep *shimast.Node, node *shimast.Node) *shimast.Node {
            if node.Kind != shimast.KindNumericLiteral {
              return nil
            }
            member := independent.NewPropertyAccessExpression(dep, nil, independent.NewIdentifier("echo"), shimast.NodeFlagsNone)
            arguments := independent.NewNodeList([]*shimast.Node{independent.NewNumericLiteral("123", 0)})
            return independent.NewCallExpression(member, nil, nil, arguments, shimast.NodeFlagsNone)
          },
          bindings: []string{required},
          want:     []string{"exports.a = {0}.echo(123);"},
        },
        {
          name:     "reexport",
          source:   "export { foo } from \"./dep\";\nexport const a = 0;\n",
          replace:  literal("0", "1"),
          // A re-export is read by a getter hoisted above it, so it binds by var.
          bindings: []string{`var (\w+) = require\("\./dep"\)`},
          want: []string{
            `Object.defineProperty(exports, "foo", { enumerable: true, get: function () { return {0}.foo; } });`,
            "exports.a = 1;",
          },
        },
        {
          name:    "wildcard",
          source:  "export * from \"./dep\";\nexport const local: number = 0;\n",
          replace: literal("0", "7"),
          want:    []string{`__exportStar(require("./dep"), exports)`, "exports.local = 7;"},
        },
        {
          name:    "dynamic",
          source:  "export const flag: number = 0;\nexport const loader = () => import(\"./dep\");\n",
          replace: literal("0", "1"),
          want:    []string{"exports.flag = 1;", "Promise.resolve()", ".then(", `require("./dep")`},
          lack:    []string{`import("./dep")`},
        },
        {
          name: "erased",
          source: strings.Join([]string{
            "type Greeting<T extends string> = `hello ${T}`;",
            "type IsString<T> = T extends string ? true : false;",
            "type Flags<T> = { [K in keyof T]: boolean };",
            "interface Shape { readonly id: number; readonly label: Greeting<\"x\">; }",
            "export type Probe = IsString<Flags<Shape>>;",
            "export const runtime: number = 0;",
            "",
          }, "\n"),
          replace: literal("0", "99"),
          want:    []string{"exports.runtime = 99;"},
          lack:    []string{"Greeting", "IsString", "Flags", "Shape", "Probe", "hello ${", "extends", "keyof", "interface", "readonly"},
        },
        {
          // An access of the plugin has no parse original, so the inliner must
          // pass it by and still inline the authored ones, also of an enum whose
          // declaration the plugin rebuilt.
          name:   "constants",
          source: "const enum Color { Red = 5, Green = 1, Blue = 2 }\nexport const a = 0;\nexport const picked: Color = Color.Green;\nexport const other = Color.Blue;\nexport const rebuilt = Color.Red;\n",
          replace: func(ec *shimprinter.EmitContext, node *shimast.Node) *shimast.Node {
            f := ec.Factory
            if node.Kind == shimast.KindNumericLiteral && node.Text() == "5" {
              return f.NewNumericLiteral("6", 0)
            }
            if node.Kind != shimast.KindNumericLiteral || node.Text() != "0" {
              return nil
            }
            member := f.NewPropertyAccessExpression(f.NewIdentifier("synthObj"), nil, f.NewIdentifier("X"), shimast.NodeFlagsNone)
            return f.NewElementAccessExpression(member, nil, f.NewNumericLiteral("3", 0), shimast.NodeFlagsNone)
          },
          want: []string{"exports.a = synthObj.X[3];", "exports.picked = 1 /* Color.Green */;", "exports.other = 2 /* Color.Blue */;", "exports.rebuilt = 5 /* Color.Red */;"},
          lack: []string{"var Color", "Color = {}", "= Color.Green;"},
        },
        {
          name:    "enumeration",
          source:  "export enum Color { Red, Green, Blue }\nexport const x: number = 0;\n",
          replace: literal("0", "1"),
          want: []string{
            "var Color;", "(function (Color) {", "})(Color || (exports.Color = Color = {}))",
            `Color[Color["Red"] = 0] = "Red";`, `Color[Color["Blue"] = 2] = "Blue";`, "exports.x = 1;",
          },
        },
        {
          name: "namespaces",
          source: strings.Join([]string{
            "function seed(n: number): number { return n; }",
            "export namespace Untouched {",
            "  export const tag = \"d\";",
            "  export function wrap(value: string): string { return tag + value; }",
            "}",
            "export namespace Walked { export const bar = (k: string): string[] => [k]; }",
            "export namespace Rebuilt { export const compute = (): number => seed(7); }",
            "export namespace Outer { export namespace Inner { export const value: number = 0; } }",
            "export const x: number = 0;",
            "",
          }, "\n"),
          replace: func(ec *shimprinter.EmitContext, node *shimast.Node) *shimast.Node {
            f := ec.Factory
            sum := func(left string, right string) *shimast.Node {
              return f.NewBinaryExpression(nil, f.NewNumericLiteral(left, 0), nil, f.NewToken(shimast.KindPlusToken), f.NewNumericLiteral(right, 0))
            }
            switch {
            case node.Kind == shimast.KindModuleDeclaration && node.Name().Text() == "Untouched":
              return node
            case isCallOf(node, "seed"):
              return f.NewCallExpression(f.NewIdentifier("seed"), nil, nil, f.NewNodeList([]*shimast.Node{sum("7", "35")}), shimast.NodeFlagsNone)
            case node.Kind == shimast.KindNumericLiteral && node.Text() == "0":
              return sum("0", "5")
            }
            return nil
          },
          want: []string{
            "exports.Untouched = Untouched = {}", "Untouched.tag =", "Untouched.wrap =",
            "exports.Walked = Walked = {}", "Walked.bar =",
            "exports.Rebuilt = Rebuilt = {}", "Rebuilt.compute =", "seed(7 + 35)",
            "exports.Outer = Outer = {}", "Outer.Inner = {}", "Inner.value = 0 + 5;",
            "exports.x = 0 + 5;",
          },
        },
        {
          name:    "decorated",
          source:  "function seal(target: Function): void { Object.seal(target); }\n@seal\nexport class Widget {\n  public size: number = 7;\n}\n",
          replace: literal("7", "8"),
          want:    []string{"this.size = 8", "var __decorate =", "Widget = __decorate([", "], Widget)"},
        },
      },
    },
    {
      name:    "es2015",
      options: `"module": "commonjs", "target": "es2015"`,
      rows: []loweredSource{
        {
          name: "fields",
          source: "export class Box {\n  public label: string = \"plugin\";\n  private _value: number = 0;\n" +
            "  public get value(): number { return this._value; }\n  public set value(v: number) { this._value = v; }\n}\n",
          replace: func(ec *shimprinter.EmitContext, node *shimast.Node) *shimast.Node {
            if node.Kind == shimast.KindStringLiteral {
              return ec.Factory.NewStringLiteral("PLUGIN", 0)
            }
            return nil
          },
          want: []string{`this.label = "PLUGIN"`, "this._value = 0", "get value()", "set value(v)"},
        },
        {
          name:    "async",
          source:  "export async function load(): Promise<number> {\n  const v = await Promise.resolve(0);\n  return v;\n}\n",
          replace: literal("0", "42"),
          want:    []string{"var __awaiter", "__awaiter(this", "Promise.resolve(42)"},
          lack:    []string{"async function load"},
        },
        {
          // The name of the import and the variable of the lowered `?.` stand in
          // one function.
          name:     "temporary",
          source:   "export const value = (input?: { nested?: number }): number => input?.nested ?? 0;\n",
          inject:   injectedFoo,
          bindings: []string{required, `const value = \(input\) => \{ var (\w+);`},
          want:     []string{"{0}.foo"},
        },
      },
    },
    {
      name:    "esnext",
      options: `"module": "esnext", "target": "es2020", "moduleResolution": "bundler"`,
      rows: []loweredSource{
        {
          name:    "named",
          source:  "import { foo } from \"./dep\";\nexport const a = foo;\n",
          replace: relinked("foo", shimast.KindVariableDeclaration),
          want:    []string{`import { foo } from "./dep";`, "export const a = foo;"},
        },
        {
          name:     "injected",
          source:   "export const a = 0;\n",
          inject:   injectedFoo,
          bindings: []string{`import \* as (\w+) from "\./dep";`},
          want:     []string{"export const a = {0}.foo;"},
          lack:     []string{"require("},
        },
      },
    },
  }

  for _, lane := range lanes {
    t.Run(lane.name, func(t *testing.T) {
      root := t.TempDir()
      writeProjectFile(t, root, "dep.ts", strings.Join([]string{
        "export const foo: number = 1;",
        "export const echo = (value: number): number => value;",
        "export const Route = (): MethodDecorator => () => {};",
        "export class Foo { static bar(): number { return 1; } }",
        "const api = { run: (): number => 1 };",
        "export default api;",
        "",
      }, "\n"))
      writeProjectFile(t, root, "dft.ts", "declare const x: { m(): number };\nexport default x;\n")
      writeProjectFile(t, root, "star.ts", "export const s: number = 1;\n")
      writeProjectFile(t, root, "types.ts", "export interface Shape { kind: string; }\n")
      rows := map[string]loweredSource{}
      files := []string{}
      for _, row := range lane.rows {
        rows["case_"+row.name+".ts"] = row
        files = append(files, fmt.Sprintf("%q", "case_"+row.name+".ts"))
        writeProjectFile(t, root, "case_"+row.name+".ts", row.source)
      }
      writeProjectFile(t, root, "tsconfig.json", fmt.Sprintf(
        `{"compilerOptions":{%s,"lib":["es2015"],"skipDefaultLibCheck":true,"types":[],"outDir":"bin","strict":true},"files":[%s]}`,
        lane.options, strings.Join(files, ","),
      ))
      program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
      if err != nil || len(diagnostics) != 0 {
        t.Fatalf("load: %v %v", err, diagnostics)
      }
      defer program.Close()

      replaced := map[string]*int{}
      emitted := map[string]string{}
      diagnostics, err = program.EmitWithPluginTransformer(func(ec *shimprinter.EmitContext, file *shimast.SourceFile) *shimast.SourceFile {
        name := filepath.Base(string(file.FileName()))
        row, ok := rows[name]
        if !ok {
          return file
        }
        count := new(int)
        replaced[name] = count
        return row.transform(ec, file, count)
      }, func(fileName shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
        emitted[filepath.Base(string(fileName))] = text
        return nil
      })
      if err != nil || len(diagnostics) != 0 {
        t.Fatalf("emit: %v %v", err, diagnostics)
      }

      for _, row := range lane.rows {
        js := emitted["case_"+row.name+".js"]
        if count := replaced["case_"+row.name+".ts"]; count == nil || *count == 0 {
          t.Errorf("%s: the plugin replaced nothing", row.name)
          continue
        }
        names := []string{}
        seen := map[string]bool{}
        for index, pattern := range row.bindings {
          match := regexp.MustCompile(pattern).FindStringSubmatch(js)
          if match == nil {
            t.Errorf("%s: no binding %s:\n%s", row.name, pattern, js)
            break
          }
          if seen[match[1]] {
            t.Errorf("%s: two bindings are named %s:\n%s", row.name, match[1], js)
          }
          seen[match[1]] = true
          names = append(names, fmt.Sprintf("{%d}", index), match[1])
        }
        for _, want := range row.want {
          if want = strings.NewReplacer(names...).Replace(want); !strings.Contains(js, want) {
            t.Errorf("%s: %q is missing:\n%s", row.name, want, js)
          }
        }
        for _, lack := range row.lack {
          if strings.Contains(js, lack) {
            t.Errorf("%s: %q must not stand:\n%s", row.name, lack, js)
          }
        }
      }
    })
  }
}
