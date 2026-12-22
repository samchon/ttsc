package driver

import (
  "os"
  "strings"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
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
// project the coordinator named. The two config paths name one project when
// they compare equal under the case policy of fs, the filesystem the Program
// is built over, so the report follows the Program's own path identity.
func programFilesReport(fs vfs.FS, directory tspath.RootedDirectoryPath, tsconfigPath string) string {
  destination := os.Getenv(ProgramFilesEnv)
  config := os.Getenv(ProgramFilesConfigEnv)
  if destination == "" || config == "" {
    return ""
  }
  loaded := tspath.ToRootedFilePath(tsconfigPath, directory)
  requested := tspath.ToRootedFilePath(config, directory)
  if tspath.CompareFilePaths(vfs.CaseSensitivityOf(fs), loaded, requested) != 0 {
    return ""
  }
  return destination
}

// writeProgramFiles writes each file of program on a line of its own, the
// shape `--listFiles` prints. The report takes its name only once it is whole,
// so a host that is ended or runs out of space leaves none, and the coordinator
// lists.
func writeProgramFiles(destination string, program *shimcompiler.Program) {
  var text strings.Builder
  for _, file := range program.GetSourceFiles() {
    text.WriteString(string(file.FileName()))
    text.WriteByte('\n')
  }
  part := destination + ".part"
  if os.WriteFile(part, []byte(text.String()), 0o600) != nil || os.Rename(part, destination) != nil {
    _ = os.Remove(part)
  }
}
