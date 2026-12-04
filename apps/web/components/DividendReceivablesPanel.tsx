"use client";

import { useEffect, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { dashboardKeys } from "../lib/dashboard-cache";
import { confirmReceivable,loadReceivables,queryReceipt,type DividendReceivable,type ReceiptWrite,type ReceivableStatus } from "../lib/receivable-api";
import { duplicateLedgerConflict, type DuplicateLedgerConflict } from "../lib/investment-api";
import { useSafeWrite } from "../lib/use-safe-write";
import { createRequestId } from "../lib/request-id";
import styles from "./PortfolioDialog.module.css";

const money=(value:string|null)=>value===null?"待核实":`¥${Number(value).toLocaleString("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:2})}`;
const today=()=>new Date(Date.now()+8*3600_000).toISOString().slice(0,10);
export function DividendReceivablesPanel({accountId,stockId,stocks=[],onStockChange,onChanged,disabled=false,onVerifyOpening,onDirtyChange}:{accountId:string|undefined;stockId?:string;stocks?:{stockId:string;name:string;symbol:string}[];onStockChange?:(stockId:string)=>void;onChanged:()=>Promise<void>|void;disabled?:boolean;onVerifyOpening:(stockId:string)=>void;onDirtyChange?:(dirty:boolean)=>void}){
  const [status,setStatus]=useState<ReceivableStatus>("all");
  const query=useInfiniteQuery({queryKey:[...dashboardKeys.all,"receivables",stockId??"",status],initialPageParam:null as string|null,
    queryFn:({pageParam,signal})=>loadReceivables(status,stockId,pageParam,signal),getNextPageParam:page=>page.nextCursor??undefined});
  const [editing,setEditing]=useState<DividendReceivable|null>(null),[amount,setAmount]=useState(""),[occurredOn,setDate]=useState(today),[note,setNote]=useState(""),[entryId,setEntryId]=useState("");
  const [duplicate, setDuplicate] = useState<{conflict: DuplicateLedgerConflict; payload: ReceiptWrite; message: string} | null>(null);
  const write=useSafeWrite<ReceiptWrite>(accountId,"receivable",{
    submit: confirmReceivable,
    query: queryReceipt,
    onCompleted: async () => {setEditing(null);setDuplicate(null);await onChanged();await query.refetch();},
    onRejected: (payload, rejection) => {
      const conflict = duplicateLedgerConflict(rejection);
      setDuplicate(conflict?.code === "duplicate_dividend_entry" ? {conflict, payload, message: rejection.error} : null);
    },
  });
  const choosingNew = entryId === "new";
  const selectedExistingReceipt = Boolean(entryId) && !choosingNew;
  const editingDirty = Boolean(editing && (amount || selectedExistingReceipt || note || occurredOn !== today()));
  const dirty = !write.pending && (Boolean(duplicate) || editingDirty);
  useEffect(() => {onDirtyChange?.(dirty);}, [dirty,onDirtyChange]);
  useEffect(()=>()=>onDirtyChange?.(false),[onDirtyChange]);
  const locked=disabled||write.busy||Boolean(write.pending);
  const rows=[...new Map((query.data?.pages.flatMap(page=>page.receivables)??[]).map(row=>[`${row.stockId}:${row.exDividendDate}`,row])).values()];
  const edit=(row:DividendReceivable)=>{setEditing(row);setAmount("");setDate(today());setNote("");setEntryId(row.existingEntries.length ? "" : "new");};
  return <section aria-label="分红应收与到账">
    <p className={styles.hint}>按登记日收盘持仓核算税前应收。派息日不会自动记账，请以券商实际到账为准确认；实收与税前金额的差额可能包含扣税。旧记录有到账流水时，可直接关联。</p>
    <div className={styles.toolbar}><div className={styles.actions}><label>股票 <select aria-label="应收股票" className={styles.filter} value={stockId??""} disabled={Boolean(editing||duplicate)||write.busy||Boolean(write.pending)} onChange={event=>onStockChange?.(event.target.value)}><option value="">全部股票</option>{stocks.map(stock=><option value={stock.stockId} key={stock.stockId}>{stock.name} · {stock.symbol}</option>)}</select></label><label>应收状态 <select aria-label="应收状态" className={styles.filter} value={status} disabled={Boolean(editing||duplicate)||write.busy||Boolean(write.pending)} onChange={event=>setStatus(event.target.value as ReceivableStatus)}>
      <option value="all">全部应收</option><option value="pending">待确认</option><option value="received">已到账</option><option value="difference">有差额</option><option value="unverified">待核实</option>
    </select></label></div><button type="button" className="outline-button" disabled={query.isFetching} onClick={()=>void query.refetch()}>刷新应收</button></div>
    {write.error&&write.error!==duplicate?.message&&<p className={styles.error} role="alert">{write.error}</p>}{write.notice&&<p className={styles.notice} role="status">{write.notice}</p>}
    {write.pending&&<div className={styles.notice} role="status"><p>{write.pending.name}的到账操作尚未确认结果，原内容已保留。{!write.persisted&&"浏览器暂存受限，请在确认前不要刷新或离开网页。"}</p>
      <div className={styles.actions}><button className="outline-button" type="button" disabled={write.busy} onClick={()=>void write.verify()}>查询到账保存结果</button><button className="outline-button" type="button" disabled={write.busy} onClick={()=>void write.retry()}>按原内容重试到账</button></div></div>}
    {duplicate && !write.pending && <div className={styles.notice} aria-label="核对已有到账" role="region">
      <p role="status"><strong>{duplicate.payload.name}已有同日同额的股息到账</strong>。请核对券商流水。同一次到账请选择关联。</p>
      <ul>{duplicate.conflict.entries.map((entry) => <li key={entry.id}>
        {entry.occurredOn} · {money(entry.amount ?? null)}{entry.note ? ` · ${entry.note}` : ""}
        {entry.canLink ? <button className="text-button" type="button" disabled={locked} onClick={() => {
          const {stockId, exDividendDate, name} = duplicate.payload;
          void write.execute({requestId: createRequestId(), stockId, exDividendDate, name, entryId: entry.id});
        }}>关联这笔已有到账</button> : " · 已关联其他分红"}
      </li>)}</ul>
      <p>券商确实有另一笔独立到账时，可以追加记录。</p>
      <div className={styles.actions}>
        <button className="outline-button" type="button" disabled={locked} onClick={() => setDuplicate(null)}>{editing ? "返回修改" : "关闭核对"}</button>
        <button className="outline-button" type="button" disabled={locked} onClick={() => void write.execute({...duplicate.payload, requestId: createRequestId(), confirmDuplicate: true})}>确认是另一笔独立到账</button>
      </div>
    </div>}
    {editing&&!duplicate&&<form className={styles.form} onSubmit={event=>{event.preventDefault();if(locked||!entryId)return;void write.execute({requestId:createRequestId(),stockId:editing.stockId,exDividendDate:editing.exDividendDate,name:editing.name,...(choosingNew?{amount,occurredOn,...(note.trim()?{note:note.trim()}: {})}:{entryId})});}}>
      <strong className={styles.wide}>{editing.name} · 确认分红到账</strong>
      {editing.existingEntries.length>0&&<label className={styles.wide}>到账方式<select aria-label="到账方式" required value={entryId} disabled={locked} onChange={event=>setEntryId(event.target.value)}><option value="">请选择关联已有到账或新增</option>{editing.existingEntries.map(entry=><option key={entry.id} value={entry.id}>关联 {entry.occurredOn} · {money(entry.amount)}{entry.note?` · ${entry.note}`:""}</option>)}<option value="new">新增另一笔独立到账</option></select></label>}
      {choosingNew?<><label>实际到账日期<input type="date" required value={occurredOn} min={editing.recordDate??undefined} max={today()} disabled={locked} onChange={event=>setDate(event.target.value)} /></label><label>实收金额（元）<input type="number" required min="0.01" step="0.01" inputMode="decimal" value={amount} disabled={locked} onChange={event=>setAmount(event.target.value)} /></label><label>到账备注<input type="text" maxLength={1000} value={note} disabled={locked} onChange={event=>setNote(event.target.value)} /></label><p className={`${styles.hint} ${styles.wide}`}>本次税前应收 {money(editing.expectedAmount)}，请填写实际收到的金额。到账时已扣的税不要再次登记为补扣税。</p></>:<p className={`${styles.hint} ${styles.wide}`}>已有同一次到账时，选择关联原流水。关联不会新增到账金额。</p>}
      <div className={`${styles.actions} ${styles.wide}`}><button className="outline-button" type="button" disabled={write.busy} onClick={()=>setEditing(null)}>取消确认</button><button className="primary-button" type="submit" disabled={locked||!entryId}>{write.busy?"保存中…":choosingNew?"确认实收并入账":"关联已有到账"}</button></div>
    </form>}
    {query.isPending?<p className={styles.empty} role="status">正在核算分红应收…</p>:rows.length?<ul className={styles.recordList}>{rows.map(row=><li className={styles.record} key={`${row.stockId}:${row.exDividendDate}`}>
      <div className={styles.recordHeader}><strong>{row.name} · {row.symbol}</strong><span className={styles.badge}>{row.statusLabel}</span></div>
      <div className={styles.recordMeta}><span>登记日 {row.recordDate??"未披露"}</span><span>除息日 {row.exDividendDate}</span><span>派息日 {row.paymentDate??"未披露"}</span></div>
      <div className={styles.recordMeta}><span>登记日持股 {row.eligibleShares===null?"待核实":`${Number(row.eligibleShares).toLocaleString("zh-CN")} 股`}</span><span>税前每股 ¥{row.perShare}</span><strong>税前应收 {money(row.expectedAmount)}</strong>{row.actualAmount!==null&&<span>实际到账 {money(row.actualAmount)} · {row.occurredOn}</span>}{row.difference!==null&&<span>实收减税前应收 {money(row.difference)}</span>}</div>
      {row.reason&&<p>{row.reason}</p>}
      <div className={styles.actions}>{row.sourceUrls.filter(url=>url.startsWith("https://")).slice(0,2).map(url=><a className={styles.source} href={url} key={url} target="_blank" rel="noopener noreferrer">分红来源 ↗</a>)}
        {row.status==="unverified"&&<button type="button" className="text-button" disabled={locked||Boolean(editing||duplicate)} onClick={()=>onVerifyOpening(row.stockId)}>查看期初持仓</button>}
        {row.canConfirm&&!row.entryId&&<button type="button" className="primary-button" disabled={locked||Boolean(editing||duplicate)} onClick={()=>edit(row)}>{row.existingEntries.length?"确认或关联到账":"确认到账"}</button>}
        {row.entryId&&<span className={styles.hint}>更正或作废请到“成交与到账”，状态会随有效流水更新。</span>}
      </div>
    </li>)}</ul>:!query.isError&&<p className={styles.empty}>暂无符合条件的分红应收。登记日或历史持仓不足时会标为待核实，不自动推测到账。</p>}
    {query.isError&&<div className={styles.error} role="alert">应收读取未成功，已加载记录会保留。<button type="button" className="text-button" onClick={()=>void(query.isFetchNextPageError?query.fetchNextPage():query.refetch())}>重新读取应收</button></div>}
    {query.hasNextPage&&<button type="button" className="outline-button" disabled={query.isFetching} onClick={()=>void query.fetchNextPage()}>加载更多应收</button>}
  </section>;
}
