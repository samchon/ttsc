package main

import (
  "bufio"
  "bytes"
  "context"
  "encoding/base64"
  "encoding/hex"
  "encoding/json"
  "errors"
  "flag"
  "fmt"
  "io"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

type request struct {
  ID       int64
  Command  string
  ActionID []byte
  OutputID []byte
  BodySize int64
}

type response struct {
  ID            int64
  Err           string   `json:",omitempty"`
  KnownCommands []string `json:",omitempty"`
  Miss          bool     `json:",omitempty"`
  OutputID      []byte   `json:",omitempty"`
  Size          int64    `json:",omitempty"`
  DiskPath      string   `json:",omitempty"`
}

func main() {
  if err := run(os.Args[1:], os.Stdin, os.Stdout); err != nil {
    fmt.Fprintln(os.Stderr, "ttsc cache helper:", err)
    os.Exit(1)
  }
}

// operation is one use of the command: the flag that selects it, the flags it
// needs and those it takes besides. A list that says anything else is refused
// with usage, so no flag of another operation is dropped in silence.
type operation struct {
  selector string
  required []string
  optional []string
  usage    string
}

// operations are asked in this order. The last one serves a Go build and has no
// flag that selects it.
var operations = []operation{
  {
    selector: "merge", required: []string{"plan"},
    usage: "supply only -merge and -plan for release union",
  },
  {
    selector: "verify", required: []string{"manifest", "manifest-sha256"},
    usage: "supply only -verify and trusted manifest arguments",
  },
  {
    selector: "seal",
    required: []string{"root", "go", "actiongraph", "packages", "release", "source-commit", "pack-url-base", "pack-name", "out"},
    usage:    "incomplete or conflicting publisher seal arguments",
  },
  {
    selector: "tuple", required: []string{"go"},
    usage: "supply only -tuple and -go for tuple inspection",
  },
  {
    selector: "prepare", required: []string{"root", "manifest", "manifest-sha256", "packs"},
    usage: "supply -root, both publisher manifest arguments and -packs for a preparation",
  },
  {
    required: []string{"root"}, optional: []string{"manifest", "manifest-sha256", "receipt-name"},
    usage: "supply -root and either both publisher manifest arguments or neither",
  },
}

// selectOperation returns the operation that parsed flags ask for. A flag with
// its default value counts as absent.
func selectOperation(flags *flag.FlagSet) (operation, error) {
  given := map[string]bool{}
  flags.Visit(func(entry *flag.Flag) {
    if entry.Value.String() != entry.DefValue {
      given[entry.Name] = true
    }
  })
  index := slices.IndexFunc(operations, func(entry operation) bool {
    return entry.selector == "" || given[entry.selector]
  })
  selected := operations[index]
  for _, name := range slices.Sorted(maps.Keys(given)) {
    if name != selected.selector && !slices.Contains(selected.required, name) && !slices.Contains(selected.optional, name) {
      return selected, fmt.Errorf("%s: -%s belongs to another operation", selected.usage, name)
    }
  }
  for _, name := range selected.required {
    if !given[name] {
      return selected, fmt.Errorf("%s: -%s is missing", selected.usage, name)
    }
  }
  if given["manifest"] != given["manifest-sha256"] {
    return selected, fmt.Errorf("%s: one of them is missing", selected.usage)
  }
  if flags.NArg() != 0 {
    return selected, fmt.Errorf("%s: %q is no flag", selected.usage, flags.Arg(0))
  }
  return selected, nil
}

// run performs the one operation the arguments select. An unknown flag prints
// the usage and ends the process with status 2.
func run(arguments []string, input io.Reader, output io.Writer) error {
  flags := flag.NewFlagSet("ttsc-cache", flag.ExitOnError)
  rootPath := flags.String("root", "", "owned artifact cache root")
  manifestPath := flags.String("manifest", "", "authenticated publisher manifest")
  manifestDigest := flags.String("manifest-sha256", "", "trusted release metadata digest")
  flags.Bool("prepare", false, "download and verify selected packs before a Go build")
  packNames := flags.String("packs", "", "comma-separated selected pack names")
  flags.Bool("tuple", false, "report the effective stock-Go artifact tuple")
  goBinary := flags.String("go", "", "regular Go executable used by the source builder")
  flags.Bool("seal", false, "seal recorded publisher actions into an immutable pack")
  flags.Bool("merge", false, "merge independently sealed publisher packs")
  plan := flags.String("plan", "", "absolute JSON release merge plan")
  flags.Bool("verify", false, "validate a trusted release manifest without using a cache")
  actionGraph := flags.String("actiongraph", "", "Go -debug-actiongraph JSON from the recording build")
  packageReceipts := flags.String("packages", "", "Go list -deps -json -compiled receipts from the same workspace")
  release := flags.String("release", "", "ttsc release version")
  sourceCommit := flags.String("source-commit", "", "full source commit")
  packURLBase := flags.String("pack-url-base", "", "immutable pack URL directory")
  packName := flags.String("pack-name", "", "safe transport pack name")
  outputDir := flags.String("out", "", "publisher output directory")
  receiptName := flags.String("receipt-name", "", "optional local per-build usage receipt ID")
  flags.Parse(arguments)
  selected, err := selectOperation(flags)
  if err != nil {
    return err
  }
  switch selected.selector {
  case "merge":
    return MergeRecordedPacks(*plan)
  case "verify":
    _, err := loadTrustedManifest(*manifestPath, *manifestDigest)
    return err
  case "seal":
    return SealRecordedActions(sealOptions{root: *rootPath, goBinary: *goBinary, actionGraph: *actionGraph, packages: *packageReceipts, release: *release, sourceCommit: *sourceCommit, packURLBase: *packURLBase, packName: *packName, outputDir: *outputDir})
  case "tuple":
    value, err := readGoTuple(*goBinary)
    if err != nil {
      return err
    }
    return json.NewEncoder(output).Encode(value)
  }
  if *receiptName != "" && !validReceiptName(*receiptName) {
    return fmt.Errorf("-receipt-name takes 32 lowercase hexadecimal digits, not %q", *receiptName)
  }
  var manifest *packageartifacts.Manifest
  if *manifestPath != "" {
    decoded, err := loadTrustedManifest(*manifestPath, *manifestDigest)
    if err != nil {
      return err
    }
    manifest = &decoded
  }
  store, err := openArtifactStore(*rootPath, manifest)
  if err != nil {
    return err
  }
  defer store.close()
  store.receiptName = *receiptName
  if selected.selector == "prepare" {
    receipt, err := preparePacks(context.Background(), store, *manifest, strings.Split(*packNames, ","))
    if err != nil {
      return err
    }
    return json.NewEncoder(output).Encode(receipt)
  }
  return serve(input, output, store)
}

func loadTrustedManifest(location, digest string) (packageartifacts.Manifest, error) {
  raw, err := readBoundedFile(location, packageartifacts.MaxManifestBytes)
  if err != nil {
    return packageartifacts.Manifest{}, err
  }
  return packageartifacts.ParseTrustedManifest(raw, digest)
}

func serve(source io.Reader, destination io.Writer, store *artifactStore) error {
  usage := usageReceipt{
    BaseActionIDs: []string{}, OverlayActionIDs: []string{},
    MissActionIDs: []string{}, PutActionIDs: []string{},
  }
  input := bufio.NewReaderSize(source, 64<<10)
  output := bufio.NewWriter(destination)
  if err := writeResponse(output, response{KnownCommands: []string{"get", "put", "close"}}); err != nil {
    return err
  }
  for {
    line, err := input.ReadSlice('\n')
    if err != nil {
      return fmt.Errorf("reading Go cache request: %w", err)
    }
    if len(bytes.TrimSpace(line)) == 0 {
      continue
    }
    decoder := json.NewDecoder(bytes.NewReader(line))
    decoder.DisallowUnknownFields()
    var current request
    if err := decoder.Decode(&current); err != nil {
      return fmt.Errorf("decoding Go cache request: %w", err)
    }
    if len(bytes.Trim(line[decoder.InputOffset():], " \t\r\n")) != 0 {
      return errors.New("decoding Go cache request: trailing data")
    }
    answer := response{ID: current.ID}
    switch current.Command {
    case "get":
      if len(current.ActionID) != 32 {
        answer.Err = "invalid full Go ActionID"
        break
      }
      actionID := hex.EncodeToString(current.ActionID)
      value, location, found, err := store.get(actionID)
      if err != nil {
        answer.Err = err.Error()
        break
      }
      usage.Gets++
      if !found {
        answer.Miss = true
        usage.Misses++
        usage.record(&usage.MissActionIDs, actionID)
      } else {
        if strings.HasPrefix(location, filepath.Join(store.path, "base")+string(os.PathSeparator)) {
          usage.BaseHits++
          usage.record(&usage.BaseActionIDs, actionID)
        } else {
          usage.OverlayHits++
          usage.record(&usage.OverlayActionIDs, actionID)
        }
        answer.OutputID, _ = hex.DecodeString(value.OutputID)
        answer.Size = value.Size
        answer.DiskPath = location
      }
    case "put":
      if len(current.ActionID) != 32 || len(current.OutputID) != 32 || current.BodySize < 0 || current.BodySize > maxOverlayBodyBytes {
        return errors.New("invalid full Go cache put identity or body size")
      }
      // Go 1.26 and 1.27 write an extra newline after the encoded request.
      separator, err := input.ReadByte()
      if err != nil || separator != '\n' {
        return errors.New("missing Go cache request separator")
      }
      var body io.Reader = bytes.NewReader(nil)
      var frame *putFrame
      if current.BodySize > 0 {
        quote, err := input.ReadByte()
        if err != nil || quote != '"' {
          return errors.New("missing Go cache body framing")
        }
        encodedLength := ((current.BodySize + 2) / 3) * 4
        frame = &putFrame{
          input:     input,
          decoded:   base64.NewDecoder(base64.StdEncoding.Strict(), io.LimitReader(input, encodedLength)),
          remaining: current.BodySize,
        }
        body = frame
      }
      actionID := hex.EncodeToString(current.ActionID)
      location, putErr := store.put(actionID, hex.EncodeToString(current.OutputID), current.BodySize, body)
      if frame != nil && !frame.complete {
        return fmt.Errorf("reading Go cache body: %w", putErr)
      }
      if putErr != nil {
        answer.Err = putErr.Error()
      } else {
        answer.DiskPath = location
        usage.Puts++
        usage.PutBytes += current.BodySize
        usage.record(&usage.PutActionIDs, actionID)
      }
    case "close":
      if store.receiptName != "" {
        if accounting, err := accountArtifactStore(store); err == nil {
          usage.Storage = &accounting
        } else {
          fmt.Fprintln(os.Stderr, "ttsc cache helper: storage accounting unavailable:", err)
        }
        if err := writeUsageReceipt(store, usage); err != nil {
          fmt.Fprintln(os.Stderr, "ttsc cache helper: usage receipt unavailable:", err)
        }
      }
      if err := writeResponse(output, answer); err != nil {
        return err
      }
      return nil
    default:
      answer.Err = "unsupported Go cache command"
    }
    if err := writeResponse(output, answer); err != nil {
      return err
    }
  }
}

// putFrame ends only after the declared bytes, closing quote and newline.
// The store must reach that end before it can publish an action. A digest
// error after a complete frame leaves the next request readable.
type putFrame struct {
  input     *bufio.Reader
  decoded   io.Reader
  remaining int64
  complete  bool
}

func (frame *putFrame) Read(buffer []byte) (int, error) {
  if frame.complete {
    return 0, io.EOF
  }
  n, err := frame.decoded.Read(buffer)
  frame.remaining -= int64(n)
  if frame.remaining < 0 {
    return n, errors.New("Go cache body exceeds declared size")
  }
  if err != io.EOF {
    return n, err
  }
  if frame.remaining != 0 {
    return n, io.ErrUnexpectedEOF
  }
  end, err := frame.input.ReadByte()
  if err != nil || end != '"' {
    return n, errors.New("truncated Go cache body framing")
  }
  end, err = frame.input.ReadByte()
  if err != nil || end != '\n' {
    return n, errors.New("invalid Go cache body terminator")
  }
  frame.complete = true
  return n, io.EOF
}

func writeResponse(output *bufio.Writer, value response) error {
  if err := json.NewEncoder(output).Encode(value); err != nil {
    return err
  }
  return output.Flush()
}
