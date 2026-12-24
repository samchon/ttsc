// Command utility-host is the Go sidecar invoked by the JavaScript ttsc
// launcher to host linked transform plugins. It is not meant to be run by
// end users directly; the JavaScript launcher spawns it with a pre-resolved
// plugin manifest and a tsconfig path.
package main

import (
  "fmt"
  "os"

  "github.com/samchon/ttsc/packages/ttsc/utility"
)

func main() {
  os.Exit(run(os.Args[1:]))
}

// run dispatches the first positional argument to the matching utility command.
// With no arguments it defaults to RunBuild so the launcher can omit the verb.
func run(args []string) int {
  if len(args) == 0 {
    return utility.RunBuild(nil)
  }
  switch args[0] {
  case "build":
    return utility.RunBuild(args[1:])
  case "check":
    return utility.RunCheck(args[1:])
  case "transform":
    return utility.RunTransform(args[1:])
  case "serve":
    return utility.RunServe(os.Stdin, os.Stdout, args[1:])
  case "check-serve":
    return utility.RunCheckServe(os.Stdin, os.Stdout, args[1:])
  case "build-serve":
    return utility.RunBuildServe(os.Stdin, os.Stdout, args[1:])
  case "transform-serve":
    return utility.RunTransformServe(os.Stdin, os.Stdout, os.Stderr, args[1:])
  case "-h", "--help", "help":
    printHelp()
    return 0
  default:
    fmt.Fprintf(os.Stderr, "ttsc utility: unknown command %q\n", args[0])
    fmt.Fprintln(os.Stderr, `ttsc utility: run "help" to see supported commands`)
    return 2
  }
}

// printHelp writes the utility-host usage summary to stdout.
func printHelp() {
  fmt.Fprintln(os.Stdout, `ttsc utility host

Usage:
  utility-host build --tsconfig=tsconfig.json --plugins-json='[...]'
  utility-host check --tsconfig=tsconfig.json --plugins-json='[...]'
  utility-host transform --tsconfig=tsconfig.json --plugins-json='[...]'
  utility-host serve --tsconfig=tsconfig.json --plugins-json='[...]'
  utility-host check-serve --tsconfig=tsconfig.json --plugins-json='[...]'
  utility-host build-serve --tsconfig=tsconfig.json --plugins-json='[...]'
  utility-host transform-serve   (each stdin request carries its transform arguments)`)
}
