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
  "path/filepath"
  "regexp"
  "slices"
  "strconv"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// typeOrValueSpecifier is a specifier as the options give it. One that says
// nothing useful, such as a package without its name, matches nothing.
type typeOrValueSpecifier struct {
  From    string           `json:"from"`
  Names   specifierNames   `json:"name"`
  Path    string           `json:"path"`
  Package specifierPattern `json:"package"`
  // anywhere marks a specifier that is a name alone.
  anywhere bool
}

// specifierNames are the names that a specifier gives as one string or as a list.
type specifierNames []specifierPattern

// specifierPattern is a name, or a regular expression that a name has to match.
// An empty name matches nothing, and an invalid expression is a name.
type specifierPattern struct {
  text       string
  expression *regexp.Regexp
}

func (p specifierPattern) matches(name string) bool {
  if p.expression != nil {
    return p.expression.MatchString(name)
  }
  return p.text != "" && p.text == name
}

func (p *specifierPattern) UnmarshalJSON(data []byte) error {
  if err := json.Unmarshal(data, &p.text); err != nil {
    return err
  }
  literal := specifierPatternLiteral.FindStringSubmatch(p.text)
  if literal == nil {
    return nil
  }
  source, flags := literal[1], literal[2]
  for i, flag := range flags {
    if strings.ContainsRune(flags[:i], flag) || flag == 'v' && strings.Contains(flags, "u") {
      return nil
    }
    switch flag {
    case 'i', 'm', 's':
      source = "(?" + string(flag) + ")" + source
    case 'y':
      source = `\A(?:` + source + ")"
    }
  }
  if expression, err := regexp.Compile(source); err == nil {
    p.expression = expression
  }
  return nil
}

var specifierPatternLiteral = regexp.MustCompile(`^/(.+)/([dgimsuvy]*)$`)

func (n *specifierNames) UnmarshalJSON(data []byte) error {
  var name specifierPattern
  if name.UnmarshalJSON(data) == nil {
    *n = specifierNames{name}
    return nil
  }
  return json.Unmarshal(data, (*[]specifierPattern)(n))
}

func (s *typeOrValueSpecifier) UnmarshalJSON(data []byte) error {
  var name specifierPattern
  if name.UnmarshalJSON(data) == nil {
    s.Names, s.anywhere = specifierNames{name}, true
    return nil
  }
  type members typeOrValueSpecifier
  if err := json.Unmarshal(data, (*members)(s)); err != nil {
    return err
  }
  if s.Names == nil {
    return errors.New(`a type or value specifier has a "name"`)
  }
  return nil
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
// library. The file of a type is that of the name it goes by. A type that could
// not be resolved meets nothing.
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
  if place == nil || specifier.From == "file" {
    place = name
  }
  if !(name != nil && specifier.names(shimast.SymbolNameOf(name)) || intrinsic != "" && specifier.names(intrinsic)) {
    return false
  }
  return specifier.anywhere || symbolMatchesSource(ctx, place, specifier)
}

// valueMatchesSomeSpecifier reports whether the text of callee, a name without
// an object before it, meets one of specifiers. The package is that of its type.
//
// A file or a library is that of the declaration. Upstream compares the name
// alone there, although its documentation asks for the place as well. A
// specifier of a file also names the member that callee reads, and the
// declaration behind an import of another name.
func valueMatchesSomeSpecifier(ctx *Context, callee *shimast.Node, t *shimchecker.Type, specifiers []typeOrValueSpecifier) bool {
  name := identifierText(callee)
  return slices.ContainsFunc(specifiers, func(specifier typeOrValueSpecifier) bool {
    if specifier.From == "file" && !specifier.anywhere {
      symbol := calledSymbol(ctx, callee)
      return symbol != nil && (specifier.names(name) || specifier.names(shimast.SymbolNameOf(symbol))) &&
        symbolMatchesSource(ctx, symbol, specifier)
    }
    if name == "" || !specifier.names(name) {
      return false
    }
    if specifier.anywhere {
      return true
    }
    if specifier.From == "package" {
      place := t.Symbol()
      if place == nil {
        place = t.Alias().Symbol()
      }
      return symbolMatchesSource(ctx, place, specifier)
    }
    symbol := calledSymbol(ctx, callee)
    return symbol != nil && symbolMatchesSource(ctx, symbol, specifier)
  })
}

// calledSymbol returns the declaration that callee names, behind its imports, or
// nil. callee is a name, or a member with a key that its text tells.
func calledSymbol(ctx *Context, callee *shimast.Node) *shimast.Symbol {
  var symbol *shimast.Symbol
  switch callee.Kind {
  case shimast.KindIdentifier:
    symbol = ctx.Checker.GetSymbolAtLocation(callee)
  case shimast.KindPropertyAccessExpression:
    symbol = ctx.Checker.GetSymbolAtLocation(callee.Name())
  case shimast.KindElementAccessExpression:
    if member, _ := referenceMemberParts(callee); member.staticKey != nil {
      symbol = ctx.Checker.GetPropertyOfType(ctx.Checker.GetTypeAtLocation(member.object), *member.staticKey)
    }
  }
  if symbol != nil && shimast.SymbolFlagsOf(symbol)&shimast.SymbolFlagsAlias != 0 {
    symbol = ctx.Checker.GetAliasedSymbol(symbol)
  }
  return symbol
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
    return len(declarations) != 0 && !ctx.Checker.IsLibSymbolForHoverVerbosity(symbol) &&
      slices.ContainsFunc(declarations, func(declaration *shimast.Node) bool {
        return declaredInFile(ctx, shimast.GetSourceFileOfNode(declaration), specifier.Path)
      })
  case "package":
    if specifier.Package.text == "" {
      return false
    }
    return slices.ContainsFunc(declarations, func(declaration *shimast.Node) bool {
      return declaredInModule(declaration, specifier.Package) ||
        packageMatches(ctx.packageOf(shimast.GetSourceFileOfNode(declaration)), specifier.Package)
    }) || symbol != nil && exportedFromModule(ctx, symbol, specifier.Package)
  }
  return false
}

// declaredInFile reports whether file is the one at path. Without a path, it is
// any below the current directory, also one of an installed package.
func declaredInFile(ctx *Context, file *shimast.SourceFile, path string) bool {
  name, isCaseSensitive := string(file.FileName()), ctx.modules.isCaseSensitive()
  if path != "" {
    return declarationPathMatches(ctx.CurrentDirectory, name, path, isCaseSensitive)
  }
  return ctx.CurrentDirectory == "" || pathidentity.Inside(ctx.CurrentDirectory, name, isCaseSensitive)
}

func declarationPathMatches(currentDirectory, declarationFile, configuredPath string, isCaseSensitive bool) bool {
  configuredPath = filepath.FromSlash(configuredPath)
  if !filepath.IsAbs(configuredPath) {
    configuredPath = filepath.Join(currentDirectory, configuredPath)
  }
  policy := shimtspath.CaseInsensitive
  if isCaseSensitive {
    policy = shimtspath.CaseSensitive
  }
  return pathidentity.CompilerKey(declarationFile, policy) == pathidentity.CompilerKey(configuredPath, policy)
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
