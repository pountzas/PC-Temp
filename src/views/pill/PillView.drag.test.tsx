// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PillView } from "./PillView";

const { startDrag } = vi.hoisted(() => ({ startDrag: vi.fn() }));

vi.mock("../../window/drag", () => ({ startDrag }));
vi.mock("../../ipc/useSettings", () => ({
  useSettings: () => ({ units: "C" as const }),
}));

describe("PillView grip + null tick", () => {
  it("starts a native window drag on grip mousedown", () => {
    render(<PillView tick={null} />);
    fireEvent.mouseDown(screen.getByTestId("pill-grip"), { button: 0 });
    expect(startDrag).toHaveBeenCalledTimes(1);
  });

  it("renders em dashes and no load fill before the first tick", () => {
    const view = renderToStaticMarkup(<PillView tick={null} />);
    expect(view).toContain(">CPU<");
    expect(view).toContain(">GPU<");
    expect(view.match(/>—</g)).toHaveLength(2);
    expect(view).not.toContain("°");
    expect(view).not.toContain('data-testid="pill-load-fill"');
    expect(view.match(/data-testid="pill-load-track"/g)).toHaveLength(2);
  });
});
