import { afterEach, describe, expect, it, vi } from "vitest";
import { saveBuyLevel } from "./buy-level-api";

afterEach(() => vi.unstubAllGlobals());

describe("saveBuyLevel", () => {
  it("returns the server's validated buy level", async () => {
    const level = { id: "level-1", name: "一级", targetYield: "0.05", targetAmount: "20000", sortOrder: 1, enabled: true };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ level })));
    await expect(saveBuyLevel("stock-1", { name: "一级", targetYield: "0.05", targetAmount: "20000" }, 1)).resolves.toEqual(level);
  });

  it("surfaces errors when sustainable DPS is missing", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "可持续每股分红不存在" }, { status: 404 })));
    await expect(saveBuyLevel("stock-1", { name: "一级", targetYield: "0.05", targetAmount: "20000" }, 1)).rejects.toThrow("可持续每股分红不存在");
  });
});
