/** Synthetic fixtures for the isolated UI prototype. Never load account data here. */
export interface PrototypeStock {
  id: string;
  name: string;
  symbol: string;
  initial: string;
  group: string;
  color: string;
  price: number;
  yieldPct: number;
  dps: number;
  shares: number;
  cost: number;
  target: number | null;
  gap: string;
  industry: string;
  change20: string;
  reason: string;
  risk: string;
}

export type WorkspacePage = 'watchlist' | 'holdings' | 'dividends' | 'alerts' | 'settings';

export interface PrototypeMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  scope: string;
  candidates?: PrototypeStock[];
}

export const groups = [
  { id: 'core', name: '核心收息', color: '#d4eadf' },
  { id: 'default', name: '默认自选', color: '#efd9e1' },
  { id: 'observe', name: '观察区', color: '#f2e8bb' },
];

export const initialStocks: PrototypeStock[] = [
  { id: 'mobile', name: '中国移动', symbol: '600941.SH', initial: '中', group: 'core', color: '#d4eadf', price: 99.93, yieldPct: 4.52, dps: 4.52, shares: 100, cost: 95, target: 95, gap: '0.24', industry: '通信', change20: '+2.10%', reason: '分红历史与当前策略接近，可继续观察趋势。', risk: '关注资本开支与分红政策变化。' },
  { id: 'cmb', name: '招商银行', symbol: '600036.SH', initial: '招', group: 'default', color: '#efd9e1', price: 42.56, yieldPct: 4.46, dps: 1.9, shares: 0, cost: 0, target: 40, gap: '0.29', industry: '银行', change20: '+1.60%', reason: '作为历史分红与趋势分析的交互示例。', risk: '关注息差和资产质量。' },
  { id: 'pingan', name: '中国平安', symbol: '601318.SH', initial: '平', group: 'core', color: '#d4eadf', price: 53.41, yieldPct: 4.64, dps: 2.48, shares: 100, cost: 50, target: 50.5, gap: '0.27', industry: '保险', change20: '+2.80%', reason: '用统一快照查看股息与趋势变化。', risk: '关注投资收益与保险业务变化。' },
  { id: 'telecom', name: '中国电信', symbol: '601728.SH', initial: '电', group: 'core', color: '#d4eadf', price: 6.62, yieldPct: 3.78, dps: .25, shares: 200, cost: 6, target: 6, gap: '0.39', industry: '通信', change20: '+1.20%', reason: '展示已有自选的分析入口与详情联动。', risk: '关注行业竞争和现金流。' },
  { id: 'power', name: '长江电力', symbol: '600900.SH', initial: '长', group: 'observe', color: '#f2e8bb', price: 29.48, yieldPct: 2.95, dps: .87, shares: 0, cost: 0, target: 28, gap: '0.16', industry: '公用事业', change20: '+1.90%', reason: '展示观察分组的筛选状态。', risk: '关注来水与估值变化。' },
  { id: 'bocom', name: '交通银行', symbol: '601328.SH', initial: '交', group: 'default', color: '#efd9e1', price: 8.42, yieldPct: 5.11, dps: .43, shares: 0, cost: 0, target: null, gap: '—', industry: '银行', change20: '+1.40%', reason: '尚未设置个人买入档位。', risk: '关注息差与资产质量。' },
];

export const candidates: PrototypeStock[] = [
  { id: 'shenhua', name: '中国神华', symbol: '601088.SH', initial: '神', group: 'observe', color: '#f2e8bb', price: 38.5, yieldPct: 5.2, dps: 2, shares: 0, cost: 0, target: null, gap: '—', industry: '煤炭', change20: '+3.80%', reason: '分红历史较完整，近期趋势改善。', risk: '关注煤价周期与分红变化。' },
  { id: 'hydro', name: '华能水电', symbol: '600025.SH', initial: '华', group: 'observe', color: '#f2e8bb', price: 9.2, yieldPct: 3.6, dps: .33, shares: 0, cost: 0, target: null, gap: '—', industry: '公用事业', change20: '+4.10%', reason: '趋势逐步改善，可继续观察。', risk: '关注来水变化与估值。' },
];

export const initialMessages: PrototypeMessage[] = [
  { id: 'initial-question', role: 'user', scope: '发现新股票', text: '参考核心收息，找两只股息符合、趋势改善的新股票。' },
  { id: 'initial-answer', role: 'assistant', scope: '发现新股票', text: '下面用 2 只示例候选演示研究结果。可以查看依据、对比，或在中间打开股票详情。', candidates },
];

export const money = (value: number) => `¥${value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
