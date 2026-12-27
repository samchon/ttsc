package utility

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestUtilityServeAdmitsEachChangedPathOnce verifies that a resident check or
// build applies one disk edit per distinct absolute source path in a request
// (samchon/ttsc#3275).
//
//  1. Break one source and report it twice and through a dot segment.
//  2. Repair it and break a second source in one batch that also reports both
//     a member and a missing file as external inputs.
//  3. Repair the second source through a repeated, incomplete change report.
//
// @evidence contracts/testing.md#behavioral-verification The two resident hosts must move the diagnostic between edited sources, then clear it, with one load and one update per distinct member.
// @evidence contracts/testing.md#independent-expectations The authored number assignments locate TS2322, and the one, two and one distinct source edits determine the cumulative update counts.
// @evidence contracts/testing.md#distinguishing-cases Exact repeats and a dot segment name one source. An external member still changes, a missing external file does not force a reload and a later request may edit a previously seen source.
// @evidence contracts/testing.md#execution-ownership The Go unit drives each real resident state over its own temporary files and closes it after the last answer.
func TestUtilityServeAdmitsEachChangedPathOnce(t *testing.T) {
  for _, command := range []string{"check-serve", "build-serve"} {
    t.Run(command, func(t *testing.T) {
      root := t.TempDir()
      writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"),
        `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"target":"es2020","module":"commonjs","rootDir":"src","outDir":"dist"},"include":["src"]}`)
      main := filepath.Join(root, "src", "main.ts")
      peer := filepath.Join(root, "src", "peer.ts")
      outside := filepath.Join(root, "absent.txt")
      alias := filepath.Dir(main) + filepath.FromSlash("/./main.ts")
      const valid = "export const value: number = 1;\n"
      const invalid = "export const value: number = 'text';\n"
      writeCheckServeFile(t, main, valid)
      writeCheckServeFile(t, peer, valid)
      base, ok := parseHostOptions(command, []string{"--cwd", root}, nil, nil)
      if !ok {
        t.Fatal("host options rejected")
      }
      base.noEmit = command == "check-serve"
      state := &checkServeState{command: command, base: base}
      defer state.close()
      if first := serveCheckLine(t, state, checkServeRequest{}); first.Status != 0 || first.Telemetry.ProgramLoads != 1 {
        t.Fatalf("initial cycle = %#v", first)
      }

      writeCheckServeFile(t, main, invalid)
      broken := serveCheckLine(t, state, checkServeRequest{Changed: []string{main, main, alias}, Complete: true})
      if got := broken.Telemetry.ProgramUpdates; got != 1 {
        t.Fatalf("one changed path triggered %d updates", got)
      }
      if !broken.Telemetry.Reused || broken.Status != 2 ||
        !strings.Contains(broken.Stderr, "TS2322") || !strings.Contains(broken.Stderr, "main.ts") {
        t.Fatalf("repeated source = %#v", broken)
      }

      writeCheckServeFile(t, main, valid)
      writeCheckServeFile(t, peer, invalid)
      moved := serveCheckLine(t, state, checkServeRequest{
        Changed: []string{alias, outside, peer, main, outside, peer}, External: []string{main, outside}, Complete: true,
      })
      if !moved.Telemetry.Reused || moved.Telemetry.ProgramUpdates != 3 || moved.Status != 2 ||
        !strings.Contains(moved.Stderr, "TS2322") || !strings.Contains(moved.Stderr, "peer.ts") || strings.Contains(moved.Stderr, "main.ts") {
        t.Fatalf("mixed sources = %#v", moved)
      }

      writeCheckServeFile(t, peer, valid)
      fixed := serveCheckLine(t, state, checkServeRequest{Changed: []string{peer, peer}})
      if !fixed.Telemetry.Reused || fixed.Telemetry.ProgramLoads != 1 || fixed.Telemetry.ProgramUpdates != 4 || fixed.Status != 0 {
        t.Fatalf("repair = %#v", fixed)
      }
    })
  }
}
