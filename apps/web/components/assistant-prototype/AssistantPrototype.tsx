'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Bell, ChartNoAxesCombined, ChevronsLeft, ChevronsRight, CircleHelp, Layers, LayoutGrid, Menu, Plus, RotateCcw, Settings, Sparkles, UserRound, X } from 'lucide-react';
import { PrototypeWorkspace } from './PrototypeWorkspace';
import { PrototypeAssistant } from './PrototypeAssistant';
import { usePrototypeLayout } from './usePrototypeLayout';
import { candidates, groups, initialMessages, initialStocks, type PrototypeMessage, type PrototypeStock, type WorkspacePage } from './data';
import s from './AssistantPrototype.module.css';

type Confirmation = { kind: 'scope'; scope: string } | { kind: 'add'; stock: PrototypeStock } | { kind: 'new' } | { kind: 'reset' } | { kind: 'restore' };
type MobilePanel = 'main' | 'nav' | 'assistant';
const navigation: { id: WorkspacePage; label: string; icon: typeof LayoutGrid }[] = [
  { id: 'watchlist', label: '自选看板', icon: LayoutGrid },
  { id: 'holdings', label: '持仓与股息', icon: Layers },
  { id: 'dividends', label: '分红资料', icon: ChartNoAxesCombined },
  { id: 'alerts', label: '提醒中心', icon: Bell },
];

export function AssistantPrototype() {
  const [temporaryRightOpen, setTemporaryRightOpen] = useState(false);
  const layout = usePrototypeLayout(temporaryRightOpen);
  const [mobilePanel, setMobilePanel] = useState<MobilePanel>('main');
  const [page, setPage] = useState<WorkspacePage>('watchlist');
  const [groupId, setGroupId] = useState('all');
  const [stocks, setStocks] = useState(initialStocks);
  const [selectedStock, setSelectedStock] = useState<PrototypeStock | null>(null);
  const [scope, setScope] = useState('发现新股票');
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState(initialMessages);
  const [generating, setGenerating] = useState(false);
  const [phase, setPhase] = useState('');
  const [unread, setUnread] = useState(false);
  const [notice, setNotice] = useState('');
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [resetVersion, setResetVersion] = useState(0);
  const [chatRevealVersion, setChatRevealVersion] = useState(0);
  const [targetGroup, setTargetGroup] = useState('observe');
  const [savedDraft, setSavedDraft] = useState<{ draft: string; scope: string; messages: PrototypeMessage[] } | null>(null);
  const central = useRef<HTMLElement>(null);
  const assistant = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const backScroll = useRef(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const messageSequence = useRef(0);
  const previousMobile = useRef(layout.mobile);
  const mobileReturn = useRef<MobilePanel>('main');
  const restoreFocus = useRef<HTMLElement | null>(null);
  const activeArea = useRef<'main' | 'assistant'>('main');
  const activeControl = useRef<HTMLElement | null>(null);

  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);
  useEffect(() => {
    if (!notice) return;
    const timeout = setTimeout(() => setNotice(''), 4500);
    return () => clearTimeout(timeout);
  }, [notice]);
  useEffect(() => {
    if (previousMobile.current === layout.mobile) return;
    if (layout.mobile) setMobilePanel(activeArea.current);
    else if (mobilePanel === 'assistant') setTemporaryRightOpen(true);
    previousMobile.current = layout.mobile;
  }, [layout.mobile, mobilePanel]);
  useEffect(() => {
    if (confirmation) {
      restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.current?.showModal();
    } else {
      dialog.current?.close();
      restoreFocus.current?.focus();
    }
  }, [confirmation]);

  // Fullscreen narrow-screen views keep keyboard focus within the active surface.
  useEffect(() => {
    if (!layout.mobile || mobilePanel === 'main') return;
    const container = mobilePanel === 'assistant' ? assistant.current : document.getElementById('prototype-navigation');
    if (!container?.contains(document.activeElement)) {
      if (activeControl.current && container?.contains(activeControl.current) && activeControl.current.getClientRects().length) activeControl.current.focus();
      else container?.querySelector<HTMLElement>('button, select')?.focus();
    }
    const trap = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || dialog.current?.open) return;
      const elements = [...(container?.querySelectorAll<HTMLElement>('button, a, input, select, textarea, [tabindex="0"]') ?? [])]
        .filter(element => element.getClientRects().length > 0 && !element.hasAttribute('disabled'));
      const first = elements[0]; const last = elements.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', trap);
    return () => document.removeEventListener('keydown', trap);
  }, [layout.mobile, mobilePanel]);

  const openAssistant = () => {
    if (!layout.mobile) { setTemporaryRightOpen(false); layout.openRight(); }
    setMobilePanel('assistant');
    setUnread(false);
  };
  const collapseAssistant = () => {
    if (layout.mobile) {
      setMobilePanel('main');
      requestAnimationFrame(() => document.getElementById('prototype-open-assistant-mobile')?.focus());
    } else {
      setTemporaryRightOpen(false);
      layout.toggleRight();
      requestAnimationFrame(() => document.getElementById('prototype-open-assistant')?.focus());
    }
  };
  const navigate = (next: WorkspacePage, group = 'all') => {
    setPage(next); setGroupId(group); setSelectedStock(null); setMobilePanel('main');
    central.current?.scrollTo({ top: 0 });
  };
  const showStock = (stock: PrototypeStock) => {
    if (!selectedStock) backScroll.current = central.current?.scrollTop ?? 0;
    setSelectedStock(stock); setMobilePanel('main');
    central.current?.scrollTo({ top: 0 });
  };
  const goBack = () => {
    setSelectedStock(null);
    requestAnimationFrame(() => central.current?.scrollTo({ top: backScroll.current }));
  };
  const changeScope = (next: string) => {
    openAssistant();
    setChatRevealVersion(version => version + 1);
    if (next === scope) return;
    if (draft.trim()) { setConfirmation({ kind: 'scope', scope: next }); return; }
    setScope(next); setNotice(`下一条问题将分析「${next}」，当前回答保持原研究对象。`);
  };
  const stop = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null; setGenerating(false); setPhase('');
    setNotice('已停止演示生成，已发送的问题仍保留。');
  };
  const send = (input?: string) => {
    const text = (input ?? draft).trim();
    if (!text || generating) return;
    const requestScope = scope;
    const id = `prototype-${++messageSequence.current}`;
    const stock = [...stocks, ...candidates].find(item => item.name === requestScope);
    setMessages(previous => [...previous, { id, role: 'user', text, scope: requestScope }]);
    setDraft(''); setGenerating(true); setPhase('获取示例数据');
    let step = 0;
    timer.current = setInterval(() => {
      step++;
      if (step === 1) setPhase('整理示例指标');
      else if (step === 2) setPhase('展示演示回复');
      else {
        if (timer.current) clearInterval(timer.current);
        timer.current = null;
        const noResults = /零结果|没有符合/.test(text);
        const resultStocks = stock ? [stock] : requestScope === '发现新股票' ? candidates : stocks.filter(item => requestScope === '全部自选' || groups.find(group => group.id === item.group)?.name === requestScope).slice(0, 2);
        setMessages(previous => [...previous, {
          id: `${id}-answer`, role: 'assistant', scope: requestScope,
          text: noResults ? '这是零结果状态的演示。可以调整筛选条件，再查看其他示例。' : `本轮对象是「${requestScope}」。以下为固定示例回复，可点击股票详情，体验中间页面与会话的联动。`,
          candidates: noResults ? [] : resultStocks,
        }]);
        setGenerating(false); setPhase(''); setUnread(true);
      }
    }, 700);
  };
  const requestNew = () => {
    if (generating) { setNotice('演示正在进行，可先停止生成或等待完成。'); return; }
    if (draft.trim()) setConfirmation({ kind: 'new' });
    else { setMessages([]); setDraft(''); }
  };
  const add = (stock: PrototypeStock) => {
    if (stocks.some(item => item.id === stock.id)) { setNotice('这只股票已在本次原型的自选中。'); return; }
    setTargetGroup('observe'); setConfirmation({ kind: 'add', stock });
  };
  const restoreSavedDraft = () => {
    if (!savedDraft) return;
    setDraft(savedDraft.draft); setScope(savedDraft.scope); setMessages(savedDraft.messages); setSavedDraft(null);
  };
  const applyConfirmation = () => {
    if (confirmation?.kind === 'add') {
      const group = groups.find(item => item.id === targetGroup)!;
      setStocks(previous => previous.some(item => item.id === confirmation.stock.id) ? previous : [...previous, { ...confirmation.stock, group: group.id, color: group.color }]);
      setNotice(`已在本次原型中加入「${group.name}」。刷新页面后恢复示例数据。`);
    } else if (confirmation?.kind === 'scope') {
      setScope(confirmation.scope); setDraft('');
    } else if (confirmation?.kind === 'new') { setMessages([]); setDraft(''); }
    else if (confirmation?.kind === 'restore') restoreSavedDraft();
    else if (confirmation?.kind === 'reset') {
      if (timer.current) clearInterval(timer.current);
      timer.current = null; setGenerating(false); setPhase('');
      setTemporaryRightOpen(false); layout.reset(); setStocks(initialStocks); setMessages(initialMessages);
      setDraft(''); setScope('发现新股票'); setSelectedStock(null); setPage('watchlist'); setGroupId('all');
      setSavedDraft(null); setUnread(false); setNotice('原型已重置。');
      setResetVersion(version => version + 1);
    }
    setConfirmation(null);
  };

  return (
    <div className={s.root} data-mobile={layout.mobile} data-dragging={layout.dragging} style={{ '--prototype-left': `${layout.leftWidth}px`, '--prototype-right': `${layout.rightWidth}px` } as CSSProperties} onFocusCapture={event => {
      if (assistant.current?.contains(event.target)) { activeArea.current = 'assistant'; activeControl.current = event.target; }
      else if (central.current?.contains(event.target)) { activeArea.current = 'main'; activeControl.current = event.target; }
    }}>
      <header className={s.mobileBar} hidden={!layout.mobile || mobilePanel !== 'main'}>
        <button aria-label="打开导航" onClick={() => { mobileReturn.current = mobilePanel; setMobilePanel('nav'); }}><Menu size={21}/></button>
        <span>股息雷达 <small>交互原型</small></span>
        <button id="prototype-open-assistant-mobile" aria-label="打开股息助手" onClick={openAssistant}><Sparkles size={20}/></button>
      </header>
      <aside id="prototype-navigation" className={s.navigation} data-collapsed={!layout.mobile && layout.leftCollapsed} hidden={layout.mobile && mobilePanel !== 'nav'} aria-label="主导航" role={layout.mobile ? 'dialog' : undefined} aria-modal={layout.mobile || undefined}>
        <div className={s.brand}><img src="/icon.svg" width={38} height={38} alt=""/><span>股息雷达<small>Dividend Radar</small></span></div>
        <div className={s.navigationScroll}>
        <nav className={s.navList} aria-label="业务导航">{navigation.map(({ id, label, icon: Icon }) => <button key={id} title={label} aria-label={label} aria-current={page === id ? 'page' : undefined} className={page === id ? s.selected : ''} onClick={() => navigate(id)}><Icon size={20}/><span>{label}</span>{id === 'alerts' && <em>2</em>}</button>)}</nav>
        <div className={s.groups} hidden={!layout.mobile && layout.leftCollapsed}>
          <div className={s.sectionTitle}>我的分组 <button aria-label="添加分组示例说明" onClick={() => setNotice('分组使用三组固定示例，可在助手中体验将候选加入分组。')}><Plus size={17}/></button></div>
          <button className={s.group} aria-pressed={page === 'watchlist' && groupId === 'all'} onClick={() => navigate('watchlist')}><LayoutGrid size={16}/><span>全部自选</span><small>{stocks.length}</small></button>
          {groups.map(group => <button key={group.id} className={s.group} aria-pressed={page === 'watchlist' && groupId === group.id} onClick={() => navigate('watchlist', group.id)}><i style={{ background: group.color }}/><span>{group.name}</span><small>{stocks.filter(stock => stock.group === group.id).length}</small></button>)}
        </div>
        <div className={s.navList}><button aria-label="股息助手" title="股息助手" onClick={openAssistant}><Sparkles size={20}/><span>股息助手</span></button><button title="设置" aria-label="设置" className={page === 'settings' ? s.selected : ''} onClick={() => navigate('settings')}><Settings size={20}/><span>设置</span></button></div>
        </div>
        <div className={s.navBottom}>
          <button className={s.help} title="操作提示" aria-label="操作提示" onClick={() => setNotice('拖动两侧分隔线调宽，双击复位；问助手带入股票，查看详情联动中间。所有回复均为本地演示。')}><CircleHelp size={17}/><span>原型操作提示</span></button>
          <button className={s.help} title="重置原型" aria-label="重置原型" onClick={() => setConfirmation({ kind: 'reset' })}><RotateCcw size={17}/><span>重置原型</span></button>
          <div className={s.profile}><i><UserRound size={19}/></i><span>投资者<small>示例身份</small></span></div>
          <button className={s.collapseNav} aria-label={layout.mobile ? '关闭导航' : layout.leftCollapsed ? '展开导航' : '收起导航'} onClick={() => { if (layout.mobile) setMobilePanel(mobileReturn.current); else layout.toggleLeft(); }}>
            {layout.leftCollapsed && !layout.mobile ? <ChevronsRight size={20}/> : <ChevronsLeft size={20}/>}<span>{layout.mobile ? '返回' : '收起侧边栏'}</span>
          </button>
        </div>
        {!layout.mobile && <div className={s.resizeLeft} {...layout.leftHandleProps}><i/></div>}
      </aside>
      <main ref={central} className={s.main} hidden={layout.mobile && mobilePanel !== 'main'} aria-label="业务工作区">
        <PrototypeWorkspace key={resetVersion} stocks={stocks} groupId={groupId} page={page} selectedStock={selectedStock} onSelectStock={showStock} onBack={goBack} onAsk={stock => changeScope(stock.name)} onNotice={setNotice} onOpenAssistant={openAssistant}/>
        {page === 'watchlist' && !selectedStock && <button className={s.analyzeGroup} onClick={() => changeScope(groupId === 'all' ? '全部自选' : groups.find(group => group.id === groupId)!.name)}><Sparkles size={16}/>分析当前{groupId === 'all' ? '自选' : '分组'}</button>}
      </main>
      <aside ref={assistant} className={s.assistant} hidden={layout.mobile && mobilePanel !== 'assistant'} aria-label="股息助手工作区" role={layout.mobile ? 'dialog' : undefined} aria-modal={layout.mobile || undefined}>
        {!layout.mobile && <div className={s.resizeRight} {...layout.rightHandleProps}><i/></div>}
        <div className={s.assistantFull} hidden={!layout.mobile && layout.rightCollapsed}>
          {savedDraft && <div className={s.restoreDraft}>已保留上一会话的草稿<button onClick={() => { if (generating) { setNotice('请先停止或等待当前演示。'); return; } if (draft.trim()) setConfirmation({ kind: 'restore' }); else restoreSavedDraft(); }}>恢复</button></div>}
          <PrototypeAssistant key={resetVersion} chatRevealVersion={chatRevealVersion} scope={scope} draft={draft} onDraftChange={setDraft} messages={messages} generating={generating} phase={phase} onSend={send} onStop={stop} onCollapse={collapseAssistant} onDetail={showStock} onScopeChange={changeScope} onAdd={add} addedIds={stocks.map(stock => stock.id)} onNewConversation={requestNew} onNotice={setNotice}/>
        </div>
        <div className={s.assistantRail} hidden={layout.mobile || !layout.rightCollapsed}>
          <button id="prototype-open-assistant" aria-label="展开助手" title="展开股息助手" onClick={openAssistant}><ChevronsLeft size={20}/></button>
          <button aria-label="查看助手会话" title={generating ? '演示生成中' : unread ? '有新结果' : '股息助手'} onClick={openAssistant}><Sparkles size={19}/>{(generating || unread) && <i className={generating ? s.pulse : ''}/>}</button>
          <span>股息助手</span>
        </div>
      </aside>
      {notice && <div className={s.toast} role="status">{notice}<button aria-label="关闭提示" onClick={() => setNotice('')}><X size={16}/></button></div>}
      <dialog ref={dialog} className={s.confirm} aria-labelledby="prototype-confirm-title" onCancel={() => setConfirmation(null)}>
        <div className={s.confirmHead}><h2 id="prototype-confirm-title">{confirmation?.kind === 'add' ? '加入自选分组' : confirmation?.kind === 'reset' ? '重置交互原型？' : '保留未发送的草稿？'}</h2><button aria-label="取消操作" onClick={() => setConfirmation(null)}><X size={20}/></button></div>
        {confirmation?.kind === 'add' ? <><p>{confirmation.stock.name} · {confirmation.stock.symbol}</p><label>目标分组<select aria-label="目标分组" value={targetGroup} onChange={event => setTargetGroup(event.target.value)}>{groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label><p className={s.muted}>仅更新这次原型的示例列表，刷新后恢复。</p></> : <p>{confirmation?.kind === 'reset' ? '恢复示例股票、初始对话和默认栏宽。此操作只影响原型。' : confirmation?.kind === 'scope' ? `下一条问题将使用「${confirmation.scope}」。原范围是「${scope}」，当前输入尚未发送。` : confirmation?.kind === 'restore' ? '恢复上一会话将替换当前未发送的输入。可以继续编辑当前草稿。' : '新会话将使用空输入，当前草稿尚未发送。'}</p>}
        <div className={s.confirmActions}>
          <button onClick={() => setConfirmation(null)}>{confirmation?.kind === 'scope' || confirmation?.kind === 'new' ? '继续编辑' : '取消'}</button>
          {confirmation?.kind === 'scope' && <button disabled={generating} title={generating ? '等待演示完成或停止生成后可新建会话' : undefined} onClick={() => { setSavedDraft({ draft, scope, messages }); setScope(confirmation.scope); setDraft(''); setMessages([]); setConfirmation(null); }}>保留草稿并新建会话</button>}
          <button className={s.primary} onClick={applyConfirmation}>{confirmation?.kind === 'add' ? '确认加入' : confirmation?.kind === 'reset' ? '确认重置' : '放弃草稿并继续'}</button>
        </div>
      </dialog>
    </div>
  );
}
