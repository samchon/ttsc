package main

import (
  "strings"
  "testing"
)

// TestReportMarkdownAndCustomInternalTree verifies markdown and plain-text
// report formatting across all finding tiers and ensures newInternalTree builds
// an independent linkname matcher for a non-default internal prefix without
// mutating defaultTree.
//
//  1. Render findings spanning ENUM, FUNC, PRODUCER, ESCAPE, and UNEXPORTED
//     pool entries in both markdown (md=true) and plain-text (md=false) modes
//     and verify key headings and entries appear.
//  2. Construct a custom internalTree via newInternalTree and verify its
//     linkname matcher matches the custom prefix while rejecting defaultTree's
//     prefix (and defaultTree stays unchanged).
//
// @evidence contracts/testing.md#behavioral-verification Exercises report(md=true/false) and newInternalTree directly over authored findings and go:linkname directives.
// @evidence contracts/testing.md#independent-expectations Expected markdown tables/headings, plain-text sections, and prefix-scoped regex matches come directly from the audit output and target contracts.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes markdown vs plain-text rendering and custom vs default internal import prefix matching.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test with zero filesystem I/O or subprocesses.
func TestReportMarkdownAndCustomInternalTree(t *testing.T) {
  t.Parallel()
  findings := []finding{
    {kind: "ENUM", pkg: "core", symbol: "ModeB", detail: "missing enum member"},
    {kind: "FUNC", pkg: "ast", symbol: "Build", detail: "reachable func"},
    {kind: "PRODUCER", pkg: "checker", symbol: "Type", detail: "unproducible"},
    {kind: "ESCAPE", pkg: "compiler", symbol: "Hidden", detail: "escapes"},
  }
  pool := []finding{
    {kind: "UNEXPORTED", pkg: "checker", symbol: "Checker.helper", detail: "() int"},
  }

  md := report(findings, pool, true)
  for _, want := range []string{
    "| ENUM | core | `ModeB` | missing enum member |",
    "| FUNC | ast | `Build` | reachable func |",
    "| PRODUCER | checker | `Type` | unproducible |",
    "| ESCAPE | compiler | `Hidden` | escapes |",
    "checker          1",
  } {
    if !strings.Contains(md, want) {
      t.Errorf("markdown report missing %q:\n%s", want, md)
    }
  }
  plain := report(findings, pool, false)
  for _, want := range []string{"core.ModeB", "ast.Build", "checker.Type", "compiler.Hidden", "checker          1"} {
    if !strings.Contains(plain, want) {
      t.Errorf("plain report missing %q:\n%s", want, plain)
    }
  }

  custom := newInternalTree("example.com/alt/internal/")
  if custom.prefix != "example.com/alt/internal/" {
    t.Fatalf("unexpected custom prefix: %q", custom.prefix)
  }
  customLine := "//go:linkname foo example.com/alt/internal/checker.(*Checker).bar"
  defaultLine := "//go:linkname foo " + defaultInternalPrefix + "checker.(*Checker).bar"
  if m := custom.linkname.FindStringSubmatch(customLine); m == nil || m[1] != "checker" || m[2] != "bar" {
    t.Fatalf("custom tree failed to match custom linkname: %v", m)
  }
  if custom.linkname.FindStringSubmatch(defaultLine) != nil {
    t.Fatal("custom tree matched default prefix")
  }
  if defaultTree.prefix != defaultInternalPrefix || defaultTree.linkname.FindStringSubmatch(defaultLine) == nil {
    t.Fatal("defaultTree was mutated or stopped matching default prefix")
  }
}
