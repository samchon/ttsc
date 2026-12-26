//go:build !js || !wasm

package linthost

import (
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestResidentObservationsFollowTheActiveSibling verifies that a whole
// package hit still contributes its own import proofs (#3236).
//
//  1. Borrow an app's Program with a boundary rule in its sibling only.
//  2. Require the sibling's directory proof on a whole-package hit.
//  3. Remove the sibling rule and require the proof to leave immediately.
//
// @evidence contracts/testing.md#behavioral-verification The borrowed workspace check returns the directory predicate. Its sibling counts whole-package hits.
// @evidence contracts/testing.md#independent-expectations Only the sibling rule reads the shared folder. The consumer always uses a syntax rule with no import reads.
// @evidence contracts/testing.md#distinguishing-cases The initial walk and a whole-package hit both need the proof. The same sibling with a different rule does not.
// @evidence contracts/testing.md#execution-ownership A temporary workspace uses the in-process package discovery fixture and an in-process Program.
func TestResidentObservationsFollowTheActiveSibling(t *testing.T) {
  root := realProjectPath(t.TempDir())
  app, api := filepath.Join(root, "app"), filepath.Join(root, "packages", "api")
  shared := filepath.Join(api, "src", "shared")
  const syntax = `{"rules":{"no-var":"error"}}`
  writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, 'packages/*']\n")
  writeFile(t, filepath.Join(app, "package.json"), `{"name":"app","devDependencies":{"@ttsc/lint":"*"}}`)
  writeFile(t, filepath.Join(api, "package.json"), `{"name":"api","devDependencies":{"@ttsc/lint":"*"}}`)
  writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"module":"ESNext","moduleResolution":"Bundler","noLib":true},"include":["src"]}`)
  writeFile(t, filepath.Join(api, "tsconfig.json"), `{"include":["src"]}`)
  writeFile(t, filepath.Join(app, "src", "main.ts"), "import '../../packages/api/src/app/provider';\n")
  writeFile(t, filepath.Join(api, "src", "app", "provider.ts"), "import '../shared/value';\n")
  writeFile(t, filepath.Join(shared, "value.ts"), "export {};\n")
  writeFile(t, filepath.Join(app, "lint.config.json"), syntax)
  writeFile(t, filepath.Join(api, "lint.config.json"), boundaryRulesOfApp)
  prog, diagnostics, err := loadFixtureProgram(t, app, loadProgramOptions{forceNoEmit: true})
  if err != nil || len(diagnostics) != 0 || prog == nil {
    t.Fatalf("load: %v, diagnostics: %v", err, diagnostics)
  }
  defer prog.close()
  args := []string{"--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects"}
  state := LoadedProgramCheckState{discovery: suppliedPackages()}
  check := func(step string, want bool) {
    t.Helper()
    result, err := state.CheckLoadedProgram(prog.tsProgram, prog.parsed, nil, osvfs.FS(), args, LoadedProgramHistory{})
    if err != nil {
      t.Fatalf("%s: %v", step, err)
    }
    if got := listingProof(result.Observations.InputObservations[shared]) != nil; got != want {
      t.Errorf("%s: sibling proof present = %t, want %t", step, got, want)
    }
  }
  check("initial", true)
  check("reused", true)
  sibling := state.siblings[filepath.Join(api, "tsconfig.json")]
  if sibling == nil || sibling.wholeHits.Load() != 1 {
    t.Fatal("expected a whole-package hit")
  }
  writeFile(t, filepath.Join(api, "lint.config.json"), syntax)
  check("retired", false)
}
