import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TempBar } from "./TempBar";

describe("TempBar", () => {
  it("null renders track only", () => {
    const view = renderToStaticMarkup(
      <TempBar width={100} tempC={null} level="normal" />,
    );
    expect(view).not.toContain('data-testid="temp-bar-fill"');
  });

  it("clamps fill to 0..100 °C", () => {
    expect(
      renderToStaticMarkup(<TempBar width={100} tempC={120} level="hot" />),
    ).toContain("width:100px");
    expect(
      renderToStaticMarkup(<TempBar width={100} tempC={-5} level="normal" />),
    ).toContain("width:0");
  });

  it("uses level fill + glow colour", () => {
    const view = renderToStaticMarkup(
      <TempBar width={100} tempC={88} level="warn" />,
    );
    expect(view).toContain("background:var(--color-warm)");
    expect(view).toContain("0 0 8px var(--color-warm)");
  });
});
