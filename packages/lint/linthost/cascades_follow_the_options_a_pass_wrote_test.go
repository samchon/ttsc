package linthost

import (
  "path"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

var cascadeOptionsRule = declareFileRule(projectResultFileRuleTestDouble{name: "cascade-options/rewrite", needsTypeChecker: true, format: true})

// TestCascadesFollowTheOptionsAPassWrote verifies that fix and format load the
// project again when a pass changed a file that the compiler options come from.
//
// Every other edit moves the Program to its new sources and keeps the options.
// A file named by an `@` argument is source and options at once. A cascade that
// only moved the Program would let its later passes read types under options
// that the project no longer has.
//
//  1. Make args.ts a source of the project and its response file. Its text is an
//     expression to the parser and an option to the command line.
//  2. Let a contributed rule replace the option while it reads a type that
//     depends on it.
//  3. Require the second pass to read the type under the new option.
//  4. Replace the option by one that does not exist, and require the refusal.
//
// @evidence contracts/testing.md#behavioral-verification The fix and format commands run their cascades on a project, and the types their rule read in every pass, the exit code and the written file are compared.
// @evidence contracts/testing.md#independent-expectations TypeScript drops undefined from a union without strictNullChecks, so the spelling of one authored type names the options of its pass.
// @evidence contracts/testing.md#distinguishing-cases An option that changes the type and one that no compiler knows separate a new load from a failed one. TestFixCascadeUpdatesOneProgram owns the edit that keeps the Program.
// @evidence contracts/testing.md#execution-ownership The commands run in this Go process on temporary projects that the test owns.
func TestCascadesFollowTheOptionsAPassWrote(t *testing.T) {
  const main = "declare let noEmit: number\ndeclare let strict: number\ndeclare let bogus: number\ndeclare let maybe: string | undefined\n"
  var option string
  var types []string
  cascadeOptionsRule.checks(t, func(ctx *publicrule.Context) {
    if path.Base(string(ctx.File.FileName())) == "args.ts" {
      if at := strings.Index(ctx.File.Text(), "noEmit"); at >= 0 {
        end := at + len("noEmit")
        ctx.ReportRangeFix(at, end, "option", publicrule.TextEdit{Pos: at, End: end, Text: option})
      }
      return
    }
    for _, statement := range ctx.File.Statements.Nodes {
      if statement.Kind != shimast.KindVariableStatement {
        continue
      }
      name := statement.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes[0].Name()
      if name.Text() == "maybe" {
        types = append(types, ctx.Checker.TypeToString(ctx.Checker.GetTypeAtLocation(name)))
      }
    }
  })

  for _, command := range []string{"fix", "format"} {
    for _, moved := range []struct {
      option, refusal string
      code            int
      types           []string
    }{
      {option: "strict", types: []string{"string", "string | undefined"}},
      {option: "bogus", refusal: "Unknown compiler option '--bogus'", code: 2, types: []string{"string"}},
    } {
      root := t.TempDir()
      writeFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {"skipDefaultLibCheck": true, "target": "ES2022", "module": "ESNext", "strict": false, "types": []},
  "files": ["args.ts", "main.ts"]
}
`)
      writeFile(t, filepath.Join(root, "args.ts"), "--noEmit\n")
      writeFile(t, filepath.Join(root, "main.ts"), main)
      seedLintConfig(t, root, map[string]any{
        "format": map[string]any{"semi": false},
        "rules":  map[string]any{cascadeOptionsRule.name: "error"},
      })
      option, types = moved.option, nil
      code, stdout, stderr := runCommand(t, []string{
        command, "--cwd", root, "--plugins-json", lintManifest(t), "--tsgo-args", `["@args.ts"]`, "--singleThreaded",
      })
      if code != moved.code || stdout != "" || (stderr == "") != (moved.refusal == "") || !diagnosticOutputContains(stderr, moved.refusal) {
        t.Errorf("%s to --%s: code=%d stdout=%q stderr=%q, want code %d and %q", command, moved.option, code, stdout, stderr, moved.code, moved.refusal)
      }
      if !slices.Equal(types, moved.types) {
        t.Errorf("%s to --%s: the passes read the types %q, want %q", command, moved.option, types, moved.types)
      }
      assertFileText(t, filepath.Join(root, "args.ts"), "--"+moved.option+"\n")
      assertFileText(t, filepath.Join(root, "main.ts"), main)
    }
  }
}
