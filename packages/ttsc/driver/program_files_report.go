package driver

import (
  "os"
  "path/filepath"
  "runtime"
  "strings"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// ProgramFilesEnv names the file a watch coordinator asks a host process to
// write its Program's files to, and ProgramFilesConfigEnv the project whose
// Program that is. A watch build that runs a plugin host learns the Program's
// membership from the build itself, as a direct compiler run's `--listFiles`
// tells it, instead of listing the whole Program again after every edit.
const (
  ProgramFilesEnv       = "TTSC_PROGRAM_FILES"
  ProgramFilesConfigEnv = "TTSC_PROGRAM_FILES_CONFIG"
)

// programFilesReport returns where to write the Program loaded for
// tsconfigPath, or "" when no report was asked for that project. A host that
// loads delegated workspace projects in the same process reports only the
// project the coordinator named.
func programFilesReport(cwd, tsconfigPath string) string {
  destination := os.Getenv(ProgramFilesEnv)
  config := os.Getenv(ProgramFilesConfigEnv)
  if destination == "" || config == "" {
    return ""
  }
  if !filepath.IsAbs(tsconfigPath) {
    tsconfigPath = filepath.Join(cwd, tsconfigPath)
  }
  loaded := filepath.Clean(tsconfigPath)
  requested := filepath.Clean(config)
  if loaded == requested || (runtime.GOOS == "windows" && strings.EqualFold(loaded, requested)) {
    return destination
  }
  return ""
}

// writeProgramFiles writes each file of program on a line of its own, the
// shape `--listFiles` prints. A failed write leaves the coordinator to list.
func writeProgramFiles(destination string, program *shimcompiler.Program) {
  var text strings.Builder
  for _, file := range program.GetSourceFiles() {
    text.WriteString(string(file.FileName()))
    text.WriteByte('\n')
  }
  _ = os.WriteFile(destination, []byte(text.String()), 0o600)
}
