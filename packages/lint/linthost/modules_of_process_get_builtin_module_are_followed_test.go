package linthost

import "testing"

// TestModulesOfProcessGetBuiltinModuleAreFollowed verifies that the rules which
// follow a module to its members read `process.getBuiltinModule` as a source.
//
// The call returns the module that `require` returns. The security rules missed
// a command or a file name that reached the module this way, and
// unicorn/prefer-import-meta-properties, whose upstream names the form, missed
// the path functions.
//
//  1. Run one rule on each authored text.
//  2. Compare the number of findings.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed text and returns its findings.
// @evidence contracts/testing.md#independent-expectations Node documents the returned module, and each row states whether its call takes an unsafe value or a replaceable one.
// @evidence contracts/testing.md#distinguishing-cases Direct, destructured and stored modules stand beside safe arguments, another object, a local `process` and calls of another shape.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestModulesOfProcessGetBuiltinModuleAreFollowed(t *testing.T) {
  const (
    exec  = "security/detect-child-process"
    file  = "security/detect-non-literal-fs-filename"
    paths = "unicorn/prefer-import-meta-properties"
  )
  for _, row := range []struct {
    rule, source string
    want         int
  }{
    {exec, `process.getBuiltinModule("child_process").exec(command);`, 1},
    {exec, `const { exec } = process.getBuiltinModule("node:child_process"); exec(command);`, 1},
    {exec, `process.getBuiltinModule("child_process").exec("ls");`, 0},
    {file, `const fs = process.getBuiltinModule("fs"); fs.readFileSync(name);`, 1},
    {file, `import process from "node:process"; process.getBuiltinModule("fs").readFileSync(name);`, 1},
    {file, `import fs from "fs"; fs.readFileSync(process.getBuiltinModule("path").join("a", "b"));`, 0},
    {file, `import fs from "fs"; fs.readFileSync(process.getBuiltinModule("path").join("a", name));`, 1},
    {file, `loader.getBuiltinModule("fs").readFileSync(name);`, 0},
    {file, `function f(process) { process.getBuiltinModule("fs").readFileSync(name); }`, 0},
    {file, `process.getBuiltinModule("fs", 1).readFileSync(name);`, 0},
    {file, `process.getBuiltinModule(id).readFileSync(name);`, 0},
    {paths, `process.getBuiltinModule("url").fileURLToPath(import.meta.url);`, 1},
    {paths, `process.getBuiltinModule("node:path").dirname(import.meta.filename);`, 1},
    {paths, `process.getBuiltinModule("path").basename(import.meta.filename);`, 0},
  } {
    t.Run(row.source, func(t *testing.T) {
      _, _, findings := runRuleFindingsSnapshot(t, row.rule, row.source, nil)
      if len(findings) != row.want {
        t.Fatalf("%s on %s: want %d findings, got %d", row.rule, row.source, row.want, len(findings))
      }
    })
  }
}
