package combined_test

import (
  "bytes"
  "encoding/json"
  "maps"
  "os"
  "path/filepath"
  "strings"
  "testing"

  _ "github.com/samchon/ttsc/packages/banner/driver"
  _ "github.com/samchon/ttsc/packages/paths/driver"
  _ "github.com/samchon/ttsc/packages/strip/driver"
  "github.com/samchon/ttsc/packages/ttsc/utility"

  shared "github.com/samchon/ttsc/packages/paths/test/internal/shared"
)

// TestOneBuildAppliesEveryLinkedUtility verifies that the banner, paths and strip
// plugins of one host each keep their whole effect in one build.
//
// Every plugin has cases of its own, and each of those links that plugin alone.
// Here a statement disappears before a rewritten import and below an added
// preamble, so a plugin that worked on the tree or the positions another one left
// behind shows in the text or in the maps.
//
//  1. Build one module that every plugin changes, with declarations and both maps.
//  2. Compare the whole JavaScript and declaration text.
//  3. Decode both maps and require the authored line of every statement.
//
// @evidence contracts/testing.md#behavioral-verification RunBuildWithIO emits one module through the three registered plugins. The JavaScript and the declaration file equal their complete expected text, and both maps lead each statement to the line it was written on.
// @evidence contracts/testing.md#independent-expectations Both output texts and every line number are literals derived from the authored module. The decoder follows the source map format and shares no code with the product.
// @evidence contracts/testing.md#distinguishing-cases The declaration file keeps the type import that the JavaScript drops, so each names another authored line first. Two statements are stripped between the import and the export, which moves the export in the output alone.
// @evidence contracts/testing.md#execution-ownership TestOneBuildAppliesEveryLinkedUtility has a package of its own, because the plugins of a test binary are those it links. It builds a temporary project in the Go test process, reads JSON configs and starts nothing.
func TestOneBuildAppliesEveryLinkedUtility(t *testing.T) {
  root := shared.SeedProject(t, map[string]string{
    "tsconfig.json":      `{"compilerOptions":{"target":"ES2022","lib":["ES5"],"module":"ES2022","moduleResolution":"bundler","strict":true,"declaration":true,"sourceMap":true,"declarationMap":true,"paths":{"@lib/*":["./src/lib/*"]},"outDir":"dist","rootDir":"src"},"include":["src"]}`,
    "banner.config.json": `{"text":"Combined"}`,
    "strip.config.json":  `{"calls":["console.log"],"statements":["debugger"]}`,
    "src/lib/message.ts": "export interface IMessage {\n  text: string;\n}\nexport const message: IMessage = { text: \"ok\" };\n",
    "src/main.ts": `import type { IMessage } from "@lib/message";
import { message } from "@lib/message";
declare const console: { log(text: string): void };
debugger;
console.log("gone");
export const value: IMessage = message;
`,
  })
  // A host pairs its manifest with the plugins in their link order, which Go
  // sorts by import path.
  manifest, err := json.Marshal([]map[string]any{
    {"name": "@ttsc/banner", "stage": "transform", "config": map[string]any{"transform": "@ttsc/banner", "configFile": filepath.Join(root, "banner.config.json")}},
    {"name": "@ttsc/paths", "stage": "transform", "config": map[string]any{"transform": "@ttsc/paths"}},
    {"name": "@ttsc/strip", "stage": "transform", "config": map[string]any{"transform": "@ttsc/strip", "configFile": filepath.Join(root, "strip.config.json")}},
  })
  if err != nil {
    t.Fatal(err)
  }
  var stdout, stderr bytes.Buffer
  if status := utility.RunBuildWithIO([]string{"--cwd", root, "--emit", "--plugins-json", string(manifest)}, &stdout, &stderr); status != 0 {
    t.Fatalf("status=%d stdout=%s stderr=%s", status, stdout.String(), stderr.String())
  }

  const preamble = "/**\n * ----------------------------------------------------------------\n * Combined\n *\n * @packageDocumentation\n */\n"
  for _, output := range []struct {
    name, text string
    lines      map[int]int
  }{
    {
      "main.js",
      "import { message } from \"./lib/message.js\";\nexport const value = message;\n//# sourceMappingURL=main.js.map",
      map[int]int{6: 1, 7: 5},
    },
    {
      "main.d.ts",
      "import type { IMessage } from \"./lib/message.js\";\nexport declare const value: IMessage;\n//# sourceMappingURL=main.d.ts.map",
      map[int]int{6: 0, 7: 5},
    },
  } {
    text, err := os.ReadFile(filepath.Join(root, "dist", output.name))
    if err != nil {
      t.Fatal(err)
    }
    if string(text) != preamble+output.text {
      t.Errorf("%s holds:\n%s\nwant:\n%s", output.name, text, preamble+output.text)
    }
    raw, err := os.ReadFile(filepath.Join(root, "dist", output.name+".map"))
    if err != nil {
      t.Fatal(err)
    }
    var sourceMap struct {
      Mappings string   `json:"mappings"`
      Sources  []string `json:"sources"`
    }
    if err := json.Unmarshal(raw, &sourceMap); err != nil {
      t.Fatal(err)
    }
    if lines := authoredLines(sourceMap.Mappings); !maps.Equal(lines, output.lines) || len(sourceMap.Sources) != 1 || sourceMap.Sources[0] != "../src/main.ts" {
      t.Errorf("%s.map leads to lines %v of %q, want %v", output.name, lines, sourceMap.Sources, output.lines)
    }
  }
}

// authoredLines returns the source line of the first mapping on each generated
// line that has one.
func authoredLines(mappings string) map[int]int {
  const digits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  lines := map[int]int{}
  source := 0
  for generated, group := range strings.Split(mappings, ";") {
    for _, segment := range strings.Split(group, ",") {
      fields, value, shift := []int{}, 0, 0
      for _, char := range segment {
        digit := strings.IndexRune(digits, char)
        value |= (digit & 31) << shift
        shift += 5
        if digit&32 == 0 {
          if value&1 != 0 {
            value = -value
          }
          fields, value, shift = append(fields, value/2), 0, 0
        }
      }
      if len(fields) < 4 {
        continue
      }
      source += fields[2]
      if _, seen := lines[generated]; !seen {
        lines[generated] = source
      }
    }
  }
  return lines
}
