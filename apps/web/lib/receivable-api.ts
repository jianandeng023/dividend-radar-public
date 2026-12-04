import { apiRequest } from "./api-client";
import type { LedgerRejection } from "./investment-api";

export interface DividendReceivable {
  stockId:string;symbol:string;name:string;exDividendDate:string;recordDate:string|null;paymentDate:string|null;
  perShare:string;eligibleShares:string|null;expectedAmount:string|null;
  status:"pending"|"received"|"difference"|"unverified";statusLabel:string;reason:string|null;
  entryId:string|null;actualAmount:string|null;occurredOn:string|null;difference:string|null;
  canConfirm:boolean;sourceUrls:string[];
  existingEntries:{id:string;occurredOn:string;amount:string;note:string|null}[];
}
export interface ReceiptWrite {
  requestId:string;stockId:string;exDividendDate:string;name:string;
  occurredOn?:string;amount?:string;note?:string;entryId?:string;
  confirmDuplicate?:true;
}
export type ReceivableStatus="all"|DividendReceivable["status"];
export function loadReceivables(status:ReceivableStatus,stockId:string|undefined,cursor:string|null,signal?:AbortSignal){
  const params=new URLSearchParams({status});if(stockId)params.set("stockId",stockId);if(cursor)params.set("cursor",cursor);
  return apiRequest<{receivables:DividendReceivable[];nextCursor:string|null}>(`/api/investments/receivables?${params}`,"GET",undefined,{signal});
}
export function confirmReceivable(input:ReceiptWrite){
  const {stockId,exDividendDate,name: _name,...body}=input;
  return apiRequest(`/api/investments/receivables/${encodeURIComponent(stockId)}/${encodeURIComponent(exDividendDate)}/confirm`,"POST",body);
}
export function queryReceipt(requestId:string){
  return apiRequest<{status:"completed"|"unknown"}|{status:"rejected";rejection:LedgerRejection}>(`/api/investments/receivables/requests/${encodeURIComponent(requestId)}`);
}
