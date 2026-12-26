package banner_test

import (
  "crypto/sha256"
  "fmt"
  "os"
  "path/filepath"
  "reflect"
  "strings"
  "testing"

  shared "github.com/samchon/ttsc/packages/banner/test/internal/shared"
)

// TestConfigDiscoveryReportsEveryCandidateItExamined verifies native banner
// lookup preserves candidate proofs and selects appearing/replaced configs.
//
// A nearer directory named banner.config.json is not a config file. Its kind
// digest and physical path must still be reported while the outer JSON config
// supplies the banner. Replacing that directory by a JSON file changes both
// selection and observations. This owns the native facts used by the transform
// cache case, without constructing a cache generation or a host envelope.
// A separate, initially missing consumer candidate appears as a regular file
// before the directory transition; these are different filesystem states.
//
//  1. Place OUTER BANNER above a nearer config-shaped directory and consumer.
//  2. Resolve twice and assert outer text, directory proofs and missing proofs.
//  3. Create the same formerly missing consumer config and assert its selection,
//     content/physical proofs and withdrawal of ancestor observations; repeat.
//  4. Remove that consumer config, replace the directory with NEARER BANNER and
//     assert new text/file proofs and unchanged replacement observations.
//     Require a file with the directory marker's bytes to keep its path alone.
//     Place a second candidate beside the replacement and require the error
//     together with the twelve absent names the search examined.
//
// @evidence contracts/testing.md#behavioral-verification Calls the actual native resolveBannerText through the shared test bridge. OUTER BANNER survives a nearer directory candidate with its kind/physical proofs. The same initially missing consumer path appearing as a regular JSON config selects NEARER BANNER with exact content/physical proofs and withdraws ancestor observations. After removing that consumer config, replacing the directory also selects NEARER BANNER with file proofs. Unchanged repetitions preserve each state's observations. Two candidates in one directory end in the error that names both, after the absent names were reported.
// @evidence contracts/testing.md#independent-expectations Authored OUTER BANNER and NEARER BANNER literals define selection. SHA-256 over the documented ttsc:host-input:directory NUL marker and literal replacement bytes defines hashes independently; filepath.EvalSymlinks observes physical identity. No expected observation comes from the prior product result, except the separate unchanged-state equality assertions.
// @evidence contracts/testing.md#distinguishing-cases The same nearer missing path reports nil proofs before appearing as a selected file; this is distinct from the retained directory-to-file transition. Ancestor observations disappear once the nearer file wins. Repeated unchanged-directory and unchanged-file calls contrast with mutations. Hash/realpath callback keys identify rejected candidates; the selected-input callback only reports the loaded config, so no synthetic hostInputs envelope is asserted. Invalid JSON containing the directory marker retains the input and its physical target without a hash.
// @evidence contracts/testing.md#execution-ownership JSON parsing, native discovery and proof callbacks run in the Go test process and need no installation, native producer, Program, watcher, IPC or child. t.TempDir owns fixture cleanup and t.Setenv restores the discovery anchor. Transform-cache generation identity and native envelope assembly retain separate owners.
func TestConfigDiscoveryReportsEveryCandidateItExamined(t *testing.T) {
  t.Setenv("TTSC_PLUGIN_CONFIG_DIR", "")
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  middle := filepath.Join(root, "middle")
  consumer := filepath.Join(middle, "consumer")
  directory := filepath.Join(middle, "banner.config.json")
  for _, folder := range []string{consumer, directory} {
    if err := os.MkdirAll(folder, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  outer := filepath.Join(root, "banner.config.json")
  shared.WriteFile(t, outer, `{"text":"OUTER BANNER"}`)
  missing := filepath.Join(consumer, "banner.config.json")
  type observation struct {
    text      string
    inputs    []string
    hashes    map[string]*string
    realpaths map[string]*string
  }
  resolve := func() observation {
    t.Helper()
    got := observation{hashes: map[string]*string{}, realpaths: map[string]*string{}}
    capture := func(target map[string]*string) func(string, *string) {
      return func(file string, value *string) {
        if value == nil {
          target[file] = nil
          return
        }
        copied := *value
        target[file] = &copied
      }
    }
    text, err := shared.BannerResolveBannerTextWithReporters(
      shared.ConfigLoaderEdge{},
      map[string]any{}, consumer, filepath.Join(consumer, "tsconfig.json"),
      func(file string) { got.inputs = append(got.inputs, file) },
      capture(got.hashes), capture(got.realpaths),
    )
    if err != nil {
      t.Fatal(err)
    }
    got.text = text
    return got
  }
  requireProof := func(values map[string]*string, file, expected string) {
    t.Helper()
    value, exists := values[file]
    if !exists || value == nil || *value != expected {
      t.Fatalf("proof for %s = %v (present=%v), want %q", file, value, exists, expected)
    }
  }
  first := resolve()
  if first.text != "OUTER BANNER" || !reflect.DeepEqual(first.inputs, []string{outer}) {
    t.Fatalf("directory selection = %q, inputs=%v", first.text, first.inputs)
  }
  physical, err := filepath.EvalSymlinks(directory)
  if err != nil {
    t.Fatal(err)
  }
  requireProof(first.hashes, directory, fmt.Sprintf("%x", sha256.Sum256([]byte("ttsc:host-input:directory\x00"))))
  requireProof(first.realpaths, directory, filepath.Clean(physical))
  for _, values := range []map[string]*string{first.hashes, first.realpaths} {
    value, exists := values[missing]
    if !exists || value != nil {
      t.Fatalf("missing candidate proof = %v (present=%v), want observed nil", value, exists)
    }
  }
  if repeated := resolve(); !reflect.DeepEqual(repeated, first) {
    t.Fatalf("unchanged directory observations differ: %#v != %#v", repeated, first)
  }

  replacement := `{"text":"NEARER BANNER"}`
  replacementDigest := fmt.Sprintf("%x", sha256.Sum256([]byte(replacement)))
  shared.WriteFile(t, missing, replacement)
  appeared := resolve()
  if appeared.text != "NEARER BANNER" || !reflect.DeepEqual(appeared.inputs, []string{missing}) {
    t.Fatalf("appeared candidate selection = %q, inputs=%v", appeared.text, appeared.inputs)
  }
  requireProof(appeared.hashes, missing, replacementDigest)
  appearedPhysical, err := filepath.EvalSymlinks(missing)
  if err != nil {
    t.Fatal(err)
  }
  requireProof(appeared.realpaths, missing, filepath.Clean(appearedPhysical))
  for _, ancestor := range []string{outer, directory} {
    for _, values := range []map[string]*string{appeared.hashes, appeared.realpaths} {
      if _, exists := values[ancestor]; exists {
        t.Fatalf("superseded ancestor %s remained in appeared-file observations", ancestor)
      }
    }
  }
  if repeated := resolve(); !reflect.DeepEqual(repeated, appeared) {
    t.Fatalf("unchanged appeared-file observations differ: %#v != %#v", repeated, appeared)
  }

  for _, file := range []string{missing, directory} {
    if err := os.Remove(file); err != nil {
      t.Fatal(err)
    }
  }
  shared.WriteFile(t, directory, replacement)
  replaced := resolve()
  if replaced.text != "NEARER BANNER" || !reflect.DeepEqual(replaced.inputs, []string{directory}) {
    t.Fatalf("replacement selection = %q, inputs=%v", replaced.text, replaced.inputs)
  }
  requireProof(replaced.hashes, directory, replacementDigest)
  requireProof(replaced.realpaths, directory, filepath.Clean(physical))
  if _, exists := replaced.hashes[outer]; exists {
    t.Fatal("superseded outer config remained in discovery observations")
  }
  if repeated := resolve(); !reflect.DeepEqual(repeated, replaced) {
    t.Fatalf("unchanged replacement observations differ: %#v != %#v", repeated, replaced)
  }

  // A file containing the directory marker fails parsing but stays watched.
  shared.WriteFile(t, missing, "ttsc:host-input:directory\x00")
  var reported string
  hashes, realpaths := map[string]*string{}, map[string]*string{}
  _, err = shared.BannerResolveBannerTextWithReporters(
    shared.ConfigLoaderEdge{},
    map[string]any{}, consumer, filepath.Join(consumer, "tsconfig.json"),
    func(file string) { reported = file },
    func(file string, value *string) { hashes[file] = value },
    func(file string, value *string) { realpaths[file] = value },
  )
  if err == nil || reported != missing {
    t.Fatalf("invalid JSON input = %q, error = %v", reported, err)
  }
  requireProof(realpaths, missing, appearedPhysical)
  if _, ok := hashes[missing]; ok {
    t.Fatal("banner published the directory marker for a file")
  }
  if err := os.Remove(missing); err != nil {
    t.Fatal(err)
  }

  // A search that ends ambiguous examined the nearer directory all the same.
  shared.WriteFile(t, filepath.Join(middle, "banner.config.js"), "")
  hashes, realpaths = map[string]*string{}, map[string]*string{}
  _, err = shared.BannerResolveBannerTextWithReporters(
    shared.ConfigLoaderEdge{},
    map[string]any{}, consumer, filepath.Join(consumer, "tsconfig.json"),
    func(file string) { t.Errorf("an ambiguous search reported the input %s", file) },
    func(file string, value *string) { hashes[file] = value },
    func(file string, value *string) { realpaths[file] = value },
  )
  if err == nil || !strings.Contains(err.Error(), "multiple banner config files found in "+middle+" (banner.config.json, banner.config.js)") {
    t.Fatalf("two candidates: %v", err)
  }
  for _, values := range []map[string]*string{hashes, realpaths} {
    if value, exists := values[missing]; !exists || value != nil || len(values) != 12 {
      t.Fatalf("the ambiguous search reported %v, want the 7 absent names of %s and 5 of %s", values, consumer, middle)
    }
  }
}
