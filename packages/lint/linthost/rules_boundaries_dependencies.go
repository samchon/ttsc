// boundaries/dependencies is the unified, direction-aware boundary policy.
// It keeps the repository's project-local element declarations while following
// upstream's policy order: the last matching policy wins, and a disallow match
// takes precedence over allow within one policy. String selectors remain the
// shorthand for element types; object selectors add origin, source, path,
// entry/private/unknown state, and dependency metadata without coupling the
// rule to a particular repository layout.
//
// Module targets come from the Program's module resolution. That makes tsconfig
// path aliases and re-exports classify by their resolved file. The filesystem
// resolver answers a relative import that the Program resolved to no file.
// https://github.com/javierbrea/eslint-plugin-boundaries/blob/master/packages/website/docs/rules/dependencies.md
package linthost

import (
  "cmp"
  "encoding/json"
  "fmt"
  "maps"
  "path/filepath"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type boundariesDependencies struct{ optionsRule }

type boundaryDependenciesOptions struct {
  Elements           []boundaryElement
  Policies           []boundaryDependenciesPolicy
  Default            string
  Message            string
  CheckAllOrigins    bool
  CheckUnknownLocals bool
  CheckInternals     bool
}

type boundaryDependenciesPolicy struct {
  From       []boundaryDependenciesEntitySelector
  To         []boundaryDependenciesEntitySelector
  Dependency []boundaryDependenciesInfoSelector
  Allow      []boundaryDependenciesSelector
  Disallow   []boundaryDependenciesSelector
  ImportKind string
  Message    string
}

type boundaryDependenciesEntitySelector struct {
  Types   boundaryStringList
  Origins boundaryStringList
  Sources boundaryStringList
  Paths   boundaryStringList
  Entry   *bool
  Private *bool
  Unknown *bool
}

type boundaryDependenciesInfoSelector struct {
  Kinds      boundaryStringList
  Sources    boundaryStringList
  NodeKinds  boundaryStringList
  Specifiers boundaryStringList
}

type boundaryDependenciesSelector struct {
  From       []boundaryDependenciesEntitySelector
  To         []boundaryDependenciesEntitySelector
  Dependency []boundaryDependenciesInfoSelector
}

type boundaryDependenciesEntity struct {
  Type    string
  Origin  string
  Source  string
  Path    string
  Entry   bool
  Private bool
  Unknown bool
  // File is the path of the importing file, whose Source a selector may give
  // by any suffix. It is empty for an imported entity.
  File string
}

type boundaryDependenciesDescription struct {
  From       boundaryDependenciesEntity
  To         boundaryDependenciesEntity
  Dependency boundaryDependency
  Internal   bool
}

type boundaryDependenciesEvaluation struct {
  allowed     bool
  policyIndex int
  policy      *boundaryDependenciesPolicy
}

type decodedBoundaryDependenciesOptions struct {
  options  boundaryDependenciesOptions
  compiled compiledBoundaryElements
}

var boundaryDependenciesOptionsCache = newRuleOptionsCache(func(raw json.RawMessage) (decodedBoundaryDependenciesOptions, error) {
  options, err := parseBoundaryDependenciesOptions(raw)
  if err != nil {
    return decodedBoundaryDependenciesOptions{}, err
  }
  return decodedBoundaryDependenciesOptions{
    options:  options,
    compiled: compileBoundaryElements(options.Elements),
  }, nil
})

func (boundariesDependencies) ReadsExternalState() bool { return true }

func (boundariesDependencies) ValidateOptions(raw json.RawMessage) error {
  _, err := boundaryDependenciesOptionsCache.get(raw)
  return err
}

func (boundariesDependencies) Check(ctx *Context, node *shimast.Node) {
  decoded, _ := boundaryDependenciesOptionsCache.getForContext(ctx)
  options := decoded.options
  source := classifyBoundaryFileCached(ctx, decoded.compiled, string(ctx.File.FileName()))
  if source == nil {
    return
  }

  for _, dependency := range collectBoundaryPolicyDependenciesCached(ctx, node) {
    // A `require` of the file's own loads what that function decides.
    if dependency.nodeKind == "RequireCall" && !namesGlobal(ctx, dependency.node.Parent.Expression()) {
      continue
    }
    description := describeBoundaryDependency(ctx, decoded, source, dependency)
    if description.To.Origin != "local" && !options.CheckAllOrigins {
      continue
    }
    if description.To.Origin == "local" && description.To.Unknown && !options.CheckUnknownLocals {
      continue
    }
    if description.Internal && !options.CheckInternals {
      continue
    }

    evaluation := evaluateBoundaryDependencies(options, description)
    if evaluation.allowed {
      continue
    }
    ctx.Report(dependency.node, boundaryDependenciesMessage(options, description, evaluation))
  }
}

func parseBoundaryDependenciesOptions(raw json.RawMessage) (boundaryDependenciesOptions, error) {
  options := boundaryDependenciesOptions{Default: "disallow"}
  if len(raw) == 0 {
    return options, nil
  }
  reader := &boundaryOptionReader{}
  object := reader.object(
    raw,
    "",
    "elements",
    "policies",
    "rules",
    "default",
    "message",
    "checkAllOrigins",
    "checkUnknownLocals",
    "checkInternals",
  )
  if object.has("default") {
    options.Default = object.text("default")
    if options.Default != "allow" && options.Default != "disallow" {
      reader.fail("option %q must be %q or %q", "default", "allow", "disallow")
    }
  }
  options.Message = object.text("message")
  options.CheckAllOrigins = object.flag("checkAllOrigins")
  options.CheckUnknownLocals = object.flag("checkUnknownLocals")
  options.CheckInternals = object.flag("checkInternals")
  for index, entry := range object.array("elements") {
    options.Elements = append(options.Elements, reader.element(entry, fmt.Sprintf("elements[%d]", index)))
  }
  if object.has("policies") && object.has("rules") {
    reader.fail("options %q and %q cannot be combined", "policies", "rules")
  }
  for _, key := range []string{"policies", "rules"} {
    for index, entry := range object.array(key) {
      options.Policies = append(options.Policies, reader.policy(entry, fmt.Sprintf("%s[%d]", key, index)))
    }
  }
  return options, reader.err
}

// boundaryOptionReader decodes the options of boundaries/dependencies. It keeps
// the first error, and what it answers after one is not used.
type boundaryOptionReader struct{ err error }

func (r *boundaryOptionReader) fail(format string, arguments ...any) {
  if r.err == nil {
    r.err = fmt.Errorf(format, arguments...)
  }
}

// boundaryOptionObject is one object of the options. path names it in an error
// and is empty for the options themselves.
type boundaryOptionObject struct {
  reader *boundaryOptionReader
  path   string
  fields map[string]json.RawMessage
}

func (r *boundaryOptionReader) object(raw json.RawMessage, path string, known ...string) boundaryOptionObject {
  fields, err := ruleOptionMembers(raw)
  if err != nil {
    r.fail("%s must be an object", cmp.Or(path, "options"))
  }
  for _, name := range slices.Sorted(maps.Keys(fields)) {
    if slices.Contains(known, name) {
      continue
    }
    if path == "" {
      r.fail("unknown option %q", name)
    } else {
      r.fail("%s: unknown option %q", path, name)
    }
  }
  return boundaryOptionObject{reader: r, path: path, fields: fields}
}

func (o boundaryOptionObject) has(field string) bool {
  _, present := o.fields[field]
  return present
}

func (o boundaryOptionObject) nameOf(field string) string {
  if o.path == "" {
    return field
  }
  return o.path + "." + field
}

// read hands the value of a field to the reader of its type. An absent field
// leaves what the reader writes to as it is.
func (o boundaryOptionObject) read(field string, read func(json.RawMessage) error) {
  if raw, present := o.fields[field]; present {
    if err := read(raw); err != nil {
      o.reader.fail("%s must be %w", o.nameOf(field), err)
    }
  }
}

// text returns an empty text for a field that is absent or null.
func (o boundaryOptionObject) text(field string) (value string) {
  o.read(field, nullIsAbsent(textOption(&value)))
  return value
}

// flag returns false for a field that is absent or null.
func (o boundaryOptionObject) flag(field string) (value bool) {
  o.read(field, nullIsAbsent(booleanOption(&value)))
  return value
}

// optionalFlag returns nil for an absent field.
func (o boundaryOptionObject) optionalFlag(field string) *bool {
  if !o.has(field) {
    return nil
  }
  value := o.flag(field)
  return &value
}

func (o boundaryOptionObject) array(field string) (entries []json.RawMessage) {
  o.read(field, ruleOptionValue(&entries, "an array"))
  return entries
}

// list reads one text or several that all differ. None of them may be empty, and
// a null among them counts as an empty one.
func (o boundaryOptionObject) list(field string) boundaryStringList {
  raw, present := o.fields[field]
  if !present {
    return nil
  }
  name, text := o.nameOf(field), ""
  if textOption(&text)(raw) == nil {
    if text == "" {
      o.reader.fail("%s must not be empty", name)
    }
    return boundaryStringList{text}
  }
  var entries []json.RawMessage
  if ruleOptionValue(&entries, "an array")(raw) != nil {
    o.reader.fail("%s must be a string or array of strings", name)
  }
  if len(entries) == 0 {
    o.reader.fail("%s must not be empty", name)
  }
  values := make(boundaryStringList, len(entries))
  for index, entry := range entries {
    if err := nullIsAbsent(textOption(&values[index]))(entry); err != nil {
      o.reader.fail("%s[%d] must be %w", name, index, err)
    }
    if values[index] == "" {
      o.reader.fail("%s[%d] must not be empty", name, index)
    }
    if slices.Contains(values[:index], values[index]) {
      o.reader.fail("%s contains duplicate value %q", name, values[index])
    }
  }
  return values
}

func (r *boundaryOptionReader) element(raw json.RawMessage, path string) boundaryElement {
  object := r.object(raw, path, "type", "pattern", "entry", "private")
  element := boundaryElement{
    Type:    object.text("type"),
    Pattern: object.text("pattern"),
    Entry:   object.list("entry"),
    Private: object.list("private"),
  }
  if element.Type == "" || element.Pattern == "" {
    r.fail("%s requires non-empty %q and %q", path, "type", "pattern")
  }
  return element
}

func (r *boundaryOptionReader) policy(raw json.RawMessage, path string) boundaryDependenciesPolicy {
  object := r.object(raw, path, "from", "to", "dependency", "allow", "disallow", "importKind", "message")
  policy := boundaryDependenciesPolicy{
    From:       object.entities("from"),
    To:         object.entities("to"),
    Dependency: object.dependencies("dependency"),
    Allow:      object.effects("allow"),
    Disallow:   object.effects("disallow"),
    ImportKind: object.text("importKind"),
    Message:    object.text("message"),
  }
  if len(policy.Allow) == 0 && len(policy.Disallow) == 0 {
    r.fail("%s requires at least one of %q or %q", path, "allow", "disallow")
  }
  if object.has("importKind") && !boundaryDependenciesValidKind(policy.ImportKind) {
    r.fail("%s must be %q, %q, or %q", object.nameOf("importKind"), "value", "type", "typeof")
  }
  return policy
}

// each hands visit the entries of a field that takes one selector or an array of
// them, each with its path.
func (o boundaryOptionObject) each(field string, visit func(raw json.RawMessage, path string)) {
  var walk func(raw json.RawMessage, path string)
  walk = func(raw json.RawMessage, path string) {
    var entries []json.RawMessage
    if ruleOptionValue(&entries, "an array")(raw) != nil {
      visit(raw, path)
      return
    }
    if len(entries) == 0 {
      o.reader.fail("%s must not be empty", path)
    }
    for index, entry := range entries {
      walk(entry, fmt.Sprintf("%s[%d]", path, index))
    }
  }
  if raw, present := o.fields[field]; present {
    walk(raw, o.nameOf(field))
  }
}

func (o boundaryOptionObject) entities(field string) []boundaryDependenciesEntitySelector {
  var selectors []boundaryDependenciesEntitySelector
  o.each(field, func(raw json.RawMessage, path string) {
    selectors = append(selectors, o.reader.entity(raw, path))
  })
  return selectors
}

func (r *boundaryOptionReader) entity(raw json.RawMessage, path string) boundaryDependenciesEntitySelector {
  var name string
  if textOption(&name)(raw) == nil {
    if name == "" {
      r.fail("%s must not be empty", path)
    }
    return boundaryDependenciesEntitySelector{Types: boundaryStringList{name}}
  }
  if raw[0] == '{' {
    object := r.object(raw, path, "type", "origin", "source", "path", "entry", "private", "unknown")
    return boundaryDependenciesEntitySelector{
      Types:   object.list("type"),
      Origins: object.list("origin"),
      Sources: object.list("source"),
      Paths:   object.list("path"),
      Entry:   object.optionalFlag("entry"),
      Private: object.optionalFlag("private"),
      Unknown: object.optionalFlag("unknown"),
    }
  }
  r.fail("%s must be a string, object, or array of selectors", path)
  return boundaryDependenciesEntitySelector{}
}

func (o boundaryOptionObject) dependencies(field string) []boundaryDependenciesInfoSelector {
  var selectors []boundaryDependenciesInfoSelector
  o.each(field, func(raw json.RawMessage, path string) {
    object := o.reader.object(raw, path, "kind", "source", "nodeKind", "specifiers")
    selector := boundaryDependenciesInfoSelector{
      Kinds:      object.list("kind"),
      Sources:    object.list("source"),
      NodeKinds:  object.list("nodeKind"),
      Specifiers: object.list("specifiers"),
    }
    for _, kind := range selector.Kinds {
      if kind != "*" && !boundaryDependenciesValidKind(kind) {
        o.reader.fail("%s contains unsupported value %q", object.nameOf("kind"), kind)
      }
    }
    selectors = append(selectors, selector)
  })
  return selectors
}

// effects reads what a policy allows or rejects. A bare entity selects the
// imported file in a policy with `from`, and the importing one otherwise.
func (o boundaryOptionObject) effects(field string) []boundaryDependenciesSelector {
  var selectors []boundaryDependenciesSelector
  o.each(field, func(raw json.RawMessage, path string) {
    // An entity may be a name, which has no members.
    edge, _ := ruleOptionMembers(raw)
    selector := boundaryDependenciesSelector{}
    if edge["from"] != nil || edge["to"] != nil || edge["dependency"] != nil {
      object := o.reader.object(raw, path, "from", "to", "dependency")
      selector.From = object.entities("from")
      selector.To = object.entities("to")
      selector.Dependency = object.dependencies("dependency")
    } else if entity := o.reader.entity(raw, path); o.has("from") {
      selector.To = []boundaryDependenciesEntitySelector{entity}
    } else {
      selector.From = []boundaryDependenciesEntitySelector{entity}
    }
    selectors = append(selectors, selector)
  })
  return selectors
}

func describeBoundaryDependency(
  ctx *Context,
  decoded decodedBoundaryDependenciesOptions,
  source *boundaryFile,
  dependency boundaryDependency,
) boundaryDependenciesDescription {
  from := boundaryDependenciesEntityFromFile(ctx, source, string(ctx.File.FileName()), "local")
  from.File = string(ctx.File.FileName())
  resolvedPath, resolved := resolveBoundaryDependencyPath(ctx, dependency)
  if dependency.relative || resolved {
    if !resolved {
      resolvedPath = filepath.Clean(filepath.Join(filepath.Dir(string(ctx.File.FileName())), filepath.FromSlash(dependency.specifier)))
    }
    target := classifyBoundaryFileCached(ctx, decoded.compiled, resolvedPath)
    to := boundaryDependenciesEntityFromFile(ctx, target, resolvedPath, "local")
    to.Source = dependency.specifier
    to.Unknown = target == nil
    return boundaryDependenciesDescription{
      From:       from,
      To:         to,
      Dependency: dependency,
      Internal:   target != nil && sameBoundaryElement(source, target),
    }
  }

  origin := boundaryDependenciesOrigin(dependency.specifier)
  return boundaryDependenciesDescription{
    From: from,
    To: boundaryDependenciesEntity{
      Origin: origin,
      Source: dependency.specifier,
      Path:   dependency.specifier,
    },
    Dependency: dependency,
  }
}

func boundaryDependenciesEntityFromFile(ctx *Context, file *boundaryFile, path, origin string) boundaryDependenciesEntity {
  entity := boundaryDependenciesEntity{
    Origin: origin,
    Source: normalizeBoundaryPath(path),
  }
  if file == nil {
    entity.Path = boundaryDisplayPath(ctx, path)
    return entity
  }
  entity.Type = file.Type
  entity.Path = file.LocalPath
  entity.Entry = matchBoundaryElementLocalPattern(file.Entry, file)
  entity.Private = matchBoundaryElementLocalPattern(file.Private, file)
  return entity
}

// resolveBoundaryDependencyPath returns the file of the project that a dependency
// names. The Program knows more places for a relative one than its folder.
func resolveBoundaryDependencyPath(ctx *Context, dependency boundaryDependency) (string, bool) {
  if dependency.relative {
    if path, ok := ctx.moduleFile(dependency.node); ok {
      return path, true
    }
  }
  return resolveBoundaryModule(ctx, dependency)
}

func boundaryDependenciesOrigin(specifier string) string {
  // The prefix may name a module of a newer Node.
  if strings.HasPrefix(specifier, "node:") || isNodeModule(specifier) {
    return "core"
  }
  return "external"
}

func evaluateBoundaryDependencies(
  options boundaryDependenciesOptions,
  description boundaryDependenciesDescription,
) boundaryDependenciesEvaluation {
  evaluation := boundaryDependenciesEvaluation{
    allowed:     options.Default == "allow",
    policyIndex: -1,
  }
  for index := range options.Policies {
    policy := &options.Policies[index]
    if !boundaryDependenciesEntitiesMatch(policy.From, description.From) ||
      !boundaryDependenciesEntitiesMatch(policy.To, description.To) ||
      !boundaryDependenciesInfoMatches(policy.Dependency, description.Dependency) {
      continue
    }
    if boundaryDependenciesEffectsMatch(policy, policy.Disallow, description) {
      evaluation.allowed = false
      evaluation.policyIndex = index
      evaluation.policy = policy
      continue
    }
    if boundaryDependenciesEffectsMatch(policy, policy.Allow, description) {
      evaluation.allowed = true
      evaluation.policyIndex = index
      evaluation.policy = policy
    }
  }
  return evaluation
}

func boundaryDependenciesEffectsMatch(
  policy *boundaryDependenciesPolicy,
  selectors []boundaryDependenciesSelector,
  description boundaryDependenciesDescription,
) bool {
  for _, selector := range selectors {
    if !boundaryDependenciesEntitiesMatch(selector.From, description.From) ||
      !boundaryDependenciesEntitiesMatch(selector.To, description.To) ||
      !boundaryDependenciesInfoMatches(selector.Dependency, description.Dependency) {
      continue
    }
    if policy.ImportKind != "" &&
      !boundaryDependenciesInfoHasKind(policy.Dependency) &&
      !boundaryDependenciesInfoHasKind(selector.Dependency) &&
      policy.ImportKind != description.Dependency.kind {
      continue
    }
    return true
  }
  return false
}

func boundaryDependenciesEntitiesMatch(selectors []boundaryDependenciesEntitySelector, entity boundaryDependenciesEntity) bool {
  if len(selectors) == 0 {
    return true
  }
  for _, selector := range selectors {
    if boundaryDependenciesEntityMatches(selector, entity) {
      return true
    }
  }
  return false
}

func boundaryDependenciesEntityMatches(selector boundaryDependenciesEntitySelector, entity boundaryDependenciesEntity) bool {
  if len(selector.Types) > 0 && !matchAnyBoundaryPattern(selector.Types, entity.Type) {
    return false
  }
  if len(selector.Origins) > 0 && !matchAnyBoundaryPattern(selector.Origins, entity.Origin) {
    return false
  }
  if len(selector.Sources) > 0 && !matchAnyBoundaryPattern(
    selector.Sources,
    entity.Source,
    boundaryPackageName(entity.Source),
  ) && (entity.File == "" || !matchAnyBoundaryPattern(selector.Sources, boundaryPathCandidates(entity.File)...)) {
    return false
  }
  if len(selector.Paths) > 0 && !matchAnyBoundaryPattern(selector.Paths, entity.Path) {
    return false
  }
  if selector.Entry != nil && *selector.Entry != entity.Entry {
    return false
  }
  if selector.Private != nil && *selector.Private != entity.Private {
    return false
  }
  if selector.Unknown != nil && *selector.Unknown != entity.Unknown {
    return false
  }
  return true
}

func boundaryDependenciesInfoMatches(selectors []boundaryDependenciesInfoSelector, dependency boundaryDependency) bool {
  if len(selectors) == 0 {
    return true
  }
  for _, selector := range selectors {
    if len(selector.Kinds) > 0 && !matchAnyBoundaryPattern(selector.Kinds, dependency.kind) {
      continue
    }
    if len(selector.Sources) > 0 && !matchAnyBoundaryPattern(
      selector.Sources,
      dependency.specifier,
      boundaryPackageName(dependency.specifier),
    ) {
      continue
    }
    if len(selector.NodeKinds) > 0 && !matchAnyBoundaryPattern(selector.NodeKinds, dependency.nodeKind) {
      continue
    }
    if len(selector.Specifiers) > 0 && !matchAnyBoundaryPattern(selector.Specifiers, dependency.specifiers...) {
      continue
    }
    return true
  }
  return false
}

func boundaryDependenciesInfoHasKind(selectors []boundaryDependenciesInfoSelector) bool {
  for _, selector := range selectors {
    if len(selector.Kinds) > 0 {
      return true
    }
  }
  return false
}

func boundaryDependenciesMessage(
  options boundaryDependenciesOptions,
  description boundaryDependenciesDescription,
  evaluation boundaryDependenciesEvaluation,
) string {
  custom := options.Message
  if evaluation.policy != nil && evaluation.policy.Message != "" {
    custom = evaluation.policy.Message
  }
  if custom != "" {
    return boundaryDependenciesRenderMessage(custom, description, evaluation.policyIndex)
  }
  from := boundaryDependenciesEntityLabel(description.From)
  to := boundaryDependenciesEntityLabel(description.To)
  if evaluation.policyIndex >= 0 {
    return fmt.Sprintf("Dependency from %s to %s is not allowed by policy at index %d.", from, to, evaluation.policyIndex)
  }
  return fmt.Sprintf("There is no policy allowing dependencies from %s to %s.", from, to)
}

func boundaryDependenciesEntityLabel(entity boundaryDependenciesEntity) string {
  switch entity.Origin {
  case "external", "core":
    return fmt.Sprintf("%s module %q", entity.Origin, entity.Source)
  }
  if entity.Unknown {
    return fmt.Sprintf("unknown local target %q", entity.Source)
  }
  return fmt.Sprintf("boundary element %q", entity.Type)
}

func boundaryDependenciesRenderMessage(
  message string,
  description boundaryDependenciesDescription,
  policyIndex int,
) string {
  return strings.NewReplacer(
    "{{from.type}}", description.From.Type,
    "{{from.path}}", description.From.Path,
    "{{from.origin}}", description.From.Origin,
    "{{to.type}}", description.To.Type,
    "{{to.path}}", description.To.Path,
    "{{to.origin}}", description.To.Origin,
    "{{dependency.source}}", description.Dependency.specifier,
    "{{dependency.kind}}", description.Dependency.kind,
    "{{dependency.nodeKind}}", description.Dependency.nodeKind,
    "{{policy.index}}", fmt.Sprintf("%d", policyIndex),
  ).Replace(message)
}

func boundaryDependenciesValidKind(kind string) bool {
  return kind == "value" || kind == "type" || kind == "typeof"
}
