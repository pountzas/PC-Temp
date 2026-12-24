import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    ".github",
    "workflows",
    "ci.yml",
  ),
  "utf8",
);

describe("ci.yml triggers", () => {
  it("runs on pull requests into dev and main", () => {
    expect(workflow).toMatch(/pull_request:\s*\n\s*branches:\s*\[dev, main\]/);
  });

  it("runs on pushes to dev so a bad combination of PRs turns dev red", () => {
    const push = /^ {2}push:\r?\n((?: {4}.*\r?\n?)+)/m.exec(workflow);
    expect(push?.[1]).toMatch(/branches:\s*\[dev\]/);
  });

  it("runs workflow contract tests on windows-latest", () => {
    expect(workflow).toMatch(/name: Workflow contract tests/);
    expect(workflow).toMatch(
      /node --test \.github\/workflows\/review-gate\.yml\.test\.mjs/,
    );
    expect(workflow).toMatch(
      /node --test \.github\/workflows\/reviewer-verdict-forwarder\.yml\.test\.mjs/,
    );
  });
});
