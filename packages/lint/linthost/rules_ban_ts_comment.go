// typescript/ban-ts-comment: a faithful port of typescript-eslint's
// ban-ts-comment rule, including its recommended defaults, per-directive
// options, description thresholds, and description-format matching.
//
// The rule scans every parser-classified comment token (via
// forEachCommentToken)
// instead of reading `SourceFile.CommentDirectives`: the compiler-side
// list only carries the error-suppression directives (`@ts-expect-error`,
// `@ts-ignore`) and would miss `@ts-nocheck` / `@ts-check` entirely.
//
// Directive recognition mirrors the upstream rule (which in turn mirrors
// the TypeScript compiler's own regexes):
//
//   - `@ts-check` / `@ts-nocheck` are pragmas: line comments with two or
//     three leading slashes only. Block comments never activate them.
//   - `@ts-expect-error` / `@ts-ignore` match line comments (any number
//     of leading slashes) and the LAST line of a block comment — the only
//     line the compiler honors.
//   - `@ts-nocheck` is skipped when it appears at or after the first
//     statement's line, because the compiler ignores it there.
//
// Reference: https://typescript-eslint.io/rules/ban-ts-comment
package linthost

import (
  "bytes"
  "encoding/json"
  "fmt"
  "regexp"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// tsDirectivePolicy is the normalized evaluation mode for one directive.
// At most one of `ban` and `requireDescription` is set; `format` is only
// non-nil when `requireDescription` is set.
type tsDirectivePolicy struct {
  ban                bool
  requireDescription bool
  format             *regexp.Regexp
}

// banTsCommentOptions is the raw wire shape of the rule's options object.
// Directive values stay as raw JSON because each accepts a boolean,
// the string "allow-with-description", or `{ descriptionFormat }` — the
// upstream DirectiveConfig union.
type banTsCommentOptions struct {
  MinimumDescriptionLength *float64        `json:"minimumDescriptionLength"`
  TsCheck                  json.RawMessage `json:"ts-check"`
  TsExpectError            json.RawMessage `json:"ts-expect-error"`
  TsIgnore                 json.RawMessage `json:"ts-ignore"`
  TsNocheck                json.RawMessage `json:"ts-nocheck"`
}

// resolvedBanTsCommentOptions is the per-run policy table after merging
// user options over the upstream recommended defaults.
type resolvedBanTsCommentOptions struct {
  minimumDescriptionLength float64
  check                    tsDirectivePolicy
  expectError              tsDirectivePolicy
  ignore                   tsDirectivePolicy
  nocheck                  tsDirectivePolicy
}

func (o resolvedBanTsCommentOptions) policy(directive string) tsDirectivePolicy {
  switch directive {
  case "check":
    return o.check
  case "expect-error":
    return o.expectError
  case "ignore":
    return o.ignore
  case "nocheck":
    return o.nocheck
  }
  return tsDirectivePolicy{}
}

// resolveBanTsCommentOptions merges the decoded options over the upstream
// recommended defaults:
//
//  {
//    minimumDescriptionLength: 3,
//    "ts-check": false,
//    "ts-expect-error": "allow-with-description",
//    "ts-ignore": true,
//    "ts-nocheck": true,
//  }
//
// Absent keys keep their default; present keys replace it wholesale, the
// same per-key merge ESLint applies to defaultOptions.
func resolveBanTsCommentOptions(raw banTsCommentOptions) (resolvedBanTsCommentOptions, error) {
  resolved := resolvedBanTsCommentOptions{
    minimumDescriptionLength: 3,
    check:                    tsDirectivePolicy{},
    expectError:              tsDirectivePolicy{requireDescription: true},
    ignore:                   tsDirectivePolicy{ban: true},
    nocheck:                  tsDirectivePolicy{ban: true},
  }
  if raw.MinimumDescriptionLength != nil {
    resolved.minimumDescriptionLength = *raw.MinimumDescriptionLength
  }
  for _, directive := range []struct {
    option string
    value  json.RawMessage
    policy *tsDirectivePolicy
  }{
    {"ts-check", raw.TsCheck, &resolved.check},
    {"ts-expect-error", raw.TsExpectError, &resolved.expectError},
    {"ts-ignore", raw.TsIgnore, &resolved.ignore},
    {"ts-nocheck", raw.TsNocheck, &resolved.nocheck},
  } {
    policy, err := normalizeTsDirectiveConfig(directive.option, directive.value, *directive.policy)
    if err != nil {
      return resolvedBanTsCommentOptions{}, err
    }
    *directive.policy = policy
  }
  return resolved, nil
}

// normalizeTsDirectiveConfig turns one raw DirectiveConfig value into a
// policy. Like the JSON schema of the original, it refuses a value outside the
// documented union, and a format that is no regular expression.
func normalizeTsDirectiveConfig(option string, raw json.RawMessage, def tsDirectivePolicy) (tsDirectivePolicy, error) {
  if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
    return def, nil
  }
  var flag bool
  if json.Unmarshal(raw, &flag) == nil {
    return tsDirectivePolicy{ban: flag}, nil
  }
  var literal string
  if json.Unmarshal(raw, &literal) == nil && literal == "allow-with-description" {
    return tsDirectivePolicy{requireDescription: true}, nil
  }
  var object struct {
    DescriptionFormat *string `json:"descriptionFormat"`
  }
  if json.Unmarshal(raw, &object) != nil {
    return def, fmt.Errorf(`option %q must be a boolean, "allow-with-description" or an object with a "descriptionFormat" string`, option)
  }
  // Upstream treats an object without a truthy descriptionFormat as
  // plain allowance: it neither bans nor demands a description.
  if object.DescriptionFormat == nil || *object.DescriptionFormat == "" {
    return tsDirectivePolicy{}, nil
  }
  format, err := regexp.Compile(*object.DescriptionFormat)
  if err != nil {
    return def, fmt.Errorf(`the "descriptionFormat" of option %q must be a valid Go regular expression (RE2): %w`, option, err)
  }
  return tsDirectivePolicy{requireDescription: true, format: format}, nil
}

// banTsComment implements typescript/ban-ts-comment.
type banTsComment struct{ optionsRule }

func (banTsComment) ValidateOptions(raw json.RawMessage) error {
  return banTsCommentOptionsCache.validate(raw)
}

func (banTsComment) Name() string           { return "typescript/ban-ts-comment" }
func (banTsComment) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }

var banTsCommentOptionsCache = newRuleOptionsCache(func(rawPayload json.RawMessage) (resolvedBanTsCommentOptions, error) {
  var raw banTsCommentOptions
  if len(rawPayload) > 0 {
    if err := json.Unmarshal(rawPayload, &raw); err != nil {
      return resolvedBanTsCommentOptions{}, err
    }
  }
  return resolveBanTsCommentOptions(raw)
})

func (banTsComment) Check(ctx *Context, node *shimast.Node) {
  if ctx.File == nil {
    return
  }
  text := ctx.File.Text()
  // Cheap short-circuit: every supported directive contains this
  // substring, so directive-free files skip the comment re-scan entirely
  // (same strategy as parseLintInlineDirectives).
  if !strings.Contains(text, "@ts-") {
    return
  }

  options, err := banTsCommentOptionsCache.getForContext(ctx)
  if err != nil {
    return
  }

  // The compiler only honors `@ts-nocheck` before the first statement;
  // upstream compares source lines, so a directive on the same line as
  // the first statement is inert too and stays unreported.
  firstStatementLine := -1
  if statements := ctx.File.Statements; statements != nil && len(statements.Nodes) > 0 && statements.Nodes[0] != nil {
    pos := shimscanner.SkipTrivia(text, statements.Nodes[0].Pos())
    firstStatementLine = shimscanner.GetECMALineOfPosition(ctx.File, pos)
  }

  forEachFileComment(ctx, func(kind shimast.Kind, pos, end int) {
    matched := findTsDirectiveInComment(kind, text[pos:end])
    if matched == nil {
      return
    }
    if matched.directive == "nocheck" && firstStatementLine >= 0 &&
      firstStatementLine <= shimscanner.GetECMALineOfPosition(ctx.File, pos) {
      return
    }

    policy := options.policy(matched.directive)
    if policy.ban {
      if matched.directive == "ignore" {
        reportTsIgnoreInsteadOfExpectError(ctx, text, pos, end)
      } else {
        ctx.ReportRange(pos, end, fmt.Sprintf(
          "Do not use `@ts-%s` because it alters compilation errors.",
          matched.directive,
        ))
      }
    }
    if policy.requireDescription {
      if float64(stringLength(strings.TrimSpace(matched.description))) < options.minimumDescriptionLength {
        ctx.ReportRange(pos, end, fmt.Sprintf(
          "Include a description after the `@ts-%[1]s` directive to explain why the @ts-%[1]s is necessary. The description must be %[2]v characters or longer.",
          matched.directive, options.minimumDescriptionLength,
        ))
      } else if policy.format != nil && !policy.format.MatchString(matched.description) {
        ctx.ReportRange(pos, end, fmt.Sprintf(
          "The description for the `@ts-%s` directive must match the %s format.",
          matched.directive, policy.format.String(),
        ))
      }
    }
  })
}

// reportTsIgnoreInsteadOfExpectError reports a banned `@ts-ignore` with the
// upstream opt-in suggestion: rewrite the first `@ts-ignore` occurrence in
// the comment body to `@ts-expect-error`. This must not be an autofix because
// an error-free following line turns the rewrite into compiler error TS2578.
func reportTsIgnoreInsteadOfExpectError(ctx *Context, text string, pos, end int) {
  const message = "Use `@ts-expect-error` instead of `@ts-ignore`, as `@ts-ignore` will do nothing if the following line is error-free."
  // Search the comment body (both `//` and `/*` delimiters are two bytes),
  // mirroring upstream's comment.value.replace(/@ts-ignore/, ...) which
  // rewrites the first occurrence in the delimiter-free value.
  body := text[pos:end]
  index := strings.Index(body[2:], "@ts-ignore")
  if index < 0 {
    ctx.ReportRange(pos, end, message)
    return
  }
  editPos := pos + 2 + index
  ctx.ReportRangeSuggestion(
    pos,
    end,
    message,
    "Replace \"@ts-ignore\" with \"@ts-expect-error\".",
    TextEdit{
      Pos:  editPos,
      End:  editPos + len("@ts-ignore"),
      Text: "@ts-expect-error",
    },
  )
}

func init() {
  Register(banTsComment{})
}
