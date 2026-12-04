import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequestId } from "./request-id";

afterEach(() => vi.unstubAllGlobals());
describe("HTTP-compatible request identifiers", () => {
  it("uses secure random bytes when randomUUID is unavailable", () => {
    vi.stubGlobal("crypto", {getRandomValues: (bytes: Uint8Array) => {bytes.fill(255); return bytes;}});
    expect(createRequestId()).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
  });
  it("uses the browser native UUID generator when available", () => {
    const id = "8faed396-ff55-4db6-bb79-6592d23921ef";
    vi.stubGlobal("crypto", {randomUUID: () => id});
    expect(createRequestId()).toBe(id);
  });
});
