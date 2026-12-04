import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HotChip } from "./HotChip";

describe("HotChip", () => {
  it("renders GPU HOT label and dot", () => {
    const view = renderToStaticMarkup(<HotChip />);
    expect(view).toContain("GPU HOT");
    expect(view).toContain('data-testid="gpu-hot-chip"');
    expect(view).toContain("gpu-hot-chip__dot");
  });
});
