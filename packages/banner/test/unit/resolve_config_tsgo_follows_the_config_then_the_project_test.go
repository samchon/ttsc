package banner_test

import (
  "os"
  "path/filepath"
  "testing"

  shared "github.com/samchon/ttsc/packages/banner/test/internal/shared"
)

// TestResolveConfigTsgoFollowsTheConfigThenTheProject verifies which native
// compiler evaluates a TypeScript banner.config.
//
// An explicit TTSC_TSGO_BINARY wins. Otherwise the install the config file can
// see answers, because its imports were written against that toolchain, and the
// project's install answers for a config outside the project. An incomplete
// install answers nothing: the child's own diagnostic then names the missing
// package, which a guessed path would replace with a failed spawn.
//
// 1. Seed one install layout per row and clear both tool variables.
// 2. Resolve from the config file and the project root.
// 3. Compare with the compiler the layout places, or with none.
//
// @evidence contracts/testing.md#behavioral-verification For twelve layouts the resolver returns the exact executable path the fixture wrote, or nothing. It reaches a compiler beside the config, one at the project root only, one beside the real directory of an install linked by an absolute or a relative target and one whose manifest starts with a byte order mark. It keeps a pinned path verbatim. It refuses an unreadable manifest of the project or the install, and an install without TypeScript, platform package or executable.
// @evidence contracts/testing.md#independent-expectations The fixture lays out npm's typescript manifest and platform package itself, and pnpm's store places that package beside the real directory, not the link. Node skips a byte order mark in package.json. The platform names have their own literal table.
// @evidence contracts/testing.md#distinguishing-cases The nested and the pinned row each compete with a usable root install. The marked manifest differs from the plain one by U+FEFF alone. Each unreadable manifest lies in an otherwise usable install. Each incomplete row removes one more part than the next. Native aliases beside a JavaScript compiler have their own case.
// @evidence contracts/testing.md#execution-ownership The resolver runs in the Go test process over manifests and empty executables. Two rows link a directory, on Windows through a junction where a symbolic link is refused. No compiler is started.
func TestResolveConfigTsgoFollowsTheConfigThenTheProject(t *testing.T) {
  platform, arch := shared.BannerNodePlatformPair()
  for _, scenario := range []struct {
    name string
    // config is relative to the fixture. The project is always "project".
    config string
    // seed returns the compiler the resolution must name.
    seed func(t *testing.T, base string) string
  }{
    {"beside the config", "project/banner.config.ts", func(t *testing.T, base string) string {
      return shared.SeedProjectTypeScript(t, filepath.Join(base, "project"))
    }},
    {"at the project of an outside config", "shared/banner.config.ts", func(t *testing.T, base string) string {
      requireNoAmbientInstall(t, base, "typescript")
      return shared.SeedProjectTypeScript(t, filepath.Join(base, "project"))
    }},
    {"beside the config before the project", "project/packages/app/banner.config.ts", func(t *testing.T, base string) string {
      shared.SeedProjectTypeScript(t, filepath.Join(base, "project"))
      return shared.SeedProjectTypeScript(t, filepath.Join(base, "project", "packages", "app"))
    }},
    {"behind a byte order mark", "project/banner.config.ts", func(t *testing.T, base string) string {
      requireNoAmbientInstall(t, base, "typescript")
      root := filepath.Join(base, "project")
      want := shared.SeedProjectTypeScript(t, root)
      manifest := filepath.Join(root, "node_modules", "typescript", "package.json")
      shared.WriteFile(t, manifest, "\uFEFF"+readFile(t, manifest))
      return want
    }},
    {"beside the real directory of a linked install", "project/banner.config.ts", func(t *testing.T, base string) string {
      store := filepath.Join(base, ".store", "typescript@5")
      want := shared.SeedProjectTypeScript(t, store)
      link := filepath.Join(base, "project", "node_modules", "typescript")
      if err := os.MkdirAll(filepath.Dir(link), 0o755); err != nil {
        t.Fatal(err)
      }
      linkDirectory(t, filepath.Join(store, "node_modules", "typescript"), link)
      return want
    }},
    {"behind a relative link", "project/banner.config.ts", func(t *testing.T, base string) string {
      store := filepath.Join(base, ".store", "typescript@5")
      want := shared.SeedProjectTypeScript(t, store)
      link := filepath.Join(base, "project", "node_modules", "typescript")
      if err := os.MkdirAll(filepath.Dir(link), 0o755); err != nil {
        t.Fatal(err)
      }
      // A junction holds no relative target, so an account without the
      // privilege for a symbolic link repeats the row above.
      if err := os.Symlink(filepath.Join("..", "..", ".store", "typescript@5", "node_modules", "typescript"), link); err != nil {
        linkDirectory(t, filepath.Join(store, "node_modules", "typescript"), link)
      }
      return want
    }},
    {"pinned by the environment", "project/banner.config.ts", func(t *testing.T, base string) string {
      shared.SeedProjectTypeScript(t, filepath.Join(base, "project"))
      pinned := filepath.Join(base, "pinned", "tsc")
      t.Setenv("TTSC_TSGO_BINARY", pinned)
      return pinned
    }},
    {"below a manifest that does not parse", "project/banner.config.ts", func(t *testing.T, base string) string {
      root := filepath.Join(base, "project")
      shared.SeedProjectTypeScript(t, root)
      shared.WriteFile(t, filepath.Join(root, "package.json"), `{`)
      return ""
    }},
    {"behind an install whose manifest does not parse", "project/banner.config.ts", func(t *testing.T, base string) string {
      root := filepath.Join(base, "project")
      shared.SeedProjectTypeScript(t, root)
      shared.WriteFile(t, filepath.Join(root, "node_modules", "typescript", "package.json"), `{`)
      return ""
    }},
    {"without typescript", "project/banner.config.ts", func(t *testing.T, base string) string {
      requireNoAmbientInstall(t, base, "typescript")
      return ""
    }},
    {"without the platform package", "project/banner.config.ts", func(t *testing.T, base string) string {
      requireNoAmbientInstall(t, base, "@typescript/typescript-"+platform+"-"+arch)
      shared.WriteFile(t, filepath.Join(base, "project", "node_modules", "typescript", "package.json"), `{"name":"typescript"}`)
      return ""
    }},
    {"without the executable", "project/banner.config.ts", func(t *testing.T, base string) string {
      shared.SeedProjectTypeScriptWithoutCompiler(t, filepath.Join(base, "project"))
      return ""
    }},
  } {
    t.Run(scenario.name, func(t *testing.T) {
      shared.ShedConfigToolEnvironment(t)
      base := shared.BannerRealpathIfPossible(t.TempDir())
      want := scenario.seed(t, base)
      anchors := shared.BannerConfigToolAnchors(filepath.Join(base, filepath.FromSlash(scenario.config)), filepath.Join(base, "project"))
      if got := shared.BannerResolveConfigTsgo(anchors); got != want {
        t.Fatalf("resolveConfigTsgo = %q, want %q", got, want)
      }
    })
  }
}
