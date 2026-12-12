package linthost

import (
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "regexp"
  "strings"
  "sync"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type boundariesElementTypes struct{ optionsRule }
type boundariesExternal struct{ optionsRule }
type boundariesEntryPoint struct{ optionsRule }
type boundariesNoPrivate struct{ optionsRule }
type boundariesNoUnknown struct{ optionsRule }

func (boundariesElementTypes) Name() string { return "boundaries/element-types" }
func (boundariesExternal) Name() string     { return "boundaries/external" }
func (boundariesEntryPoint) Name() string   { return "boundaries/entry-point" }
func (boundariesNoPrivate) Name() string    { return "boundaries/no-private" }
func (boundariesNoUnknown) Name() string    { return "boundaries/no-unknown" }
func (boundariesDependencies) Name() string { return "boundaries/dependencies" }

func (boundariesElementTypes) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }
func (boundariesExternal) Visits() []shimast.Kind     { return []shimast.Kind{shimast.KindSourceFile} }
func (boundariesEntryPoint) Visits() []shimast.Kind   { return []shimast.Kind{shimast.KindSourceFile} }
func (boundariesNoPrivate) Visits() []shimast.Kind    { return []shimast.Kind{shimast.KindSourceFile} }
func (boundariesNoUnknown) Visits() []shimast.Kind    { return []shimast.Kind{shimast.KindSourceFile} }
func (boundariesDependencies) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }

// These four rules resolve relative import specifiers via os.Stat on disk, so
// their findings depend on external filesystem state beyond the SourceFile AST.
func (boundariesElementTypes) ReadsExternalState() bool { return true }
func (boundariesEntryPoint) ReadsExternalState() bool   { return true }
func (boundariesNoPrivate) ReadsExternalState() bool    { return true }
func (boundariesNoUnknown) ReadsExternalState() bool    { return true }

func (boundariesElementTypes) Check(ctx *Context, node *shimast.Node) {
  opts, optsKey := decodeBoundariesOptionsCached(ctx)
  if len(opts.Elements) == 0 {
    return
  }
  fileName := string(ctx.File.FileName())
  source := classifyBoundaryFileCached(ctx, optsKey, fileName, opts.Elements)
  if source == nil {
    return
  }
  for _, dep := range collectBoundaryDependenciesCached(ctx, node) {
    if !dep.relative {
      continue
    }
    targetPath, ok := resolveBoundaryImportCached(ctx, fileName, dep.specifier)
    if !ok {
      continue
    }
    target := classifyBoundaryFileCached(ctx, optsKey, targetPath, opts.Elements)
    if target == nil {
      continue
    }
    policy, rule := evaluateBoundaryPolicy(opts, source.Type, target.Type)
    if policy != "disallow" {
      continue
    }
    message := fmt.Sprintf("Import from boundary element %q is not allowed in %q.", target.Type, source.Type)
    if rule != nil && rule.Message != "" {
      // A user wrote this; appending to it would be presumptuous.
      message = rule.Message
    } else if rule != nil {
      message += describeBoundaryAllowed(rule.Allow)
    }
    reportBoundaryDependency(ctx, dep, message)
  }
}

func (boundariesExternal) Check(ctx *Context, node *shimast.Node) {
  opts, _ := decodeBoundariesOptionsCached(ctx)
  for _, dep := range collectBoundaryDependenciesCached(ctx, node) {
    if dep.relative {
      continue
    }
    name := boundaryPackageName(dep.specifier)
    disallowed := matchAnyBoundaryPattern(opts.Disallow, dep.specifier, name)
    allowed := len(opts.Allow) == 0 || matchAnyBoundaryPattern(opts.Allow, dep.specifier, name)
    if !disallowed && allowed {
      continue
    }
    message := fmt.Sprintf("External dependency %q is not allowed.", dep.specifier)
    if opts.Message != "" {
      message = opts.Message
    } else {
      message += describeBoundaryAllowed(opts.Allow)
    }
    reportBoundaryDependency(ctx, dep, message)
  }
}

func (boundariesEntryPoint) Check(ctx *Context, node *shimast.Node) {
  opts, optsKey := decodeBoundariesOptionsCached(ctx)
  if len(opts.Elements) == 0 {
    return
  }
  fileName := string(ctx.File.FileName())
  source := classifyBoundaryFileCached(ctx, optsKey, fileName, opts.Elements)
  for _, dep := range collectBoundaryDependenciesCached(ctx, node) {
    if !dep.relative {
      continue
    }
    targetPath, ok := resolveBoundaryImportCached(ctx, fileName, dep.specifier)
    if !ok {
      continue
    }
    target := classifyBoundaryFileCached(ctx, optsKey, targetPath, opts.Elements)
    if target == nil || len(target.Entry) == 0 {
      continue
    }
    if source != nil && source.RootPath == target.RootPath {
      continue
    }
    if matchBoundaryElementLocalPattern(target.Entry, target) {
      continue
    }
    reportBoundaryDependency(ctx, dep, fmt.Sprintf(
      "Import %q through an allowed boundary entry point.%s",
      target.RelativePath,
      describeBoundaryAllowed(target.Entry),
    ))
  }
}

func (boundariesNoPrivate) Check(ctx *Context, node *shimast.Node) {
  opts, optsKey := decodeBoundariesOptionsCached(ctx)
  if len(opts.Elements) == 0 {
    return
  }
  fileName := string(ctx.File.FileName())
  source := classifyBoundaryFileCached(ctx, optsKey, fileName, opts.Elements)
  if source == nil {
    return
  }
  for _, dep := range collectBoundaryDependenciesCached(ctx, node) {
    if !dep.relative {
      continue
    }
    targetPath, ok := resolveBoundaryImportCached(ctx, fileName, dep.specifier)
    if !ok {
      continue
    }
    target := classifyBoundaryFileCached(ctx, optsKey, targetPath, opts.Elements)
    if target == nil || len(target.Private) == 0 {
      continue
    }
    if source.RootPath == target.RootPath || !matchBoundaryElementLocalPattern(target.Private, target) {
      continue
    }
    reportBoundaryDependency(ctx, dep, fmt.Sprintf("Do not import private boundary file %q from another element.", target.RelativePath))
  }
}

func (boundariesNoUnknown) Check(ctx *Context, node *shimast.Node) {
  opts, optsKey := decodeBoundariesOptionsCached(ctx)
  if len(opts.Elements) == 0 {
    return
  }
  fileName := string(ctx.File.FileName())
  for _, dep := range collectBoundaryDependenciesCached(ctx, node) {
    if !dep.relative {
      continue
    }
    targetPath, ok := resolveBoundaryImportCached(ctx, fileName, dep.specifier)
    if !ok {
      continue
    }
    if classifyBoundaryFileCached(ctx, optsKey, targetPath, opts.Elements) != nil {
      continue
    }
    reportBoundaryDependency(ctx, dep, fmt.Sprintf(
      "Imported file %q does not match any configured boundary element.%s",
      boundaryDisplayPath(targetPath),
      describeBoundaryElements(opts.Elements),
    ))
  }
}

type boundaryStringList []string

func (l *boundaryStringList) UnmarshalJSON(data []byte) error {
  if string(data) == "null" {
    *l = nil
    return nil
  }
  var single string
  if err := json.Unmarshal(data, &single); err == nil {
    *l = boundaryStringList{single}
    return nil
  }
  var many []string
  if err := json.Unmarshal(data, &many); err != nil {
    return err
  }
  *l = boundaryStringList(many)
  return nil
}

type boundariesOptions struct {
  Elements []boundaryElement    `json:"elements"`
  Rules    []boundaryPolicyRule `json:"rules"`
  Default  string               `json:"default"`
  Allow    boundaryStringList   `json:"allow"`
  Disallow boundaryStringList   `json:"disallow"`
  Message  string               `json:"message"`
}

type boundaryElement struct {
  Type    string             `json:"type"`
  Pattern string             `json:"pattern"`
  Entry   boundaryStringList `json:"entry"`
  Private boundaryStringList `json:"private"`
}

type boundaryPolicyRule struct {
  From     boundaryStringList `json:"from"`
  Allow    boundaryStringList `json:"allow"`
  Disallow boundaryStringList `json:"disallow"`
  Message  string             `json:"message"`
}

type boundaryFile struct {
  Element      boundaryElement
  Type         string
  Path         string
  RelativePath string
  RootPath     string
  LocalPath    string
  Entry        boundaryStringList
  Private      boundaryStringList
}

type boundaryDependency struct {
  node       *shimast.Node
  specifier  string
  relative   bool
  kind       string
  nodeKind   string
  specifiers []string
}

type boundaryDepsMemoKey struct{}
type boundaryResolveMemoKey struct{}

type boundaryResolvedImport struct {
  path string
  ok   bool
}

type boundaryClassifyKey struct {
  cwd      string
  optsKey  string
  fileName string
}

var (
  boundariesOptionsCacheMu sync.RWMutex
  boundariesOptionsCache   = map[string]boundariesOptions{}

  boundaryClassifyCacheMu sync.RWMutex
  boundaryClassifyCache   = map[boundaryClassifyKey]*boundaryFile{}
)

const (
  boundariesOptionsCacheLimit = 256
  boundaryClassifyCacheLimit  = 16384
)

func decodeBoundariesOptions(ctx *Context) boundariesOptions {
  opts, _ := decodeBoundariesOptionsCached(ctx)
  return opts
}

func decodeBoundariesOptionsCached(ctx *Context) (boundariesOptions, string) {
  if ctx == nil || len(ctx.Options) == 0 {
    return boundariesOptions{}, ""
  }
  key := string(ctx.Options)
  boundariesOptionsCacheMu.RLock()
  cached, ok := boundariesOptionsCache[key]
  boundariesOptionsCacheMu.RUnlock()
  if ok {
    return cached, key
  }
  var opts boundariesOptions
  _ = ctx.DecodeOptions(&opts)
  boundariesOptionsCacheMu.Lock()
  if len(boundariesOptionsCache) >= boundariesOptionsCacheLimit {
    clear(boundariesOptionsCache)
  }
  boundariesOptionsCache[key] = opts
  boundariesOptionsCacheMu.Unlock()
  return opts, key
}

func collectBoundaryDependenciesCached(ctx *Context, node *shimast.Node) []boundaryDependency {
  if cached, ok := ctx.fileValue(boundaryDepsMemoKey{}); ok {
    return cached.([]boundaryDependency)
  }
  deps := collectBoundaryDependencies(node)
  ctx.setFileValue(boundaryDepsMemoKey{}, deps)
  return deps
}

func resolveBoundaryImportCached(ctx *Context, sourceFileName, specifier string) (string, bool) {
  if ctx == nil || ctx.fileMemo == nil {
    return resolveBoundaryImport(sourceFileName, specifier)
  }
  var resolved map[string]boundaryResolvedImport
  if existing, ok := ctx.fileValue(boundaryResolveMemoKey{}); ok {
    resolved = existing.(map[string]boundaryResolvedImport)
  } else {
    resolved = make(map[string]boundaryResolvedImport, 8)
    ctx.setFileValue(boundaryResolveMemoKey{}, resolved)
  }
  if hit, ok := resolved[specifier]; ok {
    return hit.path, hit.ok
  }
  target, ok := resolveBoundaryImport(sourceFileName, specifier)
  resolved[specifier] = boundaryResolvedImport{path: target, ok: ok}
  return target, ok
}

func classifyBoundaryFileCached(ctx *Context, optsKey, fileName string, elements []boundaryElement) *boundaryFile {
  if optsKey == "" {
    return classifyBoundaryFile(fileName, elements)
  }
  cwd := ""
  if ctx != nil && ctx.CurrentDirectory != "" {
    cwd = ctx.CurrentDirectory
  } else if wd, err := os.Getwd(); err == nil {
    cwd = wd
  }
  key := boundaryClassifyKey{cwd: cwd, optsKey: optsKey, fileName: fileName}
  boundaryClassifyCacheMu.RLock()
  cached, ok := boundaryClassifyCache[key]
  boundaryClassifyCacheMu.RUnlock()
  if ok {
    return cached
  }
  result := classifyBoundaryFileWithCwd(fileName, cwd, elements)
  boundaryClassifyCacheMu.Lock()
  if len(boundaryClassifyCache) >= boundaryClassifyCacheLimit {
    clear(boundaryClassifyCache)
  }
  boundaryClassifyCache[key] = result
  boundaryClassifyCacheMu.Unlock()
  return result
}

func collectBoundaryDependencies(node *shimast.Node) []boundaryDependency {
  return collectBoundaryDependenciesWithSyntax(node, false)
}

func collectBoundaryPolicyDependencies(node *shimast.Node) []boundaryDependency {
  return collectBoundaryDependenciesWithSyntax(node, true)
}

func collectBoundaryDependenciesWithSyntax(node *shimast.Node, extended bool) []boundaryDependency {
  out := []boundaryDependency{}
  appendDependency := func(sourceNode *shimast.Node, specifier, kind, nodeKind string, specifiers []string) {
    if sourceNode == nil || specifier == "" {
      return
    }
    out = append(out, boundaryDependency{
      node:       sourceNode,
      specifier:  specifier,
      relative:   isRelativeBoundarySpecifier(specifier),
      kind:       kind,
      nodeKind:   nodeKind,
      specifiers: specifiers,
    })
  }
  var walk func(*shimast.Node)
  walk = func(n *shimast.Node) {
    if n == nil {
      return
    }
    switch n.Kind {
    case shimast.KindImportDeclaration:
      if imp := n.AsImportDeclaration(); imp != nil && imp.ModuleSpecifier != nil {
        specifier := stringLiteralText(imp.ModuleSpecifier)
        names, typeOnly := noRestrictedImportsImportNames(imp)
        appendDependency(
          imp.ModuleSpecifier,
          specifier,
          boundaryDependencyKind(typeOnly, false),
          "ImportDeclaration",
          boundaryImportedNames(names),
        )
      }
    case shimast.KindExportDeclaration:
      if exp := n.AsExportDeclaration(); exp != nil && exp.ModuleSpecifier != nil {
        specifier := stringLiteralText(exp.ModuleSpecifier)
        names, typeOnly := noRestrictedImportsExportNames(nil, n, exp)
        appendDependency(
          exp.ModuleSpecifier,
          specifier,
          boundaryDependencyKind(typeOnly, false),
          "ExportDeclaration",
          boundaryImportedNames(names),
        )
      }
    case shimast.KindImportEqualsDeclaration:
      if !extended {
        break
      }
      declaration := n.AsImportEqualsDeclaration()
      if declaration != nil && declaration.ModuleReference != nil &&
        declaration.ModuleReference.Kind == shimast.KindExternalModuleReference {
        module := declaration.ModuleReference.AsExternalModuleReference()
        if module != nil && module.Expression != nil {
          appendDependency(
            module.Expression,
            stringLiteralText(module.Expression),
            boundaryDependencyKind(declaration.IsTypeOnly, false),
            "ImportEqualsDeclaration",
            nil,
          )
        }
      }
    case shimast.KindCallExpression:
      if !extended {
        break
      }
      call := n.AsCallExpression()
      if call == nil || call.Expression == nil || call.Arguments == nil || len(call.Arguments.Nodes) != 1 {
        break
      }
      argument := call.Arguments.Nodes[0]
      if argument == nil {
        break
      }
      switch {
      case call.Expression.Kind == shimast.KindImportKeyword:
        appendDependency(argument, stringLiteralText(argument), "value", "ImportCall", nil)
      case identifierText(call.Expression) == "require":
        appendDependency(argument, stringLiteralText(argument), "value", "RequireCall", nil)
      }
    case shimast.KindImportType:
      if !extended {
        break
      }
      imported := n.AsImportTypeNode()
      if imported == nil || imported.Argument == nil || imported.Argument.Kind != shimast.KindLiteralType {
        break
      }
      literalType := imported.Argument.AsLiteralTypeNode()
      if literalType == nil || literalType.Literal == nil {
        break
      }
      appendDependency(
        literalType.Literal,
        stringLiteralText(literalType.Literal),
        // An `import("m")` node in type position resolves types only, so it
        // is a `type` dependency; the `typeof import("m")` flavor queries the
        // module's value shape and keeps the dedicated `typeof` kind.
        boundaryDependencyKind(true, imported.IsTypeOf),
        "ImportType",
        nil,
      )
    }
    if !extended {
      // Static ImportDeclaration and ExportDeclaration nodes appear only at
      // SourceFile or ambient ModuleDeclaration/ModuleBlock scope; skipping
      // function/class/expression bodies avoids walking the full AST.
      switch n.Kind {
      case shimast.KindSourceFile, shimast.KindModuleDeclaration, shimast.KindModuleBlock:
        n.ForEachChild(func(child *shimast.Node) bool {
          walk(child)
          return false
        })
      }
      return
    }
    n.ForEachChild(func(child *shimast.Node) bool {
      walk(child)
      return false
    })
  }
  walk(node)
  return out
}

func boundaryDependencyKind(typeOnly, typeOf bool) string {
  if typeOf {
    return "typeof"
  }
  if typeOnly {
    return "type"
  }
  return "value"
}

func boundaryImportedNames(names []noRestrictedImportsImportedName) []string {
  out := make([]string, 0, len(names))
  for _, name := range names {
    if name.name != "" {
      out = append(out, name.name)
    }
  }
  return uniqueBoundaryStrings(out)
}

func classifyBoundaryFile(fileName string, elements []boundaryElement) *boundaryFile {
  cwd, _ := os.Getwd()
  return classifyBoundaryFileWithCwd(fileName, cwd, elements)
}

func classifyBoundaryFileWithCwd(fileName, cwd string, elements []boundaryElement) *boundaryFile {
  normalized := normalizeBoundaryPath(fileName)
  candidates := boundaryPathCandidatesNormalized(fileName, normalized, cwd)
  var best *boundaryFile
  for _, elem := range elements {
    if elem.Type == "" || elem.Pattern == "" {
      continue
    }
    normPattern := strings.TrimPrefix(normalizeBoundaryPath(elem.Pattern), "./")
    if normPattern == "" {
      continue
    }
    re := boundaryPatternRegexp(normPattern)
    if re == nil {
      continue
    }
    rel := ""
    matched := false
    for _, candidate := range candidates {
      if candidate != "" && re.MatchString(candidate) {
        rel = candidate
        matched = true
        break
      }
    }
    if !matched {
      continue
    }
    root := boundaryElementRootNormalized(normPattern, rel)
    local := rel
    if root != "" {
      local = strings.TrimPrefix(rel, root)
      local = strings.TrimPrefix(local, "/")
    }
    if best == nil || len(root) > len(best.RootPath) {
      best = &boundaryFile{
        Element:      elem,
        Type:         elem.Type,
        Path:         normalized,
        RelativePath: rel,
        RootPath:     root,
        LocalPath:    local,
        Entry:        elem.Entry,
        Private:      elem.Private,
      }
    }
  }
  return best
}

func evaluateBoundaryPolicy(opts boundariesOptions, fromType, targetType string) (string, *boundaryPolicyRule) {
  defaultPolicy := opts.Default
  if defaultPolicy == "" {
    defaultPolicy = "allow"
  }
  for i := range opts.Rules {
    rule := &opts.Rules[i]
    if len(rule.From) > 0 && !matchAnyBoundaryPattern(rule.From, fromType) {
      continue
    }
    if len(rule.Disallow) > 0 && matchAnyBoundaryPattern(rule.Disallow, targetType) {
      return "disallow", rule
    }
    if len(rule.Allow) > 0 {
      if matchAnyBoundaryPattern(rule.Allow, targetType) {
        return "allow", rule
      }
      return "disallow", rule
    }
  }
  return defaultPolicy, nil
}

func resolveBoundaryImport(sourceFileName, specifier string) (string, bool) {
  if !isRelativeBoundarySpecifier(specifier) {
    return "", false
  }
  base := filepath.Dir(sourceFileName)
  target := filepath.Clean(filepath.Join(base, filepath.FromSlash(specifier)))
  candidates := []string{target}
  if filepath.Ext(target) == "" {
    for _, ext := range []string{".ts", ".tsx", ".mts", ".cts", ".d.ts", ".d.mts", ".d.cts", ".js", ".jsx", ".mjs", ".cjs"} {
      candidates = append(candidates, target+ext)
    }
    for _, ext := range []string{".ts", ".tsx", ".mts", ".cts", ".d.ts", ".d.mts", ".d.cts", ".js", ".jsx", ".mjs", ".cjs"} {
      candidates = append(candidates, filepath.Join(target, "index"+ext))
    }
  }
  for _, candidate := range candidates {
    if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
      abs, err := filepath.Abs(candidate)
      if err == nil {
        return abs, true
      }
      return candidate, true
    }
  }
  return "", false
}

// describeBoundaryAllowed renders a set of allowed patterns as a clause a
// message can append, or "" when there is nothing to name.
//
// A boundary rule computes what would be acceptable in order to decide, then
// reports only that the code is wrong — leaving the reader to open lint.config
// to learn what is allowed. Naming the set closes that gap for the cost of a
// join, and matches what unicorn/import-style and prevent-abbreviations already
// do. An empty set returns "" rather than an empty list, because a deny-only
// policy has no allowed set to offer and "allowed here: " with nothing after it
// is worse than silence.
func describeBoundaryAllowed(patterns boundaryStringList) string {
  if len(patterns) == 0 {
    return ""
  }
  items := make([]string, 0, len(patterns))
  for _, pattern := range patterns {
    if pattern == "" {
      continue
    }
    items = append(items, pattern)
  }
  if len(items) == 0 {
    return ""
  }
  // Truncate rather than print a wall. A message that scrolls off the line is
  // its own failure, and the first several patterns are enough to orient.
  const limit = 6
  suffix := ""
  if len(items) > limit {
    suffix = ", ..."
    items = items[:limit]
  }
  return " Allowed here: " + strings.Join(items, ", ") + suffix + "."
}

// describeBoundaryElements names the configured element types, for a
// "does not match any element" message that would otherwise make the reader
// go find the list themselves. Phrased as "Configured elements" rather than
// "Allowed", because no-unknown is about which elements exist, not which imports
// a policy permits.
func describeBoundaryElements(elements []boundaryElement) string {
  types := make([]string, 0, len(elements))
  seen := map[string]struct{}{}
  for _, element := range elements {
    if element.Type == "" {
      continue
    }
    if _, ok := seen[element.Type]; ok {
      continue
    }
    seen[element.Type] = struct{}{}
    types = append(types, element.Type)
  }
  if len(types) == 0 {
    return ""
  }
  const limit = 6
  suffix := ""
  if len(types) > limit {
    suffix = ", ..."
    types = types[:limit]
  }
  return " Configured elements: " + strings.Join(types, ", ") + suffix + "."
}

func reportBoundaryDependency(ctx *Context, dep boundaryDependency, message string) {
  if dep.node != nil {
    ctx.Report(dep.node, message)
    return
  }
  ctx.ReportRange(0, 1, message)
}

func matchBoundaryElementLocalPattern(patterns boundaryStringList, file *boundaryFile) bool {
  if file == nil {
    return false
  }
  for _, pattern := range patterns {
    if boundaryPatternMatch(pattern, file.LocalPath) || boundaryPatternMatch(pattern, filepath.Base(file.LocalPath)) || boundaryPatternMatch(pattern, file.RelativePath) {
      return true
    }
  }
  return false
}

func matchAnyBoundaryPattern(patterns boundaryStringList, candidates ...string) bool {
  for _, pattern := range patterns {
    for _, candidate := range candidates {
      if boundaryPatternMatch(pattern, candidate) {
        return true
      }
    }
  }
  return false
}

func boundaryPatternMatch(pattern, candidate string) bool {
  pattern = strings.TrimPrefix(normalizeBoundaryPath(pattern), "./")
  candidate = strings.TrimPrefix(normalizeBoundaryPath(candidate), "./")
  if pattern == "" || candidate == "" {
    return false
  }
  re := boundaryPatternRegexp(pattern)
  return re != nil && re.MatchString(candidate)
}

// boundaryPatterns memoizes the compiled form of each normalized boundary glob.
// A project reuses the same few patterns for every import of every file, so the
// translation to a regular expression is done once per distinct pattern. A
// pattern that does not compile is cached as nil and never matches.
var boundaryPatterns sync.Map

func boundaryPatternRegexp(pattern string) *regexp.Regexp {
  if cached, ok := boundaryPatterns.Load(pattern); ok {
    return cached.(*regexp.Regexp)
  }
  expr := regexp.QuoteMeta(pattern)
  expr = strings.ReplaceAll(expr, `\*\*`, ".*")
  expr = strings.ReplaceAll(expr, `\*`, `[^/]*`)
  expr = strings.ReplaceAll(expr, `\?`, `[^/]`)
  re, err := regexp.Compile("^" + expr + "$")
  if err != nil {
    re = nil
  }
  boundaryPatterns.Store(pattern, re)
  return re
}

func boundaryPathCandidates(path string) []string {
  cwd, _ := os.Getwd()
  return boundaryPathCandidatesNormalized(path, normalizeBoundaryPath(path), cwd)
}

func boundaryPathCandidatesNormalized(rawPath, normalized, cwd string) []string {
  trimmed := strings.TrimPrefix(strings.TrimPrefix(normalized, "/"), "./")
  slashes := strings.Count(trimmed, "/")
  candidates := make([]string, 0, slashes+2)
  appendUnique := func(value string) {
    if value == "" {
      return
    }
    for _, existing := range candidates {
      if existing == value {
        return
      }
    }
    candidates = append(candidates, value)
  }
  appendUnique(trimmed)
  if cwd != "" {
    if rel, err := filepath.Rel(cwd, rawPath); err == nil && !strings.HasPrefix(rel, "..") {
      appendUnique(strings.TrimPrefix(normalizeBoundaryPath(rel), "./"))
    }
  }
  for offset := 0; ; {
    idx := strings.IndexByte(trimmed[offset:], '/')
    if idx < 0 {
      break
    }
    offset += idx + 1
    if offset < len(trimmed) {
      appendUnique(trimmed[offset:])
    }
  }
  return candidates
}

func boundaryElementRoot(pattern, matched string) string {
  return boundaryElementRootNormalized(strings.TrimPrefix(normalizeBoundaryPath(pattern), "./"), matched)
}

func boundaryElementRootNormalized(pattern, matched string) string {
  wildcard := len(pattern)
  for _, token := range []string{"*", "?"} {
    if idx := strings.Index(pattern, token); idx >= 0 && idx < wildcard {
      wildcard = idx
    }
  }
  root := strings.TrimSuffix(pattern[:wildcard], "/")
  if root == pattern {
    root = filepath.ToSlash(filepath.Dir(root))
    if root == "." {
      root = ""
    }
  }
  if root != "" {
    return root
  }
  if slash := strings.LastIndex(matched, "/"); slash >= 0 {
    return matched[:slash]
  }
  return ""
}

func boundaryPackageName(specifier string) string {
  if strings.HasPrefix(specifier, "@") {
    parts := strings.Split(specifier, "/")
    if len(parts) >= 2 {
      return parts[0] + "/" + parts[1]
    }
    return specifier
  }
  if idx := strings.Index(specifier, "/"); idx >= 0 {
    return specifier[:idx]
  }
  return specifier
}

func boundaryDisplayPath(path string) string {
  candidates := boundaryPathCandidates(path)
  if len(candidates) == 0 {
    return normalizeBoundaryPath(path)
  }
  return candidates[0]
}

func normalizeBoundaryPath(path string) string {
  path = strings.ReplaceAll(path, `\`, "/")
  return filepath.ToSlash(filepath.Clean(path))
}

func isRelativeBoundarySpecifier(specifier string) bool {
  return specifier == "." || specifier == ".." || strings.HasPrefix(specifier, "./") || strings.HasPrefix(specifier, "../")
}

func uniqueBoundaryStrings(values []string) []string {
  seen := map[string]struct{}{}
  out := []string{}
  for _, value := range values {
    if value == "" {
      continue
    }
    if _, ok := seen[value]; ok {
      continue
    }
    seen[value] = struct{}{}
    out = append(out, value)
  }
  return out
}

func init() {
  Register(boundariesElementTypes{})
  Register(boundariesExternal{})
  Register(boundariesEntryPoint{})
  Register(boundariesNoPrivate{})
  Register(boundariesNoUnknown{})
  Register(boundariesDependencies{})
}
