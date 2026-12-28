package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestLSPCommandWorkspacePreservesNestedDependencyScopes verifies staging keeps
// each package's actual module and ambient-type authority without copying its
// dependencies or allowing command cleanup to remove the original modules.
//
//  1. Give a root and two nested packages a module and ambient types of one name
//     with different texts, and link one package under a second name.
//  2. Copy the project for a command, with a first temporary folder that lies
//     inside of it, and require the copy outside of the project.
//  3. Read each scope of the copy, and require the original dependency folder.
//  4. Remove the copy, and read the originals again.
//
// @evidence contracts/testing.md#behavioral-verification Calls copyCommandProject on real root and nested dependency directories, reads each staged package and Node-global declaration, then cleans the staged tree and reads the originals again.
// @evidence contracts/testing.md#independent-expectations Root/one/two literal module and ambient declaration bytes independently distinguish each dependency scope and cleanup ownership.
// @evidence contracts/testing.md#distinguishing-cases Root and two nested packages provide the same module names with different values; flattening to the root dependency link gives the wrong nested values. An ordinary nested directory and a real alias exercise both traversals. The first temporary folder lies inside the project, while the actual live staging path must be outside it.
// @evidence contracts/testing.md#execution-ownership The test calls the real filesystem staging helper in process and owns its temporary tree; it starts no compiler, editor, Node process or sidecar and does not certify configuration evaluation.
func TestLSPCommandWorkspacePreservesNestedDependencyScopes(t *testing.T) {
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"files":["src/main.ts"]}`)
  writeFile(t, filepath.Join(root, "src/main.ts"), "export const value = 1;\n")
  scopes := []string{"", "packages/one", "packages/two"}
  for _, scope := range scopes {
    label := scope
    if label == "" {
      label = "root"
    }
    writeFile(t, filepath.Join(root, scope, "node_modules/same/index.js"), label)
    writeFile(t, filepath.Join(root, scope, "node_modules/@types/node/index.d.ts"), "// "+label+"\ndeclare const __dirname: string;\n")
  }
  linkDirectory(t, filepath.Join(root, "packages", "one"), filepath.Join(root, "alias-one"))
  ambientTemp := filepath.Join(root, ".tmp")
  if err := os.Mkdir(ambientTemp, 0o700); err != nil {
    t.Fatal(err)
  }
  copied, err := copyCommandProject(root, []string{ambientTemp, t.TempDir()}, nil)
  if err != nil {
    t.Fatal(err)
  }
  t.Cleanup(copied.remove)
  staged := copied.root
  relative, err := filepath.Rel(realProjectPath(root), staged)
  if err == nil && filepath.IsLocal(relative) {
    t.Errorf("LSP staging used project storage: %s", staged)
  }
  if entries, err := os.ReadDir(ambientTemp); err != nil || len(entries) != 0 {
    t.Errorf("LSP staging modified project TEMP: %v, %v", entries, err)
  }
  for _, scope := range scopes {
    label := scope
    if label == "" {
      label = "root"
    }
    t.Run("copied "+label, func(t *testing.T) {
      assertFileText(t, filepath.Join(staged, scope, "node_modules/same/index.js"), label)
      assertFileText(t, filepath.Join(staged, scope, "node_modules/@types/node/index.d.ts"), "// "+label+"\ndeclare const __dirname: string;\n")
      stagedModules := filepath.Join(staged, scope, "node_modules")
      originalModules := filepath.Join(root, scope, "node_modules")
      stagedInfo, err := os.Stat(stagedModules)
      if err != nil {
        t.Fatal(err)
      }
      originalInfo, err := os.Stat(originalModules)
      if err != nil {
        t.Fatal(err)
      }
      // Readlink preserves spelling; the staged root may have followed an OS
      // short-name alias. Native file identity must still be the same original
      // directory, so copied module bytes cannot satisfy this assertion.
      if !os.SameFile(stagedInfo, originalInfo) {
        t.Errorf("dependency scope was copied or replaced: %s => %s", stagedModules, originalModules)
      }
    })
  }
  assertFileText(t, filepath.Join(staged, "alias-one/node_modules/same/index.js"), "packages/one")
  copied.remove()
  if _, err := os.Stat(copied.directory); !os.IsNotExist(err) {
    t.Errorf("staged workspace remains after cleanup: %v", err)
  }
  for _, scope := range scopes {
    label := scope
    if label == "" {
      label = "root"
    }
    t.Run("original "+label, func(t *testing.T) {
      assertFileText(t, filepath.Join(root, scope, "node_modules/same/index.js"), label)
      assertFileText(t, filepath.Join(root, scope, "node_modules/@types/node/index.d.ts"), "// "+label+"\ndeclare const __dirname: string;\n")
    })
  }
}
