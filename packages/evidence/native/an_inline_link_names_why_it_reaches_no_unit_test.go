package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies every way an inline link can miss a unit has a message of its own.
 *
 * The repairs lie in different files: the citing module, its import, the
 * project configuration or the target. One shared message would send the author
 * to the wrong one.
 *
 * 1. Hold one citing module with a named, a namespace and a dangling import.
 * 2. Resolve one citation per failure.
 * 3. Require the message of that failure, and of no other.
 *
 * @evidence contracts/testing.md#behavioral-verification resolveInlineLinkDeclaration answers over modules in a temporary directory, without any reference that selects them.
 * @evidence contracts/testing.md#independent-expectations Each row states from its own citation which step cannot succeed.
 * @evidence contracts/testing.md#distinguishing-cases A Markdown host, an unknown citing file, a name without an import, an import without a module, a scope that names no package, a namespace alone and a name no reference selects each stop at another step. The last one is silent while a TypeScript reference could not be read, and a failed Markdown reference excuses nothing.
 * @evidence contracts/testing.md#execution-ownership TestAnInlineLinkNamesWhyItReachesNoUnit is a Go unit entry that calls the resolver in process over t.TempDir.
 */
func TestAnInlineLinkNamesWhyItReachesNoUnit(t *testing.T) {
  root := linkedPopulationWorkspace(t)
  writeMarkdownCaptureFiles(t, root, map[string]string{
    "src/view.ts": "import type { get } from './api';\nimport type * as api from './api';\nimport type { gone } from './absent';\nimport type { scoped } from '@scope';\nexport function view(): void {}\n",
    "src/api.ts":  "export function get(): void {}\n",
  })
  failed := func(kind artifactKind) []claimState {
    return []claimState{{References: []referenceState{{Spec: referenceSpec{Type: kind}}}}}
  }
  for _, c := range []struct {
    kind   artifactKind
    path   string
    target string
    states []claimState
    want   string
  }{
    {artifactMarkdown, "docs/a.md", "get", nil, "only a TypeScript declaration can cite through an inline link"},
    {artifactTypeScript, "src/other.ts", "get", nil, "the citing file is not part of the TypeScript program"},
    {artifactTypeScript, "src/view.ts", "put", nil, "Unimported evidence target '{@link put}'"},
    {artifactTypeScript, "src/view.ts", "gone", nil, "Unresolved module './absent'"},
    {artifactTypeScript, "src/view.ts", "scoped", nil, "Unresolved module '@scope'"},
    {artifactTypeScript, "src/view.ts", "api", nil, "Incomplete evidence target '{@link api}'"},
    {artifactTypeScript, "src/view.ts", "get", nil, "Unreachable evidence target '{@link get}'"},
    {artifactTypeScript, "src/view.ts", "api.get", failed(artifactMarkdown), "Unreachable evidence target '{@link api.get}'"},
    {artifactTypeScript, "src/view.ts", "api.get", failed(artifactTypeScript), ""},
  } {
    declaration := &evidenceDeclaration{Type: c.kind, Path: c.path, Line: 1, Target: inlineLinkPrefix + c.target}
    unit, problem := resolveInlineLinkDeclaration(declaration, newTypeScriptLoader(root, nil), nil, nil, nil, c.states, "Claim 1")
    if unit != "" || (c.want == "") != (problem == "") || !strings.Contains(problem, c.want) {
      t.Errorf("{@link %s} in %s: want no unit and %q, got '%s' and %q", c.target, c.path, c.want, unit, problem)
    }
  }
}
