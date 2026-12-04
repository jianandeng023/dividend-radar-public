import { z } from "zod";
const decimal = (places: number) => z.string().trim().regex(new RegExp(`^\\d{1,12}(?:\\.\\d{1,${places}})?$`));
const signedDecimal = (places: number) => z.string().trim().regex(new RegExp(`^-?\\d{1,12}(?:\\.\\d{1,${places}})?$`));
export const investmentDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === value;
}, "日期无效").refine(value => value <= new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0,10), "实际记录日期不能晚于今天");
export const investmentKindSchema = z.enum(["buy", "sell", "dividend", "share_adjustment", "dividend_tax"]);
export const investmentEntrySchema = z.object({
  requestId: z.uuid(), stockId: z.uuid(), kind: investmentKindSchema, occurredOn: investmentDaySchema,
  shares: signedDecimal(4).optional(), price: decimal(8).optional(), fee: decimal(2).default("0"),
  amount: decimal(2).optional(), note: z.string().trim().max(1000).optional(), alertId: z.uuid().optional(),
  confirmDuplicate: z.literal(true).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.kind === "dividend" || value.kind === "dividend_tax") {
    if (!value.amount || Number(value.amount) <= 0 || value.shares || value.price || Number(value.fee) !== 0 || value.alertId) ctx.addIssue({ code: "custom", message: "股息到账仅填写实际到账金额" });
  } else if (value.kind === "share_adjustment") {
    if (!value.shares || Number(value.shares) === 0 || value.price || value.amount || Number(value.fee) !== 0 || value.alertId) ctx.addIssue({code:"custom",message:"股份调整仅填写非零股数，不产生现金收支"});
  } else if (!value.shares || !value.price || Number(value.shares) <= 0 || Number(value.price) <= 0 || value.amount) {
    ctx.addIssue({ code: "custom", message: "请填写有效成交股数和价格" });
  }
  if (value.kind !== "buy" && value.alertId) ctx.addIssue({code:"custom",message:"只有买入记录可以关联买入提醒"});
  if (["share_adjustment","dividend_tax"].includes(value.kind) && !value.note?.trim()) ctx.addIssue({code:"custom",message:"股份调整和补扣税请填写来源或原因"});
});
export type InvestmentEntryInput = z.infer<typeof investmentEntrySchema>;
export const importPositionsSchema = z.object({csv:z.string().min(1).max(200000),requestId:z.uuid().optional()}).strict();

export const openingBalanceSchema = z.object({
  requestId:z.uuid(), revision:z.number().int().nonnegative(), shares:decimal(4), averageCost:decimal(8).nullable(),
  openingAsOf:investmentDaySchema.nullable(), targetAmount:decimal(2).nullable().optional(), reason:z.string().trim().min(2).max(500),
}).strict().superRefine((value,ctx)=>{
  if(Number(value.shares)>0&&!value.openingAsOf)ctx.addIssue({code:"custom",message:"正股数期初请确认生效日期"});
});
export type OpeningBalanceInput=z.infer<typeof openingBalanceSchema>;
