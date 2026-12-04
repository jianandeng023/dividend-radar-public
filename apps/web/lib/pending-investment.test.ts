import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPendingInvestment, storePendingInvestment, isPendingInvestmentPersisted, investmentResultUncertain, type PendingInvestment } from "./pending-investment";
import { ApiError, ApiTransportError } from "./api-client";
import { recordInvestment, getInvestmentRequest } from "./investment-api";
const pending: PendingInvestment = {kind:"entry", correction:null, input:{requestId:"00000000-0000-4000-8000-000000000001",stockId:"00000000-0000-4000-8000-000000000002",kind:"buy",occurredOn:"2026-01-01",shares:"100",price:"10",fee:"0"}};
afterEach(()=>vi.unstubAllGlobals());
describe("uncertain investment recovery", () => {
  it("keeps the exact request across closing/reopening while isolating accounts", () => {
    const values = new Map<string,string>();
    vi.stubGlobal("window", {addEventListener:vi.fn(),removeEventListener:vi.fn(),sessionStorage:{setItem:(key:string,value:string)=>values.set(key,value),getItem:(key:string)=>values.get(key)??null,removeItem:(key:string)=>values.delete(key)}});
    expect(storePendingInvestment("alice", pending)).toBe(true);
    expect(loadPendingInvestment("alice")).toEqual(pending);
    expect(loadPendingInvestment("bob")).toBeNull();
    storePendingInvestment("alice",null);
    expect(loadPendingInvestment("alice")).toBeNull();
  });
  it("retains uncertain failures but releases explicit validation rejections", () => {
    expect(investmentResultUncertain(new ApiTransportError("timeout",true))).toBe(true);
    expect(investmentResultUncertain(new ApiError("服务不可用",503))).toBe(true);
    expect(investmentResultUncertain(new ApiError("股数无效",400))).toBe(false);
    expect(investmentResultUncertain(new ApiTransportError("cancelled",false))).toBe(false);
  });
  it("queries completion without a write and explicit retry reuses the original id and payload", async () => {
    const fetcher=vi.fn().mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(Response.json({status:"unknown",kind:"entry"}))
      .mockResolvedValueOnce(Response.json({id:"saved"}));
    vi.stubGlobal("fetch",fetcher);
    if(pending.kind!=="entry")throw new Error("fixture");
    await expect(recordInvestment(pending.input)).rejects.toBeInstanceOf(ApiTransportError);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(getInvestmentRequest(pending.input.requestId,"entry")).resolves.toMatchObject({status:"unknown"});
    expect(fetcher.mock.calls[1][1].method).toBe("GET");
    await recordInvestment(pending.input);
    expect(fetcher.mock.calls[2][1].body).toBe(fetcher.mock.calls[0][1].body);
  });
  it("handles unavailable browser storage without preventing safe in-memory recovery", () => {
    vi.stubGlobal("window",{addEventListener:vi.fn(),removeEventListener:vi.fn(),sessionStorage:{setItem:()=>{throw new Error("blocked")},getItem:()=>{throw new Error("blocked")}}});
    expect(storePendingInvestment("alice",pending)).toBe(false);
    expect(loadPendingInvestment("alice")).toEqual(pending);
    expect(isPendingInvestmentPersisted("alice")).toBe(false);
    expect(window.addEventListener).toHaveBeenCalledWith("beforeunload", expect.any(Function));
    storePendingInvestment("alice",null);
  });
});
