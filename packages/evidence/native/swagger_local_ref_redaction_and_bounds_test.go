package evidence

import (
  "encoding/json"
  "os"
  "os/exec"
  "path/filepath"
  "strings"
  "testing"
)

/**
 * Verifies local Swagger error redaction, bounded `$ref` input discovery and
 * exact reference-refusal cache invalidation.
 *
 * A local Swagger file can refer to a remote URL whose failure carries
 * credentials, can sit beside an oversized file that `ProjectInputs` must not
 * read into memory, and can reference a local file whose failure kind changes
 * from missing to invalid UTF-8 or a directory.
 *
 *  1. Redact reflected remote URLs and malformed authorities in local Swagger failures.
 *  2. Verify `referredSwaggerInputs` skips an oversized document while still discovering valid `$ref` files.
 *  3. Replace a missing referred file with invalid UTF-8 and a directory and require fresh bridge evaluation, and verify cached `References` slices stay isolated from caller mutation.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls redactSwaggerError, swaggerNormalizationFailure, referredSwaggerInputs and loadSwaggerInventories directly in process over temporary and in-memory documents.
 * @evidence contracts/testing.md#independent-expectations Secret substrings, expected discovered input paths, exact process counts and distinct error texts are literal expectations derived from the redaction, 16 MiB bound and cache-soundness contracts.
 * @evidence contracts/testing.md#distinguishing-cases Local source reflecting valid and malformed remote URLs; valid `$ref` file beside an oversized `swaggerDocumentLimit + 1` document; missing referred file remaining missing (cache hit) vs turning into invalid UTF-8 or a directory (cache miss); mutating returned `References` without corrupting cached state.
 * @evidence contracts/testing.md#execution-ownership TestSwaggerLocalRefRedactionAndBounds is a Go unit entry in packages/evidence/native that runs in process with a supplied fake bridge and one temporary directory owned by t.TempDir.
 */
func TestSwaggerLocalRefRedactionAndBounds(t *testing.T) {
  t.Run("local source redacts reflected remote URLs", func(t *testing.T) {
    message := swaggerNormalizationFailure(
      "api/openapi.json",
      "refused https://ref-user:ref-pass@api.invalid/paths.yaml?token=ref-secret#frag and https://bad-user:bad-pass%ZZ/other.yaml",
    )
    for _, secret := range []string{"ref-user", "ref-pass", "ref-secret", "#frag", "bad-user", "bad-pass"} {
      if strings.Contains(message, secret) {
        t.Errorf("local Swagger failure leaked %q: %s", secret, message)
      }
    }
    if !strings.Contains(message, "api/openapi.json") || !strings.Contains(message, "api.invalid/paths.yaml") {
      t.Errorf("local Swagger failure lost safe context: %s", message)
    }
  })

  t.Run("referredSwaggerInputs skips oversized documents", func(t *testing.T) {
    root := t.TempDir()
    writeMarkdownCaptureFiles(t, root, map[string]string{
      "valid.yaml": "paths:\n  /a:\n    $ref: a.yaml\n",
      "a.yaml":     "get: {}\n",
    })
    oversized, err := os.Create(filepath.Join(root, "huge.yaml"))
    if err != nil {
      t.Fatal(err)
    }
    if _, err := oversized.WriteString("paths:\n  /b:\n    $ref: b.yaml\n"); err != nil {
      oversized.Close()
      t.Fatal(err)
    }
    if err := oversized.Truncate(int64(swaggerDocumentLimit) + 1); err != nil {
      oversized.Close()
      t.Fatal(err)
    }
    if err := oversized.Close(); err != nil {
      t.Fatal(err)
    }
    if err := os.Mkdir(filepath.Join(root, "dir.yaml"), 0o755); err != nil {
      t.Fatal(err)
    }
    if _, ok := readBoundedRegularFile(filepath.Join(root, "dir.yaml"), swaggerDocumentLimit); ok {
      t.Fatalf("readBoundedRegularFile accepted a directory")
    }
    if _, ok := readBoundedRegularFile(filepath.Join(root, "huge.yaml"), swaggerDocumentLimit); ok {
      t.Fatalf("readBoundedRegularFile accepted an oversized file")
    }
    config := swaggerCacheConfig(t, "valid.yaml", "huge.yaml", "dir.yaml")
    inputs := referredSwaggerInputs(root, config)
    found := map[string]bool{}
    for _, input := range inputs {
      found[filepath.Base(input.Pattern)] = true
    }
    if !found["a.yaml"] || found["b.yaml"] {
      t.Fatalf("referred inputs = %v, want a.yaml and not b.yaml", inputs)
    }
  })

  t.Run("changing referred file error kind invalidates cache and isolates References", func(t *testing.T) {
    project := newMemoryProject("", nil)
    path := func(source string) string { return filepath.Join(project.root, source) }
    project.inputs.write(path("api/main.yaml"), "paths: { /orders: { $ref: orders.yaml } }\n")
    referredPath := path("api/orders.yaml")

    processes := 0
    reason := "missing orders.yaml"
    session := project.session()
    session.bridge = evidenceBridgeEdge{
      lookPath: noProcess.lookPath,
      run: func(command *exec.Cmd) error {
        processes++
        digest, _ := readSwaggerSource(project.root, "api/main.yaml", project.inputReader())
        refDigest, _ := readSwaggerSource("", referredPath, project.inputReader())
        return json.NewEncoder(command.Stdout).Encode(swaggerNormalizationResult{
          Problems: []swaggerDocumentProblem{{
            Source:     "api/main.yaml",
            Message:    reason,
            Digest:     digest,
            References: []swaggerReference{{Location: referredPath, Digest: refDigest}},
          }},
        })
      },
    }
    config := swaggerCacheConfig(t, "api/main.yaml")
    load := func(step string, wantProcesses int, wantReason string) {
      t.Helper()
      processes = 0
      _, problems := loadSwaggerInventories(project.root, config, session)
      if processes != wantProcesses {
        t.Fatalf("%s: processes = %d, want %d", step, processes, wantProcesses)
      }
      assertReported(t, problems, wantReason)
    }

    load("first missing", 1, "missing orders.yaml")
    load("still missing hits cache", 0, "missing orders.yaml")

    project.inputs.write(referredPath, "bad:\xff")
    reason = "invalid UTF-8 in orders.yaml"
    load("invalid UTF-8 misses cache", 1, "invalid UTF-8 in orders.yaml")
    load("same invalid UTF-8 hits cache", 0, "invalid UTF-8 in orders.yaml")

    project.inputs.remove(referredPath)
    project.inputs.directory(referredPath)
    reason = "orders.yaml is a directory"
    load("directory misses cache", 1, "orders.yaml is a directory")

    // Mutating a returned References slice must not corrupt cached entries.
    digest, _ := readSwaggerSource(project.root, "api/main.yaml", project.inputReader())
    first, hit := session.memory.lookupSwaggerDocument(project.root, "api/main.yaml", digest, project.inputReader())
    if !hit || len(first.References) != 1 {
      t.Fatalf("expected cached reference outcome, got hit=%v refs=%v", hit, first.References)
    }
    first.References[0].Location = "mutated"
    second, hit := session.memory.lookupSwaggerDocument(project.root, "api/main.yaml", digest, project.inputReader())
    if !hit || len(second.References) != 1 || second.References[0].Location != referredPath {
      t.Fatalf("cached References mutated: hit=%v refs=%v", hit, second.References)
    }
  })
}
