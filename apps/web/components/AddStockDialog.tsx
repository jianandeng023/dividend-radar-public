"use client";

import { useEffect, useState, type FormEvent } from "react";
import { LoaderCircle, Search } from "lucide-react";
import type { StockSearchResult, WatchlistGroup, WatchlistTarget } from "../lib/watchlist-api";
import { Modal } from "./Modal";

interface AddStockDialogProps {
  groups: WatchlistGroup[];
  activeGroupId: string | null;
  onClose: () => void;
  onSearch: (query: string, signal?: AbortSignal) => Promise<StockSearchResult[]>;
  onSubmit: (symbol: string, target: WatchlistTarget) => Promise<void>;
}

type SearchResponse = { query: string; results: StockSearchResult[]; error?: never } | { query: string; results?: never; error: string };
const newGroupValue = "new";

function isCodeQuery(value: string): boolean {
  return /^(?:sh|sz)?\d{6}(?:\.(?:sh|sz))?$/i.test(value);
}

export function AddStockDialog({ groups, activeGroupId, onClose, onSearch, onSubmit }: AddStockDialogProps) {
  const [symbol, setSymbol] = useState("");
  const [selectedStock, setSelectedStock] = useState<StockSearchResult | null>(null);
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [isListOpen, setIsListOpen] = useState(true);
  const [groupId, setGroupId] = useState(activeGroupId ?? groups[0]?.id ?? newGroupValue);
  const [newGroupName, setNewGroupName] = useState(groups.length ? "" : "默认自选");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const query = symbol.trim();
  const currentResponse = !selectedStock && response?.query === query ? response : null;
  const results = currentResponse?.results ?? [];
  const isSearching = Boolean(query && !selectedStock && !currentResponse);
  const showResults = isListOpen && results.length > 0;
  const groupSelected = groupId === newGroupValue ? newGroupName.trim() !== "" : groups.some((group) => group.id === groupId);

  useEffect(() => {
    if (!query || selectedStock) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      void onSearch(query, controller.signal)
        .then((results) => {
          if (!controller.signal.aborted) setResponse({ query, results });
        })
        .catch((searchError: unknown) => {
          if (!controller.signal.aborted) {
            setResponse({ query, error: searchError instanceof Error ? searchError.message : "搜索股票失败" });
          }
        });
    }, 260);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [onSearch, query, selectedStock]);

  const selectStock = (stock: StockSearchResult) => {
    setSelectedStock(stock);
    setSymbol(stock.name);
    setResponse(null);
    setHighlightedIndex(-1);
    setError(null);
  };

  const handleSymbolChange = (value: string) => {
    if (value.trim() !== query || selectedStock) setResponse(null);
    setSelectedStock(null);
    setSymbol(value);
    setHighlightedIndex(-1);
    setIsListOpen(true);
    setError(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting || !groupSelected) return;
    setError(null);
    if (!selectedStock && !isCodeQuery(query)) {
      setError("请从搜索结果中选择一只股票");
      return;
    }
    const target = groupId === newGroupValue ? { watchlistName: newGroupName.trim() } : { watchlistId: groupId };
    setIsSubmitting(true);
    try {
      const stockSymbol = selectedStock ? `${selectedStock.symbol}.${selectedStock.exchange}` : query;
      await onSubmit(stockSymbol, target);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "添加股票失败");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal title="添加股票" titleId="add-stock-title" onClose={onClose} closeDisabled={isSubmitting}>
      <form className="modal-form" onSubmit={handleSubmit}>
        <div className="stock-search-label">
          <label htmlFor="add-stock-search">股票代码、名称或拼音</label>
          <div className="stock-search-field">
            <Search size={16} aria-hidden="true" />
            <input
              id="add-stock-search"
              value={symbol}
              onChange={(event) => handleSymbolChange(event.target.value)}
              onFocus={() => setIsListOpen(true)}
              onBlur={() => { setIsListOpen(false); setHighlightedIndex(-1); }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "ArrowDown" && results.length > 0) {
                  event.preventDefault();
                  setIsListOpen(true);
                  setHighlightedIndex((current) => Math.min(current + 1, results.length - 1));
                } else if (event.key === "ArrowUp" && showResults) {
                  event.preventDefault();
                  setHighlightedIndex((current) => Math.max(current - 1, 0));
                } else if (event.key === "Enter" && showResults && results[highlightedIndex]) {
                  event.preventDefault();
                  selectStock(results[highlightedIndex]);
                } else if (event.key === "Escape" && showResults) {
                  event.preventDefault();
                  setIsListOpen(false);
                  setHighlightedIndex(-1);
                }
              }}
              placeholder="例如 600519、贵州茅台或 zgdx"
              maxLength={40}
              disabled={isSubmitting}
              data-autofocus
              required
              role="combobox"
              aria-autocomplete="list"
              aria-controls={showResults ? "stock-search-results" : undefined}
              aria-expanded={showResults}
              aria-activedescendant={showResults && highlightedIndex >= 0 ? `stock-search-option-${highlightedIndex}` : undefined}
            />
            {isSearching && <LoaderCircle className="spin" size={15} aria-hidden="true" />}
            {showResults && (
              <div className="stock-search-results" id="stock-search-results" role="listbox" aria-label="股票搜索结果">
                {results.map((stock, index) => (
                  <button
                    className={index === highlightedIndex ? "stock-search-option active" : "stock-search-option"}
                    id={`stock-search-option-${index}`}
                    key={`${stock.symbol}.${stock.exchange}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === highlightedIndex}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => selectStock(stock)}
                  >
                    <span><strong>{stock.name}</strong><small>{stock.symbol}.{stock.exchange}</small></span>
                    <em>{stock.pinyin}</em>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        {isSearching && <p className="modal-help" role="status">正在搜索股票…</p>}
        {currentResponse?.error && <p className="auth-error" role="alert">{currentResponse.error}</p>}
        {currentResponse?.results?.length === 0 && (
          <p className="modal-help" role="status">
            {isCodeQuery(query) ? "未找到匹配结果，可按股票代码尝试添加。" : "没有找到匹配股票，请检查名称或拼音简写。"}
          </p>
        )}
        {selectedStock && <p className="modal-help stock-search-selected">已选择 {selectedStock.name} · {selectedStock.symbol}.{selectedStock.exchange}</p>}
        <label>
          自选分组
          <select value={groupId} onChange={(event) => setGroupId(event.target.value)} disabled={isSubmitting}>
            {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
            <option value={newGroupValue}>新建分组</option>
          </select>
        </label>
        {groupId === newGroupValue && (
          <label>
            新分组名称
            <input value={newGroupName} onChange={(event) => setNewGroupName(event.target.value)} maxLength={80} disabled={isSubmitting} required />
          </label>
        )}
        {error && <p className="auth-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button className="outline-button" type="button" onClick={onClose} disabled={isSubmitting}>取消</button>
          <button className="primary-button" type="submit" disabled={isSubmitting || !query || !groupSelected}>
            {isSubmitting ? "添加中…" : "加入自选"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
