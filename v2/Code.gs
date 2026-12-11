/**
 * AnanMoney v2 — private, spreadsheet-backed web app.
 * Deploy in a NEW Apps Script project, execute as user accessing the web app,
 * access Only myself. Never publish a financial spreadsheet or use the legacy endpoint.
 */
const V2 = Object.freeze({quick:'快速記帳', categories:'分類設定', ledger:'交易彙整', budget:'月度預算', query:'交易查詢', first:4, last:303, idCol:43, tz:'Asia/Taipei'});
function doGet() {
  authorize_();
  return HtmlService.createHtmlOutputFromFile('Index').setTitle('AnanMoney 2.0').addMetaTag('viewport','width=device-width, initial-scale=1');
}
function authorize_() {
  const p = PropertiesService.getScriptProperties();
  const owner = String(p.getProperty('OWNER_EMAIL')||'').trim().toLowerCase();
  const active = String(Session.getActiveUser().getEmail()||'').trim().toLowerCase();
  if (!owner || !active || owner !== active) throw new Error('未授權：請使用設定的 Google 帳號登入。');
  const id = p.getProperty('SPREADSHEET_ID');
  if (!id) throw new Error('尚未設定 SPREADSHEET_ID。');
  return SpreadsheetApp.openById(id);
}
function sheet_(ss,name) {
  const sh=ss.getSheetByName(name);
  if (!sh) throw new Error('缺少必要分頁：'+name);
  return sh;
}
function dateString_(v) {
  return v instanceof Date && !isNaN(v.getTime()) ? Utilities.formatDate(v,V2.tz,'yyyy-MM-dd') : '';
}
function parseDate_(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error('日期格式不正確。');
  const d=Utilities.parseDate(v,V2.tz,'yyyy-MM-dd');
  if (dateString_(d)!==v) throw new Error('日期不存在。');
  return d;
}
function text_(v,max,required) {
  if (typeof v!=='string') v='';
  v=v.trim();
  if ((required&&!v)||v.length>max) throw new Error('欄位未填或超過長度限制。');
  return v;
}
function literal_(v) {
  // setValues treats strings beginning with "=" as formulas; protect untrusted input.
  return /^[=+\-@]/.test(v) ? "'"+v : v;
}
function options_(ss) {
  const pairs=sheet_(ss,V2.categories).getRange('A4:B120').getDisplayValues();
  const categories={};
  pairs.forEach(function(r){ if(r[0]&&r[1]) { if(!categories[r[0]]) categories[r[0]]=[]; if(categories[r[0]].indexOf(r[1])<0) categories[r[0]].push(r[1]); } });
  const rows=sheet_(ss,V2.query).getRange('L2:M201').getDisplayValues();
  return {categories:categories,accounts:[...new Set(rows.map(r=>r[0]).filter(Boolean))],projects:[...new Set(rows.map(r=>r[1]).filter(Boolean))],today:Utilities.formatDate(new Date(),V2.tz,'yyyy-MM-dd')};
}
function getOptions() { return options_(authorize_()); }
function monthData_(ss,month) {
  if (typeof month!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('月份不正確。');
  const ledger=sheet_(ss,V2.ledger);
  const n=ledger.getLastRow()-3;
  const rows=n>0?ledger.getRange(4,1,n,10).getValues():[];
  const tx=[];const daily={};const categories={};let income=0,expense=0,ordinaryCount=0;
  rows.forEach(function(r){
    const date=dateString_(r[0]); if(date.slice(0,7)!==month)return;
    const amount=Number(r[5]); if(!Number.isFinite(amount))return;
    const item={date:date,type:String(r[1]),category:String(r[2]),subcategory:String(r[4]),amount:amount,scope:String(r[6]),account:String(r[7]),project:String(r[8]),note:String(r[9])};
    tx.push(item);
    if(item.scope!=='一般收支')return;
    const day=daily[date]||(daily[date]={income:0,expense:0,count:0});
    if(item.type==='收入'){income+=amount;day.income+=amount;}
    else if(item.type==='支出'){expense+=amount;day.expense+=amount;categories[item.category]=(categories[item.category]||0)+amount;}
    else return;
    day.count++;ordinaryCount++;
  });
  const budget=sheet_(ss,V2.budget).getRange('A6:B20').getValues().map(r=>({category:String(r[0]),limit:r[1]===''?null:Number(r[1]),actual:categories[r[0]]||0}));
  tx.sort((a,b)=>b.date.localeCompare(a.date));
  return {month,summary:{income,expense,balance:income-expense,ordinaryCount,totalCount:tx.length},daily,categories,budget,transactions:tx};
}
function getMonth(month) { return monthData_(authorize_(),month); }
function getDay(date) { parseDate_(date); const d=monthData_(authorize_(),date.slice(0,7));return d.transactions.filter(t=>t.date===date); }
function normalizeEntry_(p,opts) {
  if(!p||typeof p!=='object')throw new Error('資料格式錯誤。');
  const id=text_(p.requestId,80,true);
  if(!/^[a-zA-Z0-9_-]{16,80}$/.test(id))throw new Error('請求識別碼錯誤。');
  const date=parseDate_(p.date);
  const type=text_(p.type,10,true),category=text_(p.category,80,true),subcategory=text_(p.subcategory,80,true);
  if(!['收入','支出'].includes(type))throw new Error('請選擇收入或支出。');
  if(!Object.prototype.hasOwnProperty.call(opts.categories,category)||!opts.categories[category].includes(subcategory))throw new Error('分類與子分類不相符。');
  const amount=Number(p.amount); if(!Number.isFinite(amount)||amount<=0||amount>1000000000||Math.abs(amount*100-Math.round(amount*100))>0.00001)throw new Error('金額須為正數，最多兩位小數。');
  const account=text_(p.account,150,true),project=text_(p.project,150,false)||'無特別專案';
  const scope=text_(p.scope,20,true),note=text_(p.note,5000,false);
  if(!['一般收支','帳戶轉帳','待核對','帳務調整'].includes(scope))throw new Error('統計口徑錯誤。');
  return {id,date,type,category,subcategory,amount,account,project,scope,note};
}
function fingerprint_(entry) {
  const payload=JSON.stringify([dateString_(entry.date),entry.type,entry.category,entry.subcategory,entry.amount,entry.account,entry.project,entry.scope,entry.note]);
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,payload)).replace(/=+$/,'');
}
function addEntry(payload) {
  const ss=authorize_();
  const lock=LockService.getScriptLock();lock.waitLock(30000);
  try {
    const opts=options_(ss),e=normalizeEntry_(payload,opts),sh=sheet_(ss,V2.quick);
    const count=V2.last-V2.first+1;
    if(sh.getMaxRows()<V2.last||sh.getMaxColumns()<V2.idCol)throw new Error('快速記帳結構不符，請先確認試算表。');
    const ids=sh.getRange(V2.first,V2.idCol,count,1).getDisplayValues();
    const data=sh.getRange(V2.first,1,count,10).getValues();
    const token=e.id+'|'+fingerprint_(e);
    let index=ids.findIndex(r=>r[0].split('|')[0]===e.id);
    if(index>=0){
      if(ids[index][0]!==token)throw new Error('此請求識別碼已使用，請勿修改後重送。');
      if(data[index][9]==='已納入'){
        const x=data[index],same=dateString_(x[0])===dateString_(e.date)&&x[1]===e.type&&x[2]===e.category&&x[3]===e.subcategory&&Number(x[4])===e.amount&&x[5]===e.account&&x[6]===e.project&&x[7]===e.scope&&x[8]===e.note;
        if(!same)throw new Error('原交易已被修改，請在試算表確認。');
        return {ok:true,row:V2.first+index,duplicate:true};
      }
      if(data[index].slice(0,9).some(v=>v!==''))throw new Error('先前登錄尚未完成，請在快速記帳核對該列。');
    }else{
      index=data.findIndex((r,i)=>!ids[i][0]&&r.slice(0,9).every(v=>v===''));
      if(index<0)throw new Error('快速記帳 300 筆空間已滿，請先擴充公式及驗證範圍。');
      sh.getRange(V2.first+index,V2.idCol).setValue(token);
      SpreadsheetApp.flush();
    }
    const row=V2.first+index;
    // Do not overwrite J status formula, hidden aggregation formulas, or historical ledger.
    sh.getRange(row,1,1,9).setValues([[e.date,literal_(e.type),literal_(e.category),literal_(e.subcategory),e.amount,literal_(e.account),literal_(e.project),literal_(e.scope),literal_(e.note)]]);
    SpreadsheetApp.flush();
    if(sh.getRange(row,10).getDisplayValue()!=='已納入')throw new Error('已寫入快速記帳，但狀態尚未通過；請確認第 '+row+' 列，勿重複送出。');
    return {ok:true,row:row,duplicate:false};
  } finally {lock.releaseLock();}
}
