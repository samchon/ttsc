import assert from "node:assert/strict";
import { createRequire } from "node:module";

import { ConsoleViewer } from "../../../../packages/playground/src/react/ConsoleViewer";
import { DependencyProgressModal } from "../../../../packages/playground/src/react/DependencyProgressModal";
import { DiagnosticsPanel } from "../../../../packages/playground/src/react/DiagnosticsPanel";
import { ExamplePicker } from "../../../../packages/playground/src/react/ExamplePicker";
import { LintPane } from "../../../../packages/playground/src/react/LintPane";
import { OptionsPanel } from "../../../../packages/playground/src/react/OptionsPanel";
import { PlaygroundShell } from "../../../../packages/playground/src/react/PlaygroundShell";
import { ResultViewer } from "../../../../packages/playground/src/react/ResultViewer";
import { SourceEditor } from "../../../../packages/playground/src/react/SourceEditor";
import { ExamplePickerMenu } from "../../../../packages/playground/src/react/internal/ExamplePickerMenu";
import { PlaygroundBootErrorView } from "../../../../packages/playground/src/react/internal/PlaygroundBootErrorView";
import type { ICompilerService } from "../../../../packages/playground/src/structures/ICompilerService";
import type { IPlaygroundDependencyProgress } from "../../../../packages/playground/src/structures/IPlaygroundDependencyProgress";

/**
 * Verifies the panes of the playground show the values that they receive.
 *
 * The compiler, the installer and the linter prove their results apart from the
 * page. A pane that drops, miscounts or misplaces such a result shows the
 * reader something else.
 *
 * 1. Render the progress of an install at its start, in the middle and past its
 *    end, with more package names than the dialog lists, and without progress.
 * 2. Render the diagnostics of a compile and of a lint run, and none.
 * 3. Render options that are on, off and unset, and an empty list of examples.
 *
 * @evidence contracts/testing.md#behavioral-verification React renders each production component to markup, and its text, the width of the bar and the checked boxes are compared.
 * @evidence contracts/testing.md#independent-expectations The texts are written by hand from the authored values; the dialog documents eight names, and an empty bar stays visible at eight percent.
 * @evidence contracts/testing.md#distinguishing-cases One against several findings of each severity, a finding without a code, a count above its total, a total of zero and a site-defined toggle beside the default pair.
 * @evidence contracts/testing.md#execution-ownership React's server renderer runs the components in process. It runs no effect and no event, so focus, menus and expansion stay with a browser.
 */
export const test_playground_panes_show_the_values_they_receive = (): void => {
  const progress: IPlaygroundDependencyProgress = {
    phase: "download",
    packageName: "zod",
    version: "4.0.0",
    completed: 1,
    total: 4,
    message: "Downloading zod@4.0.0",
  };
  const modal = (
    over: Partial<IPlaygroundDependencyProgress>,
    packages: string[] = [],
  ): { text: string; width: string | undefined } => {
    const markup = render(DependencyProgressModal, {
      progress: { ...progress, ...over },
      packages,
    });
    return {
      text: textOf(markup),
      width: /style="width:([^"]*)"/.exec(markup)?.[1],
    };
  };
  assert.deepEqual(modal({}, Array.from("abcdefghij")), {
    text: "Dependencies|Installing npm packages|1/4|zod@4.0.0|Downloading zod@4.0.0|a|b|c|d|e|f|g|h|+2",
    width: "25%",
  });
  assert.deepEqual(
    modal({
      packageName: undefined,
      completed: 0,
      total: 0,
      message: "Queued",
    }),
    {
      text: "Dependencies|Installing npm packages|0/1|Queued",
      width: "8%",
    },
  );
  assert.equal(modal({ completed: 9 }).width, "100%");
  assert.equal(
    render(DependencyProgressModal, { progress: null, packages: ["a"] }),
    "",
  );

  const finding = (
    severity: "error" | "warning",
    code?: string,
  ): ICompilerService.IDiagnostic => ({
    line: 2,
    column: 3,
    length: 1,
    severity,
    message: `a ${severity}`,
    code,
  });
  const counts = (...found: ICompilerService.IDiagnostic[]): string =>
    textOf(render(DiagnosticsPanel, { diagnostics: found }));
  assert.equal(counts(), "●|0 errors · 0 warnings");
  assert.equal(
    counts(finding("error", "TS1"), finding("warning"), finding("warning")),
    "●|1 error · 2 warnings|▼ expand",
  );
  assert.equal(
    counts(finding("error"), finding("error"), finding("warning")),
    "●|2 errors · 1 warning|▼ expand",
  );
  assert.equal(
    textOf(
      render(DiagnosticsPanel, {
        diagnostics: [finding("error", "TS1"), finding("warning")],
        defaultExpanded: true,
      }),
    ),
    "●|1 error · 1 warning|▲ collapse|✗|2:3|TS1|a error|!|2:3|a warning",
  );
  assert.equal(
    textOf(
      render(LintPane, {
        diagnostics: [finding("error", "TS9001"), finding("warning", "TS2")],
      }),
    ),
    "error|TS9001|·|2:3|a error|warning|TS2|·|2:3|a warning",
  );
  assert.equal(
    textOf(render(LintPane, { diagnostics: [], emptyHint: "a hint" })),
    "✓|No lint diagnostics.|a hint",
  );

  const boxes = (props: object): boolean[] =>
    [
      ...render(OptionsPanel, {
        onChange: () => {},
        onClose: () => {},
        ...props,
      }).matchAll(/<input[^>]*>/g),
    ].map(([box]) => box.includes("checked"));
  assert.deepEqual(boxes({ options: { typia: true, lint: false } }), [
    true,
    false,
  ]);
  assert.deepEqual(
    boxes({
      options: { custom: true },
      toggles: [
        { key: "custom", label: "Custom", description: "A flag of the site." },
        { key: "unset", label: "Unset", description: "Another flag." },
      ],
    }),
    [true, false],
  );
  assert.equal(render(ExamplePicker, { examples: [], onPick: () => {} }), "");
  assert.ok(
    textOf(
      render(ExamplePicker, {
        examples: [
          {
            id: "basic",
            title: "Basic",
            description: "Simple check",
            group: "core",
            source: "export const a = 1;",
          },
        ],
        groupLabels: { core: "Core" },
        onPick: () => {},
      }),
    ).includes("Examples"),
  );
  assert.ok(
    render(SourceEditor, {
      value: "const x = 1;",
      onChange: () => {},
      extraLibs: { "file:///node_modules/a/index.d.ts": "export {};" },
    }).includes("Loading"),
  );
  assert.ok(
    render(SourceEditor, {
      value: "const y = 2;",
      onChange: () => {},
    }).includes("Loading"),
  );
  assert.ok(
    textOf(
      render(ResultViewer, { language: "typescript", value: "export {};" }),
    ).includes("Copy"),
  );
  assert.ok(
    textOf(
      render(ResultViewer, { language: "javascript", value: "export {};" }),
    ).includes("Copy"),
  );
  assert.ok(
    textOf(render(ResultViewer, { language: "json", value: "{}" })).includes(
      "Copy",
    ),
  );
  assert.equal(
    textOf(
      render(ResultViewer, { language: "javascript", value: "" }),
    ).includes("Copy"),
    false,
  );
  const shellMarkup = render(PlaygroundShell, {
    workerUrl: "/worker.js",
    defaultScript: "export const a = 1;\nexport const b = 2;",
    brand: createElement("span", { key: "b" }, "ttsc"),
    examples: [
      {
        id: "hello",
        title: "Hello",
        description: "Greeting",
        group: "intro",
        source: "export const hi = 1;",
      },
    ],
    exampleGroupLabels: { intro: "Intro" },
    executeBundle: () => {},
  });
  const shellText = textOf(shellMarkup);
  assert.ok(shellText.includes("Playground"));
  assert.ok(shellText.includes("Compiled JS"));
  assert.ok(shellText.includes("Lint"));
  assert.ok(shellText.includes("src/playground.ts"));
  assert.ok(shellText.includes("2 lines"));
  assert.ok(shellText.includes("dist/playground.js"));
  assert.ok(shellText.includes("Execute"));
  const bootErrorText = textOf(
    render(PlaygroundBootErrorView, {
      error: new Error("wasm missing"),
      onRetry: () => {},
    }),
  );
  assert.ok(bootErrorText.includes("Playground failed to boot."));
  assert.ok(bootErrorText.includes("wasm missing"));
  assert.ok(bootErrorText.includes("Retry"));
  const menuText = textOf(
    render(ExamplePickerMenu, {
      groups: [
        {
          key: "intro",
          label: "Intro",
          items: [
            {
              id: "hello",
              title: "Hello",
              description: "Greeting",
              group: "intro",
              source: "export const hi = 1;",
            },
          ],
        },
      ],
      onSelect: () => {},
    }),
  );
  assert.equal(menuText, "Intro|Hello|Greeting");
  assert.equal(
    textOf(render(ConsoleViewer, { messages: [], empty: "empty console" })),
    "empty console",
  );
  assert.equal(
    textOf(
      render(ConsoleViewer, {
        messages: [
          { type: "log", value: ["ok", 42] },
          { type: "info", value: [true] },
          { type: "warn", value: ["careful"] },
          { type: "error", value: [new Error("boom")] },
          { type: "debug", value: [null] },
          { type: "dir", value: [{ a: 1 }] },
          { type: "table", value: [[1]] },
        ],
      }),
    ),
    "log|&quot;ok&quot;| |42|info|true|warn|&quot;careful&quot;|error|Error: boom|debug|null|dir|{ |a|: |1| }|table|[|1|]",
  );
};

/** React as the playground resolves it; this package does not depend on it. */
const react = createRequire(
  new URL("../../../../packages/playground/package.json", import.meta.url),
);
const { createElement } = react("react") as {
  createElement(
    component: unknown,
    props: object,
    ...children: unknown[]
  ): unknown;
};
const { renderToStaticMarkup } = react("react-dom/server") as {
  renderToStaticMarkup(element: unknown): string;
};

const render = <Props extends object>(
  component: (props: Props) => unknown,
  props: Props | object,
): string => renderToStaticMarkup(createElement(component, props));

/** The text of a markup, with a bar where an element separates it. */
const textOf = (markup: string): string =>
  markup
    .split(/<[^>]*>/)
    .filter((text) => text !== "")
    .join("|");
