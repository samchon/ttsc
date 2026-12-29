package evidence

import (
  "bytes"
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "strings"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/atomicfile"
  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
  "github.com/samchon/ttsc/packages/ttsc/driver/configloaderscratch"
  "github.com/samchon/ttsc/packages/ttsc/driver/resolutioninputs"
)

const (
  // bridgeAnswersDirectory holds the kept answers of an installation's projects
  // and nothing else. `ttsc clean` removes it by this name.
  bridgeAnswersDirectory = "ttsc-evidence-answers"
  // bridgeAnswersLimit bounds the answers that one loader keeps of documents one
  // project no longer has.
  bridgeAnswersLimit = 64
  // bridgeAnswersAge is how long an answer stays after its last use.
  bridgeAnswersAge = 30 * 24 * time.Hour
  // bridgeAnswersStagingAge is the age at which no running writer owns a staging
  // file.
  bridgeAnswersStagingAge = time.Hour
)

// bridgeObservation is what a bridge process saw of itself: its executable, and
// every module its loader ran with the places it was looked for. The rules of
// the maps are those of configevaluations.Evaluation.
type bridgeObservation struct {
  Executable string             `json:"executable"`
  Complete   bool               `json:"complete"`
  Hashes     map[string]*string `json:"hashes"`
  Inputs     []string           `json:"inputs"`
  Realpaths  map[string]*string `json:"realpaths"`
}

func (observed bridgeObservation) evaluation() configevaluations.Evaluation {
  return configevaluations.Evaluation{
    Complete: observed.Complete, Hashes: observed.Hashes, Inputs: observed.Inputs, Realpaths: observed.Realpaths,
  }
}

// bridgeAnswers keeps what one loader answered for the local documents of one
// project, so the next launch starts no process for documents that did not
// change (samchon/ttsc#2670). A nil value keeps nothing.
//
// An answer rests on the documents, on the modules of the loader and on the
// runtime. Its file is named by the first and the last, and holds the state of
// the modules, which find reads again. Two inputs cannot be named, so no answer
// that rests on them is kept: a document behind a URL, and code that NODE_OPTIONS
// loads before the modules are observed. An installed package is taken as it was
// installed: a file added to it that no resolution had looked for is not seen.
type bridgeAnswers struct {
  directory string
  // project starts the name of each file of this loader and project.
  project string
  // runtime is everything beside the documents that names a file.
  runtime string
  // executable is the file that was asked to run.
  executable os.FileInfo
  now        func() time.Time
  // current holds the verdict on each observation read so far. The answers of
  // one process share theirs.
  current map[string]bool
}

// openBridgeAnswers returns nil when nothing may be kept: the edge asks for
// none, NODE_OPTIONS can load code, or no installation holds the project.
func openBridgeAnswers(edge evidenceBridgeEdge, bridge evidenceBridge, root string) *bridgeAnswers {
  if edge.now == nil {
    return nil
  }
  settings, inert := nodeSettings(os.Environ(), runtime.GOOS)
  if !inert {
    return nil
  }
  node, err := edge.node()
  if err != nil {
    return nil
  }
  executable, err := os.Stat(node)
  if err != nil {
    return nil
  }
  directory := configloaderscratch.InstallationTemp(filepath.Join(root, "package.json"))
  if directory == "" {
    return nil
  }
  programs := append([]string{evidenceBridgeProgram, resolutioninputs.Recorder, node}, settings...)
  return &bridgeAnswers{
    directory:  filepath.Join(directory, bridgeAnswersDirectory),
    project:    shortDigest(fmt.Sprintf("%q", []string{bridge.loader, root})) + "-",
    runtime:    fmt.Sprintf("%q %d %d", programs, executable.Size(), executable.ModTime().UnixNano()),
    executable: executable,
    now:        edge.now,
    current:    map[string]bool{},
  }
}

func (answers *bridgeAnswers) file(documents string) string {
  return filepath.Join(answers.directory, answers.project+shortDigest(fmt.Sprintf("%s %q", answers.runtime, documents)))
}

func shortDigest(text string) string {
  sum := sha256.Sum256([]byte(text))
  return hex.EncodeToString(sum[:16])
}

// find decodes the answer kept for the documents into outcome, unless a module
// it was made with changed. A damaged file counts as none, and so does one of
// another version whose outcome has other fields. outcome holds nothing of use
// when the answer is false.
func (answers *bridgeAnswers) find(documents string, outcome any) bool {
  if answers == nil || documents == "" {
    return false
  }
  file := answers.file(documents)
  body, err := os.ReadFile(file)
  if err != nil {
    return false
  }
  var kept struct {
    Observed json.RawMessage `json:"observed"`
    Outcome  json.RawMessage `json:"outcome"`
  }
  if json.Unmarshal(body, &kept) != nil {
    return false
  }
  current, judged := answers.current[string(kept.Observed)]
  if !judged {
    var observed bridgeObservation
    current = json.Unmarshal(kept.Observed, &observed) == nil && observed.evaluation().Proven() && observed.evaluation().Current()
    answers.current[string(kept.Observed)] = current
  }
  if !current || json.Unmarshal(kept.Outcome, outcome) != nil {
    return false
  }
  // The decoder passes over a field it does not know and one that is missing, as
  // another version of this program leaves them. Only an outcome that reads back
  // to the kept bytes is whole.
  if whole, err := json.Marshal(outcome); err != nil || !bytes.Equal(whole, kept.Outcome) {
    return false
  }
  // The modification time of an answer is its last use.
  now := answers.now()
  _ = os.Chtimes(file, now, now)
  return true
}

// keep writes the outcomes of one process under the documents each was read
// from. A process that could not observe its modules, or that is not the
// executable that was started, as behind a version manager's shim, proves
// nothing for the next launch. A file that cannot be written only costs the next
// launch its process. standing names every document the project has, answered
// now or before.
func (answers *bridgeAnswers) keep(observed bridgeObservation, outcomes map[string]any, standing ...string) {
  if answers == nil || len(outcomes) == 0 || !observed.evaluation().Proven() {
    return
  }
  if ran, err := os.Stat(observed.Executable); err != nil || !os.SameFile(ran, answers.executable) {
    return
  }
  _ = os.Mkdir(answers.directory, 0o755)
  if entry, err := os.Lstat(answers.directory); err != nil || !entry.IsDir() {
    return
  }
  encodedObserved, err := json.Marshal(observed)
  if err != nil {
    return
  }
  type keptBridgeAnswer struct {
    Observed json.RawMessage `json:"observed"`
    Outcome  any             `json:"outcome"`
  }
  for documents, outcome := range outcomes {
    body, err := json.Marshal(keptBridgeAnswer{Observed: encodedObserved, Outcome: outcome})
    if err != nil {
      return
    }
    if file := answers.file(documents); atomicfile.Write(file, body) == nil {
      now := answers.now()
      _ = os.Chtimes(file, now, now)
    }
    standing = append(standing, documents)
  }
  answers.prune(standing)
}

// prune removes the answers no launch used for a month, the oldest of this loader
// and project beyond the limit, and the staging files of killed writers. An
// answer for a standing document counts toward no limit: a project of more
// documents than that would lose some of them at each launch.
func (answers *bridgeAnswers) prune(standing []string) {
  entries, err := os.ReadDir(answers.directory)
  if err != nil {
    return
  }
  now := answers.now()
  spared := map[string]bool{}
  for _, documents := range standing {
    spared[filepath.Base(answers.file(documents))] = true
  }
  own := []os.FileInfo{}
  for _, entry := range entries {
    info, err := entry.Info()
    if err != nil || !info.Mode().IsRegular() {
      continue
    }
    limit := bridgeAnswersAge
    if strings.HasPrefix(info.Name(), atomicfile.StagingPrefix) {
      limit = bridgeAnswersStagingAge
    }
    if now.Sub(info.ModTime()) >= limit {
      _ = os.Remove(filepath.Join(answers.directory, info.Name()))
    } else if strings.HasPrefix(info.Name(), answers.project) && !spared[info.Name()] {
      own = append(own, info)
    }
  }
  if len(own) <= bridgeAnswersLimit {
    return
  }
  slices.SortFunc(own, func(left, right os.FileInfo) int { return right.ModTime().Compare(left.ModTime()) })
  for _, info := range own[bridgeAnswersLimit:] {
    _ = os.Remove(filepath.Join(answers.directory, info.Name()))
  }
}

// inertNodeOptions load no code and select no module. One that ends in `=` takes
// its value there. The list is that of TrustedPreloadGraph.ts.
var inertNodeOptions = []string{
  "--disable-warning=",
  "--dns-result-order=",
  "--enable-source-maps",
  "--experimental-vm-modules",
  "--expose-gc",
  "--max-http-header-size=",
  "--max-old-space-size=",
  "--max-semi-space-size=",
  "--no-deprecation",
  "--no-warnings",
  "--openssl-legacy-provider",
  "--stack-trace-limit=",
  "--trace-deprecation",
  "--trace-uncaught",
  "--trace-warnings",
}

// nodeSettings lists the variables that select what a Node.js process loads and
// how it runs: its own, and the homes its global package folders lie in. inert
// is false when NODE_OPTIONS holds an option that can load code.
func nodeSettings(environment []string, goos string) (settings []string, inert bool) {
  inert = true
  for _, variable := range environment {
    name, value, _ := strings.Cut(variable, "=")
    if goos == "windows" {
      name = strings.ToUpper(name)
    }
    if !strings.HasPrefix(name, "NODE_") && name != "HOME" && name != "USERPROFILE" {
      continue
    }
    settings = append(settings, name+"="+value)
    if name != "NODE_OPTIONS" {
      continue
    }
    for _, option := range strings.Fields(value) {
      inert = inert && isInertNodeOption(option)
    }
  }
  slices.Sort(settings)
  return settings, inert
}

// isInertNodeOption matches Node.js's underscore/hyphen flag canonicalization
// and requires a non-empty value after `=` for value-bearing options, matching
// TrustedPreloadGraph.ts.
func isInertNodeOption(option string) bool {
  flag, value, hasValue := strings.Cut(option, "=")
  canonicalFlag := strings.ReplaceAll(flag, "_", "-")
  if hasValue {
    return value != "" && slices.Contains(inertNodeOptions, canonicalFlag+"=")
  }
  return slices.Contains(inertNodeOptions, canonicalFlag)
}
