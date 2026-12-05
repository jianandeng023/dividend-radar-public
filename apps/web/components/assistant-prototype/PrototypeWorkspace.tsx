"use client";

import { useMemo, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Bell, Check, ChevronRight, Info, ListChecks, Plus, RefreshCw, Search, SlidersHorizontal, Sparkles, TrendingUp, TriangleAlert } from 'lucide-react';
import { groups, money, type PrototypeStock, type WorkspacePage } from './data';
import styles from './PrototypeWorkspace.module.css';

interface PrototypeWorkspaceProps {
  stocks: PrototypeStock[];
  groupId: string;
  page: WorkspacePage;
  selectedStock: PrototypeStock | null;
  onSelectStock: (stock: PrototypeStock) => void;
  onBack: () => void;
  onAsk: (stock: PrototypeStock) => void;
  onNotice: (text: string) => void;
  onOpenAssistant: () => void;
}

const pageTitles: Record<WorkspacePage, string> = {
  watchlist: '自选看板', holdings: '持仓与股息', dividends: '分红资料', alerts: '提醒中心', settings: '设置',
};

function StockIdentity({ stock }: { stock: PrototypeStock }) {
  return <span className={styles.stockIdentity}>
    <span className={styles.avatar} style={{ background: stock.color }} aria-hidden="true">{stock.initial}</span>
    <span><strong>{stock.name}</strong><small>{stock.symbol}</small></span>
  </span>;
}

function TrendChart({ range }: { range: string }) {
  const values = Array.from({ length: 36 }, (_, i) => 164 - i * 2.4 + Math.sin(i * 1.7 + (range === '60 日' ? 2 : 0)) * 14 + Math.cos(i * .55) * 11);
  const path = values.map((y, i) => `${i * 22 + 18},${y}`).join(' ');
  return <svg className={styles.chart} viewBox="0 0 820 225" role="img" aria-label={`${range}示意趋势图，非真实行情`}>
    {[40, 85, 130, 175].map(y => <line key={y} x1="18" y1={y} x2="800" y2={y} stroke="#e8edf1" strokeDasharray="4 5" />)}
    <polygon points={`18,200 ${path} 788,200`} fill="#e9f2f3" />
    <polyline points={path} fill="none" stroke="#4d8b78" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
    <circle cx="788" cy={values.at(-1)} r="4" fill="#4d8b78" />
    <text x="18" y="222" fill="#7a8792" fontSize="12">{range === '60 日' ? '60' : '20'} 个交易日前</text>
    <text x="735" y="222" fill="#7a8792" fontSize="12">示例截止日</text>
  </svg>;
}

export function PrototypeWorkspace({ stocks, groupId, page, selectedStock, onSelectStock, onBack, onAsk, onNotice, onOpenAssistant }: PrototypeWorkspaceProps) {
  const [search, setSearch] = useState('');
  const [heldOnly, setHeldOnly] = useState(false);
  const [status, setStatus] = useState('all');
  const [sort, setSort] = useState('default');
  const [showUpdates, setShowUpdates] = useState(false);
  const [chartRange, setChartRange] = useState('20 日');
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [compactRows, setCompactRows] = useState(false);

  const group = groups.find(item => item.id === groupId);
  const visible = useMemo(() => {
    const list = stocks.filter(stock => (groupId === 'all' || stock.group === groupId)
      && (!heldOnly || stock.shares > 0)
      && (!search.trim() || `${stock.name} ${stock.symbol}`.toLowerCase().includes(search.trim().toLowerCase()))
      && (status === 'all' || (status === 'attention' ? stock.target === null : stock.target !== null)));
    return sort === 'yield' ? [...list].sort((a, b) => b.yieldPct - a.yieldPct) : list;
  }, [stocks, groupId, search, heldOnly, status, sort]);
  const owned = stocks.filter(stock => stock.shares > 0);

  const renderStockTable = () => <div className={styles.tableViewport} tabIndex={0} aria-label="自选股票表格，可横向滚动">
    <table className={`${styles.table} ${compactRows ? styles.compact : ''}`}>
      <thead><tr><th scope="col">股票</th><th scope="col">现价</th><th scope="col">持仓 / 成本</th><th scope="col">当前股息率</th><th scope="col">下一档参考价</th><th scope="col">股息率差</th><th scope="col">状态与操作</th></tr></thead>
      <tbody>{visible.map(stock => <tr key={stock.id}>
        <td><button type="button" className={styles.identityButton} onClick={() => onSelectStock(stock)} aria-label={`查看${stock.name}详情`}><StockIdentity stock={stock} /></button></td>
        <td><strong className={styles.numeric}>{money(stock.price)}</strong></td>
        <td>{stock.shares ? <><strong>{stock.shares} 股</strong><small>平均 {money(stock.cost)}</small></> : <span className={styles.muted}>未记录</span>}</td>
        <td><strong className={styles.yield}>{stock.yieldPct.toFixed(2)}%</strong><small>每股分红 {money(stock.dps)}</small></td>
        <td>{stock.target ? <strong>{money(stock.target)}</strong> : <span className={styles.muted}>待设置</span>}</td>
        <td>{stock.gap === '—' ? '—' : <>{stock.gap} <span className={styles.smallUnit}>个百分点</span></>}</td>
        <td><span className={stock.target ? styles.status : styles.attention}><span />{stock.target ? '监控中' : '待设买入档位'}</span>
          <div className={styles.rowActions}><button type="button" onClick={() => { onSelectStock(stock); onNotice('在详情中预览买入参考条件；原型不会修改真实计划。'); }}>计划</button><button type="button" aria-label={`询问${stock.name}`} onClick={() => onAsk(stock)}>问助手 <Sparkles size={12} /></button></div>
        </td>
      </tr>)}</tbody>
    </table>
  </div>;

  if (selectedStock) return <div className={styles.workspace} data-testid="stock-detail">
    <div className={styles.detailTop}><button type="button" className={styles.backButton} onClick={onBack}><ArrowLeft size={17} /> 返回原页面</button><span className={styles.previewBadge}>交互原型 · 示例数据</span></div>
    <header className={styles.detailHeading}><h1><StockIdentity stock={selectedStock} /></h1><button type="button" className={styles.primaryButton} onClick={() => onAsk(selectedStock)}><Sparkles size={16} /> 问股息助手</button></header>
    <p className={styles.subtitle}>{selectedStock.industry} · 示例价格与分红，仅用于体验页面联动</p>
    <div className={styles.detailMetrics}>
      <div><span>示例现价</span><strong>{money(selectedStock.price)}</strong></div>
      <div><span>历史估算股息率</span><strong className={styles.yield}>{selectedStock.yieldPct.toFixed(2)}%</strong></div>
      <div><span>个人买入参考价</span><strong>{selectedStock.target ? money(selectedStock.target) : '尚未设置'}</strong></div>
    </div>
    <section className={styles.panel} aria-label="股票趋势示意">
      <div className={styles.sectionHeader}><div><h2>趋势概览</h2><p>示意趋势 · 非真实行情</p></div><div className={styles.segmented}>{['20 日', '60 日'].map(range => <button type="button" key={range} aria-pressed={chartRange === range} onClick={() => setChartRange(range)}>{range}</button>)}</div></div>
      <TrendChart range={chartRange} />
      <div className={styles.chartCaption}><TrendingUp size={16} /> {chartRange}走势用于展示图表布局，分析问答仍保留在右侧。</div>
    </section>
    <div className={styles.detailColumns}>
      <section className={styles.panel}><div className={styles.sectionHeader}><h2>分红依据</h2><span className={styles.previewBadge}>示例</span></div><div className={styles.dividendList}>{[2023, 2024, 2025].map((year, i) => <div key={year}><span>{year} 年每股分红</span><strong>{money(selectedStock.dps * [0.92, .97, 1][i])}</strong></div>)}</div><p className={styles.explanation}>以上为原型生成的展示数据，不作为真实分红记录。</p></section>
      <section className={styles.panel}><div className={styles.sectionHeader}><h2>持仓摘要</h2></div><div className={styles.positionBody}><strong>{selectedStock.shares ? `${selectedStock.shares} 股` : '尚未记录持仓'}</strong><span>{selectedStock.shares ? `平均成本 ${money(selectedStock.cost)} / 股` : '可以先加入观察分组，再继续研究。'}</span><button type="button" className={styles.textButton} onClick={() => onAsk(selectedStock)}>围绕这只股票提问 <ArrowUpRight size={15} /></button></div></section>
    </div>
  </div>;

  return <div className={styles.workspace} data-testid="prototype-workspace">
    <header className={styles.pageHeader}><div><div className={styles.titleRow}><h1>{pageTitles[page]}</h1><span className={styles.previewBadge}>交互原型 · 示例数据</span></div><p className={styles.subtitle}>{page === 'watchlist' ? '关注股息，也关注变化' : '体验页面切换，右侧会话会一直保留'}</p></div><div className={styles.headerActions}>
      <button type="button" className={styles.secondaryButton} onClick={() => onNotice('示例数据已就绪。原型不请求行情接口。')}><RefreshCw size={16} /><span>刷新</span></button>
      <button type="button" className={styles.primaryButton} onClick={() => { onOpenAssistant(); onNotice('在右侧候选卡点击“加入分组”，体验列表联动。'); }}><Plus size={18} /><span>添加股票</span></button>
    </div></header>

    {page === 'watchlist' && <>
      <section className={styles.summary} aria-label="自选摘要"><div><Bell size={19} /><span>待处理提醒<strong>{2 - dismissed.length} <small>条</small></strong></span></div><div><Check size={19} /><span>已达目标<strong>0 <small>只</small></strong></span></div><div><TriangleAlert size={19} /><span>需关注<strong>{stocks.filter(stock => stock.target === null).length} <small>只</small></strong></span></div></section>
      <div className={styles.updateWrap}><button type="button" className={styles.updateButton} aria-expanded={showUpdates} onClick={() => setShowUpdates(value => !value)}><span><Info size={17} /> 行情与分红资料已更新</span><span>{showUpdates ? '收起动态' : '查看动态'}<ChevronRight className={showUpdates ? styles.rotated : ''} size={16} /></span></button>{showUpdates && <div className={styles.updateBody}>这是演示动态。当前共有 {stocks.length} 只示例股票；所有价格与分红均为展示样本。点击股票名称可打开详情，点击“问助手”可带入该股票。</div>}</div>
      <section className={styles.watchlistPanel} aria-label="自选股票">
        <div className={styles.toolbar}><div className={styles.toolbarStart}><strong className={styles.activeTab}>{group?.name ?? '全部自选'} <small>{stocks.filter(stock => groupId === 'all' || stock.group === groupId).length}</small></strong><button type="button" className={styles.textButton} onClick={() => onNotice('此原型重点体验三栏联动；新增候选可在右侧选择分组。')}><ListChecks size={16} /> 批量分组</button><label className={styles.checkbox}><input type="checkbox" checked={heldOnly} onChange={event => setHeldOnly(event.target.checked)} />仅持仓</label></div>
          <div className={styles.filters}><label className={styles.search}><Search size={16} /><input aria-label="搜索股票" placeholder="搜索名称或代码" value={search} onChange={event => setSearch(event.target.value)} /></label><select aria-label="股票状态" value={status} onChange={event => setStatus(event.target.value)}><option value="all">全部</option><option value="monitoring">监控中</option><option value="attention">需关注</option></select><select aria-label="股票排序" value={sort} onChange={event => setSort(event.target.value)}><option value="default">机会优先</option><option value="yield">股息率优先</option></select></div>
        </div>
        {visible.length ? renderStockTable() : <div className={styles.empty}><Search size={26} /><strong>没有符合条件的股票</strong><p>试试其他名称，或清除当前筛选。</p><button type="button" className={styles.secondaryButton} onClick={() => { setSearch(''); setHeldOnly(false); setStatus('all'); }}>清除筛选</button></div>}
        <div className={styles.tableFooter}>显示 {visible.length} / {stocks.length} 只<span>点击股票查看详情，问答保留在右侧</span></div>
      </section>
      <p className={styles.pageHint}><SlidersHorizontal size={14} /> 拖动两侧分隔线调整宽度，双击恢复默认。</p>
    </>}

    {page === 'holdings' && <><div className={styles.detailMetrics}><div><span>示例持仓市值</span><strong>{money(owned.reduce((sum, stock) => sum + stock.price * stock.shares, 0))}</strong></div><div><span>已记录股票</span><strong>{owned.length} <small>只</small></strong></div><div><span>数据状态</span><strong className={styles.smallMetric}>本地展示样本</strong></div></div><section className={styles.panel}><div className={styles.sectionHeader}><h2>当前持仓</h2></div><div className={styles.list}>{owned.map(stock => <button type="button" key={stock.id} onClick={() => onSelectStock(stock)}><StockIdentity stock={stock} /><span><strong>{stock.shares} 股</strong><small>平均 {money(stock.cost)}</small></span><ChevronRight size={18} /></button>)}</div></section></>}

    {page === 'dividends' && <section className={styles.panel}><div className={styles.sectionHeader}><div><h2>年度分红资料</h2><p>选择股票查看分红依据的展示效果</p></div><span className={styles.previewBadge}>均为示例</span></div><div className={styles.list}>{stocks.map(stock => <button type="button" key={stock.id} onClick={() => onSelectStock(stock)}><StockIdentity stock={stock} /><span><strong>{money(stock.dps)} / 股</strong><small>历史估算 DPS</small></span><ChevronRight size={18} /></button>)}</div></section>}

    {page === 'alerts' && <section className={styles.panel}><div className={styles.sectionHeader}><div><h2>待处理提醒</h2><p>忽略仅影响这次原型体验，刷新后恢复</p></div></div>{['mobile', 'power'].filter(id => !dismissed.includes(id)).map(id => { const stock = stocks.find(item => item.id === id)!; return <div className={styles.alertRow} key={id}><div><strong>{stock.name} · 接近一级买入区</strong><p>示例提醒 · 查看详情后可以继续向助手提问</p></div><div className={styles.inlineActions}><button type="button" className={styles.textButton} onClick={() => onSelectStock(stock)}>查看详情</button><button type="button" className={styles.secondaryButton} onClick={() => setDismissed(current => [...current, id])}>忽略</button></div></div>; })}{dismissed.length === 2 && <div className={styles.empty}><Check size={26} /><strong>示例提醒已处理</strong><button type="button" className={styles.textButton} onClick={() => setDismissed([])}>恢复示例</button></div>}</section>}

    {page === 'settings' && <section className={styles.panel}><div className={styles.sectionHeader}><div><h2>原型显示设置</h2><p>这些选项只影响当前预览页面</p></div></div><label className={styles.settingRow}><span><strong>紧凑股票行</strong><small>返回自选看板查看行间距变化</small></span><input type="checkbox" checked={compactRows} onChange={event => setCompactRows(event.target.checked)} /></label><div className={styles.settingRow}><span><strong>AI 与后端连接</strong><small>未连接。所有问答为本地预设演示，数据不上传。</small></span><span className={styles.previewBadge}>纯 UI 原型</span></div><div className={styles.settingRow}><span><strong>界面体验</strong><small>侧栏宽度与收起状态会在当前浏览器中记住。</small></span><button type="button" className={styles.textButton} onClick={onOpenAssistant}>打开助手 <ArrowUpRight size={16} /></button></div></section>}
  </div>;
}
