package compiler_test

import (
  "context"
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationChecksNestedLocations verifies that cache validation
// reaches locations below explanatory messages (samchon/ttsc#3088).
//
//  1. Attach a location to an explanation of a real type error. The compiler
//     diagnostic API supplies the shape independently of checker wording.
//  2. Keep the diagnostics in memory or serialize and restore them.
//  3. Move a declaration without changing its type. Only a message pointing at
//     that file should cause the unchanged reader to be checked again.
//
// @evidence contracts/testing.md#behavioral-verification Both transitions check actual diagnostic reuse and the files checked by ResidentDiagnostics.
// @evidence contracts/testing.md#independent-expectations The authored type mismatch persists. Only the injected message depends on the moved location.
// @evidence contracts/testing.md#distinguishing-cases The same location-free explanation leads to a stable file, a moved file or related information in the moved file.
// @evidence contracts/testing.md#execution-ownership Each case owns its in-memory sources, diagnostic nodes and build information.
func TestResidentCompilationChecksNestedLocations(t *testing.T) {
  for _, mode := range []string{"resident", "serialized"} {
    for _, target := range []string{"stable", "moved", "related", "removed"} {
      t.Run(mode+"/"+target, func(t *testing.T) {
        ctx := context.Background()
        project := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
        project.edit("src/value.ts", 2)
        if result := project.host.Compile(ResidentChange{}); result.Declined {
          t.Fatal("declined initial compile")
        }
        var state ResidentDiagnostics
        program := project.program()
        found := state.Diagnostics(ctx, program)
        if len(found) != 1 || found[0].Code() != 2322 {
          t.Fatalf("initial diagnostics: %v", found)
        }
        root := found[0]
        reader := root.File().PathKey()
        explanation := root.Clone().SetMessageChain(nil).SetRelatedInfo(nil)
        explanation.SetFile(nil)
        explanation.SetLocation(core.UndefinedTextRange())
        location := explanation.Clone()
        name := "/project/src/other.ts"
        if target == "stable" {
          name = "/project/src/value.ts"
        }
        file := program.GetSourceFile(tspath.RootedFilePathFromAbsolute(name))
        if file == nil {
          t.Fatal("missing location target")
        }
        location.SetFile(file)
        location.SetLocation(core.NewTextRange(13, 18))
        if target == "related" {
          explanation.AddRelatedInfo(location)
        } else {
          explanation.AddMessageChain(location)
        }
        original := len(root.MessageChain())
        root.AddMessageChain(explanation)
        if mode == "serialized" {
          const anchor = "/project/cache.tsbuildinfo"
          data, err := state.WriteBuildInfo(ctx, anchor)
          if err != nil || !state.LoadBuildInfo(program.CommandLine(), program.Host(), anchor, data) {
            t.Fatalf("build information: %d bytes, %v", len(data), err)
          }
        }
        variant := 1
        if target == "removed" {
          variant = -1
        }
        change := ResidentChange{Complete: true, Paths: []string{project.edit("src/other.ts", variant)}}
        if result := project.host.Compile(change); result.Declined {
          t.Fatal("declined edit")
        }
        found = state.Diagnostics(ctx, project.program())
        if len(found) != 1 || found[0].Code() != 2322 {
          t.Fatalf("diagnostics after edit: %v", found)
        }
        wantCheck := target != "stable"
        if checked := slices.Contains(state.CheckedPaths(), reader); checked != wantCheck {
          t.Errorf("reader checked=%v, want %v, checked paths %v", checked, wantCheck, state.CheckedPaths())
        }
        if kept := len(found[0].MessageChain()) > original; kept == wantCheck {
          t.Errorf("nested explanation retained=%v, want %v", kept, !wantCheck)
        }
      })
    }
  }
}
