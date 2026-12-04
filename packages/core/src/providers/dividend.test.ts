import { describe, expect, it, vi } from "vitest";
import { DividendProviderError, EastmoneyDividendProvider, type DividendFetcher } from "./dividend.ts";

function fetchOnce(payload: unknown, status = 200): DividendFetcher {
  return vi.fn(async (url) => new Response(JSON.stringify(url.includes("RPT_CALENDER_YEARQUARTER_ASSIGNSCHEME")
    ? { result: { data: [], pages: 1 } } : payload), { status }));
}

describe("Eastmoney dividend provider", () => {
  it("converts ten-share cash dividend to per-share DPS", async () => {
    const fetcher = fetchOnce({
      result: {
        data: [{ SECURITY_CODE: "601728", PRETAX_BONUS_RMB: 0.908, EX_DIVIDEND_DATE: "2026-06-10 00:00:00" }],
      },
    });

    await expect(new EastmoneyDividendProvider(fetcher).getDividendEvents("601728.SH")).resolves.toEqual([
      {
        symbol: "601728.SH",
        perShare: "0.0908",
        exDividendDate: "2026-06-10 00:00:00",
        source: "eastmoney",
      },
    ]);
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining("SECURITY_CODE%3D%22601728%22"),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("fails explicitly when the response has no records", async () => {
    await expect(new EastmoneyDividendProvider(fetchOnce({ result: {} })).getDividendEvents("601728"))
      .rejects.toBeInstanceOf(DividendProviderError);
  });

  it("skips unimplemented proposal rows and keeps valid dividends", async () => {
    const fetcher = fetchOnce({ result: { data: [
      { SECURITY_CODE: "600036", PRETAX_BONUS_RMB: 10, EX_DIVIDEND_DATE: "2026-07-10 00:00:00" },
      { SECURITY_CODE: "600036", PRETAX_BONUS_RMB: null, EX_DIVIDEND_DATE: null },
      { SECURITY_CODE: "600036", PRETAX_BONUS_RMB: 5, EX_DIVIDEND_DATE: null },
      { SECURITY_CODE: "600036", PRETAX_BONUS_RMB: 0, EX_DIVIDEND_DATE: "2025-07-10 00:00:00" },
      { SECURITY_CODE: "600036", PRETAX_BONUS_RMB: 10, EX_DIVIDEND_DATE: "不是日期" },
    ] } });

    await expect(new EastmoneyDividendProvider(fetcher).getDividendEvents("600036.SH")).resolves.toEqual([
      { symbol: "600036.SH", perShare: "1", exDividendDate: "2026-07-10 00:00:00", source: "eastmoney" },
    ]);
  });

  it("fails only when no implemented cash dividend remains", async () => {
    const fetcher = fetchOnce({ result: { data: [
      { SECURITY_CODE: "600036", PRETAX_BONUS_RMB: null, EX_DIVIDEND_DATE: null },
    ] } });

    await expect(new EastmoneyDividendProvider(fetcher).getDividendEvents("600036.SH"))
      .rejects.toBeInstanceOf(DividendProviderError);
  });
});


const paymentSource = "https://data.eastmoney.com/gsrl/nbjb.html";
function primaryRecord(overrides: Record<string, unknown> = {}) {
  return { SECURITY_CODE: "600036", PRETAX_BONUS_RMB: "1.10", EX_DIVIDEND_DATE: "2004-05-11 00:00:00", EQUITY_RECORD_DATE: "2004-05-10 00:00:00", ...overrides };
}
function paymentRecord(overrides: Record<string, unknown> = {}) {
  return { SECURITY_CODE: "600036", SECUCODE: "600036.SH", ASSIGN_PROGRESS: "实施分配",
    EXECUTE_CONTENT: "10转5.00派1.10元(含税,扣税后0.99元)",
    EX_DIVIDEND_DATE: "2004-05-11 00:00:00", EQUITY_RECORD_DATE: "2004-05-10 00:00:00", PAY_CASH_DATE: "2004-05-17 00:00:00", ...overrides };
}
function paymentFetcher(primary: unknown[], payments: unknown[], pages = 1): DividendFetcher {
  return vi.fn(async (url) => new Response(JSON.stringify({ result: {
    data: url.includes("RPT_CALENDER_YEARQUARTER_ASSIGNSCHEME") ? payments : primary, pages,
  } })));
}

describe("supplementary payment calendar", () => {
  it("uses the actual later payment day without changing primary cash amounts or events", async () => {
    const fetcher = paymentFetcher([primaryRecord()], [paymentRecord()]);
    const events = await new EastmoneyDividendProvider(fetcher).getDividendEvents("600036.SH");
    expect(events).toEqual([{ symbol: "600036.SH", perShare: "0.11000000000000001",
      exDividendDate: "2004-05-11 00:00:00", recordDate: "2004-05-10", paymentDate: "2004-05-17", paymentDateSourceUrl: paymentSource, source: "eastmoney" }]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("matches gross per-ten values precisely and supports cash plans with bonus shares", async () => {
    const fetcher = paymentFetcher([
      primaryRecord({ PRETAX_BONUS_RMB: "1.00" }),
      primaryRecord({ PRETAX_BONUS_RMB: "0.10000001", EX_DIVIDEND_DATE: "2009-07-03", EQUITY_RECORD_DATE: "2009-07-02" }),
    ], [
      paymentRecord({ EXECUTE_CONTENT: "10送3.00派1.00元(含税)" }),
      paymentRecord({ EXECUTE_CONTENT: "10派0.10000001元(含税,扣税后0.09元)", EX_DIVIDEND_DATE: "2009-07-03", EQUITY_RECORD_DATE: "2009-07-02", PAY_CASH_DATE: "2009-07-09" }),
    ]);
    const events = await new EastmoneyDividendProvider(fetcher).getDividendEvents("600036");
    expect(events).toHaveLength(2);
    expect(events[0].paymentDate).toBe("2004-05-17");
    expect(events[1].paymentDate).toBe("2009-07-09");
    expect(events[1].perShare).toBe(String(Number("0.10000001") / 10));
  });

  it.each([
    ["different stock", { SECURITY_CODE: "600941" }],
    ["different exchange", { SECUCODE: "600036.SZ" }],
    ["different ex-date", { EX_DIVIDEND_DATE: "2004-05-12" }],
    ["different record date", { EQUITY_RECORD_DATE: "2004-05-09" }],
    ["missing matching record date", { EQUITY_RECORD_DATE: null }],
    ["different gross cash", { EXECUTE_CONTENT: "10派1.11元(含税)" }],
    ["same net cash only", { EXECUTE_CONTENT: "10派1.20元(含税,扣税后1.10元)" }],
    ["proposal", { ASSIGN_PROGRESS: "董事会预案" }],
    ["proposal text only", { EXECUTE_CONTENT: null, LEADERS_PUBLISH_CONTENT: "10派1.10元(含税)" }],
    ["different share base", { EXECUTE_CONTENT: "100派1.10元(含税)" }],
    ["invalid date", { PAY_CASH_DATE: "2004-02-30" }],
    ["no payment date", { PAY_CASH_DATE: null }],
    ["payment before ex-date", { PAY_CASH_DATE: "2004-05-10" }],
  ])("does not infer a payment day for %s", async (_name, override) => {
    const events = await new EastmoneyDividendProvider(paymentFetcher([primaryRecord()], [paymentRecord(override)])).getDividendEvents("600036.SH");
    expect(events).toHaveLength(1);
    expect(events[0].paymentDate).toBeUndefined();
    expect(events[0].paymentDateSourceUrl).toBeUndefined();
  });

  it("accepts duplicated evidence only when the payment dates agree", async () => {
    const same = await new EastmoneyDividendProvider(paymentFetcher([primaryRecord()], [paymentRecord(), paymentRecord()])).getDividendEvents("600036.SH");
    expect(same[0].paymentDate).toBe("2004-05-17");
    const conflicting = await new EastmoneyDividendProvider(paymentFetcher([primaryRecord()], [paymentRecord(), paymentRecord({ PAY_CASH_DATE: "2004-05-18" })])).getDividendEvents("600036.SH");
    expect(conflicting[0].paymentDate).toBeUndefined();
  });

  it("keeps a primary payment date and skips an unnecessary supplementary request", async () => {
    const fetcher = paymentFetcher([primaryRecord({ PAY_CASH_DATE: "2004-05-20" })], [paymentRecord()]);
    const events = await new EastmoneyDividendProvider(fetcher).getDividendEvents("600036.SH");
    expect(events[0].paymentDate).toBe("2004-05-20");
    expect(events[0].paymentDateSourceUrl).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each(["network", "HTTP", "malformed JSON", "missing records"])("keeps primary dividends when the supplementary source has %s failure", async (failure) => {
    const fetcher: DividendFetcher = vi.fn(async (url) => {
      if (!url.includes("RPT_CALENDER_YEARQUARTER_ASSIGNSCHEME")) return new Response(JSON.stringify({ result: { data: [primaryRecord()] } }));
      if (failure === "network") throw new Error("offline");
      if (failure === "HTTP") return new Response("unavailable", { status: 503 });
      if (failure === "malformed JSON") return new Response("not-json");
      return new Response(JSON.stringify({ result: {} }));
    });
    const events = await new EastmoneyDividendProvider(fetcher).getDividendEvents("600036.SH");
    expect(events).toHaveLength(1);
    expect(events[0].perShare).toBe(String(1.1 / 10));
    expect(events[0].paymentDate).toBeUndefined();
  });

  it("collects bounded pages and checks conflicts across pages", async () => {
    const fetcher: DividendFetcher = vi.fn(async (url) => {
      const params = new URL(url).searchParams;
      if (params.get("reportName") === "RPT_SHAREBONUS_DET") return new Response(JSON.stringify({ result: { data: [primaryRecord()] } }));
      return new Response(JSON.stringify({ result: { pages: 2, data: params.get("pageNumber") === "1" ? [] : [paymentRecord()] } }));
    });
    expect((await new EastmoneyDividendProvider(fetcher).getDividendEvents("600036.SH"))[0].paymentDate).toBe("2004-05-17");
    expect(fetcher).toHaveBeenCalledTimes(3);
    const conflict: DividendFetcher = vi.fn(async (url) => {
      const params = new URL(url).searchParams;
      if (params.get("reportName") === "RPT_SHAREBONUS_DET") return new Response(JSON.stringify({ result: { data: [primaryRecord()] } }));
      return new Response(JSON.stringify({ result: { pages: 2, data: [paymentRecord({ PAY_CASH_DATE: params.get("pageNumber") === "1" ? "2004-05-17" : "2004-05-18" })] } }));
    });
    expect((await new EastmoneyDividendProvider(conflict).getDividendEvents("600036.SH"))[0].paymentDate).toBeUndefined();
  });

  it("bounds supplementary timeout and returns the valid primary response", async () => {
    let aborted = false;
    const fetcher: DividendFetcher = vi.fn(async (url, init) => {
      if (!url.includes("RPT_CALENDER_YEARQUARTER_ASSIGNSCHEME")) return new Response(JSON.stringify({ result: { data: [primaryRecord()] } }));
      return new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener("abort", () => { aborted = true; reject(new Error("timeout")); }, { once: true });
      });
    });
    const events = await new EastmoneyDividendProvider(fetcher, 20).getDividendEvents("600036.SH");
    expect(aborted).toBe(true);
    expect(events[0].paymentDate).toBeUndefined();
  });
});
