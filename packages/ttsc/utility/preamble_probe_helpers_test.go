package utility

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// buildServePreambleMoves, once set, is what the document holds after the next
// preamble hook has read it.
var buildServePreambleMoves string

// buildServePreambleProbe takes its preamble from the configured document, as
// the banner plugin does, and reads the document again for each emit.
type buildServePreambleProbe struct{}

func (probe buildServePreambleProbe) SourcePreamble(ctx driver.PluginContext) (string, error) {
  text, err := probe.read(ctx)
  if err == nil && buildServePreambleMoves != "" {
    err = os.WriteFile(probe.document(ctx), []byte(buildServePreambleMoves), 0o644)
    buildServePreambleMoves = ""
  }
  return text, err
}

func (probe buildServePreambleProbe) EmitTransform(ctx driver.PluginContext) (driver.PluginTransform, error) {
  if _, err := probe.read(ctx); err != nil {
    return nil, err
  }
  return func(_ *shimprinter.EmitContext, source *shimast.SourceFile) *shimast.SourceFile { return source }, nil
}

func (buildServePreambleProbe) document(ctx driver.PluginContext) string {
  name, _ := ctx.Entry.Config["document"].(string)
  return filepath.Join(ctx.Cwd, filepath.FromSlash(name))
}

func (probe buildServePreambleProbe) read(ctx driver.PluginContext) (string, error) {
  file := probe.document(ctx)
  text, err := os.ReadFile(file)
  if err != nil {
    return "", err
  }
  physical, err := filepath.EvalSymlinks(file)
  if err != nil {
    return "", err
  }
  sum := sha256.Sum256(text)
  hash := hex.EncodeToString(sum[:])
  ctx.ReportHostInputHash(file, &hash)
  ctx.ReportHostInputRealpath(file, &physical)
  return string(text), nil
}
