import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Panel } from "./Panel";

describe("Panel", () => {
  it("applies panel background opacity via CSS var on the bg layer only", () => {
    const view = renderToStaticMarkup(
      <Panel padding={14} style={{ ["--panel-bg-alpha" as string]: 0.5 }}>
        <span data-testid="content">data</span>
      </Panel>,
    );
    expect(view).toContain("--panel-bg-alpha");
    expect(view).toContain("var(--color-mica-inactive)");
    expect(view).toContain("repeating-linear-gradient");
    expect(view).toContain(">data<");
    expect(view).not.toContain("opacity:0.5");
  });
});
