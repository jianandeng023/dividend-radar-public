export interface AddWatchlistCommand {
  action: "add";
  symbol: string;
  watchlistName: string;
}

export interface RemoveWatchlistCommand {
  action: "remove";
  stockId: string;
}

export interface SearchWatchlistCommand {
  action: "search";
  query: string;
}

export type WatchlistCommand = AddWatchlistCommand | RemoveWatchlistCommand | SearchWatchlistCommand;

function readRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new RangeError("request body must be an object");
  }

  return value as Record<string, unknown>;
}

function readNonEmptyString(value: unknown, fieldName: string, maxLength: number): string {
  if (typeof value !== "string") {
    throw new RangeError(`${fieldName} must be a string`);
  }

  const normalized = value.trim();

  if (!normalized || normalized.length > maxLength) {
    throw new RangeError(`${fieldName} must contain 1-${maxLength} characters`);
  }

  return normalized;
}

export function parseWatchlistCommand(value: unknown): WatchlistCommand {
  const record = readRecord(value);
  const action = record.action;

  if (action === "add") {
    const symbol = readNonEmptyString(record.symbol, "symbol", 20);
    const watchlistName = record.watchlistName === undefined
      ? "默认自选"
      : readNonEmptyString(record.watchlistName, "watchlistName", 80);

    return { action, symbol, watchlistName };
  }

  if (action === "remove") {
    return {
      action,
      stockId: readNonEmptyString(record.stockId, "stockId", 64),
    };
  }

  if (action === "search") {
    return {
      action,
      query: readNonEmptyString(record.query, "query", 40),
    };
  }

  throw new RangeError("action must be add, remove, or search");
}
