package utility

import (
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestTransformServeTracksSemanticConfig verifies that a linked host
// advances only the Program of the current semantic owner (#3256).
//
//  1. Load a wrapper and repeat with the same implicit owner.
//  2. Supply another owner to a certified request and repeat its name.
//  3. Reject a relative owner, then unset the owner for a borrowed answer.
//
// @evidence contracts/testing.md#behavioral-verification The native request handler applies the environment and records which source the committed Program contains.
// @evidence contracts/testing.md#independent-expectations Each config names one different root. Only changing the selected config should require a load.
// @evidence contracts/testing.md#distinguishing-cases The project slot, working directory and arguments stay fixed across different owners. Invalid relative input must reach the loader.
// @evidence contracts/testing.md#execution-ownership This utility unit owns a temporary project and one in-process host state. The handler restores the request environment.
func TestTransformServeTracksSemanticConfig(t *testing.T) {
  t.Setenv("TTSC_COMPILATION_SNAPSHOT", "")
  t.Setenv("TTSC_LINKED_TRANSFORM_PROJECTS", "")
  root := t.TempDir()
  owner := filepath.Join(root, "owner.json")
  writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"types":[],"skipDefaultLibCheck":true},"files":["first.ts"]}`)
  writeCheckServeFile(t, owner, `{"files":["second.ts"]}`)
  writeCheckServeFile(t, filepath.Join(root, "first.ts"), "export const a = 1;\n")
  writeCheckServeFile(t, filepath.Join(root, "second.ts"), "export const b = 2;\n")
  state := &transformServeState{}
  defer state.close()
  args := []string{"--cwd", root, "--tsconfig", "tsconfig.json"}
  var generation string
  ask := func(config *string, file string, loads int, borrowed bool) {
    t.Helper()
    request := transformServeRequest{
      Nonce: file + "-owner", Args: args, Complete: true,
      Environment: map[string]*string{driver.SemanticConfigPathEnv: config},
    }
    if borrowed {
      request.ProgramGeneration = generation
    } else {
      request.Generation = generation
    }
    answer, stderr := askTransformServe(t, state, request)
    if file == "" {
      if answer.Status == 0 || !strings.Contains(stderr, "semantic config path must be absolute") {
        t.Error("a relative owner escaped config validation")
      }
      return
    }
    if answer.Status != 0 || answer.Telemetry == nil || answer.Generation == "" {
      t.Fatalf("config for %s: %+v %s", file, answer, stderr)
    }
    if answer.Telemetry.ProgramLoads != loads || state.committed[""].SourceFile(filepath.Join(root, file)) == nil {
      t.Errorf("reused a different semantic owner: wanted %s and %d loads, got %d loads", file, loads, answer.Telemetry.ProgramLoads)
    }
    generation = answer.Generation
  }
  ask(nil, "first.ts", 1, false)
  ask(nil, "first.ts", 0, false)
  ask(&owner, "second.ts", 1, false)
  padded := " " + owner + " "
  ask(&padded, "second.ts", 0, true)
  relative := "owner.json"
  ask(&relative, "", 0, false)
  ask(nil, "first.ts", 1, true)
}
