package linthost

import (
  "bytes"
  "path/filepath"
  "strings"
  "testing"
)

// TestLSPTargetResolutionBoundaries verifies unified LSP target containment,
// node_modules exclusion, and invalid-URI handling across code actions and
// execute-command target validation.
//
// @evidence contracts/testing.md#behavioral-verification Exercises computeLSPCodeActions, lspCommandTarget, lspProjectTargetHasSegment, and lspProjectTargetOutsideCwd directly in process.
// @evidence contracts/testing.md#independent-expectations In-project files are accepted, node_modules files return no actions/no-op command code 0, outside-cwd files are rejected by commands (code 2) and ignored by code actions (code 0), and malformed URIs return code 2.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes inside-project, node_modules-segmented, outside-cwd, empty-URI, and malformed-URI inputs.
// @evidence contracts/testing.md#execution-ownership Pure in-process unit test using t.TempDir with no subprocesses or external servers.
func TestLSPTargetResolutionBoundaries(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  outside := realProjectPath(t.TempDir())
  insideFile := filepath.Join(root, "src", "app.ts")
  depFile := filepath.Join(root, "node_modules", "dep", "index.ts")
  outsideFile := filepath.Join(outside, "other.ts")
  writeFile(t, insideFile, "export const x = 1;\n")
  writeFile(t, depFile, "export const d = 1;\n")
  writeFile(t, outsideFile, "export const o = 1;\n")

  insideOpts := &lspCommandOptions{cwd: root, uri: fileURL(insideFile)}
  if lspProjectTargetHasSegment(insideOpts, "node_modules") {
    t.Errorf("inside file unexpectedly flagged as node_modules")
  }
  if lspProjectTargetOutsideCwd(insideOpts) {
    t.Errorf("inside file unexpectedly flagged as outside cwd")
  }
  if target, code, ok := lspCommandTarget(insideOpts); !ok || code != 0 || filepath.Clean(target) != filepath.Clean(insideFile) {
    t.Errorf("lspCommandTarget(inside) = (%q, %d, %v)", target, code, ok)
  }

  depOpts := &lspCommandOptions{cwd: root, uri: fileURL(depFile), contextJSON: `{"only":["source.fixAll.ttsc"]}`}
  if !lspProjectTargetHasSegment(depOpts, "node_modules") {
    t.Errorf("node_modules file not detected")
  }
  if _, code, ok := lspCommandTarget(depOpts); ok || code != 0 {
    t.Errorf("lspCommandTarget(dep) = (_, %d, %v), want (0, false)", code, ok)
  }
  if actions, code := computeLSPCodeActions(depOpts); code != 0 || len(actions) != 0 {
    t.Errorf("computeLSPCodeActions(dep) = (%v, %d), want ([], 0)", actions, code)
  }

  var errBuf bytes.Buffer
  outsideOpts := &lspCommandOptions{cwd: root, uri: fileURL(outsideFile), contextJSON: `{"only":["source.fixAll.ttsc"]}`, stderr: &errBuf}
  if !lspProjectTargetOutsideCwd(outsideOpts) {
    t.Errorf("outside file not detected")
  }
  if _, code, ok := lspCommandTarget(outsideOpts); ok || code != 2 {
    t.Errorf("lspCommandTarget(outside) = (_, %d, %v), want (2, false)", code, ok)
  }
  if actions, code := computeLSPCodeActions(outsideOpts); code != 0 || len(actions) != 0 {
    t.Errorf("computeLSPCodeActions(outside) = (%v, %d), want ([], 0)", actions, code)
  }

  errBuf.Reset()
  badURIOpts := &lspCommandOptions{cwd: root, uri: "not-a-uri", contextJSON: `{"only":["source.fixAll.ttsc"]}`, stderr: &errBuf}
  if _, code, ok := lspCommandTarget(badURIOpts); ok || code != 2 {
    t.Errorf("lspCommandTarget(badURI) = (_, %d, %v), want (2, false)", code, ok)
  }
  if _, code := computeLSPCodeActions(badURIOpts); code != 2 {
    t.Errorf("computeLSPCodeActions(badURI) = %d, want 2", code)
  }

  errBuf.Reset()
  emptyURIOpts := &lspCommandOptions{cwd: root, uri: "", contextJSON: `{"only":["source.fixAll.ttsc"]}`, stderr: &errBuf}
  if _, code := computeLSPCodeActions(emptyURIOpts); code != 2 || !strings.Contains(errBuf.String(), "requires --uri") {
    t.Errorf("computeLSPCodeActions(emptyURI) = (%d, %q), want (2, requires --uri)", code, errBuf.String())
  }
}
