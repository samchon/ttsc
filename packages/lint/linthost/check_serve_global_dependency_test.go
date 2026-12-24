package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeGlobalDependency verifies that an unchanged consumer sees
// changes to a global type even without an import from the consumer.
//
//  1. Await a global Promise provided by a global augmentation or a UMD export.
//  2. Change its type to number and require an await-thenable finding.
//  3. Restore the Promise and require the finding to disappear.
//
// @evidence contracts/testing.md#behavioral-verification Drives resident lint across edits and checks the consumer's diagnostics.
// @evidence contracts/testing.md#independent-expectations A number lacks the then method of a Promise.
// @evidence contracts/testing.md#distinguishing-cases Covers both an imported type behind an unchanged augmentation and an edited namespace export.
// @evidence contracts/testing.md#execution-ownership Go discovers this in-process unit. Each case owns a temporary project and closes its state.
func TestCheckServeGlobalDependency(t *testing.T) {
  runBesideOthers(t)
  for _, tc := range []struct {
    name, declaration, consumer string
  }{
    {"augmentation", "export type Result = TYPE;", "result"},
    {"umd", "export as namespace Api; export const result: TYPE;", "Api.result"},
  } {
    t.Run(tc.name, func(t *testing.T) {
      root := t.TempDir()
      writeFile(t, filepath.Join(root, "tsconfig.json"), `{
        "compilerOptions": {"checkers": 1, "skipDefaultLibCheck": true, "lib":["ES2022"], "target":"ES2022","module":"ESNext","moduleResolution":"Bundler","strict":true,"noEmit":true,"allowUmdGlobalAccess":true}
      }`)
      writeFile(t, filepath.Join(root, "lint.config.json"), `{"rules":{"typescript/await-thenable":"error"}}`)
      writeFile(t, filepath.Join(root, "consumer.ts"), "export async function read() { return await "+tc.consumer+"; }\n")
      if tc.name == "augmentation" {
        writeFile(t, filepath.Join(root, "global.d.ts"), "import type { Result } from './api'; declare global { const result: Result; }\n")
      }
      api := filepath.Join(root, "api.d.ts")
      opts, err := parseSubcommandFlagsWithIO("check-serve", []string{"--cwd", root, "--plugins-json", lintManifest(t)}, nil, nil)
      if err != nil {
        t.Fatal(err)
      }
      state := &residentCheckState{}
      defer state.close()
      for i, value := range []string{"Promise<number>", "number", "Promise<number>"} {
        writeFile(t, api, strings.Replace(tc.declaration, "TYPE", value, 1))
        result := state.run(opts, i != 0 && state.apply(serveCheckRequest{Changed: []string{api}}))
        if value == "number" {
          if result.Status != 2 || !strings.Contains(result.Stderr, "[typescript/await-thenable]") || !strings.Contains(result.Stderr, "consumer.ts") {
            t.Errorf("expected await-thenable in consumer.ts, got status %d: %s", result.Status, result.Stderr)
          }
        } else if result.Status != 0 || result.Stderr != "" {
          t.Errorf("expected clean Promise check, got status %d: %s", result.Status, result.Stderr)
        }
      }
    })
  }
}
