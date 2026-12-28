package banner_test

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "runtime"
  "strings"
  "testing"

  shared "github.com/samchon/ttsc/packages/banner/test/internal/shared"
  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
  "github.com/samchon/ttsc/packages/ttsc/utility"
)

// linkDirectory makes link name the directory target: a junction on Windows,
// where a symbolic link needs a privilege, and a symbolic link elsewhere.
func linkDirectory(t *testing.T, target, link string) {
  t.Helper()
  create := os.Symlink
  if runtime.GOOS == "windows" {
    create = func(target, link string) error { return windowsjunction.Create(link, target) }
  }
  if err := create(target, link); err != nil {
    t.Fatal(err)
  }
}

// runPlugin runs the sidecar command dispatch in this process and captures its
// status and both streams. The banner registration comes from the driver import
// in linkname_helpers_test.go; the shared utility host does the project work.
func runPlugin(t *testing.T, args ...string) (int, string, string) {
  t.Helper()
  var stdout, stderr bytes.Buffer
  code := utility.RunCommandWithIO("@ttsc/banner", "0.0.1", args, &stdout, &stderr)
  return code, stdout.String(), stderr.String()
}

// seedProject materializes a project-shaped fixture tree. The banner plugin is
// tested through real tsconfig projects rather than mocked compiler inputs.
func seedProject(t *testing.T, files map[string]string) string {
  t.Helper()
  root := t.TempDir()
  for name, text := range files {
    file := filepath.Join(root, filepath.FromSlash(name))
    if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  return root
}

// mustJSON serializes plugin manifests used by the sidecar command tests.
func mustJSON(t *testing.T, value any) string {
  t.Helper()
  data, err := json.Marshal(value)
  if err != nil {
    t.Fatal(err)
  }
  return string(data)
}

// readFile reads emitted project output and fails the test with the path still
// present in the stack when output is missing.
func readFile(t *testing.T, file string) string {
  t.Helper()
  data, err := os.ReadFile(file)
  if err != nil {
    t.Fatal(err)
  }
  return string(data)
}

// bannerManifest builds the plugin manifest shape that ttsc passes to native
// plugins through --plugins-json. It writes banner.config.json into dir, the
// format that needs no Node process, and names it as "configFile".
func bannerManifest(t *testing.T, dir, text string) string {
  t.Helper()
  configFile := filepath.Join(dir, "banner.config.json")
  shared.WriteFile(t, configFile, mustJSON(t, map[string]string{"text": text}))
  return mustJSON(t, []map[string]any{{
    "name":  "@ttsc/banner",
    "stage": "transform",
    "config": map[string]any{
      "transform":  "@ttsc/banner",
      "configFile": configFile,
    },
  }})
}

// bannerPrefix mirrors the JSDoc banner text expected from the shared utility
// transform host, keeping build assertions focused on the sidecar contract.
func bannerPrefix(text string) string {
  sep := strings.Repeat("-", 64)
  return "/**\n * " + sep + "\n * " + text + "\n *\n * @packageDocumentation\n */\n"
}
