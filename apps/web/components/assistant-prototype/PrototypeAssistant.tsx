"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowLeft, ArrowUp, ArrowUpRight, Bell, Check, ChevronRight, ChevronsRight, Clock3, History, MessageCircle, Plus, SlidersHorizontal, Sparkles, Square, TrendingUp, UserRound } from 'lucide-react';
import { candidates, groups, initialStocks, money, type PrototypeMessage, type PrototypeStock } from './data';
import styles from './PrototypeAssistant.module.css';

interface PrototypeAssistantProps {
  chatRevealVersion: number;
  scope: string;
  draft: string;
  onDraftChange: (value: string) => void;
  messages: PrototypeMessage[];
  generating: boolean;
  phase: string;
  onSend: (text?: string) => void;
  onStop: () => void;
  onCollapse: () => void;
  onDetail: (stock: PrototypeStock) => void;
  onScopeChange: (scope: string) => void;
  onAdd: (stock: PrototypeStock) => void;
  addedIds: string[];
  onNewConversation: () => void;
  onNotice: (text: string) => void;
}

type View = 'chat' | 'tracking' | 'history' | 'preferences' | 'evidence' | 'compare';

const viewNames: Record<Exclude<View, 'chat'>, string> = {
  tracking: '跟踪变化', history: '会话历史', preferences: '研究偏好', evidence: '分析依据', compare: '候选对比',
};

export function PrototypeAssistant(props: PrototypeAssistantProps) {
  const { scope, draft, onDraftChange, messages, generating, phase, onSend, onStop, onCollapse, onDetail, onScopeChange, onAdd, addedIds, onNewConversation, onNotice } = props;
  const [view, setView] = useState<View>('chat');
  const [evidenceStock, setEvidenceStock] = useState<PrototypeStock>(candidates[0]);
  const [comparison, setComparison] = useState<string[]>([]);
  const [tracking, setTracking] = useState<string[]>([]);
  const [holdings, setHoldings] = useState(false);
  const [minimumYield, setMinimumYield] = useState('3.50');
  const [excludedBank, setExcludedBank] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const messagesElement = useRef<HTMLDivElement>(null);
  const inputElement = useRef<HTMLTextAreaElement>(null);
  const returnElement = useRef<HTMLButtonElement>(null);
  const historyTrigger = useRef<HTMLButtonElement>(null);
  const scrollPosition = useRef(0);
  const nearBottom = useRef(true);
  const previousMessageCount = useRef(messages.length);
  const previousScope = useRef(scope);
  const stockOptions = [...initialStocks, ...candidates];
  const selectedComparison = stockOptions.filter(stock => comparison.includes(stock.id));
  const latestCandidates = [...messages].reverse().find(message => message.role === 'assistant')?.candidates ?? [];

  const changeView = (next: View) => {
    if (view === 'chat' && messagesElement.current) scrollPosition.current = messagesElement.current.scrollTop;
    setView(next);
  };

  useEffect(() => { setView('chat'); }, [props.chatRevealVersion]);

  useEffect(() => {
    if (previousScope.current === scope) return;
    previousScope.current = scope;
    // A deliberate context change from the workspace should reveal the next question's scope.
    setView('chat');
  }, [scope]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (view === 'chat' && messagesElement.current) messagesElement.current.scrollTop = scrollPosition.current;
      if (view !== 'chat' && view !== 'tracking') returnElement.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [view]);

  useEffect(() => {
    if (messages.length === previousMessageCount.current) return;
    const newConversation = messages.length < previousMessageCount.current;
    previousMessageCount.current = messages.length;
    if (newConversation) {
      scrollPosition.current = 0;
      nearBottom.current = true;
      setUnseen(false);
      return;
    }
    if (view === 'chat' && nearBottom.current && messagesElement.current && messagesElement.current.clientHeight > 0) {
      messagesElement.current.scrollTop = messagesElement.current.scrollHeight;
      scrollPosition.current = messagesElement.current.scrollTop;
    } else setUnseen(true);
  }, [messages.length, view]);

  const returnToChat = () => {
    changeView('chat');
    requestAnimationFrame(() => historyTrigger.current?.focus());
  };

  const showLatest = () => {
    const element = messagesElement.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    nearBottom.current = true;
    scrollPosition.current = element.scrollTop;
    setUnseen(false);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!draft.trim() || generating) return;
    nearBottom.current = true;
    onSend();
  };

  const handleComposerKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (!generating && draft.trim()) { nearBottom.current = true; onSend(); }
    }
  };

  const toggleCompare = (stock: PrototypeStock) => {
    setComparison(current => current.includes(stock.id) ? current.filter(id => id !== stock.id) : [...current, stock.id].slice(0, 5));
  };

  const toggleTracking = (stock: PrototypeStock) => {
    const active = tracking.includes(stock.id);
    setTracking(current => active ? current.filter(id => id !== stock.id) : [...current, stock.id]);
    onNotice(active ? `已暂停 ${stock.name} 的示例跟踪` : `已开启 ${stock.name} 的示例跟踪，仅在当前原型中展示`);
  };

  const renderCandidate = (stock: PrototypeStock, key: string) => (
    <article className={styles.candidate} key={key} aria-label={`${stock.name}候选`}>
      <div className={styles.candidateTop}>
        <div><h3>{stock.name}</h3><p>{stock.symbol} · {stock.industry}</p></div>
        <label className={styles.compareCheck}><input type="checkbox" checked={comparison.includes(stock.id)} onChange={() => toggleCompare(stock)} aria-label={`对比${stock.name}`} />对比</label>
      </div>
      <div className={styles.facts}>
        <div className={styles.tags}><span><Check size={13} />股息符合</span><span><TrendingUp size={13} />趋势改善</span></div>
        <dl><div><dt>历史估算股息率</dt><dd>{stock.yieldPct.toFixed(2)}%</dd></div><div><dt>20 日变化</dt><dd>{stock.change20}</dd></div></dl>
      </div>
      <p className={styles.level}>个人买入档位：{stock.target === null ? '尚未设置' : money(stock.target)}</p>
      <div className={styles.reason}><p><span>理由</span>{stock.reason}</p><p><span>风险</span>{stock.risk}</p></div>
      <div className={styles.candidateActions}>
        <button className={styles.primary} onClick={() => onAdd(stock)} disabled={addedIds.includes(stock.id)}>{addedIds.includes(stock.id) ? <><Check size={13} />已加入</> : '加入分组'}</button>
        <button onClick={() => onDetail(stock)} aria-label={`查看${stock.name}详情`}>查看详情 <ArrowUpRight size={14} /></button>
        <button onClick={() => { setEvidenceStock(stock); changeView('evidence'); }} aria-label={`查看${stock.name}依据`}>查看依据</button>
      </div>
    </article>
  );

  return (
    <section className={styles.assistant} aria-label="股息助手会话" onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.target instanceof Element && event.target.closest('select, [role="combobox"], [role="listbox"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (view !== 'chat') returnToChat();
      else onCollapse();
    }}>
      <header className={styles.header}>
        <div className={styles.title}><Sparkles size={22} /><h2>股息助手</h2></div>
        <div className={styles.headerActions}>
          <button ref={historyTrigger} aria-label="会话历史" title="会话历史" onClick={() => changeView('history')}><History size={18} /></button>
          <button aria-label="新建会话" title="新建会话" onClick={() => { onNewConversation(); changeView('chat'); }}><Plus size={20} /></button>
          <button aria-label="收起助手" title="收起助手，会话继续保留" onClick={onCollapse}><ChevronsRight size={20} /></button>
        </div>
      </header>
      <nav className={styles.tabs} aria-label="助手视图">
        <button aria-pressed={view !== 'tracking'} onClick={() => changeView('chat')}>对话</button>
        <button aria-pressed={view === 'tracking'} onClick={() => changeView('tracking')}>跟踪{tracking.length > 0 && <span>{tracking.length}</span>}</button>
      </nav>

      {view === 'chat' ? <>
        <div className={styles.context}>
          <div className={styles.scopeRow}>
            <label htmlFor="prototype-research-scope">下一条问题的研究范围</label>
            <select id="prototype-research-scope" value={scope} onChange={event => onScopeChange(event.target.value)}>
              {['发现新股票', '全部自选', ...groups.map(group => group.name), ...stockOptions.map(stock => stock.name)].map(value => <option key={value}>{value}</option>)}
            </select>
            <button className={styles.textButton} onClick={() => changeView('preferences')} aria-label="研究偏好"><SlidersHorizontal size={13} />偏好</button>
          </div>
          <div className={styles.contextBottom}><span>参考：<span className={styles.group}>核心收息</span></span><label className={styles.switchLabel}>结合持仓<input type="checkbox" checked={holdings} onChange={event => { setHoldings(event.target.checked); onNotice(event.target.checked ? '已开启示例持仓视图，未读取真实账户数据' : '已关闭示例持仓视图'); }} /><span className={styles.switch} aria-hidden="true" /></label></div>
          <p>趋势截至上一完整交易日 · 示例快照</p>
        </div>
        <div className={styles.messages} ref={messagesElement} data-testid="prototype-messages" onScroll={event => {
          const element = event.currentTarget;
          if (!element.clientHeight) return;
          scrollPosition.current = element.scrollTop;
          nearBottom.current = element.scrollHeight - element.clientHeight - element.scrollTop < 80;
          if (nearBottom.current) setUnseen(false);
        }}>
          {messages.length === 0 && <div className={styles.welcome}>
            <div className={styles.welcomeIcon}><Sparkles size={28} /></div>
            <h3>从你的关注，开始研究</h3>
            <p>先体验提问、查看详情与加入观察的流程。</p>
            {['分析我的自选', '发现新的趋势股', '查看最近变化'].map(text => <button key={text} onClick={() => { onDraftChange(text); inputElement.current?.focus(); }}><MessageCircle size={15} />{text}<ChevronRight size={15} /></button>)}
          </div>}
          {messages.map(message => message.role === 'user' ? <div className={styles.userMessage} key={message.id}><span className={styles.userAvatar}><UserRound size={17} /></span><div><p>{message.text}</p><small>研究范围：{message.scope}</small></div></div> : <div className={styles.answer} key={message.id}>
            <div className={styles.answerIdentity}><span><Sparkles size={18} /></span><strong>股息助手</strong><small>演示回复</small></div>
            <p className={styles.answerText}>{message.text}</p>
            <small className={styles.answerScope}>本轮范围：{message.scope} · 固定示例数据</small>
            {message.candidates?.map(stock => renderCandidate(stock, `${message.id}-${stock.id}`))}
            {!!message.candidates?.length && <button className={styles.textButton} onClick={() => changeView('preferences')}>查看筛选条件与数据范围 <ChevronRight size={14} /></button>}
          </div>)}
          {generating && <div className={styles.progress} role="status"><span className={styles.pulse} /><span>{phase || '正在演示生成过程'}<small>固定示例，不调用 AI 服务</small></span></div>}
          {latestCandidates.length >= 2 && !generating && <button className={styles.suggestion} onClick={() => { setComparison(latestCandidates.map(stock => stock.id)); changeView('compare'); }}><MessageCircle size={15} />{latestCandidates.length === 2 ? '对比这两只' : `对比这 ${latestCandidates.length} 只`}</button>}
        </div>
        {unseen && <button className={styles.newResults} onClick={showLatest}>查看新结果 ↓</button>}
        {comparison.length > 0 && <div className={styles.selectionBar}><span>已选 {comparison.length} 只</span><button onClick={() => changeView('compare')}>开始对比 <ArrowUpRight size={14} /></button><button onClick={() => setComparison([])}>清空</button></div>}
        <form className={styles.composer} onSubmit={submit}>
          <div className={styles.inputBox}>
            <textarea ref={inputElement} aria-label="向股息助手提问" placeholder="继续提问，或分析当前股票…" rows={2} value={draft} onChange={event => onDraftChange(event.target.value)} onKeyDown={handleComposerKey} />
            <div className={styles.inputBottom}><span>Enter 发送 · Shift + Enter 换行</span>{generating ? <button type="button" className={styles.send} onClick={onStop} aria-label="停止生成"><Square size={15} fill="currentColor" /></button> : <button className={styles.send} type="submit" disabled={!draft.trim()} aria-label="发送问题"><ArrowUp size={21} /></button>}</div>
          </div>
          <p>演示模式 · 固定示例回复，未连接 AI</p>
        </form>
      </> : <>
        <div className={styles.subheader}><button ref={returnElement} onClick={returnToChat} aria-label="返回对话"><ArrowLeft size={17} />返回对话</button><h3>{viewNames[view]}</h3></div>
        <div className={styles.subview}>
          {view === 'evidence' && <>
            <div className={styles.evidenceTitle}><span style={{ background: evidenceStock.color }}>{evidenceStock.initial}</span><div><h3>{evidenceStock.name}</h3><p>{evidenceStock.symbol}</p></div></div>
            <div className={styles.sampleNote}>原型内置样例 · 未读取财经接口</div>
            <h4>逐年每股分红</h4>
            <table className={styles.evidenceTable}><thead><tr><th>除息年度</th><th>每股金额（税前）</th></tr></thead><tbody>{[2023, 2024, 2025].map((year, index) => <tr key={year}><td>{year}</td><td>{money(evidenceStock.dps * [.92, .97, 1][index])}</td></tr>)}</tbody></table>
            <h4>趋势指标示例</h4>
            <div className={styles.statRow}><span>20 日变化</span><strong>{evidenceStock.change20}</strong></div>
            <div className={styles.statRow}><span>趋势状态</span><strong>改善</strong></div>
            <div className={styles.statRow}><span>个人买入档位</span><strong>{evidenceStock.target ? money(evidenceStock.target) : '尚未设置'}</strong></div>
            <p className={styles.explanation}>这里只展示依据页面的结构。金额、趋势及结论均为固定样例，正式数据源接入后将显示来源链接和披露时间。</p>
            <button className={styles.outlineButton} onClick={() => onDetail(evidenceStock)}>在中间查看股票详情 <ArrowUpRight size={15} /></button>
            <button className={styles.outlineButton} onClick={() => toggleTracking(evidenceStock)}><Bell size={15} />{tracking.includes(evidenceStock.id) ? '暂停示例跟踪' : '开启示例跟踪'}</button>
          </>}
          {view === 'compare' && <>
            <p className={styles.explanation}>同一口径对照示例。详细表格可横向滚动，加宽右栏也能获得更多阅读空间。</p>
            {selectedComparison.length === 0 ? <div className={styles.empty}><TrendingUp size={28} /><p>先在候选卡勾选要比较的股票。</p><button className={styles.outlineButton} onClick={returnToChat}>返回选择</button></div> : <div className={styles.compareScroll}><table className={styles.compareTable}><thead><tr><th>比较项</th>{selectedComparison.map(stock => <th key={stock.id}>{stock.name}</th>)}</tr></thead><tbody><tr><th>股息率示例</th>{selectedComparison.map(stock => <td key={stock.id}>{stock.yieldPct.toFixed(2)}%</td>)}</tr><tr><th>20 日变化</th>{selectedComparison.map(stock => <td key={stock.id}>{stock.change20}</td>)}</tr><tr><th>行业</th>{selectedComparison.map(stock => <td key={stock.id}>{stock.industry}</td>)}</tr><tr><th>买入档位</th>{selectedComparison.map(stock => <td key={stock.id}>{stock.target ? money(stock.target) : '尚未设置'}</td>)}</tr><tr><th>主要关注</th>{selectedComparison.map(stock => <td key={stock.id}>{stock.risk}</td>)}</tr><tr><th>操作</th>{selectedComparison.map(stock => <td key={stock.id}><button className={styles.textButton} onClick={() => onDetail(stock)}>查看详情</button></td>)}</tr></tbody></table></div>}
          </>}
          {view === 'preferences' && <div className={styles.preferences}>
            <div className={styles.sampleNote}>偏好表单演示 · 不改变固定候选结果</div>
            <label>股息率下限（%）<input type="number" min="0" max="100" step="0.01" value={minimumYield} onChange={event => setMinimumYield(event.target.value)} /></label>
            <label>趋势周期<select defaultValue="20 / 60 个交易日"><option>20 / 60 个交易日</option><option>60 个交易日</option></select></label>
            <label className={styles.checkboxLabel}><input type="checkbox" checked={excludedBank} onChange={event => setExcludedBank(event.target.checked)} />排除银行行业</label>
            <p className={styles.explanation}>市场范围：沪深 A 股。分红历史：优先三个完整年度。本原型仅用固定样例演示交互。</p>
            <button className={styles.primary} onClick={() => { onNotice('偏好已在原型中保留，固定示例结果不会重新筛选'); returnToChat(); }}>保存示例偏好</button>
          </div>}
          {view === 'history' && <>
            <p className={styles.explanation}>当前原型只保留本次打开后的会话，不读取账户历史。</p>
            {messages.length ? <button className={styles.historyItem} onClick={returnToChat}><MessageCircle size={18} /><span><strong>{messages.find(message => message.role === 'user')?.text || '当前会话'}</strong><small>当前会话 · {messages.length} 条消息</small></span><ChevronRight size={16} /></button> : <div className={styles.empty}><Clock3 size={28} /><p>当前还没有问答记录。</p></div>}
            <button className={styles.outlineButton} onClick={() => { onNewConversation(); changeView('chat'); }}><Plus size={16} />新建会话</button>
          </>}
          {view === 'tracking' && <>
            <p className={styles.explanation}>演示跟踪开关与暂停状态，不会运行后台任务或发送通知。</p>
            {candidates.map(stock => <div className={styles.trackingItem} key={stock.id}><div><strong>{stock.name}</strong><p>{tracking.includes(stock.id) ? '示例跟踪已开启' : '未开启跟踪'}</p></div><button className={tracking.includes(stock.id) ? styles.outlineButton : styles.primary} onClick={() => toggleTracking(stock)}>{tracking.includes(stock.id) ? '暂停' : '开启跟踪'}</button></div>)}
            <div className={styles.empty}><Bell size={25} /><p>暂无真实检查记录</p><small>接入数据后，这里将呈现变化摘要。</small></div>
          </>}
        </div>
      </>}
    </section>
  );
}
