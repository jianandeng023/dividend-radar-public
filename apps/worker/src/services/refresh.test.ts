import { describe, expect, it, vi } from "vitest";
import { resolveDps, confirmDpsChange, type DividendDpsCache } from "./refresh.ts";
import type { DividendEvent } from "@dividend-radar/core/dividend-data";

const now = new Date("2026-11-06T00:00:00.000Z");

describe("resolveDps cross-user cache", () => {
  it("fetches a symbol only once per worker cycle", async () => {
    const fetchEvents = vi.fn(async (_symbol: string) => []);
    const cache: DividendDpsCache = new Map();

    const first = await resolveDps("601728.SH", fetchEvents, now, cache);
    const second = await resolveDps("601728.SH", fetchEvents, now, cache);

    expect(fetchEvents).toHaveBeenCalledTimes(1);
    expect(first).toBeNull();
    expect(second).toBeNull();
  });

  it("caches failures so a broken source is not called again", async () => {
    const fetchEvents = vi.fn(async (_symbol: string): Promise<never[]> => {
      throw new Error("分红源不可达");
    });
    const cache: DividendDpsCache = new Map();

    await expect(resolveDps("600941.SH", fetchEvents, now, cache)).rejects.toThrow("分红源不可达");
    await expect(resolveDps("600941.SH", fetchEvents, now, cache)).rejects.toThrow("分红源不可达");
    expect(fetchEvents).toHaveBeenCalledTimes(1);
  });

  it("keeps separate entries per symbol", async () => {
    const fetchEvents = vi.fn(async (_symbol: string) => []);
    const cache: DividendDpsCache = new Map();

    await resolveDps("601728.SH", fetchEvents, now, cache);
    await resolveDps("600941.SH", fetchEvents, now, cache);

    expect(fetchEvents).toHaveBeenCalledTimes(2);
    expect([...cache.keys()]).toEqual(["601728.SH", "600941.SH"]);
  });

  const events = (symbol: string, amount: string): DividendEvent[] => [2023,2024,2025].map(year=>({symbol,perShare:amount,exDividendDate:`${year}-06-01`,source:"eastmoney"}));
  it("re-fetches a material change once per symbol and labels same-source confirmation honestly", async () => {
    const symbol="600941.SH"; const cache:DividendDpsCache=new Map();
    const fetchEvents=vi.fn(async()=>events(symbol,"2"));
    const candidate=await resolveDps(symbol,fetchEvents,now,cache);
    const first=await confirmDpsChange(symbol,"1",candidate,fetchEvents,now,cache);
    const otherUser=await confirmDpsChange(symbol,"0.5",candidate,fetchEvents,now,cache);
    expect(first.automatic?.sustainable.toString()).toBe("2");
    expect(first.automatic?.note).toContain("非独立来源验证");
    expect(otherUser.confirmed).toBe(true);
    expect(fetchEvents).toHaveBeenCalledTimes(2);
  });
  it("pauses every cached consumer when the repeated source conflicts or fails", async () => {
    for (const fail of [false,true]) {
      const symbol="600941.SH"; const cache:DividendDpsCache=new Map();
      const fetchEvents=vi.fn().mockResolvedValueOnce(events(symbol,"2"));
      if(fail)fetchEvents.mockRejectedValueOnce(new Error("offline"));else fetchEvents.mockResolvedValueOnce(events(symbol,"3"));
      const candidate=await resolveDps(symbol,fetchEvents,now,cache);
      await expect(confirmDpsChange(symbol,"1",candidate,fetchEvents,now,cache)).rejects.toThrow("保留原估算");
      await expect(resolveDps(symbol,fetchEvents,now,cache)).rejects.toThrow("暂停新提醒");
      expect(cache.get(symbol)?.confirmed).not.toBe(true);
      expect(fetchEvents).toHaveBeenCalledTimes(2);
    }
  });
  it("also repeats disappearing dividends, while ordinary changes use one request", async () => {
    const symbol="600941.SH"; const cache:DividendDpsCache=new Map();
    const fetchEvents=vi.fn(async()=>[]);
    const candidate=await resolveDps(symbol,fetchEvents,now,cache);
    expect(await confirmDpsChange(symbol,"1",candidate,fetchEvents,now,cache)).toEqual({automatic:null,confirmed:true});
    expect(fetchEvents).toHaveBeenCalledTimes(2);
    const ordinary=new Map(); const fetchOrdinary=vi.fn(async()=>events(symbol,"1.1"));
    await confirmDpsChange(symbol,"1",await resolveDps(symbol,fetchOrdinary,now,ordinary),fetchOrdinary,now,ordinary);
    expect(fetchOrdinary).toHaveBeenCalledTimes(1);
  });
});
