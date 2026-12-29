package linthost

import (
  "reflect"
  "testing"
)

// TestBoundariesRulesTellTheElementsOfOnePatternApart verifies which files the
// boundary rules put into one element, and what they leave unchecked inside it.
//
// An element once was everything below the first wildcard of its pattern, so all
// features of `features/*/**` and all packages of a repository were one. The
// entry `index.ts` once stood for every `index.ts` below the element.
//
//  1. Lay out two features, two packages and files next to a pattern's root.
//  2. Import between them under each rule and require the exact specifiers.
//  3. Import what names no package, with an allow list and a disallow pattern.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed source and resolves its imports in a temporary folder.
// @evidence contracts/testing.md#independent-expectations The documented meaning of an element, of a glob segment and of a package name decide each authored row.
// @evidence contracts/testing.md#distinguishing-cases Every import inside an element stands beside one that leaves it through the same pattern.
// @evidence contracts/testing.md#execution-ownership Every row parses one file in the lint Go process without a Program.
func TestBoundariesRulesTellTheElementsOfOnePatternApart(t *testing.T) {
  files := map[string]string{}
  for _, path := range []string{
    "src/a.ts", "src/b.ts", "src/deep/er/c.ts",
    "src/features/cart/index.ts", "src/features/cart/internal/own.ts",
    "src/features/user/index.ts", "src/features/user/view.ts", "src/features/user/internal/secret.ts", "src/features/user/parts/index.ts",
    "packages/one/src/domain/model.ts", "packages/two/src/domain/index.ts", "packages/two/src/domain/model.ts",
    "packages/two/main.ts", "src/x/b.gen.ts", "src/y/c.gen.ts",
  } {
    files[path] = "export {};"
  }
  const (
    feature = `"elements":[{"type":"feature","pattern":"src/features/*/**","entry":"index.ts","private":"internal/**"}]`
    model   = `"elements":[{"type":"feature","pattern":"src/features/*/**/*.ts","entry":"index.ts","private":"internal/**"}]`
    nested  = `"elements":[{"type":"feature","pattern":"**/features/*/**","entry":"index.ts","private":"internal/**"}]`
    domain  = `"elements":[{"type":"domain","pattern":"src/domain/**","entry":"index.ts","private":"model.ts"}]`
    twins   = `"elements":[{"type":"a","pattern":"src/a.ts"},{"type":"b","pattern":"src/b.ts"}]`
    whole   = `"elements":[{"type":"app","pattern":"src/**/*.ts"}]`
    root    = `"elements":[{"type":"main","pattern":"main.ts"}]`
    made    = `"elements":[{"type":"made","pattern":"**/*.gen.ts"}]`
    shallow = `"elements":[{"type":"app","pattern":"src/*.ts"}]`

    toFeatures = `import "./internal/own"; import "../user"; import "../user/view"; import "../user/internal/secret";`
    toPackages = `import "./model"; import "../../../two/src/domain"; import "../../../two/src/domain/model";`
    inFeature  = "src/features/cart/main.ts"
    inPackage  = "packages/one/src/domain/main.ts"
    outside    = `import "#a"; import "~/a"; import "@/a"; import "/a"; import "react/jsx"; import "@a/b/c"; import "left";`
  )
  for _, row := range []struct {
    rule, path, source, options string
    want                        []string
  }{
    {"entry-point", inFeature, toFeatures, `{` + feature + `}`, []string{`"../user/view"`, `"../user/internal/secret"`}},
    {"entry-point", inFeature, toFeatures, `{` + model + `}`, []string{`"../user/view"`, `"../user/internal/secret"`}},
    {"entry-point", inFeature, toFeatures, `{` + nested + `}`, []string{`"../user/view"`, `"../user/internal/secret"`}},
    {"no-private", inFeature, toFeatures, `{` + feature + `}`, []string{`"../user/internal/secret"`}},
    {"no-private", inFeature, toFeatures, `{` + nested + `}`, []string{`"../user/internal/secret"`}},
    {"element-types", inFeature, toFeatures, `{` + feature + `,"default":"disallow"}`, []string{`"../user"`, `"../user/view"`, `"../user/internal/secret"`}},
    {"dependencies", inFeature, toFeatures, `{` + feature + `}`, []string{`"../user"`, `"../user/view"`, `"../user/internal/secret"`}},

    // A name without a folder is the file at the root of the element.
    {"entry-point", inFeature, `import "../user"; import "../user/parts";`, `{` + feature + `}`, []string{`"../user/parts"`}},
    {"entry-point", inFeature, `import "../user"; import "../user/parts";`, `{"elements":[{"type":"feature","pattern":"src/features/*/**","entry":"**/index.ts"}]}`, nil},
    {"no-private", inFeature, `import "../user"; import "../user/parts";`, `{"elements":[{"type":"feature","pattern":"src/features/*/**","private":"index.ts"}]}`, []string{`"../user"`}},
    {"dependencies", inFeature, `import "../user"; import "../user/parts";`, `{` + feature + `,"default":"allow","policies":[{"from":"feature","disallow":{"to":{"path":"index.ts"}}}]}`, []string{`"../user"`}},
    {"dependencies", inFeature, `import("../user", { with: {} }); import("../user"); require("../user", 1); load("../user");`, `{` + feature + `}`, []string{`"../user"`, `"../user"`, `"../user"`}},

    {"entry-point", inPackage, toPackages, `{` + domain + `}`, []string{`"../../../two/src/domain/model"`}},
    {"no-private", inPackage, toPackages, `{` + domain + `}`, []string{`"../../../two/src/domain/model"`}},

    {"element-types", "src/a.ts", `import "./b"; import "./a";`, `{` + twins + `,"default":"disallow"}`, []string{`"./b"`}},
    {"element-types", "src/a.ts", `import "./b"; import "./a";`, `{` + twins + `,"rules":[{"from":"a","allow":"c"}]}`, []string{`"./b"`}},

    {"no-unknown", "src/a.ts", `import "./b"; import "./deep/er/c";`, `{` + whole + `}`, nil},
    {"no-unknown", "src/a.ts", `import "./b"; import "./deep/er/c";`, `{` + shallow + `}`, []string{`"./deep/er/c"`}},

    // A pattern without a folder declares one element per folder of its files.
    {"element-types", "packages/one/main.ts", `import "./main"; import "../two/main";`, `{` + root + `,"default":"disallow"}`, []string{`"../two/main"`}},
    {"element-types", "src/x/a.gen.ts", `import "./b.gen"; import "../y/c.gen";`, `{` + made + `,"default":"disallow"}`, []string{`"../y/c.gen"`}},

    // A relative import that names no file is the compiler's to report.
    {"element-types", inFeature, `import "../lost";`, `{` + feature + `,"default":"disallow"}`, nil},
    {"entry-point", inFeature, `import "../lost";`, `{` + feature + `}`, nil},
    {"no-private", inFeature, `import "../lost";`, `{` + feature + `}`, nil},
    {"no-unknown", inFeature, `import "../../lost";`, `{` + feature + `}`, nil},
    {"dependencies", inFeature, `import "../user"; import "../../b"; import "../../lost";`, `{` + feature + `,"default":"allow","checkUnknownLocals":true,"policies":[{"disallow":{"to":{"unknown":true}}}]}`, []string{`"../../b"`, `"../../lost"`}},

    {"external", "src/a.ts", outside, `{"allow":["react","@a/b"]}`, []string{`"left"`}},
    {"external", "src/a.ts", outside, `{"disallow":["~/*","#a"]}`, []string{`"#a"`, `"~/a"`}},

    {"dependencies", inFeature, `import "../user";`, `{` + feature + `,"default":"allow","policies":[{"from":{"source":"src/features/cart/*.ts"},"disallow":"feature"}]}`, []string{`"../user"`}},
    {"dependencies", inFeature, `import "../user";`, `{` + feature + `,"default":"allow","policies":[{"from":{"source":"src/features/user/*.ts"},"disallow":"feature"}]}`, nil},
    {"dependencies", inFeature, `import "../user";`, `{` + feature + `,"default":"allow","policies":[{"from":"feature","disallow":{"source":"user"}}]}`, nil},
    {"dependencies", inFeature, `import "../user"; import "../user/view";`, `{` + feature + `,"default":"allow","policies":[{"from":["app",{"type":"feature"}],"dependency":[{"source":"../user"}],"disallow":["app",{"type":"feature"}]}]}`, []string{`"../user"`}},
    {"dependencies", inFeature, `import type {} from "../user"; import "../user/view";`, `{` + feature + `,"default":"allow","policies":[{"disallow":{"from":"feature","dependency":{"kind":"value"}}}]}`, []string{`"../user/view"`}},
    {"dependencies", inFeature, `type A = import(string); import N = A.B; import("../user");`, `{` + feature + `}`, []string{`"../user"`}},
  } {
    var got []string
    for _, finding := range runBoundaryRule(t, "boundaries/"+row.rule, row.path, row.source, row.options, files) {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s %s on %q reports %q, want %q", row.rule, row.options, row.source, got, row.want)
    }
  }
}
