package linthost

import (
  "path/filepath"
  "slices"
  "testing"
)

// TestCheckServeEditLintsProvidersAcrossPackages verifies a body edit stays on
// the edited file when a global's provider and its consumer are in different
// workspace packages, and a change of the type the global uses does not
// (#2131).
//
// Sibling packages share one affected set, so a provider in one package used to
// widen the check of every package.
//
//  1. Check app, which reads a global that its sibling api declares, with a
//     type-scoped rule enabled in both packages.
//  2. Edit the body of the api file that declares the global's type, then that
//     type itself.
//  3. Require the body edit to run on the edited file, and the type edit on
//     every file with the consumer's new finding.
//
// @evidence contracts/testing.md#behavioral-verification Real check-serve cycles run a registered type-scoped rule over a temporary workspace and record each file.
// @evidence contracts/testing.md#independent-expectations The lists follow from the fixture's imports and which declaration the edit changes; each reply is compared with a cold check, and the awaited type determines the finding.
// @evidence contracts/testing.md#distinguishing-cases No import connects the consumer to the edited file, so only the global carries the type edit. The body edit has the same reach and changes no declaration. Providers within one package belong to TestCheckServeEditLintsProviderKinds.
// @evidence contracts/testing.md#execution-ownership In-process resident state over a temporary workspace.
func TestCheckServeEditLintsProvidersAcrossPackages(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  root := realProjectPath(t.TempDir())
  app, api := filepath.Join(root, "app"), filepath.Join(root, "packages", "api")
  edited := filepath.Join(api, "src", "a.ts")
  writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, packages/*]\n")
  for name, directory := range map[string]string{"app": app, "api": api} {
    writeFile(t, filepath.Join(directory, "package.json"), `{"name":"`+name+`","type":"module","devDependencies":{"@ttsc/lint":"workspace:*"}}`)
    writeFile(t, filepath.Join(directory, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
  }
  writeFile(t, edited, "export type Shape = Promise<number>;\nexport function body(): number { return 1; }\n")
  writeFile(t, filepath.Join(api, "src", "p.ts"), "import type { Shape } from \"./a\";\ndeclare global { const shared: Shape; }\n")
  writeFile(t, filepath.Join(app, "src", "main.ts"), "import \"../../packages/api/src/p\";\nexport const main = 1;\n")
  writeFile(t, filepath.Join(app, "src", "u.ts"), "export const read = async () => { await shared; };\n")

  recorder := registerTypeRuleRecorder(t)
  rules := `{"rules":{"typescript/await-thenable":"error","` + recorder.name + `":"error"}}`
  writeFile(t, filepath.Join(app, "lint.config.json"), rules)
  writeFile(t, filepath.Join(api, "lint.config.json"), rules)
  args := []string{"--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects"}
  base, err := parseSubcommandFlagsWithIO("check-serve", args, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  base.noEmit = true
  resident := &residentLint{
    t:        t,
    args:     append(slices.Clone(args), "--check-observations-json", filepath.Join(t.TempDir(), "observations.json")),
    base:     base,
    state:    workspaceCheckState(),
    recorder: recorder,
  }
  defer resident.state.close()

  everything := []string{"a.ts", "main.ts", "p.ts", "u.ts"}
  if got := resident.cycle("load", serveCheckRequest{}); !slices.Equal(got, everything) {
    t.Fatalf("load ran on %v, want %v", got, everything)
  }
  if resident.state.siblings[filepath.Join(api, "tsconfig.json")] == nil {
    t.Fatalf("api is no sibling: %v", resident.state.siblings)
  }
  for _, step := range []struct {
    name, text string
    want       []string
  }{
    {"body", "export type Shape = Promise<number>;\nexport function body(): number { return 2; }\n", []string{"a.ts"}},
    {"type", "export type Shape = number;\nexport function body(): number { return 2; }\n", everything},
    {"second body", "export type Shape = number;\nexport function body(): number { return 3; }\n", []string{"a.ts"}},
  } {
    writeFile(t, edited, step.text)
    if got := resident.cycle(step.name, serveCheckRequest{Changed: []string{edited}}); !slices.Equal(got, step.want) {
      t.Fatalf("%s ran on %v, want %v", step.name, got, step.want)
    }
  }
}
