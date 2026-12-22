package linthost

import (
  "path/filepath"
  "reflect"
  "sort"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestSourceProjectionsFollowSelectionAndImports verifies which files of one
// Program lint reads and which it may write.
//
// The read scope is the TypeScript the project selects and the TypeScript its
// imports reach, as the type check sees it (samchon/ttsc#1065). The write scope
// is the selection alone, so `format` and `fix` never rewrite a package the
// project merely imports. Neither holds JSON, JavaScript an import pulled in, or
// typings the project did not select.
//
//  1. Select a TypeScript, a declaration and a JSON file, and import one file of
//     each kind the selection does not name.
//  2. Require the Program to hold every one of them once.
//  3. Compare both scopes with the complete lists the config and imports decide.
//
// @evidence contracts/testing.md#behavioral-verification A real Program loads the project, and userSourceFiles and projectSourceFiles each return a complete list that is compared as a whole.
// @evidence contracts/testing.md#independent-expectations The authored files list and imports decide both lists, which are literals. The Program's own count of each file proves that a missing one was left out rather than never found.
// @evidence contracts/testing.md#distinguishing-cases A selected declaration contrasts with an imported one, an imported .ts and .tsx with imported JavaScript, and the selected JSON with the selected TypeScript. The imported TypeScript is in one scope only.
// @evidence contracts/testing.md#execution-ownership One in-process Program over a temporary project, which the test closes.
func TestSourceProjectionsFollowSelectionAndImports(t *testing.T) {
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {
    "skipDefaultLibCheck": true,
    "allowJs": true,
    "jsx": "preserve",
    "module": "commonjs",
    "resolveJsonModule": true,
    "strict": true,
    "target": "ES2022"
  },
  "files": ["src/root.d.ts", "src/root.ts", "src/data.json"]
}
`)
  held := map[string]int{}
  for name, text := range map[string]string{
    "src/root.d.ts":   "declare var value: string;\n",
    "src/root.ts":     "import \"./extra\";\nimport \"./helper\";\nimport data from \"./data.json\";\nimport type { Shape } from \"./shapes\";\nimport { widget } from \"./widget\";\nexport const value: [boolean, Shape, number] = [data.ok, { kind: \"circle\" }, widget];\n",
    "src/data.json":   "{\"ok\": true}\n",
    "src/extra.ts":    "export const extra = 1;\n",
    "src/widget.tsx":  "export const widget = 1;\n",
    "src/helper.js":   "module.exports = {};\n",
    "src/shapes.d.ts": "export interface Shape {\n  kind: string;\n}\n",
  } {
    writeFile(t, filepath.Join(root, filepath.FromSlash(name)), text)
    held[name] = 0
  }

  prog, diags, err := loadFixtureProgram(t, root, loadProgramOptions{})
  if err != nil || len(diags) != 0 {
    t.Fatalf("load: error=%v diagnostics=%v", err, diags)
  }
  defer prog.close()

  relative := func(file *shimast.SourceFile) string {
    name, err := filepath.Rel(root, filepath.FromSlash(string(file.FileName())))
    if err != nil {
      return string(file.FileName())
    }
    return filepath.ToSlash(name)
  }
  for _, file := range prog.tsProgram.SourceFiles() {
    if _, ok := held[relative(file)]; ok {
      held[relative(file)]++
    }
  }
  for name, count := range held {
    if count != 1 {
      t.Errorf("the Program holds %s %d times, want once", name, count)
    }
  }
  for _, scope := range []struct {
    name  string
    files []*shimast.SourceFile
    want  []string
  }{
    {"read", prog.userSourceFiles(), []string{"src/extra.ts", "src/root.d.ts", "src/root.ts", "src/widget.tsx"}},
    {"write", prog.projectSourceFiles(), []string{"src/root.d.ts", "src/root.ts"}},
  } {
    names := make([]string, 0, len(scope.files))
    for _, file := range scope.files {
      names = append(names, relative(file))
    }
    sort.Strings(names)
    if !reflect.DeepEqual(names, scope.want) {
      t.Errorf("the %s scope is %v, want %v", scope.name, names, scope.want)
    }
  }
}
