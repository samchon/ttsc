package linthost

import (
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "runtime"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

var lspCopiedTypesRule = declareFileRule(projectResultFileRuleTestDouble{name: "lsp-copy/types", needsTypeChecker: true})

// TestLSPCommandCopyFollowsItsProject verifies that a command on the temporary
// copy of a project answers as it would in the project.
//
// A rule that declares no cache scope puts every fix of its project on such a
// copy. A package of a monorepo takes its options, its lint config, its sources
// and its dependencies from the directories above, and the copy holds none of
// those. A project also holds things that no copy can take, and an editor leaves
// a link without a target beside every unsaved document.
//
//  1. Create a workspace whose package imports a source and a dependency from
//     above, and vary where its configs lie.
//  2. Fix all of the package's document, and record the types that the rule saw.
//  3. Put a link without a target, a read-only directory and a forbidden one into
//     the package, and fix again.
//
// @evidence contracts/testing.md#behavioral-verification lsp-execute-command runs fix-all with a contributed rule on the copy, and its edit, the types the rule read and the untouched document are compared.
// @evidence contracts/testing.md#independent-expectations The rewritten document is authored. The declared types number and string can only come from the two files above the package.
// @evidence contracts/testing.md#distinguishing-cases Each layout moves another config above the package: the base of its tsconfig, its lint config with patterns relative to the workspace, and the tsconfig itself. Each unreadable entry is alone in its package.
// @evidence contracts/testing.md#execution-ownership The command, the compiler and the copy run in this Go process on a temporary workspace. A Windows account without the privilege for a symbolic link has no link to leave out, and permissions bind no administrator, so those rows prove less there.
func TestLSPCommandCopyFollowsItsProject(t *testing.T) {
  work := watchLSPCommands(t)
  types := map[string]string{}
  lspCopiedTypesRule.checks(t, func(ctx *publicrule.Context) {
    for _, statement := range ctx.File.Statements.Nodes {
      if statement.Kind != shimast.KindVariableStatement {
        continue
      }
      for _, declaration := range statement.AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes {
        types[declaration.Name().Text()] = ctx.Checker.TypeToString(ctx.Checker.GetTypeAtLocation(declaration.Name()))
      }
    }
  })
  const source = `import { hoisted } from "hoisted";
import { shared } from "../../../shared/src/index";
var first = shared;
var second = hoisted;
JSON.stringify([first, second]);
`
  const options = `"compilerOptions": {"checkers": 1, "skipDefaultLibCheck": true, "target": "ES2022", "module": "ESNext", "moduleResolution": "bundler", "strict": true, "noEmit": true}`
  const inPackage = `{` + options + `, "files": ["src/main.ts"]}`
  lintConfig := func(files string) string {
    return fmt.Sprintf(`{"files": [%q], "rules": {"no-var": "error", %q: "error"}}`, files, lspCopiedTypesRule.name)
  }
  own := map[string]string{
    "packages/app/tsconfig.json":    inPackage,
    "packages/app/lint.config.json": lintConfig("src/**/*.ts"),
  }
  for _, layout := range []struct {
    name     string
    tsconfig string
    files    map[string]string
    prepare  func(t *testing.T, app string) error
  }{
    {name: "everything in the package", files: own},
    {name: "the base of the tsconfig above", files: map[string]string{
      "tsconfig.base.json":            `{` + options + `}`,
      "packages/app/tsconfig.json":    `{"extends": "../../tsconfig.base.json", "files": ["src/main.ts"]}`,
      "packages/app/lint.config.json": lintConfig("src/**/*.ts"),
    }},
    {name: "the lint config above", files: map[string]string{
      "lint.config.json":           lintConfig("packages/app/src/**/*.ts"),
      "packages/app/tsconfig.json": inPackage,
    }},
    {name: "the tsconfig above", tsconfig: "tsconfig.json", files: map[string]string{
      "tsconfig.json":    `{` + options + `, "include": ["packages/app/src"]}`,
      "lint.config.json": lintConfig("packages/app/src/**/*.ts"),
    }},
    {name: "a link without a target", files: own, prepare: func(t *testing.T, app string) error {
      err := os.Symlink("editor@host.1234", filepath.Join(app, "src", ".#main.ts"))
      if runtime.GOOS == "windows" {
        return nil
      }
      return err
    }},
    {name: "a read-only directory", files: own, prepare: func(t *testing.T, app string) error {
      sealed := filepath.Join(app, "sealed")
      writeFile(t, filepath.Join(sealed, "note.txt"), "")
      t.Cleanup(func() { _ = os.Chmod(sealed, 0o755) })
      return os.Chmod(sealed, 0o555)
    }},
    {name: "a forbidden directory", files: own, prepare: func(t *testing.T, app string) error {
      forbidden := filepath.Join(app, "forbidden")
      writeFile(t, filepath.Join(forbidden, "note.txt"), "")
      t.Cleanup(func() { _ = os.Chmod(forbidden, 0o755) })
      return os.Chmod(forbidden, 0)
    }},
  } {
    t.Run(layout.name, func(t *testing.T) {
      workspace := t.TempDir()
      app := filepath.Join(workspace, "packages", "app")
      target := filepath.Join(app, "src", "main.ts")
      writeFile(t, target, source)
      writeFile(t, filepath.Join(workspace, "shared", "src", "index.ts"), "export const shared: number = 1;\n")
      writeFile(t, filepath.Join(workspace, "node_modules", "hoisted", "package.json"), `{"name": "hoisted", "version": "1.0.0", "types": "index.d.ts"}`)
      writeFile(t, filepath.Join(workspace, "node_modules", "hoisted", "index.d.ts"), "export declare const hoisted: string;\n")
      writeFile(t, filepath.Join(app, "node_modules", "own", "package.json"), `{"name": "own", "version": "1.0.0"}`)
      for name, text := range layout.files {
        writeFile(t, filepath.Join(workspace, filepath.FromSlash(name)), text)
      }
      if layout.prepare != nil {
        if err := layout.prepare(t, app); err != nil {
          t.Fatal(err)
        }
      }
      tsconfig := "tsconfig.json"
      if layout.tsconfig != "" {
        tsconfig = filepath.Join(workspace, layout.tsconfig)
      }
      uri := lintTestFileURI(t, target)
      arguments, err := json.Marshal([]string{uri})
      if err != nil {
        t.Fatal(err)
      }
      clear(types)
      copied := work.Copied
      code, stdout, stderr := runCommand(t, []string{
        "lsp-execute-command",
        "--cwd", app,
        "--tsconfig", tsconfig,
        "--plugins-json", lintManifest(t),
        "--command", commandLintFixAll,
        "--arguments-json", string(arguments),
      })
      var edit lspWorkspaceEdit
      if err := json.Unmarshal([]byte(stdout), &edit); code != 0 || err != nil || stderr != "" || len(edit.Changes[uri]) == 0 {
        t.Fatalf("no edit, code=%d stdout=%q stderr=%q", code, stdout, stderr)
      }
      if got, want := applyLSPWorkspaceEditForTest(t, source, edit.Changes[uri]), strings.ReplaceAll(source, "var ", "let "); got != want {
        t.Errorf("the document becomes\n%s", got)
      }
      if got := fmt.Sprint(types); got != "map[first:number second:string]" {
        t.Errorf("the rule read the types %s", got)
      }
      if work.Copied == copied {
        t.Error("the command copied no file")
      }
      assertFileText(t, target, source)
    })
  }
}
