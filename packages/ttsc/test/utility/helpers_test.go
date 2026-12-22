package ttsc_test

import (
  "io"
  "os"
  "path/filepath"
  "strings"
  "testing"

  _ "github.com/samchon/ttsc/packages/ttsc/internal/libraryfixture"
)

type apiDiagnostic struct {
  Category    string `json:"category"`
  MessageText string `json:"messageText"`
}

type apiCompileResult struct {
  Diagnostics []apiDiagnostic   `json:"diagnostics,omitempty"`
  Output      map[string]string `json:"output"`
}

type apiTransformResult struct {
  Diagnostics []apiDiagnostic   `json:"diagnostics,omitempty"`
  TypeScript  map[string]string `json:"typescript"`
}

type utilityTransformResult struct {
  HostInputHashes    map[string]*string          `json:"hostInputHashes,omitempty"`
  HostInputRealpaths map[string]*string          `json:"hostInputRealpaths,omitempty"`
  HostInputs         []string                    `json:"hostInputs,omitempty"`
  SourceMaps         map[string]utilitySourceMap `json:"sourceMaps,omitempty"`
  TypeScript         map[string]string           `json:"typescript"`
}

// utilitySourceMap is the version 3 source map the transform envelope carries
// per printed file.
type utilitySourceMap struct {
  File           string    `json:"file"`
  Mappings       string    `json:"mappings"`
  Sources        []string  `json:"sources"`
  SourcesContent []*string `json:"sourcesContent"`
  Version        int       `json:"version"`
}

// sourceMapSegment is one decoded mapping: a generated position and the
// source position it maps to.
type sourceMapSegment struct {
  GeneratedLine, GeneratedColumn, Source, SourceLine, SourceColumn int
}

// decodeSourceMapMappings decodes a version 3 `mappings` string into its
// segments that carry a source position.
func decodeSourceMapMappings(t *testing.T, mappings string) []sourceMapSegment {
  t.Helper()
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  var segments []sourceMapSegment
  source, sourceLine, sourceColumn := 0, 0, 0
  for line, text := range strings.Split(mappings, ";") {
    column := 0
    for _, encoded := range strings.Split(text, ",") {
      if encoded == "" {
        continue
      }
      var fields []int
      value, shift := 0, 0
      for _, char := range encoded {
        digit := strings.IndexRune(alphabet, char)
        if digit < 0 {
          t.Fatalf("invalid base64 VLQ %q in %q", char, mappings)
        }
        value += (digit & 31) << shift
        if digit&32 != 0 {
          shift += 5
          continue
        }
        if value&1 != 0 {
          fields = append(fields, -(value >> 1))
        } else {
          fields = append(fields, value>>1)
        }
        value, shift = 0, 0
      }
      column += fields[0]
      if len(fields) < 4 {
        continue
      }
      source += fields[1]
      sourceLine += fields[2]
      sourceColumn += fields[3]
      segments = append(segments, sourceMapSegment{line, column, source, sourceLine, sourceColumn})
    }
  }
  return segments
}

// writeProjectFile materializes one project-shaped fixture file. The tests in
// this package intentionally build real tsconfig projects instead of mocking
// compiler internals, so each scenario owns its whole temporary project tree.
func writeProjectFile(t *testing.T, root, name, contents string) {
  t.Helper()
  file := filepath.Join(root, filepath.FromSlash(name))
  if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(file, []byte(contents), 0o644); err != nil {
    t.Fatal(err)
  }
}

// captureUtilityOutput redirects process stdout/stderr around utility package
// entrypoints. The utility host intentionally writes to os.Stdout/os.Stderr
// because it is a command-sidecar API; the test captures those real streams.
func captureUtilityOutput(t *testing.T, fn func() int) (int, string, string) {
  t.Helper()
  prevOut, prevErr := os.Stdout, os.Stderr
  outReader, outWriter, err := os.Pipe()
  if err != nil {
    t.Fatal(err)
  }
  errReader, errWriter, err := os.Pipe()
  if err != nil {
    _ = outReader.Close()
    _ = outWriter.Close()
    t.Fatal(err)
  }
  defer func() {
    os.Stdout, os.Stderr = prevOut, prevErr
    _ = outWriter.Close()
    _ = errWriter.Close()
    _ = outReader.Close()
    _ = errReader.Close()
  }()
  type capture struct {
    bytes []byte
    err   error
  }
  read := func(reader *os.File) <-chan capture {
    completed := make(chan capture, 1)
    go func() {
      bytes, err := io.ReadAll(reader)
      completed <- capture{bytes, err}
    }()
    return completed
  }
  outResult, errResult := read(outReader), read(errReader)
  os.Stdout = outWriter
  os.Stderr = errWriter
  code := fn()
  if err := outWriter.Close(); err != nil {
    t.Fatal(err)
  }
  if err := errWriter.Close(); err != nil {
    t.Fatal(err)
  }
  os.Stdout = prevOut
  os.Stderr = prevErr
  out := <-outResult
  if out.err != nil {
    t.Fatal(out.err)
  }
  errOut := <-errResult
  if errOut.err != nil {
    t.Fatal(errOut.err)
  }
  return code, string(out.bytes), string(errOut.bytes)
}
