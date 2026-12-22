package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// noDuplicateCase: duplicated `case` labels in a single switch.
// https://eslint.org/docs/latest/rules/no-duplicate-case
type noDuplicateCase struct{}

func (noDuplicateCase) Name() string           { return "no-duplicate-case" }
func (noDuplicateCase) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSwitchStatement} }
func (noDuplicateCase) Check(ctx *Context, node *shimast.Node) {
  sw := node.AsSwitchStatement()
  if sw == nil || sw.CaseBlock == nil {
    return
  }
  block := sw.CaseBlock.AsCaseBlock()
  if block == nil || block.Clauses == nil {
    return
  }
  seen := make(map[string]bool, len(block.Clauses.Nodes))
  for _, clause := range block.Clauses.Nodes {
    if clause == nil || clause.Kind != shimast.KindCaseClause {
      continue
    }
    caseClause := clause.AsCaseClause()
    if caseClause == nil || caseClause.Expression == nil {
      continue
    }
    key := nodeText(ctx.File, caseClause.Expression)
    if key == "" {
      continue
    }
    if seen[key] {
      ctx.Report(clause, "Duplicate case label.")
      continue
    }
    seen[key] = true
  }
}

// noDupeKeys: duplicated property names in a single object literal.
// https://eslint.org/docs/latest/rules/no-dupe-keys
type noDupeKeys struct{}

func (noDupeKeys) Name() string           { return "no-dupe-keys" }
func (noDupeKeys) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindObjectLiteralExpression} }
func (noDupeKeys) Check(ctx *Context, node *shimast.Node) {
  obj := node.AsObjectLiteralExpression()
  // An assignment pattern may read one property twice.
  if obj == nil || obj.Properties == nil || isDestructuringAssignmentTarget(node) {
    return
  }
  // A getter and a setter share a key. Every other pair, such as a getter
  // beside a value, replaces the earlier property.
  const get, set, value = 1, 2, 3
  seen := make(map[string]int, len(obj.Properties.Nodes))
  for _, prop := range obj.Properties.Nodes {
    if prop == nil || prop.Kind == shimast.KindSpreadAssignment {
      continue
    }
    key, known := staticPropertyName(prop.Name())
    if !known {
      continue
    }
    if key == "__proto__" && prop.Kind == shimast.KindPropertyAssignment && prop.Name().Kind != shimast.KindComputedPropertyName {
      continue // Sets the prototype and creates no property.
    }
    kind := value
    switch prop.Kind {
    case shimast.KindGetAccessor:
      kind = get
    case shimast.KindSetAccessor:
      kind = set
    }
    if seen[key]&kind != 0 {
      ctx.Report(prop, "Duplicate key '"+key+"'.")
    }
    seen[key] |= kind
  }
}

// noDupeArgs: duplicated parameter names in a single function head.
// https://eslint.org/docs/latest/rules/no-dupe-args
type noDupeArgs struct{}

func (noDupeArgs) Name() string { return "no-dupe-args" }
func (noDupeArgs) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
    shimast.KindArrowFunction,
    shimast.KindMethodDeclaration,
    shimast.KindConstructor,
    shimast.KindGetAccessor,
    shimast.KindSetAccessor,
  }
}
func (noDupeArgs) Check(ctx *Context, node *shimast.Node) {
  params := node.Parameters()
  seen := make(map[string]bool, len(params))
  for _, param := range params {
    paramDecl := param.AsParameterDeclaration()
    if paramDecl == nil {
      continue
    }
    name := identifierText(paramDecl.Name())
    if name == "" {
      continue
    }
    if seen[name] {
      ctx.Report(param, "Duplicate parameter name '"+name+"'.")
      continue
    }
    seen[name] = true
  }
}

func init() {
  Register(noDuplicateCase{})
  Register(noDupeKeys{})
  Register(noDupeArgs{})
}
