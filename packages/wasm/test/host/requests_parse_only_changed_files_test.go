package host_test

import (
  "context"
  "fmt"
  "os"
  "path/filepath"
  "runtime"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/wasm/host"
)

// parseCounter prints how many files its own load of the project parsed.
type parseCounter struct{ root string }

func (parseCounter) Name() string { return "counter" }

func (counter parseCounter) Run(invocation *host.PluginInvocation) int {
  prog, diags, err := invocation.Files.LoadProgram(counter.root, "tsconfig.json", driver.LoadProgramOptions{
    ForceNoEmit: true,
    CountParses: true,
  })
  if err != nil || len(diags) != 0 {
    fmt.Fprintf(invocation.Stderr, "%v %v", err, diags)
    return 2
  }
  defer prog.Close()
  fmt.Fprint(invocation.Stdout, prog.ParsedFiles())
  return 0
}

// TestRequestsParseOnlyChangedFiles verifies the requests of one API share the
// files that did not change.
//
// Every request loads its own Program. Each parsed the default library again,
// three times for one keystroke in the playground (samchon/ttsc#2806).
//
//  1. Run each endpoint that loads a Program, collect garbage, and require that
//     a plugin's Program over the same project parses nothing.
//  2. Edit a source, and require that the plugin parses that file alone.
//  3. Run the plugin without an API, and require that it parses every file.
//
// @evidence contracts/testing.md#behavioral-verification Real endpoints and a registered plugin load one project, and the driver counts the files each load parsed.
// @evidence contracts/testing.md#independent-expectations An unchanged project has nothing to parse and an edit changes one file; a call outside an API has no earlier request.
// @evidence contracts/testing.md#distinguishing-cases The collection between the requests separates files that are kept from files that are only cached weakly.
// @evidence contracts/testing.md#execution-ownership Runs the compiler as a library in the native test process, without a JavaScript runtime or a built wasm.
func TestRequestsParseOnlyChangedFiles(t *testing.T) {
  root := writeProject(t, "export const value = 1;\n")
  if err := os.WriteFile(
    filepath.Join(root, "tsconfig.json"),
    []byte(`{"compilerOptions":{"lib":["es5"],"types":[],"strict":true},"files":["src/index.ts"]}`),
    0o644,
  ); err != nil {
    t.Fatal(err)
  }
  plugin := parseCounter{root}
  parsed := func(result host.APIResult) string {
    t.Helper()
    if result.Code != 0 {
      t.Fatalf("the plugin failed: %#v", result)
    }
    return result.Stdout
  }

  for edit, endpoint := range []string{"build", "check", "transform", "snapshot"} {
    api, err := host.NewAPI(host.Config{Plugins: []host.Plugin{plugin}})
    if err != nil {
      t.Fatal(err)
    }
    count := func() string {
      t.Helper()
      runtime.GC()
      return parsed(api.Call("plugin", options(map[string]any{"name": "counter"})).APIResult)
    }
    response := api.Call(endpoint, options(map[string]any{"cwd": root}))
    if response.Code != 0 {
      t.Fatalf("%s = %#v", endpoint, response)
    }
    if endpoint == "snapshot" {
      // A held snapshot would keep its files by itself.
      payload[host.ReleaseSnapshotResult](t, api, "releaseSnapshot", map[string]any{"handle": "snap-1"})
    }
    if got := count(); got != "0" {
      t.Errorf("after %s an unchanged project parsed %s files", endpoint, got)
    }
    text := fmt.Sprintf("export const value = %d;\n", edit+2)
    if err := os.WriteFile(filepath.Join(root, "src", "index.ts"), []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
    if got := count(); got != "1" {
      t.Errorf("after %s and an edit the project parsed %s files", endpoint, got)
    }
  }

  if got := parsed(host.InvokePlugin(context.Background(), plugin, "", nil)); got == "0" || got == "1" {
    t.Errorf("a plugin without an API parsed %s files", got)
  }
}
