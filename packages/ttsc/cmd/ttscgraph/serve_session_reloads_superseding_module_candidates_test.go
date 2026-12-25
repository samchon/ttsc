package main

import (
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeSessionReloadsSupersedingModuleCandidates checks reported reloads
// after preferred-target creation and automatic types-package discovery.
//
// A resident session cannot rely on a changed importer or tsconfig to notice a
// resolution precedence change. Eight table cases retain an existing fallback;
// the ninth adds a discovered types package without an earlier selected package.
//
//  1. Load each table fallback or the empty wildcard-types fixture.
//  2. Add the preferred target or newly discovered types package.
//  3. Require reload and the case's winner-name/file-suffix or diagnostic fragment;
//     the automatic-types case requires the ambient function of the package.
//     Imported binding edges, full path identity and node External flags are
//     not asserted.
//
// @evidence contracts/testing.md#behavioral-verification Eight table cases require reload and a winner-name/file-suffix or diagnostic fragment after preferred-target creation. A ninth case requires reload with the ambient function of a package that appears under automatic types [*]. Neither imported binding edges nor complete graph contents are asserted.
// @evidence contracts/testing.md#independent-expectations Literal fixtures require reload and changed after relative .ts-over-.js, first paths substitution, direct rootDirs location, nearer-package .ts over farther .js, earlier exports-array target, active types exports/imports, direct file over index, or types [*] directory membership creation. Seven table cases require winner with the literal file suffix; the exports-array case requires a diagnostic containing first.js. The ninth requires the generatedAmbient node that main calls, in the package's index.d.ts. Suffix/fragment matching does not establish full path identity; the nearer-package case changes both location and extension, so it does not isolate equal-extension distance priority.
// @evidence contracts/testing.md#distinguishing-cases Eight table subtests add an absent preferred target while retaining their initial fallback. automatic_type_directory_membership instead adds a package to types [*] discovery. Each retains its own fixture, assertion and failure name; lower-priority no-change cases belong to separate tests.
// @evidence contracts/testing.md#execution-ownership TestServeSessionReloadsSupersedingModuleCandidates is a Go source-unit entry; its subtests are registered by the table and by one extra t.Run in the same function. Each runs a real in-process graphSession over a temporary project through snapshotGraphState with explicit empty ignore membership, so no consumer is installed and no native binary is built or launched.
func TestServeSessionReloadsSupersedingModuleCandidates(t *testing.T) {
  cases := []struct {
    name           string
    setup          func(*testing.T, string) string
    add            func(*testing.T, string)
    wantDiagnostic string
  }{
    {
      name: "relative_extension",
      setup: func(t *testing.T, root string) string {
        writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "allowJs": true, "module": "commonjs", "target": "ES2022" },
  "files": ["src/main.ts"]
}`)
        writeGraphFile(t, filepath.Join(root, "src", "main.ts"), "import { winner } from './value';\nexport function main(): void { winner(); }\n")
        writeGraphFile(t, filepath.Join(root, "src", "value.js"), "export function winner() {}\n")
        return "src/value.ts"
      },
      add: func(t *testing.T, root string) {
        writeGraphFile(t, filepath.Join(root, "src", "value.ts"), "export function winner(): void {}\n")
      },
    },
    {
      name: "ordered_paths",
      setup: func(t *testing.T, root string) string {
        writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {
    "lib": ["es5"],
    "skipLibCheck": true,
    "baseUrl": ".",
    "module": "commonjs",
    "paths": { "@generated/*": ["first/*", "fallback/*"] },
    "target": "ES2022"
  },
  "files": ["src/main.ts"]
}`)
        writeGraphFile(t, filepath.Join(root, "src", "main.ts"), "import { winner } from '@generated/value';\nexport function main(): void { winner(); }\n")
        writeGraphFile(t, filepath.Join(root, "fallback", "value.ts"), "export function winner(): void {}\n")
        return "first/value.ts"
      },
      add: func(t *testing.T, root string) {
        writeGraphFile(t, filepath.Join(root, "first", "value.ts"), "export function winner(): void {}\n")
      },
    },
    {
      name: "root_dirs",
      setup: func(t *testing.T, root string) string {
        writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {
    "lib": ["es5"],
    "skipLibCheck": true,
    "module": "commonjs",
    "rootDirs": ["src", "generated"],
    "target": "ES2022"
  },
  "files": ["src/views/main.ts"]
}`)
        writeGraphFile(t, filepath.Join(root, "src", "views", "main.ts"), "import { winner } from './template';\nexport function main(): void { winner(); }\n")
        writeGraphFile(t, filepath.Join(root, "generated", "views", "template.ts"), "export function winner(): void {}\n")
        return "src/views/template.ts"
      },
      add: func(t *testing.T, root string) {
        writeGraphFile(t, filepath.Join(root, "src", "views", "template.ts"), "export function winner(): void {}\n")
      },
    },
    {
      name: "nearer_node_modules",
      setup: func(t *testing.T, root string) string {
        writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "allowJs": true, "module": "commonjs", "target": "ES2022" },
  "files": ["src/deep/main.ts"]
}`)
        writeGraphFile(t, filepath.Join(root, "src", "deep", "main.ts"), "import { winner } from 'fixture-package';\nexport function main(): void { winner(); }\n")
        writeGraphFile(t, filepath.Join(root, "node_modules", "fixture-package", "index.js"), "export function winner() {}\n")
        return "src/node_modules/fixture-package/index.ts"
      },
      add: func(t *testing.T, root string) {
        writeGraphFile(t, filepath.Join(root, "src", "node_modules", "fixture-package", "index.ts"), "export function winner(): void {}\n")
      },
    },
    {
      name: "package_exports",
      setup: func(t *testing.T, root string) string {
        writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {
    "lib": ["es5"],
    "skipLibCheck": true,
    "allowJs": true,
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "target": "ES2022"
  },
  "files": ["src/main.ts"]
}`)
        writeGraphFile(t, filepath.Join(root, "src", "main.ts"), "import { winner } from 'fixture-package/feature';\nexport function main(): void { winner(); }\n")
        writeGraphFile(t, filepath.Join(root, "node_modules", "fixture-package", "package.json"), `{
  "name": "fixture-package",
  "exports": { "./feature": ["./dist/first.js", "./dist/fallback.js"] }
}`)
        writeGraphFile(t, filepath.Join(root, "node_modules", "fixture-package", "dist", "fallback.js"), "export function winner() {}\n")
        return ""
      },
      add: func(t *testing.T, root string) {
        writeGraphFile(t, filepath.Join(root, "node_modules", "fixture-package", "dist", "first.js"), "export function winner() {}\n")
      },
      wantDiagnostic: "node_modules/fixture-package/dist/first.js",
    },
    {
      name: "conditional_package_exports",
      setup: func(t *testing.T, root string) string {
        writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {
    "lib": ["es5"],
    "skipLibCheck": true,
    "allowJs": true,
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "target": "ES2022"
  },
  "files": ["src/main.ts"]
}`)
        writeGraphFile(t, filepath.Join(root, "src", "main.ts"), "import { winner } from 'fixture-package/feature';\nexport function main(): void { winner(); }\n")
        writeGraphFile(t, filepath.Join(root, "node_modules", "fixture-package", "package.json"), `{
  "name": "fixture-package",
  "exports": {
    "./feature": {
      "types": "./dist/types.d.ts",
      "default": "./dist/fallback.js"
    }
  }
}`)
        writeGraphFile(t, filepath.Join(root, "node_modules", "fixture-package", "dist", "fallback.js"), "export function winner() {}\n")
        return "node_modules/fixture-package/dist/types.d.ts"
      },
      add: func(t *testing.T, root string) {
        writeGraphFile(t, filepath.Join(root, "node_modules", "fixture-package", "dist", "types.d.ts"), "export declare function winner(): void;\n")
      },
    },
    {
      name: "conditional_package_imports",
      setup: func(t *testing.T, root string) string {
        writeGraphFile(t, filepath.Join(root, "package.json"), `{
  "name": "fixture-project",
  "imports": {
    "#feature": {
      "types": "./generated/types.d.ts",
      "default": "./generated/fallback.js"
    }
  }
}`)
        writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {
    "lib": ["es5"],
    "skipLibCheck": true,
    "allowJs": true,
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "target": "ES2022"
  },
  "files": ["src/main.ts"]
}`)
        writeGraphFile(t, filepath.Join(root, "src", "main.ts"), "import { winner } from '#feature';\nexport function main(): void { winner(); }\n")
        writeGraphFile(t, filepath.Join(root, "generated", "fallback.js"), "export function winner() {}\n")
        return "generated/types.d.ts"
      },
      add: func(t *testing.T, root string) {
        writeGraphFile(t, filepath.Join(root, "generated", "types.d.ts"), "export declare function winner(): void;\n")
      },
    },
    {
      name: "file_over_directory_index",
      setup: func(t *testing.T, root string) string {
        writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "allowJs": true, "module": "commonjs", "target": "ES2022" },
  "files": ["src/main.ts"]
}`)
        writeGraphFile(t, filepath.Join(root, "src", "main.ts"), "import { winner } from './feature';\nexport function main(): void { winner(); }\n")
        writeGraphFile(t, filepath.Join(root, "src", "feature", "index.js"), "export function winner() {}\n")
        return "src/feature.js"
      },
      add: func(t *testing.T, root string) {
        writeGraphFile(t, filepath.Join(root, "src", "feature.js"), "export function winner() {}\n")
      },
    },
  }
  for _, test := range cases {
    t.Run(test.name, func(t *testing.T) {
      t.Parallel()
      root := t.TempDir()
      want := test.setup(t, root)
      session, err := newGraphSession(root, "tsconfig.json")
      if err != nil {
        t.Fatal(err)
      }
      defer session.Close()
      if _, _, _, err := snapshotGraphState(session); err != nil {
        t.Fatal(err)
      }

      test.add(t, root)
      dump, mode, changed, err := snapshotGraphState(session)
      if err != nil {
        t.Fatal(err)
      }
      if dump == nil || mode != serveModeReload || !changed ||
        (want != "" && !hasDumpNodeAt(*dump, "winner", want)) ||
        (test.wantDiagnostic != "" && !hasDumpDiagnosticContaining(*dump, test.wantDiagnostic)) {
        t.Fatalf("superseding candidate = dump:%v mode:%q changed:%v want-file:%q want-diagnostic:%q", dump != nil, mode, changed, want, test.wantDiagnostic)
      }
    })
  }

  t.Run("automatic_type_directory_membership", func(t *testing.T) {
    t.Parallel()
    root := t.TempDir()
    writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "module": "commonjs", "target": "ES2022", "types": ["*"] },
  "files": ["src/main.ts"]
}`)
    writeGraphFile(t, filepath.Join(root, "src", "main.ts"), "export function main(): void { generatedAmbient(); }\n")
    session, err := newGraphSession(root, "tsconfig.json")
    if err != nil {
      t.Fatal(err)
    }
    defer session.Close()
    if _, _, _, err := snapshotGraphState(session); err != nil {
      t.Fatal(err)
    }

    writeGraphFile(t, filepath.Join(root, "node_modules", "@types", "generated", "index.d.ts"), "declare function generatedAmbient(): void;\n")
    dump, mode, changed, err := snapshotGraphState(session)
    if err != nil {
      t.Fatal(err)
    }
    if dump == nil || mode != serveModeReload || !changed || !hasDumpNodeAt(*dump, "generatedAmbient", "node_modules/@types/generated/index.d.ts") {
      t.Fatalf("automatic type package appearance = dump:%v mode:%q changed:%v", dump != nil, mode, changed)
    }
  })
}

func hasDumpNodeAt(dump graph.Dump, name, fileSuffix string) bool {
  suffix := filepath.ToSlash(fileSuffix)
  for _, node := range dump.Nodes {
    if node.Name == name && strings.HasSuffix(filepath.ToSlash(node.File), suffix) {
      return true
    }
  }
  return false
}

func hasDumpDiagnosticContaining(dump graph.Dump, fragment string) bool {
  for _, diagnostic := range dump.Diagnostics {
    if strings.Contains(filepath.ToSlash(diagnostic.Message), filepath.ToSlash(fragment)) {
      return true
    }
  }
  return false
}
