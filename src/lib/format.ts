import type { MHz, Units } from "../ipc/types";

const EM_DASH = "—";

const PAWNIO_UNAVAILABLE_LABEL = "N/A";

type NullFormatOptions = {
  pawnioDriverUnavailable?: boolean;
};

export function formatNull(
  value: number | null | undefined,
  options?: NullFormatOptions,
): string {
  if (value === null || value === undefined) {
    if (options?.pawnioDriverUnavailable) {
      return PAWNIO_UNAVAILABLE_LABEL;
    }
    return EM_DASH;
  }
  return String(value);
}

export function formatPct(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return EM_DASH;
  }
  return String(Math.round(value));
}

export function formatTemp(
  celsius: number | null | undefined,
  units: Units,
  options?: NullFormatOptions,
): string {
  if (celsius === null || celsius === undefined) {
    if (options?.pawnioDriverUnavailable) {
      return PAWNIO_UNAVAILABLE_LABEL;
    }
    return EM_DASH;
  }
  if (units === "F") {
    return String(Math.round((celsius * 9) / 5 + 32));
  }
  return String(Math.round(celsius));
}

export function formatGhz(
  mhz: MHz | null | undefined,
  options?: NullFormatOptions,
): string {
  if (mhz === null || mhz === undefined) {
    if (options?.pawnioDriverUnavailable) {
      return PAWNIO_UNAVAILABLE_LABEL;
    }
    return EM_DASH;
  }
  return (mhz / 1000).toFixed(2);
}

export function formatClock(tsMs: number): string {
  const d = new Date(tsMs);
  const h = d.getHours().toString().padStart(2, "0");
  const m = d.getMinutes().toString().padStart(2, "0");
  const s = d.getSeconds().toString().padStart(2, "0");
  return `${h}:${m}:${s}`;
}
