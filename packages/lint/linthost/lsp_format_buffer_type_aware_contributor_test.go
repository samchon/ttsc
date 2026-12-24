package linthost

import (
  "path/filepath"
  "slices"
  "strings"
  "sync/atomic"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

const dirtyBufferFormatContributorName = "test/dirty-buffer-format"
const dirtyBufferFormatProjectName = "test/dirty-buffer-format-project"

var dirtyBufferFormatProjectCalls atomic.Uint64

// Register through the public contributor surface before TestMain performs the
// package's one-time bootstrap. This mirrors a real blank-imported contributor
// and avoids any test-only mutation of the internal rule registry.
func init() {
  publicrule.Register(dirtyBufferFormatContributor{})
  publicrule.RegisterProject(dirtyBufferFormatProject{})
}

// TestLSPFormatBufferTypeAwareContributorUsesDirtyContent guards the public
// contributor path that requires a real Program and Checker.
//
// The FormatRule consults a project result and an imported value's inferred
// type before applying two cascading edits. Disk and editor contents differ,
// so returning a disk-derived edit would either overwrite `bufferOnly` or use
// a range measured against the wrong document. A syntactically invalid dirty
// buffer must also fail closed instead of formatting the valid disk twin.
//
//  1. Format a dirty editor buffer, whose imported value differs from disk,
//     through the checker-backed contributor and require the exact FINAL text.
//     The temporary project is loaded once, and each of the two edits parses the
//     document alone (samchon/ttsc#2617).
//  2. Format a syntactically invalid dirty buffer and require no changes, with
//     the valid disk twin untouched in both cases. Save that text and require
//     no changes from the saved document either.
//
// @evidence contracts/testing.md#behavioral-verification The registered checker-backed contributor advances dirty-buffer FIRST to FINAL through the fixture's two staged rewrites while preserving bufferOnly and disk bytes. Both edits require the configured project rule's result from a Program containing the dirty document. Malformed dirty syntax produces no changes.
// @evidence contracts/testing.md#independent-expectations The authored FINAL text, original diskOnly source and empty error edit establish independent answers. The fixture contributor independently requires the imported value to infer number and a named project marker before reporting either edit.
// @evidence contracts/testing.md#distinguishing-cases Named subcases retain these distinct inputs and failure identities: checker-backed multi-pass edits use the buffer, syntax errors do not fall back to disk. Each keeps its own assertions under this one discoverable entry.
// @evidence contracts/testing.md#execution-ownership Registers a checker-backed format contributor through the public rule package at init time and calls run lsp-execute-command with --content-stdin in process through the buffer helpers, so the Program and checker are built in process; no external host or formatter is started.
func TestLSPFormatBufferTypeAwareContributorUsesDirtyContent(t *testing.T) {
  disk := `import { imported } from "./dep";
const value = imported;
const diskOnly = "FIRST";
`

  t.Run("checker-backed multi-pass edits use the buffer", func(t *testing.T) {
    root := seedDirtyBufferFormatProject(t, disk)
    target := filepath.Join(root, "src", "main.ts")
    uri := lintTestFileURI(t, target)
    buffer := `import { imported } from "./dep";
const value = imported;
const bufferOnly = "FIRST";
`
    want := `import { imported } from "./dep";
const value = imported;
const bufferOnly = "FINAL";
`

    work, previous := &lspCommandWork{}, commandWork
    commandWork = work
    t.Cleanup(func() { commandWork = previous })
    got := executeLSPFormatBufferAppliedTextForTest(t, root, uri, buffer, buffer)
    if got != want {
      t.Fatalf("type-aware dirty-buffer format:\nwant %q\ngot  %q", want, got)
    }
    if work.Loads != 1 || !slices.Equal(work.Parsed, []int{1, 1}) {
      t.Fatalf("two edits took %+v, want 1 load and 1 parse for each", *work)
    }
    assertFileText(t, target, disk)
  })

  t.Run("syntax errors do not fall back to disk", func(t *testing.T) {
    root := seedDirtyBufferFormatProject(t, disk)
    target := filepath.Join(root, "src", "main.ts")
    uri := lintTestFileURI(t, target)
    // `value` keeps its type, so only the syntax error holds the rule back.
    broken := `import { imported } from "./dep";
const value = imported;
const bufferOnly = "FIRST";
const other: = 1;
`

    edit := executeLSPFormatBufferEditForTest(t, root, uri, broken)
    if len(edit.Changes) != 0 {
      t.Fatalf("syntax-error dirty buffer edit = %#v, want no changes", edit)
    }
    assertFileText(t, target, disk)

    writeFile(t, target, broken)
    if edit := executeLSPCommandEditForTest(t, root, uri, commandFormatDocument); edit != nil && len(edit.Changes) != 0 {
      t.Fatalf("syntax-error saved document edit = %#v, want no changes", edit)
    }
  })
}

func seedDirtyBufferFormatProject(t *testing.T, disk string) string {
  t.Helper()
  root := seedLintProject(t, disk)
  writeFile(t, filepath.Join(root, "src", "dep.ts"), "export let imported = 1;\n")
  seedLintConfig(t, root, map[string]any{
    "format": map[string]any{},
    "rules": map[string]any{
      dirtyBufferFormatContributorName: "error",
      dirtyBufferFormatProjectName:     "error",
    },
  })
  return root
}

// dirtyBufferFormatContributor requires the imported `value` binding to be a
// number before it rewrites the stage marker. The output requires the dirty
// source and both FIRST -> SECOND -> FINAL transitions; the type gate requires
// a checker able to resolve this imported binding. Disk and buffer use the same
// binding, so this does not independently prove checker provenance.
type dirtyBufferFormatContributor struct{}

func (dirtyBufferFormatContributor) Name() string {
  return dirtyBufferFormatContributorName
}

func (dirtyBufferFormatContributor) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindIdentifier}
}

func (dirtyBufferFormatContributor) IsFormat() bool { return true }

func (dirtyBufferFormatContributor) Check(ctx *publicrule.Context, node *shimast.Node) {
  if ctx == nil || ctx.Checker == nil || ctx.File == nil || node == nil ||
    shimast.NodeText(node) != "value" || node.Parent == nil ||
    node.Parent.Kind != shimast.KindVariableDeclaration {
    return
  }
  valueType := ctx.Checker.GetTypeAtLocation(node)
  if valueType == nil || ctx.Checker.TypeToString(valueType) != "number" {
    return
  }
  project := ctx.ProjectResult(dirtyBufferFormatProjectName)
  if project.Status != publicrule.ProjectRulePassed || project.State != "has-dirty-buffer" {
    return
  }

  source := ctx.File.Text()
  from, to := "", ""
  switch {
  case strings.Contains(source, "FIRST"):
    from, to = "FIRST", "SECOND"
  case strings.Contains(source, "SECOND"):
    from, to = "SECOND", "FINAL"
  default:
    return
  }
  pos := strings.Index(source, from)
  ctx.ReportRangeFix(
    pos,
    pos+len(from),
    "advance dirty-buffer format cascade",
    publicrule.TextEdit{Pos: pos, End: pos + len(from), Text: to},
  )
}

type dirtyBufferFormatProject struct{}

func (dirtyBufferFormatProject) Name() string { return dirtyBufferFormatProjectName }

func (dirtyBufferFormatProject) Check(ctx *publicrule.ProjectContext) {
  dirtyBufferFormatProjectCalls.Add(1)
  for _, source := range ctx.Sources {
    if filepath.Base(string(source.FileName())) == "main.ts" && strings.Contains(source.Text(), "bufferOnly") {
      ctx.SetState("has-dirty-buffer")
      break
    }
  }
}
