import { Router,type RequestHandler } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { confirmDividendReceipt,listDividendReceivables,ReceiptConflict } from "../services/dividend-receivables.ts";
import { readInvestmentRejection } from "../services/investment-rejections.ts";

const day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value=>{
  const date=new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===value;
});
const amount=z.string().trim().regex(/^\d{1,12}(?:\.\d{1,2})?$/).refine(value=>Number(value)>0);
const confirmation=z.union([
  z.object({requestId:z.uuid(),entryId:z.uuid()}).strict(),
  z.object({requestId:z.uuid(),occurredOn:day,amount,note:z.string().trim().max(1000).optional(),confirmDuplicate:z.literal(true).optional()}).strict(),
]);

/** Mount after authentication at /api/investments/receivables. */
export function dividendReceivableRoutes(pool:Pool,requireOrigin:RequestHandler) {
  const router=Router();
  router.use((_req,res,next)=>{res.set("Cache-Control","private, no-store");next();});
  router.get("/",async(req,res)=>{
    const parsed=z.object({status:z.enum(["all","pending","received","difference","unverified"]).optional(),
      stockId:z.uuid().optional(),cursor:z.string().regex(/^\d{4}-\d{2}-\d{2}_[0-9a-f-]{36}$/i).optional()}).strict().safeParse(req.query);
    if(!parsed.success){res.status(400).json({error:"应收筛选或翻页参数无效"});return;}
    try{res.json(await listDividendReceivables(pool,req.session.userId!,parsed.data));}
    catch(error){if(error instanceof RangeError){res.status(400).json({error:error.message});return;}throw error;}
  });
  router.get("/requests/:requestId",async(req,res)=>{
    const id=z.uuid().safeParse(req.params.requestId);
    if(!id.success){res.status(400).json({error:"确认编号无效"});return;}
    const result=await pool.query<{id:string}>("select entry_id as id from dividend_receipt_requests where user_id=$1 and request_id=$2",[req.session.userId,id.data]);
    const rejection = result.rowCount ? null : await readInvestmentRejection(pool, req.session.userId!, "receipt", id.data);
    res.json(rejection ? { status: "rejected", rejection }
      : {status:result.rowCount?"completed":"unknown",...(result.rows[0]??{})});
  });
  router.post("/:stockId/:exDividendDate/confirm",requireOrigin,async(req,res)=>{
    const params=z.object({stockId:z.uuid(),exDividendDate:day}).safeParse(req.params);
    const parsed=confirmation.safeParse(req.body);
    if(!params.success||!parsed.success){res.status(400).json({error:"请核对分红信息及实际到账日期、金额，或选择已有到账流水"});return;}
    try{
      const result=await confirmDividendReceipt(pool,req.session.userId!,params.data.stockId,params.data.exDividendDate,parsed.data);
      if(result.rejection)res.status(409).json({ ...result.rejection, writeResult: "rejected" });
      else res.json(result);
    }
    catch(error){
      if(error instanceof ReceiptConflict){res.status(409).json({error:error.message});return;}
      if(error instanceof RangeError){res.status(400).json({error:error.message});return;}
      throw error;
    }
  });
  return router;
}
