// Browser regression against production assets. Every API call is a fixture;
// no real account, portfolio or notification is written.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright';
const browser=await chromium.launch({args:['--no-sandbox']});
const context=await browser.newContext({viewport:{width:1440,height:1100},timezoneId:'Asia/Shanghai'});
await context.addInitScript(()=>{const native=window.setTimeout.bind(window);window.setTimeout=(fn,ms,...args)=>native(fn,ms===20000?2000:ms,...args);});
const p=await context.newPage(),errors=[];p.on('pageerror',error=>errors.push(error.message));p.setDefaultTimeout(10000);
const sid=randomUUID(),otherSid=randomUUID(),gid=randomUUID(),uid=randomUUID(),manualId=randomUUID(),alertId=randomUUID(),linkedBuyId=randomUUID();
const base=process.env.RADAR_BROWSER_BASE_URL??'http://127.0.0.1:3187';
const user={id:uid,email:'financial-fixture@example.test',displayName:'记账验收',avatar:null};
const opening={stockId:sid,shares:300,averageCost:10,targetAmount:null,openingAsOf:null,revision:0,needsDateVerification:true,sharesExact:'300.0000',averageCostExact:'10.00000000',targetAmountExact:null};
const position={stockId:sid,symbol:'600941',exchange:'SH',name:'中国移动',shares:300,averageCost:10,sellAdjustedCost:10,targetAmount:null,dilutedCost:10,netInvestment:3000,price:12,quotedAt:new Date().toISOString(),sustainableDps:1,marketValue:3600,costValue:3000,unrealizedPnl:600,realizedPnl:0,estimatedAnnualDividend:300,receivedDividends:300,weight:1,archived:false,watched:true};
const stock={id:sid,symbol:'600941',name:'中国移动',exchange:'SH',group:'默认自选',groupIds:[gid],price:12,quoteSource:'tencent',quotedAt:new Date().toISOString(),autoDps:'1',sustainableDps:'1',buyLevels:[],position:{shares:300,averageCost:10,sellAdjustedCost:10,targetAmount:null,netInvestment:3000,dilutedCost:10},snapshot:null,status:'pending',statusLabel:'待设档位'};
const otherPosition={...position,stockId:otherSid,symbol:'601398',name:'工商银行',shares:0,averageCost:null,sellAdjustedCost:null,netInvestment:0,dilutedCost:null,marketValue:0,costValue:0,unrealizedPnl:0,estimatedAnnualDividend:0,receivedDividends:0,weight:0};
const otherOpening={...opening,stockId:otherSid,shares:0,averageCost:null,needsDateVerification:false,sharesExact:'0.0000',averageCostExact:null};
const investment={positions:[position,otherPosition],opening:[opening,otherOpening],entries:[],summary:{marketValue:3600,costValue:3000,unrealizedPnl:600,realizedPnl:0,estimatedAnnualDividend:300,receivedDividends:300,unknownCostCount:0,missingQuoteCount:0,missingDividendCount:0,unknownRealizedCount:0}};
const receipt=exDividendDate=>({stockId:sid,symbol:'600941.SH',name:'中国移动',exDividendDate,recordDate:exDividendDate==='2026-06-02'?'2026-06-01':'2026-09-01',paymentDate:exDividendDate,perShare:'1.00000000',eligibleShares:'300.0000',expectedAmount:'300.00',status:'pending',statusLabel:'待确认到账',reason:null,entryId:null,actualAmount:null,occurredOn:null,difference:null,canConfirm:true,sourceUrls:[],existingEntries:[]});
const r1=receipt('2026-06-02'),r2={...receipt('2026-09-02'),existingEntries:[{id:manualId,occurredOn:'2026-09-02',amount:'300.00',note:'已手工登记'}]};
const r3={...receipt('2025-12-02'),recordDate:'2025-12-01',eligibleShares:null,expectedAmount:null,status:'unverified',statusLabel:'待核实',reason:'登记日早于期初持仓日期',canConfirm:false};
const r4={...receipt('2026-08-12'),recordDate:'2026-08-11'};
const reminder={id:alertId,stockId:sid,stockName:'中国移动',symbol:'600941',levelName:'一级',notificationKind:'triggered',price:12,dividendYield:0.08,sustainableDps:1,message:'已达目标',quoteSource:'tencent',triggeredAt:new Date().toISOString(),readAt:new Date().toISOString(),resolution:'executed',resolutionNote:null,resolvedAt:new Date().toISOString(),snoozedUntil:null};
const reviewReminders=Array.from({length:24},(_,index)=>index===19?reminder:{...reminder,id:randomUUID(),levelName:`复盘档位 ${index+1}`});
const pendingReminders=['办理中档位','下一条提醒'].map(levelName=>({...reminder,id:randomUUID(),levelName,resolution:'pending',resolvedAt:null}));
const linkedBuy={id:linkedBuyId,stockId:sid,symbol:'600941',name:'中国移动',kind:'buy',occurredOn:'2026-09-15',shares:20,price:11,fee:0,amount:null,note:'首笔成交',alertId,voidedAt:null};
const recordedDividend={id:manualId,occurredOn:'2026-09-02',amount:'300.00',note:'已手工登记'};
const originalReceiptEntry={...recordedDividend,stockId:sid,symbol:'600941',name:'中国移动',kind:'dividend',shares:null,price:null,fee:0,amount:300,alertId:null,voidedAt:null};
const receiptEntries=[originalReceiptEntry],correctionWrites=[];
const earlyCorrectionRejection={error:`实际到账日期不能早于该分红的股权登记日 ${r2.recordDate}`,code:'receipt_before_record_date'};
let heldOpening=null;let openingMode='normal',receiptMode='normal',entryMode='normal';const openingWrites=[],entryWrites=[],receiptWrites=[],completed=new Set(),changes=[];
const rejectedWrites=new Map();
const openingConflict={error:'期初已被其他操作修改，请重新读取后核对',code:'opening_revision_conflict'};
await context.route('**/api/**',async route=>{
 const request=route.request(),url=new URL(request.url()),path=url.pathname;let data={};
 if(path==='/api/auth/session')data={user};
 else if(path==='/api/dashboard')data={stocks:[stock],notifications:[],alerts:[],history:[reminder],unreadCount:0,pendingCount:pendingReminders.filter(item=>item.resolution==='pending').length};
 else if(path==='/api/watchlists')data={groups:[{id:gid,name:'默认自选',color:'#ead2dc',sortOrder:0,stockCount:1}]};
 else if(path==='/api/notifications/channels')data={channels:[]};
 else if(path==='/api/notifications/alerts'){
   const scope=url.searchParams.get('scope'),cursor=url.searchParams.get('cursor');
   const alerts=scope==='pending'?pendingReminders.filter(item=>item.resolution==='pending'):reviewReminders;
   const start=cursor?alerts.findIndex(item=>item.id===cursor)+1:0;
   data={history:alerts.slice(start,start+12),nextCursor:alerts.length>start+12?alerts[start+11].id:null};
 }
 else if(path==='/api/notifications/deliveries')data={deliveries:[],nextCursor:null};
 else if(path==='/api/dividends')data={coverage:[],events:[],calendar:[],changes:[]};
 else if(path==='/api/investments')data=investment;
 else if(path.endsWith('/opening/history'))data={changes,nextCursor:null};
 else if(path.endsWith('/opening')&&request.method()==='GET')data={opening};
 else if(path.endsWith('/opening')&&request.method()==='PATCH'){
   const body=request.postDataJSON();openingWrites.push(body);
   if(openingMode==='unsaved-timeout')return;
   if(openingMode==='conflict'||openingMode==='rejected-timeout'){
     rejectedWrites.set(body.requestId,openingConflict);
     if(openingMode==='conflict')await route.fulfill({status:409,json:{...openingConflict,writeResult:'rejected'}});
     return;
   }
   const previous={...opening};Object.assign(opening,{...body,stockId:sid,shares:Number(body.shares),averageCost:body.averageCost===null?null:Number(body.averageCost),targetAmount:body.targetAmount===null?null:Number(body.targetAmount),revision:opening.revision+1,needsDateVerification:false});
   opening.sharesExact=body.shares;opening.averageCostExact=body.averageCost;opening.targetAmountExact=body.targetAmount;
   changes.unshift({id:randomUUID(),previous,opening:{...opening},reason:body.reason,createdAt:new Date().toISOString()});completed.add(body.requestId);
   if(openingMode==='delayed-success'){heldOpening=route;return;}
   if(openingMode==='saved-timeout')return;
   data={opening};
 }
 else if(path.startsWith('/api/investments/requests/')){
   const id=path.split('/').at(-1),kind=url.searchParams.get('kind')??'entry',rejection=rejectedWrites.get(id);
   data=rejection?{status:'rejected',rejection,kind}:{status:completed.has(id)?'completed':'unknown',kind};
 }
 else if(path==='/api/investments/entries'&&request.method()==='GET'){
   const filterAlert=url.searchParams.get('alertId');
   const entries=filterAlert?filterAlert===alertId?[linkedBuy]:[]:receiptEntries.filter(entry=>!entry.voidedAt||url.searchParams.get('showVoided')==='true');
   data={entries,nextCursor:null};
 }
 else if(path==='/api/investments/entries'&&request.method()==='POST'){
   const body=request.postDataJSON();entryWrites.push(body);
   if(body.kind==='dividend'&&body.occurredOn===recordedDividend.occurredOn&&Number(body.amount)===300&&!body.confirmDuplicate){
     await route.fulfill({status:409,json:{error:'已有同日同额的股息到账',code:'duplicate_dividend_entry',writeResult:'rejected',entries:[recordedDividend]}});
     return;
   }
   const pendingAlert=pendingReminders.find(item=>item.id===body.alertId);
   if(pendingAlert)pendingAlert.resolution='executed';
   completed.add(body.requestId);
   if(entryMode==='saved-timeout')return;
   data={id:randomUUID()};
 }
 else if(path===`/api/investments/entries/${manualId}/correct`&&request.method()==='POST'){
   const body=request.postDataJSON();correctionWrites.push(body);
   assert.equal(r2.entryId,manualId);
   const {occurredOn,amount,note,requestId}=body.entry;
   if(occurredOn<r2.recordDate||rejectedWrites.has(requestId)){
     rejectedWrites.set(requestId,earlyCorrectionRejection);
     await route.fulfill({status:409,json:{...earlyCorrectionRejection,writeResult:'rejected'}});
     return;
   }
   const replacement={...originalReceiptEntry,id:randomUUID(),replacesEntryId:manualId,occurredOn,amount:Number(amount),note};
   originalReceiptEntry.voidedAt=new Date().toISOString();
   originalReceiptEntry.voidReason=`更正：${body.reason}`;
   receiptEntries.unshift(replacement);
   Object.assign(r2,{entryId:replacement.id,occurredOn,actualAmount:Number(amount).toFixed(2)});
   completed.add(requestId);
   await route.fulfill({status:201,json:{id:replacement.id}});
   return;
 }
 else if(path==='/api/investments/receivables'){
   const status=url.searchParams.get('status');data={receivables:[r1,r2,r3,r4].filter(row=>!status||status==='all'||row.status===status),nextCursor:null};
 }
 else if(path.startsWith('/api/investments/receivables/requests/'))data={status:completed.has(path.split('/').at(-1))?'completed':'unknown'};
 else if(path.endsWith('/confirm')){
   const body=request.postDataJSON();receiptWrites.push(body);
   const row=[r1,r2,r4].find(item=>path.endsWith(`/${item.exDividendDate}/confirm`));
   if(row!==r1&&!body.entryId&&!body.confirmDuplicate){
     await route.fulfill({status:409,json:{error:'已有同日同额的股息到账',code:'duplicate_dividend_entry',writeResult:'rejected',entries:[{...recordedDividend,occurredOn:body.occurredOn,canLink:row===r2}]}});
     return;
   }
   Object.assign(row,{entryId:body.entryId??randomUUID(),actualAmount:body.entryId?'300.00':Number(body.amount).toFixed(2),occurredOn:body.occurredOn??'2026-09-02',canConfirm:false});
   row.difference=(Number(row.actualAmount)-Number(row.expectedAmount)).toFixed(2);row.status=row.difference==='0.00'?'received':'difference';row.statusLabel=row.status==='received'?'已到账':'实收与税前应收有差额';completed.add(body.requestId);
   if(receiptMode==='saved-timeout')return;
   data={id:row.entryId};
 }
 await route.fulfill({json:data});
});
const button=name=>p.getByRole('button',{name,exact:true});
const portfolio=()=>p.getByRole('dialog',{name:'持仓与股息'});
const tab=name=>portfolio().getByRole('navigation',{name:'持仓工作台'}).getByRole('button',{name,exact:true});
const discardDialog=p.getByRole('dialog',{name:'放弃尚未保存的记录？'});
const keepDraft=()=>discardDialog.getByRole('button',{name:'继续填写',exact:true}).click();
const discardAndSwitch=()=>discardDialog.getByRole('button',{name:'放弃并切换',exact:true}).click();
const open=async()=>{await button('持仓与股息').click();await portfolio().waitFor();};
const showOpening=async()=>{if(!await p.getByRole('region',{name:'期初持仓管理'}).count())await portfolio().getByRole('button',{name:'期初',exact:true}).click();const details=p.getByRole('region',{name:'期初持仓管理'}).locator('details').first();if(!await details.evaluate(el=>el.open))await details.locator('summary').first().click();};
const editOpening=async()=>{await showOpening();await button('修改期初持仓').click();};
const close=async()=>{await portfolio().getByRole('button',{name:/关闭/}).first().click();await portfolio().waitFor({state:'hidden'});};
try{
 await p.goto(base);await button('持仓与股息').waitFor();await open();
 await portfolio().getByRole('button',{name:'期初',exact:true}).click();
 const panel=p.getByRole('region',{name:'期初持仓管理'});
 await panel.locator('summary').first().click();await button('核实期初日期').click();
 assert.equal(await p.getByLabel('期初截至日期（当日收盘）',{exact:true}).inputValue(),'');
 await p.getByLabel('期初修改原因',{exact:true}).fill('核实收盘持仓');
 await p.getByRole('checkbox',{name:/我已核对该日收盘快照/}).check();
 assert.equal(await panel.locator('form').evaluate(el=>el.checkValidity()),false);assert.equal(openingWrites.length,0);
 await p.getByLabel('期初截至日期（当日收盘）',{exact:true}).fill('2026-01-01');await button('保存并重算持仓').click();
 await p.getByText('期初持仓已保存，全部有效流水已重新计算。',{exact:true}).waitFor();await showOpening();await button('修改期初持仓').waitFor();assert.equal(openingWrites[0].openingAsOf,'2026-01-01');assert.equal(openingWrites[0].revision,0);assert.equal(openingWrites[0].shares,'300.0000');
 await panel.getByText('期初变更历史',{exact:true}).click();await panel.locator('[aria-label="期初变更记录"]').getByText('原因：核实收盘持仓',{exact:true}).waitFor();await panel.getByText('期初变更历史',{exact:true}).click();
 // Concurrent baseline changes are shown as conflicts and remain editable.
 openingMode='conflict';await editOpening();await p.getByLabel('期初修改原因',{exact:true}).fill('核实最新记录');await p.getByRole('checkbox',{name:/我已核对该日收盘快照/}).check();await button('保存并重算持仓').click();
 await p.getByRole('alert').filter({hasText:'期初已被其他操作修改'}).waitFor();await button('重新读取期初').click();await button('取消修改期初').click();
 // The original write survives closing, and a query confirms a lost response.
 openingMode='saved-timeout';await editOpening();await p.getByLabel('期初修改原因',{exact:true}).fill('重新核对期初');await p.getByRole('checkbox',{name:/我已核对该日收盘快照/}).check();await button('保存并重算持仓').click();
 await button('查询期初保存结果').waitFor();await close();await open();await button('查看期初保存结果').click();await button('查询期初保存结果').click();await button('查询期初保存结果').waitFor({state:'hidden'});assert.equal(openingWrites.length,3);
 // An old dialog's delayed response cannot clear a newer dialog's pending request.
 openingMode='delayed-success';await editOpening();await p.getByLabel('期初修改原因',{exact:true}).fill('延迟返回的请求A');await p.getByRole('checkbox',{name:/我已核对该日收盘快照/}).check();await button('保存并重算持仓').click();
 for(let attempt=0;!heldOpening&&attempt<50;attempt++)await p.waitForTimeout(10);assert.ok(heldOpening);
 await close();await open();await button('查看期初保存结果').click();await button('查询期初保存结果').click();await button('查询期初保存结果').waitFor({state:'hidden'});
 openingMode='unsaved-timeout';await editOpening();await p.getByLabel('期初修改原因',{exact:true}).fill('必须保留的请求C');await p.getByRole('checkbox',{name:/我已核对该日收盘快照/}).check();await button('保存并重算持仓').click();
 await heldOpening.fulfill({json:{opening}});heldOpening=null;
 await button('查询期初保存结果').waitFor();await close();await open();await button('查看期初保存结果').click();
 await p.getByText(/待确认：.*必须保留的请求C/).waitFor();openingMode='normal';await button('按原内容重试期初').click();await button('查询期初保存结果').waitFor({state:'hidden'});
 assert.deepEqual(openingWrites.at(-1),openingWrites.at(-2));
 // A timeout alone is unknown. A durable revision conflict then unlocks the editor.
 openingMode='unsaved-timeout';await editOpening();await p.getByLabel('期初修改原因',{exact:true}).fill('旧版本待核对');await p.getByRole('checkbox',{name:/我已核对该日收盘快照/}).check();await button('保存并重算持仓').click();
 await button('查询期初保存结果').waitFor();await p.reload();await open();await button('查看期初保存结果').click();
 await button('查询期初保存结果').click();await p.getByText(/尚未查到完成结果/).waitFor();
 Object.assign(opening,{shares:420,sharesExact:'420.0000',revision:opening.revision+1});
 openingMode='conflict';await button('按原内容重试期初').click();await button('重新读取期初').waitFor();
 assert.deepEqual(openingWrites.at(-1),openingWrites.at(-2));
 assert.equal(await button('查询期初保存结果').count(),0);
 const rejectedOpeningId=openingWrites.at(-1).requestId,latestRevision=opening.revision;
 await button('重新读取期初').click();assert.equal(await p.getByLabel('期初股数（股）',{exact:true}).inputValue(),'420.0000');
 openingMode='normal';await p.getByLabel('期初修改原因',{exact:true}).fill('已核对最新期初');await p.getByRole('checkbox',{name:/我已核对该日收盘快照/}).check();await button('保存并重算持仓').click();
 await p.getByText('期初持仓已保存，全部有效流水已重新计算。',{exact:true}).waitFor();
 assert.equal(openingWrites.at(-1).revision,latestRevision);assert.notEqual(openingWrites.at(-1).requestId,rejectedOpeningId);
 // A rejected response that was itself lost can also be reconciled by query.
 openingMode='rejected-timeout';await editOpening();await p.getByLabel('期初修改原因',{exact:true}).fill('冲突响应丢失');await p.getByRole('checkbox',{name:/我已核对该日收盘快照/}).check();await button('保存并重算持仓').click();
 await button('查询期初保存结果').click();await button('重新读取期初').waitFor();
 // New adjustment kinds post only their applicable fields.
 await portfolio().getByRole('button',{name:'成交与到账',exact:true}).click();await button('新增记录').click();await p.getByLabel('记录类型',{exact:true}).selectOption('share_adjustment');
 await p.getByLabel('变动股数（股）',{exact:true}).fill('30');await p.getByLabel('调整原因（必填）',{exact:true}).fill('送转股生效');await button('保存并更新持仓').click();await button('保存并更新持仓').waitFor({state:'hidden'});
 assert.equal(entryWrites[0].kind,'share_adjustment');assert.equal(entryWrites[0].shares,'30');assert.ok(!('price'in entryWrites[0]));
 await portfolio().getByRole('button',{name:'应收股息',exact:true}).click();
 const receivableRow=date=>p.getByRole('listitem').filter({hasText:`除息日 ${date}`});
 await receivableRow('2026-06-02').getByRole('button',{name:'确认到账',exact:true}).click();
 await p.getByLabel('实收金额（元）',{exact:true}).fill('270');await p.getByLabel('实际到账日期',{exact:true}).fill('2026-06-03');
 // Canceling a tab switch keeps the receipt draft.
 assert.equal(await button('查看期初持仓').isDisabled(),true);
 await tab('持仓总览').click();await keepDraft();
 assert.equal(await p.getByLabel('实收金额（元）',{exact:true}).inputValue(),'270');
 receiptMode='saved-timeout';await button('确认实收并入账').click();await button('查询到账保存结果').waitFor();await close();await open();await button('查看到账保存结果').click();await button('查询到账保存结果').click();await button('查询到账保存结果').waitFor({state:'hidden'});
 assert.equal(receiptWrites.length,1);await p.getByText('实收与税前应收有差额',{exact:true}).waitFor();
 // Existing entries are offered first, and a server-detected match can be linked.
 receiptMode='normal';await button('确认或关联到账').click();
 assert.equal(await p.getByLabel('到账方式',{exact:true}).inputValue(),'');
 assert.equal(await button('关联已有到账').isDisabled(),true);
 await p.getByLabel('到账方式',{exact:true}).selectOption('new');
 await p.getByLabel('实收金额（元）',{exact:true}).fill('300');await p.getByLabel('实际到账日期',{exact:true}).fill('2026-09-02');
 await button('确认实收并入账').click();await button('关联这笔已有到账').click();
 await button('关联这笔已有到账').waitFor({state:'hidden'});
 assert.equal(receiptWrites[2].entryId,manualId);assert.ok(!('amount'in receiptWrites[2]));assert.notEqual(receiptWrites[1].requestId,receiptWrites[2].requestId);
 // A match assigned to another dividend can be an independent cash receipt.
 await receivableRow('2026-08-12').getByRole('button',{name:'确认到账',exact:true}).click();
 await p.getByLabel('实收金额（元）',{exact:true}).fill('300');await p.getByLabel('实际到账日期',{exact:true}).fill('2026-08-12');
 await button('确认实收并入账').click();await p.getByText(/已关联其他分红/).waitFor();
 assert.equal(await button('关联这笔已有到账').count(),0);
 await button('确认是另一笔独立到账').click();
 await button('确认是另一笔独立到账').waitFor({state:'hidden'});
 assert.equal(receiptWrites[4].confirmDuplicate,true);assert.equal(receiptWrites[4].amount,'300');assert.notEqual(receiptWrites[3].requestId,receiptWrites[4].requestId);
 await portfolio().getByRole('button',{name:'成交与到账',exact:true}).click();await button('新增记录').click();await p.getByLabel('记录类型',{exact:true}).selectOption('dividend_tax');await p.getByLabel('实际补扣税额（元）',{exact:true}).fill('12');await p.getByLabel('调整原因（必填）',{exact:true}).fill('实际后续补税');await button('保存并更新持仓').click();await button('保存并更新持仓').waitFor({state:'hidden'});
 assert.equal(entryWrites[1].kind,'dividend_tax');assert.equal(entryWrites[1].amount,'12');assert.ok(!('shares'in entryWrites[1]));
 // Bookkeeping from history returns to the same filter, page, scroll and keyboard trigger.
 await close();await p.getByRole('button',{name:/^提醒中心/}).click();
 const alertCenter=p.getByRole('dialog',{name:'提醒中心'});
 const firstPending=alertCenter.getByRole('listitem').filter({hasText:'办理中档位'});
 const secondPending=alertCenter.getByRole('listitem').filter({hasText:'下一条提醒'});
 await firstPending.getByRole('button',{name:'备注 / 计划时间',exact:true}).click();
 const alertOutcome=alertCenter.getByLabel('处理方式');
 const alertNote=alertCenter.getByLabel('原因与笔记');
 const alertPlanTime=alertCenter.getByLabel('计划处理时间（选填）');
 const discardAlertDraft=p.getByRole('dialog',{name:'放弃尚未保存的提醒处理记录？'});
 await alertOutcome.selectOption('later');await alertNote.fill('保留这条提醒笔记');await alertPlanTime.fill('2026-11-19T10:00');
 const openNextAlertEdit=()=>secondPending.getByRole('button',{name:'备注 / 计划时间',exact:true}).click();
 for(const leave of [openNextAlertEdit,()=>firstPending.getByRole('button',{name:/查看中国移动详情/}).click(),()=>p.keyboard.press('Escape')]){
   await leave();await discardAlertDraft.getByRole('button',{name:'继续编辑',exact:true}).click();
   assert.equal(await alertNote.inputValue(),'保留这条提醒笔记');assert.equal(await alertPlanTime.inputValue(),'2026-11-19T10:00');
   assert.equal(await alertOutcome.inputValue(),'later');
 }
 await openNextAlertEdit();await discardAlertDraft.getByRole('button',{name:'放弃修改',exact:true}).click();
 await alertCenter.getByText('中国移动 · 处理记录',{exact:true}).waitFor();assert.equal(await alertNote.inputValue(),'');
 await alertCenter.getByRole('button',{name:'取消',exact:true}).click();
 const reviewTab=alertCenter.getByRole('button',{name:/历史与复盘/});
 const recordType=alertCenter.getByLabel('记录类型');
 await reviewTab.click();await recordType.selectOption('review');
 await alertCenter.getByRole('button',{name:'下一页',exact:true}).click();
 const reviewTrigger=alertCenter.getByRole('listitem').filter({hasText:'中国移动 · 一级'}).getByRole('button',{name:'记录实际买入',exact:true});
 await p.setViewportSize({width:390,height:760});
 await reviewTrigger.scrollIntoViewIfNeeded();await reviewTrigger.focus();
 const alertPanel=alertCenter.locator('.alert-center-panel');
 const reviewScroll=await alertPanel.evaluate(panel=>panel.scrollTop);
 assert.ok(reviewScroll>0);
 const assertReviewPosition=async()=>{
   await alertCenter.waitFor();
   assert.equal(await reviewTab.getAttribute('aria-pressed'),'true');
   assert.equal(await recordType.inputValue(),'review');
   await alertCenter.getByText('第 2 页',{exact:true}).waitFor();
   assert.ok(Math.abs(await alertPanel.evaluate(panel=>panel.scrollTop)-reviewScroll)<=1);
   assert.equal(await reviewTrigger.evaluate(trigger=>trigger===document.activeElement),true);
 };
 await reviewTrigger.press('Enter');
 await button('保存并更新持仓').waitFor();
 await p.getByLabel('成交股数（股）',{exact:true}).fill('10');
 await p.keyboard.press('Escape');
 const discardTrade=p.getByRole('dialog',{name:'放弃尚未保存的记录？'});
 await discardTrade.getByRole('button',{name:'取消',exact:true}).click();
 assert.equal(await p.getByLabel('成交股数（股）',{exact:true}).inputValue(),'10');
 assert.equal(await p.getByLabel('成交股数（股）',{exact:true}).evaluate(input=>input===document.activeElement),true);
 await p.keyboard.press('Escape');
 await discardTrade.getByRole('button',{name:'放弃并关闭',exact:true}).click();
 await assertReviewPosition();
 // A buy started from an already linked alert shows the prior fill before saving.
 await reviewTrigger.press('Enter');
 await p.getByText(/2026-09-15 · 20 股 × ¥11.00 · 首笔成交/).waitFor();
 await p.getByLabel('成交股数（股）',{exact:true}).fill('10');await p.getByLabel('成交价格（元 / 股）',{exact:true}).fill('12');
 assert.equal(await button('保存并更新持仓').isDisabled(),true);
 const extraFill=p.getByRole('checkbox',{name:'我确认这是同一提醒下的另一笔独立成交'});
 await extraFill.check();await p.getByLabel('成交价格（元 / 股）',{exact:true}).fill('13');
 assert.equal(await extraFill.isChecked(),false);
 await extraFill.check();await button('保存并更新持仓').click();await button('保存并更新持仓').waitFor({state:'hidden'});
 assert.equal(entryWrites[2].alertId,alertId);assert.equal(entryWrites[2].confirmDuplicate,true);
 await close();await assertReviewPosition();
 // In pending, a completed buy removes its row. Focus moves to the next reminder.
 await alertCenter.getByRole('button',{name:/^待处理/}).click();
 const pendingTrigger=alertCenter.getByRole('listitem').filter({hasText:'办理中档位'}).getByRole('button',{name:'记录实际买入',exact:true});
 await pendingTrigger.click();
 await p.getByLabel('成交股数（股）',{exact:true}).fill('10');await p.getByLabel('成交价格（元 / 股）',{exact:true}).fill('12');
 await button('保存并更新持仓').click();await button('保存并更新持仓').waitFor({state:'hidden'});
 await close();
 assert.equal(await pendingTrigger.count(),0);
 const nextPendingTrigger=alertCenter.getByRole('listitem').filter({hasText:'下一条提醒'}).getByRole('button',{name:'记录实际买入',exact:true});
 assert.equal(await nextPendingTrigger.evaluate(trigger=>trigger===document.activeElement),true);
 console.log('PASS reminder bookkeeping return: review filter, cursor page, scroll and focus restored; pending removal focuses the next reminder.');
 await alertCenter.getByRole('button',{name:'关闭',exact:true}).click();
 assert.equal(await p.locator('body').evaluate(body=>body.style.overflow),'');
 await p.setViewportSize({width:1440,height:1100});await open();
 await portfolio().getByRole('button',{name:'成交与到账',exact:true}).click();
 // A repeated manual receipt rejected by the server preserves the draft for review.
 await button('新增记录').click();await p.getByLabel('记录类型',{exact:true}).selectOption('dividend');
 await p.getByLabel('实际日期',{exact:true}).fill('2026-09-02');await p.getByLabel('实际到账金额（元）',{exact:true}).fill('300');
 await button('保存并更新持仓').click();await p.getByText(/2026-09-02 · ¥300.00 · 已手工登记/).waitFor();
 const rejectedEntry=entryWrites.at(-1);
 assert.equal(await p.getByLabel('实际到账金额（元）',{exact:true}).inputValue(),'300');
 assert.equal(await button('保存并更新持仓').isDisabled(),true);
 await p.getByRole('checkbox',{name:'我确认这是另一笔独立的股息到账'}).check();
 await button('保存并更新持仓').click();await button('保存并更新持仓').waitFor({state:'hidden'});
 assert.equal(entryWrites.at(-1).confirmDuplicate,true);assert.notEqual(entryWrites.at(-1).requestId,rejectedEntry.requestId);
 // Correcting a linked receipt preserves both the cash row and its association if its date is rejected.
 const oldReceipt=p.getByRole('listitem').filter({hasText:recordedDividend.note});
 await oldReceipt.getByRole('button',{name:'更正',exact:true}).click();
 const correction=p.getByRole('dialog',{name:'更正记录'});
 await correction.getByLabel('原因',{exact:true}).fill('根据券商流水更正到账日期');
 await correction.getByRole('button',{name:'填写更正内容',exact:true}).click();
 const correctionDate=p.getByLabel('实际日期',{exact:true});
 const correctionAmount=p.getByLabel('实际到账金额（元）',{exact:true});
 const saveCorrection=button('保存更正并更新持仓');
 assert.equal(await correctionDate.inputValue(),recordedDividend.occurredOn);
 await correctionDate.fill('2026-08-31');await saveCorrection.click();
 await p.getByRole('alert').filter({hasText:earlyCorrectionRejection.error}).waitFor();
 assert.equal(correctionWrites.length,1);assert.equal(correctionWrites[0].entry.occurredOn,'2026-08-31');
 assert.equal(await correctionDate.inputValue(),'2026-08-31');assert.equal(await correctionAmount.inputValue(),'300');
 assert.equal(await saveCorrection.isEnabled(),true);
 await oldReceipt.getByRole('button',{name:'作废',exact:true}).waitFor();
 assert.equal(originalReceiptEntry.voidedAt,null);assert.equal(r2.entryId,manualId);
 await tab('应收股息').click();await keepDraft();
 assert.equal(await correctionDate.inputValue(),'2026-08-31');
 await correctionDate.fill(r2.recordDate);await saveCorrection.click();await saveCorrection.waitFor({state:'hidden'});
 assert.equal(correctionWrites.length,2);assert.equal(correctionWrites[1].entry.occurredOn,r2.recordDate);
 assert.notEqual(correctionWrites[1].entry.requestId,correctionWrites[0].entry.requestId);
 assert.equal(correctionWrites[1].reason,correctionWrites[0].reason);
 await p.getByText('更正记录',{exact:true}).waitFor();await oldReceipt.getByText(r2.recordDate,{exact:true}).waitFor();
 assert.notEqual(r2.entryId,manualId);assert.equal(receiptEntries.filter(entry=>!entry.voidedAt).length,1);
 await portfolio().getByRole('button',{name:'应收股息',exact:true}).click();
 await receivableRow(r2.exDividendDate).getByText(`实际到账 ¥300.00 · ${r2.recordDate}`,{exact:true}).waitFor();
 for(const width of [1440,768,390,320]){await p.setViewportSize({width,height:1100});assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.equal(await portfolio().evaluate(el=>el.scrollWidth>el.clientWidth+1),false);}
 await p.setViewportSize({width:1440,height:1100});
 // Both stock entry points go directly to the form with the correct stock.
 const openRowBookkeeping=()=>button('记账 / 持仓').click();
 const entryStock=()=>portfolio().getByLabel('股票',{exact:true});
 const entryType=()=>portfolio().getByLabel('记录类型',{exact:true});
 await close();await openRowBookkeeping();
 assert.equal(await tab('成交与到账').getAttribute('aria-pressed'),'true');
 assert.equal(await entryStock().inputValue(),sid);
 assert.equal(await entryType().inputValue(),'buy');
 await portfolio().getByLabel('成交股数（股）',{exact:true}).fill('42');
 await tab('持仓总览').click();await keepDraft();
 assert.equal(await portfolio().getByLabel('成交股数（股）',{exact:true}).inputValue(),'42');
 await tab('持仓总览').click();await discardAndSwitch();
 await tab('成交与到账').click();assert.equal(await entryStock().count(),0);
 await close();await button('查看中国移动详情').click();await button('成交与股息记账').click();
 assert.equal(await tab('成交与到账').getAttribute('aria-pressed'),'true');
 assert.equal(await entryStock().inputValue(),sid);assert.equal(await entryType().inputValue(),'buy');

 // A pending entry for another stock wins over a new stock intent until reconciled.
 await entryStock().selectOption(otherSid);
 await portfolio().getByLabel('成交股数（股）',{exact:true}).fill('35');
 await portfolio().getByLabel('成交价格（元 / 股）',{exact:true}).fill('10');
 entryMode='saved-timeout';await button('保存并更新持仓').click();await button('查询保存结果').waitFor();
 assert.equal(entryWrites.at(-1).stockId,otherSid);assert.equal(entryWrites.at(-1).shares,'35');
 const writeCount=entryWrites.length;
 await close();await p.reload();await openRowBookkeeping();
 assert.equal(await entryStock().inputValue(),otherSid);assert.equal(await entryStock().isDisabled(),true);
 assert.equal(await portfolio().getByLabel('成交股数（股）',{exact:true}).inputValue(),'35');
 await button('查询保存结果').click();await button('查询保存结果').waitFor({state:'hidden'});
 assert.equal(entryWrites.length,writeCount);entryMode='normal';
 await button('新增记录').click();assert.equal(await entryStock().inputValue(),sid);

 // Leaving an import draft retains its text on cancellation and discards it on confirmation.
 await tab('导入与导出').click();
 const csvInput=portfolio().getByLabel('CSV 内容',{exact:true});
 const csvDraft='symbol,exchange,shares,averageCost,targetAmount,openingAsOf\n600941,SH,100,10,,2026-01-01';
 await csvInput.fill(csvDraft);await tab('持仓总览').click();await keepDraft();
 assert.equal(await csvInput.inputValue(),csvDraft);
 await tab('持仓总览').click();await discardAndSwitch();
 await tab('导入与导出').click();assert.equal(await csvInput.inputValue(),'');

 // Switching the opening editor to another stock never discards without confirmation.
 await close();await open();
 await portfolio().getByLabel('持仓列表范围',{exact:true}).selectOption('all');
 const openingAction=name=>portfolio().getByRole('row').filter({hasText:name}).getByRole('button',{name:'期初',exact:true});
 await openingAction('中国移动').click();await editOpening();
 await p.getByLabel('期初修改原因',{exact:true}).fill('稍后继续填写的期初');
 await openingAction('工商银行').click();await keepDraft();
 assert.equal(await p.getByLabel('期初修改原因',{exact:true}).inputValue(),'稍后继续填写的期初');
 await openingAction('工商银行').click();await discardAndSwitch();
 await panel.getByText(/期初持仓 · 工商银行/).waitFor();
 await openingAction('中国移动').click();await editOpening();
 assert.equal(await p.getByLabel('期初修改原因',{exact:true}).inputValue(),'');
 await button('取消修改期初').click();
 await portfolio().getByLabel('持仓列表范围',{exact:true}).selectOption('held');
 await p.evaluate(()=>Object.defineProperty(window,'sessionStorage',{configurable:true,get(){throw new Error('storage unavailable');}}));
 openingMode='saved-timeout';await editOpening();await p.getByLabel('期初修改原因',{exact:true}).fill('受限浏览器核对');await p.getByRole('checkbox',{name:/我已核对该日收盘快照/}).check();await button('保存并重算持仓').click();await button('查询期初保存结果').waitFor();
 await close();await open();await button('查看期初保存结果').click();await p.getByText('浏览器无法持久暂存，请在确认结果前不要刷新或离开网页。',{exact:true}).waitFor();await button('查询期初保存结果').click();await button('查询期初保存结果').waitFor({state:'hidden'});
 assert.deepEqual(errors,[]);console.log('PASS financial: dated opening / conflict / lost response reconciliation; share adjustment / tax fields; receipt amount stays manual; direct stock bookkeeping and draft navigation; linking a matching receipt vs independent cash; linked reminder buy confirmation; linked receipt date correction; responsive layout');
}catch(error){await p.screenshot({path:process.env.RADAR_BROWSER_FAILURE_IMAGE??'/tmp/dividend-radar-financial-failure.png',fullPage:true});throw error;}finally{await browser.close();}
