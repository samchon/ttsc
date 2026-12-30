package linthost

import (
  "path/filepath"
  "slices"
  "testing"
)

// TestWorkspacePartitionKeepsLinkedRootsAndSkipsData verifies that a file the
// tsconfig selects stays with its project under every name, and that a data
// file belongs to nobody.
//
// A sibling package lints under its own config. A selected file that is also
// imported through a link must not go there by its second name.
//
//  1. Select a source, and import it through a link beside a JSON module.
//  2. Partition the Program, and record each file whose owner is asked for.
//  3. Require both names of the source with the project, and no question.
//
// @evidence contracts/testing.md#behavioral-verification The partition runs over the Program that the compiler built from the authored files.
// @evidence contracts/testing.md#independent-expectations The tsconfig selects two files, and the link gives one of them a second name. JSON holds nothing to lint.
// @evidence contracts/testing.md#distinguishing-cases The linked name is neither selected nor resolved to its target by the compiler, so only its physical path makes it the project's. The JSON module is a source of the same Program.
// @evidence contracts/testing.md#execution-ownership One Program in this process over a temporary project with one directory link or junction.
func TestWorkspacePartitionKeepsLinkedRootsAndSkipsData(t *testing.T) {
  root := realProjectPath(t.TempDir())
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noLib":true,"types":[],"module":"ESNext","moduleResolution":"Bundler","preserveSymlinks":true,"resolveJsonModule":true},"files":["main.ts","real/dep.ts"]}`)
  writeFile(t, filepath.Join(root, "main.ts"), "export { dep } from \"./alias/dep\";\nexport { default as data } from \"./data.json\";\n")
  writeFile(t, filepath.Join(root, "real", "dep.ts"), "export const dep = 1;\n")
  writeFile(t, filepath.Join(root, "data.json"), "{}\n")
  linkDirectory(t, filepath.Join(root, "real"), filepath.Join(root, "alias"))
  prog, diagnostics, err := loadFixtureProgram(t, root, loadProgramOptions{forceNoEmit: true})
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v, diagnostics: %v", err, diagnostics)
  }
  defer prog.close()
  if prog.sourceFileByPath(filepath.Join(root, "data.json")) == nil {
    t.Fatal("the JSON module is no source of the Program")
  }
  var asked, kept []string
  partition := prog.partitionWorkspaceLintSources(func(physical string, _ bool) (string, bool) {
    asked = append(asked, physical)
    return "", true
  })
  for _, file := range partition.consumer {
    name, err := filepath.Rel(root, filepath.FromSlash(string(file.FileName())))
    if err != nil {
      t.Fatal(err)
    }
    kept = append(kept, filepath.ToSlash(name))
  }
  slices.Sort(kept)
  if want := []string{"alias/dep.ts", "main.ts", "real/dep.ts"}; !slices.Equal(kept, want) || len(asked) != 0 || len(partition.siblings) != 0 {
    t.Errorf("the project keeps %v and asks for the owner of %v, want %v and none", kept, asked, want)
  }
}
