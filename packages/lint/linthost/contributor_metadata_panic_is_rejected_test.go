package linthost

import (
  "encoding/json"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestContributorMetadataPanicIsRejected verifies contributor metadata panics
// are converted to contextual inspection errors instead of escaping the
// metadata boundary. Registration and startup lifecycle are separate tests.
//
// Contributor methods run before the engine can dispatch Check, so the normal
// per-node panic barrier cannot protect Name, Visits, or optional capability
// methods. inspectContributor owns that earlier boundary and must return an
// actionable error without panicking.
//
//  1. Construct public contributors whose metadata methods panic in turn.
//  2. Inspect each contributor through the host adapter.
//  3. Assert every panic becomes an error naming the contributor failure.
//  4. Validate options through the adapter, with and without a panic there.
//
// @evidence contracts/testing.md#behavioral-verification Actual contributor inspection converts panics from Name, Visits, IsFormat, VisitsDeclarationFiles and AcceptsTtscLintOptions into contextual errors; the same contributor without a selected panic is accepted under its literal name. The adapter turns a panic of ValidateOptions into its own error.
// @evidence contracts/testing.md#independent-expectations Each authored method throws its own literal method boom value and requires metadata panicked context. The nonpanicking control supplies the independently expected test/metadata-panic name, rather than deriving expectations from metadata recovery.
// @evidence contracts/testing.md#distinguishing-cases Five separate startup methods exercise metadata collection stages; a healthy instance distinguishes unconditional rejection from panic containment. Runtime Check recovery is owned by separate engine units.
// @evidence contracts/testing.md#execution-ownership Real inspectContributor invokes public contributor methods directly in-process; this unit checks inspection error semantics without claiming public registration, native static initialization or installation.
func TestContributorMetadataPanicIsRejected(t *testing.T) {
  if metadata, err := inspectContributor(metadataPanickingContributor{}); err != nil || metadata.name != "test/metadata-panic" {
    t.Fatalf("nonpanicking contributor control rejected: %+v / %v", metadata, err)
  }
  for _, method := range []string{
    "Name",
    "Visits",
    "IsFormat",
    "VisitsDeclarationFiles",
    "AcceptsTtscLintOptions",
  } {
    t.Run(method, func(t *testing.T) {
      _, err := inspectContributor(metadataPanickingContributor{method: method})
      if err == nil {
        t.Fatal("expected contributor metadata panic to be rejected")
      }
      if !strings.Contains(err.Error(), "metadata panicked: "+method+" boom") {
        t.Fatalf("unexpected contributor metadata error: %v", err)
      }
    })
  }

  for method, want := range map[string]string{
    "":                "",
    "ValidateOptions": "contributor option validation panicked: ValidateOptions boom",
  } {
    metadata, err := inspectContributor(metadataPanickingContributor{method: method})
    if err != nil {
      t.Fatalf("options are judged per configuration, not at inspection: %v", err)
    }
    got := ""
    if err := newContributorAdapter(metadata).ValidateOptions(nil); err != nil {
      got = err.Error()
    }
    if got != want {
      t.Errorf("options of a contributor that panics in %q fail with %q, want %q", method, got, want)
    }
  }
}

type metadataPanickingContributor struct{ method string }

func (r metadataPanickingContributor) ValidateOptions(json.RawMessage) error {
  if r.method == "ValidateOptions" {
    panic("ValidateOptions boom")
  }
  return nil
}

func (r metadataPanickingContributor) Name() string {
  if r.method == "Name" {
    panic("Name boom")
  }
  return "test/metadata-panic"
}
func (r metadataPanickingContributor) Visits() []shimast.Kind {
  if r.method == "Visits" {
    panic("Visits boom")
  }
  return []shimast.Kind{shimast.KindSourceFile}
}
func (metadataPanickingContributor) Check(_ *publicrule.Context, _ *shimast.Node) {}
func (r metadataPanickingContributor) IsFormat() bool {
  if r.method == "IsFormat" {
    panic("IsFormat boom")
  }
  return false
}
func (r metadataPanickingContributor) VisitsDeclarationFiles() bool {
  if r.method == "VisitsDeclarationFiles" {
    panic("VisitsDeclarationFiles boom")
  }
  return true
}
func (r metadataPanickingContributor) AcceptsTtscLintOptions() bool {
  if r.method == "AcceptsTtscLintOptions" {
    panic("AcceptsTtscLintOptions boom")
  }
  return true
}
