export const GROUP_PALETTE = [
  "#e8cbd5", "#f1dbc8", "#eee5c7", "#d3e8d9",
  "#cce5e5", "#d4e3f2", "#ddd9f1", "#e8d4ed",
];

export function needsLightLetterBackground(color: string): boolean {
  const channels = [1, 3, 5].map((offset) => {
    const value = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  return luminance < 0.37;
}
