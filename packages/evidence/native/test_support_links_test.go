package evidence

import (
  "errors"
  "io/fs"
  "os"
  "path/filepath"
  "strings"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// linkKernel is what a platform decides about directory links, so one machine
// judges the answers of all of them.
type linkKernel struct {
  name string
  // follows is how many links one lookup passes before the kernel refuses it.
  follows int
  // junctions marks links that Go reports as irregular. EvalSymlinks returns
  // one unchanged and refuses a path that continues below it.
  junctions bool
}

// linkKernels holds MAXSYMLINKS of Linux and Darwin, and the reparse limit of
// Windows.
var linkKernels = []linkKernel{{"Linux", 40, false}, {"macOS", 32, false}, {"Windows", 63, true}}

var errTooManyLinks = errors.New("too many levels of symbolic links")

// linkedInputs is a memoryInputs tree with links between its directories. A
// lookup answers for them; a listing of their parent does not show them.
type linkedInputs struct {
  memoryInputs
  links  map[string]string
  kernel linkKernel
}

// memoryLink is the entry of a link itself.
type memoryLink struct {
  *memoryEntry
  mode fs.FileMode
}

func (link memoryLink) Mode() fs.FileMode { return link.mode }

// chain puts count links in a row in front of target and returns them in the
// order they were made, so the last one passes all of them.
func (inputs linkedInputs) chain(workspace string, target string, count int) []string {
  made := make([]string, 0, count)
  for index := range count {
    link := filepath.Join(workspace, "hop"+decimal(index))
    inputs.links[link] = target
    made = append(made, link)
    target = link
  }
  return made
}

// locate returns the path without links that name leads to. The last component
// stays a link unless follow is set.
func (inputs linkedInputs) locate(operation string, name string, follow bool, limit int) (string, error) {
  segments := func(absolute string) []string {
    return strings.Split(filepath.ToSlash(absolute[len(filepath.VolumeName(absolute)):]), "/")
  }
  name = filepath.Clean(name)
  root := filepath.VolumeName(name) + string(filepath.Separator)
  current, rest, followed := root, segments(name), 0
  for len(rest) > 0 {
    current, rest = filepath.Join(current, rest[0]), rest[1:]
    target, linked := inputs.links[current]
    if !linked || len(rest) == 0 && !follow {
      continue
    }
    if followed++; followed > limit {
      return "", &fs.PathError{Op: operation, Path: name, Err: errTooManyLinks}
    }
    current, rest = root, append(segments(target), rest...)
  }
  return current, nil
}

func (inputs linkedInputs) ReadFile(name string) ([]byte, error) {
  found, err := inputs.locate("open", name, true, inputs.kernel.follows)
  if err != nil {
    return nil, err
  }
  return inputs.memoryInputs.ReadFile(found)
}

func (inputs linkedInputs) ReadDir(name string) ([]os.DirEntry, error) {
  found, err := inputs.locate("open", name, true, inputs.kernel.follows)
  if err != nil {
    return nil, err
  }
  return inputs.memoryInputs.ReadDir(found)
}

func (inputs linkedInputs) Stat(name string) (os.FileInfo, error) {
  found, err := inputs.locate("stat", name, true, inputs.kernel.follows)
  if err != nil {
    return nil, err
  }
  return inputs.memoryInputs.Stat(found)
}

func (inputs linkedInputs) Lstat(name string) (os.FileInfo, error) {
  found, err := inputs.locate("lstat", name, false, inputs.kernel.follows)
  if err != nil {
    return nil, err
  }
  if _, linked := inputs.links[found]; linked {
    mode := fs.ModeSymlink
    if inputs.kernel.junctions {
      mode = fs.ModeIrregular
    }
    return memoryLink{&memoryEntry{name: filepath.Base(found)}, mode}, nil
  }
  return inputs.memoryInputs.Lstat(found)
}

func (inputs linkedInputs) Readlink(name string) (string, error) {
  found, err := inputs.locate("readlink", name, false, inputs.kernel.follows)
  if err != nil {
    return "", err
  }
  if target, linked := inputs.links[found]; linked {
    return target, nil
  }
  return inputs.memoryInputs.Readlink(found)
}

// EvalSymlinks follows links itself instead of asking the kernel, and stops
// after 255 of them, as Go does.
func (inputs linkedInputs) EvalSymlinks(name string) (string, error) {
  if !inputs.kernel.junctions {
    found, err := inputs.locate("lstat", name, true, 255)
    if err != nil {
      return "", err
    }
    return inputs.memoryInputs.EvalSymlinks(found)
  }
  name = filepath.Clean(name)
  for link := range inputs.links {
    if name == link {
      return name, nil
    }
    if strings.HasPrefix(name, link+string(filepath.Separator)) {
      return "", &fs.PathError{Op: "lstat", Path: name, Err: errors.New("not a directory")}
    }
  }
  return inputs.memoryInputs.EvalSymlinks(name)
}

func (inputs linkedInputs) WalkDir(name string, visit fs.WalkDirFunc) error {
  return rule.WalkProjectInputs(inputs, name, visit)
}
