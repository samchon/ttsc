package linthost

import (
  "path/filepath"
  "slices"
  "testing"
)

// TestCheckServeEditLintsProviderKinds verifies a body edit stays on the
// edited file when an importer provides a module augmentation, an ambient
// module or a UMD export, and a change of the type that declaration uses
// does not (#2131).
//
// Those providers used to widen every edit that could reach them.
//
//  1. Load A, its importer M, provider P, consumer U and unrelated X.
//  2. Edit A's body, then the type P's declaration names.
//  3. Require the body edit to run on A, and the type edit on every file.
//
// @evidence contracts/testing.md#behavioral-verification Real check-serve cycles run a registered type-scoped rule and record each file.
// @evidence contracts/testing.md#independent-expectations The lists follow from the fixture's imports and which declaration the edit changes.
// @evidence contracts/testing.md#distinguishing-cases A body edit and a type edit are separate, for an augmentation, an ambient module and a UMD export.
// @evidence contracts/testing.md#execution-ownership In-process resident state over temporary projects.
func TestCheckServeEditLintsProviderKinds(t *testing.T) {
  runBesideOthers(t)
  everything := []string{"a.ts", "leaf.ts", "m.ts", "p.ts", "u.ts", "x.ts"}
  body := "export interface Shape { size: number }\nexport function body(): number { return 1; }\n"
  typed := "export interface Shape { size: string }\nexport function body(): number { return 1; }\n"
  for _, c := range []struct{ name, provider, consumer string }{
    {
      "module augmentation",
      "import { Shape } from \"./m\";\nimport \"./leaf\";\ndeclare module \"./leaf\" { interface Box { value: Shape } }\n",
      "import { Box } from \"./leaf\";\nexport const read = (box: Box): number => box.value.size;\n",
    },
    {
      "ambient module",
      "import { Shape } from \"./m\";\ndeclare module \"ambient\" { export const value: Shape; }\n",
      "export const read = 1;\n",
    },
    {
      "UMD export",
      "import { Shape } from \"./m\";\nexport as namespace Api;\nexport const value: Shape = null!;\n",
      "export const read = 1;\n",
    },
  } {
    t.Run(c.name, func(t *testing.T) {
      t.Parallel()
      root := t.TempDir()
      writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","strict":true,"noEmit":true,"types":[]},"include":["*.ts"]}`)
      writeFile(t, filepath.Join(root, "a.ts"), body)
      writeFile(t, filepath.Join(root, "m.ts"), "export { type Shape } from \"./a\";\n")
      writeFile(t, filepath.Join(root, "leaf.ts"), "export interface Box { value: number }\n")
      writeFile(t, filepath.Join(root, "p.ts"), c.provider)
      writeFile(t, filepath.Join(root, "u.ts"), c.consumer)
      writeFile(t, filepath.Join(root, "x.ts"), "export const x = 1;\n")
      resident := newResidentLint(t, root)
      if got := resident.cycle("load", serveCheckRequest{}); !slices.Equal(got, everything) {
        t.Fatalf("load ran on %v, want %v", got, everything)
      }
      path := filepath.Join(root, "a.ts")
      writeFile(t, path, "export interface Shape { size: number }\nexport function body(): number { return 2; }\n")
      if got := resident.cycle("body", serveCheckRequest{Changed: []string{path}}); !slices.Equal(got, []string{"a.ts"}) {
        t.Fatalf("body ran on %v", got)
      }
      writeFile(t, path, typed)
      if got := resident.cycle("type", serveCheckRequest{Changed: []string{path}}); !slices.Equal(got, everything) {
        t.Fatalf("type ran on %v, want %v", got, everything)
      }
    })
  }
}
