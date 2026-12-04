import { describe,it,expect } from "vitest";
import { calculateDividendEntitlement, type DatedLedgerEntry } from "./dividend-receivable.ts";

const trade=(kind:"buy"|"sell",occurredOn:string,shares:string):DatedLedgerEntry=>({kind,occurredOn,shares,price:"10",fee:"0",amount:null});
describe("registration-date cash dividend entitlement",()=>{
  it("includes registration-day buys and sales, excluding later trades",()=>{
    const result=calculateDividendEntitlement({shares:"100",openingAsOf:"2026-01-01"},[
      trade("buy","2026-01-03","50"),trade("sell","2026-01-03","20"),trade("sell","2026-01-04","100"),
    ],"2026-01-03","0.12345","2026-11-16");
    expect(result).toEqual({eligibleShares:"130.0000",expectedAmount:"16.05",reason:null});
  });
  it("does not infer missing, future or pre-opening registration positions",()=>{
    for(const recordDate of [null,"2027-01-01","2025-12-31"]) {
      expect(calculateDividendEntitlement({shares:"100",openingAsOf:"2026-01-01"},[],recordDate,"1","2026-11-16").expectedAmount).toBeNull();
    }
    expect(calculateDividendEntitlement({shares:"100",openingAsOf:null},[],"2026-01-03","1","2026-11-16").reason).toContain("期初持仓日期");
    expect(calculateDividendEntitlement({shares:"100",openingAsOf:"2026-01-01"},[trade("buy","2026-01-01","10")],"2026-01-03","1","2026-11-16").reason).toContain("期初收盘日期之前");
  });
  it("can replay a zero start and reports a known zero separately from unknown",()=>{
    expect(calculateDividendEntitlement({shares:"0",openingAsOf:null},[],"2026-01-01","1","2026-11-16"))
      .toEqual({eligibleShares:"0.0000",expectedAmount:"0.00",reason:null});
    expect(calculateDividendEntitlement({shares:"0",openingAsOf:null},[trade("sell","2026-01-01","1")],"2026-01-01","1","2026-11-16").expectedAmount).toBeNull();
  });
  it("waits for the registration day's close and includes non-cash share adjustments",()=>{
    const entries:DatedLedgerEntry[]=[{kind:"share_adjustment",occurredOn:"2026-11-16",shares:"20",price:null,fee:"0",amount:null}];
    const opening={shares:"100",openingAsOf:"2026-11-15"};
    expect(calculateDividendEntitlement(opening,entries,"2026-11-16","1","2026-11-16",Date.parse("2026-11-16T14:59:00+08:00")).expectedAmount).toBeNull();
    expect(calculateDividendEntitlement(opening,entries,"2026-11-16","1","2026-11-16",Date.parse("2026-11-16T15:00:00+08:00")))
      .toEqual({eligibleShares:"120.0000",expectedAmount:"120.00",reason:null});
  });
});
