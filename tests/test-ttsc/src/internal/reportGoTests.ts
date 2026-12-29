import { TestProject } from "@ttsc/testing";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Pass authored event lines through the report of `config/test-go.mjs`, one
 * stream per run of Go, with `TestPlanned` and `TestSilent` skipped on Linux by
 * plan.
 *
 * @returns The failures of the report and the whole text of its console.
 */
export async function reportGoTests(
  platform: NodeJS.Platform,
  streams: (object | string)[][],
): Promise<{ failures: string[]; printed: string }> {
  const { createGoTestReport } = (await import(
    pathToFileURL(
      path.join(TestProject.WORKSPACE_ROOT, "config/go-test-report.mjs"),
    ).href
  )) as {
    createGoTestReport: (options: {
      platform: NodeJS.Platform;
      print: (text: string) => void;
      skips: Record<string, readonly NodeJS.Platform[]>;
    }) => {
      finish: () => string[];
      open: () => { end: () => void; line: (line: string) => void };
    };
  };
  let printed = "";
  const { finish, open } = createGoTestReport({
    platform,
    print: (text) => void (printed += text),
    skips: { TestPlanned: ["linux"], TestSilent: ["linux"] },
  });
  for (const events of streams) {
    const stream = open();
    for (const event of events)
      stream.line(typeof event === "string" ? event : JSON.stringify(event));
    stream.end();
  }
  return { failures: finish(), printed };
}
export namespace reportGoTests {
  /** The events of one test: its output, then how it ended. */
  export const ended = (
    Test: string,
    Action: "fail" | "pass" | "skip",
    said: string[] = [],
    Package = "one",
  ): object[] => [
    { Action: "run", Package, Test },
    ...[
      `=== RUN   ${Test}\n`,
      ...said,
      `--- ${Action.toUpperCase()}: ${Test}\n`,
    ].map((Output) => ({ Action: "output", Output, Package, Test })),
    { Action, Elapsed: 0.5, Package, Test },
  ];
}
