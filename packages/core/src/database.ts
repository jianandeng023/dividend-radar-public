import type { AlertState, DeliveryStatus, NotificationChannel } from "@dividend-radar/contracts";
export type { AlertState };
export type DpsSource = "manual" | "semi_automatic" | "akshare";
export type Exchange = "SH" | "SZ";
export type AlertQuoteSource = "tencent" | "sina" | "tencent+sina";
export type SnapshotQuoteSource = "tencent" | "sina";

type TableDefinition<Row, Insert, Update> = {
  Row: Row;
  Insert: Insert;
  Update: Update;
  Relationships: [];
};

type WithTimestamps = {
  created_at: string;
  updated_at: string;
};

export interface Database {
  public: {
    Tables: {
      profiles: TableDefinition<
        { id: string; email: string | null; created_at: string },
        { id: string; email?: string | null; created_at?: string },
        { id?: string; email?: string | null; created_at?: string }
      >;
      stocks: TableDefinition<
        WithTimestamps & { id: string; symbol: string; exchange: Exchange; name: string | null; sector: string | null },
        { id?: string; symbol: string; exchange: Exchange; name?: string | null; sector?: string | null; created_at?: string; updated_at?: string },
        { id?: string; symbol?: string; exchange?: Exchange; name?: string | null; sector?: string | null; created_at?: string; updated_at?: string }
      >;
      watchlists: TableDefinition<
        WithTimestamps & { id: string; user_id: string; name: string; sort_order: number },
        { id?: string; user_id: string; name: string; sort_order?: number; created_at?: string; updated_at?: string },
        { id?: string; user_id?: string; name?: string; sort_order?: number; created_at?: string; updated_at?: string }
      >;
      watchlist_stocks: TableDefinition<
        WithTimestamps & { id: string; user_id: string; watchlist_id: string | null; stock_id: string; enabled: boolean; sort_order: number },
        { id?: string; user_id: string; watchlist_id: string | null; stock_id: string; enabled?: boolean; sort_order?: number; created_at?: string; updated_at?: string },
        { id?: string; user_id?: string; watchlist_id?: string | null; stock_id?: string; enabled?: boolean; sort_order?: number; created_at?: string; updated_at?: string }
      >;
      dividend_profiles: TableDefinition<
        WithTimestamps & {
          id: string;
          user_id: string;
          stock_id: string;
          auto_dps: number | null;
          sustainable_dps: number | null;
          dps_source: DpsSource;
          dps_note: string | null;
          dps_updated_at: string | null;
        },
        { id?: string; user_id: string; stock_id: string; auto_dps?: number | null; sustainable_dps?: number | null; dps_source?: DpsSource; dps_note?: string | null; dps_updated_at?: string | null; created_at?: string; updated_at?: string },
        { id?: string; user_id?: string; stock_id?: string; auto_dps?: number | null; sustainable_dps?: number | null; dps_source?: DpsSource; dps_note?: string | null; dps_updated_at?: string | null; created_at?: string; updated_at?: string }
      >;
      buy_levels: TableDefinition<
        WithTimestamps & { id: string; user_id: string; stock_id: string; name: string; target_yield: number; target_amount: number; sort_order: number; enabled: boolean },
        { id?: string; user_id: string; stock_id: string; name: string; target_yield: number; target_amount: number; sort_order?: number; enabled?: boolean; created_at?: string; updated_at?: string },
        { id?: string; user_id?: string; stock_id?: string; name?: string; target_yield?: number; target_amount?: number; sort_order?: number; enabled?: boolean; created_at?: string; updated_at?: string }
      >;
      positions: TableDefinition<
        { id: string; user_id: string; stock_id: string; shares: number; average_cost: number | null; target_amount: number | null; note: string | null; updated_at: string },
        { id?: string; user_id: string; stock_id: string; shares?: number; average_cost?: number | null; target_amount?: number | null; note?: string | null; updated_at?: string },
        { id?: string; user_id?: string; stock_id?: string; shares?: number; average_cost?: number | null; target_amount?: number | null; note?: string | null; updated_at?: string }
      >;
      alert_states: TableDefinition<
        { id: string; user_id: string; stock_id: string; buy_level_id: string; state: AlertState; last_yield: number | null; last_triggered_at: string | null; rearmed_at: string | null; updated_at: string },
        { id?: string; user_id: string; stock_id: string; buy_level_id: string; state?: AlertState; last_yield?: number | null; last_triggered_at?: string | null; rearmed_at?: string | null; updated_at?: string },
        { id?: string; user_id?: string; stock_id?: string; buy_level_id?: string; state?: AlertState; last_yield?: number | null; last_triggered_at?: string | null; rearmed_at?: string | null; updated_at?: string }
      >;
      alert_history: TableDefinition<
        { id: string; user_id: string; stock_id: string; buy_level_id: string | null; price: number; dividend_yield: number; sustainable_dps: number; message: string; quote_source: AlertQuoteSource; triggered_at: string; read_at: string | null },
        { id?: string; user_id: string; stock_id: string; buy_level_id?: string | null; price: number; dividend_yield: number; sustainable_dps: number; message: string; quote_source: AlertQuoteSource; triggered_at?: string; read_at?: string | null },
        { id?: string; user_id?: string; stock_id?: string; buy_level_id?: string | null; price?: number; dividend_yield?: number; sustainable_dps?: number; message?: string; quote_source?: AlertQuoteSource; triggered_at?: string; read_at?: string | null }
      >;
      quote_snapshots: TableDefinition<
        { id: string; stock_id: string; price: number; quote_source: SnapshotQuoteSource; quoted_at: string; created_at: string },
        { id?: string; stock_id: string; price: number; quote_source: SnapshotQuoteSource; quoted_at: string; created_at?: string },
        { id?: string; stock_id?: string; price?: number; quote_source?: SnapshotQuoteSource; quoted_at?: string; created_at?: string }
      >;
      notification_channels: TableDefinition<
        { id: string; user_id: string; channel: NotificationChannel; target: string; enabled: boolean; min_level: "approaching" | "triggered"; created_at: string },
        { id?: string; user_id: string; channel: NotificationChannel; target: string; enabled?: boolean; min_level?: "approaching" | "triggered"; created_at?: string },
        { id?: string; user_id?: string; channel?: NotificationChannel; target?: string; enabled?: boolean; min_level?: "approaching" | "triggered"; created_at?: string }
      >;
      notification_deliveries: TableDefinition<
        { id: string; user_id: string; alert_history_id: string; channel_id: string | null; channel: NotificationChannel; target: string; payload: unknown; status: DeliveryStatus; attempts: number; max_attempts: number; last_error: string | null; next_attempt_at: string; sent_at: string | null; created_at: string; updated_at: string },
        { id?: string; user_id: string; alert_history_id: string; channel_id?: string | null; channel: NotificationChannel; target: string; payload: unknown; status?: DeliveryStatus; attempts?: number; max_attempts?: number; last_error?: string | null; next_attempt_at?: string; sent_at?: string | null; created_at?: string; updated_at?: string },
        { id?: string; user_id?: string; alert_history_id?: string; channel_id?: string | null; channel?: NotificationChannel; target?: string; payload?: unknown; status?: DeliveryStatus; attempts?: number; max_attempts?: number; last_error?: string | null; next_attempt_at?: string; sent_at?: string | null; created_at?: string; updated_at?: string }
      >;
    };
    Views: {};
    Functions: {};
    Enums: {};
    CompositeTypes: {};
  };
}

export type TableName = keyof Database["public"]["Tables"];
export type Tables<T extends TableName> = Database["public"]["Tables"][T]["Row"];
export type TablesInsert<T extends TableName> = Database["public"]["Tables"][T]["Insert"];
export type TablesUpdate<T extends TableName> = Database["public"]["Tables"][T]["Update"];
