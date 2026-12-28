package linthost

import (
  "path/filepath"
  "reflect"
  "testing"
)

// TestBoundariesRulesFollowAPathAlias verifies that a boundary rule judges the
// file an import names, and not how the import is written.
//
// Four rules once skipped every specifier that is not relative, so an alias
// passed each boundary. `external` took the same alias for a package.
//
//  1. Map aliases to the project, and one to a folder beside it. Link a package
//     of the workspace into node_modules.
//  2. Import files of elements, a module, a script and a JSON file of none, a
//     package and a missing file.
//  3. Require from each rule the exact specifiers it refuses.
//
// @evidence contracts/testing.md#behavioral-verification Each registered rule runs over a real Program without a checker, and the reported ranges are compared.
// @evidence contracts/testing.md#independent-expectations The authored paths mapping and folders decide the file and the element of each import. Upstream calls an import external if it has no path or one in node_modules.
// @evidence contracts/testing.md#distinguishing-cases Aliases of an entry, a private file, a file of no element, a script, a JSON file, an outside file and a missing file stand beside a linked package and an installed one.
// @evidence contracts/testing.md#execution-ownership runBoundaryRuleProgramIn loads the files from this test's folder into a Program in the lint Go process.
func TestBoundariesRulesFollowAPathAlias(t *testing.T) {
  const (
    source = `import "lib/app/own";
import "lib/domain";
import "lib/domain/internal/secret";
import "lib/shared/util";
import "lib/shared/script";
import "lib/shared/data.json";
import "@scope/tool";
import "kit/model";
import "left";
import "lib/missing";
export {};
`
    elements = `"elements":[
      {"type":"app","pattern":"src/app/**"},
      {"type":"domain","pattern":"src/domain/**","entry":"index.ts","private":"internal/**"},
      {"type":"kit","pattern":"kit/**"},
      {"type":"tool","pattern":"packages/tool/**"}
    ]`
  )
  root := filepath.Join(t.TempDir(), "project")
  writeFile(t, filepath.Join(root, "packages", "tool", "index.ts"), "export {};")
  linkWorkspaceDirectory(t, filepath.Join(root, "node_modules", "@scope", "tool"), filepath.Join(root, "packages", "tool"))
  for _, row := range []struct {
    rule, options string
    want          []string
  }{
    {"element-types", `{` + elements + `,"default":"disallow"}`, []string{`"lib/domain"`, `"lib/domain/internal/secret"`, `"@scope/tool"`, `"kit/model"`}},
    {"entry-point", `{` + elements + `}`, []string{`"lib/domain/internal/secret"`}},
    {"no-private", `{` + elements + `}`, []string{`"lib/domain/internal/secret"`}},
    {"no-unknown", `{` + elements + `}`, []string{`"lib/shared/util"`, `"lib/shared/script"`, `"lib/shared/data.json"`}},
    {"external", `{"allow":"react"}`, []string{`"left"`, `"lib/missing"`}},
    {"external", `{"disallow":["lib/domain","left","kit","@scope/tool"]}`, []string{`"left"`}},
    {"dependencies", `{` + elements + `}`, []string{`"lib/domain"`, `"lib/domain/internal/secret"`, `"@scope/tool"`, `"kit/model"`}},
    {"dependencies", `{` + elements + `,"checkAllOrigins":true,"default":"allow","policies":[{"disallow":{"to":{"origin":"external"}}}]}`, []string{`"left"`, `"lib/missing"`}},
  } {
    var got []string
    for _, finding := range runBoundaryRuleProgramIn(t, root, "boundaries/"+row.rule, "src/app/main.ts", source, row.options, map[string]string{
      "src/app/own.ts":                "export {};",
      "src/domain/index.ts":           "export {};",
      "src/domain/internal/secret.ts": "export {};",
      "src/shared/util.ts":            "export {};",
      "src/shared/script.ts":          "var script = 1;",
      "src/shared/data.json":          "{}",
      "../kit/model.ts":               "export {};",
      "node_modules/left/index.d.ts":  "export {};",
    }, map[string]any{
      "module":            "ESNext",
      "moduleResolution":  "Bundler",
      "resolveJsonModule": true,
      "paths":             map[string]any{"lib/*": []string{"src/*"}, "kit/*": []string{"../kit/*"}},
    }) {
      got = append(got, source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s %s reports %q, want %q", row.rule, row.options, got, row.want)
    }
  }
}
