package linthost

import (
  "strconv"
  "testing"
)

// TestFormatSortImportsOrdersAndMergesTheBlock verifies the order of imports,
// which of them merge and which must stay apart.
//
// Reordering or merging runtime imports changes when modules run, so it needs
// `unsafeSortRuntimeImports`. Without it the rule sorts only the names inside a
// clause and blocks of `import type`, which are erased.
//
//  1. Write import blocks for each group, option, clause pair and comment
//     position, with and without the unsafe option.
//  2. Write one import of every shape of built-in name beside a package.
//  3. Run the rule alone and require the sorted text, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand from ECMAScript's import clause grammar and Node's list of built-in modules.
// @evidence contracts/testing.md#distinguishing-cases Each merge stands beside the comment, attribute, namespace, empty list, bare import or second default that forbids it. The same runtime block occurs with and without the unsafe option, and a built-in name beside a name that only resembles one.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatSortImportsOrdersAndMergesTheBlock(t *testing.T) {
  const (
    unsafe    = `{"unsafeSortRuntimeImports":true}`
    combine   = `{"combineTypeAndValue":true,"unsafeSortRuntimeImports":true}`
    separated = `{"order":["<THIRD_PARTY_MODULES>","","@api/(.*)","","^[.]"],"unsafeSortRuntimeImports":true}`
  )
  cases := []formatRuleCase{
    // Without the unsafe option.
    {
      name: "names in a clause",
      src:  "import { writeFileSync, readFileSync } from \"node:fs\";\nreadFileSync; writeFileSync;\n",
      want: "import { readFileSync, writeFileSync } from \"node:fs\";\nreadFileSync; writeFileSync;\n",
    },
    {
      name: "names sort by what they import",
      src:  "import { a as z, z as a } from \"m\";\nconsole.log(a, z);\n",
      want: "import { z as a, a as z } from \"m\";\nconsole.log(a, z);\n",
    },
    {
      name: "names in a runtime block",
      src:  "import { zebra, alpha } from \"./b\";\nimport value from \"./a\";\nconsole.log(alpha, zebra, value);\n",
      want: "import { alpha, zebra } from \"./b\";\nimport value from \"./a\";\nconsole.log(alpha, zebra, value);\n",
    },
    {
      name: "erased block",
      src:  "import type { Zebra } from \"zebra\";\nimport type { Alpha } from \"alpha\";\n",
      want: "import type { Alpha } from \"alpha\";\nimport type { Zebra } from \"zebra\";\n",
    },
    {
      name: "erased imports of one module",
      src:  "import type { B } from \"m\";\nimport type { A } from \"m\";\n",
      want: "import type { A, B } from \"m\";\n",
    },
    {name: "erased default and empty list", src: "import type D from \"m\";\nimport type {} from \"m\";\n", want: "import type D from \"m\";\n"},
    {name: "inline type is a runtime import", src: "import { type Zebra } from \"./zebra\";\nimport type { Alpha } from \"./alpha\";\n"},
    {
      name: "side effects",
      src:  "import \"./polyfill\";\nimport { reduce } from \"./local-a\";\nimport \"./shim\";\nimport alpha from \"alpha\";\nJSON.stringify({ reduce, alpha });\n",
    },
    {name: "side effects alone", src: "import \"./z\";\nimport \"./a\";\n"},
    {name: "namespaces", src: "import * as zebra from \"./z\";\nimport * as alpha from \"./a\";\nconsole.log(zebra, alpha);\n"},
    {
      name: "bindings of a module script",
      ext:  ".mjs",
      src:  "import bDefault, { bNamed } from \"./b.mjs\";\nimport * as aNamespace from \"./a.mjs\";\nconsole.log(globalThis.__sortImportsTrace.join(\",\"));\nvoid bDefault;\nvoid bNamed;\nvoid aNamespace;\n",
    },
    {name: "comment between names", src: "import { b /* pin */, a } from \"./local\";\nconsole.log(a, b);\n"},
    {
      name:    "combining needs the unsafe option",
      options: `{"combineTypeAndValue":true}`,
      src:     "import { value } from \"m\";\nimport type { Value } from \"m\";\nvalue;\n",
    },

    {name: "case ignored in a clause", src: "import { B, a } from \"m\";\n", want: "import { a, B } from \"m\";\n"},
    {name: "case sensitive in a clause", options: `{"caseSensitive":true}`, src: "import { a, B } from \"m\";\n", want: "import { B, a } from \"m\";\n"},
    {name: "types behind values in a clause", src: "import { type A, c, b } from \"m\";\n", want: "import { b, c, type A } from \"m\";\n"},
    {
      name: "indented block",
      src:  "  import type { Z } from \"z\";\n  import type { A } from \"a\";\n",
      want: "  import type { A } from \"a\";\n  import type { Z } from \"z\";\n",
    },
    // Code behind the block may follow any of its imports afterwards.
    {
      name: "code behind the block",
      src:  "import type { Z } from \"z\";\nimport type { A } from \"a\"; value;\n",
      want: "import type { A } from \"a\";\nimport type { Z } from \"z\"; value;\n",
    },
    {name: "code behind an import without a semicolon", src: "import type { Z } from \"z\"\nimport type { A } from \"a\"; value;\n"},
    {name: "code behind an import with a comment", src: "import type { Z } from \"z\"; // note\nimport type { A } from \"a\"; value;\n"},

    // Groups and order.
    {
      name:    "packages before relative paths",
      options: unsafe,
      src:     "import { reduce } from \"./local-b\";\nimport zebra from \"zebra\";\nimport { x } from \"./local-a\";\nimport alpha from \"alpha\";\nJSON.stringify({ reduce, zebra, x, alpha });\n",
      want:    "import alpha from \"alpha\";\nimport zebra from \"zebra\";\nimport { x } from \"./local-a\";\nimport { reduce } from \"./local-b\";\nJSON.stringify({ reduce, zebra, x, alpha });\n",
    },
    {
      name:    "packages before relative paths under crlf",
      options: `{"unsafeSortRuntimeImports":true,"endOfLine":"crlf"}`,
      src:     "import { reduce } from \"./local-b\";\r\nimport zebra from \"zebra\";\r\nimport { x } from \"./local-a\";\r\nimport alpha from \"alpha\";\r\nJSON.stringify({ reduce, zebra, x, alpha });\r\n",
      want:    "import alpha from \"alpha\";\r\nimport zebra from \"zebra\";\r\nimport { x } from \"./local-a\";\r\nimport { reduce } from \"./local-b\";\r\nJSON.stringify({ reduce, zebra, x, alpha });\r\n",
    },
    {
      name:    "built-in modules first",
      options: unsafe,
      src:     "import { x } from \"./local\";\nimport express from \"express\";\nimport { readFile } from \"node:fs\";\nJSON.stringify({ x, express, readFile });\n",
      want:    "import { readFile } from \"node:fs\";\nimport express from \"express\";\nimport { x } from \"./local\";\nJSON.stringify({ x, express, readFile });\n",
    },
    {name: "unsafe side effects", options: unsafe, src: "import \"./z\";\nimport \"./a\";\n", want: "import \"./a\";\nimport \"./z\";\n"},
    {
      name:    "case ignored",
      options: unsafe,
      src:     "import React from \"React\";\nimport apple from \"apple\";\nReact;\napple;\n",
      want:    "import apple from \"apple\";\nimport React from \"React\";\nReact;\napple;\n",
    },
    {
      name:    "case sensitive",
      options: `{"caseSensitive":true,"unsafeSortRuntimeImports":true}`,
      src:     "import apple from \"apple\";\nimport React from \"React\";\nReact;\napple;\n",
      want:    "import React from \"React\";\nimport apple from \"apple\";\nReact;\napple;\n",
    },
    {
      name:    "custom order",
      options: `{"order":["<THIRD_PARTY_MODULES>","","@api(.*)$","","^[./]"],"unsafeSortRuntimeImports":true}`,
      src:     "import { reduce } from \"./local-b\";\nimport { request } from \"@api/http\";\nimport alpha from \"alpha\";\nimport { x } from \"./local-a\";\nJSON.stringify({ reduce, request, alpha, x });\n",
      want:    "import alpha from \"alpha\";\n\nimport { request } from \"@api/http\";\n\nimport { x } from \"./local-a\";\nimport { reduce } from \"./local-b\";\nJSON.stringify({ reduce, request, alpha, x });\n",
    },
    {
      name:    "one blank line over an empty group",
      options: separated,
      src:     "import { a } from \"alpha\";\nimport { b } from \"./local\";\na;\nb;\n",
      want:    "import { a } from \"alpha\";\n\nimport { b } from \"./local\";\na;\nb;\n",
    },
    {
      name:    "one blank line under crlf",
      options: `{"order":["<THIRD_PARTY_MODULES>","","@api/(.*)","","^[.]"],"unsafeSortRuntimeImports":true,"endOfLine":"crlf"}`,
      src:     "import { a } from \"alpha\";\r\nimport { b } from \"./local\";\r\na;\r\nb;\r\n",
      want:    "import { a } from \"alpha\";\r\n\r\nimport { b } from \"./local\";\r\na;\r\nb;\r\n",
    },
    {
      name:    "group of types",
      options: `{"order":["<TYPES>","<THIRD_PARTY_MODULES>"],"unsafeSortRuntimeImports":true}`,
      src:     "import { a } from \"m\";\nimport type { B } from \"n\";\na;\n",
      want:    "import type { B } from \"n\";\nimport { a } from \"m\";\na;\n",
    },
    {
      name:    "group of relative types",
      options: `{"order":["<TYPES>^[.]","<THIRD_PARTY_MODULES>","^[.]"],"unsafeSortRuntimeImports":true}`,
      src:     "import { v } from \"react\";\nimport type { R } from \"react\";\nimport type { T } from \"./types\";\nimport { local } from \"./local\";\nv;\n",
      want:    "import type { T } from \"./types\";\nimport { v } from \"react\";\nimport type { R } from \"react\";\nimport { local } from \"./local\";\nv;\n",
    },
    // A pattern that does not compile is left out of the order.
    {
      name:    "invalid pattern",
      options: `{"order":["[","^[.]"],"unsafeSortRuntimeImports":true}`,
      src:     "import { b } from \"./local\";\nimport { a } from \"alpha\";\na;\nb;\n",
      want:    "import { a } from \"alpha\";\nimport { b } from \"./local\";\na;\nb;\n",
    },
    {
      name:    "invalid pattern of types",
      options: `{"order":["<TYPES>[","<THIRD_PARTY_MODULES>"],"unsafeSortRuntimeImports":true}`,
      src:     "import { b } from \"m\";\nimport { a } from \"m\";\na;\nb;\n",
      want:    "import { a, b } from \"m\";\na;\nb;\n",
    },
    {
      name:    "sorted block",
      options: unsafe,
      src:     "import alpha from \"alpha\";\nimport zebra from \"zebra\";\nimport { x } from \"./local-a\";\nimport { reduce } from \"./local-b\";\nJSON.stringify({ alpha, zebra, x, reduce });\n",
    },
    {name: "one import", src: "import zebra from \"zebra\";\nzebra;\n"},
    {name: "one import with the unsafe option", options: unsafe, src: "import zebra from \"zebra\";\nzebra;\n"},
    {name: "empty file", options: unsafe, src: ""},

    // Merges.
    {name: "named and named", options: unsafe, src: "import { b } from \"m\";\nimport { a } from \"m\";\na;\nb;\n", want: "import { a, b } from \"m\";\na;\nb;\n"},
    {name: "named and default", options: unsafe, src: "import { b } from \"m\";\nimport a from \"m\";\na;\nb;\n", want: "import a, { b } from \"m\";\na;\nb;\n"},
    {name: "both and named", options: unsafe, src: "import D, { a } from \"m\";\nimport { b } from \"m\";\n", want: "import D, { a, b } from \"m\";\n"},
    {name: "empty list and named", options: unsafe, src: "import {} from \"m\";\nimport { a } from \"m\";\na;\n", want: "import { a } from \"m\";\na;\n"},
    {name: "one name twice", options: unsafe, src: "import { a } from \"m\";\nimport { a } from \"m\";\na;\n", want: "import { a } from \"m\";\na;\n"},
    {
      name:    "one name under two aliases",
      options: unsafe,
      src:     "import { a as right } from \"m\";\nimport { a as left } from \"m\";\nconsole.log(left, right);\n",
      want:    "import { a as left, a as right } from \"m\";\nconsole.log(left, right);\n",
    },
    {name: "type and value combined", options: combine, src: "import { foo } from \"m\";\nimport type { Bar } from \"m\";\nfoo;\n", want: "import { foo, type Bar } from \"m\";\nfoo;\n"},
    {name: "one name as type and value", options: combine, src: "import type { a } from \"m\";\nimport { a } from \"m\";\na;\n", want: "import { a } from \"m\";\na;\n"},
    {name: "one name as value and type", options: combine, src: "import { a } from \"m\";\nimport type { a } from \"m\";\na;\n", want: "import { a } from \"m\";\na;\n"},
    {name: "inline type and value", options: unsafe, src: "import { type A } from \"m\";\nimport { b } from \"m\";\nb;\n", want: "import { b, type A } from \"m\";\nb;\n"},
    {name: "case ignored among merged names", options: unsafe, src: "import { B } from \"m\";\nimport { a } from \"m\";\n", want: "import { a, B } from \"m\";\n"},
    {
      name:    "case sensitive among merged names",
      options: `{"caseSensitive":true,"unsafeSortRuntimeImports":true}`,
      src:     "import { a } from \"m\";\nimport { B } from \"m\";\n",
      want:    "import { B, a } from \"m\";\n",
    },
    {name: "quotes and no semicolon", options: unsafe, src: "import { b } from 'm'\nimport { a } from 'm'\n", want: "import { a, b } from 'm'\n"},
    {
      name:    "a type that is named type",
      options: combine,
      src:     "import { foo } from \"m\";\nimport type { type as bar } from \"m\";\nfoo;\n",
      want:    "import { foo, type type as bar } from \"m\";\nfoo;\n",
    },

    // Comments keep their place, and one beside a clause forbids the merge.
    {
      name:    "comments of whole imports",
      options: unsafe,
      src:     "// File header.\nimport zebra from \"zebra\"; // zebra note\n// alpha note\nimport alpha from \"alpha\";\n// Second section.\n\nimport delta from \"delta\";\nimport beta from \"beta\";\n",
      want:    "// File header.\n// alpha note\nimport alpha from \"alpha\";\nimport zebra from \"zebra\"; // zebra note\n// Second section.\n\nimport beta from \"beta\";\nimport delta from \"delta\";\n",
    },
    {name: "comment above the first import", options: unsafe, src: "// Note.\nimport { b } from \"m\";\nimport { a } from \"m\";\n"},
    {
      name: "comments of whole imports without the unsafe option",
      src:  "// File header.\nimport zebra from \"zebra\"; // zebra note\n// alpha note\nimport alpha from \"alpha\";\n// Second section.\n\nimport delta from \"delta\";\nimport beta from \"beta\";\n",
    },
  }

  // Pairs of one module that stay apart. An import of "z" above them must
  // still move below, which shows that the block was sorted.
  for name, pair := range map[string]string{
    "two defaults":       "import b from \"m\";\nimport a from \"m\";\n",
    "namespace":          "import * as ns from \"m\";\nimport { a } from \"m\";\n",
    "equal namespaces":   "import D, * as N from \"m\";\nimport D, * as N from \"m\";\n",
    "empty lists":        "import {} from \"m\";\nimport {} from \"m\";\n",
    "equal comments":     "import { a /* keep */ } from \"m\";\nimport { a /* keep */ } from \"m\";\n",
    "value and type":     "import { foo } from \"m\";\nimport type { Bar } from \"m\";\n",
    "type default":       "import type D from \"m\";\nimport type { A } from \"m\";\n",
    "attributes":         "import { a } from \"m\" with { type: \"json\" };\nimport { b } from \"m\" with { type: \"json\" };\n",
    "comment in a list":  "import { a /* keep */ } from \"m\";\nimport { b } from \"m\";\n",
    "comment by default": "import D /* keep */, { a } from \"m\";\nimport { b } from \"m\";\n",
    "comment by from":    "import a /* keep */ from \"m\";\nimport { b } from \"m\";\n",
    "one alias twice":    "import { a as x } from \"m\";\nimport { b as x } from \"m\";\n",
    "name and alias":     "import { x } from \"m\";\nimport { b as x } from \"m\";\n",
    "comment at the end": "import { a } from \"m\" /* keep */;\nimport { b } from \"m\";\n",
    // The compiler drops the clause when its names are types alone, and then
    // only the bare import runs the module (#2958).
    "bare and named":   "import \"m\";\nimport { a } from \"m\";\n",
    "bare and default": "import a from \"m\";\nimport \"m\";\n",
    "bare and empty":   "import \"m\";\nimport {} from \"m\";\n",
  } {
    cases = append(cases,
      formatRuleCase{name: "apart " + name, options: unsafe, src: "import { z } from \"z\";\n" + pair + "z;\n", want: pair + "import { z } from \"z\";\nz;\n"},
      formatRuleCase{name: "apart without the unsafe option " + name, src: pair},
    )
  }
  // The clause pairs that combining types and values cannot join either. The
  // erased pair sorts without the unsafe option too.
  for name, pair := range map[string]string{
    "type default and type names": "import type D from \"m\";\nimport type { A } from \"m\";\n",
    "type default and value":      "import type D from \"m\";\nimport { x } from \"m\";\n",
    "bare and type names":         "import \"m\";\nimport type { A } from \"m\";\n",
  } {
    cases = append(cases, formatRuleCase{
      name: "not combined " + name, options: combine, src: "import { z } from \"z\";\n" + pair + "z;\n", want: pair + "import { z } from \"z\";\nz;\n",
    })
  }

  for _, builtin := range []string{
    "fs", "node:fs", "assert/strict", "dns/promises", "fs/promises", "inspector/promises", "path/posix", "path/win32",
    "readline/promises", "stream/consumers", "stream/promises", "stream/web", "timers/promises", "util/types",
    "node:fs/promises", "_http_agent", "node:_stream_duplex", "node:sea", "node:sqlite", "node:test", "node:test/reporters",
  } {
    candidate := "import candidate from " + strconv.Quote(builtin) + ";\n"
    cases = append(cases, formatRuleCase{
      name: "built-in " + builtin, options: unsafe,
      src:  "import external from \"@a/third-party\";\n" + candidate,
      want: candidate + "import external from \"@a/third-party\";\n",
    })
  }
  for _, other := range []string{
    "sea", "sqlite", "test", "test/reporters", "fs/not-a-real-builtin", "node:fs/not-a-real-builtin",
    "node:test/not-a-real-builtin", "node:not-a-real-builtin", "FS", "node:FS", "./fs", "../fs",
  } {
    candidate := "import candidate from " + strconv.Quote(other) + ";\n"
    cases = append(cases, formatRuleCase{
      name: "not built-in " + other, options: unsafe,
      src:  candidate + "import external from \"@a/third-party\";\n",
      want: "import external from \"@a/third-party\";\n" + candidate,
    })
  }
  assertFormatRuleCases(t, "format/sort-imports", cases)
}
