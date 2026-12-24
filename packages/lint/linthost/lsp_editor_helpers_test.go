package linthost

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "testing"
)

// residentEditor returns the options of an lsp-serve daemon for the project at
// root, whose state ends with the test.
func residentEditor(t *testing.T, root string) *lspCommandOptions {
  t.Helper()
  opts := &lspCommandOptions{
    cwd:         root,
    tsconfig:    "tsconfig.json",
    pluginsJSON: lintManifest(t),
    process:     processOf(t),
    resident:    newLSPResidency(),
  }
  t.Cleanup(opts.resident.programs.invalidate)
  return opts
}

func sendEditorRequest(t *testing.T, base *lspCommandOptions, req serveLSPRequest) serveLSPResponse {
  t.Helper()
  raw, err := json.Marshal(req)
  if err != nil {
    t.Fatal(err)
  }
  var out bytes.Buffer
  if err := handleServeLSPLine(string(raw), base, json.NewEncoder(&out)); err != nil {
    t.Fatal(err)
  }
  var resp serveLSPResponse
  if err := json.Unmarshal(bytes.TrimSpace(out.Bytes()), &resp); err != nil {
    t.Fatalf("decode reply %q: %v", out.String(), err)
  }
  return resp
}

func writeIncludedProject(t *testing.T, files map[string]string) string {
  t.Helper()
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {"skipDefaultLibCheck": true, "target": "ES2022", "module": "commonjs", "strict": true, "rootDir": "src", "outDir": "dist"},
  "include": ["src"]
}
`)
  for name, text := range files {
    writeFile(t, filepath.Join(root, "src", name), text)
  }
  return root
}
