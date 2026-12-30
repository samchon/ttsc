// Command link stands between `go test` and its tools. It gives the linker the
// packages of the standard library that config/go-unit-guard.mjs compiled with
// the guard, in place of the plain ones. Every other tool runs unchanged.
package main

import (
  "errors"
  "fmt"
  "os"
  "os/exec"
  "path/filepath"
  "strings"
)

func main() {
  code, err := run(os.Args[1:])
  if err != nil {
    fmt.Fprintln(os.Stderr, err)
    code = 1
  }
  os.Exit(code)
}

// run starts the tool that follows the guarded packages in the arguments and
// returns its exit code.
func run(arguments []string) (int, error) {
  if len(arguments) == 0 {
    return 0, errors.New("link requires guarded importcfg and tool arguments")
  }
  if file, found := strings.CutPrefix(arguments[0], "@"); found {
    var err error
    if arguments, err = unpack(file); err != nil {
      return 0, err
    }
    defer os.Remove(file + rest)
  }
  if len(arguments) < 2 {
    return 0, errors.New("link requires guarded importcfg and tool arguments")
  }
  // The guarded packages, as the lines of an import configuration.
  guarded, tool, arguments := arguments[0], arguments[1], arguments[2:]
  if strings.TrimSuffix(filepath.Base(tool), ".exe") == "link" {
    for index, argument := range arguments {
      if argument == "-importcfg" {
        if index+1 >= len(arguments) {
          return 0, errors.New("-importcfg requires a path argument")
        }
        file, err := substitute(guarded, arguments[index+1])
        if err != nil {
          return 0, err
        }
        arguments[index+1] = file
      } else if strings.HasPrefix(argument, "@") {
        return 0, errors.New("the linker got its arguments in a file, so it would link plain packages")
      }
    }
  }
  command := exec.Command(tool, arguments...)
  command.Stdin, command.Stdout, command.Stderr = os.Stdin, os.Stdout, os.Stderr
  err := command.Run()
  if exit, failed := errors.AsType[*exec.ExitError](err); failed {
    return exit.ExitCode(), nil
  }
  return 0, err
}

// unpack reads the file in which Go hands over arguments that are too long for
// the system, one on each line. The first two belong to this program. The others
// go to the tool in a file again, beside the first one.
func unpack(file string) ([]string, error) {
  text, err := os.ReadFile(file)
  if err != nil {
    return nil, err
  }
  lines := strings.SplitN(string(text), "\n", 3)
  if len(lines) != 3 {
    return nil, fmt.Errorf("%s holds no tool and arguments", file)
  }
  // Go quotes an argument with a special character and escapes some in it.
  plain := strings.NewReplacer(`\\`, `\`, `\"`, `"`, `\$`, `$`, "\\`", "`")
  for index, line := range lines[:2] {
    line = strings.TrimSuffix(line, "\r")
    if len(line) >= 2 && strings.HasPrefix(line, `"`) && strings.HasSuffix(line, `"`) {
      line = plain.Replace(line[1 : len(line)-1])
    }
    lines[index] = line
  }
  return []string{lines[0], lines[1], "@" + file + rest}, os.WriteFile(file+rest, []byte(lines[2]), 0o600)
}

// rest ends the name of the file with the arguments of the tool.
const rest = ".rest"

// substitute writes the linker's import configuration again beside the first
// one, in the folder that Go removes with the build.
func substitute(guarded, configuration string) (string, error) {
  replacements, err := os.ReadFile(guarded)
  if err != nil {
    return "", err
  }
  text, err := os.ReadFile(configuration)
  if err != nil {
    return "", err
  }
  output := strings.Builder{}
  output.Write(replacements)
  if len(replacements) > 0 && replacements[len(replacements)-1] != '\n' {
    output.WriteByte('\n')
  }
  replaced := map[string]bool{}
  for line := range strings.Lines(string(replacements)) {
    name, _, _ := strings.Cut(line, "=")
    replaced[name] = true
  }
  for line := range strings.Lines(string(text)) {
    if name, _, _ := strings.Cut(line, "="); !replaced[name] {
      output.WriteString(line)
    }
  }
  target := configuration + ".guarded"
  return target, os.WriteFile(target, []byte(output.String()), 0o600)
}
