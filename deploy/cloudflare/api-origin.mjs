export function parseApiOrigin(value) {
  if (typeof value !== "string" || !/^https:\/\/[^/?#]+\/?$/i.test(value)) return null;

  try {
    const url = new URL(value);
    return url.href === `${url.origin}/` ? url : null;
  } catch {
    return null;
  }
}
