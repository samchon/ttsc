package main

import (
  "encoding/json"
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/wasm/host"
)

// request calls a registered plugin as the Worker does.
func request(t *testing.T, name, command, root string, extra ...host.Option) host.Response {
  t.Helper()
  api, err := host.NewAPI(host.Config{Plugins: playgroundPlugins()})
  if err != nil {
    t.Fatal(err)
  }
  options := host.Options{
    {Name: "name", Value: name},
    {Name: "cwd", Value: root},
    {Name: "tsconfig", Value: "tsconfig.json"},
  }
  if command != "" {
    options = append(options, host.Option{Name: "command", Value: command})
  }
  return api.Call("plugin", append(options, extra...))
}

// project writes a project of src/index.ts, and of one file outside its root,
// which resolves typia from the website's installation.
func project(t *testing.T, source, plugins string) string {
  t.Helper()
  typia, err := filepath.EvalSymlinks(filepath.Join("..", "..", "..", "node_modules", "typia"))
  if err != nil {
    t.Fatal(err)
  }
  if typia, err = filepath.Abs(typia); err != nil {
    t.Fatal(err)
  }
  parent := t.TempDir()
  root := filepath.Join(parent, "project")
  config, err := json.Marshal(map[string]any{
    "compilerOptions": map[string]any{
      "target": "ES2022", "module": "esnext", "moduleResolution": "bundler",
      "strict": true, "skipLibCheck": true, "types": []string{},
      "paths":   map[string]any{"typia": []string{filepath.ToSlash(filepath.Join(typia, "lib", "index.d.ts"))}},
      "plugins": json.RawMessage("[" + plugins + "]"),
    },
    "files": []string{"src/index.ts", "../outside.ts"},
  })
  if err != nil {
    t.Fatal(err)
  }
  if err := os.MkdirAll(filepath.Join(root, "src"), 0o755); err != nil {
    t.Fatal(err)
  }
  for name, text := range map[string]string{
    "tsconfig.json": string(config),
    "src/index.ts":  source,
    "../outside.ts": "export const outside = 1;\n",
  } {
    if err := os.WriteFile(filepath.Join(root, filepath.FromSlash(name)), []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  return root
}
