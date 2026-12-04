import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PrimitivesDemo } from "./PrimitivesDemo";

describe("PrimitivesDemo", () => {
  it("renders showcase markup", () => {
    const view = renderToStaticMarkup(<PrimitivesDemo />);
    expect(view).toContain('data-testid="primitives-demo"');
    expect(view).toContain('data-testid="arc-gauge"');
    expect(view).toContain('data-testid="temp-bar"');
    expect(view).toContain('data-testid="sparkline"');
  });
});
