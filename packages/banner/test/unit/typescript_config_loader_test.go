package banner_test

import (
  "path/filepath"
  "runtime"
  "strings"
  "testing"

  shared "github.com/samchon/ttsc/packages/banner/test/internal/shared"
)

// TestTypeScriptConfigLoader verifies the process a TypeScript banner.config is
// evaluated in: which launcher runs, what it is given and how its end is read.
//
// Fake launchers keep the case at the command and its payload.
// TestTypeScriptConfigLoaderPrecedence evaluates the generated loader itself.
//
//  1. Install a launcher and a compiler in the project, set neither tool variable, and require the launcher to report the compiler as its --binary.
//  2. Pin an executable launcher and load its payload.
//  3. Reject malformed output, then a failing process under a broken TEMP.
//  4. Reject a relative config path and, on Windows, a disk with no place for the loader.
//
// @evidence contracts/testing.md#behavioral-verification The config-file dispatcher prepares the loader on disk, starts the project's launcher through Node or the pinned executable directly, and returns the text of its envelope. Malformed output is a parse error. A process that ends with status 8 is named with its config and status but without the child's stderr. A relative path and an unavailable temporary directory fail before any process.
// @evidence contracts/testing.md#independent-expectations The project launcher echoes the argument after --binary and fails without one, so the authored compiler path is the only passing text. The other launchers print fixed bytes. None evaluates the config, whose own text would be wrong.
// @evidence contracts/testing.md#distinguishing-cases A launcher found through node_modules and one named by the environment take the two command shapes. A TEMP that is a file leaves the platform's own directory, so the load still reaches its launcher. Only with every Windows base refused does the directory error appear.
// @evidence contracts/testing.md#execution-ownership The owning loader performs its real file preparation and starts four fake launcher processes, one of them through Node. No TypeScript compiler or native sidecar runs.
func TestTypeScriptConfigLoader(t *testing.T) {
  shared.ShedConfigToolEnvironment(t)
  root := shared.BannerRealpathIfPossible(t.TempDir())
  text := func(config string) string {
    t.Helper()
    raw, err := shared.BannerLoadBannerConfigFile(config, filepath.Dir(config))
    if err != nil {
      t.Fatal(err)
    }
    object, _ := raw.(map[string]any)
    value, _ := object["text"].(string)
    return value
  }

  project := filepath.Join(root, "project")
  compiler := shared.SeedProjectTypeScript(t, project)
  shared.WriteFile(t, shared.SeedProjectTtscWithoutLauncher(t, project), `const args = process.argv.slice(2);
const index = args.indexOf("--binary");
if (index < 0 || index + 1 >= args.length) {
  process.stderr.write("the loader spawned this launcher without --binary\n");
  process.exit(3);
}
process.stdout.write(JSON.stringify({ complete: true, inputs: [], hashes: {}, realpaths: {}, value: { text: args[index + 1] } }));
`)
  installed := filepath.Join(project, "banner.config.ts")
  shared.WriteFile(t, installed, "export default { text: \"never read, the launcher is fake\" };\n")
  if got := text(installed); got != compiler {
    t.Fatalf("the loader passed --binary %q, want the project compiler %q", got, compiler)
  }

  config := filepath.Join(root, "plain", "banner.config.mts")
  shared.WriteFile(t, config, "export default { text: \"never read, the launcher is fake\" };\n")
  t.Setenv("TTSC_TTSX_BINARY", writeDirectLauncher(t, filepath.Join(root, "fake-ttsx"), `{"complete":true,"inputs":[],"hashes":{},"realpaths":{},"value":{"text":"from direct"}}`, "", 0))
  if got := text(config); got != "from direct" {
    t.Fatalf("direct launcher text = %q", got)
  }
  t.Setenv("TTSC_TTSX_BINARY", writeDirectLauncher(t, filepath.Join(root, "fake-ttsx-invalid"), "not-json", "", 0))
  if _, err := shared.BannerLoadBannerConfigFile(config, root); err == nil || !strings.Contains(err.Error(), "parse TypeScript config file") {
    t.Fatalf("malformed output: %v", err)
  }

  // A broken TEMP leaves the platform's own temporary directory, so the load
  // reaches the launcher. os.TempDir reads TMP/TEMP on Windows and TMPDIR
  // elsewhere.
  badTmp := filepath.Join(root, "not-a-directory")
  shared.WriteFile(t, badTmp, "file")
  for _, name := range []string{"TMP", "TEMP", "TMPDIR"} {
    t.Setenv(name, badTmp)
  }
  // The launcher's stderr goes straight to this process's stderr as it runs. The
  // error owes the caller which config failed and how the process ended.
  t.Setenv("TTSC_TTSX_BINARY", writeDirectLauncher(t, filepath.Join(root, "fake-ttsx-stderr"), "", "ts failed", 8))
  if _, err := shared.BannerLoadBannerConfigFile(config, root); err == nil ||
    !strings.Contains(err.Error(), "load TypeScript config file") ||
    !strings.Contains(err.Error(), config) ||
    !strings.Contains(err.Error(), "exit status 8") ||
    strings.Contains(err.Error(), "ts failed") {
    t.Fatalf("a failing process: %v", err)
  }

  if _, err := shared.BannerLoadBannerConfigFile("banner.config.ts", root); err == nil || !strings.Contains(err.Error(), "resolve relative config import") {
    t.Fatalf("a relative config path: %v", err)
  }
  if runtime.GOOS != "windows" {
    return
  }
  // The Windows platform candidate follows USERPROFILE. With it missing, no
  // identity directory and the nearest installation's .cache blocked, no base
  // remains.
  t.Setenv("USERPROFILE", filepath.Join(root, "profile-without-temp"))
  t.Setenv("TTSC_NATIVE_PLUGIN_RECORD_ROOT", "")
  shared.WriteFile(t, filepath.Join(filepath.Dir(config), "node_modules", ".cache"), "file")
  if _, err := shared.BannerLoadBannerConfigFile(config, root); err == nil || !strings.Contains(err.Error(), "create config loader tempdir") {
    t.Fatalf("no place for the loader: %v", err)
  }
}
