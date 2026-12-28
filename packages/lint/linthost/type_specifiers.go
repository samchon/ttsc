// The specifiers of types and values that the options of several rules take, and
// how a type or a called value meets one.
//
// A specifier names a declaration, and may say where it is: in a file of the
// project, in a library of TypeScript or in a package. A name between slashes,
// such as `"/^Safe/i"`, is a regular expression.
// https://typescript-eslint.io/packages/type-utils/type-or-value-specifier
package linthost

import (
  "encoding/json"
  "errors"
  "fmt"
  "path/filepath"
  "regexp"
  "slices"
  "strconv"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type typeOrValueSpecifier struct {
  // From is empty for a specifier that is a name alone.
  From    string
  Names   []specifierPattern
  Path    *string
  Package *specifierPattern
}

// specifierPattern is a name, or a regular expression that a name has to match.
type specifierPattern struct {
  text       string
  expression *regexp.Regexp
}

func (p specifierPattern) matches(name string) bool {
  if p.expression != nil {
    return p.expression.MatchString(name)
  }
  return p.text == name
}

func (p *specifierPattern) UnmarshalJSON(data []byte) error {
  if err := textOption(&p.text)(data); err != nil {
    return err
  }
  literal := specifierPatternLiteral.FindStringSubmatch(p.text)
  if literal == nil {
    return nil
  }
  source, flags := literal[1], literal[2]
  for i, flag := range flags {
    if strings.ContainsRune(flags[:i], flag) || flag == 'v' && strings.Contains(flags, "u") {
      return fmt.Errorf("a name or a valid regular expression: the flags of %q exclude each other", p.text)
    }
    switch flag {
    case 'i', 'm', 's':
      source = "(?" + string(flag) + ")" + source
    case 'y':
      source = `\A(?:` + source + ")"
    }
  }
  expression, err := regexp.Compile(source)
  if err != nil {
    return fmt.Errorf("a name or a valid Go regular expression (RE2): %q: %w", p.text, err)
  }
  p.expression = expression
  return nil
}

var specifierPatternLiteral = regexp.MustCompile(`^/(.+)/([dgimsuvy]*)$`)

func (s *typeOrValueSpecifier) UnmarshalJSON(data []byte) error {
  if data[0] == '"' {
    s.Names = make([]specifierPattern, 1)
    return s.Names[0].UnmarshalJSON(data)
  }
  if err := readRuleObject(data, map[string]func(json.RawMessage) error{
    "from": textOption(&s.From),
    "name": func(raw json.RawMessage) error {
      if raw[0] == '"' {
        s.Names = make([]specifierPattern, 1)
        return s.Names[0].UnmarshalJSON(raw)
      }
      if err := json.Unmarshal(raw, &s.Names); err != nil {
        return fmt.Errorf("a string or a list of strings: %w", err)
      }
      return nil
    },
    "path": func(raw json.RawMessage) error {
      s.Path = new(string)
      return textOption(s.Path)(raw)
    },
    "package": func(raw json.RawMessage) error {
      s.Package = &specifierPattern{}
      return s.Package.UnmarshalJSON(raw)
    },
  }); err != nil {
    return fmt.Errorf("a type or value specifier: %w", err)
  }
  if s.From != "file" && s.From != "lib" && s.From != "package" {
    return errors.New(`the "from" of a type or value specifier must be "file", "lib" or "package"`)
  }
  if len(s.Names) == 0 {
    return errors.New(`the "name" of a type or value specifier must be a string or a list of strings`)
  }
  for i, name := range s.Names {
    if slices.ContainsFunc(s.Names[:i], func(earlier specifierPattern) bool { return earlier.text == name.text }) {
      return fmt.Errorf(`the "name" of a type or value specifier repeats %q`, name.text)
    }
  }
  if s.Path != nil && s.From != "file" {
    return errors.New(`only a type or value specifier with "from": "file" takes a "path"`)
  }
  if (s.Package != nil) != (s.From == "package") {
    return errors.New(`a type or value specifier has a "package" with "from": "package", and only then`)
  }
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

func typeMatchesSomeSpecifier(ctx *Context, t *shimchecker.Type, specifiers []typeOrValueSpecifier) bool {
  return slices.ContainsFunc(specifiers, func(specifier typeOrValueSpecifier) bool {
    return typeMatchesSpecifier(ctx, t, specifier)
  })
}

func typeMatchesSpecifier(ctx *Context, t *shimchecker.Type, specifier typeOrValueSpecifier) bool {
  part := func(part *shimchecker.Type) bool { return typeMatchesSpecifier(ctx, part, specifier) }
  if t.Flags()&shimchecker.TypeFlagsUnion != 0 {
    return !slices.ContainsFunc(t.Types(), func(member *shimchecker.Type) bool { return !part(member) })
  }
  return wholeTypeMatchesSpecifier(ctx, t, specifier) ||
    t.Flags()&shimchecker.TypeFlagsIntersection != 0 && slices.ContainsFunc(t.Types(), part)
}

// wholeTypeMatchesSpecifier compares the name and the place of t itself. A type
// goes by the name of its alias, and a type that the compiler has built in, such
// as `string`, by its own. The latter has no declaration and counts as one of the
// library. A type that could not be resolved meets nothing.
func wholeTypeMatchesSpecifier(ctx *Context, t *shimchecker.Type, specifier typeOrValueSpecifier) bool {
  alias, symbol, intrinsic := t.Alias().Symbol(), t.Symbol(), ""
  switch flags := t.Flags(); {
  case flags&shimchecker.TypeFlagsIntrinsic != 0:
    intrinsic = t.AsIntrinsicType().IntrinsicName()
  case flags&shimchecker.TypeFlagsBooleanLiteral != 0:
    intrinsic = strconv.FormatBool(t.AsLiteralType().Value().(bool))
  }
  if t.Flags()&shimchecker.TypeFlagsAny != 0 && (alias != nil || intrinsic == "error") {
    return false
  }
  name, place := alias, symbol
  if name == nil {
    name = symbol
  }
  if place == nil {
    place = alias
  }
  if !(name != nil && specifier.names(shimast.SymbolNameOf(name)) || intrinsic != "" && specifier.names(intrinsic)) {
    return false
  }
  return specifier.From == "" || symbolMatchesSource(ctx, place, specifier)
}

// valueMatchesSomeSpecifier reports whether the text of callee, a name without
// an object before it, meets one of specifiers. The package is that of its type.
//
// A file or a library is that of the declaration. Upstream compares the name
// alone there, although its documentation asks for the place as well.
func valueMatchesSomeSpecifier(ctx *Context, callee *shimast.Node, t *shimchecker.Type, specifiers []typeOrValueSpecifier) bool {
  if callee.Kind != shimast.KindIdentifier {
    return false
  }
  name := identifierText(callee)
  return slices.ContainsFunc(specifiers, func(specifier typeOrValueSpecifier) bool {
    if !specifier.names(name) {
      return false
    }
    if specifier.From == "" {
      return true
    }
    if specifier.From == "package" {
      place := t.Symbol()
      if place == nil {
        place = t.Alias().Symbol()
      }
      return symbolMatchesSource(ctx, place, specifier)
    }
    symbol := ctx.Checker.GetSymbolAtLocation(callee)
    if symbol != nil && shimast.SymbolFlagsOf(symbol)&shimast.SymbolFlagsAlias != 0 {
      symbol = ctx.Checker.GetAliasedSymbol(symbol)
    }
    return symbol != nil && symbolMatchesSource(ctx, symbol, specifier)
  })
}

func (s typeOrValueSpecifier) names(name string) bool {
  return slices.ContainsFunc(s.Names, func(pattern specifierPattern) bool { return pattern.matches(name) })
}

// symbolMatchesSource reports whether symbol, which can be nil, is declared where
// specifier says.
func symbolMatchesSource(ctx *Context, symbol *shimast.Symbol, specifier typeOrValueSpecifier) bool {
  var declarations []*shimast.Node
  if symbol != nil {
    declarations = shimast.SymbolDeclarationsOf(symbol)
  }
  switch specifier.From {
  case "lib":
    return len(declarations) == 0 || ctx.Checker.IsLibSymbolForHoverVerbosity(symbol)
  case "file":
    return slices.ContainsFunc(declarations, func(declaration *shimast.Node) bool {
      return declaredInFile(ctx, shimast.GetSourceFileOfNode(declaration), specifier.Path)
    })
  }
  return slices.ContainsFunc(declarations, func(declaration *shimast.Node) bool {
    return declaredInModule(declaration, *specifier.Package) ||
      packageMatches(ctx.packageOf(shimast.GetSourceFileOfNode(declaration)), *specifier.Package)
  }) || symbol != nil && exportedFromModule(ctx, symbol, *specifier.Package)
}

// declaredInFile reports whether file is the one at path. Without a path, it is
// any below the current directory that belongs neither to a package nor to a
// library.
func declaredInFile(ctx *Context, file *shimast.SourceFile, path *string) bool {
  name := string(file.FileName())
  if path != nil {
    return declarationPathMatches(ctx.CurrentDirectory, name, *path, ctx.modules.isCaseSensitive())
  }
  return pathIsWithin(ctx.CurrentDirectory, name, ctx.modules.isCaseSensitive()) && !ctx.modules.isLibrary(file) && !ctx.packageOf(file).External
}

func declarationPathMatches(currentDirectory, declarationFile, configuredPath string, isCaseSensitive bool) bool {
  configuredPath = filepath.Clean(filepath.FromSlash(configuredPath))
  if !filepath.IsAbs(configuredPath) {
    configuredPath = filepath.Join(currentDirectory, configuredPath)
  }
  return canonicalSpecifierPath(declarationFile, isCaseSensitive) == canonicalSpecifierPath(configuredPath, isCaseSensitive)
}

func pathIsWithin(currentDirectory, declarationFile string, isCaseSensitive bool) bool {
  root := canonicalSpecifierPath(currentDirectory, isCaseSensitive)
  declaration := canonicalSpecifierPath(declarationFile, isCaseSensitive)
  relative, err := filepath.Rel(root, declaration)
  // A file of another volume has no relative path.
  return err == nil && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator))
}

func canonicalSpecifierPath(path string, isCaseSensitive bool) string {
  path = filepath.Clean(path)
  if isCaseSensitive {
    return path
  }
  return strings.ToLower(path)
}

// declaredInModule reports whether declaration stands in a `declare module` block
// whose name meets pattern.
func declaredInModule(declaration *shimast.Node, pattern specifierPattern) bool {
  for parent := declaration; parent != nil; parent = parent.Parent {
    if parent.Kind == shimast.KindModuleDeclaration && parent.Name().Kind == shimast.KindStringLiteral {
      return pattern.matches(stringLiteralText(parent.Name()))
    }
  }
  return false
}

// packageMatches compares the package of a file with a name or an expression. A
// name can go on into the package, as `semver/classes` does, and the package of a
// declaration file from DefinitelyTyped has the name of the one it describes too.
func packageMatches(answer packageAnswer, pattern specifierPattern) bool {
  if answer.ID == "" {
    return false
  }
  if pattern.expression != nil {
    parts := strings.SplitN(answer.ID, "/", 3)
    name := parts[0]
    if strings.HasPrefix(name, "@") {
      name += "/" + parts[1]
    }
    typed, types := strings.CutPrefix(name, "@types/")
    if at := strings.LastIndex(typed, "__"); at > 0 {
      typed = "@" + typed[:at] + "/" + typed[at+len("__"):]
    }
    return pattern.matches(name) || types && pattern.matches(typed)
  }
  within := func(id, name string) bool { return id == name || strings.HasPrefix(id, name+"/") }
  typesName := pattern.text
  if scope, rest, ok := strings.Cut(typesName, "/"); ok && strings.HasPrefix(scope, "@") {
    typesName = scope[1:] + "__" + rest
  }
  return within(answer.ID, pattern.text) || within(strings.TrimPrefix(answer.ID, "@types/"), typesName)
}

type moduleExportsKey struct{ module string }

// exportedFromModule reports whether a `declare module` block of that name
// exports symbol, which can be declared elsewhere.
func exportedFromModule(ctx *Context, symbol *shimast.Symbol, pattern specifierPattern) bool {
  if pattern.expression != nil {
    return false
  }
  key := moduleExportsKey{pattern.text}
  exports, known := ctx.fileValue(key)
  if !known {
    found := map[*shimast.Symbol]struct{}{}
    if module := ctx.Checker.ResolveName(`"`+pattern.text+`"`, nil, shimast.SymbolFlagsValueModule, false /*excludeGlobals*/); module != nil {
      for _, exported := range ctx.Checker.GetExportsOfModule(module) {
        if shimast.SymbolFlagsOf(exported)&shimast.SymbolFlagsAlias != 0 {
          exported = ctx.Checker.GetAliasedSymbol(exported)
        }
        found[exported] = struct{}{}
      }
    }
    exports = found
    ctx.setFileValue(key, exports)
  }
  _, ok := exports.(map[*shimast.Symbol]struct{})[symbol]
  return ok
}
