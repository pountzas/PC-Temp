import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FIXTURES } from "../../ipc/mock/fixtures";
import { CompactColumn } from "./CompactColumn";

describe("CompactColumn", () => {
  it("renders compact fixture load and model names", () => {
    const tick = FIXTURES.compact;
    const view = renderToStaticMarkup(
      <>
        <CompactColumn
          component="cpu"
          loadPct={tick.cpu.loadPct}
          tempC={tick.cpu.packageTempC}
          modelName={tick.cpu.name}
          units="C"
          tick={tick}
        />
        <CompactColumn
          component="gpu"
          loadPct={tick.gpu.loadPct}
          tempC={tick.gpu.coreTempC}
          modelName={tick.gpu.name}
          units="C"
          tick={tick}
        />
      </>,
    );
    expect(view).toContain("i7-3770K");
    expect(view).toContain("GTX 980 Ti");
    expect(view).toContain(">52<");
    expect(view).toContain(">64<");
    expect(view).toContain(">34<");
    expect(view).toContain(">58<");
  });

  it("shows em dash for null CPU temp and omits bar fill", () => {
    const tick = FIXTURES["no-pawnio"];
    const view = renderToStaticMarkup(
      <CompactColumn
        component="cpu"
        loadPct={tick.cpu.loadPct}
        tempC={tick.cpu.packageTempC}
        modelName={tick.cpu.name}
        units="C"
        tick={tick}
      />,
    );
    expect(view).toContain("—");
    expect(view).not.toContain('data-testid="temp-bar-fill"');
    expect(view).not.toContain(">0<");
    expect(view).toContain(">41<");
  });

  it("uses warm colour when tick alerts mark gpu warn", () => {
    const tick = FIXTURES.warn;
    const view = renderToStaticMarkup(
      <CompactColumn
        component="gpu"
        loadPct={tick.gpu.loadPct}
        tempC={tick.gpu.coreTempC}
        modelName={tick.gpu.name}
        units="C"
        tick={tick}
      />,
    );
    expect(view).toContain('data-temp-level="warn"');
    expect(view).toContain("color:var(--color-warm)");
  });

  it("uses hot colour when tick alerts mark gpu hot", () => {
    const tick = FIXTURES.hot;
    const view = renderToStaticMarkup(
      <CompactColumn
        component="gpu"
        loadPct={tick.gpu.loadPct}
        tempC={tick.gpu.coreTempC}
        modelName={tick.gpu.name}
        units="C"
        tick={tick}
      />,
    );
    expect(view).toContain('data-temp-level="hot"');
    expect(view).toContain("color:var(--color-hot)");
  });
});
