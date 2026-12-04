import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {randomUUID} from 'node:crypto';
const browser=await chromium.launch({args:['--no-sandbox']});
const context=await browser.newContext({viewport:{width:1440,height:1000},timezoneId:'Asia/Shanghai'});
await context.addInitScript(()=>{const original=window.setTimeout.bind(window);window.setTimeout=(fn,ms,...args)=>original(fn,ms===20000?500:ms,...args);});
const p=await context.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(10000);
// Every API request is intercepted below; this suite never writes server data.
const base=process.env.RADAR_BROWSER_BASE_URL??'http://127.0.0.1:3187',sid=randomUUID(),gid=randomUUID(),hid=randomUUID(),uid=randomUUID();
const user={id:uid,email:'p1-readonly@example.test',displayName:'P1验收',avatar:null};
const stock={id:sid,symbol:'600941',name:'中国移动',exchange:'SH',group:'核心收息',groupIds:[gid],price:100.12,quoteSource:'tencent',quotedAt:new Date().toISOString(),autoDps:'4.52',sustainableDps:'4.52',buyLevels:[],position:{shares:300,averageCost:90.23,sellAdjustedCost:80.12,targetAmount:null,netInvestment:24036,dilutedCost:80.12},snapshot:null,status:'pending',statusLabel:'待设档位'};
const reminder={id:hid,stockId:sid,stockName:'中国移动',symbol:'600941',levelName:'一级',notificationKind:'approaching',price:100,dividendYield:0.0452,sustainableDps:4.52,message:'接近目标',quoteSource:'tencent',triggeredAt:new Date().toISOString(),readAt:null,resolution:'later',resolutionNote:null,resolvedAt:new Date().toISOString(),snoozedUntil:'2026-11-17T03:00:12.345Z'};
const position={stockId:sid,symbol:'600941',exchange:'SH',name:'中国移动',shares:300,averageCost:90.23,sellAdjustedCost:80.12,targetAmount:null,dilutedCost:80.12,netInvestment:24036,price:100.12,quotedAt:new Date().toISOString(),sustainableDps:4.52,marketValue:30036,costValue:27069,unrealizedPnl:2967,realizedPnl:3033,estimatedAnnualDividend:1356,receivedDividends:0,weight:1,archived:false,watched:true};
const investment={positions:[position],summary:{marketValue:30036,costValue:27069,unrealizedPnl:2967,realizedPnl:3033,estimatedAnnualDividend:1356,receivedDividends:0,unknownCostCount:0,missingQuoteCount:0,missingDividendCount:0,unknownRealizedCount:0},entries:[],opening:[]};
let resolvePayload;let mode='normal';const writes=[],completed=new Map();
let historyPagesEnabled=false;
const history=Array.from({length:45},(_,i)=>({id:randomUUID(),stockId:sid,symbol:'600941',name:`分页流水${i+1}`,kind:['buy','sell','dividend'][i%3],occurredOn:'2026-11-01',shares:i%3===2?null:100,price:i%3===2?null:90,fee:0,amount:i%3===2?100:null,note:null,alertId:null,voidedAt:i===40?'2026-11-02T00:00:00Z':null}));
const delivery=(status,label,canRetry,reason)=>({id:randomUUID(),channel:'bark',target:'fixture',status,attempts:1,maxAttempts:3,lastError:null,nextAttemptAt:new Date().toISOString(),sentAt:null,createdAt:new Date().toISOString(),stockName:label,levelName:'一级',statusLabel:label,canRetry,retryUnavailableReason:reason});
const cancelled=delivery('skipped','已忽略取消',false,'该提醒已取消；撤销处理也不会恢复旧投递');
const retryable=delivery('dead','发送失败',true,null);
const accepted=delivery('sent','渠道已受理',false,'已受理的消息不重复发送');
const conflictDate='2025-06-06';
const dividendEvidence={
 coverage:[{stockId:sid,symbol:'600941.SH',name:stock.name,basis:'three_year_average',note:'历史估算',years:[2023,2024,2025],missingYears:[],
   updatedAt:'2026-11-18T00:00:00Z',refreshError:`同一除息日每股分红金额冲突（${conflictDate}），待核实。保留已有估算和明细，暂停新提醒`,
   annualDividends:[{year:2024,perShare:'0.10',eventCount:1}],annualConflictYears:[2025]}],
 events:[0.10,0.20].map(perShare=>({id:randomUUID(),stockId:sid,symbol:'600941.SH',name:stock.name,perShare,
   exDividendDate:conflictDate,recordDate:'2025-06-05',paymentDate:conflictDate,source:'eastmoney',sourceUrl:'https://example.test',amountConflict:true})),
 calendar:[],changes:[{id:randomUUID(),stockId:sid,symbol:'600941.SH',name:stock.name,previousDps:4.20,
   newDps:4.52,basis:'three_year_average',note:'最新历史估算',changedAt:new Date().toISOString()}],
};

await context.route(/^https?:\/\/[^/]+\.(gtimg\.cn|eastmoney\.com)\//,route=>route.abort());
await context.route('**/api/**',async route=>{const request=route.request(),url=new URL(request.url());let data={};
 if(url.pathname==='/api/auth/session')data={user};
 else if(url.pathname==='/api/dashboard')data={stocks:[stock],notifications:[],alerts:[],history:[reminder],unreadCount:1,pendingCount:1};
 else if(url.pathname==='/api/watchlists')data={groups:[{id:gid,name:'核心收息',color:'#d4e9df',sortOrder:0,stockCount:1}]};
 else if(url.pathname==='/api/notifications/channels')data={channels:[]};
 else if(url.pathname==='/api/dividends')data=dividendEvidence;
 else if(url.pathname==='/api/notifications/alerts')data={history:[reminder],nextCursor:null};
 else if(url.pathname.endsWith('/resolve')){resolvePayload=request.postDataJSON();Object.assign(reminder,{resolution:resolvePayload.resolution,resolutionNote:resolvePayload.note===undefined?reminder.resolutionNote:resolvePayload.note||null});if('snoozedUntil' in resolvePayload)reminder.snoozedUntil=resolvePayload.snoozedUntil;data={};}
 else if(url.pathname==='/api/investments')data=investment;
 else if(url.pathname===`/api/investments/positions/${sid}/opening`)data={opening:{stockId:sid,shares:300,averageCost:90.23,targetAmount:null,openingAsOf:'2026-01-01',revision:1,needsDateVerification:false}};
 else if(url.pathname==='/api/investments/entries'&&request.method()==='GET'){
   const rows=historyPagesEnabled?history.filter(e=>(!url.searchParams.has('kind')||e.kind===url.searchParams.get('kind'))&&(url.searchParams.get('showVoided')==='true'||!e.voidedAt)):[];
   const start=url.searchParams.has('cursor')?rows.findIndex(e=>e.id===url.searchParams.get('cursor'))+1:0;
   data={entries:rows.slice(start,start+20),nextCursor:rows.length>start+20?rows[start+19].id:null};
 }
 else if(url.pathname==='/api/notifications/deliveries'){
   const rows=url.searchParams.get('status')==='attention'?[cancelled,retryable]:[cancelled,retryable,accepted];
   data=url.searchParams.has('cursor')?{deliveries:rows.slice(2),nextCursor:null}:{deliveries:rows.slice(0,2),nextCursor:rows.length>2?retryable.id:null};
 }
 else if(url.pathname==='/api/system/status')data={runs:[
   {task:'dividend-monitor',status:'partial',state:'partial',detail:{errors:2},durationMs:150,createdAt:new Date().toISOString(),summary:'部分执行失败：分红更新异常',lastSuccessAt:new Date().toISOString(),consecutiveFailures:2,stale:false},
   {task:'refresh-jobs',status:'ok',state:'stale',detail:{},durationMs:100,createdAt:new Date().toISOString(),summary:'任务长时间未更新，请检查后台服务',lastSuccessAt:new Date().toISOString(),consecutiveFailures:0,stale:true}
 ],deliveryFailures:0,deliveryDead:1,pendingRefreshes:0};
 else if(url.pathname==='/api/system/protection')data={checks:['recovery','backup','restore'].map((id,i)=>({id,label:['自动恢复','本机自动备份','备份恢复验证'][i],message:['访问正常','备份已校验','恢复验证通过'][i],attention:false,checkedAt:new Date().toISOString(),lastSuccessAt:new Date().toISOString()}))};
 else if(url.pathname.startsWith('/api/investments/requests/')){const id=url.pathname.split('/').at(-1);data=completed.get(id)??{status:'unknown',kind:url.searchParams.get('kind')};}
 else if((url.pathname==='/api/investments/entries'&&request.method()==='POST')||url.pathname==='/api/investments/import/commit'){
   const body=request.postDataJSON(),kind=url.pathname.endsWith('/commit')?'import':'entry';writes.push({body,kind});
   if(mode==='retry401'){await route.fulfill({status:401,json:{error:'请先登录'}});return;}
   if(mode==='saved-timeout'){completed.set(body.requestId,{status:'completed',kind,id:randomUUID(),imported:1});return;}
   if(mode==='unsaved-timeout')return;
   completed.set(body.requestId,{status:'completed',kind,id:randomUUID(),imported:1});data=kind==='import'?{imported:1}:{id:randomUUID()};
 }else if(url.pathname==='/api/investments/import/preview')data={valid:true,rows:[{line:2,symbol:'600941',exchange:'SH',stockId:sid,name:'中国移动',shares:200,averageCost:90,targetAmount:null,errors:[]}]};
 await route.fulfill({json:data});
});
const button=(name)=>p.getByRole('button',{name,exact:true});
const portfolio=()=>p.getByRole('dialog',{name:'持仓与股息'});
const openPortfolio=async()=>{await button('持仓与股息').click();await portfolio().waitFor();};
const closePortfolio=async()=>{await portfolio().getByRole('button',{name:/关闭/}).first().click();await portfolio().waitFor({state:'hidden'});};
const fillTrade=async()=>{await portfolio().getByRole('button',{name:'记录成交',exact:true}).click();await p.getByLabel('成交股数（股）',{exact:true}).fill('100');await p.getByLabel('成交价格（元 / 股）',{exact:true}).fill('90');};
try{
 await p.goto(base);await p.getByRole('heading',{name:'自选看板',exact:true}).waitFor();
 // The dashboard change notice opens the estimate history and supporting evidence directly.
 await button('查看变化与依据').click();
 await portfolio().getByRole('button',{name:'估算变更',pressed:true}).waitFor();
 await portfolio().getByText('计算用每股分红：¥4.20 → ¥4.52',{exact:true}).waitFor();
 await portfolio().getByRole('region',{name:'计算依据与数据完整度'}).waitFor();
 await closePortfolio();
 await p.getByRole('button',{name:/提醒中心/}).first().click();await button('备注 / 计划时间').click();
 assert.equal(await p.locator('input[type=datetime-local]').inputValue(),'2026-11-17T11:00');
 await p.getByLabel('原因与笔记').fill('仅修改备注');await button('保存处理记录').click();await p.getByRole('button',{name:'保存处理记录'}).waitFor({state:'hidden'});
 assert.equal(resolvePayload.note,'仅修改备注');assert.ok(!('snoozedUntil'in resolvePayload));assert.equal(reminder.snoozedUntil,'2026-11-17T03:00:12.345Z');
 await button('撤销').click();await p.waitForTimeout(150);assert.equal(resolvePayload.note,'');assert.equal(reminder.resolutionNote,null);await button('备注 / 计划时间').click();assert.equal(await p.getByLabel('原因与笔记').inputValue(),'');await p.getByLabel('原因与笔记').fill('再次编辑备注');await button('保存处理记录').click();await button('保存处理记录').waitFor({state:'hidden'});
 await button('备注 / 计划时间').click();await p.locator('input[type=datetime-local]').fill('');await button('保存处理记录').click();await button('保存处理记录').waitFor({state:'hidden'});assert.equal(resolvePayload.snoozedUntil,null);
 await button('撤销').click();await p.waitForTimeout(150);assert.equal(reminder.snoozedUntil,'2026-11-17T03:00:12.345Z');
 await p.getByRole('dialog',{name:'提醒中心'}).getByRole('button',{name:/关闭/}).first().click();
 // A saved request with a lost response can be reconciled after closing and reopening.
 await openPortfolio();await fillTrade();mode='saved-timeout';await button('保存并更新持仓').click();await button('查询保存结果').waitFor();assert.equal(writes.length,1);assert.equal(await p.getByLabel('成交股数（股）',{exact:true}).isDisabled(),true);await closePortfolio();await openPortfolio();await button('查询保存结果').click();await button('查询保存结果').waitFor({state:'hidden'});assert.equal(writes.length,1);
 // An unknown result keeps its exact original payload through refresh and explicit retry.
 await closePortfolio();await openPortfolio();await fillTrade();mode='unsaved-timeout';await button('保存并更新持仓').click();await button('查询保存结果').waitFor();await button('查询保存结果').click();await p.getByText(/暂未查到完成结果/).waitFor();assert.equal(writes.length,2);mode='retry401';await button('按原内容重试').click();await p.getByRole('alert').filter({hasText:'请先登录'}).waitFor();await button('查询保存结果').waitFor();assert.equal(writes.length,3);await p.reload();await button('持仓与股息').waitFor();await openPortfolio();await button('按原内容重试').waitFor();mode='normal';await button('按原内容重试').click();await button('按原内容重试').waitFor({state:'hidden'});assert.equal(writes.length,4);assert.deepEqual(writes[1].body,writes[2].body);assert.deepEqual(writes[1].body,writes[3].body);
 // Imports retain their original CSV and request id too.
 await portfolio().getByRole('button',{name:'导入与导出',exact:true}).click();await p.locator('textarea[spellcheck=false]').fill('symbol,exchange,shares,averageCost,targetAmount\n600941,SH,200,90,\n');await button('预览并校验').click();await p.getByRole('checkbox',{name:/我已核对/}).check();mode='unsaved-timeout';await button('确认导入').click();await button('查询保存结果').waitFor();assert.equal(await p.locator('textarea[spellcheck=false]').isDisabled(),true);mode='normal';await button('按原内容重试').click();await button('按原内容重试').waitFor({state:'hidden'});assert.deepEqual(writes[4].body,writes[5].body);
 for(const width of [1440,390,320]){await p.setViewportSize({width,height:950});assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}
 await p.setViewportSize({width:1440,height:1000});await closePortfolio();
 // Production UI uses cursor pages and server-side filters without changing summary.
 historyPagesEnabled=true;await p.reload();await button('持仓与股息').waitFor();await openPortfolio();
 await portfolio().getByRole('button',{name:'成交与到账',exact:true}).click();
 await p.getByText('分页流水1 · 买入',{exact:true}).waitFor();
 assert.equal(await portfolio().locator('li').count(),20);
 await button('加载更多流水').click();await p.getByText('分页流水40 · 买入',{exact:true}).waitFor();
 assert.equal(await portfolio().locator('li').count(),40);
 await p.getByLabel('流水类型',{exact:true}).selectOption('sell');
 await p.getByText('分页流水2 · 卖出',{exact:true}).waitFor();
 assert.equal(await portfolio().locator('li').count(),14);
 await p.getByRole('checkbox',{name:'显示已作废',exact:true}).check();
 await p.getByText('分页流水41 · 卖出',{exact:true}).waitFor();
 assert.equal(await portfolio().locator('li').count(),15);
 // Conflicting cash amounts show as candidates and cannot look like an annual total.
 await portfolio().getByRole('button',{name:'分红资料',exact:true}).click();
 await portfolio().getByRole('button',{name:'分红日历',pressed:true}).waitFor();
 const coverage=p.getByRole('region',{name:'计算依据与数据完整度'});
 await coverage.getByText('同一除息日有多个候选金额，暂不计算该年合计',{exact:true}).waitFor();
 await coverage.getByText('¥0.10 / 股',{exact:true}).waitFor();
 await coverage.getByText(/保留上次估算/).first().waitFor();
 assert.equal(await coverage.getByText('¥0.30 / 股',{exact:true}).count(),0);
 await button('历史明细').click();
 await portfolio().getByText('候选金额 ¥0.10 / 股（待核实）',{exact:true}).waitFor();
 await portfolio().getByText('候选金额 ¥0.20 / 股（待核实）',{exact:true}).waitFor();
 await closePortfolio();await button('设置').click();
 await p.getByLabel('投递记录筛选').waitFor();
 const cancelledRow=p.locator('.delivery-record').filter({hasText:'已忽略取消'});
 await cancelledRow.waitFor();assert.equal(await cancelledRow.getByRole('button',{name:'重试投递'}).count(),0);
 assert.equal(await p.getByRole('button',{name:'重试投递',exact:true}).count(),1);
 await button('加载更多记录').click();await p.getByText('渠道已受理',{exact:true}).last().waitFor();
 assert.equal(await p.locator('.delivery-record').count(),3);
 await p.getByLabel('投递记录筛选').selectOption('attention');
 await p.waitForTimeout(100);assert.equal(await p.locator('.delivery-record').count(),2);
 await p.getByText('后台运行详情',{exact:true}).click();
 await p.getByText('部分执行失败：分红更新异常',{exact:true}).waitFor();
 await p.getByText('任务长时间未更新，请检查后台服务',{exact:true}).waitFor();
 for(const width of [1440,768,390,320]){
   await p.setViewportSize({width,height:1000});
   const protection=p.getByRole('region',{name:'服务恢复与数据备份'});await protection.scrollIntoViewIfNeeded();
   assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`page overflow ${width}`);
   const overflowing=await p.locator('[role=dialog]').evaluateAll(els=>els.some(el=>el.scrollWidth>el.clientWidth+1));
   assert.equal(overflowing,false,`dialog overflow ${width}`);
 }
 await button('完成').click();
 await p.setViewportSize({width:1440,height:1000});
 // Stock detail actions use the same draft confirmation as closing the dialog.
 await button('查看中国移动详情').click();
 const detail=p.getByRole('dialog',{name:'中国移动',exact:true});
 await detail.getByRole('button',{name:'编辑期初',exact:true}).click();
 const openingShares=detail.getByLabel('持有股数（股）',{exact:true});
 await openingShares.fill('450');
 await detail.getByRole('button',{name:'分红历史、日历与估算变更',exact:true}).click();
 const detailDiscard=p.getByRole('dialog',{name:'放弃持仓修改？',exact:true});
 await detailDiscard.getByRole('button',{name:'继续编辑',exact:true}).click();
 assert.equal(await openingShares.inputValue(),'450');
 assert.equal(await portfolio().count(),0);
 await detail.getByRole('button',{name:'成交与股息记账',exact:true}).click();
 await detailDiscard.getByRole('button',{name:'放弃修改',exact:true}).click();
 await portfolio().getByRole('button',{name:'成交与到账',pressed:true}).waitFor();
 assert.equal(await portfolio().locator('form').getByLabel('股票',{exact:true}).inputValue(),sid);
 await closePortfolio();
 await p.evaluate(()=>{Date.now=()=>Date.parse('2026-10-05T10:00:00+08:00');document.dispatchEvent(new Event('visibilitychange'));});
 await p.getByLabel('交易时段与日历依据').filter({hasText:'国庆节休市'}).waitFor();
 await p.evaluate(()=>{Date.now=()=>Date.parse('2027-01-04T10:00:00+08:00');document.dispatchEvent(new Event('visibilitychange'));});
 await p.getByLabel('交易时段与日历依据').filter({hasText:'交易日历待更新，暂停新提醒'}).waitFor();
 await p.getByLabel('交易时段与日历依据').click();
 await p.getByText('当前年份尚无已核实的交易日历，更新日历后才恢复生成新提醒。',{exact:true}).waitFor();
 assert.deepEqual(errors,[]);console.log('PASS P2: ledger filter/cursor pages; cancelled delivery has no retry; delivery filter/pages; partial/stale task states; responsive settings');
 console.log('PASS P1: local due prefill/preserve/clear/undo; null note add/undo clears; timeout server-completed query; unknown exact retry after reload; import exact retry; no duplicate automatic writes; no page errors/overflow.');
 console.log('PASS dividend evidence: dashboard opens estimate changes directly; standard entry opens calendar; conflicting candidates and unverified annual total.');
 console.log('PASS stock detail: cancel keeps the opening draft; discard continues to the selected stock bookkeeping form.');
}catch(e){await p.screenshot({path:process.env.RADAR_BROWSER_FAILURE_IMAGE??'/tmp/dividend-radar-browser-failure.png',fullPage:true});throw e;}finally{await browser.close();}
