package evidence

import (
  "io/fs"
  "os"
  "path/filepath"
  "testing"
)

type countingInputReader struct {
  lstats map[string]int
}

func (r *countingInputReader) ReadFile(name string) ([]byte, error) {
  return os.ReadFile(name)
}

func (r *countingInputReader) Stat(name string) (os.FileInfo, error) {
  return os.Stat(name)
}

func (r *countingInputReader) Lstat(name string) (os.FileInfo, error) {
  r.lstats[filepath.Clean(name)]++
  return os.Lstat(name)
}

func (r *countingInputReader) Readlink(name string) (string, error) {
  return os.Readlink(name)
}

func (r *countingInputReader) WalkDir(name string, visit fs.WalkDirFunc) error {
  return filepath.WalkDir(name, visit)
}

func (r *countingInputReader) ReadDir(name string) ([]fs.DirEntry, error) {
  return os.ReadDir(name)
}

func (r *countingInputReader) EvalSymlinks(name string) (string, error) {
  return filepath.EvalSymlinks(name)
}

func (r *countingInputReader) Unavailable() {}

/**
 * Verifies directory canonicalization matches canonicalTypeScriptDirectory and
 * memoizes shared ancestor directories across sibling subdirectories.
 *
 * Single-Program workspace checks resolve thousands of nested directories
 * beneath shared roots. Memoizing settled ancestor directories avoids repeating
 * full ancestor walks for every sibling leaf while still resolving real
 * symlinks and missing paths identically to the full resolver.
 *
 *  1. Create a nested tree with sibling subdirectories beneath a shared ancestor.
 *  2. Resolve multiple sibling subdirectories through typeScriptSourcePaths and assert
 *     exact equality with canonicalTypeScriptDirectory, including a missing child.
 *  3. Assert the shared ancestor directory was Lstat-checked at most once after settlement.
 *
 * @evidence contracts/testing.md#behavioral-verification typeScriptSourcePaths.resolveDirectory returns identical canonical paths to canonicalTypeScriptDirectory for sibling, nested, missing, and (when OS permits) symlinked directories while avoiding repeated ancestor Lstat probes.
 * @evidence contracts/testing.md#independent-expectations Expected canonical paths come from the real temporary filesystem layout and canonicalTypeScriptDirectory, and the ancestor Lstat ceiling is a concrete count of 1.
 * @evidence contracts/testing.md#distinguishing-cases Sibling directories under one shared ancestor, a nonexistent child path, and a symlinked directory exercise the settled-parent fast path, missing-path fallback, and link fallback independently.
 * @evidence contracts/testing.md#execution-ownership TestDirectoryCanonicalizationMemoizesParentAncestors is a selectable native Go unit entry. It creates temporary directories in t.TempDir() and invokes typeScriptSourcePaths in-process with a counting reader; no compiler Program or external process is started.
 */
func TestDirectoryCanonicalizationMemoizesParentAncestors(t *testing.T) {
  root := t.TempDir()
  shared := filepath.Join(root, "packages", "shared")
  siblingA := filepath.Join(shared, "alpha")
  siblingB := filepath.Join(shared, "beta")
  siblingC := filepath.Join(shared, "gamma")
  for _, dir := range []string{siblingA, siblingB, siblingC} {
    if err := os.MkdirAll(dir, 0o755); err != nil {
      t.Fatalf("mkdir %s: %v", dir, err)
    }
  }
  missing := filepath.Join(shared, "missing-child")

  counter := &countingInputReader{lstats: map[string]int{}}
  paths := newTypeScriptSourcePaths(root, evidenceInputReader{host: counter})

  for _, dir := range []string{siblingA, siblingB, siblingC, missing} {
    got := paths.resolveDirectory(dir)
    want, _ := canonicalTypeScriptDirectory(dir, evidenceInputReader{})
    if got != want {
      t.Fatalf("resolveDirectory(%q) = %q, want %q", dir, got, want)
    }
  }
  sharedProbes := 0
  for probed, count := range counter.lstats {
    if filepath.Base(probed) == "shared" {
      sharedProbes += count
    }
  }
  if sharedProbes > 1 {
    t.Fatalf("expected shared ancestor %q to be Lstat-checked at most once across all path spellings, got %d (%v)", shared, sharedProbes, counter.lstats)
  }

  link := filepath.Join(root, "linked-alpha")
  if err := os.Symlink(siblingA, link); err == nil {
    got := paths.resolveDirectory(link)
    want, _ := canonicalTypeScriptDirectory(link, evidenceInputReader{})
    if got != want {
      t.Fatalf("resolveDirectory(%q) = %q, want %q", link, got, want)
    }
  }

  broken := filepath.Join(shared, "broken-link")
  if err := os.Symlink(filepath.Join(root, "nonexistent-target"), broken); err == nil {
    got := paths.resolveDirectory(broken)
    want, _ := canonicalTypeScriptDirectory(broken, evidenceInputReader{})
    if got != want {
      t.Fatalf("resolveDirectory(%q) = %q, want %q", broken, got, want)
    }
  }
}
