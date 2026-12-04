"use client";

import { useState, type FormEvent } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Decimal } from "decimal.js";
import { calculateTradeAmount } from "@dividend-radar/core/ledger";
import { BookOpen, CalendarDays, Download, Plus, RefreshCw, Upload, Wallet } from "lucide-react";
import { Modal } from "./Modal";
import { ConfirmDialog } from "./ConfirmDialog";
import { PortfolioFollowDialog } from "./PortfolioFollowDialog";
import { DividendEvidencePanel, type DividendEvidenceView } from "./DividendEvidencePanel";
import { CostBasisHelp } from "./CostBasisHelp";
import { OpeningBalancePanel } from "./OpeningBalancePanel";
import { DividendReceivablesPanel } from "./DividendReceivablesPanel";
import { useFinancialPending } from "../lib/use-safe-write";
import { formatFullDateTime } from "../lib/time-format";
import {
  archiveInvestment, commitInvestmentImport, correctInvestment, downloadText, duplicateLedgerConflict, exportInvestments, loadInvestments,
  previewInvestmentImport, recordInvestment, voidInvestment, getInvestmentRequest, loadInvestmentEntries, ledgerWriteRejection,
  type DuplicateLedgerConflict, type EntryInput, type EntryKind, type ExportKind, type ImportPreview, type InvestmentEntry, type LedgerRejection,
} from "../lib/investment-api";
import { track } from "../lib/telemetry";
import { createRequestId } from "../lib/request-id";
import { loadPendingInvestment, storePendingInvestment, isPendingInvestmentPersisted, investmentResultUncertain, type PendingInvestment } from "../lib/pending-investment";
import { dashboardKeys } from "../lib/dashboard-cache";
import styles from "./PortfolioDialog.module.css";

interface PortfolioDialogProps {
  onClose: () => void;
  accountId?: string;
  onChanged: () => void | Promise<void>;
  initialStockId?: string;
  initialAlertId?: string;
  initialEntryKind?: EntryKind;
  initialTab?: WorkspaceTab;
  initialDividendView?: DividendEvidenceView;
}
type WorkspaceTab = "overview" | "records" | "receivables" | "dividends" | "data";
type WorkspaceView = { tab: WorkspaceTab; openingStockId?: string };
interface Draft { stockId: string; kind: EntryKind; occurredOn: string; shares: string; price: string; fee: string; amount: string; note: string; }
const entryLabels: Record<EntryKind, string> = {buy: "买入", sell: "卖出", dividend: "股息到账",share_adjustment:"送转股 / 股数调整",dividend_tax:"股息补扣税"};
const exportLabels: Record<ExportKind, string> = {positions: "持仓", watchlist: "自选分组", levels: "买入档位", alerts: "提醒历史", entries: "成交与股息流水", dividends: "股息到账"};
const money = (value: number | null | undefined) => value == null ? "未知" : `¥${value.toLocaleString("zh-CN", {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
const unitPrice = (value: number | null | undefined) => value == null ? "未知" : `¥${value.toLocaleString("zh-CN", {minimumFractionDigits: 2, maximumFractionDigits: 8})}`;
const shares = (value: number | null) => value == null ? "—" : value.toLocaleString("zh-CN", {maximumFractionDigits: 4});
function beijingDate() {
  const parts = new Intl.DateTimeFormat("en-CA", {timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit"}).formatToParts(new Date());
  return ["year", "month", "day"].map((key) => parts.find((part) => part.type === key)?.value ?? "").join("-");
}
function newDraft(stockId = "", kind: EntryKind = "buy"): Draft {
  return {stockId, kind, occurredOn: beijingDate(), shares: "", price: "", fee: "0", amount: "", note: ""};
}
function draftFromEntry(input: EntryInput): Draft {
  return {...input, shares: input.shares ?? "", price: input.price ?? "", fee: input.fee ?? "0", amount: input.amount ?? "", note: input.note ?? ""};
}
function tradeAmountFor(draft: Draft): string {
  if (!["buy","sell"].includes(draft.kind) || !draft.shares.trim() || !draft.price.trim()) return "";
  try {
    return calculateTradeAmount(draft.shares, draft.price).toFixed(2, Decimal.ROUND_HALF_UP);
  } catch {
    return "";
  }
}
const messageOf = (error: unknown) => error instanceof Error ? error.message : "操作失败，请稍后重试";
const pendingRequestId = (operation: PendingInvestment) => operation.kind === "entry" ? operation.input.requestId : operation.requestId;

export function PortfolioDialog({onClose, accountId, onChanged, initialStockId, initialAlertId, initialEntryKind, initialTab, initialDividendView}: PortfolioDialogProps) {
  const [pendingWrite, setPendingWrite] = useState<PendingInvestment | null>(() => loadPendingInvestment(accountId));
  const [initialPendingId] = useState(() => pendingWrite ? pendingRequestId(pendingWrite) : null);
  const pendingEntry = pendingWrite?.kind === "entry" ? pendingWrite : null;
  const wantsEntry = Boolean(initialAlertId || (initialStockId && initialEntryKind));
  const financialPending=useFinancialPending(accountId);
  const [openingStockId,setOpeningStockId]=useState<string|null>(()=>financialPending.opening?.stockId??null);
  const [tab, setTab] = useState<WorkspaceTab>(() => {
    if (!wantsEntry && initialTab) return initialTab;
    if (pendingWrite?.kind === "import") return "data";
    return pendingEntry || wantsEntry ? "records" : "overview";
  });
  const [draft, setDraft] = useState<Draft>(() => pendingEntry ? draftFromEntry(pendingEntry.input) : newDraft(initialStockId, initialAlertId ? "buy" : initialEntryKind));
  const [requestId, setRequestId] = useState(() => pendingEntry?.input.requestId ?? createRequestId());
  const [alertId, setAlertId] = useState(pendingEntry ? pendingEntry.input.alertId : initialAlertId);
  const [dirty, setDirty] = useState(Boolean(pendingEntry));
  const [correcting, setCorrecting] = useState<{id: string; reason: string} | null>(pendingEntry?.correction ?? null);
  const [duplicate, setDuplicate] = useState<DuplicateLedgerConflict | null>(null);
  const [duplicateConfirmed, setDuplicateConfirmed] = useState(false);
  const [showForm, setShowForm] = useState(Boolean(pendingEntry || (!pendingWrite && wantsEntry)));
  const [stockFilter, setStockFilter] = useState(pendingEntry?.input.stockId ?? initialStockId ?? "");
  const [positionFilter, setPositionFilter] = useState<"held" | "all" | "archived">("held");
  const [entryFilter, setEntryFilter] = useState<"all" | EntryKind>("all");
  const [showVoided, setShowVoided] = useState(false);
  const [openingDirty,setOpeningDirty]=useState(false),[receiptDirty,setReceiptDirty]=useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [following, setFollowing] = useState<{stockId: string; name: string} | null>(null);
  const [discard, setDiscard] = useState<false | "close" | "form" | WorkspaceView>(false);
  const [voiding, setVoiding] = useState<{entry: InvestmentEntry; correction: boolean; reason: string} | null>(null);
  const [csv, setCsv] = useState(pendingWrite?.kind === "import" ? pendingWrite.csv : "");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [importId, setImportId] = useState(() => pendingWrite?.kind === "import" ? pendingWrite.requestId : createRequestId());
  const [importConfirmed, setImportConfirmed] = useState(false);
  const hasDraft = tab === "records" ? dirty && !pendingEntry
    : tab === "overview" ? openingDirty
    : tab === "receivables" ? receiptDirty
    : tab === "data" && Boolean(csv.trim()) && pendingWrite?.kind !== "import";
  const investment = useQuery({queryKey: [...dashboardKeys.all, "investments"], queryFn: ({signal}) => loadInvestments(signal)});
  const queryClient=useQueryClient();
  const entriesQuery=useInfiniteQuery({
    queryKey:[...dashboardKeys.all,"investment-entries",stockFilter,entryFilter,showVoided],
    queryFn:({pageParam,signal})=>loadInvestmentEntries({stockId:stockFilter||undefined,kind:entryFilter==="all"?undefined:entryFilter,showVoided},pageParam,signal),
    initialPageParam:null as string|null,
    getNextPageParam:(page)=>page.nextCursor??undefined,
    enabled:tab==="records",
  });
  const linkedBuyQuery = useQuery({
    queryKey: [...dashboardKeys.all, "investment-entries", "linked-buy", draft.stockId, alertId],
    queryFn: ({signal}) => loadInvestmentEntries({stockId: draft.stockId, kind: "buy", alertId}, null, signal),
    enabled: Boolean(alertId) && showForm && tab === "records" && !correcting,
  });
  const linkedBuys = alertId && !correcting ? (linkedBuyQuery.data?.entries ?? []).filter((entry) => entry.alertId === alertId && !entry.voidedAt) : [];
  const matchingEntries = duplicate?.entries ?? linkedBuys;
  const requiresDuplicateConfirmation = Boolean(duplicate) || linkedBuys.length > 0;
  const data = investment.data;
  const tradeAmount = tradeAmountFor(draft);
  const draftOpening=data?.opening.find(opening=>opening.stockId===draft.stockId);
  const firstEntryDay=draftOpening?.openingAsOf?new Date(Date.parse(`${draftOpening.openingAsOf.slice(0,10)}T00:00:00Z`)+86400_000).toISOString().slice(0,10):undefined;
  const writeLocked = Boolean(busy) || Boolean(pendingWrite)||Boolean(financialPending.opening)||Boolean(financialPending.receivable)||openingDirty||receiptDirty;
  const [pendingPersisted, setPendingPersisted] = useState(() => Boolean(pendingWrite) && isPendingInvestmentPersisted(accountId));
  const rememberWrite = (value: PendingInvestment | null) => { setPendingWrite(value); setPendingPersisted(storePendingInvestment(accountId, value)); };
  const clearOwnWrite = (operation: PendingInvestment) => {
    const current = loadPendingInvestment(accountId);
    if (!current || pendingRequestId(current) !== pendingRequestId(operation)) return false;
    rememberWrite(null);
    return true;
  };
  const resetDuplicate = () => {setDuplicate(null); setDuplicateConfirmed(false);};
  const replaceCsv = (value: string) => {
    setCsv(value); setPreview(null); setImportConfirmed(false); setImportId(createRequestId());
  };
  const setField = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => ({...current, [key]: value}));
    setDirty(true);
    resetDuplicate();
  };
  const changed = async (success: string) => {
    setNotice(success);
    const refreshed = await investment.refetch();
    await queryClient.resetQueries({queryKey:[...dashboardKeys.all,"investment-entries"]});
    await queryClient.invalidateQueries({queryKey:[...dashboardKeys.all,"receivables"]});
    try { await onChanged(); } catch { setNotice(`${success}；看板暂未同步，请刷新后查看。`); }
    if (refreshed.isError) setNotice(`${success}；列表暂未同步，请点击刷新。`);
  };
  const perform = async (id: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(id); setError(null); setNotice(null);
    try { await action(); } catch (failure) {setError(messageOf(failure));} finally {setBusy(null);}
  };
  const startEntry = (stockId: string, kind: EntryKind) => {
    if (pendingWrite||financialPending.opening||financialPending.receivable) {setNotice("请先确认上一笔保存结果，再新增记录。"); return;}
    if (dirty) {setTab("records"); setNotice("请先保存或取消正在填写的记录，再新增另一条。"); return;}
    setDraft(newDraft(stockId, kind)); setRequestId(createRequestId()); setAlertId(undefined);
    resetDuplicate();
    setShowForm(true); setTab("records"); setError(null); setNotice(null);
  };
  const finishWrite = async (operation: PendingInvestment, imported?: number) => {
    if (!clearOwnWrite(operation)) return;
    if (initialEntryKind && initialStockId && initialPendingId === pendingRequestId(operation)) {
      setStockFilter(initialStockId); setTab("records");
    }
    if (operation.kind === "entry") {
      setDirty(false); setCorrecting(null); setShowForm(false); setAlertId(undefined); setRequestId(createRequestId());
      resetDuplicate();
      setDraft(newDraft(operation.input.stockId));
      track("investment_recorded", {kind: operation.input.kind, linkedAlert: Boolean(operation.input.alertId)});
      await changed(`${operation.correction ? "更正后的" : ""}${entryLabels[operation.input.kind]}记录已确认保存，持仓与汇总已更新${operation.input.alertId ? "，关联提醒已标记执行" : ""}。`);
    } else {
      replaceCsv("");
      track("positions_imported", {count: imported ?? 0});
      await changed(imported === undefined ? "期初持仓导入已确认完成。" : `已导入 ${imported} 行期初持仓。`);
    }
  };
  const rejectWrite = (operation: PendingInvestment, rejection: LedgerRejection) => {
    if (!clearOwnWrite(operation)) return;
    if (operation.kind === "entry") {
      const conflict = duplicateLedgerConflict(rejection);
      setDraft(draftFromEntry(operation.input));
      setAlertId(operation.input.alertId);
      setCorrecting(operation.correction);
      setDuplicate(conflict);
      setDuplicateConfirmed(false);
      setRequestId(createRequestId());
      setDirty(true);
      setShowForm(true);
      setTab("records");
      if (conflict) return;
    }
    setError(rejection.error);
  };
  const submitWrite = async (operation: PendingInvestment, retrying = false) => {
    rememberWrite(operation);
    try {
      if (operation.kind === "entry") {
        if (operation.correction) await correctInvestment(operation.correction.id, operation.input, operation.correction.reason);
        else await recordInvestment(operation.input);
        await finishWrite(operation);
      } else {
        const result = await commitInvestmentImport(operation.csv, operation.requestId);
        await finishWrite(operation, result.imported);
      }
    } catch (failure) {
      // An uncertain result keeps the exact request, including its id, for reconciliation.
      const rejection = ledgerWriteRejection(failure);
      if (rejection) { rejectWrite(operation, rejection); return; }
      if (!retrying && !investmentResultUncertain(failure)) clearOwnWrite(operation);
      throw failure;
    }
  };
  const queryWriteResult = () => void perform("query-write", async () => {
    if (!pendingWrite) return;
    const result = await getInvestmentRequest(pendingRequestId(pendingWrite), pendingWrite.kind);
    if (result.status === "completed") await finishWrite(pendingWrite, result.imported);
    else if (result.status === "rejected") rejectWrite(pendingWrite, result.rejection);
    else setNotice("暂未查到完成结果，后台可能仍在处理。请稍后查询，或按原内容重试；不会重复入账。");
  });
  const saveEntry = (event: FormEvent) => {
    event.preventDefault();
    if (pendingWrite || (requiresDuplicateConfirmation && !duplicateConfirmed)) return;
    const input: EntryInput = {requestId, stockId: draft.stockId, kind: draft.kind, occurredOn: draft.occurredOn,
      ...(["dividend","dividend_tax"].includes(draft.kind) ? {amount: draft.amount} : draft.kind==="share_adjustment"?{shares:draft.shares}:{shares: draft.shares, price: draft.price, fee: draft.fee || "0"}),
      ...(draft.note.trim() ? {note: draft.note.trim()} : {}), ...(alertId ? {alertId} : {}),
      ...(requiresDuplicateConfirmation && duplicateConfirmed ? {confirmDuplicate: true} : {})};
    void perform("save-entry", () => submitWrite({kind: "entry", input, correction: correcting}));
  };
  const voidEntry = (event: FormEvent) => {
    event.preventDefault();
    if (!voiding) return;
    const target = voiding;
    if (target.correction) {
      resetDuplicate();
      setDraft({stockId: target.entry.stockId, kind: target.entry.kind, occurredOn: target.entry.occurredOn.slice(0,10),
        shares: target.entry.shares?.toString() ?? "", price: target.entry.price?.toString() ?? "", fee: String(target.entry.fee),
        amount: target.entry.amount?.toString() ?? "", note: target.entry.note ?? ""});
      setCorrecting({id: target.entry.id, reason: target.reason.trim()});
      setRequestId(createRequestId()); setAlertId(target.entry.alertId ?? undefined); setDirty(true); setShowForm(true); setTab("records"); setVoiding(null);
      setNotice("请修改预填内容并保存。保存成功后才会替换原记录、更新持仓；取消填写会保留原记录。");
      return;
    }
    void perform("void-entry", async () => {
      await voidInvestment(target.entry.id, target.reason.trim());
      setVoiding(null);
      await changed("记录已作废，持仓与汇总已重新计算。原记录和作废原因仍可查看。");
    });
  };
  const discardForm = () => {setShowForm(false); setDirty(false); setCorrecting(null); setAlertId(undefined); setDraft(newDraft(draft.stockId)); resetDuplicate();};
  const applyView = (view: WorkspaceView) => {
    setTab(view.tab);
    if (view.openingStockId) setOpeningStockId(view.openingStockId);
  };
  const changeView = (view: WorkspaceView) => {
    if (busy === "read-import" || busy === "preview-import") return;
    if (view.tab === tab && (!view.openingStockId || view.openingStockId === openingStockId)) return;
    if (hasDraft) setDiscard(view);
    else applyView(view);
  };
  const close = () => {
    if (busy) return;
    if (hasDraft) setDiscard("close");
    else onClose();
  };
  const confirmDiscard = () => {
    if (!discard) return;
    setDiscard(false);
    if (discard === "close") {onClose(); return;}
    setError(null); setNotice(null);
    if (discard === "form" || tab === "records") discardForm();
    if (tab === "data") replaceCsv("");
    if (typeof discard === "object") applyView(discard);
  };
  const visiblePositions = data?.positions.filter((position) => (!stockFilter || position.stockId === stockFilter)
    && (positionFilter === "archived" ? position.archived : !position.archived && (positionFilter === "all" || position.shares > 0))) ?? [];
  const visibleEntries = [...new Map((entriesQuery.data?.pages.flatMap(page=>page.entries)??[]).map(entry=>[entry.id,entry])).values()];
  const filteredSelect = <label>股票 <select className={styles.filter} value={stockFilter} disabled={writeLocked} onChange={(event) => setStockFilter(event.target.value)} aria-label="筛选持仓和流水股票">
    <option value="">全部股票</option>{data?.positions.map((position) => <option key={position.stockId} value={position.stockId}>{position.name} · {position.symbol}</option>)}
  </select></label>;

  return <>
    <Modal title="持仓与股息" titleId="portfolio-workspace-title" kicker="投资记录" panelClassName={styles.panel} onClose={close} closeDisabled={Boolean(busy)}>
      <div className={styles.root}>
        <nav className={styles.tabs} aria-label="持仓工作台">
          {([["overview", "持仓总览", Wallet], ["records", "成交与到账", BookOpen], ["receivables","应收股息",CalendarDays], ["dividends", "分红资料", CalendarDays], ["data", "导入与导出", Upload]] as const).map(([id,label,Icon]) => <button type="button" key={id} aria-pressed={tab === id} onClick={() => changeView({tab:id})}><Icon size={16} />{label}</button>)}
        </nav>
        {error && <p className={styles.error} role="alert">{error}</p>}
        {notice && <p className={styles.notice} role="status">{notice}</p>}
        {financialPending.opening&&<div className={styles.notice} role="status">期初持仓有保存结果待确认。<button className="text-button" type="button" onClick={()=>changeView({tab:"overview",openingStockId:financialPending.opening!.stockId})}>查看期初保存结果</button></div>}
        {financialPending.receivable&&tab!=="receivables"&&<div className={styles.notice} role="status">分红到账有保存结果待确认。<button className="text-button" type="button" onClick={()=>changeView({tab:"receivables"})}>查看到账保存结果</button></div>}
        {pendingWrite && !busy && <div className={styles.notice} role="status">
          <p>上一次{pendingWrite.kind === "entry" ? "记录保存" : "期初导入"}尚未确认结果。原内容已保留，请先确认，避免重复新建。{pendingPersisted ? "关闭后可回到这里继续查询。" : "浏览器未能持久暂存；关闭弹窗可继续，但请在确认结果前不要刷新或离开网页。"}</p>
          <div className={styles.actions}>
            <button type="button" className="outline-button" onClick={queryWriteResult}>查询保存结果</button>
            <button type="button" className="outline-button" onClick={() => void perform("retry-write", () => submitWrite(pendingWrite, true))}>按原内容重试</button>
          </div>
        </div>}
        {tab === "dividends" ? <DividendEvidencePanel initialStockId={initialStockId} initialView={initialDividendView} /> : tab==="receivables"?<DividendReceivablesPanel accountId={accountId} stockId={stockFilter||undefined} stocks={data?.positions??[]} onStockChange={setStockFilter} disabled={Boolean(pendingWrite)||Boolean(financialPending.opening)||dirty} onDirtyChange={setReceiptDirty} onChanged={()=>changed("分红到账已确认，持仓与股息汇总已更新。")} onVerifyOpening={stockId=>changeView({tab:"overview",openingStockId:stockId})} /> : investment.isPending ? <p className={styles.empty} role="status">正在读取投资记录…</p> : investment.isError && !data ? <div className={styles.error} role="alert">暂时无法读取投资记录。<button className="text-button" type="button" onClick={() => void investment.refetch()}>重试</button></div> : data && <>
          {tab === "overview" && <>
            <p className={styles.hint}>汇总包含全部持仓，筛选只影响下方列表。股息估算基于当前持仓和历史分红，实际到账另行记录。</p>
            <CostBasisHelp />
            {data.opening.some(opening=>opening.needsDateVerification)&&<p className={styles.notice} role="status">部分旧期初持仓尚未核实截至日期。请使用每只股票的“期初”入口补充，核实后才能可靠计算登记日应收。</p>}
            {openingStockId&&data.opening.find(opening=>opening.stockId===openingStockId)&&<OpeningBalancePanel key={openingStockId} accountId={accountId} opening={{...data.opening.find(opening=>opening.stockId===openingStockId)!,name:data.positions.find(position=>position.stockId===openingStockId)?.name}} onChanged={()=>changed("期初持仓已保存，全部有效流水已重新计算。")} disabled={Boolean(pendingWrite)||Boolean(financialPending.receivable)||Boolean(busy)||dirty} onDirtyChange={setOpeningDirty} />}
            <div className={styles.metrics}>
              {([ ["持仓市值（已知行情）", data.summary.marketValue], ["已知持仓买入成本", data.summary.costValue], ["按买入均价浮盈亏", data.summary.unrealizedPnl], ["已知已实现盈亏", data.summary.realizedPnl], ["预计年度股息（税前）", data.summary.estimatedAnnualDividend], ["累计股息净到账", data.summary.receivedDividends] ] as const).map(([label,value]) => <div key={label} className={styles.metric}><span>{label}</span><strong>{money(value)}</strong></div>)}
            </div>
            {(data.summary.unknownCostCount > 0 || data.summary.missingQuoteCount > 0 || data.summary.missingDividendCount > 0 || data.summary.unknownRealizedCount > 0) && <p className={styles.notice}>{data.summary.unknownCostCount} 只股票成本未知，{data.summary.missingQuoteCount} 只股票缺少行情，{data.summary.missingDividendCount} 只缺少分红估算，{data.summary.unknownRealizedCount} 只已实现盈亏不可核实；未知部分未计入对应合计。</p>}
            <div className={styles.toolbar}><div className={styles.actions}>{filteredSelect}<select className={styles.filter} aria-label="持仓列表范围" value={positionFilter} onChange={(event) => setPositionFilter(event.target.value as typeof positionFilter)}><option value="held">当前持仓</option><option value="all">关注及未归档股票</option><option value="archived">已归档</option></select></div><div className={styles.actions}><button className="outline-button" type="button" disabled={Boolean(busy) || investment.isFetching} onClick={() => void investment.refetch()}><RefreshCw size={14} />刷新</button><button className="primary-button" type="button" disabled={writeLocked || !data.positions.length} onClick={() => startEntry(stockFilter || data.positions[0]?.stockId || "", "buy")}><Plus size={15} />记录成交</button></div></div>
            {visiblePositions.length ? <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>股票</th><th>持有 / 成本</th><th>现价 / 市值</th><th>浮盈亏 / 已实现</th><th>预计年股息 / 已到账</th><th>仓位</th><th>操作</th></tr></thead><tbody>{visiblePositions.map((position) => <tr key={position.stockId}>
              <td data-label="股票"><strong>{position.name}</strong><small>{position.symbol}.{position.exchange}{position.archived ? " · 已归档" : !position.watched ? " · 已取消自选" : ""}</small></td>
              <td data-label="持有 / 成本"><strong className={styles.numeric}>{shares(position.shares)} 股</strong><small>{position.shares <= 0 ? "平均：已清仓" : position.sellAdjustedCost === undefined ? "平均：待更新" : position.sellAdjustedCost === null ? "平均：待核实" : `平均 ${unitPrice(position.sellAdjustedCost)} / 股`}</small><small>买入均价 {unitPrice(position.averageCost)} / 股</small><small>累计净投入 {money(position.netInvestment)}</small></td>
              <td data-label="现价 / 市值"><strong className={styles.numeric}>{money(position.price)}</strong><small>{money(position.marketValue)}</small><small>{position.quotedAt ? formatFullDateTime(position.quotedAt) : "暂无行情时间"}</small></td>
              <td data-label="浮盈亏 / 已实现"><strong className={styles.numeric}>{money(position.unrealizedPnl)}</strong><small>已实现 {money(position.realizedPnl)}</small></td>
              <td data-label="预计年股息 / 已到账"><strong className={styles.numeric}>{money(position.estimatedAnnualDividend)}</strong><small>净到账 {money(position.receivedDividends)}</small>{Boolean(position.dividendTax)&&<small>另补扣税 {money(position.dividendTax)}</small>}</td>
              <td data-label="市值占比">{position.weight === null ? "未知" : `${(position.weight * 100).toFixed(1)}%`}</td>
              <td data-label="操作"><div className={styles.actions}><button type="button" className="text-button" disabled={Boolean(pendingWrite)||Boolean(financialPending.receivable)||Boolean(busy)||dirty||Boolean(financialPending.opening&&financialPending.opening.stockId!==position.stockId)} onClick={()=>changeView({tab:"overview",openingStockId:position.stockId})}>期初</button>{!position.watched && <button type="button" className="text-button" disabled={writeLocked} onClick={() => setFollowing({stockId: position.stockId, name: position.name})}>重新加入自选</button>}<button type="button" className="text-button" disabled={writeLocked} onClick={() => startEntry(position.stockId, "buy")}>买入</button><button type="button" className="text-button" disabled={writeLocked || position.shares <= 0} onClick={() => startEntry(position.stockId, "sell")}>卖出</button><button type="button" className="text-button" disabled={writeLocked} onClick={() => startEntry(position.stockId, "dividend")}>到账</button><button type="button" className="text-button" disabled={writeLocked} onClick={() => void perform(`archive:${position.stockId}`, async () => {await archiveInvestment(position.stockId, !position.archived); await changed(position.archived ? "已恢复显示。" : "已归档。持仓和全部流水已保留。");})}>{position.archived ? "恢复" : "归档"}</button></div></td>
            </tr>)}</tbody></table></div> : <p className={styles.empty}>此范围暂无持仓。可切换到“关注及未归档股票”记录第一笔买入，或在导入页录入期初持仓。</p>}
          </>}
          {tab === "records" && <>
            <div className={styles.toolbar}><h3>记录实际成交与股息到账</h3><button className="outline-button" type="button" disabled={writeLocked || !data.positions.length} onClick={() => startEntry(stockFilter || data.positions[0]?.stockId || "", "buy")}><Plus size={14} />新增记录</button></div>
            <p className={styles.hint}>现有持仓作为期初余额，请仅记录期初之后的新成交，避免重复计入以前的买入。填写实际发生的日期、数量与价格；股息到账单独累计。</p>
            {showForm && <form className={styles.form} onSubmit={saveEntry}>
              {correcting && <p className={`${styles.notice} ${styles.wide}`}>正在更正原记录。原因：{correcting.reason}。保存后保留原记录及替代关系供追溯。</p>}
              {data.opening.find((position) => position.stockId === draft.stockId && position.shares > 0) && <p className={`${styles.hint} ${styles.wide}`}>该股票已有期初持仓 {shares(data.opening.find((position) => position.stockId === draft.stockId)!.shares)} 股，本次成交会在此基础上计算。</p>}
              {draftOpening?.openingAsOf&&<p className={`${styles.hint} ${styles.wide}`}>期初截至 {draftOpening.openingAsOf} 收盘，本条记录日期必须晚于该日。</p>}
              {draftOpening?.needsDateVerification&&<p className={`${styles.notice} ${styles.wide}`}>该股票旧期初日期尚未核实，请核对后仅录入期初之后的实际记录。</p>}
              {alertId && <p className={`${styles.notice} ${styles.wide}`}>本次买入关联原提醒。保存成功后提醒标为“已执行”，请核对实际成交信息。</p>}
              {requiresDuplicateConfirmation && <div className={`${styles.notice} ${styles.wide}`} role="status">
                <strong>{draft.kind === "buy" ? "这条提醒已有成交" : "已有同日同额的股息到账"}</strong>
                <ul>{matchingEntries.map((entry) => <li key={entry.id}>{entry.occurredOn.slice(0, 10)} · {draft.kind === "buy"
                  ? `${shares(entry.shares == null ? null : Number(entry.shares))} 股 × ${unitPrice(entry.price == null ? null : Number(entry.price))}`
                  : money(entry.amount == null ? null : Number(entry.amount))}{entry.note ? ` · ${entry.note}` : ""}</li>)}</ul>
                <p>请核对券商流水。只有发生了另一笔独立{draft.kind === "buy" ? "成交" : "到账"}时才继续保存。</p>
              </div>}
              <label>股票<select aria-label="股票" required value={draft.stockId} disabled={writeLocked || Boolean(alertId) || Boolean(correcting)} onChange={(event) => setField("stockId", event.target.value)}><option value="">请选择股票</option>{data.positions.map((position) => <option key={position.stockId} value={position.stockId}>{position.name} · {position.symbol}</option>)}</select></label>
              <label>记录类型<select aria-label="记录类型" value={draft.kind} disabled={writeLocked || Boolean(alertId)} onChange={(event) => setField("kind", event.target.value as EntryKind)}><option value="buy">买入</option><option value="sell">卖出</option><option value="dividend">股息到账</option><option value="share_adjustment">送转股 / 股数调整</option><option value="dividend_tax">股息补扣税</option></select></label>
              <label>实际日期<input type="date" required value={draft.occurredOn} min={firstEntryDay} max={beijingDate()} disabled={writeLocked} onChange={(event) => setField("occurredOn", event.target.value)} /></label>
              {["dividend","dividend_tax"].includes(draft.kind) ? <label>{draft.kind==="dividend_tax"?"实际补扣税额（元）":"实际到账金额（元）"}<input type="number" required min="0.01" step="0.01" inputMode="decimal" value={draft.amount} disabled={writeLocked} onChange={(event) => setField("amount", event.target.value)} /></label> : draft.kind==="share_adjustment"?<><label>变动股数（股）<input type="number" required step="0.0001" inputMode="decimal" value={draft.shares} disabled={writeLocked} onChange={event=>setField("shares",event.target.value)} /></label><p className={`${styles.hint} ${styles.wide}`}>增加股数填正数，减少填负数。送转股保持总买入成本和现金投入不变，调整后必须仍有持股。请按实际生效日期记录。</p></>: <>
                <label>成交股数（股）<input type="number" required min="0.0001" step="0.0001" inputMode="decimal" value={draft.shares} disabled={writeLocked} onChange={(event) => setField("shares", event.target.value)} /></label>
                <label>成交价格（元 / 股）<input type="number" required min="0.00000001" step="0.00000001" inputMode="decimal" value={draft.price} disabled={writeLocked} onChange={(event) => setField("price", event.target.value)} /></label>
                <div className={styles.tradeAmount}>
                  <label htmlFor="trade-amount">成交金额（元）</label>
                  <input id="trade-amount" type="text" value={tradeAmount} placeholder="填写股数和价格后自动计算" readOnly aria-describedby="trade-amount-hint" />
                  <small id="trade-amount-hint">股数 × 单价，不含手续费</small>
                </div>
                <label>交易手续费（元）<input type="number" min="0" step="0.01" inputMode="decimal" value={draft.fee} disabled={writeLocked} onChange={(event) => setField("fee", event.target.value)} /></label>
              </>}
              <label className={styles.wide}>{["share_adjustment","dividend_tax"].includes(draft.kind)?"调整原因（必填）":"备注（选填）"}<textarea required={["share_adjustment","dividend_tax"].includes(draft.kind)} minLength={["share_adjustment","dividend_tax"].includes(draft.kind)?2:undefined} rows={2} maxLength={1000} value={draft.note} disabled={writeLocked} onChange={(event) => setField("note", event.target.value)} placeholder={draft.kind === "dividend" ? "例如：2025 年度末期分红，实际到账已扣税" : "记录执行原因或更正说明"} /></label>
              {draft.kind==="dividend_tax"&&<p className={`${styles.hint} ${styles.wide}`}>仅登记到账后另行补扣的股息税。实收金额中已扣的税不要再次登记；补扣税计入净股息与累计净投入，不改变买入均价。</p>}
              {requiresDuplicateConfirmation && <label className={`${styles.duplicateConfirmation} ${styles.wide}`}>
                <input type="checkbox" checked={duplicateConfirmed} disabled={writeLocked} onChange={(event) => setDuplicateConfirmed(event.target.checked)} />
                {draft.kind === "buy" ? "我确认这是同一提醒下的另一笔独立成交" : "我确认这是另一笔独立的股息到账"}
              </label>}
              <div className={`${styles.actions} ${styles.wide}`}><button className="outline-button" type="button" disabled={writeLocked} onClick={() => {if (dirty) setDiscard("form"); else discardForm();}}>取消填写</button><button className="primary-button" type="submit" disabled={writeLocked || (requiresDuplicateConfirmation && !duplicateConfirmed)}>{busy === "save-entry" ? "保存中…" : correcting ? "保存更正并更新持仓" : "保存并更新持仓"}</button></div>
            </form>}
            {!data.positions.length && <p className={styles.empty}>先在看板添加股票，或通过 CSV 导入期初持仓，再记录成交。</p>}
            <div className={styles.toolbar}><div className={styles.actions}>{filteredSelect}<select className={styles.filter} aria-label="流水类型" value={entryFilter} onChange={(event) => setEntryFilter(event.target.value as typeof entryFilter)}><option value="all">全部类型</option>{Object.entries(entryLabels).map(([kind,label]) => <option key={kind} value={kind}>{label}</option>)}</select></div><label><input type="checkbox" checked={showVoided} onChange={(event) => setShowVoided(event.target.checked)} /> 显示已作废</label></div>
            {entriesQuery.isPending ? <p className={styles.empty} role="status">正在读取流水…</p> : visibleEntries.length ? <ul className={styles.recordList}>{visibleEntries.map((entry) => <li key={entry.id} className={`${styles.record} ${entry.voidedAt ? styles.voided : ""}`}>
              <div className={styles.recordHeader}><strong>{entry.name} · {entryLabels[entry.kind]}</strong><span className={styles.badge}>{entry.voidedAt ? "已作废" : entry.replacesEntryId ? "更正记录" : entry.alertId ? "关联提醒" : "手动记录"}</span></div>
              <div className={styles.recordMeta}><time dateTime={entry.occurredOn}>{entry.occurredOn.slice(0,10)}</time>{["dividend","dividend_tax"].includes(entry.kind) ? <span>{entry.kind==="dividend_tax"?"后续补扣税":"到账"} {money(entry.amount)}</span> : entry.kind==="share_adjustment"?<span>股数变动 {shares(entry.shares)} 股</span>: <><span>{shares(entry.shares)} 股 × {unitPrice(entry.price)}</span><span>手续费 {money(entry.fee)}</span></>}</div>
              {entry.note && <p>{entry.note}</p>}{entry.voidedAt && <p>作废于 {formatFullDateTime(entry.voidedAt)}{entry.voidReason ? ` · ${entry.voidReason}` : ""}</p>}
              {!entry.voidedAt && <div className={styles.actions}><button className="text-button" type="button" disabled={writeLocked || dirty} onClick={() => setVoiding({entry, correction: true, reason: ""})}>更正</button><button className="text-button" type="button" disabled={writeLocked} onClick={() => setVoiding({entry, correction: false, reason: ""})}>作废</button></div>}
            </li>)}</ul> : !entriesQuery.isError && <p className={styles.empty}>暂无符合条件的流水。已保存的记录会在这里保留；卖出清仓后也能查看历史。</p>}
            {entriesQuery.isError && <div className={styles.error} role="alert">流水读取失败，已加载的记录仍保留。<button type="button" className="text-button" onClick={()=>void (entriesQuery.isFetchNextPageError?entriesQuery.fetchNextPage():entriesQuery.refetch())}>重新读取流水</button></div>}
            {entriesQuery.hasNextPage && <button type="button" className="outline-button" disabled={entriesQuery.isFetching} onClick={()=>void entriesQuery.fetchNextPage()}>{entriesQuery.isFetchingNextPage?"加载中…":"加载更多流水"}</button>}
          </>}
          {tab === "data" && <>
            <section className={styles.section}><h3>导出我的记录</h3><p className={styles.hint}>按需下载 CSV，可用 Excel 打开。导出只包含当前账号的数据。</p><div className={styles.exportGrid}>{(Object.keys(exportLabels) as ExportKind[]).map((kind) => <button type="button" className="outline-button" key={kind} disabled={writeLocked} onClick={() => void perform(`export:${kind}`, async () => {await exportInvestments(kind); setNotice(`${exportLabels[kind]}已生成下载。`);})}><Download size={14} />{exportLabels[kind]}</button>)}</div></section>
            <section className={styles.section}><h3>导入期初持仓</h3><p className={styles.hint}>适合迁入已有股数、平均成本和目标金额。导入会更新期初持仓；请先将股票加入自选；已有成交流水的股票会被拒绝，避免重复加仓。每次最多 500 行，请先预览并核对后导入。</p>
              <button className="outline-button" type="button" onClick={() => downloadText("股息雷达-期初持仓模板.csv", "symbol,exchange,shares,averageCost,targetAmount,openingAsOf\n600036,SH,100,40.50,10000,2026-01-01\n") }><Download size={14} />下载 CSV 模板</button>
              <div className={styles.importBox}><label>选择 UTF-8 CSV 文件<input type="file" accept=".csv,text/csv" disabled={writeLocked} onChange={(event) => {const file = event.target.files?.[0]; if (!file) return; if (file.size > 200000) {setError("CSV 文件请控制在 200 KB 以内，每次最多 500 行。"); return;} void perform("read-import", async () => {try {replaceCsv(await file.text());} catch {setError("无法读取文件，请重试。");}});}} /></label>
                <label>CSV 内容<textarea aria-label="CSV 内容" value={csv} maxLength={200000} disabled={writeLocked} spellCheck={false} placeholder="symbol,exchange,shares,averageCost,targetAmount,openingAsOf" onChange={(event) => replaceCsv(event.target.value)} /></label>
                <div className={styles.actions}><button type="button" className="outline-button" disabled={writeLocked || !csv.trim()} onClick={() => void perform("preview-import", async () => {setPreview(await previewInvestmentImport(csv)); setImportConfirmed(false);})}>{busy === "preview-import" ? "检查中…" : "预览并校验"}</button></div>
              </div>
              {preview && <><p className={preview.valid ? styles.notice : styles.error} role="status">共 {preview.rows.length} 行，{preview.valid ? "全部通过校验，请核对后确认导入。" : "存在错误，请修正 CSV 后重新预览。"}</p><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>股票 / 行号</th><th>股数</th><th>平均成本</th><th>目标金额</th><th>期初收盘日期</th><th>检查结果</th></tr></thead><tbody>{preview.rows.map((row) => <tr key={row.line}><td data-label="股票"><strong>{row.name || row.symbol}.{row.exchange}</strong><small>第 {row.line} 行</small></td><td data-label="股数">{row.shares}</td><td data-label="平均成本">{row.averageCost ?? "未记录"}</td><td data-label="目标金额">{row.targetAmount ?? "未记录"}</td><td data-label="期初收盘日期">{row.openingAsOf??"待核实"}</td><td data-label="检查结果">{row.errors.length ? row.errors.join("；") : "可导入"}{row.warnings?.length?<small>{row.warnings.join("；")}</small>:null}</td></tr>)}</tbody></table></div>
                {preview.valid && preview.rows.length > 0 && <div className={styles.importBox}><label><span><input type="checkbox" checked={importConfirmed} onChange={(event) => setImportConfirmed(event.target.checked)} /> 我已核对，这些数值代表期初持仓，将用于后续成交计算。</span></label><button className="primary-button" type="button" disabled={writeLocked || !importConfirmed} onClick={() => void perform("commit-import", () => submitWrite({kind: "import", csv, requestId: importId}))}>{busy === "commit-import" ? "导入中…" : "确认导入"}</button></div>}
              </>}
            </section>
          </>}
        </>}
      </div>
    </Modal>
    {following && <PortfolioFollowDialog stock={following} onClose={() => setFollowing(null)} onJoined={async () => {setFollowing(null); await changed("已重新加入自选。原买入计划仍暂停，可在看板中手动启用。");}} />}
    {discard && <ConfirmDialog title="放弃尚未保存的记录？" titleId="portfolio-discard-title" description="当前内容尚未保存。放弃后需要重新填写。" confirmLabel={discard === "close" ? "放弃并关闭" : discard === "form" ? "放弃填写" : "放弃并切换"} cancelLabel={typeof discard === "object" ? "继续填写" : "取消"} onCancel={() => setDiscard(false)} onConfirm={confirmDiscard} />}
    {voiding && <Modal title={voiding.correction ? "更正记录" : "作废记录"} titleId="void-investment-title" onClose={() => !busy && setVoiding(null)} closeDisabled={Boolean(busy)}>
      <p className={styles.hint}>{voiding.correction ? "填写原因后修改原记录，保存成功时统一替换并重算持仓。原记录与更正原因会保留；取消填写不会改变原记录。" : "作废后将重算持仓和汇总，原记录和原因仍保留。此操作不会更改提醒的处理状态。"}</p>
      <form className={styles.form} onSubmit={voidEntry}><label className={styles.wide}>原因<textarea required minLength={2} maxLength={500} value={voiding.reason} disabled={writeLocked} onChange={(event) => setVoiding({...voiding, reason: event.target.value})} /></label>{error && <p className={`${styles.error} ${styles.wide}`} role="alert">{error}</p>}<div className={`${styles.actions} ${styles.wide}`}><button type="button" className="outline-button" disabled={writeLocked} onClick={() => setVoiding(null)}>取消</button><button type="submit" className="primary-button" disabled={writeLocked || voiding.reason.trim().length < 2}>{busy === "void-entry" ? "处理中…" : voiding.correction ? "填写更正内容" : "确认作废"}</button></div></form>
    </Modal>}
  </>;
}
