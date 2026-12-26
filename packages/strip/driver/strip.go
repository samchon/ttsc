package strip

import (
  "context"
  "fmt"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

func init() {
  driver.RegisterPlugin(plugin{})
}

// plugin implements driver.ProgramPlugin for @ttsc/strip.
type plugin struct{}

// ApplyProgram strips configured call expressions and debugger statements from
// every source file in the program.
//
// TypeScript-Go's StatementList and ForEachChild APIs supply the traversal.
// Filtering only changes the current parent's list or embedded body; recursion
// belongs to ForEachChild. List filtering does not visit retained subtrees,
// leaving traversal ownership with one recursive path.
//
// Parsed patterns are shared for this program invocation. An evaluated config
// lasts longer: a resident host reuses it until one of its inputs changes.
// Filtering compacts each statement list in its own backing array and clears
// removed tail references, avoiding a replacement allocation per block. The
// remaining work is visiting AST nodes, matching configured calls and, without
// an earlier check, checking the files keepTypes names.
//
// Only configured expression statements and debugger statements are removed.
// Matching recognizes dotted identifiers rather than evaluating expressions;
// argument effects are intentionally deleted with a matched whole statement.
// Embedded bodies become source-located empty statements so required body
// slots remain present, while retained AST nodes keep their identity.
func (plugin) ApplyProgram(prog *driver.Program, ctx driver.PluginContext) error {
  rewriter, err := prepareStrip(ctx)
  if err != nil {
    return err
  }
  // The statements in front of it and the configured patterns decide the
  // rewrite, never a type and never another file, so what a file's output
  // depends on is that file's own text plus strip.config.*, which was reported
  // above as a host input (samchon/ttsc#1263).
  ctx.ReportDependenciesComplete()
  if len(rewriter.calls) == 0 && !rewriter.stripDebugger {
    return nil
  }
  // Traversal is synchronous. Reset the same one-shot check for each file.
  var current *shimast.SourceFile
  var check func()
  if prog.Checker != nil {
    check = func() { prog.Checker.GetDiagnostics(context.Background(), current) }
  }
  for _, current = range prog.SourceFiles() {
    rewriter.check = check
    rewriter.apply(current)
  }
  return nil
}

// CheckProgram is ApplyProgram's analysis outcome without the rewrite. Only
// loading and parsing the strip configuration can fail; the statement filter
// cannot, so the same configuration steps decide the same error, and the
// source ASTs stay untouched for a resident check host (samchon/ttsc#1864).
func (plugin) CheckProgram(_ *driver.Program, ctx driver.PluginContext) error {
  _, err := prepareStrip(ctx)
  return err
}

func prepareStrip(ctx driver.PluginContext) (*stripRewriter, error) {
  config, err := loadStripConfigMap(nativeConfigLoaderEdge(), ctx.Entry.Config, ctx.Cwd, ctx.Tsconfig, ctx)
  if err != nil {
    return nil, err
  }
  return parseStrip(config)
}

// SourceTransform projects strip's statements for the resident source printer.
// The native visitor copies changed ancestors and shares unchanged nodes.
//
// The position being visited decides what a removal leaves, as in ApplyProgram:
// nothing in a statement list, an empty statement in a required body. A node's
// Parent cannot decide it, because an earlier projection's copies have none.
func (plugin) SourceTransform(ctx driver.PluginContext) (func(*shimast.SourceFile) *shimast.SourceFile, error) {
  rewriter, err := prepareStrip(ctx)
  if err != nil {
    return nil, err
  }
  ctx.ReportDependenciesComplete()
  if len(rewriter.calls) == 0 && !rewriter.stripDebugger {
    return nil, nil
  }
  var visitor *shimast.NodeVisitor
  visitor = shimast.NewNodeVisitor(func(node *shimast.Node) *shimast.Node {
    if shouldStripStatement(node, rewriter) {
      return nil
    }
    return visitor.VisitEachChild(node)
  }, shimast.NewNodeFactory(shimast.NodeFactoryHooks{}), shimast.NodeVisitorHooks{
    VisitEmbeddedStatement: func(body *shimast.Statement, v *shimast.NodeVisitor) *shimast.Statement {
      visited := v.VisitEmbeddedStatement(body)
      if visited == nil && body != nil {
        return emptyStatement(body)
      }
      return visited
    },
  })
  return visitor.VisitSourceFile, nil
}

// stripRewriter holds the resolved strip configuration for a single build.
type stripRewriter struct {
  calls         []callPattern
  stripDebugger bool
  // check has the checker infer the types of the file at hand. It is asked
  // before the first removal of a statement that keepTypes finds in need of it.
  check func()
  // The longest named prefix and one segment to distinguish a longer call.
  maxParts int
}

// callPattern represents a parsed call-expression stripping rule such as
// "console.log" (exact) or "assert.*" (wildcard prefix).
type callPattern struct {
  parts    []string
  wildcard bool
}

// parseStrip builds a stripRewriter from the plugin config map. When neither
// "calls" nor "statements" is present the default configuration is applied:
// strip console.log, console.debug, assert.*, and debugger statements.
func parseStrip(config map[string]any) (*stripRewriter, error) {
  _, hasCalls := config["calls"]
  _, hasStatements := config["statements"]
  if !hasCalls && !hasStatements {
    config = map[string]any{
      "calls":      []any{"console.log", "console.debug", "assert.*"},
      "statements": []any{"debugger"},
    }
  }
  calls, err := stringArrayConfig(config, "calls")
  if err != nil {
    return nil, fmt.Errorf("@ttsc/strip: %w", err)
  }
  statements, err := stringArrayConfig(config, "statements")
  if err != nil {
    return nil, fmt.Errorf("@ttsc/strip: %w", err)
  }
  out := &stripRewriter{calls: make([]callPattern, 0, len(calls))}
  for _, call := range calls {
    pattern, err := parseCallPattern(call)
    if err != nil {
      return nil, fmt.Errorf("@ttsc/strip: %w", err)
    }
    out.calls = append(out.calls, pattern)
    out.maxParts = max(out.maxParts, len(pattern.parts)+1)
  }
  for _, statement := range statements {
    switch statement {
    case "debugger":
      out.stripDebugger = true
    default:
      return nil, fmt.Errorf("@ttsc/strip: unsupported statement pattern %q", statement)
    }
  }
  return out, nil
}

// apply filters the file through one recursive traversal. Each parent removes
// matching list entries or replaces embedded bodies before visiting its children.
func (s *stripRewriter) apply(file *shimast.SourceFile) {
  if s == nil || file == nil || (len(s.calls) == 0 && !s.stripDebugger) {
    return
  }
  filterChildStatements(file.AsNode(), s)
}

// filterStatements removes stripped statements from list in-place, preserving
// order. It leaves recursion to filterChildStatements so a retained subtree is
// not processed once through its statement list and again through ForEachChild.
func filterStatements(list *shimast.NodeList, strip *stripRewriter) {
  if list == nil || len(list.Nodes) == 0 {
    return
  }
  if strip.check == nil {
    list.Nodes = slices.DeleteFunc(list.Nodes, func(stmt *shimast.Node) bool {
      return shouldStripStatement(stmt, strip)
    })
    return
  }
  // A later removal can still need the checker to see the original list.
  // Remember decisions until then and leave untouched lists alone (#3145).
  type span struct{ start, end int }
  var local [8]span
  removed := local[:0]
  for index, stmt := range list.Nodes {
    if shouldStripStatement(stmt, strip) {
      strip.keepTypes(stmt)
      if last := len(removed) - 1; last >= 0 && removed[last].end == index {
        removed[last].end++
      } else {
        removed = append(removed, span{index, index + 1})
      }
    }
  }
  if len(removed) == 0 {
    return
  }
  write, start := removed[0].start, removed[0].end
  for _, gap := range removed[1:] {
    write += copy(list.Nodes[write:], list.Nodes[start:gap.start])
    start = gap.end
  }
  write += copy(list.Nodes[write:], list.Nodes[start:])
  clear(list.Nodes[write:])
  list.Nodes = list.Nodes[:write]
}

// filterChildStatements recurses into node's children, filtering embedded
// single-statement bodies (if, while, for, etc.) and nested statement lists
// through one closure per walk rather than allocating per AST node.
func filterChildStatements(node *shimast.Node, strip *stripRewriter) {
  if node == nil {
    return
  }
  var walk func(*shimast.Node) bool
  walk = func(current *shimast.Node) bool {
    if current == nil {
      return false
    }
    filterEmbeddedStatements(current, strip)
    if current.CanHaveStatements() {
      filterStatements(current.StatementList(), strip)
    }
    current.ForEachChild(walk)
    return false
  }
  walk(node)
}

// filterEmbeddedStatements handles statement nodes that embed a single child
// statement (if/else, do, while, for, with, labeled). A stripped child is
// replaced with an empty synthesized statement to preserve the AST shape.
func filterEmbeddedStatements(node *shimast.Node, strip *stripRewriter) {
  switch node.Kind {
  case shimast.KindIfStatement:
    stmt := node.AsIfStatement()
    stmt.ThenStatement = filterEmbeddedStatement(stmt.ThenStatement, strip)
    stmt.ElseStatement = filterEmbeddedStatement(stmt.ElseStatement, strip)
  case shimast.KindDoStatement:
    stmt := node.AsDoStatement()
    stmt.Statement = filterEmbeddedStatement(stmt.Statement, strip)
  case shimast.KindWhileStatement:
    stmt := node.AsWhileStatement()
    stmt.Statement = filterEmbeddedStatement(stmt.Statement, strip)
  case shimast.KindForStatement:
    stmt := node.AsForStatement()
    stmt.Statement = filterEmbeddedStatement(stmt.Statement, strip)
  case shimast.KindForInStatement, shimast.KindForOfStatement:
    stmt := node.AsForInOrOfStatement()
    stmt.Statement = filterEmbeddedStatement(stmt.Statement, strip)
  case shimast.KindWithStatement:
    stmt := node.AsWithStatement()
    stmt.Statement = filterEmbeddedStatement(stmt.Statement, strip)
  case shimast.KindLabeledStatement:
    stmt := node.AsLabeledStatement()
    stmt.Statement = filterEmbeddedStatement(stmt.Statement, strip)
  }
}

// filterEmbeddedStatement filters a single embedded statement without recursion.
// Returns an empty synthesized statement when stmt is to be stripped, preserving
// the original source location for downstream source-map accuracy. The parent's
// ForEachChild traversal owns recursion into retained or replacement bodies.
func filterEmbeddedStatement(stmt *shimast.Statement, strip *stripRewriter) *shimast.Statement {
  if stmt == nil {
    return nil
  }
  if shouldStripStatement(stmt, strip) {
    strip.keepTypes(stmt)
    return emptyStatement(stmt)
  }
  return stmt
}

// keepTypes has the file checked before stmt is removed, when the checker
// infers a type by finding stmt in the body of its function.
//
// The checker infers a type when it is first asked. After a check that was
// before the removal. Without one, `console.log(yield 1)` was gone by then, and
// the declaration of its generator differed from that of a checked build.
func (s *stripRewriter) keepTypes(stmt *shimast.Node) {
  if s.check == nil || !infersFromStatement(stmt) {
    return
  }
  s.check()
  s.check = nil
}

// infersFromStatement reports whether node holds what the checker looks for in
// a whole function body: a yield, an assignment or `arguments`. Everything else
// it infers from the flow graph, which a removal leaves as it was.
func infersFromStatement(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindYieldExpression, shimast.KindForInStatement, shimast.KindForOfStatement:
    return true
  case shimast.KindIdentifier:
    return node.Text() == "arguments"
  case shimast.KindBinaryExpression:
    if operator := node.AsBinaryExpression().OperatorToken.Kind; operator >= shimast.KindFirstAssignment && operator <= shimast.KindLastAssignment {
      return true
    }
  case shimast.KindPrefixUnaryExpression:
    if operator := node.AsPrefixUnaryExpression().Operator; operator == shimast.KindPlusPlusToken || operator == shimast.KindMinusMinusToken {
      return true
    }
  case shimast.KindPostfixUnaryExpression:
    return true
  }
  return node.ForEachChild(infersFromStatement)
}

// emptyStatement creates a synthesized empty statement (";") that inherits
// original's source location, used as a no-op placeholder after stripping.
func emptyStatement(original *shimast.Node) *shimast.Statement {
  empty := shimast.NewNodeFactory(shimast.NodeFactoryHooks{}).NewEmptyStatement()
  empty.Flags |= shimast.NodeFlagsSynthesized
  if original != nil {
    empty.Loc = original.Loc
  }
  return empty
}

// shouldStripStatement reports whether node should be removed based on the
// current strip configuration. Only debugger and expression statements are
// candidates; all other statement kinds are retained.
func shouldStripStatement(node *shimast.Node, strip *stripRewriter) bool {
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindDebuggerStatement:
    return strip.stripDebugger
  case shimast.KindExpressionStatement:
    if len(strip.calls) == 0 {
      return false
    }
    return strip.matchesCallExpression(node.AsExpressionStatement().Expression)
  default:
    return false
  }
}

// matchesCallExpression matches a call expression's dotted callee chain directly
// against configured call patterns without joining and re-splitting strings.
func (s *stripRewriter) matchesCallExpression(expr *shimast.Node) bool {
  if expr == nil || expr.Kind != shimast.KindCallExpression {
    return false
  }
  callee := expr.AsCallExpression().Expression
  // The syntax tree already presents the names in reverse order. A single
  // exact pattern can reject a different tail without walking to the root.
  if len(s.calls) == 1 && !s.calls[0].wildcard {
    parts := s.calls[0].parts
    for i := len(parts) - 1; i > 0; i-- {
      if callee == nil || callee.Kind != shimast.KindPropertyAccessExpression {
        return false
      }
      prop := callee.AsPropertyAccessExpression()
      if name := prop.Name(); name == nil || name.Text() != parts[i] {
        return false
      }
      callee = prop.Expression
    }
    return callee != nil && callee.Kind == shimast.KindIdentifier && callee.Text() == parts[0]
  }
  // The walk sees the tail first. Once the buffer fills, overwrite the
  // oldest name. No pattern can inspect a name beyond maxParts (#3272).
  var buf [8]string
  parts := buf[:0]
  oldest := 0
  for {
    name := callee
    if callee != nil && callee.Kind == shimast.KindPropertyAccessExpression {
      prop := callee.AsPropertyAccessExpression()
      name, callee = prop.Name(), prop.Expression
      if name == nil || callee == nil {
        return false
      }
    } else if callee != nil && callee.Kind == shimast.KindIdentifier {
      callee = nil
    } else {
      return false
    }
    if len(parts) < s.maxParts {
      parts = append(parts, name.Text())
    } else {
      parts[oldest] = name.Text()
      oldest++
      if oldest == len(parts) {
        oldest = 0
      }
    }
    if callee == nil {
      break
    }
  }
  // The two runs on either side of the wrap are both in reverse order.
  slices.Reverse(parts[:oldest])
  slices.Reverse(parts[oldest:])
  for _, pattern := range s.calls {
    if pattern.matchesParts(parts) {
      return true
    }
  }
  return false
}

// parseCallPattern parses a dot-separated call pattern string such as
// "console.log" or "assert.*". A wildcard ("*") requires a dotted prefix
// and must be the whole final segment; embedded stars and empty segments are
// rejected.
func parseCallPattern(text string) (callPattern, error) {
  parts := strings.Split(text, ".")
  for i, part := range parts {
    if part == "" {
      return callPattern{}, fmt.Errorf("invalid call pattern %q", text)
    }
    if strings.Contains(part, "*") && (part != "*" || i != len(parts)-1) {
      return callPattern{}, fmt.Errorf("wildcard is only supported as the final segment of call pattern %q", text)
    }
  }
  wildcard := parts[len(parts)-1] == "*"
  if wildcard {
    if len(parts) == 1 {
      return callPattern{}, fmt.Errorf("wildcard requires a dotted call prefix in pattern %q", text)
    }
    parts = parts[:len(parts)-1]
  }
  return callPattern{parts: parts, wildcard: wildcard}, nil
}

// matchesParts compares already segmented names so a multi-pattern search
// does not allocate the same segments for every candidate pattern.
func (p callPattern) matchesParts(parts []string) bool {
  if p.wildcard {
    if len(parts) <= len(p.parts) {
      return false
    }
    return equalStringSlices(parts[:len(p.parts)], p.parts)
  }
  return equalStringSlices(parts, p.parts)
}

// stringArrayConfig reads a string array from config[key]. Returns nil when the
// key is absent. Returns an error when the value is not an array of non-empty strings.
func stringArrayConfig(config map[string]any, key string) ([]string, error) {
  raw, ok := config[key]
  if !ok || raw == nil {
    return nil, nil
  }
  values, ok := raw.([]any)
  if !ok {
    return nil, fmt.Errorf("%q must be an array of strings", key)
  }
  out := make([]string, 0, len(values))
  for i, value := range values {
    text, ok := value.(string)
    if !ok || strings.TrimSpace(text) == "" {
      return nil, fmt.Errorf("%q[%d] must be a non-empty string", key, i)
    }
    out = append(out, text)
  }
  return out, nil
}

// equalStringSlices reports whether left and right contain the same strings in
// the same order.
func equalStringSlices(left, right []string) bool {
  if len(left) != len(right) {
    return false
  }
  for i := range left {
    if left[i] != right[i] {
      return false
    }
  }
  return true
}
