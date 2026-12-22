package evidence

import (
  "os"
  "path/filepath"
  "runtime"
  "testing"
)

// linkedPopulationWorkspace removes incidental temporary-root symlinks before
// measuring a fixture's authored link count.
//
// Native physical-path resolution establishes the real root without assuming a
// Darwin path spelling or Go junction classification. Resolution failures fail preparation. The testing
// framework owns removal of the original temporary directory and its contents.
func linkedPopulationWorkspace(t *testing.T) string {
  t.Helper()
  original := t.TempDir()
  workspace, err := linkedPopulationPhysicalRoot(original)
  if err != nil {
    t.Fatal(err)
  }
  originalInfo, err := os.Stat(original)
  if err != nil {
    t.Fatal(err)
  }
  physicalInfo, err := os.Stat(workspace)
  if err != nil || !os.SameFile(originalInfo, physicalInfo) {
    t.Fatalf("physical fixture root %q does not identify native temporary root %q: %v", workspace, original, err)
  }
  return workspace
}

// linkPopulationDirectory keeps POSIX targets relative so each authored hop
// consumes one native link, while the existing Windows boundary creates junctions.
//
// filepath.Rel supplies native relative text for POSIX links. Windows keeps
// the existing absolute-target junction command boundary. Creation errors are
// preserved; neither unsupported privileges nor native failures skip a case.
func linkPopulationDirectory(t *testing.T, target, link string) error {
  t.Helper()
  if runtime.GOOS != "windows" {
    relative, err := filepath.Rel(filepath.Dir(link), target)
    if err != nil {
      return err
    }
    target = relative
  }
  return linkDirectory(t, target, link)
}
