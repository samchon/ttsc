package main

import (
  "errors"
  "fmt"
  "go/ast"
  "go/types"
  "io/fs"
  "path/filepath"
  "sort"
  "strings"

  "golang.org/x/tools/go/packages"
)

// bridgeLoader returns the type-checked package of one bridge module with its
// dependencies.
type bridgeLoader func(dir string) ([]*packages.Package, error)

// loadBridge loads a bridge through the go command.
func loadBridge(dir string) ([]*packages.Package, error) {
  return packages.Load(&packages.Config{
    Dir:  dir,
    Mode: packages.NeedName | packages.NeedSyntax | packages.NeedTypes | packages.NeedTypesInfo | packages.NeedImports | packages.NeedDeps,
  }, ".")
}

// checkLinknameSignatures fails when a bodyless //go:linkname declaration in a
// shim disagrees with the signature of the compiler function it names, a
// method's receiver counting as the first parameter. The Go toolchain links
// such a pair without complaint and the mismatch surfaces only as corrupted
// arguments at run time, so a compiler bump that changes a linked signature
// must fail here instead. Every shim module below shimRoot is loaded with its
// dependencies, so the target is checked against the pinned compiler's types.
//
// Adapted from Danny Wilson's TypeScript 7.1 port (#1727).
func checkLinknameSignatures(shimRoot string, load bridgeLoader) error {
  var dirs []string
  err := filepath.WalkDir(shimRoot, func(path string, entry fs.DirEntry, err error) error {
    if err != nil {
      return err
    }
    if !entry.IsDir() && entry.Name() == "go.mod" {
      dirs = append(dirs, filepath.Dir(path))
    }
    return nil
  })
  if err != nil {
    return err
  }
  sort.Strings(dirs)
  var problems []string
  for _, dir := range dirs {
    found, err := linknameSignatureProblems(dir, load)
    if err != nil {
      return err
    }
    problems = append(problems, found...)
  }
  if len(problems) > 0 {
    return fmt.Errorf("go:linkname declarations disagree with their targets:\n  %s", strings.Join(problems, "\n  "))
  }
  return nil
}

// linknameSignatureProblems reports every mismatched bodyless linkname
// declaration of the package rooted at dir.
func linknameSignatureProblems(dir string, load bridgeLoader) ([]string, error) {
  loaded, err := load(dir)
  if err != nil {
    return nil, fmt.Errorf("load %s: %w", dir, err)
  }
  all := map[string]*types.Package{}
  var loadErrors []error
  packages.Visit(loaded, nil, func(pkg *packages.Package) {
    if pkg.Types != nil {
      all[pkg.PkgPath] = pkg.Types
    }
    for _, e := range pkg.Errors {
      loadErrors = append(loadErrors, e)
    }
  })
  if err := errors.Join(loadErrors...); err != nil {
    return nil, fmt.Errorf("load %s: %w", dir, err)
  }
  var problems []string
  for _, pkg := range loaded {
    for _, file := range pkg.Syntax {
      links := map[string]string{}
      for _, group := range file.Comments {
        for _, comment := range group.List {
          if fields := strings.Fields(comment.Text); len(fields) == 3 && fields[0] == "//go:linkname" {
            links[fields[1]] = fields[2]
          }
        }
      }
      for _, decl := range file.Decls {
        fn, ok := decl.(*ast.FuncDecl)
        if !ok || fn.Body != nil || fn.Recv != nil {
          continue
        }
        target, linked := links[fn.Name.Name]
        if !linked {
          continue
        }
        position := pkg.Fset.Position(fn.Pos())
        local := pkg.TypesInfo.Defs[fn.Name].Type().(*types.Signature)
        receiver := ""
        if fn.Doc != nil {
          for _, comment := range fn.Doc.List {
            if rest, ok := strings.CutPrefix(comment.Text, "// ttsc:receiver "); ok {
              receiver = strings.TrimSpace(rest)
            }
          }
        }
        want, err := linknameTargetSignature(all, target, receiver)
        if err != nil {
          problems = append(problems, fmt.Sprintf("%s: %s -> %s: %v", position, fn.Name.Name, target, err))
          continue
        }
        if mismatch := compareLinkedSignatures(local, want); mismatch != "" {
          problems = append(problems, fmt.Sprintf("%s: %s -> %s: %s", position, fn.Name.Name, target, mismatch))
        }
      }
    }
  }
  return problems, nil
}

// linknameTargetSignature resolves "path.name" or "path.(*T).name" against the
// loaded dependency graph. A method's receiver becomes the first parameter.
func linknameTargetSignature(all map[string]*types.Package, target, fieldPath string) (*types.Signature, error) {
  slash := strings.LastIndexByte(target, '/')
  dot := strings.IndexByte(target[slash+1:], '.')
  if dot < 0 {
    return nil, errors.New("malformed target")
  }
  path, rest := target[:slash+1+dot], target[slash+1+dot+1:]
  pkg := all[path]
  if pkg == nil {
    return nil, fmt.Errorf("package %s is not compiled into the bridge", path)
  }
  if !strings.HasPrefix(rest, "(") {
    if fieldPath != "" {
      return nil, errors.New("receiver path requires a method")
    }
    fn, ok := pkg.Scope().Lookup(rest).(*types.Func)
    if !ok {
      return nil, fmt.Errorf("no function %s", rest)
    }
    return fn.Signature(), nil
  }
  closing := strings.IndexByte(rest, ')')
  if closing < 0 || closing+2 > len(rest) {
    return nil, errors.New("malformed method target")
  }
  receiver, name := strings.TrimPrefix(rest[1:closing], "*"), rest[closing+2:]
  typeName, ok := pkg.Scope().Lookup(receiver).(*types.TypeName)
  if !ok {
    return nil, fmt.Errorf("no type %s", receiver)
  }
  object, _, _ := types.LookupFieldOrMethod(types.NewPointer(typeName.Type()), true, pkg, name)
  method, ok := object.(*types.Func)
  if !ok {
    return nil, fmt.Errorf("no method %s", name)
  }
  signature := method.Signature()
  recv := signature.Recv()
  if fieldPath != "" {
    // Go cannot name a private receiver outside its package. Only erase its
    // pointer after proving the bridge's field path against this compiler.
    if typeName.Exported() || !strings.HasPrefix(rest, "(*") ||
      !types.Identical(recv.Type(), types.NewPointer(typeName.Type())) {
      return nil, errors.New("receiver path requires a private pointer receiver")
    }
    if err := checkReceiverPath(pkg, fieldPath, recv.Type()); err != nil {
      return nil, err
    }
    recv = types.NewParam(recv.Pos(), pkg, recv.Name(), types.Typ[types.UnsafePointer])
  }
  params := []*types.Var{recv}
  for i := range signature.Params().Len() {
    params = append(params, signature.Params().At(i))
  }
  return types.NewSignatureType(nil, nil, nil, types.NewTuple(params...), signature.Results(), signature.Variadic()), nil
}

// compareLinkedSignatures describes the first difference between the local
// declaration and its target, or returns "" when they are identical.
func compareLinkedSignatures(local, want *types.Signature) string {
  if local.Params().Len() != want.Params().Len() {
    return fmt.Sprintf("%d parameters, target has %d (%s)", local.Params().Len(), want.Params().Len(), want)
  }
  if local.Results().Len() != want.Results().Len() {
    return fmt.Sprintf("%d results, target has %d (%s)", local.Results().Len(), want.Results().Len(), want)
  }
  for i := range local.Params().Len() {
    if !types.Identical(local.Params().At(i).Type(), want.Params().At(i).Type()) {
      return fmt.Sprintf("parameter %d is %s, target has %s", i, local.Params().At(i).Type(), want.Params().At(i).Type())
    }
  }
  for i := range local.Results().Len() {
    if !types.Identical(local.Results().At(i).Type(), want.Results().At(i).Type()) {
      return fmt.Sprintf("result %d is %s, target has %s", i, local.Results().At(i).Type(), want.Results().At(i).Type())
    }
  }
  if local.Variadic() != want.Variadic() {
    return "variadic parameter differs from the target"
  }
  return ""
}

// checkReceiverPath follows direct fields from an exported compiler type.
// A leading & takes the address of an embedded value. Pointer fields already
// carry their address, so a change in indirection must fail the audit.
func checkReceiverPath(pkg *types.Package, path string, receiver types.Type) error {
  name, address := strings.CutPrefix(path, "&")
  parts := strings.Split(name, ".")
  root, ok := pkg.Scope().Lookup(parts[0]).(*types.TypeName)
  if !ok || !root.Exported() || len(parts) < 2 {
    return fmt.Errorf("invalid receiver path %s", path)
  }
  current := root.Type()
  for _, part := range parts[1:] {
    field, index, _ := types.LookupFieldOrMethod(current, false, pkg, part)
    member, ok := field.(*types.Var)
    if !ok || !member.IsField() || len(index) != 1 {
      return fmt.Errorf("missing direct field %s in %s", part, path)
    }
    current = member.Type()
  }
  if address {
    current = types.NewPointer(current)
  }
  if !types.Identical(current, receiver) {
    return fmt.Errorf("receiver path %s gives %s, target has %s", path, current, receiver)
  }
  return nil
}
