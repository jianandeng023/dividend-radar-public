"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Decimal } from "decimal.js";
import { openingBalanceSchema } from "@dividend-radar/contracts/investments";
import { createRequestId } from "../lib/request-id";
import { loadOpeningBalance, loadOpeningHistory, queryOpeningRequest, saveOpeningBalance, type OpeningBalance, type OpeningWritePayload } from "../lib/opening-api";
import { useSafeWrite } from "../lib/use-safe-write";
import { dashboardKeys } from "../lib/dashboard-cache";
import { formatFullDateTime } from "../lib/time-format";
import styles from "./PortfolioDialog.module.css";

interface Props {
  accountId: string | undefined;
  opening: OpeningBalance;
  onChanged: () => Promise<void>;
  onBusyChange?: (locked: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
  disabled?: boolean;
}
interface Draft { shares: string; averageCost: string; targetAmount: string; openingAsOf: string; reason: string; revision: number; }
const draftOf=(opening: OpeningBalance):Draft=>({shares:opening.sharesExact??String(opening.shares),averageCost:opening.averageCostExact===null?"":opening.averageCostExact??(opening.averageCost===null?"":String(opening.averageCost)),
  targetAmount:opening.targetAmountExact===null?"":opening.targetAmountExact??(opening.targetAmount===null?"":String(opening.targetAmount)),openingAsOf:opening.openingAsOf?.slice(0,10)??"",reason:"",revision:opening.revision??0});
const amount=(value:number|null)=>value===null?"未记录":`¥${value.toLocaleString("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:8})}`;
const historyShares=(value:OpeningBalance|null)=>value?new Decimal(value.sharesExact??value.shares).toFixed():"未设置";
const historyCost=(value:OpeningBalance|null)=>!value||value.averageCost===null?"未记录":`¥${new Decimal(value.averageCostExact??value.averageCost).toFixed()}`;
const historyDate=(value:OpeningBalance|null)=>!value?"未设置":value.openingAsOf?`${value.openingAsOf.slice(0,10)} 收盘`:value.shares===0?"零期初，无指定日期":"日期未核实";

/** Opening is an end-of-day baseline, never inferred from the current position. */
export function OpeningBalancePanel({accountId,opening,onChanged,onBusyChange,onDirtyChange,disabled=false}:Props) {
  const [editing,setEditing]=useState(false);
  const [expanded,setExpanded]=useState(false);
  const [draft,setDraft]=useState(()=>draftOf(opening));
  const [confirmed,setConfirmed]=useState(false);
  const [validationError,setValidationError]=useState<string|null>(null);
  const [historyOpen,setHistoryOpen]=useState(false);
  const [requiresReload,setRequiresReload]=useState(false);
  const [reloading,setReloading]=useState(false);
  const [reloaded,setReloaded]=useState<OpeningBalance|null>(null);
  const baseline=reloaded??opening;
  const queryClient=useQueryClient();
  const history=useInfiniteQuery({
    queryKey:[...dashboardKeys.all,"opening-history",opening.stockId,opening.revision],
    queryFn:({pageParam,signal})=>loadOpeningHistory(opening.stockId,pageParam,signal),
    initialPageParam:null as string|null,
    getNextPageParam:page=>page.nextCursor??undefined,
    enabled:historyOpen&&Boolean(accountId),
  });
  const changes=[...new Map((history.data?.pages.flatMap(page=>page.changes)??[]).map(change=>[change.id,change])).values()];
  const safe=useSafeWrite<OpeningWritePayload>(accountId,"opening",{
    submit:saveOpeningBalance,query:queryOpeningRequest,
    onCompleted:async(payload)=>{setEditing(false);setConfirmed(false);setReloaded(null);try{await onChanged();}finally{await queryClient.resetQueries({queryKey:[...dashboardKeys.all,"opening-history",payload.stockId]});}},
    onRejected:()=>{setEditing(false);setConfirmed(false);setExpanded(true);setRequiresReload(true);},
  });
  const locked=disabled||reloading||safe.busy||Boolean(safe.pending)||!accountId;
  const initial=draftOf(baseline);
  const dirty=editing&&!safe.pending&&(confirmed||Boolean(draft.reason.trim())||(["shares","averageCost","targetAmount","openingAsOf"] as const).some(key=>draft[key]!==initial[key]));
  const dirtyCallback=useRef(onDirtyChange);
  useEffect(()=>{dirtyCallback.current=onDirtyChange;},[onDirtyChange]);
  useEffect(()=>()=>{dirtyCallback.current?.(false);},[]);
  useEffect(()=>{onBusyChange?.(safe.busy||Boolean(safe.pending));},[safe.busy,safe.pending,onBusyChange]);
  useEffect(()=>{onDirtyChange?.(dirty);},[dirty,onDirtyChange]);
  const start=(value:OpeningBalance)=>{setDraft(draftOf(value));setConfirmed(false);setValidationError(null);setExpanded(true);setEditing(true);};
  const reload=async()=>{
    setReloading(true);setValidationError(null);
    try {
      const latest=await loadOpeningBalance(opening.stockId);
      if(!latest)throw new Error("当前股票的期初已不可用，请刷新持仓列表。");
      safe.clearFeedback();setReloaded(latest);setRequiresReload(false);start(latest);
    }catch(error){setValidationError(error instanceof Error?error.message:"暂时无法读取最新期初，请重试。");}
    finally{setReloading(false);}
  };
  const submit=(event:FormEvent)=>{
    event.preventDefault();if(locked||!confirmed)return;
    const parsed=openingBalanceSchema.safeParse({requestId:createRequestId(),revision:draft.revision,shares:draft.shares.trim(),
      averageCost:draft.averageCost.trim()||null,targetAmount:draft.targetAmount.trim()||null,
      openingAsOf:draft.openingAsOf||null,reason:draft.reason.trim()});
    if(!parsed.success){setValidationError(parsed.error.issues[0]?.message??"请核对期初资料");return;}
    setValidationError(null);void safe.execute({...parsed.data,stockId:opening.stockId});
  };
  const today=new Date(Date.now()+8*60*60*1000).toISOString().slice(0,10);
  return <section className={styles.section} aria-label="期初持仓管理">
    {baseline.needsDateVerification&&<p className={styles.notice} role="status">期初日期尚未核实。请根据自己的持仓记录确认截至日期，系统不会推测；此前登记日的应收分红可能无法核实。</p>}
    <details open={expanded||Boolean(safe.pending)} onToggle={event=>setExpanded(event.currentTarget.open)}>
      <summary style={{cursor:"pointer",paddingBlock:10,fontWeight:600}}>期初持仓{opening.name?` · ${opening.name}`:opening.symbol?` · ${opening.symbol}`:""} · {safe.pending?"保存结果待确认":baseline.openingAsOf?`截至 ${baseline.openingAsOf.slice(0,10)} 收盘`:baseline.shares>0?"日期待核实":"从零持仓开始"}</summary>
      <p className={styles.hint}>期初是该日收盘时的股数和买入均价。后续流水必须晚于该日；修改后会按有效流水重新计算，已有成交不会被删除。</p>
      <div className={styles.recordMeta}><span>期初 {baseline.shares.toLocaleString("zh-CN",{maximumFractionDigits:4})} 股</span><span>买入均价 {amount(baseline.averageCost)}</span></div>
      {safe.error&&<p className={styles.error} role="alert">{safe.error}</p>}
      {safe.notice&&<p className={styles.notice} role="status">{safe.notice}</p>}
      {safe.pending&&<div className={styles.notice} role="status">
        <p>上一次期初修改尚未确认结果，原内容已保留。请先查询，或按原内容重试，确认前请勿另行修改。</p>
        <p>待确认：{safe.pending.shares} 股 · {safe.pending.openingAsOf?`截至 ${safe.pending.openingAsOf} 收盘`:"零期初，未指定日期"} · 原因：{safe.pending.reason}</p>
        {!safe.persisted&&<p>浏览器无法持久暂存，请在确认结果前不要刷新或离开网页。</p>}
        <div className={styles.actions}><button type="button" className="outline-button" disabled={safe.busy} onClick={()=>void safe.verify()}>查询期初保存结果</button><button type="button" className="outline-button" disabled={safe.busy} onClick={()=>void safe.retry()}>按原内容重试期初</button></div>
      </div>}
      {editing&&!safe.pending?<form className={styles.form} onSubmit={submit}>
        <label>期初股数（股）<input aria-label="期初股数（股）" type="number" min="0" max="999999999999.9999" step="0.0001" inputMode="decimal" required disabled={locked} value={draft.shares} onChange={event=>setDraft({...draft,shares:event.target.value})} /></label>
        <label>期初买入均价（元/股，选填）<input aria-label="期初买入均价（元/股，选填）" type="number" min="0" max="999999999999.99999999" step="0.00000001" inputMode="decimal" disabled={locked} value={draft.averageCost} onChange={event=>setDraft({...draft,averageCost:event.target.value})} /></label>
        <label>期初截至日期（当日收盘）<input aria-label="期初截至日期（当日收盘）" type="date" required={Number(draft.shares)>0} max={today} disabled={locked} value={draft.openingAsOf} onChange={event=>setDraft({...draft,openingAsOf:event.target.value})} /></label>
        <label>目标金额（元，选填）<input type="number" min="0" max="999999999999.99" step="0.01" inputMode="decimal" disabled={locked} value={draft.targetAmount} onChange={event=>setDraft({...draft,targetAmount:event.target.value})} /></label>
        <label className={styles.wide}>修改原因或核对依据<textarea aria-label="期初修改原因" required minLength={2} maxLength={500} rows={2} disabled={locked} value={draft.reason} onChange={event=>setDraft({...draft,reason:event.target.value})} placeholder="例如：根据某日收盘持仓核实期初" /></label>
        <label className={styles.wide} style={{display:"flex",alignItems:"start"}}><input type="checkbox" style={{width:18,minHeight:18,marginTop:3,flex:"0 0 auto"}} checked={confirmed} disabled={locked} onChange={event=>setConfirmed(event.target.checked)} /><span>我已核对该日收盘快照，该日及以前的成交已包含在期初，不再重复计入。</span></label>
        {validationError&&<p className={`${styles.error} ${styles.wide}`} role="alert">{validationError}</p>}
        <div className={`${styles.actions} ${styles.wide}`}><button type="button" className="outline-button" disabled={safe.busy} onClick={()=>setEditing(false)}>取消修改期初</button><button type="submit" className="primary-button" disabled={locked||!confirmed}>{safe.busy?"保存中…":"保存并重算持仓"}</button></div>
      </form>:!safe.pending&&(requiresReload?<>
        <p className={styles.hint}>原请求未写入，其他记账操作已解锁。重新读取期初后可按最新记录填写。</p>
        {validationError&&<p className={styles.error} role="alert">{validationError}</p>}
        <button type="button" className="outline-button" disabled={locked} onClick={()=>void reload()}>{reloading?"读取中…":"重新读取期初"}</button>
      </>:<button type="button" className="outline-button" disabled={locked} onClick={()=>start(baseline)}>{baseline.needsDateVerification?"核实期初日期":"修改期初持仓"}</button>)}
      <details onToggle={event=>setHistoryOpen(event.currentTarget.open)} style={{marginTop:14}}>
        <summary style={{cursor:"pointer",paddingBlock:10}}>期初变更历史</summary>
        {historyOpen&&<div aria-label="期初变更记录">
          <p className={styles.hint}>保留修改前后快照和原因，每次读取 20 条；历史记录仅用于核对。</p>
          {!accountId?<p className={styles.hint}>登录后可查看期初变更记录。</p>:history.isPending?<p className={styles.hint} role="status">正在读取期初变更记录…</p>:<>
            {changes.length>0?<ul className={styles.recordList}>{changes.map(change=><li className={styles.record} key={change.id}>
              <div className={styles.recordHeader}><strong>期初变更</strong><time dateTime={change.createdAt}>{formatFullDateTime(change.createdAt)}</time></div>
              <div className={styles.recordMeta}>
                <span>股数：{historyShares(change.previous)} → {historyShares(change.opening)} 股</span>
                <span>买入均价：{historyCost(change.previous)} → {historyCost(change.opening)}</span>
                <span>截至日期：{historyDate(change.previous)} → {historyDate(change.opening)}</span>
              </div>
              <p>原因：{change.reason}</p>
            </li>)}</ul>:!history.isError&&<p className={styles.hint}>暂无期初变更记录。</p>}
            {history.isError&&<div className={styles.error} role="alert">期初变更记录读取失败，已加载的记录仍保留。<button type="button" className="text-button" disabled={history.isFetching} onClick={()=>void(history.isFetchNextPageError?history.fetchNextPage():history.refetch())}>重新读取期初历史</button></div>}
            {history.hasNextPage&&!history.isError&&<button type="button" className="outline-button" disabled={history.isFetching} onClick={()=>void history.fetchNextPage()}>{history.isFetchingNextPage?"读取中…":"加载更多期初变更"}</button>}
          </>}
        </div>}
      </details>
    </details>
  </section>;
}
