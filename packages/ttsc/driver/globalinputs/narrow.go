package globalinputs

import (
  "slices"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/checker"
)

// Narrow replaces the import closure of each global provider with the files
// its global declarations name. A declaration whose type is inferred, uses
// typeof, or cannot be resolved keeps that provider's import closure
// (samchon/ttsc#2167). files maps envelope keys to the bound source files.
// checker resolves aliases. The result is sorted and contains each provider.
func Narrow(providers []string, edges map[string][]string, files map[string]*ast.SourceFile, checker *checker.Checker) []string {
  if len(providers) == 0 {
    return providers
  }
  seen := map[string]bool{}
  out := make([]string, 0, len(providers))
  add := func(key string) {
    if key == "" || seen[key] {
      return
    }
    seen[key] = true
    out = append(out, key)
  }
  byFile := map[*ast.SourceFile]string{}
  for key, file := range files {
    byFile[file] = key
  }
  for _, provider := range providers {
    add(provider)
    file := files[provider]
    if file == nil || checker == nil {
      for _, target := range Closure([]string{provider}, edges) {
        add(target)
      }
      continue
    }
    extra, precise := declarationFiles(file, checker)
    if !precise {
      for _, target := range Closure([]string{provider}, edges) {
        add(target)
      }
      continue
    }
    for _, reached := range extra {
      if key, ok := byFile[reached]; ok {
        add(key)
      }
    }
  }
  slices.Sort(out)
  return out
}

func declarationFiles(file *ast.SourceFile, check *checker.Checker) ([]*ast.SourceFile, bool) {
  regions := globalRegions(file)
  if regions == nil {
    return nil, false
  }
  var found []*ast.SourceFile
  precise := true
  var walk func(*ast.Node) bool
  walk = func(node *ast.Node) bool {
    if node == nil || !precise {
      return false
    }
    switch node.Kind {
    case ast.KindInferType, ast.KindTypeQuery, ast.KindImportType:
      precise = false
      return false
    case ast.KindVariableDeclaration, ast.KindPropertyDeclaration, ast.KindPropertySignature:
      if inferred(node) {
        precise = false
        return false
      }
    }
    if symbol := node.Symbol(); symbol != nil && typePosition(node) {
      if ast.SymbolFlagsOf(symbol)&ast.SymbolFlagsAlias != 0 {
        if aliased := check.GetAliasedSymbol(symbol); aliased != nil {
          symbol = aliased
        } else {
          precise = false
          return false
        }
      }
      for _, declaration := range ast.SymbolDeclarationsOf(symbol) {
        owner := ast.GetSourceFileOfNode(declaration)
        if owner == nil || owner == file {
          continue
        }
        name := string(owner.FileName())
        if len(name) >= 11 && name[:11] == "bundled:///" {
          continue
        }
        found = append(found, owner)
      }
    }
    node.ForEachChild(walk)
    return false
  }
  for _, region := range regions {
    walk(region)
  }
  return found, precise
}

// globalRegions returns the nodes whose types contribute globals. A nil slice
// means the contribution could not be isolated.
func globalRegions(file *ast.SourceFile) []*ast.Node {
  if file == nil || file.Statements == nil {
    return nil
  }
  var regions []*ast.Node
  script := file.ExternalModuleIndicator == nil
  for _, statement := range file.Statements.Nodes {
    if statement == nil {
      continue
    }
    if script {
      if statement.Kind == ast.KindImportDeclaration || statement.Kind == ast.KindImportEqualsDeclaration {
        continue
      }
      regions = append(regions, statement)
      continue
    }
    if statement.Kind == ast.KindModuleDeclaration && isGlobalModule(statement) {
      regions = append(regions, statement)
    }
    if statement.Kind == ast.KindNamespaceExportDeclaration {
      // A UMD global publishes the module's exports. Their types are the
      // contribution; the export clauses themselves are not walked as values.
      regions = append(regions, statement)
    }
  }
  if !script {
    for _, statement := range file.Statements.Nodes {
      if statement != nil && statement.Kind == ast.KindExportDeclaration {
        regions = append(regions, statement)
      }
    }
  }
  if len(regions) == 0 {
    return nil
  }
  return regions
}

func isGlobalModule(node *ast.Node) bool {
  name := node.Name()
  return name != nil && name.Kind == ast.KindIdentifier && name.Text() == "global"
}

func inferred(node *ast.Node) bool {
  switch node.Kind {
  case ast.KindVariableDeclaration:
    declaration := node.AsVariableDeclaration()
    return declaration != nil && declaration.Type == nil && declaration.Initializer != nil && !literal(declaration.Initializer)
  case ast.KindPropertyDeclaration:
    declaration := node.AsPropertyDeclaration()
    return declaration != nil && declaration.Type == nil && declaration.Initializer != nil && !literal(declaration.Initializer)
  case ast.KindPropertySignature:
    return false
  default:
    return false
  }
}

func literal(node *ast.Node) bool {
  if node == nil {
    return false
  }
  switch node.Kind {
  case ast.KindNumericLiteral, ast.KindBigIntLiteral, ast.KindStringLiteral, ast.KindNoSubstitutionTemplateLiteral, ast.KindTrueKeyword, ast.KindFalseKeyword, ast.KindNullKeyword:
    return true
  default:
    return false
  }
}

func typePosition(node *ast.Node) bool {
  parent := node.Parent
  if parent == nil {
    return false
  }
  switch parent.Kind {
  case ast.KindTypeReference, ast.KindExpressionWithTypeArguments, ast.KindTypeQuery, ast.KindImportType, ast.KindHeritageClause:
    return true
  default:
    return node.Kind == ast.KindTypeReference || node.Kind == ast.KindExpressionWithTypeArguments
  }
}
