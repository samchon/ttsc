package banner_test

import (
  "path/filepath"
  "reflect"
  "testing"

  shared "github.com/samchon/ttsc/packages/banner/test/internal/shared"
)

// TestTtsxCommandRunsTheLauncherItResolves verifies which launcher evaluates a
// TypeScript banner.config and the command line that starts it.
//
// An explicit TTSC_TTSX_BINARY wins, so a plugin spawned by ttsc keeps the
// launcher that spawned it. Otherwise the project's own ttsc install answers,
// because a bare name works only where a global install put it on PATH. That
// bare name stays the last resort.
//
// 1. Build the command for a project with an install, without one and with an unbuilt one.
// 2. Repeat for a pinned script and a pinned executable beside an install.
// 3. Compare the resolved launcher and the whole argument list.
//
// @evidence contracts/testing.md#behavioral-verification For five layouts the resolver returns the project's lib/launcher/ttsx.js, the pinned path or the bare name, and the built command holds exactly the expected arguments: a script launcher follows the Node binary, anything else is started directly, and the caller's arguments keep their order.
// @evidence contracts/testing.md#independent-expectations The npm layout places ttsx.js under lib/launcher, and the fixture writes that path itself. TTSC_NODE_BINARY names a literal, so the first argument is known too.
// @evidence contracts/testing.md#distinguishing-cases Both pins compete with a usable install. An install whose launcher is missing differs from no install at all, yet both must fall back. The extension table covers each script suffix beside a plain executable and .cmd.
// @evidence contracts/testing.md#execution-ownership Resolution and exec.Cmd construction run in the Go test process over ordinary fixture files. Nothing is started.
func TestTtsxCommandRunsTheLauncherItResolves(t *testing.T) {
  node := filepath.Join("bin", "node-of-the-host.exe")
  for _, scenario := range []struct {
    name        string
    seed        func(t *testing.T, root string) string
    throughNode bool
  }{
    {"project install", seedProjectTtsc, true},
    {"no install", func(t *testing.T, root string) string {
      requireNoAmbientInstall(t, root, "ttsc")
      return "ttsx"
    }, false},
    {"install without a launcher", func(t *testing.T, root string) string {
      shared.SeedProjectTtscWithoutLauncher(t, root)
      return "ttsx"
    }, false},
    {"pinned script", func(t *testing.T, root string) string {
      seedProjectTtsc(t, root)
      pinned := filepath.Join(root, "pinned", "ttsx.js")
      t.Setenv("TTSC_TTSX_BINARY", pinned)
      return pinned
    }, true},
    {"pinned executable", func(t *testing.T, root string) string {
      seedProjectTtsc(t, root)
      pinned := filepath.Join(root, "pinned", "ttsx")
      t.Setenv("TTSC_TTSX_BINARY", pinned)
      return pinned
    }, false},
  } {
    t.Run(scenario.name, func(t *testing.T) {
      shared.ShedConfigToolEnvironment(t)
      t.Setenv("TTSC_NODE_BINARY", node)
      root := shared.BannerRealpathIfPossible(t.TempDir())
      launcher := scenario.seed(t, root)
      anchors := shared.BannerConfigToolAnchors(filepath.Join(root, "banner.config.ts"), root)
      if got := bannerResolveTtsxLauncher(anchors); got != launcher {
        t.Errorf("launcher = %q, want %q", got, launcher)
      }
      want := []string{launcher, "--no-plugins", "loader.mts"}
      if scenario.throughNode {
        want = append([]string{node}, want...)
      }
      if got := shared.BannerTtsxCommand(anchors, "--no-plugins", "loader.mts").Args; !reflect.DeepEqual(got, want) {
        t.Errorf("command = %q, want %q", got, want)
      }
    })
  }
  for launcher, script := range map[string]bool{
    "ttsx.js": true, "ttsx.cjs": true, "ttsx.mjs": true, "ttsx.ts": true, "ttsx.cts": true, "ttsx.MTS": true,
    "ttsx": false, "ttsx.cmd": false,
  } {
    if got := bannerShouldRunTtsxThroughNode(launcher); got != script {
      t.Errorf("%s runs through Node: %v, want %v", launcher, got, script)
    }
  }
}
