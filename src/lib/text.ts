export function normalizeSpace(value: unknown): string {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}
