// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import expanded from "../../ipc/fixtures/expanded.json";
import noNvml from "../../ipc/fixtures/no-nvml.json";
import noPawnio from "../../ipc/fixtures/no-pawnio.json";
import { defaultSettings } from "../../ipc/settingsDefaults";
import type { IntervalMs, SensorTick, Settings } from "../../ipc/types";
import { CpuSection } from "./CpuSection";
import { ExpandedView } from "./ExpandedView";
import { GpuSection } from "./GpuSection";
import { historyPointCount, sliceHistory } from "./historyWindow";
import { openSettings, updateSettings } from "../../ipc/commands";
import { setView } from "../../window/view";

vi.mock("../../window/view", () => ({ setView: vi.fn() }));
vi.mock("../../ipc/commands", () => ({
  openSettings: vi.fn(),
  updateSettings: vi.fn(),
}));
vi.mock("../../ipc/tauri", () => ({
  isTauri: () => false,
  mockSensorsEnabled: () => true,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ hide: vi.fn() }),
}));

const expandedTick = expanded as SensorTick;
const noNvmlTick = noNvml as SensorTick;
const noPawnioTick = noPawnio as SensorTick;

const baseSettings: Settings = {
  ...defaultSettings(),
  view: "expanded",
  alwaysOnTop: true,
};

function polylinePointCount(html: string): number {
  const re = /<polyline[^>]*points="([^"]+)"/;
  const match = re.exec(html);
  if (!match) {
    return 0;
  }
  return match[1].trim().split(/\s+/).length;
}

function sparklineHtml(tick: SensorTick, section: "cpu" | "gpu"): string {
  const Section = section === "cpu" ? CpuSection : GpuSection;
  return renderToStaticMarkup(<Section tick={tick} units="C" />);
}

function renderExpanded(
  tick: SensorTick | null,
  settings: Settings = baseSettings,
) {
  return render(<ExpandedView tick={tick} settings={settings} />);
}

describe("ExpandedView", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("renders expanded layout without stub flag", () => {
    const view = renderToStaticMarkup(
      <ExpandedView tick={expandedTick} settings={baseSettings} />,
    );
    expect(view).toContain('data-view="expanded"');
    expect(view).not.toContain("data-stub");
  });

  it("shows exactly four core cells", () => {
    renderExpanded(expandedTick);
    for (const index of [0, 1, 2, 3]) {
      expect(screen.getByTestId(`core-cell-${index}`)).toBeTruthy();
    }
  });

  it("does not render GPU POWER stat", () => {
    const view = renderToStaticMarkup(
      <GpuSection tick={expandedTick} units="C" />,
    );
    expect(view).not.toContain("POWER");
    expect(view).toContain("CORE");
    expect(view).toContain("FAN");
  });

  it("matches expanded sample strings", () => {
    const view = renderToStaticMarkup(
      <ExpandedView tick={expandedTick} settings={baseSettings} />,
    );
    expect(view).toContain("Intel Core i7-3770K · 4C/8T");
    expect(view).toContain("3.90 GHz");
    expect(view).toContain("1.15 GHz");
    expect(view).toContain("PACKAGE");
    expect(view).toContain("52");
    expect(view).toContain("41");
    expect(view).toContain("3.5");
    expect(view).toContain("64");
    expect(view).toContain("48");
    expect(view).toContain("3.4 / 6.0 GB");
    expect(view).toContain("LIVE · updates every 1s");
    expect(view).toContain("°C · 60s window");
  });

  it("renders °F footer when settings use Fahrenheit", () => {
    renderExpanded(expandedTick, {
      ...baseSettings,
      units: "F",
    });
    expect(screen.getByTestId("expanded-footer").textContent).toContain(
      "°F · 60s window",
    );
  });

  it("no-nvml: GPU CORE/FAN/VRAM show em dash without units", () => {
    renderExpanded(noNvmlTick);
    const gpu = screen.getByTestId("gpu-section");
    expect(gpu.textContent).toMatch(/CORE[\s\S]*—/);
    expect(gpu.textContent).toMatch(/FAN[\s\S]*—/);
    const vram = within(gpu).getByTestId("vram-block");
    expect(vram.textContent).toContain("—");
    expect(vram.textContent).not.toContain("GB");
    expect(screen.queryByTestId("vram-bar-fill")).toBeNull();
  });

  it("no-pawnio: shows driver-unavailable state; core loads still show", () => {
    renderExpanded(noPawnioTick);
    const cpu = screen.getByTestId("cpu-section");
    expect(
      within(cpu).getByTestId("pawnio-driver-unavailable").textContent,
    ).toContain("PawnIO driver unavailable");
    const cpuText = cpu.textContent;
    expect(cpuText).toMatch(/PACKAGE[\s\S]*N\/A/);
    expect(cpuText).toMatch(/POWER[\s\S]*N\/A/);
    expect(within(cpu).getByTestId("core-cell-0").textContent).toMatch(
      /N\/A.*35%/,
    );
    expect(within(cpu).getByTestId("sparkline")).toBeTruthy();
  });

  it.each<[IntervalMs, number]>([
    [1000, 60],
    [2000, 30],
    [5000, 12],
  ])("sparkline uses %s points at %sms interval", (intervalMs, expected) => {
    const tick: SensorTick = { ...expandedTick, intervalMs };
    expect(polylinePointCount(sparklineHtml(tick, "cpu"))).toBe(expected);
    expect(polylinePointCount(sparklineHtml(tick, "gpu"))).toBe(expected);
    renderExpanded(tick);
    expect(screen.getByTestId("expanded-footer").textContent).toContain(
      `updates every ${intervalMs === 1000 ? "1s" : intervalMs === 2000 ? "2s" : "5s"}`,
    );
  });

  it("padding keeps sparkline window length for sparse pawnio history", () => {
    const windowed = sliceHistory(
      noPawnioTick.history.cpuLoad,
      noPawnioTick.intervalMs,
    );
    expect(windowed).toHaveLength(historyPointCount(1000));
  });

  it("collapse requests compact view", () => {
    renderExpanded(expandedTick);
    fireEvent.click(screen.getByLabelText("Collapse"));
    expect(setView).toHaveBeenCalledWith("compact");
  });

  it("swallows gear IPC rejection", async () => {
    vi.mocked(openSettings).mockRejectedValueOnce(new Error("ipc"));
    renderExpanded(expandedTick);
    fireEvent.click(screen.getByLabelText("Settings"));
    await Promise.resolve();
    expect(openSettings).toHaveBeenCalled();
  });

  it("swallows pin IPC rejection", async () => {
    vi.mocked(updateSettings).mockRejectedValueOnce(new Error("ipc"));
    renderExpanded(expandedTick);
    fireEvent.click(screen.getByLabelText("Always on top"));
    await Promise.resolve();
    expect(updateSettings).toHaveBeenCalled();
  });

  it("swallows collapse IPC rejection", async () => {
    vi.mocked(setView).mockRejectedValueOnce(new Error("ipc"));
    renderExpanded(expandedTick);
    fireEvent.click(screen.getByLabelText("Collapse"));
    await Promise.resolve();
    expect(setView).toHaveBeenCalledWith("compact");
  });
});
