package utility

import (
  "bytes"
  "encoding/json"
  "maps"
  "path/filepath"
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// transformClaimProbe states what its case says about the files it changes.
type transformClaimProbe struct {
  claim func(driver.PluginContext)
}

func (probe transformClaimProbe) ApplyProgram(_ *driver.Program, ctx driver.PluginContext) error {
  probe.claim(ctx)
  return nil
}

// TestTransformEnvelopeCarriesPluginClaims verifies that what a plugin states
// about its reads reaches the adapters that cache its output.
//
// A claim that is lost only slows an adapter down. An unobservable read that is
// lost lets it serve a stale module.
//
//  1. Transform two sources with a plugin that names every read of one source.
//  2. Transform them with a plugin that says it could not observe its reads.
//  3. Require exactly the first plugin's dependencies and completed source, and
//     the second one's incomplete observation.
//
// @evidence contracts/testing.md#behavioral-verification The production command runs each plugin over a loaded project, and its envelope is decoded.
// @evidence contracts/testing.md#independent-expectations The plugins author the file names and the claims.
// @evidence contracts/testing.md#distinguishing-cases A source without a claim differs from one with it. Only an explicit statement makes the observations incomplete.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over one temporary project, with the plugins given as values.
func TestTransformEnvelopeCarriesPluginClaims(t *testing.T) {
  t.Parallel()
  root := t.TempDir()
  writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"types":[],"skipDefaultLibCheck":true},"files":["main.ts","other.ts"]}`)
  writeCheckServeFile(t, filepath.Join(root, "main.ts"), "export const main = 1;\n")
  writeCheckServeFile(t, filepath.Join(root, "other.ts"), "export const other = 1;\n")
  incomplete := false
  for _, c := range []struct {
    name         string
    claim        func(driver.PluginContext)
    dependencies map[string][]string
    complete     []string
    observed     *bool
  }{
    {"named reads", func(ctx driver.PluginContext) {
      ctx.ReportFileDependency("main.ts", "schema.json")
      ctx.ReportFileDependenciesComplete("main.ts")
    }, map[string][]string{"main.ts": {"schema.json"}}, []string{"main.ts"}, nil},
    {"unobserved reads", driver.PluginContext.ReportObservationIncomplete, nil, nil, &incomplete},
  } {
    var out, stderr bytes.Buffer
    status := runTransform(
      []string{"--cwd", root, "--plugins-json", `[{"name":"claim","stage":"transform"}]`},
      []any{transformClaimProbe{c.claim}}, &out, &stderr,
    )
    var result transformResult
    if err := json.Unmarshal(out.Bytes(), &result); err != nil || status != 0 || stderr.Len() != 0 {
      t.Fatalf("%s: status %d, %v, %q", c.name, status, err, &stderr)
    }
    if !maps.EqualFunc(result.Dependencies, c.dependencies, slices.Equal) || !slices.Equal(result.DependenciesComplete, c.complete) {
      t.Errorf("%s: dependencies %q complete for %q, want %q for %q", c.name, result.Dependencies, result.DependenciesComplete, c.dependencies, c.complete)
    }
    if (result.ObservationsComplete == nil) != (c.observed == nil) || c.observed != nil && *result.ObservationsComplete != *c.observed {
      t.Errorf("%s: the observations were stated: %t", c.name, result.ObservationsComplete != nil)
    }
    if len(result.TypeScript) != 2 {
      t.Errorf("%s: sources %q, want both", c.name, result.TypeScript)
    }
  }
}
