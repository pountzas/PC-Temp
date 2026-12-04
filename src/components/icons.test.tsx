import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  IconClose,
  IconCollapse,
  IconExpand,
  IconGear,
  IconGrip,
  IconPin,
} from "./icons";

/** Path data from docs/spec/gen.py ICON (token colours applied in components). */
const GEN_ICON = {
  gearSpokes:
    "M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1",
  pin: "M12 17v5M9 3h6l-1 6 3 3v2H7v-2l3-3z",
  close: "M6 6l12 12M18 6L6 18",
} as const;

function staticMarkup(node: ReactElement): string {
  return renderToStaticMarkup(node);
}

describe("icons", () => {
  it("exports six header icons with expected viewBox sizes", () => {
    expect(staticMarkup(<IconGrip />)).toContain('width="10"');
    expect(staticMarkup(<IconGrip />)).toContain('height="14"');
    expect(staticMarkup(<IconGrip />)).toContain("<circle");
    expect(staticMarkup(<IconGrip />)).toContain('fill="var(--color-faint)"');

    expect(staticMarkup(<IconGear />)).toContain('width="14"');
    expect(staticMarkup(<IconGear />)).toContain('viewBox="0 0 24 24"');
    expect(staticMarkup(<IconGear />)).toContain('stroke="var(--color-muted)"');
    expect(staticMarkup(<IconGear />)).toContain('stroke-width="2"');
    expect(staticMarkup(<IconGear />)).toContain(`d="${GEN_ICON.gearSpokes}"`);

    expect(staticMarkup(<IconExpand />)).toContain('d="M14 4h6v6M10 20H4v-6"');
    expect(staticMarkup(<IconCollapse />)).toContain(
      'd="M4 14h6v6M20 10h-6V4"',
    );

    expect(staticMarkup(<IconPin active />)).toContain(
      'stroke="var(--color-cpu)"',
    );
    expect(staticMarkup(<IconPin active />)).toContain(`d="${GEN_ICON.pin}"`);

    expect(staticMarkup(<IconPin active={false} />)).toContain(
      'stroke="var(--color-muted)"',
    );
    expect(staticMarkup(<IconPin active={false} />)).toContain(
      `d="${GEN_ICON.pin}"`,
    );

    expect(staticMarkup(<IconClose />)).toContain('width="12"');
    expect(staticMarkup(<IconClose />)).toContain('stroke-width="2.2"');
    expect(staticMarkup(<IconClose />)).toContain(`d="${GEN_ICON.close}"`);
  });
});
