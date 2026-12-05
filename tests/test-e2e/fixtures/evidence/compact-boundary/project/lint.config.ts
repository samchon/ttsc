import { evidence, type ITtscEvidenceGraphConfig } from "@ttsc/evidence";
import type { ITtscLintConfig } from "@ttsc/lint";

const graph: ITtscEvidenceGraphConfig = {
  claims: [
    {
      type: "typescript",
      files: ["src/implementation.ts"],
      symbol: "type",
      reference: {
        type: "markdown",
        files: ["docs/spec.md"],
        symbol: "h2",
      },
    },
    {
      type: "typescript",
      files: ["src/review.ts"],
      symbol: "type",
      severity: "warning",
      reference: {
        type: "markdown",
        files: ["docs/review.md"],
        symbol: "h2",
        severity: undefined,
      },
    },
    {
      type: "typescript",
      files: ["src/local.ts"],
      symbol: "type",
      reference: { type: "swagger", file: "../api/openapi.json" },
    },
    {
      type: "typescript",
      files: ["src/outside.ts"],
      symbol: "type",
      reference: {
        type: "markdown",
        root: "../api",
        files: ["docs/**/*.md"],
        symbol: "h2",
      },
    },
    {
      type: "typescript",
      files: ["src/remote.ts"],
      symbol: "type",
      reference: { type: "swagger", file: __REMOTE_SWAGGER_URL__ },
    },
  ],
};

export default {
  plugins: { evidence },
  rules: { "evidence/graph": ["error", graph] },
} satisfies ITtscLintConfig;
