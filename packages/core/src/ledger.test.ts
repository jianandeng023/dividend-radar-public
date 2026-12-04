import { describe,it,expect } from "vitest";
import { calculateLedger,calculateTradeAmount,type LedgerEntry } from "./ledger.ts";
const trade=(kind:"buy"|"sell",shares:string,price:string,fee="0"):LedgerEntry=>({kind,shares,price,fee,amount:null});
describe("trade amount",()=>{
  it("calculates the gross amount from quantity and unit price",()=>{
    expect(calculateTradeAmount("300","50.9").toFixed(2)).toBe("15270.00");
    expect(calculateTradeAmount("3","0.1").toFixed(2)).toBe("0.30");
  });
  it("keeps fractional shares and eight-decimal prices precise for the ledger",()=>{
    expect(calculateTradeAmount("0.0001","1.23456789").toFixed()).toBe("0.000123456789");
    const balance=calculateLedger({shares:"0",averageCost:null},[trade("buy","0.5","1.01","0.01")]);
    expect(balance.costValue).toBe("0.51500000");
    expect(balance.averageCost).toBe("1.03000000");
  });
  it("rejects invalid or nonpositive inputs",()=>{
    for(const invalid of ["0","-1","NaN","Infinity","abc",""]){
      expect(()=>calculateTradeAmount(invalid,"50.9")).toThrow();
      expect(()=>calculateTradeAmount("300",invalid)).toThrow();
    }
  });
});
describe("investment ledger",()=>{
  it("replays moving-average costs, selling fees and actual cash dividends",()=>{
    const result=calculateLedger({shares:"100",averageCost:"10"},[
      trade("buy","100","12","2"),trade("sell","50","13","1"),
      {kind:"dividend",shares:null,price:null,fee:"0",amount:"48.27"},
    ]);
    expect(result).toEqual({shares:"150.0000",averageCost:"11.01000000",costValue:"1651.50000000",realizedPnl:"98.50",receivedDividends:"48.27",grossReceivedDividends:"48.27",dividendTax:"0.00",netInvestment:"1504.73000000",dilutedCost:"10.03153333",sellAdjustedCost:"10.35333333"});
  });
  it("preserves unknown opening costs, and resets cost after liquidation",()=>{
    const unknown=calculateLedger({shares:"100",averageCost:null},[trade("buy","100","10"),trade("sell","200","12"),trade("buy","100","8","5")]);
    expect(unknown.averageCost).toBe("8.05000000");expect(unknown.realizedPnl).toBeNull();expect(unknown.shares).toBe("100.0000");
  });
  it("rejects overselling and fees that overflow a storable average cost",()=>{
    expect(()=>calculateLedger({shares:"0",averageCost:null},[trade("sell","1","10")])).toThrow("卖出股数超过");
    expect(()=>calculateLedger({shares:"0",averageCost:null},[trade("buy","0.0001","1","999999999999")])).toThrow("超出范围");
  });
  it("does not treat cash dividends as trading profits or cost reductions",()=>{
    const result=calculateLedger({shares:"100",averageCost:"10"},[{kind:"dividend",shares:null,price:null,fee:"0",amount:"50"}]);
    expect(result.costValue).toBe("1000.00000000");expect(result.realizedPnl).toBe("0.00");expect(result.receivedDividends).toBe("50.00");
  });
});

describe("non-trade corporate actions and dividend tax",()=>{
  const adjustment=(shares:string):LedgerEntry=>({kind:"share_adjustment",shares,price:null,amount:null,fee:"0"});
  const dividend=(amount:string):LedgerEntry=>({kind:"dividend",shares:null,price:null,amount,fee:"0"});
  const tax=(amount:string):LedgerEntry=>({kind:"dividend_tax",shares:null,price:null,amount,fee:"0"});
  it("changes share quantity without fabricating cash flows or trading profit",()=>{
    const result=calculateLedger({shares:"1000",averageCost:"10"},[adjustment("200"),trade("sell","200","10")]);
    expect(result).toMatchObject({shares:"1000.0000",averageCost:"8.33333333",costValue:"8333.33333333",netInvestment:"8000.00000000",sellAdjustedCost:"8.00000000",realizedPnl:"333.33"});
    const consolidated=calculateLedger({shares:"100",averageCost:"10"},[adjustment("-50")]);
    expect(consolidated).toMatchObject({shares:"50.0000",averageCost:"20.00000000",costValue:"1000.00000000",netInvestment:"1000.00000000"});
  });
  it("keeps unknown costs unknown after share changes and rejects empty or erased holdings",()=>{
    expect(calculateLedger({shares:"100",averageCost:null},[adjustment("20")])).toMatchObject({shares:"120.0000",averageCost:null,sellAdjustedCost:null,netInvestment:null});
    for(const invalid of ["0","-100","-101"])expect(()=>calculateLedger({shares:"100",averageCost:"10"},[adjustment(invalid)])).toThrow("股份调整");
    expect(()=>calculateLedger({shares:"0",averageCost:null},[adjustment("10")])).toThrow("股份调整");
  });
  it("deducts only later actual dividend tax from net dividends without changing buy or sell-adjusted cost",()=>{
    const result=calculateLedger({shares:"100",averageCost:"10"},[dividend("50"),tax("10")]);
    expect(result).toMatchObject({grossReceivedDividends:"50.00",dividendTax:"10.00",receivedDividends:"40.00",netInvestment:"960.00000000",averageCost:"10.00000000",sellAdjustedCost:"10.00000000",realizedPnl:"0.00"});
    expect(calculateLedger({shares:"0",averageCost:null},[tax("5")])).toMatchObject({receivedDividends:"-5.00",netInvestment:"5.00000000",averageCost:null});
    expect(()=>calculateLedger({shares:"100",averageCost:"10"},[{...tax("10"),fee:"1"}])).toThrow("不填写");
  });
});

describe("sell-adjusted holding cost",()=>{
  const dividend=(amount:string):LedgerEntry=>({kind:"dividend",shares:null,price:null,fee:"0",amount});

  it("reduces remaining cost by sale profit, raises it for loss, and retains accounting profit",()=>{
    const opening={shares:"1000",averageCost:"10"};
    const gain=calculateLedger(opening,[trade("sell","200","12")]);
    expect(gain).toMatchObject({shares:"800.0000",averageCost:"10.00000000",costValue:"8000.00000000",realizedPnl:"400.00",sellAdjustedCost:"9.50000000"});
    const loss=calculateLedger(opening,[trade("sell","200","8")]);
    expect(loss).toMatchObject({shares:"800.0000",averageCost:"10.00000000",realizedPnl:"-400.00",sellAdjustedCost:"10.50000000"});
  });

  it("includes both trade fees exactly once, leaves dividends separate, and handles later purchases and sales",()=>{
    const opening={shares:"0",averageCost:null};
    const entries=[trade("buy","1000","10","5"),trade("sell","200","12","3"),dividend("100")];
    const first=calculateLedger(opening,entries);
    expect(first.sellAdjustedCost).toBe("9.51000000");
    expect(first.dilutedCost).toBe("9.38500000");
    expect(first.realizedPnl).toBe("396.00");
    const later=calculateLedger(opening,[...entries,trade("buy","200","8","2"),trade("sell","100","11","1")]);
    expect(later.shares).toBe("900.0000");
    expect(later.sellAdjustedCost).toBe("9.01222222");
    expect(later.receivedDividends).toBe("100.00");
  });

  it("allows zero and negative cost when proceeds cover the cycle's investment",()=>{
    const opening={shares:"100",averageCost:"10"};
    expect(calculateLedger(opening,[trade("sell","50","20")]).sellAdjustedCost).toBe("0.00000000");
    expect(calculateLedger(opening,[trade("sell","50","30")]).sellAdjustedCost).toBe("-10.00000000");
  });

  it("resets at liquidation and handles dividends or buys after a prior position closes",()=>{
    const opening={shares:"100",averageCost:"10"};
    const sale=trade("sell","100","12","1");
    expect(calculateLedger(opening,[sale]).sellAdjustedCost).toBeNull();
    const reopened=calculateLedger(opening,[sale,dividend("25"),trade("buy","100","8","5")]);
    expect(reopened.sellAdjustedCost).toBe("8.05000000");
    expect(reopened.dilutedCost).toBe("5.81000000");
    expect(reopened.realizedPnl).toBe("199.00");
  });

  it("keeps unknown opening cost unknown until fully closed",()=>{
    const opening={shares:"100",averageCost:null};
    expect(calculateLedger(opening,[trade("sell","50","12"),trade("buy","10","8")]).sellAdjustedCost).toBeNull();
    const reopened=calculateLedger(opening,[trade("sell","100","12"),trade("buy","100","8","5")]);
    expect(reopened.sellAdjustedCost).toBe("8.05000000");
    expect(reopened.realizedPnl).toBeNull();
  });

  it("calculates from unrounded net proceeds and normalizes near-zero rounding",()=>{
    const result=calculateLedger({shares:"3",averageCost:"1"},[trade("sell","1","1.005")]);
    expect(result.realizedPnl).toBe("0.01");
    expect(result.sellAdjustedCost).toBe("0.99750000");
    const tiny=calculateLedger({shares:"1",averageCost:"0"},[trade("sell","0.1","0.00000001")]);
    expect(tiny.sellAdjustedCost).toBe("0.00000000");
  });
});

describe("cumulative diluted cost",()=>{
  const dividend=(amount:string):LedgerEntry=>({kind:"dividend",shares:null,price:null,fee:"0",amount});

  it("reduces net investment by sale proceeds and actual dividends while preserving average cost",()=>{
    const opening={shares:"1000",averageCost:"10"};
    const afterSale=calculateLedger(opening,[trade("sell","200","12")]);
    expect(afterSale.netInvestment).toBe("7600.00000000");
    expect(afterSale.dilutedCost).toBe("9.50000000");
    expect(afterSale.averageCost).toBe("10.00000000");
    expect(afterSale.costValue).toBe("8000.00000000");
    expect(afterSale.realizedPnl).toBe("400.00");
    const afterDividend=calculateLedger(opening,[trade("sell","200","12"),dividend("100")]);
    expect(afterDividend.netInvestment).toBe("7500.00000000");
    expect(afterDividend.dilutedCost).toBe("9.37500000");
    expect(afterDividend.averageCost).toBe(afterSale.averageCost);
    expect(afterDividend.costValue).toBe(afterSale.costValue);
    expect(afterDividend.realizedPnl).toBe(afterSale.realizedPnl);
    expect(afterDividend.receivedDividends).toBe("100.00");
  });

  it("includes buy fees and deducts sale fees from proceeds exactly once",()=>{
    const result=calculateLedger({shares:"0",averageCost:null},[
      trade("buy","1000","10","5"),trade("sell","200","12","3"),dividend("100"),
    ]);
    expect(result.netInvestment).toBe("7508.00000000");
    expect(result.dilutedCost).toBe("9.38500000");
    expect(result.averageCost).toBe("10.00500000");
    expect(result.realizedPnl).toBe("396.00");
  });

  it("preserves realized cash through liquidation, later dividends and re-entry",()=>{
    const opening={shares:"100",averageCost:"10"};
    const sale=trade("sell","100","12","1");
    const closed=calculateLedger(opening,[sale]);
    expect(closed.netInvestment).toBe("-199.00000000");
    expect(closed.dilutedCost).toBeNull();
    expect(closed.averageCost).toBeNull();
    expect(closed.costValue).toBe("0.00000000");
    const paidAfterClose=calculateLedger(opening,[sale,dividend("25")]);
    expect(paidAfterClose.netInvestment).toBe("-224.00000000");
    expect(paidAfterClose.dilutedCost).toBeNull();
    const reopened=calculateLedger(opening,[sale,dividend("25"),trade("buy","100","8","5")]);
    expect(reopened.netInvestment).toBe("581.00000000");
    expect(reopened.dilutedCost).toBe("5.81000000");
    expect(reopened.averageCost).toBe("8.05000000");
    expect(reopened.realizedPnl).toBe("199.00");
    expect(reopened.receivedDividends).toBe("25.00");
  });

  it("keeps cumulative costs unknown when opening costs are missing even after re-entry",()=>{
    const result=calculateLedger({shares:"100",averageCost:null},[
      trade("sell","100","12"),dividend("25"),trade("buy","100","8","5"),
    ]);
    expect(result.averageCost).toBe("8.05000000");
    expect(result.costValue).toBe("805.00000000");
    expect(result.netInvestment).toBeNull();
    expect(result.dilutedCost).toBeNull();
    expect(result.realizedPnl).toBeNull();
  });

  it("carries a realized loss into the diluted cost of a reopened position",()=>{
    const result=calculateLedger({shares:"100",averageCost:"10"},[
      trade("sell","100","8"),trade("buy","100","8"),
    ]);
    expect(result.netInvestment).toBe("1000.00000000");
    expect(result.dilutedCost).toBe("10.00000000");
    expect(result.averageCost).toBe("8.00000000");
    expect(result.realizedPnl).toBe("-200.00");
  });

  it("supports zero and negative diluted costs without changing recorded costs",()=>{
    for(const [amount,expected] of [["1000","0.00000000"],["1250","-2.50000000"]]){
      const result=calculateLedger({shares:"100",averageCost:"10"},[dividend(amount)]);
      expect(result.dilutedCost).toBe(expected);
      expect(result.averageCost).toBe("10.00000000");
      expect(result.costValue).toBe("1000.00000000");
      expect(result.realizedPnl).toBe("0.00");
    }
    const empty=calculateLedger({shares:"0",averageCost:null},[]);
    expect(empty.netInvestment).toBe("0.00000000");
    expect(empty.dilutedCost).toBeNull();
  });

  it("derives net investment from unrounded cash flows rather than rounded realized profits",()=>{
    const result=calculateLedger({shares:"3",averageCost:"1"},[trade("sell","1","1.005")]);
    expect(result.realizedPnl).toBe("0.01");
    expect(result.netInvestment).toBe("1.99500000");
    expect(result.dilutedCost).toBe("0.99750000");
    expect(result.averageCost).toBe("1.00000000");
    const fractional=calculateLedger({shares:"0",averageCost:null},[trade("buy","0.5","0.00000001")]);
    expect(fractional.netInvestment).toBe("0.00000001");
    expect(fractional.dilutedCost).toBe("0.00000001");
    const tinyNegative=calculateLedger({shares:"1",averageCost:"0"},[trade("sell","0.1","0.00000001")]);
    expect(tinyNegative.netInvestment).toBe("0.00000000");
    expect(tinyNegative.dilutedCost).toBe("0.00000000");
  });
});
