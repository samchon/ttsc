// Command utility-host is the Go sidecar invoked by the JavaScript ttsc
// launcher to host linked transform plugins. It is not meant to be run by
// end users directly; the JavaScript launcher spawns it with a pre-resolved
// plugin manifest and a tsconfig path.
package main

import (
  "fmt"
  "io"
  "os"

  "github.com/samchon/ttsc/packages/ttsc/utility"
)

func main() {
  os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}

// run dispatches the first positional argument to the matching utility command.
// With no arguments it defaults to a build so the launcher can omit the verb.
// The project hosts report a refused start on the process's own stderr.
func run(args []string, in io.Reader, out, errOut io.Writer) int {
  if len(args) == 0 {
    return utility.RunBuildWithIO(nil, out, errOut)
  }
  switch args[0] {
  case "build":
    return utility.RunBuildWithIO(args[1:], out, errOut)
  case "check":
    return utility.RunCheckWithIO(args[1:], out, errOut)
  case "transform":
    return utility.RunTransformWithIO(args[1:], out, errOut)
  case "serve":
    return utility.RunServe(in, out, args[1:])
  case "check-serve":
    return utility.RunCheckServe(in, out, args[1:])
  case "build-serve":
    return utility.RunBuildServe(in, out, args[1:])
  case "transform-serve":
    return utility.RunTransformServe(in, out, errOut, args[1:])
  case "-h", "--help", "help":
    printHelp(out)
    return 0
  default:
    fmt.Fprintf(errOut, "ttsc utility: unknown command %q\n", args[0])
    fmt.Fprintln(errOut, `ttsc utility: run "help" to see supported commands`)
    return 2
  }
}

// printHelp writes the utility-host usage summary.
func printHelp(out io.Writer) {
  fmt.Fprintln(out, `ttsc utility host

Usage:
  utility-host build --tsconfig=tsconfig.json --plugins-json='[...]'
  utility-host check --tsconfig=tsconfig.json --plugins-json='[...]'
  utility-host transform --tsconfig=tsconfig.json --plugins-json='[...]'
  utility-host serve --tsconfig=tsconfig.json --plugins-json='[...]'
  utility-host check-serve --tsconfig=tsconfig.json --plugins-json='[...]'
  utility-host build-serve --tsconfig=tsconfig.json --plugins-json='[...]'
  utility-host transform-serve   (each stdin request carries its transform arguments)`)
}
