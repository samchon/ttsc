// The specifiers of types and values that the options of several rules take, and
// how a type or a symbol meets one.
//
// A specifier names a declaration, and may say where it is: in a file of the
// project, in a library of TypeScript or in a package.
// https://typescript-eslint.io/packages/type-utils/type-or-value-specifier
package linthost

import (
  "encoding/json"
  "errors"
  "fmt"
  "path/filepath"
  "runtime"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type typeOrValueSpecifier struct {
  From        string
  Names       []string
  Path        string
  PackageName string
  Universal   bool
}

func (s *typeOrValueSpecifier) UnmarshalJSON(data []byte) error {
  var name string
  if json.Unmarshal(data, &name) == nil && name != "" {
    s.Names = []string{name}
    s.Universal = true
    return nil
  }

  var raw struct {
    From    string          `json:"from"`
    Name    json.RawMessage `json:"name"`
    Path    string          `json:"path"`
    Package string          `json:"package"`
  }
  if err := json.Unmarshal(data, &raw); err != nil {
    return err
  }
  if json.Unmarshal(raw.Name, &name) == nil {
    s.Names = []string{name}
  } else if json.Unmarshal(raw.Name, &s.Names) != nil {
    return errors.New(`the "name" of a type or value specifier must be a string or an array of strings`)
  }
  if raw.From != "file" && raw.From != "lib" && raw.From != "package" {
    return errors.New(`the "from" of a type or value specifier must be "file", "lib" or "package"`)
  }
  s.From = raw.From
  s.Path = raw.Path
  s.PackageName = raw.Package
  return nil
}

func specifierListOption(out *[]typeOrValueSpecifier) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    var specifiers []typeOrValueSpecifier
    if err := json.Unmarshal(raw, &specifiers); err != nil {
      return fmt.Errorf("a list of type or value specifiers: %w", err)
    }
    if specifiers == nil {
      return errors.New("a list of type or value specifiers")
    }
    *out = specifiers
    return nil
  }
}

func typeMatchesSomeSpecifier(
  ctx *Context,
  t *shimchecker.Type,
  specifiers []typeOrValueSpecifier,
) bool {
  for _, specifier := range specifiers {
    if typeMatchesSpecifier(ctx, t, specifier) {
      return true
    }
  }
  return false
}

func typeMatchesSpecifier(
  ctx *Context,
  t *shimchecker.Type,
  specifier typeOrValueSpecifier,
) bool {
  if t.Flags()&shimchecker.TypeFlagsUnion != 0 {
    for _, part := range t.Types() {
      if !typeMatchesSpecifier(ctx, part, specifier) {
        return false
      }
    }
    return true
  }

  // A type that the compiler has built in, such as `string`, has a name and no
  // declaration. It counts as one of the library.
  if t.Flags()&shimchecker.TypeFlagsIntrinsic != 0 {
    return (specifier.Universal || specifier.From == "lib") &&
      specifierNameMatches(specifier.Names, t.AsIntrinsicType().IntrinsicName())
  }

  symbol := shimchecker.Type_getTypeNameSymbol(t)
  if symbol == nil {
    symbol = t.Symbol()
  }
  if specifierMatchesSymbol(ctx, specifier, "", symbol) {
    return true
  }
  if t.Flags()&shimchecker.TypeFlagsIntersection != 0 {
    for _, part := range t.Types() {
      if typeMatchesSpecifier(ctx, part, specifier) {
        return true
      }
    }
  }
  return false
}

func specifierMatchesSymbol(
  ctx *Context,
  specifier typeOrValueSpecifier,
  staticName string,
  symbol *shimast.Symbol,
) bool {
  symbolName := ""
  if symbol != nil {
    symbolName = shimast.SymbolNameOf(symbol)
  }
  if !specifierNameMatches(specifier.Names, staticName, symbolName) {
    return false
  }
  if specifier.Universal {
    return true
  }
  switch specifier.From {
  case "file":
    return symbolDeclaredInFile(ctx, symbol, specifier.Path)
  case "lib":
    return symbol != nil && ctx.Checker.IsLibSymbolForHoverVerbosity(symbol)
  default:
    return symbolDeclaredInPackage(symbol, specifier.PackageName)
  }
}

func specifierNameMatches(names []string, candidates ...string) bool {
  for _, name := range names {
    for _, candidate := range candidates {
      if name != "" && name == candidate {
        return true
      }
    }
  }
  return false
}

func symbolDeclaredInFile(ctx *Context, symbol *shimast.Symbol, configuredPath string) bool {
  if symbol == nil || ctx.Checker.IsLibSymbolForHoverVerbosity(symbol) {
    return false
  }
  for _, declaration := range shimast.SymbolDeclarationsOf(symbol) {
    file := string(shimast.GetSourceFileOfNode(declaration).FileName())
    if configuredPath == "" && pathIsWithin(ctx.CurrentDirectory, file) ||
      configuredPath != "" && declarationPathMatches(ctx.CurrentDirectory, file, configuredPath) {
      return true
    }
  }
  return false
}

func declarationPathMatches(currentDirectory, declarationFile, configuredPath string) bool {
  configuredPath = filepath.Clean(filepath.FromSlash(configuredPath))
  if !filepath.IsAbs(configuredPath) {
    configuredPath = filepath.Join(currentDirectory, configuredPath)
  }
  return canonicalSpecifierPath(declarationFile) == canonicalSpecifierPath(configuredPath)
}

func pathIsWithin(currentDirectory, declarationFile string) bool {
  root := canonicalSpecifierPath(currentDirectory)
  declaration := canonicalSpecifierPath(declarationFile)
  relative, err := filepath.Rel(root, declaration)
  // A file of another volume has no relative path.
  return err == nil && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator))
}

func canonicalSpecifierPath(path string) string {
  path = filepath.Clean(path)
  if runtime.GOOS == "windows" {
    return strings.ToLower(path)
  }
  return path
}

func symbolDeclaredInPackage(symbol *shimast.Symbol, packageName string) bool {
  if symbol == nil || packageName == "" {
    return false
  }
  packagePath := "/node_modules/" + strings.Trim(packageName, "/") + "/"
  typesName := strings.TrimPrefix(packageName, "@")
  typesName = strings.Replace(typesName, "/", "__", 1)
  typesPath := "/node_modules/@types/" + typesName + "/"
  for _, declaration := range shimast.SymbolDeclarationsOf(symbol) {
    for parent := declaration; parent != nil; parent = parent.Parent {
      if parent.Kind == shimast.KindModuleDeclaration {
        if name := parent.Name(); name != nil && stringLiteralText(name) == packageName {
          return true
        }
      }
      if parent.Kind == shimast.KindSourceFile {
        fileName := "/" + strings.TrimLeft(filepath.ToSlash(string(parent.AsSourceFile().FileName())), "/")
        if strings.Contains(fileName, packagePath) || strings.Contains(fileName, typesPath) {
          return true
        }
        break
      }
    }
  }
  return false
}
