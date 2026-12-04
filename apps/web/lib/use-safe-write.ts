"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, ApiTransportError } from "./api-client";
import { ledgerWriteRejection, type LedgerRejection, type LedgerWriteStatus } from "./investment-api";

export type FinancialScope = "opening" | "receivable";
const memory = new Map<string, unknown>();
const volatile = new Set<string>();
const changedEvent = "radar-financial-pending";
const storageKey = (user: string, scope: FinancialScope) => `dividend-radar:financial-pending:${user}:${scope}`;
const warn = (event: BeforeUnloadEvent) => {event.preventDefault();event.returnValue="";};

export function readSafePending<P>(accountId: string|undefined, scope: FinancialScope): P|null {
  if(!accountId || typeof window === "undefined")return null;
  const key=storageKey(accountId,scope);
  if(memory.has(key))return memory.get(key) as P|null;
  try {
    const value=JSON.parse(window.sessionStorage.getItem(key)??"null");
    if(value && typeof value === "object" && typeof value.requestId === "string") {memory.set(key,value);return value as P;}
  } catch { /* A restricted browser retains subsequent writes in module memory. */ }
  return null;
}
function remember<P>(accountId: string|undefined,scope: FinancialScope,payload:P|null): boolean {
  if(!accountId || typeof window === "undefined")return false;
  const key=storageKey(accountId,scope);memory.set(key,payload);
  let persisted=true;
  try {if(payload)window.sessionStorage.setItem(key,JSON.stringify(payload));else window.sessionStorage.removeItem(key);volatile.delete(key);}
  catch {persisted=false;if(payload)volatile.add(key);else volatile.delete(key);}
  window.removeEventListener("beforeunload",warn);
  if(volatile.size)window.addEventListener("beforeunload",warn);
  window.dispatchEvent(new Event(changedEvent));
  return persisted;
}

export function useFinancialPending(accountId:string|undefined) {
  const read=()=>({opening:readSafePending<{stockId:string}>(accountId,"opening"),receivable:readSafePending<{stockId:string}>(accountId,"receivable")});
  const [pending,setPending]=useState(read);
  useEffect(()=>{const update=()=>setPending(read());update();window.addEventListener(changedEvent,update);return()=>window.removeEventListener(changedEvent,update);},[accountId]); // eslint-disable-line react-hooks/exhaustive-deps
  return pending;
}

export function useSafeWrite<P extends {requestId:string}>(accountId:string|undefined,scope:FinancialScope,
  options:{submit:(payload:P)=>Promise<unknown>;query:(requestId:string)=>Promise<LedgerWriteStatus>;
    onCompleted:(payload:P)=>Promise<void>|void;onRejected?:(payload:P,rejection:LedgerRejection)=>void}) {
  const [pending,setPending]=useState<P|null>(()=>readSafePending(accountId,scope));
  const [persisted,setPersisted]=useState(()=>!accountId||!volatile.has(storageKey(accountId,scope)));
  const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[notice,setNotice]=useState<string|null>(null);
  const running=useRef(false);
  useEffect(()=>{const sync=()=>{setPending(readSafePending(accountId,scope));setPersisted(!accountId||!volatile.has(storageKey(accountId,scope)));};
    sync();window.addEventListener(changedEvent,sync);return()=>window.removeEventListener(changedEvent,sync);
  },[accountId,scope]);
  const save=(value:P|null)=>{setPending(value);setPersisted(remember(accountId,scope,value));};
  const clearOwn=(payload:P)=>{
    const current=readSafePending<P>(accountId,scope);
    if(current?.requestId===payload.requestId){save(null);return true;}
    setPending(current);
    return false;
  };
  const finish=async(payload:P)=>{
    clearOwn(payload);setNotice("保存结果已确认。");
    try {await options.onCompleted(payload);}catch{setNotice("已确认保存，列表暂未同步，请刷新后查看。");}
  };
  const reject=(payload:P,rejection:LedgerRejection)=>{
    if(!clearOwn(payload))return;
    setError(rejection.error);
    options.onRejected?.(payload,rejection);
  };
  const write=async(payload:P,retrying:boolean)=>{
    if(running.current)return;
    if(!accountId){setError("请先登录后保存。");return;}
    const current=readSafePending<P>(accountId,scope);
    if(current&&current.requestId!==payload.requestId){setPending(current);setError("另一笔保存尚未确认，请先查询原结果。");return;}
    if(retrying&&!current){setPending(null);setNotice("原请求已完成确认，请刷新后查看。");return;}
    running.current=true;setBusy(true);setError(null);setNotice(null);save(payload);
    try {await options.submit(payload);await finish(payload);}
    catch(cause){
      const rejection=ledgerWriteRejection(cause);
      if(rejection)reject(payload,rejection);
      else {
        const uncertain=cause instanceof ApiTransportError&&cause.resultMayHaveBeenSaved||cause instanceof ApiError&&cause.status>=500;
        if(!retrying&&!uncertain)clearOwn(payload);
        setError(cause instanceof Error?cause.message:"保存未完成，请重试。");
      }
    }finally{running.current=false;setBusy(false);}
  };
  return {pending,persisted,busy,error,notice,
    clearFeedback:()=>{setError(null);setNotice(null);},
    execute:async(payload:P)=>{if(!pending)await write(payload,false);},
    retry:async()=>{if(pending)await write(pending,true);},
    verify:async()=>{
      if(!pending||running.current)return;
      running.current=true;setBusy(true);setError(null);setNotice(null);
      try {
        const result=await options.query(pending.requestId);
        if(result.status==="completed")await finish(pending);
        else if(result.status==="rejected")reject(pending,result.rejection);
        else setNotice("尚未查到完成结果，后台可能仍在处理。请稍后查询，或按原内容重试。");
      }
      catch(cause){setError(cause instanceof Error?cause.message:"暂时无法查询保存结果。");}
      finally{running.current=false;setBusy(false);}
    }};
}
