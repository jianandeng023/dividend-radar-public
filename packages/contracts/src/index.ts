import { z } from "zod";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NUMERIC_PATTERN = /^-?\d+(\.\d+)?$/;

export const uuidSchema = z.string().regex(UUID_PATTERN, "ID 无效");
export const exchangeSchema = z.enum(["SH", "SZ"]);
export const alertStateSchema = z.enum(["waiting", "approaching", "triggered", "rearmed"]);
export type AlertState = z.infer<typeof alertStateSchema>;
export const snapshotQuoteSourceSchema = z.enum(["tencent", "sina"]);
export const notificationChannelSchema = z.enum(["email", "wecom_app", "wecom_webhook", "serverchan", "bark"]);
export type NotificationChannel = z.infer<typeof notificationChannelSchema>;
export const serverChanSendKeySchema = z.string().trim().max(512).regex(/^SCT[A-Za-z0-9_-]+$/);
export const notificationLevelSchema = z.enum(["approaching", "triggered"]);
export const deliveryStatusSchema = z.enum(["pending", "sending", "sent", "failed", "dead", "skipped"]);
export type DeliveryStatus = z.infer<typeof deliveryStatusSchema>;
export const alertResolutionSchema = z.enum(["pending", "executed", "dismissed", "later"]);
export type AlertResolution = z.infer<typeof alertResolutionSchema>;

const numericSchema = z.union([z.number(), z.string().regex(NUMERIC_PATTERN).transform(Number)]);
const nullableNumericSchema = numericSchema.nullable();
const timestampSchema = z.string();
const withinPasswordBytes = (value: string) => new TextEncoder().encode(value).length <= 128;
const emailSchema = z.string().trim().toLowerCase().regex(EMAIL_PATTERN, "邮箱无效").max(254);
const newPasswordSchema = z.string().min(10).refine(withinPasswordBytes, "密码过长");

export const registrationSchema = z.object({
  email: emailSchema,
  password: newPasswordSchema,
});
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).refine(withinPasswordBytes, "密码过长"),
});
export type Credentials = z.infer<typeof loginSchema>;

export const passwordResetRequestSchema = z.object({ email: emailSchema }).strict();
export const passwordResetConfirmSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  password: newPasswordSchema,
}).strict();

export const appUserSchema = z.object({
  id: uuidSchema,
  email: z.string(),
  displayName: z.string().nullable(),
  avatar: z.string().nullable(),
});
export type AppUser = z.infer<typeof appUserSchema>;

export const updateProfileSchema = z.object({
  displayName: z.string().trim().max(32).transform((value) => value || null).nullable().optional(),
  avatar: z.string().max(700_000).nullable().optional(),
}).strict().refine((value) => value.displayName !== undefined || value.avatar !== undefined);

export const watchlistGroupColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/).transform((value) => value.toLowerCase());
export const createWatchlistGroupSchema = z.object({
  name: z.string().trim().min(1).max(80),
  sortOrder: z.number().int().min(0).max(2147483647),
  color: watchlistGroupColorSchema.optional(),
});
export const renameWatchlistGroupSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  color: watchlistGroupColorSchema.optional(),
}).refine((value) => value.name !== undefined || value.color !== undefined);
export const searchQuerySchema = z.object({ query: z.string().trim().min(1).max(40) });
export const addWatchlistStockSchema = z.object({
  symbol: z.string().trim().min(1).max(20),
  watchlistId: uuidSchema.optional(),
  watchlistName: z.string().trim().min(1).max(80).optional(),
}).refine((value) => !(value.watchlistId && value.watchlistName));
export const buyLevelFieldsSchema = z.object({
  name: z.string().trim().min(1).max(40),
  targetYield: z.string().min(1).max(32),
  targetAmount: z.string().min(1).max(32),
});
export type BuyLevelInput = z.infer<typeof buyLevelFieldsSchema> & { id?: string };
export const saveBuyLevelSchema = buyLevelFieldsSchema.extend({
  id: uuidSchema.optional(),
  sortOrder: z.number().int().min(0).max(2147483647),
});
export const setLevelEnabledSchema = z.object({ enabled: z.boolean() });
// Keep precision within the database columns and the safe display range.
const positionSharesSchema = z.string().trim().regex(/^\d{1,12}(?:\.\d{1,4})?$/);
const positionCostSchema = z.string().trim().regex(/^\d{1,12}(?:\.\d{1,8})?$/);
const positionAmountSchema = z.string().trim().regex(/^\d{1,12}(?:\.\d{1,2})?$/);
export const savePositionSchema = z.object({
  shares: positionSharesSchema,
  averageCost: positionCostSchema.nullable(),
  targetAmount: positionAmountSchema.nullable(),
}).strict();
export const createNotificationChannelSchema = z.object({
  channel: notificationChannelSchema,
  target: z.string().trim().min(1).max(512),
  enabled: z.boolean().optional().default(true),
  minLevel: notificationLevelSchema.optional().default("triggered"),
});

export const watchlistGroupSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  sortOrder: z.number().int(),
  stockCount: z.number().int(),
  color: watchlistGroupColorSchema,
});
export type WatchlistGroup = z.infer<typeof watchlistGroupSchema>;

export const addedWatchlistStockSchema = z.object({
  membership: z.object({ id: uuidSchema, stock_id: uuidSchema, watchlist_id: uuidSchema, enabled: z.boolean() }),
  quote: z.object({ price: z.number(), source: z.string(), timestamp: z.string() }),
  stock: z.object({ id: uuidSchema, symbol: z.string(), exchange: exchangeSchema, name: z.string().nullable() }),
  watchlist: z.object({ id: uuidSchema, name: z.string() }),
  isNewStock: z.boolean().optional(),
});
export type AddedWatchlistStock = z.infer<typeof addedWatchlistStockSchema>;

export const buyLevelSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  targetYield: z.string(),
  targetAmount: z.string(),
  sortOrder: z.number().int(),
  enabled: z.boolean(),
});

export const quoteRefreshSchema = z.object({
  processed: z.number().int(),
  quotes: z.array(z.object({ symbol: z.string(), price: z.number(), source: z.string(), timestamp: z.string() })),
  errors: z.array(z.object({ symbol: z.string(), message: z.string() })).optional(),
});
export type QuoteRefreshResponse = z.infer<typeof quoteRefreshSchema>;

export const dividendRefreshSchema = z.object({
  processed: z.number().int(),
  skipped: z.number().int(),
  stocks: z.array(z.object({
    symbol: z.string(),
    name: z.string(),
    autoDps: z.number().nullable(),
    sustainableDps: z.number(),
    eventCount: z.number(),
    historicalYears: z.string(),
    periodStart: z.string().nullable(),
    periodEnd: z.string().nullable(),
    basis: z.string(),
    dpsNote: z.string(),
    updatedAt: z.string(),
  })),
  errors: z.array(z.object({ symbol: z.string(), message: z.string() })),
});
export type DividendRefreshResponse = z.infer<typeof dividendRefreshSchema>;

export const notificationChannelRowSchema = z.object({
  id: uuidSchema,
  channel: notificationChannelSchema,
  target: z.string(),
  enabled: z.boolean(),
  minLevel: notificationLevelSchema,
  createdAt: z.string(),
  testedAt: z.string().nullable().optional(),
  confirmedAt: z.string().nullable().optional(),
});
export type NotificationChannelRow = z.infer<typeof notificationChannelRowSchema>;

export const deliveryRowSchema = z.object({
  stockName: z.string().optional(),
  levelName: z.string().nullable().optional(),
  alertHistoryId: uuidSchema.optional(),
  id: uuidSchema,
  channel: notificationChannelSchema,
  target: z.string(),
  status: deliveryStatusSchema,
  attempts: z.number().int(),
  maxAttempts: z.number().int(),
  lastError: z.string().nullable(),
  nextAttemptAt: z.string(),
  sentAt: z.string().nullable(),
  createdAt: z.string(),
  statusLabel: z.string().optional(),
  reasonCode: z.enum(["pending", "sending", "accepted", "retrying", "failed", "dismissed", "duplicate", "unfollowed", "plan_paused", "expired", "channel_unavailable", "processed", "skipped"]).optional(),
  canRetry: z.boolean().default(false),
  retryUnavailableReason: z.string().nullable().default(null),
});
export type DeliveryRow = z.infer<typeof deliveryRowSchema>;
export const deliveryFilterSchema = z.enum(["all", "attention", "pending", "sending", "sent", "failed", "dead", "skipped"]);
export type DeliveryFilter = z.infer<typeof deliveryFilterSchema>;

const membershipRowSchema = z.object({ stock_id: uuidSchema, watchlist_id: uuidSchema.nullable() });
const stockRowSchema = z.object({ id: uuidSchema, symbol: z.string(), exchange: exchangeSchema, name: z.string().nullable() });
const watchlistRowSchema = z.object({ id: uuidSchema, name: z.string() });
const profileRowSchema = z.object({
  stock_id: uuidSchema,
  auto_dps: nullableNumericSchema,
  sustainable_dps: nullableNumericSchema,
  dps_note: z.string().nullable().optional(),
  dps_refresh_error: z.string().nullable().optional(),
  dps_updated_at: timestampSchema.nullable().optional(),
});
const positionRowSchema = z.object({
  stock_id: uuidSchema, shares: numericSchema, average_cost: nullableNumericSchema, target_amount: nullableNumericSchema,
  net_investment: nullableNumericSchema.default(null), diluted_cost: nullableNumericSchema.default(null),
  sell_adjusted_cost: nullableNumericSchema.default(null),
});
const buyLevelRowSchema = z.object({ id: uuidSchema, stock_id: uuidSchema, name: z.string(), target_yield: numericSchema, target_amount: numericSchema, sort_order: z.number().int(), enabled: z.boolean() });
const snapshotRowSchema = z.object({ stock_id: uuidSchema, price: numericSchema, quote_source: snapshotQuoteSourceSchema, quoted_at: timestampSchema });
const alertStateRowSchema = z.object({ stock_id: uuidSchema, buy_level_id: uuidSchema, state: alertStateSchema, last_yield: nullableNumericSchema, last_triggered_at: timestampSchema.nullable(), rearmed_at: timestampSchema.nullable() });
const historyRowSchema = z.object({
  id: uuidSchema, stock_id: uuidSchema, buy_level_id: uuidSchema.nullable(),
  notification_kind: z.enum(["approaching", "triggered"]).nullable().default(null),
  price: numericSchema, dividend_yield: numericSchema, sustainable_dps: numericSchema,
  message: z.string(), quote_source: z.string(), triggered_at: timestampSchema, read_at: timestampSchema.nullable(),
  resolution: alertResolutionSchema, resolution_note: z.string().nullable(), resolved_at: timestampSchema.nullable(), snoozed_until: timestampSchema.nullable().optional(),
});

export const dashboardRowsSchema = z.object({
  memberships: z.array(membershipRowSchema),
  stocks: z.array(stockRowSchema),
  watchlists: z.array(watchlistRowSchema),
  profiles: z.array(profileRowSchema),
  positions: z.array(positionRowSchema),
  levels: z.array(buyLevelRowSchema),
  snapshots: z.array(snapshotRowSchema),
  alertStates: z.array(alertStateRowSchema),
  history: z.array(historyRowSchema),
  unreadCount: z.number().int(),
  pendingCount: z.number().int().nonnegative().default(0),
});
export type DashboardRows = z.infer<typeof dashboardRowsSchema>;

export const notificationSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  minLevel: notificationLevelSchema.optional(),
}).refine((value) => value.enabled !== undefined || value.minLevel !== undefined, {
  message: "至少需要提供一个待更新的设置项",
});
export type NotificationSettingsInput = z.infer<typeof notificationSettingsSchema>;

export const testNotificationSchema = z.object({
  channel: notificationChannelSchema,
  target: z.string().trim().min(1).max(512),
});
export type TestNotificationInput = z.infer<typeof testNotificationSchema>;

export const channelsResponseSchema = z.object({
  channels: z.array(notificationChannelRowSchema),
});
export const deliveriesResponseSchema = z.object({
  deliveries: z.array(deliveryRowSchema),
  nextCursor: uuidSchema.nullable().default(null),
});

export const telemetryEventSchema = z.object({
  event: z.string().trim().min(1).max(64),
  properties: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});
export type TelemetryEvent = z.infer<typeof telemetryEventSchema>;

export const resolveAlertSchema = z.object({
  resolution: alertResolutionSchema,
  note: z.string().trim().max(200).optional(),
  snoozedUntil: z.iso.datetime().nullable().optional(),
});
export type ResolveAlertInput = z.infer<typeof resolveAlertSchema>;

const serializedBuyLevelSchema = z.object({
  id: z.string(),
  name: z.string(),
  targetYield: z.string(),
  targetAmount: z.string(),
  sortOrder: z.number().int(),
  enabled: z.boolean(),
});

const serializedLevelEvaluationSchema = z.object({
  level: serializedBuyLevelSchema,
  targetPrice: z.string(),
  reached: z.boolean(),
});

export const serializedSnapshotSchema = z.object({
  currentYield: z.string(),
  levels: z.array(serializedLevelEvaluationSchema),
  nextLevel: serializedLevelEvaluationSchema.nullable(),
  distanceToNext: z.object({
    yield: z.string(),
    targetPrice: z.string(),
    priceDropPercent: z.string(),
  }).nullable(),
});

export const dashboardStatusSchema = z.enum([
  "pending", "waiting", "approaching", "triggered", "opportunity", "error",
]);

export const dashboardStockViewSchema = z.object({
  id: uuidSchema,
  symbol: z.string(),
  name: z.string(),
  exchange: exchangeSchema,
  group: z.string(),
  groupIds: z.array(uuidSchema).optional(),
  price: z.number().nullable(),
  quoteSource: z.string().nullable(),
  quotedAt: z.string().nullable(),
  autoDps: z.string().nullable(),
  sustainableDps: z.string().nullable(),
  dpsNote: z.string().nullable().optional(),
  dpsUpdatedAt: timestampSchema.nullable().optional(),
  dpsRefreshError: z.string().nullable().optional(),
  buyLevels: z.array(serializedBuyLevelSchema),
  position: z.object({
    shares: z.number(),
    averageCost: z.number().nullable(),
    targetAmount: z.number().nullable(),
    netInvestment: z.number().nullable().default(null),
    dilutedCost: z.number().nullable().default(null),
    sellAdjustedCost: z.number().nullable().default(null),
  }).nullable(),
  snapshot: serializedSnapshotSchema.nullable(),
  status: dashboardStatusSchema,
  statusLabel: z.string(),
});

export const dashboardAlertViewSchema = z.object({
  id: uuidSchema,
  stockId: uuidSchema,
  stockName: z.string(),
  symbol: z.string(),
  levelName: z.string(),
  targetYield: z.string(),
  targetAmount: z.string(),
  enabled: z.boolean(),
  state: alertStateSchema,
  lastYield: z.number().nullable(),
  lastTriggeredAt: z.string().nullable(),
  rearmedAt: z.string().nullable(),
});

export const dashboardHistoryViewSchema = z.object({
  id: uuidSchema,
  stockId: uuidSchema,
  stockName: z.string(),
  symbol: z.string(),
  levelName: z.string().nullable(),
  notificationKind: z.enum(["approaching", "triggered"]).nullable().default(null),
  price: z.number(),
  dividendYield: z.number(),
  sustainableDps: z.number(),
  message: z.string(),
  quoteSource: z.string(),
  triggeredAt: z.string(),
  readAt: z.string().nullable(),
  resolution: alertResolutionSchema,
  resolutionNote: z.string().nullable(),
  resolvedAt: z.string().nullable(),
  snoozedUntil: z.string().nullable().optional(),
});

export const alertHistoryScopeSchema = z.enum(["pending", "history", "review"]);
export type AlertHistoryScope = z.infer<typeof alertHistoryScopeSchema>;

export const alertHistoryPageSchema = z.object({
  history: z.array(dashboardHistoryViewSchema),
  nextCursor: uuidSchema.nullable(),
});

export const dashboardNotificationViewSchema = z.object({
  stock: z.string(),
  detail: z.string(),
  type: z.enum(["approaching", "triggered", "rearmed", "unknown"]),
  triggeredAt: z.string(),
});

export const dashboardViewSchema = z.object({
  stocks: z.array(dashboardStockViewSchema),
  notifications: z.array(dashboardNotificationViewSchema),
  alerts: z.array(dashboardAlertViewSchema),
  history: z.array(dashboardHistoryViewSchema),
  unreadCount: z.number().int(),
  pendingCount: z.number().int().nonnegative().optional(),
});

export type DashboardStockView = z.infer<typeof dashboardStockViewSchema>;
export type DashboardAlertView = z.infer<typeof dashboardAlertViewSchema>;
export type DashboardHistoryView = z.infer<typeof dashboardHistoryViewSchema>;
export type DashboardView = z.infer<typeof dashboardViewSchema>;

export const refreshJobKindSchema = z.enum(["quotes", "dividends"]);
export type RefreshJobKind = z.infer<typeof refreshJobKindSchema>;
export const refreshJobStatusSchema = z.enum(["pending", "running", "done", "failed"]);
export const createRefreshJobSchema = z.object({ kind: refreshJobKindSchema });
export const refreshJobSchema = z.object({
  id: uuidSchema,
  kind: refreshJobKindSchema,
  status: refreshJobStatusSchema,
  result: z.unknown().nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type RefreshJob = z.infer<typeof refreshJobSchema>;

export const systemStatusSchema = z.object({
  runs: z.array(z.object({
    task: z.string(),
    status: z.enum(["unknown", "running", "ok", "partial", "failed"]),
    state: z.enum(["unknown", "running", "ok", "partial", "failed", "stale", "timeout"]).optional(),
    detail: z.record(z.string(), z.unknown()),
    durationMs: z.number().int(),
    createdAt: z.string().nullable(),
    startedAt: z.string().nullable().optional(),
    finishedAt: z.string().nullable().optional(),
    lastSuccessAt: z.string().nullable().optional(),
    consecutiveFailures: z.number().int().nonnegative().optional(),
    stale: z.boolean().optional(),
    summary: z.string().optional(),
  })),
  deliveryFailures: z.number().int(),
  deliveryDead: z.number().int(),
  pendingRefreshes: z.number().int(),
});
export type SystemStatus = z.infer<typeof systemStatusSchema>;
