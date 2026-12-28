package linthost

import "testing"

// TestBoundariesDependenciesClassifiesBareBuiltinsAsCore verifies Node
// built-ins keep the `core` origin without the `node:` scheme.
//
// Upstream derives origin from the platform module list, not from the
// specifier spelling. Classifying bare `fs` as external would let
// external-origin policies capture platform modules and leave core-origin
// policies silently unenforced for the unprefixed spelling. The modules that Node
// wrote for itself, such as `_http_agent`, are on that list too.
//
//  1. Import the built-ins `fs`, `_http_agent` and `sys`, a module of a newer Node
//     by its prefix, and two packages, one with the name of a prefix-only module,
//     with all origins on.
//  2. Deny external origins, then deny core origins.
//  3. Assert the built-ins report only under the core policy and the packages only
//     under external.
//
// @evidence contracts/testing.md#behavioral-verification Dependency classification selects the policy of an origin for each import of one file.
// @evidence contracts/testing.md#independent-expectations `module.isBuiltin` of Node knows `fs`, `_http_agent` and `sys` without the prefix and `test` only with it.
// @evidence contracts/testing.md#distinguishing-cases Two opposite policies on the same imports expose collapsed external/core classification, and `test` stands beside the modules that need no prefix.
// @evidence contracts/testing.md#execution-ownership runBoundaryRule parses one source and calls NewEngineWithResolver.Run twice, once for external and once for core policy. This entry owns both policy results in the Go process.
func TestBoundariesDependenciesClassifiesBareBuiltinsAsCore(t *testing.T) {
  const ruleName = "boundaries/dependencies"
  source := "import \"fs\";\nimport \"react\";\nimport \"_http_agent\";\nimport \"sys\";\nimport \"node:newer\";\nimport \"test\";\n"
  base := `"elements":[{"type":"app","pattern":"src/app/**"}],
    "default":"allow","checkAllOrigins":true`

  external := runBoundaryRule(t, ruleName, "src/app/main.ts", source, `{`+base+`,
    "policies":[{"from":"app","disallow":{"to":{"origin":"external"}}}]
  }`, nil)
  assertBoundaryFindingTexts(t, source, external, `"react"`, `"test"`)

  core := runBoundaryRule(t, ruleName, "src/app/main.ts", source, `{`+base+`,
    "policies":[{"from":"app","disallow":{"to":{"origin":"core"}}}]
  }`, nil)
  assertBoundaryFindingTexts(t, source, core, `"fs"`, `"_http_agent"`, `"sys"`, `"node:newer"`)
}
