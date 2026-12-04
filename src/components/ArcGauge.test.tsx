import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  GAUGE_COMPACT,
  GAUGE_EXPANDED,
  gaugeValueEndDeg,
} from "../lib/gaugeGeometry";
import { ArcGauge } from "./ArcGauge";

describe("ArcGauge", () => {
  it("renders null load as em dash without value arc strokes", () => {
    const view = renderToStaticMarkup(
      <ArcGauge loadPct={null} size={GAUGE_COMPACT} />,
    );
    expect(view).toContain("—");
    expect(view).not.toContain('stroke-width="10"');
    expect(view).not.toContain("%</span>");
  });

  it("renders Compact 34% with gen.py sweep endpoint", () => {
    const end = gaugeValueEndDeg(34, GAUGE_COMPACT);
    const view = renderToStaticMarkup(
      <ArcGauge loadPct={34} size={GAUGE_COMPACT} />,
    );
    expect(view).toContain(">34<span");
    expect(view).toContain("font-size:9px");
    expect(view).toContain(`stroke-width="${GAUGE_COMPACT.strokeWidth + 5}"`);
    expect(end).toBeCloseTo(226.8, 1);
  });

  it("uses Expanded size tokens", () => {
    const view = renderToStaticMarkup(
      <ArcGauge loadPct={58} size={GAUGE_EXPANDED} accent="var(--color-gpu)" />,
    );
    expect(view).toContain('width="84"');
    expect(view).toContain('stroke-width="6"');
    expect(view).toContain(">58<span");
    expect(view).toContain("font-size:12px");
  });
});
