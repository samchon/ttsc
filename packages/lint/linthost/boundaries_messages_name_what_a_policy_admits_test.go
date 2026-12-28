package linthost

import (
  "strings"
  "testing"
)

// TestBoundariesMessagesNameWhatAPolicyAdmits verifies the text of a boundary
// report: the one a configuration gives, or the two ends of the import and the
// names or the policy that decided.
//
// A list of names is cut after six, and a name that is empty or given twice
// adds nothing to it. `dependencies` reads its policies under `rules` too, and
// labels a target without an element by what it is.
//
//  1. Refuse one import under a policy with a message and under one without.
//  2. Give a list of more than six names, and elements that are incomplete.
//  3. Let `dependencies` refuse a target of each kind, by a policy and without.
//  4. Require one report that ends with the authored text.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule and the message of its only finding is compared.
// @evidence contracts/testing.md#independent-expectations The authored messages, lists, element names and specifiers decide each expected text.
// @evidence contracts/testing.md#distinguishing-cases A policy of another source precedes the one that applies, an import inside the element stands beside the refused one, and short, long, empty and repeated names are told apart.
// @evidence contracts/testing.md#execution-ownership Every row parses one file in the lint Go process without a Program.
func TestBoundariesMessagesNameWhatAPolicyAdmits(t *testing.T) {
  const (
    layers  = `"elements":[{"type":"app","pattern":"src/app/**"},{"type":"domain","pattern":"src/domain/**"}]`
    refusal = `Import from boundary element "domain" is not allowed in "app".`
  )
  for _, row := range []struct{ rule, source, options, want string }{
    {"element-types", `import "../domain/a";`, `{` + layers + `,"rules":[{"from":"domain","disallow":"*","message":"Not this one."},{"from":"app","disallow":"domain","message":"Ask the domain."}]}`, "Ask the domain."},
    {"element-types", `import "../domain/a";`, `{` + layers + `,"rules":[{"from":"app","allow":["a","b","","a","c","d","e","f"]}]}`, refusal + " Allowed here: a, b, c, d, e, f."},
    {"element-types", `import "../domain/a";`, `{` + layers + `,"rules":[{"from":"app","allow":["a","b","c","d","e","f","g"]}]}`, refusal + " Allowed here: a, b, c, d, e, f, ...."},
    {"element-types", `import "../domain/a";`, `{` + layers + `,"rules":[{"from":"app"}],"default":"disallow"}`, refusal},
    {"external", `import "left";`, `{"disallow":"left","allow":"right","message":"Use right."}`, "Use right."},
    {"no-unknown", `import "../domain/a";`, `{"elements":[{"type":"app","pattern":"src/app/**"},{"type":"app","pattern":"src/ui/**"},{"pattern":"src/domain/**"},{"type":"lost"}]}`, "does not match any configured boundary element. Configured elements: app, lost."},
    {"dependencies", `import "../domain/a"; import "./local";`, `{` + layers + `,"default":"allow","rules":[{"from":"domain","disallow":"app"},{"from":"app","disallow":"domain"}]}`, `Dependency from boundary element "app" to boundary element "domain" is not allowed by policy at index 1.`},
    {"dependencies", `import "../domain/a"; import "./local";`, `{` + layers + `}`, `There is no policy allowing dependencies from boundary element "app" to boundary element "domain".`},
    {"dependencies", `import "left";`, `{` + layers + `,"checkAllOrigins":true}`, `from boundary element "app" to external module "left".`},
    {"dependencies", `import "node:fs";`, `{` + layers + `,"checkAllOrigins":true}`, `from boundary element "app" to core module "node:fs".`},
    {"dependencies", `import "../lost/a";`, `{` + layers + `,"checkUnknownLocals":true}`, `from boundary element "app" to unknown local target "../lost/a".`},
  } {
    findings := runBoundaryRule(t, "boundaries/"+row.rule, "src/app/main.ts", row.source, row.options, map[string]string{"src/app/local.ts": "export {};", "src/domain/a.ts": "export {};"})
    if len(findings) != 1 || !strings.HasSuffix(findings[0].Message, row.want) {
      t.Errorf("%s %s reports %+v, want one that ends with %q", row.rule, row.options, findings, row.want)
    }
  }
}
