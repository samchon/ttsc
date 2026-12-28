// noRestrictedSyntax applies only the AST selectors configured by the
// project. It has no built-in denylist: a severity without selector options is
// intentionally silent, matching ESLint's official rule contract.
//
// Selectors use esquery's grammar over the TypeScript-Go AST. Native kind
// names (without the Kind prefix) are authoritative; common ESTree aliases are
// accepted where the two trees have equivalent nodes. Tree combinators follow
// TypeScript-Go's parent/ForEachChild relationships, so TypeScript-only syntax
// participates without a parallel or monkeypatched AST.
// https://eslint.org/docs/latest/rules/no-restricted-syntax
package linthost

import (
  "encoding/json"
  "fmt"
  "sort"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type noRestrictedSyntax struct{ optionsRule }

type noRestrictedSyntaxOption struct {
  selector   string
  message    string
  messageSet bool
}

// noRestrictedSyntaxOptionKey tells the options of a list apart. A selector
// string and an object with that selector are two options.
type noRestrictedSyntaxOptionKey struct {
  option     noRestrictedSyntaxOption
  structured bool
}

type compiledNoRestrictedSyntaxOption struct {
  selector *astSelector
  message  string
}

type noRestrictedSyntaxMatch struct {
  node    *shimast.Node
  message string
}

func (noRestrictedSyntax) Name() string { return "no-restricted-syntax" }
func (noRestrictedSyntax) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

var noRestrictedSyntaxOptionsCache = newRuleOptionsCache(compileNoRestrictedSyntaxOptions)

// ValidateOptions is consumed by the engine's optional rule-options
// validation interface. Parsing here makes malformed selectors/configuration a
// project configuration error before any file is linted.
func (noRestrictedSyntax) ValidateOptions(raw json.RawMessage) error {
  _, err := noRestrictedSyntaxOptionsCache.get(raw)
  return err
}

func (noRestrictedSyntax) Check(ctx *Context, node *shimast.Node) {
  if ctx == nil || node == nil {
    return
  }
  options, err := noRestrictedSyntaxOptionsCache.getForContext(ctx)
  if err != nil {
    // Engine construction already records this as ConfigError. Check stays
    // side-effect-free for direct contributor calls that bypass validation.
    return
  }
  matches := make([]noRestrictedSyntaxMatch, 0)
  for _, option := range options {
    for _, restricted := range matchASTSelector(ctx, option.selector) {
      matches = append(matches, noRestrictedSyntaxMatch{node: restricted, message: option.message})
    }
  }
  sort.SliceStable(matches, func(left, right int) bool {
    return matches[left].node.Pos() < matches[right].node.Pos()
  })
  for _, match := range matches {
    ctx.Report(match.node, match.message)
  }
}

func compileNoRestrictedSyntaxOptions(raw json.RawMessage) ([]compiledNoRestrictedSyntaxOption, error) {
  options, err := decodeNoRestrictedSyntaxOptions(raw)
  if err != nil {
    return nil, err
  }
  compiled := make([]compiledNoRestrictedSyntaxOption, 0, len(options))
  selectorIndexes := make(map[string]int, len(options))
  for index, option := range options {
    selector, err := parseASTSelector(option.selector)
    if err != nil {
      return nil, fmt.Errorf("no-restricted-syntax option %d: invalid selector %q: %w", index+1, option.selector, err)
    }
    message := "Using '" + option.selector + "' is not allowed."
    if option.messageSet && option.message != "" {
      message = option.message
    }
    entry := compiledNoRestrictedSyntaxOption{
      selector: selector,
      message:  message,
    }
    if previous, exists := selectorIndexes[option.selector]; exists {
      // ESLint registers selector listeners in an object. Reusing a selector
      // therefore replaces its listener/message rather than reporting twice.
      compiled[previous] = entry
      continue
    }
    selectorIndexes[option.selector] = len(compiled)
    compiled = append(compiled, entry)
  }
  return compiled, nil
}

func decodeNoRestrictedSyntaxOptions(raw json.RawMessage) ([]noRestrictedSyntaxOption, error) {
  if string(raw) == "null" {
    return nil, nil
  }
  encoded, err := positionalRuleOptions(raw)
  if err != nil {
    return nil, fmt.Errorf("no-restricted-syntax options must be selector strings or {selector,message} objects: %w", err)
  }

  options := make([]noRestrictedSyntaxOption, 0, len(encoded))
  seen := make(map[noRestrictedSyntaxOptionKey]struct{}, len(encoded))
  for index, item := range encoded {
    var option noRestrictedSyntaxOption
    structured := item[0] == '{'
    if structured {
      var selector, message *string
      if err := readRuleObjectInAnyCase(item, map[string]func(json.RawMessage) error{
        "selector": ruleOptionValue(&selector, "a string"),
        "message":  ruleOptionValue(&message, "a string"),
      }); err != nil {
        refused := err.(*ruleOptionError)
        switch {
        case refused.unknown:
          return nil, fmt.Errorf("no-restricted-syntax option %d must contain only selector and message: json: unknown field %q", index+1, refused.name)
        case refused.name == "":
          return nil, fmt.Errorf("no-restricted-syntax option %d must contain only selector and message: %w", index+1, refused.cause)
        }
        return nil, fmt.Errorf("no-restricted-syntax option %d %s must be a string: expected JSON string", index+1, refused.name)
      }
      if selector == nil {
        return nil, fmt.Errorf("no-restricted-syntax option %d is missing selector", index+1)
      }
      option.selector = *selector
      if message != nil {
        option.message, option.messageSet = *message, true
      }
    } else if textOption(&option.selector)(item) != nil {
      return nil, fmt.Errorf("no-restricted-syntax option %d must be a selector string or {selector,message} object", index+1)
    }
    if strings.TrimSpace(option.selector) == "" {
      return nil, fmt.Errorf("no-restricted-syntax option %d selector must not be empty", index+1)
    }
    key := noRestrictedSyntaxOptionKey{option: option, structured: structured}
    if _, duplicate := seen[key]; duplicate {
      return nil, fmt.Errorf("no-restricted-syntax option %d duplicates an earlier option", index+1)
    }
    seen[key] = struct{}{}
    options = append(options, option)
  }
  return options, nil
}

func init() {
  Register(noRestrictedSyntax{})
}
