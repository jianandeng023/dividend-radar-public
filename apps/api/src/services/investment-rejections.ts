import type { Pool, PoolClient } from "pg";

type InvestmentRequestKind = "opening" | "entry" | "receipt";

export interface InvestmentRejection {
  error: string;
  code: string;
  entries?: unknown[];
}

export async function readInvestmentRejection(
  database: Pool | PoolClient, userId: string, kind: InvestmentRequestKind, requestId: string,
): Promise<InvestmentRejection | null> {
  const result = await database.query<{rejection: InvestmentRejection}>(
    "select rejection from investment_request_rejections where user_id=$1 and kind=$2 and request_id=$3",
    [userId, kind, requestId],
  );
  return result.rows[0]?.rejection ?? null;
}

/** The caller holds the user ledger lock and has checked for an earlier result. */
export async function recordInvestmentRejection(
  client: PoolClient, userId: string, kind: InvestmentRequestKind, requestId: string, rejection: InvestmentRejection,
): Promise<void> {
  await client.query(
    "insert into investment_request_rejections (user_id, kind, request_id, rejection) values ($1,$2,$3,$4::jsonb)",
    [userId, kind, requestId, JSON.stringify(rejection)],
  );
}
