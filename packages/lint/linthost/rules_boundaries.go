package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "regexp"
  "strconv"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// boundariesRule is embedded by the rules that share boundariesOptions.
type boundariesRule struct{ optionsRule }

func (boundariesRule) ValidateOptions(raw json.RawMessage) error {
  return boundariesOptionsCache.validate(raw)
}

type boundariesElementTypes struct{ boundariesRule }
type boundariesExternal struct{ boundariesRule }
type boundariesEntryPoint struct{ boundariesRule }
type boundariesNoPrivate struct{ boundariesRule }
type boundariesNoUnknown struct{ boundariesRule }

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

// These four rules resolve relative import specifiers on disk, so their findings
// depend on external filesystem state beyond the SourceFile AST.
func (boundariesElementTypes) ReadsExternalState() bool { return true }
func (boundariesEntryPoint) ReadsExternalState() bool   { return true }
func (boundariesNoPrivate) ReadsExternalState() bool    { return true }
func (boundariesNoUnknown) ReadsExternalState() bool    { return true }

func (boundariesElementTypes) Check(ctx *Context, node *shimast.Node) {
  decoded := decodeBoundariesOptionsCached(ctx)
  opts := decoded.options
  if len(decoded.compiled.elements) == 0 {
    return
  }
  fileName := string(ctx.File.FileName())
  source := classifyBoundaryFileCached(ctx, decoded.compiled, fileName)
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
    target := classifyBoundaryFileCached(ctx, decoded.compiled, targetPath)
    if target == nil || sameBoundaryElement(source, target) {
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
  opts := decodeBoundariesOptionsCached(ctx).options
  for _, dep := range collectBoundaryDependenciesCached(ctx, node) {
    if dep.relative {
      continue
    }
    name := boundaryPackageName(dep.specifier)
    disallowed := matchAnyBoundaryPattern(opts.Disallow, dep.specifier, name)
    allowed := len(opts.Allow) == 0 || !namesBoundaryPackage(dep.specifier) ||
      matchAnyBoundaryPattern(opts.Allow, dep.specifier, name)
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
  decoded := decodeBoundariesOptionsCached(ctx)
  if len(decoded.compiled.elements) == 0 {
    return
  }
  fileName := string(ctx.File.FileName())
  source := classifyBoundaryFileCached(ctx, decoded.compiled, fileName)
  for _, dep := range collectBoundaryDependenciesCached(ctx, node) {
    if !dep.relative {
      continue
    }
    targetPath, ok := resolveBoundaryImportCached(ctx, fileName, dep.specifier)
    if !ok {
      continue
    }
    target := classifyBoundaryFileCached(ctx, decoded.compiled, targetPath)
    if target == nil || len(target.Entry) == 0 {
      continue
    }
    if source != nil && sameBoundaryElement(source, target) {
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
  decoded := decodeBoundariesOptionsCached(ctx)
  if len(decoded.compiled.elements) == 0 {
    return
  }
  fileName := string(ctx.File.FileName())
  source := classifyBoundaryFileCached(ctx, decoded.compiled, fileName)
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
    target := classifyBoundaryFileCached(ctx, decoded.compiled, targetPath)
    if target == nil || len(target.Private) == 0 {
      continue
    }
    if sameBoundaryElement(source, target) || !matchBoundaryElementLocalPattern(target.Private, target) {
      continue
    }
    reportBoundaryDependency(ctx, dep, fmt.Sprintf("Do not import private boundary file %q from another element.", target.RelativePath))
  }
}

func (boundariesNoUnknown) Check(ctx *Context, node *shimast.Node) {
  decoded := decodeBoundariesOptionsCached(ctx)
  opts := decoded.options
  if len(decoded.compiled.elements) == 0 {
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
    if classifyBoundaryFileCached(ctx, decoded.compiled, targetPath) != nil {
      continue
    }
    reportBoundaryDependency(ctx, dep, fmt.Sprintf(
      "Imported file %q does not match any configured boundary element.%s",
      boundaryDisplayPath(ctx.CurrentDirectory, targetPath),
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
  if json.Unmarshal(data, &many) != nil {
    return fmt.Errorf("a list must be a string or an array of strings, not %s", data)
  }
  *l = boundaryStringList(many)
  return nil
}

type boundariesOptions struct {
  Elements []boundaryElement    `json:"elements"`
  Rules    []boundaryPolicyRule `json:"rules"`
  Default  *string              `json:"default"`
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

// boundaryFile is the element that a file belongs to, and its place in it. A
// resident host keeps one for every file the rules met, so the files of one
// element share its declaration.
type boundaryFile struct {
  *boundaryElement
  // RelativePath is the suffix of the file's path that the element's pattern
  // matches.
  RelativePath string
  // RootPath is the folder of the element that holds the file, from the start
  // of the file's path. LocalPath is the rest of the path below it.
  RootPath  string
  LocalPath string
}

// sameBoundaryElement reports whether two files belong to one element: the same
// type in the same folder. One pattern may match many folders, and patterns of
// different types may share one.
func sameBoundaryElement(left, right *boundaryFile) bool {
  return left.Type == right.Type && left.RootPath == right.RootPath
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
type boundaryPolicyDepsMemoKey struct{}
type compiledBoundaryElement struct {
  element     boundaryElement
  normPattern string
  patternRe   *regexp.Regexp
  // rootRe matches the folder of one element, or is nil when the pattern
  // names none.
  rootRe *regexp.Regexp
  // staticRoot is the part of the pattern before its first wildcard. The
  // longest one decides between several patterns that match a file.
  staticRoot string
}

type compiledBoundaryElements struct {
  key      string
  elements []compiledBoundaryElement
}

type decodedBoundariesOptions struct {
  options  boundariesOptions
  compiled compiledBoundaryElements
}

type boundaryClassifyKey struct {
  cwd         string
  elementsKey string
  fileName    string
}

const boundaryClassifyCacheLimit = 65536

var (
  boundariesOptionsCache = newRuleOptionsCache(func(raw json.RawMessage) (decodedBoundariesOptions, error) {
    var opts boundariesOptions
    if len(raw) > 0 {
      if err := json.Unmarshal(raw, &opts); err != nil {
        return decodedBoundariesOptions{}, err
      }
      if err := validateOptionChoice("default", opts.Default, "allow", "disallow"); err != nil {
        return decodedBoundariesOptions{}, err
      }
    }
    return decodedBoundariesOptions{
      options:  opts,
      compiled: compileBoundaryElements(opts.Elements),
    }, nil
  })

  boundaryClassifyCache = newBoundedMap[boundaryClassifyKey, *boundaryFile](boundaryClassifyCacheLimit)
)

func compileBoundaryElements(elements []boundaryElement) compiledBoundaryElements {
  if len(elements) == 0 {
    return compiledBoundaryElements{}
  }
  h := sha256.New()
  writeField := func(s string) {
    var buf [24]byte
    prefix := strconv.AppendInt(buf[:0], int64(len(s)), 10)
    prefix = append(prefix, ':')
    _, _ = h.Write(prefix)
    _, _ = h.Write([]byte(s))
    _, _ = h.Write([]byte{';'})
  }
  writeList := func(list boundaryStringList) {
    var buf [24]byte
    prefix := strconv.AppendInt(buf[:0], int64(len(list)), 10)
    prefix = append(prefix, '[')
    _, _ = h.Write(prefix)
    for _, item := range list {
      writeField(item)
    }
    _, _ = h.Write([]byte{']'})
  }

  compiled := make([]compiledBoundaryElement, 0, len(elements))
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
    writeField(elem.Type)
    writeField(normPattern)
    writeList(elem.Entry)
    writeList(elem.Private)
    compiled = append(compiled, compiledBoundaryElement{
      element:     elem,
      normPattern: normPattern,
      patternRe:   re,
      rootRe:      boundaryElementRootRegexp(normPattern),
      staticRoot:  boundaryElementStaticRoot(normPattern),
    })
  }
  if len(compiled) == 0 {
    return compiledBoundaryElements{}
  }
  return compiledBoundaryElements{
    key:      hex.EncodeToString(h.Sum(nil)),
    elements: compiled,
  }
}

func decodeBoundariesOptions(ctx *Context) boundariesOptions {
  return decodeBoundariesOptionsCached(ctx).options
}

func decodeBoundariesOptionsCached(ctx *Context) decodedBoundariesOptions {
  decoded, _ := boundariesOptionsCache.getForContext(ctx)
  return decoded
}

func collectBoundaryDependenciesCached(ctx *Context, node *shimast.Node) []boundaryDependency {
  if cached, ok := ctx.astValue(boundaryDepsMemoKey{}); ok {
    return cached.([]boundaryDependency)
  }
  deps := collectBoundaryDependencies(node)
  ctx.setASTValue(boundaryDepsMemoKey{}, deps)
  return deps
}

func collectBoundaryPolicyDependenciesCached(ctx *Context, node *shimast.Node) []boundaryDependency {
  if cached, ok := ctx.astValue(boundaryPolicyDepsMemoKey{}); ok {
    return cached.([]boundaryDependency)
  }
  deps := collectBoundaryPolicyDependencies(node)
  ctx.setASTValue(boundaryPolicyDepsMemoKey{}, deps)
  return deps
}

func resolveBoundaryImportCached(ctx *Context, sourceFileName, specifier string) (string, bool) {
  if !isRelativeBoundarySpecifier(specifier) {
    return "", false
  }
  answer := ctx.importTarget(filepath.Join(filepath.Dir(sourceFileName), filepath.FromSlash(specifier)))
  return answer.path, answer.ok
}

func classifyBoundaryFileCached(ctx *Context, compiled compiledBoundaryElements, fileName string) *boundaryFile {
  if compiled.key == "" || len(compiled.elements) == 0 {
    return nil
  }
  cwd := ""
  if ctx != nil && ctx.CurrentDirectory != "" {
    cwd = ctx.CurrentDirectory
  } else if wd, err := os.Getwd(); err == nil {
    cwd = wd
  }
  // The compiler uses slashes while import probes return native paths. Keep
  // one classification for both without folding case or POSIX backslashes.
  key := boundaryClassifyKey{cwd: cwd, elementsKey: compiled.key, fileName: filepath.ToSlash(fileName)}
  return boundaryClassifyCache.getOrCompute(key, func() *boundaryFile {
    return classifyBoundaryFileCompiled(fileName, cwd, compiled.elements)
  })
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
  childCB := func(child *shimast.Node) bool {
    walk(child)
    return false
  }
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
      // `import(module, { with })` names its attributes behind the module.
      if call == nil || call.Expression == nil || call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
        break
      }
      argument := call.Arguments.Nodes[0]
      if argument == nil {
        break
      }
      switch {
      case call.Expression.Kind == shimast.KindImportKeyword:
        appendDependency(argument, stringLiteralText(argument), "value", "ImportCall", nil)
      case readsRequire(call.Expression):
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
        n.ForEachChild(childCB)
      }
      return
    }
    n.ForEachChild(childCB)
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
  return classifyBoundaryFileCompiled(fileName, cwd, compileBoundaryElements(elements).elements)
}

func classifyBoundaryFileCompiled(fileName, cwd string, elements []compiledBoundaryElement) *boundaryFile {
  if len(elements) == 0 {
    return nil
  }
  normalized := normalizeBoundaryPath(fileName)
  candidates := boundaryPathCandidatesNormalized(fileName, normalized, cwd)
  var best *boundaryFile
  bestRank := 0
  for i := range elements {
    ce := &elements[i]
    rel := ""
    matched := false
    for _, candidate := range candidates {
      if candidate != "" && ce.patternRe.MatchString(candidate) {
        rel = candidate
        matched = true
        break
      }
    }
    if !matched {
      continue
    }
    root := boundaryElementRoot(ce.rootRe, rel)
    rank := len(ce.staticRoot)
    if rank == 0 {
      rank = len(root)
    }
    if best == nil || rank > bestRank {
      bestRank = rank
      best = &boundaryFile{
        boundaryElement: &ce.element,
        RelativePath:    rel,
        RootPath:        strings.TrimSuffix(normalized, rel) + root,
        LocalPath:       strings.TrimPrefix(strings.TrimPrefix(rel, root), "/"),
      }
    }
  }
  return best
}

func evaluateBoundaryPolicy(opts boundariesOptions, fromType, targetType string) (string, *boundaryPolicyRule) {
  defaultPolicy := "allow"
  if opts.Default != nil {
    defaultPolicy = *opts.Default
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

var boundaryImportExtensions = [...]string{
  ".ts", ".tsx", ".mts", ".cts", ".d.ts", ".d.mts", ".d.cts", ".js", ".jsx", ".mjs", ".cjs",
}

// boundarySourceExtensions lists what an import with a JavaScript extension
// names before the JavaScript file itself.
var boundarySourceExtensions = map[string][]string{
  ".js":  {".ts", ".tsx", ".d.ts"},
  ".jsx": {".tsx", ".ts", ".d.ts"},
  ".mjs": {".mts", ".d.mts"},
  ".cjs": {".cts", ".d.cts"},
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

// matchBoundaryElementLocalPattern reports whether an `entry` or `private`
// pattern names the file, by its path in the element or in the project. The
// pattern `index.ts` names the one at the root of the element and no other.
func matchBoundaryElementLocalPattern(patterns boundaryStringList, file *boundaryFile) bool {
  return file != nil && matchAnyBoundaryPattern(patterns, file.LocalPath, file.RelativePath)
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
  if !strings.ContainsAny(pattern, "*?") {
    return pattern == candidate
  }
  re := boundaryPatternRegexp(pattern)
  return re != nil && re.MatchString(candidate)
}

// boundaryPatterns memoizes the compiled form of each normalized boundary glob.
// A project reuses the same few patterns for every import of every file, so the
// translation to a regular expression is done once per distinct pattern. A
// pattern that does not compile is cached as nil and never matches. The bound
// drops the patterns of configurations that a resident host has replaced.
var boundaryPatterns = newBoundedMap[string, *regexp.Regexp](boundaryPatternLimit)

const boundaryPatternLimit = 4096

func boundaryPatternRegexp(pattern string) *regexp.Regexp {
  return boundaryPatterns.getOrCompute(pattern, func() *regexp.Regexp {
    return compileBoundaryPattern(pattern)
  })
}

func compileBoundaryPattern(pattern string) *regexp.Regexp {
  var expr strings.Builder
  segments := strings.Split(pattern, "/")
  for index, segment := range segments {
    last := index == len(segments)-1
    if segment == "**" && !last {
      // Any number of directories, including none.
      expr.WriteString("(?:.*/)?")
      continue
    }
    segment = regexp.QuoteMeta(segment)
    segment = strings.ReplaceAll(segment, `\*\*`, ".*")
    segment = strings.ReplaceAll(segment, `\*`, `[^/]*`)
    segment = strings.ReplaceAll(segment, `\?`, `[^/]`)
    expr.WriteString(segment)
    if !last {
      expr.WriteByte('/')
    }
  }
  re, err := regexp.Compile("^" + expr.String() + "$")
  if err != nil {
    return nil
  }
  return re
}

// boundaryPathCandidates returns path and each of its suffixes. A path below
// some directory is one of the suffixes, so no directory is asked for.
func boundaryPathCandidates(path string) []string {
  return boundaryPathCandidatesNormalized(path, normalizeBoundaryPath(path), "")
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

// boundaryElementRootRegexp matches the folder that a pattern's file part and
// the `**` before it lie in: `src/features/*` for `src/features/*/**/*.ts`. It
// returns nil when nothing precedes them.
func boundaryElementRootRegexp(pattern string) *regexp.Regexp {
  segments := strings.Split(pattern, "/")
  segments = segments[:len(segments)-1]
  for len(segments) > 0 && segments[len(segments)-1] == "**" {
    segments = segments[:len(segments)-1]
  }
  if len(segments) == 0 {
    return nil
  }
  return boundaryPatternRegexp(strings.Join(segments, "/"))
}

// boundaryElementRoot returns the outermost folder of matched that rootRe
// matches, or the file's own folder when the pattern names none.
func boundaryElementRoot(rootRe *regexp.Regexp, matched string) string {
  if rootRe != nil {
    for index := range len(matched) {
      if matched[index] == '/' && rootRe.MatchString(matched[:index]) {
        return matched[:index]
      }
    }
  }
  if slash := strings.LastIndex(matched, "/"); slash >= 0 {
    return matched[:slash]
  }
  return ""
}

func boundaryElementStaticRoot(pattern string) string {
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
  return root
}

// namesBoundaryPackage reports whether a specifier can name a package. A subpath
// import (`#a`), an absolute path and the aliases `~/a` and `@/a` cannot.
func namesBoundaryPackage(specifier string) bool {
  return !strings.HasPrefix(specifier, "#") && !strings.HasPrefix(specifier, "/") &&
    !strings.HasPrefix(specifier, "~") && !strings.HasPrefix(specifier, "@/")
}

func boundaryPackageName(specifier string) string {
  if strings.HasPrefix(specifier, "@") {
    first := strings.IndexByte(specifier, '/')
    if first >= 0 {
      rest := specifier[first+1:]
      if second := strings.IndexByte(rest, '/'); second >= 0 {
        return specifier[:first+1+second]
      }
    }
    return specifier
  }
  if idx := strings.IndexByte(specifier, '/'); idx >= 0 {
    return specifier[:idx]
  }
  return specifier
}

// boundaryDisplayPath names a file by its path below directory, or by its whole
// path when it lies elsewhere.
func boundaryDisplayPath(directory, path string) string {
  if relative, err := filepath.Rel(directory, path); err == nil && filepath.IsLocal(relative) {
    path = relative
  }
  return normalizeBoundaryPath(path)
}

func normalizeBoundaryPath(path string) string {
  if !strings.ContainsAny(path, `\/.`) {
    return path
  }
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
