package main

import (
  "errors"
  "go/ast"
  "go/parser"
  "go/token"
  "go/types"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "golang.org/x/tools/go/packages"
)

// Verifies the linkname gate refuses a bodyless go:linkname declaration whose
// signature differs from the function it names.
//
// The toolchain links such a pair silently and the mismatch corrupts arguments
// only at run time, which is the failure a compiler bump can introduce.
//
//  1. Type-check an authored compiler package and a bridge that links one
//     function and one method of it.
//  2. Require the gate to accept matching declarations in every bridge below the
//     shim root.
//     Check private receiver paths, including a nested field and wrong type.
//  3. Drift each part of a signature, name targets that do not exist, and require
//     the gate to name each declaration with its difference.
//  4. Require a bridge that does not load or type-check to fail the gate.
//
// @evidence contracts/testing.md#behavioral-verification checkLinknameSignatures reads real parsed and type-checked packages and is required to accept matching declarations and reject each drifted one by name.
// @evidence contracts/testing.md#independent-expectations The target signatures and the drifted declarations are authored literals; the expected differences come from the fixture, not from the gate's output.
// @evidence contracts/testing.md#distinguishing-cases Every row changes one thing about a declaration that passes unchanged: a type, a count, a result, the receiver or the target name.
// @evidence contracts/testing.md#execution-ownership This tools/shim_audit unit type-checks its sources in the test process; it starts no go command.
func TestLinknameSignaturesMatchTheirTargets(t *testing.T) {
  const target = "example.com/fixture/internal/target"
  files := token.NewFileSet()
  check := func(path, source string, importer types.Importer) (*packages.Package, error) {
    file, err := parser.ParseFile(files, path+".go", source, parser.ParseComments)
    if err != nil {
      return nil, err
    }
    info := &types.Info{Defs: map[*ast.Ident]types.Object{}}
    pkg, err := (&types.Config{Importer: importer}).Check(path, files, []*ast.File{file}, info)
    if err != nil {
      return nil, err
    }
    return &packages.Package{PkgPath: path, Fset: files, Types: pkg, TypesInfo: info, Syntax: []*ast.File{file}}, nil
  }
  compiler, err := check(target, "package target\n\ntype Box struct{ n int; state *state; other *other; embedded }\ntype embedded struct{ deep *state }\ntype state struct{ child child }\ntype other struct{}\ntype child struct{}\nfunc (*state) read(n int) int { return n }\nfunc (*child) value() int { return 1 }\n\nfunc join(a string, b int) string { return a }\n\nfunc spread(a ...string) {}\n\nfunc (b *Box) grow(n int) int { return b.n + n }\n", nil)
  if err != nil {
    t.Fatal(err)
  }

  root := t.TempDir()
  for _, module := range []string{"bridge", "nested/other"} {
    dir := filepath.Join(root, filepath.FromSlash(module))
    if err := os.MkdirAll(dir, 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(filepath.Join(dir, "go.mod"), nil, 0o644); err != nil {
      t.Fatal(err)
    }
  }
  good := "//go:linkname Join " + target + ".join\nfunc Join(a string, b int) string\n\n//go:linkname Grow " + target + ".(*Box).grow\nfunc Grow(b *target.Box, n int) int\n"
  var loaded []string
  audit := func(declarations string) error {
    loaded = nil
    return checkLinknameSignatures(root, func(dir string) ([]*packages.Package, error) {
      relative, err := filepath.Rel(root, dir)
      if err != nil {
        return nil, err
      }
      loaded = append(loaded, filepath.ToSlash(relative))
      source := good
      if len(loaded) == 2 {
        source = declarations
      }
      bridge, err := check("example.com/bridge", "package bridge\n\nimport (\n  \"unsafe\"\n\n  \""+target+"\"\n)\n\nvar _ unsafe.Pointer\nvar _ target.Box\n\n"+source, authoredImporter{target: compiler.Types})
      if err != nil {
        return nil, err
      }
      bridge.Imports = map[string]*packages.Package{target: compiler}
      return []*packages.Package{bridge}, nil
    })
  }

  if err := audit(good); err != nil {
    t.Fatalf("matching declarations rejected: %v", err)
  }
  if strings.Join(loaded, " ") != "bridge nested/other" {
    t.Fatalf("the gate loaded %q", loaded)
  }

  receiver := func(path, method, args string) string {
    return "// ttsc:receiver " + path + "\n//go:linkname Read " + target + ".(*" + method + "\nfunc Read(receiver unsafe.Pointer" + args + ") int\n"
  }
  link := func(name, declaration string) string {
    return "//go:linkname Linked " + name + "\nfunc Linked" + declaration + "\n"
  }
  for _, row := range []struct {
    name, declarations string
    want               []string
  }{
    {"private receiver", receiver("Box.state", "state).read", ", n int"), nil},
    {"nested private receiver", receiver("&Box.state.child", "child).value", ""), nil},
    {"variadic", link(target+".spread", "(a ...string)"), nil},
    {"nested receiver by value", receiver("Box.state.child", "child).value", ""), []string{"Read ->"}},
    {"receiver of another type", receiver("Box.other", "state).read", ", n int"), []string{"Read ->"}},
    {"missing receiver field", receiver("Box.missing", "state).read", ", n int"), []string{"Read ->"}},
    {"promoted receiver field", receiver("Box.deep", "state).read", ", n int"), []string{"missing direct field deep"}},
    {"receiver method parameter", receiver("Box.state", "state).read", ", n string"), []string{"Read ->"}},
    {"receiver path of a public type", receiver("Box.state", "Box).grow", ", n int"), []string{"receiver path requires a private pointer receiver"}},
    {"receiver path of a function", "// ttsc:receiver Box.state\n" + link(target+".join", "(a string, b int) string"), []string{"receiver path requires a method"}},
    {"two drifted declarations", "//go:linkname Join " + target + ".join\nfunc Join(a string, b string) string\n\n//go:linkname Grow " + target + ".(*Box).grow\nfunc Grow(b *target.Box) int\n", []string{
      "Join -> " + target + ".join: parameter 1 is string, target has int",
      "Grow -> " + target + ".(*Box).grow: 1 parameters, target has 2",
    }},
    {"result type", link(target+".join", "(a string, b int) int"), []string{"Linked ->"}},
    {"missing result", link(target+".join", "(a string, b int)"), []string{"Linked ->"}},
    {"extra result", link(target+".spread", "(a ...string) int"), []string{"1 results, target has 0"}},
    {"declaration without a link", "func Linked(a string)\n", nil},
    {"receiver path without a field", receiver("Box", "state).read", ", n int"), []string{"invalid receiver path Box"}},
    {"target without a symbol", link("target", "()"), []string{"malformed target"}},
    {"receiver without a method", link(target+".(*Box)", "()"), []string{"malformed method target"}},
    {"lost variadic", link(target+".spread", "(a []string)"), []string{"Linked ->"}},
    {"missing function", link(target+".gone", "()"), []string{"no function gone"}},
    {"missing type", link(target+".(*Gone).grow", "()"), []string{"no type Gone"}},
    {"missing method", link(target+".(*Box).gone", "(b *target.Box)"), []string{"no method gone"}},
    {"package outside the bridge", link("example.com/fixture/internal/unused.join", "()"), []string{"is not compiled into the bridge"}},
  } {
    t.Run(row.name, func(t *testing.T) {
      err := audit(row.declarations)
      if (err == nil) != (row.want == nil) {
        t.Fatalf("the gate returned %v", err)
      }
      for _, want := range row.want {
        if !strings.Contains(err.Error(), want) {
          t.Errorf("missing %q in %v", want, err)
        }
      }
    })
  }

  if err := checkLinknameSignatures(filepath.Join(root, "absent"), nil); !errors.Is(err, os.ErrNotExist) {
    t.Fatalf("an absent bridge root returned %v", err)
  }
  refused := errors.New("go: updates to go.mod needed")
  if err := checkLinknameSignatures(root, func(string) ([]*packages.Package, error) { return nil, refused }); !errors.Is(err, refused) {
    t.Fatalf("a bridge that does not load returned %v", err)
  }
  broken := packages.Error{Msg: "undefined: target.Gone"}
  err = checkLinknameSignatures(root, func(string) ([]*packages.Package, error) {
    return []*packages.Package{{PkgPath: "example.com/bridge", Errors: []packages.Error{broken}}}, nil
  })
  if err == nil || !strings.Contains(err.Error(), broken.Msg) {
    t.Fatalf("a bridge that does not type-check returned %v", err)
  }
}

// authoredImporter resolves the packages a fixture source imports.
type authoredImporter map[string]*types.Package

func (packages authoredImporter) Import(path string) (*types.Package, error) {
  if path == "unsafe" {
    return types.Unsafe, nil
  }
  if pkg := packages[path]; pkg != nil {
    return pkg, nil
  }
  return nil, errors.New("fixture does not import " + path)
}
