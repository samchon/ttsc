package main

import (
  "os"
  "path/filepath"
  "sync"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeSessionReloadsInputsChangedDuringLoad verifies an input written
// while the compiler works on the older version reaches the next snapshot.
//
// The freshness state is captured after the compiler has read its inputs. A
// capture that records what the disk holds by then marks the newer version as
// seen, and every later request confirms a graph built from the older one. An
// incremental edit captures again, so the same gap opens on every edit.
//
//  1. Change one input between the compiler load and the capture, or while an
//     edited source is read, after the request compared its inputs.
//  2. Require the next request to apply the change.
//  3. Require the request after it to answer unchanged.
//
// @evidence contracts/testing.md#behavioral-verification Every row requires the snapshot after the raced write to contain the written state: the declarations of the edited, deleted, created or newly selected file, or the rewritten compiler option.
// @evidence contracts/testing.md#independent-expectations The modes and declarations are literals that follow from each written file. The last request of every row must answer unchanged, so a capture that reports a change forever fails too.
// @evidence contracts/testing.md#distinguishing-cases The rows separate a program source, a deleted import, one replaced by a directory, a config, an absent import target and a package manifest. The last three also change during an edit, where the compiler keeps its Program and loads nothing again.
// @evidence contracts/testing.md#execution-ownership Go source-unit entry. A real compiler session runs in this process over a temporary project, and snapshotGraphState completes the projection with explicit empty ignore membership; no native product binary is built or started.
func TestServeSessionReloadsInputsChangedDuringLoad(t *testing.T) {
  // Every changed file but the edited source lies outside `include`, since the
  // root file comparison alone would report a new or deleted root.
  //
  // The compiler reads the config and the manifest without the byte order mark
  // they start with, which is no change of either.
  const mark = "\ufeff"
  config := func(strict string) string {
    return mark + `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs", "strict": ` + strict + ` },
  "include": ["src"]
}`
  }
  entry := func(name string) string {
    return `import { selected } from "dep";
import { helper } from "../lib/helper";
import { late } from "../lib/late";
export class ` + name + ` {}
export function main(): unknown { return [selected, helper, late]; }
`
  }
  manifest := func(types string) string {
    return mark + `{ "name": "dep", "version": "1.0.0", "types": "` + types + `" }`
  }

  cases := []struct {
    name   string
    change func(t *testing.T, root string)
    mode   string
    // applied reports whether the graph shows the change.
    applied func(session *graphSession, dump graph.Dump) bool
    // onEdit repeats the row with the change made during an incremental edit.
    onEdit bool
  }{
    {
      name: "edited source",
      change: func(t *testing.T, root string) {
        writeGraphFile(t, filepath.Join(root, "src", "index.ts"), entry("EditedDuringLoad"))
      },
      mode: serveModeIncremental,
      applied: func(_ *graphSession, dump graph.Dump) bool {
        return hasDumpNode(dump, "EditedDuringLoad") && !hasDumpNode(dump, "BeforeEdit")
      },
    },
    {
      name: "deleted import",
      change: func(t *testing.T, root string) {
        if err := os.Remove(filepath.Join(root, "lib", "helper.ts")); err != nil {
          t.Fatal(err)
        }
      },
      mode: serveModeReload,
      applied: func(_ *graphSession, dump graph.Dump) bool {
        return !hasDumpNodeAt(dump, "helper", "lib/helper.ts")
      },
    },
    {
      name: "import replaced by a directory",
      change: func(t *testing.T, root string) {
        if err := os.Remove(filepath.Join(root, "lib", "helper.ts")); err != nil {
          t.Fatal(err)
        }
        writeGraphFile(t, filepath.Join(root, "lib", "helper.ts", "nested.txt"), "")
      },
      mode: serveModeReload,
      applied: func(_ *graphSession, dump graph.Dump) bool {
        return !hasDumpNodeAt(dump, "helper", "lib/helper.ts")
      },
    },
    {
      name: "rewritten config",
      change: func(t *testing.T, root string) {
        writeGraphFile(t, filepath.Join(root, "tsconfig.json"), config("false"))
      },
      mode: serveModeReload,
      applied: func(session *graphSession, _ graph.Dump) bool {
        return session.compiler.Program().TSProgram.Options().Strict.IsFalse()
      },
      onEdit: true,
    },
    {
      name: "created import target",
      change: func(t *testing.T, root string) {
        writeGraphFile(t, filepath.Join(root, "lib", "late.ts"), "export function late(): void {}\n")
      },
      mode: serveModeReload,
      applied: func(_ *graphSession, dump graph.Dump) bool {
        return hasDumpNodeAt(dump, "late", "lib/late.ts")
      },
      onEdit: true,
    },
    {
      name: "rewritten package manifest",
      change: func(t *testing.T, root string) {
        writeGraphFile(t, filepath.Join(root, "node_modules", "dep", "package.json"), manifest("new.d.ts"))
      },
      mode: serveModeReload,
      applied: func(_ *graphSession, dump graph.Dump) bool {
        return hasDumpNodeAt(dump, "selected", "dep/new.d.ts") && !hasDumpNodeAt(dump, "selected", "dep/old.d.ts")
      },
      onEdit: true,
    },
  }

  for _, test := range cases {
    for _, onEdit := range []bool{false, true} {
      if onEdit && !test.onEdit {
        continue
      }
      name := test.name + " during the load"
      if onEdit {
        name = test.name + " during an edit"
      }
      t.Run(name, func(t *testing.T) {
        t.Parallel()
        root := t.TempDir()
        writeGraphFile(t, filepath.Join(root, "tsconfig.json"), config("true"))
        writeGraphFile(t, filepath.Join(root, "src", "index.ts"), entry("BeforeEdit"))
        writeGraphFile(t, filepath.Join(root, "lib", "helper.ts"), "export function helper(): void {}\n")
        writeGraphFile(t, filepath.Join(root, "node_modules", "dep", "package.json"), manifest("old.d.ts"))
        writeGraphFile(t, filepath.Join(root, "node_modules", "dep", "old.d.ts"), "export declare function selected(): void;\n")
        writeGraphFile(t, filepath.Join(root, "node_modules", "dep", "new.d.ts"), "export declare function selected(): void;\n")

        compiler, diagnostics, err := driver.NewSession(root, "tsconfig.json", driver.LoadProgramOptions{})
        if err != nil || compiler == nil {
          t.Fatalf("session: %v %v", err, diagnostics)
        }
        session := &graphSession{cwd: root, tsconfig: "tsconfig.json", compiler: compiler, initialized: true}
        defer session.Close()
        loaded, err := projectGraphDump(session)
        if err != nil {
          t.Fatal(err)
        }
        if test.applied(session, loaded) || !hasDumpNode(loaded, "BeforeEdit") {
          t.Fatal("the loaded program already shows the change")
        }

        if !onEdit {
          test.change(t, root)
        }
        if err := session.captureState(); err != nil {
          t.Fatal(err)
        }
        request := func(mode string) graph.Dump {
          t.Helper()
          dump, actual, changed, err := snapshotGraphState(session)
          if err != nil {
            t.Fatal(err)
          }
          if actual != mode || changed != (mode != serveModeUnchanged) || (dump != nil) != changed {
            t.Fatalf("answer = mode:%q changed:%v dump:%v, want %q", actual, changed, dump != nil, mode)
          }
          if dump == nil {
            return graph.Dump{}
          }
          return *dump
        }

        if onEdit {
          var once sync.Once
          session.disk.read = func(path string) ([]byte, error) {
            if filepath.Base(path) == "index.ts" {
              once.Do(func() { test.change(t, root) })
            }
            return os.ReadFile(path)
          }
          writeGraphFile(t, filepath.Join(root, "src", "index.ts"), entry("EditedDuringLoad"))
          if dump := request(serveModeIncremental); !hasDumpNode(dump, "EditedDuringLoad") {
            t.Fatal("the edit is missing from its own answer")
          }
        }
        if dump := request(test.mode); !test.applied(session, dump) {
          t.Fatal("the answer omits the change made while the compiler worked")
        }
        request(serveModeUnchanged)
      })
    }
  }
}
