package host_test

import (
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/wasm/host"
)

// writeProject writes a project of the given src/index.ts and a src/broken.ts
// with one type error, and returns its root.
func writeProject(t *testing.T, source string) string {
  t.Helper()
  root := t.TempDir()
  if err := os.MkdirAll(filepath.Join(root, "src"), 0o755); err != nil {
    t.Fatal(err)
  }
  for name, text := range map[string]string{
    "tsconfig.json": `{"compilerOptions":{"strict":true,"rootDir":"src","outDir":"dist"},"files":["src/index.ts","src/broken.ts"]}`,
    "src/index.ts":  source,
    "src/broken.ts": "export const wrong: number = \"text\";\n",
  } {
    if err := os.WriteFile(filepath.Join(root, filepath.FromSlash(name)), []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  return root
}

// options turns an authored map into a request. Its order is not significant
// for the endpoints that use it.
func options(values map[string]any) host.Options {
  out := host.Options{}
  for name, value := range values {
    out = append(out, host.Option{Name: name, Value: value})
  }
  return out
}

// payload decodes the result of a request that must succeed.
func payload[T any](t *testing.T, api *host.API, endpoint string, values map[string]any) T {
  t.Helper()
  response := api.Call(endpoint, options(values))
  if response.Code != 0 || response.Stderr != "" {
    t.Fatalf("%s failed: %#v", endpoint, response)
  }
  var out T
  if err := json.Unmarshal([]byte(response.Result), &out); err != nil {
    t.Fatal(err)
  }
  return out
}

// refuse requires a usage error that explains itself and carries no payload.
func refuse(t *testing.T, api *host.API, endpoint string, values map[string]any) {
  t.Helper()
  response := api.Call(endpoint, options(values))
  if response.Code != 2 || response.Result != "" || strings.TrimSpace(response.Stderr) == "" {
    t.Fatalf("%s(%v) = %#v, want a usage error", endpoint, values, response)
  }
}
