package linthost

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// seedBoundaryProject writes a project whose one file imports a module, a module
// of a linked folder and one of a folder that does not exist.
func seedBoundaryProject(t *testing.T, rules string) string {
  t.Helper()
  root := realProjectPath(t.TempDir())
  writeFile(t, filepath.Join(root, "src", "app", "main.ts"),
    "import \"../shared/name\";\nimport \"../linked/module\";\n// @ts-ignore\nimport \"../gone/later\";\nexport {};\n")
  writeFile(t, filepath.Join(root, "src", "shared", "name.ts"), "export {};\n")
  for _, target := range []string{"one", "two"} {
    writeFile(t, filepath.Join(root, "src", target, "module.ts"), "export {};\n")
  }
  linked := filepath.Join(root, "src", "linked")
  linkWorkspaceDirectory(t, linked, filepath.Join(root, "src", "one"))
  t.Cleanup(func() { _ = os.Remove(linked) })
  writeFile(t, filepath.Join(root, "tsconfig.json"),
    `{"compilerOptions":{"skipDefaultLibCheck":true,"module":"ESNext","moduleResolution":"Bundler","noEmit":true},"files":["src/app/main.ts"]}`)
  writeFile(t, filepath.Join(root, "lint.config.json"), rules)
  return root
}

const boundaryRulesOfApp = `{"rules":{"boundaries/element-types":["error",{
  "default":"allow",
  "elements":[{"type":"app","pattern":"src/app/**"},{"type":"shared","pattern":"src/shared/**"}]
}]}}`

// listingProof returns the recorded proof of a directory's entries, or nil.
func listingProof(observed inputledger.Observation) *inputledger.NativePredicate {
  for i := range observed.NativePredicates {
    if observed.NativePredicates[i].Kind == "directory" {
      return &observed.NativePredicates[i]
    }
  }
  return nil
}
