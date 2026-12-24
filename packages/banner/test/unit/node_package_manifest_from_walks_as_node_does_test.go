package banner_test

import (
  "path/filepath"
  "testing"

  shared "github.com/samchon/ttsc/packages/banner/test/internal/shared"
)

// TestNodePackageManifestFromWalksAsNodeDoes verifies the upward walk that finds
// both the launcher and the compiler of a project.
//
// Node derives its search paths from the absolute importer and proposes no
// node_modules directly inside another. Walking a relative name would end at
// "." after one step, or answer with a relative path that a child in another
// directory resolves wrongly. The platform package of a compiler is found
// because it is the sibling of `typescript` in one node_modules.
//
// 1. Install a package, a sibling, and a decoy in node_modules/node_modules.
// 2. Resolve the sibling from the package and from two relative config names below the install.
// 3. Require nothing for an absent package, a blank importer and a blank package.
//
// @evidence contracts/testing.md#behavioral-verification The walk returns the absolute sibling manifest from an importer inside node_modules, from a bare config name in a nested working directory and from ../../banner.config.ts. An absent scoped package, a blank importer and a blank package name return nothing.
// @evidence contracts/testing.md#independent-expectations Node's Module._nodeModulePaths starts at the absolute importer and skips a directory already named node_modules. The fixture writes the sibling and the decoy at two literal paths.
// @evidence contracts/testing.md#distinguishing-cases The decoy would win if the walk entered node_modules/node_modules. A walk over the unresolved name finds nothing for the bare config and a relative path for the other. The absent name is fictional, so no install above the fixture answers for it.
// @evidence contracts/testing.md#execution-ownership The helper runs in the Go test process over ordinary manifests, with a working directory that testing restores. No package is imported.
func TestNodePackageManifestFromWalksAsNodeDoes(t *testing.T) {
  root := shared.BannerRealpathIfPossible(t.TempDir())
  modules := filepath.Join(root, "node_modules")
  host := filepath.Join(modules, "host", "package.json")
  want := filepath.Join(modules, "sibling", "package.json")
  shared.WriteFile(t, host, `{"name":"host"}`)
  shared.WriteFile(t, want, `{"name":"sibling"}`)
  shared.WriteFile(t, filepath.Join(modules, "node_modules", "sibling", "package.json"), `{"name":"decoy"}`)
  nested := filepath.Join(root, "project", "nested")
  shared.WriteFile(t, filepath.Join(nested, "banner.config.ts"), "export default {};\n")
  t.Chdir(nested)

  const absent = "@ttsc/fixture-package-that-is-never-installed"
  for _, scenario := range []struct{ anchor, pkg, want string }{
    {host, "sibling", want},
    {"banner.config.ts", "sibling", want},
    {filepath.Join("..", "..", "banner.config.ts"), "sibling", want},
    {host, absent, ""},
    {"banner.config.ts", absent, ""},
    {"   ", "sibling", ""},
    {host, "", ""},
  } {
    if got := bannerNodePackageManifestFrom(scenario.anchor, scenario.pkg); got != scenario.want {
      t.Errorf("manifest of %q from %q = %q, want %q", scenario.pkg, scenario.anchor, got, scenario.want)
    }
  }
}
