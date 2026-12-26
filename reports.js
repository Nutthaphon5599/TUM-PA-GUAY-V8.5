"use strict";
const cfg=window.TPG_CONFIG,$=s=>document.querySelector(s),money=n=>`${Math.round(Number(n||0)).toLocaleString()} ກີບ`;
let client=null,user=null,orders=[],payments=[],items=[],categories=[],menus=[],selectedCategory="all";
const configured=()=>cfg?.SUPABASE_URL?.startsWith("https://")&&!String(cfg?.SUPABASE_ANON_KEY||"").includes("PASTE_");
if(configured())client=window.TPG_STABILITY.createClient(cfg.SUPABASE_URL,cfg.SUPABASE_ANON_KEY);else $("#loginStatus").textContent="ກະລຸນາກວດສອບ config.js";
function isoDate(d){return new Date(d.getTime()+7*3600000).toISOString().slice(0,10)}
function displayDate(iso){
  const m=String(iso||"").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m?`${m[3]}/${m[2]}/${m[1]}`:"";
}
function parseDisplayDate(value){
  const m=String(value||"").trim().match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  if(!m)return "";
  const day=Number(m[1]),month=Number(m[2]),year=Number(m[3]);
  const d=new Date(year,month-1,day);
  if(d.getFullYear()!==year||d.getMonth()!==month-1||d.getDate()!==day)return "";
  return `${String(year).padStart(4,"0")}-${String(month).padStart(2,"0")}-${String(day).padStart(2,"0")}`;
}
function syncDateDisplay(id){const input=$(id),display=$(`${id}Display`);if(input&&display)display.value=displayDate(input.value)}
function syncDateInput(id){const input=$(id),display=$(`${id}Display`);if(!input||!display)return false;const iso=parseDisplayDate(display.value);if(!iso)return false;input.value=iso;display.value=displayDate(iso);return true}
function setupDateControl(id,pickerId){
  const input=$(id),display=$(`${id}Display`),picker=$(pickerId);
  input.addEventListener("change",()=>syncDateDisplay(id));
  display.addEventListener("input",()=>{let v=display.value.replace(/\D/g,"").slice(0,8);if(v.length>4)v=`${v.slice(0,2)}/${v.slice(2,4)}/${v.slice(4)}`;else if(v.length>2)v=`${v.slice(0,2)}/${v.slice(2)}`;display.value=v});
  display.addEventListener("blur",()=>{if(!syncDateInput(id)){display.setCustomValidity("Use DD/MM/YYYY");}else display.setCustomValidity("")});
  picker.addEventListener("click",()=>{if(typeof input.showPicker==="function")input.showPicker();else input.click()});
}
function localStart(v){return new Date(v+"T00:00:00+07:00").toISOString()}
function localEnd(v){return new Date(v+"T23:59:59.999+07:00").toISOString()}
function normalize(v){return String(v||"").trim().toLocaleLowerCase().replace(/\s+/g," ")}
// V9.1: report date shortcuts. Use Lao business days (UTC+7), not device timezone.
function shiftReportDate(iso,days){
  const date=new Date(iso+"T00:00:00Z");date.setUTCDate(date.getUTCDate()+days);
  return date.toISOString().slice(0,10);
}
function reportMonthStart(iso){return iso.slice(0,7)+"-01"}
function shiftReportMonth(iso,months){
  const d=new Date(reportMonthStart(iso)+"T00:00:00Z");d.setUTCMonth(d.getUTCMonth()+months);
  return d.toISOString().slice(0,10);
}
function presetReportRange(preset,today=isoDate(new Date())){
  const month=reportMonthStart(today),yesterday=shiftReportDate(today,-1);
  switch(preset){
    case "today":return [today,today];
    case "yesterday":return [yesterday,yesterday];
    case "week":return [shiftReportDate(today,-6),today];
    case "month":return [month,today];
    case "lastMonth":return [shiftReportMonth(month,-1),shiftReportDate(month,-1)];
    default:return null;
  }
}
const reportPresetButtons=Array.from(document.querySelectorAll("[data-report-preset]"));
let reportCalendarMonth=null;
function enteredReportRange(){
  return [parseDisplayDate($("#dateFromDisplay").value),parseDisplayDate($("#dateToDisplay").value)];
}
function syncReportDateShortcuts(){
  const [from,to]=enteredReportRange(),today=isoDate(new Date());
  // Prefer the user's explicit preset when ranges coincide (e.g. first day of a month).
  const matches=reportPresetButtons.filter(button=>{
    const range=presetReportRange(button.dataset.reportPreset,today);
    return range&&range[0]===from&&range[1]===to;
  });
  const active=matches.find(button=>button.dataset.reportPreset===selectedReportPreset)||matches[0];
  for(const button of reportPresetButtons)button.setAttribute("aria-pressed",String(button===active));
  $("#reportCalendarLabel").textContent=from&&from===to?displayDate(from):"ເລືອກວັນທີ";
  const valid=Boolean(from&&to&&from<=to);
  $("#previousReportDay").disabled=!valid;
  $("#nextReportDay").disabled=!valid||to>=today;
}
let selectedReportPreset="month";
function closeReportCalendar(focusToggle=false){
  $("#reportCalendar").hidden=true;$("#reportCalendarToggle").setAttribute("aria-expanded","false");
  if(focusToggle)$("#reportCalendarToggle").focus({preventScroll:true});
}
function setReportRange(from,to,{load=true,preset=null}={}){
  selectedReportPreset=preset;
  $("#dateFrom").value=from;$("#dateTo").value=to;
  syncDateDisplay("#dateFrom");syncDateDisplay("#dateTo");
  for(const id of ["#dateFromDisplay","#dateToDisplay"])$(id).setCustomValidity("");
  closeReportCalendar();syncReportDateShortcuts();
  if(load)return loadReport();
}
function applyReportPreset(preset,load=true){
  const range=presetReportRange(preset);if(range)return setReportRange(...range,{load,preset});
}
function stepReportDay(days){
  const [from,to]=enteredReportRange(),today=isoDate(new Date());
  if(!from||!to||from>to)return;
  // A range is anchored at its last day; navigation switches to a single day.
  const day=shiftReportDate(to>today?today:to,days);
  if(day>today)return;
  return setReportRange(day,day);
}
function calendarMonthCells(month){
  const first=new Date(reportMonthStart(month)+"T00:00:00Z");
  const offset=(first.getUTCDay()+6)%7; // Monday first
  const end=shiftReportDate(shiftReportMonth(month,1),-1);
  const count=Number(end.slice(-2));
  return [...Array(offset).fill(null),...Array.from({length:count},(_,i)=>shiftReportDate(month,i))];
}
function renderReportCalendar(){
  const today=isoDate(new Date()),[from,to]=enteredReportRange();
  $("#reportCalendarMonth").textContent=reportCalendarMonth.slice(5,7)+"/"+reportCalendarMonth.slice(0,4);
  $("#nextReportMonth").disabled=reportCalendarMonth>=reportMonthStart(today);
  const frag=document.createDocumentFragment();
  for(const day of calendarMonthCells(reportCalendarMonth)){
    if(!day){
      const blank=document.createElement("span");blank.setAttribute("aria-hidden","true");frag.appendChild(blank);continue;
    }
    const button=document.createElement("button");button.type="button";button.textContent=String(Number(day.slice(-2)));
    button.setAttribute("aria-label",displayDate(day));
    button.setAttribute("aria-pressed",String(day===from&&day===to));
    if(day===today)button.setAttribute("aria-current","date");
    button.disabled=day>today;
    button.onclick=()=>{setReportRange(day,day);$("#reportCalendarToggle").focus({preventScroll:true})};
    frag.appendChild(button);
  }
  $("#reportCalendarDays").replaceChildren(frag);
}
function toggleReportCalendar(){
  if(!$("#reportCalendar").hidden){closeReportCalendar();return}
  const today=isoDate(new Date()),[,to]=enteredReportRange();
  reportCalendarMonth=reportMonthStart(to&&to<=today?to:today);
  $("#reportCalendar").hidden=false;$("#reportCalendarToggle").setAttribute("aria-expanded","true");
  renderReportCalendar();
}
setupDateControl("#dateFrom","#dateFromPicker");setupDateControl("#dateTo","#dateToPicker");
for(const id of ["#dateFrom","#dateTo","#dateFromDisplay","#dateToDisplay"]){
  $(id).addEventListener("change",()=>{selectedReportPreset=null;syncReportDateShortcuts();if(!$("#reportCalendar").hidden)renderReportCalendar()});
  if(id.endsWith("Display")){
    $(id).addEventListener("input",()=>{selectedReportPreset=null;syncReportDateShortcuts()});
    $(id).addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();loadReport()}});
  }
}
for(const button of reportPresetButtons)button.onclick=()=>applyReportPreset(button.dataset.reportPreset);
$("#previousReportDay").onclick=()=>stepReportDay(-1);
$("#nextReportDay").onclick=()=>stepReportDay(1);
$("#reportCalendarToggle").onclick=toggleReportCalendar;
$("#previousReportMonth").onclick=()=>{reportCalendarMonth=shiftReportMonth(reportCalendarMonth,-1);renderReportCalendar()};
$("#nextReportMonth").onclick=()=>{if(reportCalendarMonth<reportMonthStart(isoDate(new Date()))){reportCalendarMonth=shiftReportMonth(reportCalendarMonth,1);renderReportCalendar()}};
$("#reportCalendar").addEventListener("keydown",event=>{if(event.key==="Escape"){event.preventDefault();closeReportCalendar(true)}});
$("#reportCalendarToggle").addEventListener("keydown",event=>{if(event.key==="Escape"&&!$("#reportCalendar").hidden){event.preventDefault();closeReportCalendar(true)}});
// Preserve the original default of month-to-date.
applyReportPreset("month",false);
async function enter(u){user=u;$("#login").hidden=true;$("#app").hidden=false;$("#logout").hidden=false;$("#userEmail").textContent=u.email||"";await loadReport()}
async function init(){if(!client)return;const session=await window.TPG_STABILITY.ensureSession();if(session)await enter(session.user)}
$("#loginBtn").onclick=async()=>{const {data,error}=await client.auth.signInWithPassword({email:$("#email").value.trim(),password:$("#password").value});if(error)$("#loginStatus").textContent=error.message;else enter(data.user)};
$("#logout").onclick=async()=>{await client.auth.signOut();location.reload()};
let metadataPromise=null, menuNames=new Map(), menuPrefixes=[], factsCache=null;
async function loadMenuMetadata(){
  const [c,m]=await Promise.all([
    client.from("categories").select("id,slug,name_lo,name_en,sort_order,active").eq("active",true).order("sort_order"),
    client.from("menu_items").select("id,category_id,name_lo,name_th,name_en")
  ]);
  if(c.error)throw c.error;if(m.error)throw m.error;
  categories=c.data||[];menus=m.data||[];menuNames=new Map();menuPrefixes=[];for(const m of menus){for(const n0 of [m.name_lo,m.name_th,m.name_en]){const n=normalize(n0);if(!n)continue;if(!menuNames.has(n))menuNames.set(n,m);menuPrefixes.push({m,n})}}menuPrefixes.sort((a,b)=>b.n.length-a.n.length);
}
function renderCategoryTabs(){
  const tabs=[{id:"all",name_lo:"ທັງໝົດ"},...categories];
  $("#categoryTabs").innerHTML=tabs.map(c=>`<button type="button" data-category="${c.id}" class="${selectedCategory===c.id?"active":""}">${c.name_lo||c.name_en}</button>`).join("");
  $("#categoryTabs").querySelectorAll("button").forEach(b=>b.onclick=()=>{selectedCategory=b.dataset.category;renderTopMenu();renderCategoryTabs()});
}
function menuForItemName(itemName){
  const name=normalize(itemName);return menuNames.get(name)||menuPrefixes.find(x=>name.startsWith(x.n))?.m||null;
}
function itemFacts(){
  if(!factsCache)factsCache=items.map(x=>{const menu=menuForItemName(x.item_name);return {...x,category_id:menu?.category_id||"unknown",menu_name:menu?.name_lo||x.item_name||"Unknown"}});
  return factsCache;
}
let reportSequence=0, pendingKey=null, loadedFilters=null;
const obsolete=()=>new Error("Obsolete report");
function assertCurrent(token){if(token!==reportSequence)throw obsolete()}
function uniqueRows(rows){return [...new Map(rows.map(r=>[r.id,r])).values()]}
async function fetchPages(build,token){
  const result=[],size=500;
  for(let start=0;;start+=size){assertCurrent(token);const {data,error}=await build().range(start,start+size-1);assertCurrent(token);if(error)throw error;result.push(...(data||[]));if((data||[]).length<size)return uniqueRows(result)}
}
function setReportBusy(busy){
  $("#loadBtn").textContent=busy?"Loading...":"Load report";
  for(const id of ["#exportCsv","#backupJson"])$(id).disabled=busy||!loadedFilters;
}
async function loadReport(){
  let token;
  try{
    if(!syncDateInput("#dateFrom")||!syncDateInput("#dateTo"))throw new Error("ກະລຸນາໃສ່ວັນທີແບບ DD/MM/YYYY");
    const from=$("#dateFrom").value,to=$("#dateTo").value;if(!from||!to||from>to)throw new Error("Invalid date range");
    syncReportDateShortcuts();
    const bill=$("#billSearch").value.trim(),table=$("#tableSearch").value;
    const filters={from,to,bill,table},key=JSON.stringify(filters);
    if(key===pendingKey)return; // same request is already running
    token=++reportSequence;pendingKey=key;loadedFilters=null;$("#reportContent").hidden=true;setReportBusy(true);
    $("#reportStatus").textContent="ກຳລັງໂຫຼດ / Loading report…";
    const buildOrders=()=>{let q=client.from("orders").select("*").eq("status","paid").gte("closed_at",localStart(from)).lte("closed_at",localEnd(to)).order("closed_at",{ascending:false}).order("id");if(bill)q=q.ilike("order_number",`%${bill}%`);if(table)q=q.eq("table_number",Number(table));return q};
    if(!metadataPromise)metadataPromise=loadMenuMetadata().catch(e=>{metadataPromise=null;throw e});
    const [nextOrders]=await Promise.all([fetchPages(buildOrders,token),metadataPromise]);assertCurrent(token);
    const ids=nextOrders.map(o=>o.id),chunks=[];for(let i=0;i<ids.length;i+=100)chunks.push(ids.slice(i,i+100));
    const results=[]; // bounded concurrency; independent arrays per request
    for(let i=0;i<chunks.length;i+=3){
      assertCurrent(token);
      const group=await Promise.all(chunks.slice(i,i+3).map(batch=>Promise.all([
        fetchPages(()=>client.from("payments").select("*").in("order_id",batch).order("id"),token),
        fetchPages(()=>client.from("order_items").select("*").in("order_id",batch).order("id"),token)
      ])));results.push(...group);
    }
    assertCurrent(token);
    const nextPayments=uniqueRows(results.flatMap(r=>r[0])),nextItems=uniqueRows(results.flatMap(r=>r[1]));
    orders=nextOrders;payments=nextPayments;items=nextItems;factsCache=null;
    render();loadedFilters=filters;$("#reportContent").hidden=false;
    $("#reportStatus").textContent=`${displayDate(from)} – ${displayDate(to)} • ${orders.length} bills • ${new Date().toLocaleTimeString("en-GB",{timeZone:"Asia/Vientiane"})} (UTC+7)`;
  }catch(e){
    if(token!==undefined&&token!==reportSequence)return;
    if(token===undefined){alert(e.message||e);return}
    loadedFilters=null;$("#reportContent").hidden=true;$("#reportStatus").textContent="Load failed: "+(e.message||e)+" • Retry / Load report";console.error(e);
  }finally{if(token!==undefined&&token===reportSequence){pendingKey=null;setReportBusy(false)}}
}
$("#loadBtn").onclick=loadReport;$("#billSearch").onkeydown=e=>{if(e.key==="Enter")loadReport()};$("#tableSearch").onkeydown=e=>{if(e.key==="Enter")loadReport()};
function aggregateMenu(facts){
  const top={};facts.forEach(x=>{const k=x.menu_name||"Unknown";top[k]??={qty:0,total:0};top[k].qty+=Number(x.quantity||0);top[k].total+=Number(x.line_total||Number(x.unit_price||0)*Number(x.quantity||0))});return top;
}
function renderTopMenu(){
  const facts=itemFacts().filter(x=>selectedCategory==="all"||x.category_id===selectedCategory);
  const top=aggregateMenu(facts);
  const rows=Object.entries(top).sort((a,b)=>b[1].qty-a[1].qty||b[1].total-a[1].total).slice(0,50);
  const categoryTotal=Object.values(top).reduce((s,v)=>s+v.total,0);
  if(!rows.length){$("#topMenu").innerHTML='<p class="empty">ບໍ່ມີຂໍ້ມູນເມນູ</p>';return}
  $("#topMenu").innerHTML=`<div class="top-menu-table-wrap"><table class="top-menu-table"><thead><tr><th class="rank-col">ອັນດັບ</th><th>ເມນູ</th><th class="number-col">ຈຳນວນ</th><th class="number-col">%</th><th class="money-col">ຍອດຂາຍ</th></tr></thead><tbody>${rows.map(([name,v],i)=>{const pct=categoryTotal?v.total/categoryTotal*100:0;const rank=i===0?"🥇":i===1?"🥈":i===2?"🥉":String(i+1);return `<tr><td class="rank-col" data-label="ອັນດັບ"><span class="table-rank">${rank}</span></td><td data-label="ເມນູ"><strong>${name}</strong></td><td class="number-col" data-label="ຈຳນວນ">${v.qty.toLocaleString()}</td><td class="number-col" data-label="%">${pct.toFixed(1)}%</td><td class="money-col" data-label="ຍອດຂາຍ"><b>${money(v.total)}</b></td></tr>`}).join("")}</tbody></table></div>`;
}
function renderCategorySummary(){
  const facts=itemFacts(),totals={};facts.forEach(x=>{totals[x.category_id]=(totals[x.category_id]||0)+Number(x.line_total||Number(x.unit_price||0)*Number(x.quantity||0))});
  const grand=Object.values(totals).reduce((a,b)=>a+b,0);
  $("#categorySummary").innerHTML=categories.map((c,i)=>{const total=totals[c.id]||0,pct=grand?total/grand*100:0;return `<button type="button" class="category-card" data-category="${c.id}"><span>${i+1}</span><div><strong>${c.name_lo}</strong><small>${pct.toFixed(1)}% ຂອງຍອດຂາຍເມນູ</small></div><b>${money(total)}</b></button>`}).join("");
  $("#categorySummary").querySelectorAll("button").forEach(b=>b.onclick=()=>{selectedCategory=b.dataset.category;renderCategoryTabs();renderTopMenu();$("#categoryTabs").scrollIntoView({behavior:"smooth",block:"center"})});
}
function render(){
  const sales=orders.reduce((s,o)=>s+Number(o.grand_total||0),0),vat=orders.reduce((s,o)=>s+Number(o.vat_amount||0),0),discount=orders.reduce((s,o)=>s+Number(o.discount||0),0);
  $("#sales").textContent=money(sales);$("#bills").textContent=orders.length.toLocaleString();$("#vat").textContent=money(vat);$("#discount").textContent=money(discount);$("#average").textContent=money(orders.length?sales/orders.length:0);
  const grouped=new Map();for(const p of payments){if(!grouped.has(p.order_id))grouped.set(p.order_id,[]);grouped.get(p.order_id).push(p)}
  const pm=Object.create(null),issues=[];let recorded=0,unverified=0;
  for(const o of orders){const ps=grouped.get(o.id)||[],total=Number(o.grand_total||0),paid=ps.reduce((n,p)=>n+Number(p.amount||0),0);recorded+=paid;
    if(!ps.length||Math.abs(paid-total)>0.01){issues.push({o,paid,count:ps.length});unverified+=total;continue}
    for(const p of ps)pm[p.method]=(pm[p.method]||0)+Number(p.amount||0);
  }
  const box=$("#payments");box.replaceChildren();
  const add=(label,value)=>{const row=document.createElement("div"),span=document.createElement("span"),bold=document.createElement("b");row.className="metric-row";span.textContent=label;bold.textContent=money(value);row.append(span,bold);box.append(row)};
  for(const [k,v] of Object.entries(pm).sort((a,b)=>b[1]-a[1]))add(k,v);
  if(issues.length){add("ຍອດລໍຖ້າກວດສອບ / Unverified",unverified);const warn=document.createElement("details");warn.className="payment-warning";const summary=document.createElement("summary");summary.textContent=`⚠ ${issues.length} bills need review • Recorded payments: ${money(recorded)}`;warn.append(summary);for(const {o,paid,count} of issues){const line=document.createElement("p");line.textContent=`${o.order_number}: Bill ${money(o.grand_total)} | Payments ${money(paid)} (${count} records)`;warn.append(line)}box.append(warn)}else if(!orders.length){const p=document.createElement("p");p.className="empty";p.textContent="No payment data";box.append(p)}
  add("Total / ລວມ",sales);
  renderCategoryTabs();renderTopMenu();renderCategorySummary();
  const issueIds=new Set(issues.map(x=>x.o.id));reportPayByOrder=Object.create(null);for(const o of orders){const ps=grouped.get(o.id)||[];reportPayByOrder[o.id]=issueIds.has(o.id)?"Review":[...new Set(ps.map(p=>p.method))].join(" + ")};visibleBillCount=100;renderBillRows();
}
let visibleBillCount=100,reportPayByOrder=Object.create(null);
function renderBillRows(){
  $("#rows").innerHTML=orders.slice(0,visibleBillCount).map(o=>`<tr><td data-label="ວັນທີ">${new Date(o.closed_at||o.created_at).toLocaleString("lo-LA")}</td><td data-label="Bill">${o.order_number}</td><td data-label="ຕູບ">${o.table_number||"Takeaway"}</td><td data-label="Subtotal">${money(o.subtotal)}</td><td data-label="Discount">${money(o.discount)}</td><td data-label="VAT">${money(o.vat_amount)}</td><td data-label="Total"><b>${money(o.grand_total)}</b></td><td data-label="Payment">${reportPayByOrder[o.id]||"-"}</td></tr>`).join("")||'<tr><td colspan="8" class="empty">ບໍ່ພົບຂໍ້ມູນ</td></tr>';
  $("#resultInfo").textContent=`${Math.min(visibleBillCount,orders.length).toLocaleString()} / ${orders.length.toLocaleString()} bills • Supabase`;
  $("#moreReportBills").hidden=visibleBillCount>=orders.length;
}
$("#moreReportBills").onclick=()=>{if(loadedFilters){visibleBillCount+=100;renderBillRows()}};

function csvEscape(v){return `"${String(v??"").replaceAll('"','""')}"`}
function download(name,text,type){const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}
$("#exportCsv").onclick=()=>{if(!loadedFilters)return;const pay={};payments.forEach(p=>{const a=pay[p.order_id]||[];if(!a.includes(p.method))a.push(p.method);pay[p.order_id]=a});const rows=[["date","bill","table","subtotal","discount","vat","total","payment"],...orders.map(o=>[o.closed_at,o.order_number,o.table_number||"Takeaway",o.subtotal,o.discount,o.vat_amount,o.grand_total,(pay[o.id]||[]).join(" + ")])];download(`tum-pa-guay-sales-${loadedFilters.from}-to-${loadedFilters.to}.csv`,rows.map(r=>r.map(csvEscape).join(",")).join("\n"),"text/csv;charset=utf-8")};
$("#backupJson").onclick=()=>{if(!loadedFilters)return;download(`tum-pa-guay-backup-${new Date().toISOString().slice(0,10)}.json`,JSON.stringify({version:"9.0",exported_at:new Date().toISOString(),filters:loadedFilters,orders,payments,order_items:items},null,2),"application/json");};
setReportBusy(false);init();
