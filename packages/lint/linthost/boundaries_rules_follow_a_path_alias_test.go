package linthost

import (
  "reflect"
  "testing"
)

// TestBoundariesRulesFollowAPathAlias verifies that a boundary rule judges the
// file an import names, and not how the import is written.
//
// Four rules once skipped every specifier that is not relative, so an alias
// passed each boundary. `external` took the same alias for a package.
//
//  1. Map aliases to the project, and one to a folder beside it.
//  2. Import files of elements, a file of none, a package and a missing file.
//  3. Require from each rule the exact specifiers it refuses.
//
// @evidence contracts/testing.md#behavioral-verification Each registered rule runs with the checker of a real Program, and the reported ranges are compared.
// @evidence contracts/testing.md#independent-expectations The authored paths mapping and folders decide the file and the element of each import. Upstream calls an import external if it has no path or one in node_modules.
// @evidence contracts/testing.md#distinguishing-cases Aliases of an entry, a private file, an unknown file, an outside file and a missing file stand beside a real package.
// @evidence contracts/testing.md#execution-ownership runBoundaryRuleProgram loads the files from this test's folder into a Program in the lint Go process.
func TestBoundariesRulesFollowAPathAlias(t *testing.T) {
  const (
    source = `import "lib/app/own";
import "lib/domain";
import "lib/domain/internal/secret";
import "lib/shared/util";
import "kit/model";
import "left";
import "lib/missing";
export {};
`
    elements = `"elements":[
      {"type":"app","pattern":"src/app/**"},
      {"type":"domain","pattern":"src/domain/**","entry":"index.ts","private":"internal/**"},
      {"type":"kit","pattern":"kit/**"}
    ]`
  )
  for _, row := range []struct {
    rule, options string
    want          []string
  }{
    {"element-types", `{` + elements + `,"default":"disallow"}`, []string{`"lib/domain"`, `"lib/domain/internal/secret"`, `"kit/model"`}},
    {"entry-point", `{` + elements + `}`, []string{`"lib/domain/internal/secret"`}},
    {"no-private", `{` + elements + `}`, []string{`"lib/domain/internal/secret"`}},
    {"no-unknown", `{` + elements + `}`, []string{`"lib/shared/util"`}},
    {"external", `{"allow":"react"}`, []string{`"left"`, `"lib/missing"`}},
    {"external", `{"disallow":["lib/domain","left","kit"]}`, []string{`"left"`}},
    {"dependencies", `{` + elements + `}`, []string{`"lib/domain"`, `"lib/domain/internal/secret"`, `"kit/model"`}},
    {"dependencies", `{` + elements + `,"checkAllOrigins":true,"default":"allow","policies":[{"disallow":{"to":{"origin":"external"}}}]}`, []string{`"left"`, `"lib/missing"`}},
  } {
    var got []string
    for _, finding := range runBoundaryRuleProgram(t, "boundaries/"+row.rule, "src/app/main.ts", source, row.options, map[string]string{
      "src/app/own.ts":                "export {};",
      "src/domain/index.ts":           "export {};",
      "src/domain/internal/secret.ts": "export {};",
      "src/shared/util.ts":            "export {};",
      "../kit/model.ts":               "export {};",
      "node_modules/left/index.d.ts":  "export {};",
    }, map[string]any{
      "module":           "ESNext",
      "moduleResolution": "Bundler",
      "paths":            map[string]any{"lib/*": []string{"src/*"}, "kit/*": []string{"../kit/*"}},
    }) {
      got = append(got, source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s %s reports %q, want %q", row.rule, row.options, got, row.want)
    }
  }
}
