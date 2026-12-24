package ttsc_test

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/utility"
)

type failureGraphMutationProbe struct{ calls *int }

func (plugin failureGraphMutationProbe) ApplyProgram(*driver.Program, driver.PluginContext) error {
  *plugin.calls++
  return nil
}

// TestTransformFailureRetainsMissingResolutionGraph verifies invalid Programs
// publish their missing dependency observations without running source mutations.
// The same failed check publishes its compiler graph through the negotiated
// metadata channel before the existing dependency repair recovers transformation.
//
// A diagnostic names the importer, not the unresolved declaration. Watch hosts
// need the original Program's graph to observe a dependency-only repair.
//
// 1. Transform an unresolved type-only package import through the utility host.
// 2. Require structured diagnostics, its missing candidate, and no source output.
// 3. Restore only the declaration and verify the next transform runs the plugin.
//
// @evidence contracts/testing.md#behavioral-verification RunTransformWithIO over an unresolved type-only import returns structured diagnostics, the missing candidate in the graph and no source output, and after only the declaration is restored the next transform runs the plugin.
// @evidence contracts/testing.md#independent-expectations The diagnostics, the missing candidate and the plugin call count are literal expectations.
// @evidence contracts/testing.md#distinguishing-cases The invalid program (no plugin call, graph kept) contrasts with the repaired program (plugin called once).
// @evidence contracts/testing.md#execution-ownership TestTransformFailureRetainsMissingResolutionGraph is a Go unit test in the test/utility process: it calls the utility host entrypoint in-process with captured streams and a temporary project, installing no consumer and starting no product process.
func TestTransformFailureRetainsMissingResolutionGraph(t *testing.T) {
  t.Parallel()
  calls := 0
  linked := []any{failureGraphMutationProbe{calls: &calls}}
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"module":"commonjs","target":"es2020","strict":true},"files":["main.ts"]}`)
  writeProjectFile(t, root, "main.ts", "import type { Shape } from 'typed-dep';\nexport const value: Shape = { id: 1 };\n")
  writeProjectFile(t, root, "node_modules/typed-dep/package.json", `{"types":"missing.d.ts"}`)
  args := []string{"--cwd", root, "--plugins-json", `[{"name":"probe","stage":"transform","config":{}}]`}
  var stdout, stderr bytes.Buffer
  code := utilityRunTransform(args, linked, &stdout, &stderr)
  var result struct {
    TypeScript  map[string]string `json:"typescript"`
    Diagnostics []struct {
      Category  string  `json:"category"`
      Code      int     `json:"code"`
      File      *string `json:"file"`
      Start     *int    `json:"start"`
      Length    *int    `json:"length"`
      Line      int     `json:"line"`
      Character int     `json:"character"`
    } `json:"diagnostics"`
    Graph *driver.TransformGraph `json:"graph"`
  }
  if err := json.Unmarshal(stdout.Bytes(), &result); err != nil {
    t.Fatalf("failure must be a JSON envelope: %v; stdout=%s stderr=%s", err, &stdout, &stderr)
  }
  if code != 2 || len(result.TypeScript) != 0 || calls != 0 {
    t.Fatalf("failure ran a mutation or published output: code=%d calls=%d result=%+v", code, calls, result)
  }
  if len(result.Diagnostics) != 1 || result.Diagnostics[0].Code != 2307 || result.Diagnostics[0].Category != "error" || result.Diagnostics[0].File == nil {
    t.Fatalf("missing structured compiler diagnostic: %+v", result.Diagnostics)
  }
  if !strings.Contains(stderr.String(), "TS2307") {
    t.Fatalf("the refusal is not reported to the reader: %q", &stderr)
  }
  // 'typed-dep' with its quotes is 11 characters, after 27 of the first line.
  if at := result.Diagnostics[0]; at.Start == nil || *at.Start != 27 || at.Length == nil || *at.Length != 11 || at.Line != 1 || at.Character != 28 {
    t.Fatalf("the diagnostic does not stand at the module name: %+v", at)
  }
  if filepath.Clean(*result.Diagnostics[0].File) != filepath.Join(root, "main.ts") {
    t.Fatalf("missing dependency diagnostic belongs to %q, want main.ts", *result.Diagnostics[0].File)
  }
  if result.Graph == nil || !slices.Contains(result.Graph.Candidates["main.ts"], "node_modules/typed-dep/missing.d.ts") || !slices.Contains(result.Graph.Configs, "tsconfig.json") {
    t.Fatalf("failure dropped resolution or config ownership: %+v", result.Graph)
  }
  observations := filepath.Join(root, "check-observations.json")
  stdout.Reset()
  stderr.Reset()
  code = utility.RunCheckWithIO([]string{"--cwd", root, "--check-observations-json", observations}, &stdout, &stderr)
  observed, err := os.ReadFile(observations)
  if err != nil {
    t.Fatalf("failed check lost its same-generation metadata: %v", err)
  }
  var check struct {
    Graph *driver.TransformGraph `json:"graph"`
  }
  if err := json.Unmarshal(observed, &check); err != nil {
    t.Fatalf("invalid check graph metadata: %v", err)
  }
  if code != 2 || calls != 0 || check.Graph == nil || !slices.Contains(check.Graph.Candidates["main.ts"], "node_modules/typed-dep/missing.d.ts") {
    t.Fatalf("failed check did not retain its compiler generation: code=%d calls=%d graph=%+v stderr=%s", code, calls, check.Graph, &stderr)
  }
  writeProjectFile(t, root, "node_modules/typed-dep/missing.d.ts", "export interface Shape { id: number }\n")
  stdout.Reset()
  stderr.Reset()
  code = utilityRunTransform(args, linked, &stdout, &stderr)
  if code != 0 || calls != 1 || !strings.Contains(stdout.String(), `"main.ts"`) || stderr.Len() != 0 {
    t.Fatalf("dependency-only repair did not recover: code=%d calls=%d stdout=%s stderr=%s", code, calls, &stdout, &stderr)
  }
}
