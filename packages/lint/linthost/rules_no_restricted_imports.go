// noRestrictedImports enforces the exact paths and path patterns supplied by
// the user. With no options it is a no-op: the rule contains no project policy
// of its own.
//
// The option surface mirrors ESLint's current core rule, including positional
// path entries, the {paths, patterns} object form, import-name restrictions,
// custom messages, case sensitivity, regular-expression patterns, and
// type-only exemptions.
// https://eslint.org/docs/latest/rules/no-restricted-imports
package linthost

import (
  "bytes"
  "encoding/json"
  "errors"
  "fmt"
  "regexp"
  "slices"
  "strings"
  "unicode"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noRestrictedImports struct{ optionsRule }

type noRestrictedImportsOptions struct {
  paths    []noRestrictedImportsPath
  patterns []noRestrictedImportsPattern
}

// noRestrictedImportsNameControl holds the options on imported names. An absent
// one is nil, while an empty list still restricts.
type noRestrictedImportsNameControl struct {
  importNames            []string
  allowImportNames       []string
  importNamePattern      *regexp.Regexp
  allowImportNamePattern *regexp.Regexp
}

type noRestrictedImportsPath struct {
  name             string
  message          string
  allowTypeImports bool
  names            noRestrictedImportsNameControl
}

type noRestrictedImportsPattern struct {
  group            []noRestrictedImportsGlob
  expression       *regexp.Regexp
  message          string
  allowTypeImports bool
  names            noRestrictedImportsNameControl
}

type noRestrictedImportsGlob struct {
  expression    *regexp.Regexp
  negated       bool
  directoryOnly bool
}

type noRestrictedImportsReference struct {
  source        string
  sourceNode    *shimast.Node
  names         []importedName
  wholeTypeOnly bool
}

func (noRestrictedImports) Name() string { return "no-restricted-imports" }
func (noRestrictedImports) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindImportDeclaration,
    shimast.KindExportDeclaration,
    shimast.KindImportEqualsDeclaration,
  }
}

var noRestrictedImportsOptionsCache = newRuleOptionsCache(parseNoRestrictedImportsOptions)

func (noRestrictedImports) ValidateOptions(raw json.RawMessage) error {
  _, err := noRestrictedImportsOptionsCache.get(raw)
  return err
}

func (noRestrictedImports) Check(ctx *Context, node *shimast.Node) {
  options, _ := noRestrictedImportsOptionsCache.getForContext(ctx)
  if len(options.paths) == 0 && len(options.patterns) == 0 {
    return
  }
  reference, ok := noRestrictedImportsReferenceOf(ctx.File, node)
  if !ok {
    return
  }

  for _, restricted := range options.paths {
    if reference.source == restricted.name {
      reportNoRestrictedImportsPath(ctx, reference, restricted)
    }
  }
  for _, restricted := range options.patterns {
    if restricted.matches(reference.source) {
      reportNoRestrictedImportsPattern(ctx, reference, restricted)
    }
  }
}

func parseNoRestrictedImportsOptions(raw json.RawMessage) (noRestrictedImportsOptions, error) {
  var options noRestrictedImportsOptions
  raw = bytes.TrimSpace(raw)
  if len(raw) == 0 {
    return options, nil
  }

  var paths, patterns []json.RawMessage
  switch raw[0] {
  case '"':
    var name string
    if textOption(&name)(raw) != nil {
      return options, errors.New(`option "path" must be a string`)
    }
    options.paths = append(options.paths, noRestrictedImportsPath{name: name})
    return options, nil
  case '{':
    members, err := ruleOptionMembers(raw)
    if err != nil {
      return options, err
    }
    if len(members) != 0 && members["paths"] == nil && members["patterns"] == nil {
      path, err := parseNoRestrictedImportsPathObject(raw)
      if err != nil {
        return options, err
      }
      options.paths = append(options.paths, path)
      return options, nil
    }
    if err := readRuleObject(raw, map[string]func(json.RawMessage) error{
      "paths":    ruleOptionValue(&paths, "an array"),
      "patterns": ruleOptionValue(&patterns, "an array"),
    }); err != nil {
      return options, err
    }
  case '[':
    if ruleOptionValue(&paths, "an array")(raw) != nil {
      return options, errors.New(`option "paths" must be an array`)
    }
  default:
    return options, errors.New(`options must be path entries or an object with "paths" and/or "patterns"`)
  }

  var err error
  if options.paths, err = parseNoRestrictedImportsPaths(paths); err != nil {
    return options, err
  }
  options.patterns, err = parseNoRestrictedImportsPatterns(patterns)
  return options, err
}

func parseNoRestrictedImportsPaths(entries []json.RawMessage) ([]noRestrictedImportsPath, error) {
  if err := noRestrictedImportsRequireUnique(entries, "paths"); err != nil {
    return nil, err
  }
  paths := make([]noRestrictedImportsPath, 0, len(entries))
  for index, raw := range entries {
    var name string
    if textOption(&name)(raw) == nil {
      paths = append(paths, noRestrictedImportsPath{name: name})
      continue
    }
    if raw[0] != '{' {
      return nil, fmt.Errorf("paths[%d] must be a string or object", index)
    }
    path, err := parseNoRestrictedImportsPathObject(raw)
    if err != nil {
      return nil, fmt.Errorf("paths[%d]: %w", index, err)
    }
    paths = append(paths, path)
  }
  return paths, nil
}

func parseNoRestrictedImportsPathObject(raw json.RawMessage) (noRestrictedImportsPath, error) {
  var path noRestrictedImportsPath
  var name, message *string
  if err := readRuleObject(raw, map[string]func(json.RawMessage) error{
    "name":             ruleOptionValue(&name, "a string"),
    "message":          ruleOptionValue(&message, "a string"),
    "importNames":      textListOption(&path.names.importNames),
    "allowImportNames": textListOption(&path.names.allowImportNames),
    "allowTypeImports": booleanOption(&path.allowTypeImports),
  }); err != nil {
    return path, describeNoRestrictedImportsError(err)
  }
  if name == nil {
    return path, errors.New(`path object requires "name"`)
  }
  path.name = *name
  var err error
  if path.message, err = noRestrictedImportsMessageOf(message); err != nil {
    return path, err
  }
  return path, path.names.validateCombinations()
}

func parseNoRestrictedImportsPatterns(entries []json.RawMessage) ([]noRestrictedImportsPattern, error) {
  if len(entries) == 0 {
    return nil, nil
  }
  if err := noRestrictedImportsRequireUnique(entries, "patterns"); err != nil {
    return nil, err
  }
  if entries[0][0] == '"' {
    group := make([]string, len(entries))
    for index, raw := range entries {
      if err := textOption(&group[index])(raw); err != nil {
        return nil, fmt.Errorf(`patterns must contain only strings or only objects: option "patterns[%d]" must be %w`, index, err)
      }
    }
    return []noRestrictedImportsPattern{{group: noRestrictedImportsCompileGlobGroup(group, false)}}, nil
  }
  if entries[0][0] != '{' {
    return nil, errors.New("patterns[0] must be a string or object")
  }

  patterns := make([]noRestrictedImportsPattern, 0, len(entries))
  for index, raw := range entries {
    if raw[0] != '{' {
      return nil, fmt.Errorf("patterns must contain only strings or only objects: patterns[%d] must be an object", index)
    }
    pattern, err := parseNoRestrictedImportsPatternObject(raw)
    if err != nil {
      return nil, fmt.Errorf("patterns[%d]: %w", index, err)
    }
    patterns = append(patterns, pattern)
  }
  return patterns, nil
}

func parseNoRestrictedImportsPatternObject(raw json.RawMessage) (noRestrictedImportsPattern, error) {
  var pattern noRestrictedImportsPattern
  var group []string
  var expression, message, importNamePattern, allowImportNamePattern *string
  caseSensitive := false
  if err := readRuleObject(raw, map[string]func(json.RawMessage) error{
    "group":                  uniqueTextListOption(&group),
    "regex":                  ruleOptionValue(&expression, "a string"),
    "message":                ruleOptionValue(&message, "a string"),
    "caseSensitive":          booleanOption(&caseSensitive),
    "importNames":            uniqueTextListOption(&pattern.names.importNames),
    "allowImportNames":       uniqueTextListOption(&pattern.names.allowImportNames),
    "importNamePattern":      ruleOptionValue(&importNamePattern, "a string"),
    "allowImportNamePattern": ruleOptionValue(&allowImportNamePattern, "a string"),
    "allowTypeImports":       booleanOption(&pattern.allowTypeImports),
  }); err != nil {
    return pattern, describeNoRestrictedImportsError(err)
  }
  if (group != nil) == (expression != nil) {
    return pattern, errors.New(`pattern object must contain exactly one of "group" or "regex"`)
  }
  for _, list := range []struct {
    name   string
    values []string
  }{
    {"group", group},
    {"importNames", pattern.names.importNames},
    {"allowImportNames", pattern.names.allowImportNames},
  } {
    if list.values != nil && len(list.values) == 0 {
      return pattern, fmt.Errorf("option %q must contain at least one string", list.name)
    }
  }
  pattern.group = noRestrictedImportsCompileGlobGroup(group, caseSensitive)
  var err error
  if pattern.message, err = noRestrictedImportsMessageOf(message); err != nil {
    return pattern, err
  }
  for _, option := range []struct {
    name          string
    expression    *string
    caseSensitive bool
    out           **regexp.Regexp
  }{
    {"regex", expression, caseSensitive, &pattern.expression},
    {"importNamePattern", importNamePattern, true, &pattern.names.importNamePattern},
    {"allowImportNamePattern", allowImportNamePattern, true, &pattern.names.allowImportNamePattern},
  } {
    if option.expression == nil {
      continue
    }
    if *option.out, err = noRestrictedImportsCompileRegexp(*option.expression, option.caseSensitive); err != nil {
      return pattern, fmt.Errorf("option %q must be a valid regular expression: %w", option.name, err)
    }
  }
  return pattern, pattern.names.validateCombinations()
}

// describeNoRestrictedImportsError puts the place of a wrong entry of a list
// between the quotes of its option.
func describeNoRestrictedImportsError(err error) error {
  refused := err.(*ruleOptionError)
  switch cause := refused.cause.(type) {
  case *optionMismatch:
    if strings.HasPrefix(cause.expected, "an array") {
      return fmt.Errorf("option %q must be an array", refused.name)
    }
  case *listEntryError:
    if cause.problem == listEntryIsNoText {
      return fmt.Errorf(`option "%s[%d]" must be a string`, refused.name, cause.index)
    }
  }
  return err
}

// noRestrictedImportsMessageOf returns the message of an entry, which may be
// absent but not empty.
func noRestrictedImportsMessageOf(message *string) (string, error) {
  if message == nil {
    return "", nil
  }
  if *message == "" {
    return "", errors.New(`option "message" must not be empty`)
  }
  return *message, nil
}

func (control noRestrictedImportsNameControl) validateCombinations() error {
  importNames, allowImportNames := control.importNames != nil, control.allowImportNames != nil
  importNamePattern, allowImportNamePattern := control.importNamePattern != nil, control.allowImportNamePattern != nil
  for _, pair := range []struct {
    left, right string
    both        bool
  }{
    {"importNames", "allowImportNames", importNames && allowImportNames},
    {"importNamePattern", "allowImportNamePattern", importNamePattern && allowImportNamePattern},
    {"importNames", "allowImportNamePattern", importNames && allowImportNamePattern},
    {"importNamePattern", "allowImportNames", importNamePattern && allowImportNames},
    {"allowImportNames", "allowImportNamePattern", allowImportNames && allowImportNamePattern},
  } {
    if pair.both {
      return fmt.Errorf("options %q and %q cannot be combined", pair.left, pair.right)
    }
  }
  return nil
}

func noRestrictedImportsRequireUnique(entries []json.RawMessage, name string) error {
  seen := make(map[string]struct{}, len(entries))
  for index, raw := range entries {
    // The order of the keys of an object makes no other entry.
    var value any
    _ = json.Unmarshal(raw, &value)
    canonical, _ := json.Marshal(value)
    key := string(canonical)
    if _, duplicate := seen[key]; duplicate {
      return fmt.Errorf("option %q contains a duplicate entry at index %d", name, index)
    }
    seen[key] = struct{}{}
  }
  return nil
}

func noRestrictedImportsCompileRegexp(expression string, caseSensitive bool) (*regexp.Regexp, error) {
  if !caseSensitive {
    expression = "(?i:" + expression + ")"
  }
  return regexp.Compile(expression)
}

func noRestrictedImportsCompileGlobGroup(patterns []string, caseSensitive bool) []noRestrictedImportsGlob {
  group := make([]noRestrictedImportsGlob, 0, len(patterns))
  for _, pattern := range patterns {
    if compiled, active := noRestrictedImportsCompileGlob(pattern, caseSensitive); active {
      group = append(group, compiled)
    }
  }
  return group
}

// noRestrictedImportsCompileGlob returns false for a line that names nothing in
// a gitignore file: an empty one, a comment, a bare `!` or `/`, or one that ends
// in a backslash with nothing to escape.
func noRestrictedImportsCompileGlob(raw string, caseSensitive bool) (noRestrictedImportsGlob, bool) {
  var glob noRestrictedImportsGlob
  pattern := noRestrictedImportsTrimPattern(strings.TrimPrefix(raw, "\uFEFF"))
  if strings.HasPrefix(pattern, "#") {
    return glob, false
  }
  if strings.HasPrefix(pattern, `\#`) || strings.HasPrefix(pattern, `\!`) {
    pattern = pattern[1:]
  } else {
    pattern, glob.negated = strings.CutPrefix(pattern, "!")
  }
  pattern, glob.directoryOnly = strings.CutSuffix(pattern, "/")
  pattern, rooted := strings.CutPrefix(pattern, "/")
  backslashes := len(pattern) - len(strings.TrimRight(pattern, `\`))
  if pattern == "" || backslashes%2 == 1 {
    return glob, false
  }
  start := `^`
  if !rooted && !strings.Contains(pattern, "/") {
    start = `(^|/)`
  }
  if !caseSensitive {
    start = `(?i)` + start
  }
  glob.expression = regexp.MustCompile(start + noRestrictedImportsGlobRegexp(pattern, rooted) + `$`)
  return glob, true
}

func noRestrictedImportsTrimPattern(pattern string) string {
  runes := []rune(pattern)
  for len(runes) > 0 && unicode.IsSpace(runes[len(runes)-1]) {
    slashCount := 0
    for index := len(runes) - 2; index >= 0 && runes[index] == '\\'; index-- {
      slashCount++
    }
    if slashCount%2 == 1 {
      runes = append(runes[:len(runes)-2], runes[len(runes)-1])
      break
    }
    runes = runes[:len(runes)-1]
  }
  return string(runes)
}

// noRestrictedImportsNoMatch is an expression that no text matches.
const noRestrictedImportsNoMatch = `(?:\b\B)`

func noRestrictedImportsGlobRegexp(pattern string, rooted bool) string {
  runes := []rune(pattern)
  var expression strings.Builder
  for index := 0; index < len(runes); index++ {
    current := runes[index]
    switch current {
    case '\\':
      index++
      expression.WriteString(regexp.QuoteMeta(string(runes[index])))
    case '*':
      start := index
      for index+1 < len(runes) && runes[index+1] == '*' {
        index++
      }
      count := index - start + 1
      previousSlash := start > 0 && runes[start-1] == '/'
      nextSlash := index+1 < len(runes) && runes[index+1] == '/'
      if count == 2 && nextSlash && (start == 0 || previousSlash) {
        index++
        expression.WriteString(`(?:[^/]+/)*`)
      } else if count == 2 && previousSlash && index == len(runes)-1 {
        expression.WriteString(`.+`)
      } else if count == 1 && index == len(runes)-1 && (previousSlash || (rooted && start == 0)) {
        expression.WriteString(`[^/]+`)
      } else {
        expression.WriteString(`[^/]*`)
      }
    case '?':
      expression.WriteString(`[^/]`)
    case '[':
      closeIndex := index + 1
      for closeIndex < len(runes) && runes[closeIndex] != ']' {
        closeIndex++
      }
      if closeIndex == len(runes) {
        // A bracket that never closes matches nothing, like the rest behind it.
        expression.WriteString(noRestrictedImportsNoMatch)
        return expression.String()
      }
      class := string(runes[index+1 : closeIndex])
      if strings.HasPrefix(class, "!") {
        class = "^/" + class[1:]
      } else if strings.HasPrefix(class, "^") {
        class = `\^` + class[1:]
      }
      characterClass := "[" + class + "]"
      if _, err := regexp.Compile(characterClass); err != nil {
        // Gitignore accepts malformed or descending ranges as patterns and
        // treats an unusable range as non-matching instead of rejecting the
        // entire configuration.
        expression.WriteString(noRestrictedImportsNoMatch)
      } else {
        expression.WriteString(characterClass)
      }
      index = closeIndex
    default:
      expression.WriteString(regexp.QuoteMeta(string(current)))
    }
  }
  return expression.String()
}

func (pattern noRestrictedImportsPattern) matches(source string) bool {
  if pattern.expression != nil {
    return pattern.expression.MatchString(source)
  }
  for offset := 0; ; {
    slash := strings.IndexByte(source[offset:], '/')
    var candidate string
    directory := false
    if slash >= 0 {
      end := offset + slash
      candidate = source[:end]
      directory = true
      offset = end + 1
    } else {
      candidate = source
    }
    ignored := false
    for _, glob := range pattern.group {
      if glob.directoryOnly && !directory {
        continue
      }
      if glob.expression.MatchString(candidate) {
        ignored = !glob.negated
      }
    }
    if ignored {
      return true
    }
    if !directory {
      break
    }
  }
  return false
}

func noRestrictedImportsReferenceOf(file *shimast.SourceFile, node *shimast.Node) (noRestrictedImportsReference, bool) {
  var reference noRestrictedImportsReference
  switch node.Kind {
  case shimast.KindImportDeclaration:
    declaration := node.AsImportDeclaration()
    reference.sourceNode = declaration.ModuleSpecifier
    reference.names, reference.wholeTypeOnly = importedNamesOf(declaration)
  case shimast.KindExportDeclaration:
    declaration := node.AsExportDeclaration()
    if declaration.ModuleSpecifier == nil {
      return reference, false
    }
    reference.sourceNode = declaration.ModuleSpecifier
    reference.names, reference.wholeTypeOnly = reexportedNamesOf(file, node, declaration)
  case shimast.KindImportEqualsDeclaration:
    declaration := node.AsImportEqualsDeclaration()
    if declaration.ModuleReference.Kind != shimast.KindExternalModuleReference {
      return reference, false
    }
    reference.sourceNode = declaration.ModuleReference.Expression()
    reference.wholeTypeOnly = declaration.IsTypeOnly
  }
  reference.source = stringLiteralText(reference.sourceNode)
  return reference, true
}

func reportNoRestrictedImportsPath(ctx *Context, reference noRestrictedImportsReference, restricted noRestrictedImportsPath) {
  if restricted.allowTypeImports && reference.wholeTypeOnly {
    return
  }
  if !restricted.names.hasRestrictions() {
    message := fmt.Sprintf("'%s' import is restricted from being used.", reference.source)
    ctx.Report(reference.sourceNode, noRestrictedImportsCustomMessage(message, restricted.message))
    return
  }
  reportNoRestrictedImportsNames(ctx, reference, restricted.names, restricted.message, false, restricted.allowTypeImports)
}

func reportNoRestrictedImportsPattern(ctx *Context, reference noRestrictedImportsReference, restricted noRestrictedImportsPattern) {
  if restricted.allowTypeImports && reference.wholeTypeOnly {
    return
  }
  if !restricted.names.hasRestrictions() {
    message := fmt.Sprintf("'%s' import is restricted from being used by a pattern.", reference.source)
    ctx.Report(reference.sourceNode, noRestrictedImportsCustomMessage(message, restricted.message))
    return
  }
  reportNoRestrictedImportsNames(ctx, reference, restricted.names, restricted.message, true, restricted.allowTypeImports)
}

func (control noRestrictedImportsNameControl) hasRestrictions() bool {
  return control.importNames != nil || control.allowImportNames != nil ||
    control.importNamePattern != nil || control.allowImportNamePattern != nil
}

func reportNoRestrictedImportsNames(
  ctx *Context,
  reference noRestrictedImportsReference,
  control noRestrictedImportsNameControl,
  customMessage string,
  pattern bool,
  allowTypeImports bool,
) {
  for _, imported := range reference.names {
    if allowTypeImports && imported.typeOnly {
      continue
    }
    if imported.name == "*" {
      message := noRestrictedImportsNamespaceMessage(reference.source, control, pattern)
      imported.report(ctx, noRestrictedImportsCustomMessage(message, customMessage))
      continue
    }
    restricted := slices.Contains(control.importNames, imported.name)
    restricted = restricted || (control.importNamePattern != nil && control.importNamePattern.MatchString(imported.name))
    if restricted {
      message := fmt.Sprintf("'%s' import from '%s' is restricted.", imported.name, reference.source)
      if pattern {
        message = fmt.Sprintf("'%s' import from '%s' is restricted from being used by a pattern.", imported.name, reference.source)
      }
      imported.report(ctx, noRestrictedImportsCustomMessage(message, customMessage))
    }
    if control.allowImportNames != nil && !slices.Contains(control.allowImportNames, imported.name) {
      message := fmt.Sprintf(
        "'%s' import from '%s' is restricted because only %s %s allowed.",
        imported.name,
        reference.source,
        noRestrictedImportsFormatNames(control.allowImportNames),
        noRestrictedImportsIsOrAre(control.allowImportNames),
      )
      imported.report(ctx, noRestrictedImportsCustomMessage(message, customMessage))
    } else if control.allowImportNamePattern != nil && !control.allowImportNamePattern.MatchString(imported.name) {
      message := fmt.Sprintf(
        "'%s' import from '%s' is restricted because only imports that match the pattern '%s' are allowed from '%s'.",
        imported.name,
        reference.source,
        control.allowImportNamePattern,
        reference.source,
      )
      imported.report(ctx, noRestrictedImportsCustomMessage(message, customMessage))
    }
  }
}

func noRestrictedImportsNamespaceMessage(source string, control noRestrictedImportsNameControl, pattern bool) string {
  if control.importNames != nil {
    suffix := "restricted"
    if pattern {
      suffix = "restricted from being used by a pattern"
    }
    return fmt.Sprintf(
      "* import is invalid because %s from '%s' %s %s.",
      noRestrictedImportsFormatNames(control.importNames),
      source,
      noRestrictedImportsIsOrAre(control.importNames),
      suffix,
    )
  }
  if control.allowImportNames != nil {
    return fmt.Sprintf(
      "* import is invalid because only %s from '%s' %s allowed.",
      noRestrictedImportsFormatNames(control.allowImportNames),
      source,
      noRestrictedImportsIsOrAre(control.allowImportNames),
    )
  }
  if control.allowImportNamePattern != nil {
    return fmt.Sprintf(
      "* import is invalid because only imports that match the pattern '%s' from '%s' are allowed.",
      control.allowImportNamePattern,
      source,
    )
  }
  return fmt.Sprintf(
    "* import is invalid because import name matching '%s' pattern from '%s' is restricted from being used.",
    control.importNamePattern,
    source,
  )
}

func noRestrictedImportsFormatNames(names []string) string {
  quoted := quoteEach(names, "'")
  if len(quoted) < 3 {
    return strings.Join(quoted, " and ")
  }
  return strings.Join(quoted[:len(quoted)-1], ", ") + ", and " + quoted[len(quoted)-1]
}

func noRestrictedImportsIsOrAre(names []string) string {
  if len(names) == 1 {
    return "is"
  }
  return "are"
}

func noRestrictedImportsCustomMessage(message, custom string) string {
  if custom == "" {
    return message
  }
  return message + " " + custom
}

func init() {
  Register(noRestrictedImports{})
}
