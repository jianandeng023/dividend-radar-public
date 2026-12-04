import { afterEach, describe, expect, it, vi } from "vitest";
import { apiRequest, apiRequestBlob, ApiError, ApiTransportError } from "./api-client";

afterEach(() => {vi.useRealTimers(); vi.unstubAllGlobals();});
describe("API request deadline and transport recovery", () => {
  it("aborts a stalled read at the deadline, including when fetch ignores abort", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(() => new Promise<Response>(() => {})); vi.stubGlobal("fetch", fetcher);
    const result = apiRequest("/api/test", "GET", undefined, {timeoutMs:100});
    const failure = expect(result).rejects.toMatchObject({reason:"timeout",resultMayHaveBeenSaved:false});
    await vi.advanceTimersByTimeAsync(100); await failure;
    expect(fetcher.mock.calls).toHaveLength(1);
    expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].signal?.aborted).toBe(true);
  });
  it("never retries an uncertain write and distinguishes it from a confirmed rejection", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(() => new Promise<Response>(() => {})); vi.stubGlobal("fetch", fetcher);
    const payload = {requestId:"keep-this-id",shares:"100"};
    const result = apiRequest("/api/investments/entries", "POST", payload, {timeoutMs:100});
    const failure = expect(result).rejects.toMatchObject({reason:"timeout",resultMayHaveBeenSaved:true});
    await vi.advanceTimersByTimeAsync(100); await failure;
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body).toBe(JSON.stringify(payload));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({error:"股数无效"}), {status:400})));
    await expect(apiRequest("/api/investments/entries", "POST", payload)).rejects.toMatchObject({status:400,message:"股数无效"});
  });
  it("bounds a stalled response body and downloads too", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async () => ({ok:true,status:200,json:()=>new Promise(()=>{}),blob:()=>new Promise(()=>{})})));
    const json = apiRequest("/api/test", "GET", undefined, {timeoutMs:100});
    const blob = apiRequestBlob("/api/export", {timeoutMs:100});
    const failures = [expect(json).rejects.toBeInstanceOf(ApiTransportError),expect(blob).rejects.toBeInstanceOf(ApiTransportError)];
    await vi.advanceTimersByTimeAsync(100); await Promise.all(failures);
  });
  it("respects caller cancellation and removes cancellation listeners after completion", async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"ok":true}')));
    await expect(apiRequest("/api/test", "GET", undefined, {signal:controller.signal})).resolves.toEqual({ok:true});
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    controller.abort();
    await expect(apiRequest("/api/test", "POST", {}, {signal:controller.signal})).rejects.toMatchObject({reason:"cancelled",resultMayHaveBeenSaved:false});
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("normalizes network errors and supports successful empty responses", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(new Response(null,{status:204})));
    await expect(apiRequest("/api/test", "POST", {})).rejects.toMatchObject({reason:"network",resultMayHaveBeenSaved:true});
    await expect(apiRequest("/api/test", "DELETE")).resolves.toBeUndefined();
  });
});
