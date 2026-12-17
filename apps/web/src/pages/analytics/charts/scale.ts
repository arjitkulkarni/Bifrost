/** Round, whole axis steps for counts: 0 to `max` in at most `wanted` steps. */
export function countTicks(max: number, wanted = 4): number[] {
  const top = Math.max(1, Math.ceil(max));
  const magnitude = 10 ** Math.floor(Math.log10(top));
  const step =
    [0.1, 0.2, 0.5, 1, 2, 5, 10]
      .map((m) => m * magnitude)
      .find((s) => Number.isInteger(s) && top / s <= wanted) ?? top;
  return Array.from({ length: Math.ceil(top / step) + 1 }, (_, i) => i * step);
}

/** Bar with a rounded data end and a square foot on the baseline. */
export function columnPath(x: number, y: number, width: number, height: number, radius: number) {
  const r = Math.min(radius, width / 2, height);
  return `M${x} ${y + height}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + width - r}Q${x + width} ${y} ${x + width} ${y + r}V${y + height}Z`;
}
