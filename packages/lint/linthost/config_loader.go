package linthost

import (
  _ "embed"
  "strings"
)

// configEvaluationText evaluates a lint config inside a loader process. It is
// the text of a CommonJS module that uses nothing but Node's own modules.
//
//go:embed config_evaluation.cjs
var configEvaluationText string

// typeScriptConfigLoaderText is the script ttsx runs to evaluate a lint config.
// The descriptor factory (packages/lint/src/createTtscPlugin.ts) runs the same
// file, so one evaluation can answer both.
//
//go:embed config_loader.mts
var typeScriptConfigLoaderText string

// typeScriptConfigLoaderSource fills in the loader's inputs, each of which is a
// JSON literal that replaces a quoted placeholder. The null chain leaves the
// contributors and the extends bases to the caller, which reads them itself.
func typeScriptConfigLoaderSource(
  importLiteral string,
  outputLiteral string,
  resolutionRootLiteral string,
) string {
  return strings.NewReplacer(
    `"%CONFIG_IMPORT%"`, importLiteral,
    `"%CONFIG_OUTPUT%"`, outputLiteral,
    `"%CONFIG_ROOT%"`, resolutionRootLiteral,
    `["%CONFIG_CHAIN%"]`, "null",
    `"%CONFIG_EVALUATION%";`, configEvaluationText,
  ).Replace(typeScriptConfigLoaderText)
}

// scriptConfigLoaderText is the program plain Node reads from stdin to evaluate
// a .js/.cjs/.mjs lint config.
//
//go:embed config_loader.cjs
var scriptConfigLoaderText string

// scriptConfigLoaderSource completes the stdin program with the evaluation. Its
// inputs are arguments of the process.
func scriptConfigLoaderSource() string {
  return strings.Replace(scriptConfigLoaderText, `"%CONFIG_EVALUATION%";`, configEvaluationText, 1)
}
