import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PillPart } from "./PillPart";

describe("PillPart", () => {
  it("renders compact sample CPU with gen.py bar width", () => {
    const view = renderToStaticMarkup(
      <PillPart
        label="CPU"
        accentVar="--color-cpu"
        tempC={52}
        loadPct={34}
        units="C"
      />,
    );
    expect(view).toContain("52°");
    expect(view).toContain("width:10px");
    expect(view).toContain("var(--color-cpu)");
    expect(view).toContain("var(--color-text)");
  });

  it("null temp shows em dash without degree", () => {
    const view = renderToStaticMarkup(
      <PillPart
        label="GPU"
        accentVar="--color-gpu"
        tempC={null}
        loadPct={null}
        units="C"
      />,
    );
    expect(view).toContain("—");
    expect(view).not.toMatch(/—°/);
    expect(view).not.toContain('data-testid="pill-load-fill"');
  });

  it("uses ° suffix without C/F unit text in Fahrenheit mode", () => {
    const view = renderToStaticMarkup(
      <PillPart
        label="CPU"
        accentVar="--color-cpu"
        tempC={52}
        loadPct={34}
        units="F"
      />,
    );
    expect(view).toContain("126°");
    expect(view).not.toContain("°F");
    expect(view).not.toContain("°C");
  });

  it("uses load for bar width, not temperature", () => {
    const view = renderToStaticMarkup(
      <PillPart
        label="GPU"
        accentVar="--color-gpu"
        tempC={90}
        loadPct={58}
        units="C"
      />,
    );
    expect(view).toContain("width:17px");
  });
});
