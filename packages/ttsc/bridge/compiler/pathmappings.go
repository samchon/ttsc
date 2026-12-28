// gen_shims:hand-maintained

package compiler

import (
  "strings"

  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/module"
)

// PathMappings answers which targets the "paths" table of a config gives a
// module name.
//
// @evidence contracts/common.md#principled-implementation The compiler parses the patterns and picks the best one, with the functions that its module resolution calls.
// @evidence contracts/common.md#clear-and-simple-design The value holds the options and their parsed patterns, and answers one question.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No order of patterns and no comparison of a wildcard is written here.
// @evidence contracts/common.md#meaningful-documentation The comment states the question that the value answers.
// @evidence contracts/portability.md#os-neutral-implementation Patterns and names are module names, which no operating system spells in its own way.
// @evidenceExclude contracts/performance.md#efficient-algorithms Targets states the cost of a question.
// @evidence contracts/performance.md#reuse-equivalent-work The patterns are parsed once for all names of a Program.
// @evidence contracts/performance.md#bound-retention-and-release-resources The value borrows the options and lives as long as its caller keeps it.
type PathMappings struct {
  options  *core.CompilerOptions
  patterns *module.ParsedPatterns
}

// PathMappingsOf returns the table of options, or nil if they have none.
//
// @evidence contracts/common.md#principled-implementation The compiler looks into the table only when it has an entry, and so does this function.
// @evidence contracts/common.md#clear-and-simple-design A nil result lets a caller stop before it prepares anything else.
// @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The constructor decides nothing beyond an empty table.
// @evidence contracts/common.md#meaningful-documentation The comment states both results.
// @evidenceExclude contracts/portability.md#os-neutral-implementation PathMappings states why names are neutral.
// @evidence contracts/performance.md#efficient-algorithms One pass over the patterns.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work PathMappings holds the shared patterns.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources PathMappings states the lifetime.
func PathMappingsOf(options *core.CompilerOptions) *PathMappings {
  if options.Paths.Size() == 0 {
    return nil
  }
  return &PathMappings{options: options, patterns: module.TryParsePatterns(options.Paths)}
}

// Targets returns the targets of the best pattern that covers name, in the order
// of the config and with the text of the wildcard in them. A target is relative
// to the folder of CompilerOptions.GetPathsBasePath unless it is rooted.
//
// matched is false if no pattern covers name. Otherwise the compiler tries these
// targets alone, and a weaker pattern that covers name too has no say. It never
// asks the table about a name that starts with ./ or ../, which the caller has
// to leave out.
//
// @evidence contracts/common.md#principled-implementation The pattern, the text of its wildcard and the single replacement are those of the compiler's own lookup in "paths".
// @evidence contracts/common.md#clear-and-simple-design The function names targets and looks for no file.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The choice comes from the compiler's matcher and not from a second reading of the patterns.
// @evidence contracts/common.md#meaningful-documentation The comment states the order, the base of a target, the meaning of matched and which names are not for the table.
// @evidenceExclude contracts/portability.md#os-neutral-implementation PathMappings states why names are neutral.
// @evidence contracts/performance.md#efficient-algorithms An exact pattern is found by a set lookup, and otherwise each wildcard pattern is compared once.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A caller that asks for a name repeatedly keeps the answer.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The result belongs to the caller.
func (m *PathMappings) Targets(name string) (targets []string, matched bool) {
  pattern := module.MatchPatternOrExact(m.patterns, name)
  if !pattern.IsValid() {
    return nil, false
  }
  star := pattern.MatchedText(name)
  for _, target := range m.options.Paths.GetOrZero(pattern.Text) {
    targets = append(targets, strings.Replace(target, "*", star, 1))
  }
  return targets, true
}
