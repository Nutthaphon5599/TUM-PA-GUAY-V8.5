'use strict';
const cfg=window.TPG_CONFIG;
const $=s=>document.querySelector(s);
// Reuse the connection to the menu image host as soon as the POS starts.
try{
  const origin=new URL(cfg.SUPABASE_URL).origin;
  if(origin!=='null'&&!document.querySelector('link[rel="preconnect"][href="'+origin+'"]')){
    const link=document.createElement('link');link.rel='preconnect';link.href=origin;link.crossOrigin='anonymous';document.head.appendChild(link);
  }
}catch(_){}

let client=null,user=null,categories=[],menus=[],tables=[],allTables=[],orders=[],history=[],cart=[],currentOrder=null,lastPaidOrder=null;
let restaurantSettings={vat_mode:"inclusive",vat_rate:10};
const MENU_CACHE_KEY='tpg-v853-menu-cache';
const LEGACY_MENU_CACHE_KEY='tpg-v83-final-menu-cache';
const CACHE_MAX_AGE=24*60*60*1000;
let menuRenderFrame=0;
// V8.5.5 — multi-device table lock + realtime sync.
const DEVICE_ID_KEY='tpg-v855-device-id';
const DEVICE_ID=localStorage.getItem(DEVICE_ID_KEY)||((crypto.randomUUID&&crypto.randomUUID())||('dev-'+Date.now()+'-'+Math.random().toString(36).slice(2)));
localStorage.setItem(DEVICE_ID_KEY,DEVICE_ID);
const DEVICE_LABEL=/iPhone|iPad|Android/i.test(navigator.userAgent)?'Mobile POS':'Computer POS';
let lockedTableId=null, lockHeartbeat=null, realtimeChannel=null, remoteLocks=[], pagehideAccessToken=null;
function lockOwnerText(lock){return lock?.device_label||'another device'}
// Serialize snapshot reads; callers arriving mid-flight share one trailing fresh read.
function serialSnapshot(read){
  let active=null, next=null;
  function start(){
    const run=Promise.resolve().then(read);
    active=run;
    const finish=()=>{active=null;if(next){const n=next;next=null;start().then(n.resolve,n.reject)}};
    run.then(finish,finish);return run;
  }
  return ()=>{if(!active)return start();if(!next){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});next={promise,resolve,reject}}return next.promise};
}
function coalesceRefresh(read,delay=180){
  let timer=null;return ()=>{if(timer!==null)return;timer=setTimeout(()=>{timer=null;read().catch(console.warn)},delay)};
}
const refreshLocks=serialSnapshot(async()=>{
  if(!client)return;const {data,error}=await client.from('pos_table_locks').select('*').gt('expires_at',new Date().toISOString());
  if(error)throw error;remoteLocks=data||[];renderTables();
});
const scheduleLocks=coalesceRefresh(refreshLocks);
async function acquireTableLock(tableId){
  if(!tableId)return true;
  if(lockedTableId===tableId){const ok=await heartbeatLock();if(ok)return true;lockedTableId=null;clearInterval(lockHeartbeat)}
  if(lockedTableId)await releaseTableLock();
  const {data,error}=await client.rpc('acquire_pos_table_lock',{p_table_id:tableId,p_device_id:DEVICE_ID,p_device_label:DEVICE_LABEL});
  if(error)throw error;
  if(!data?.ok){await refreshLocks();const l=remoteLocks.find(x=>x.table_id===tableId);alert(`🔒 ຕູບນີ້ກຳລັງໃຊ້ງານໂດຍ ${lockOwnerText(l)}
ທ່ານສາມາດເບິ່ງໄດ້ ແຕ່ບໍ່ສາມາດແກ້ໄຂພ້ອມກັນ`);return false}
  lockedTableId=tableId; startLockHeartbeat(); scheduleLocks(); return true;
}
async function heartbeatLock(){if(!lockedTableId||!client)return;const {data,error}=await client.rpc('acquire_pos_table_lock',{p_table_id:lockedTableId,p_device_id:DEVICE_ID,p_device_label:DEVICE_LABEL});if(error)throw error;return data?.ok===true}
function startLockHeartbeat(){clearInterval(lockHeartbeat);lockHeartbeat=setInterval(()=>heartbeatLock().catch(console.warn),10000)}
async function releaseTableLock(){
  clearInterval(lockHeartbeat);lockHeartbeat=null;
  if(lockedTableId&&client){
    const id=lockedTableId;
    lockedTableId=null; // clear locally first so UI is not held by a slow network response
    try{await client.rpc('release_pos_table_lock',{p_table_id:id,p_device_id:DEVICE_ID})}catch(e){console.warn('release lock',e)}
  }
  scheduleLocks();
}
function releaseTableLockKeepalive(){
  if(!lockedTableId||!pagehideAccessToken||!cfg?.SUPABASE_URL)return;
  const id=lockedTableId; lockedTableId=null;
  try{
    fetch(`${cfg.SUPABASE_URL}/rest/v1/rpc/release_pos_table_lock`,{
      method:'POST',keepalive:true,
      headers:{'Content-Type':'application/json','apikey':cfg.SUPABASE_ANON_KEY,'Authorization':`Bearer ${pagehideAccessToken}`},
      body:JSON.stringify({p_table_id:id,p_device_id:DEVICE_ID})
    }).catch(()=>{});
  }catch(_){}
}
function setupRealtime(){
  if(!client||realtimeChannel)return;
  realtimeChannel=client.channel('tpg-pos-v855')
    .on('postgres_changes',{event:'*',schema:'public',table:'orders'},()=>scheduleOrders())
    
    .on('postgres_changes',{event:'*',schema:'public',table:'pos_table_locks'},()=>scheduleLocks())
    .subscribe();
}
window.addEventListener('pagehide',releaseTableLockKeepalive);
window.addEventListener('beforeunload',releaseTableLockKeepalive);
function readMenuCache(){try{const raw=localStorage.getItem(MENU_CACHE_KEY)||localStorage.getItem(LEGACY_MENU_CACHE_KEY)||'null';const c=JSON.parse(raw);return c&&Date.now()-c.savedAt<CACHE_MAX_AGE?c:null}catch(_){return null}}
function writeMenuCache(){try{localStorage.setItem(MENU_CACHE_KEY,JSON.stringify({savedAt:Date.now(),categories,menus}))}catch(_){}}
const money=n=>`${Math.round(Number(n||0)).toLocaleString()} ກີບ`;
const configured=()=>cfg?.SUPABASE_URL?.startsWith('https://')&&!String(cfg?.SUPABASE_ANON_KEY||'').includes('PASTE_');
function placeholder(label='Menu'){return 'data:image/svg+xml;charset=UTF-8,'+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="500" height="360"><rect width="100%" height="100%" fill="#173e2a"/><text x="50%" y="49%" text-anchor="middle" fill="white" font-family="Arial" font-size="26">${String(label).replace(/[<>&"]/g,'')}</text></svg>`)}
function showError(err){console.error(err);alert(window.TPG_STABILITY?.friendly(err)||err?.message||String(err||'ເກີດຂໍ້ຜິດພາດ'))}
function lockButton(btn,locked,label='ກຳລັງດຳເນີນການ...'){if(!btn)return; if(locked){btn.dataset.oldText=btn.textContent;btn.disabled=true;btn.textContent=label}else{btn.disabled=false;btn.textContent=btn.dataset.oldText||btn.textContent}}

if(configured()) client=window.TPG_STABILITY.createClient(cfg.SUPABASE_URL,cfg.SUPABASE_ANON_KEY);
else $('#loginStatus').textContent='ກະລຸນາກວດສອບ config.js';

async function initSession(){if(!client)return;try{const session=await window.TPG_STABILITY.ensureSession();if(session)await enter(session.user)}catch(e){console.warn(e)}}
$('#loginBtn').onclick=async()=>{if(!client)return;$('#loginStatus').textContent='ກຳລັງເຂົ້າລະບົບ...';const {data,error}=await client.auth.signInWithPassword({email:$('#email').value.trim(),password:$('#password').value});if(error)$('#loginStatus').textContent=error.message;else await enter(data.user)};
$('#logoutBtn').onclick=async()=>{await releaseTableLock().catch(console.warn);await client.auth.signOut();location.reload()};
async function enter(u){
  try{
    const access=await client.rpc("is_active_admin");
    if(access.error || access.data!==true){await client.auth.signOut();throw new Error("Access denied: account must be an active admin in Supabase")}
    user=u;
    try{const {data:{session}}=await client.auth.getSession();pagehideAccessToken=session?.access_token||null}catch(_){}
    const cached=readMenuCache();
    if(cached){
      categories=cached.categories||[];menus=cached.menus||[];
      renderCategoryFilter();renderMenus();
    }
    $('#loginPanel').hidden=true;$('#posApp').hidden=false;$('#logoutBtn').hidden=false;$('#posUser').textContent=u.email||'Staff';
    // Critical POS data first; history is loaded only when the user opens History.
    await Promise.all([loadRestaurantSettings(),loadTables(),loadOpenOrders(),refreshLocks()]);
    renderAll(); setupRealtime();
    // Refresh menu/catalog in background so cached menus appear instantly.
    Promise.all([loadCategories(),loadMenus()]).catch(e=>console.warn('Menu background refresh',e));
  }catch(e){showError(e)}
}

document.querySelectorAll('[data-view]').forEach(btn=>btn.onclick=async()=>{
  // V8.5.5.1: leaving the sale/table editing view means this device is finished editing that table.
  // Release immediately so another POS can open it without waiting for the safety timeout.
  if(btn.dataset.view!=='sale')setCartOpen(false);
  if(btn.dataset.view!=='sale'&&lockedTableId)await releaseTableLock();
  document.querySelectorAll('[data-view]').forEach(b=>b.classList.toggle('active',b===btn));
  document.querySelectorAll('.view').forEach(v=>v.classList.toggle('active',v.id===`view-${btn.dataset.view}`));
  if(btn.dataset.view==='tables'){renderTables();try{await Promise.all([loadOpenOrders(),loadTables(),refreshLocks()])}catch(e){showError(e)}}
  if(btn.dataset.view==='history'){try{await loadHistory()}catch(e){showError(e)}}
});

async function loadRestaurantSettings(){
  try{
    const {data,error}=await client.from('restaurant_settings').select('vat_mode,vat_rate').eq('id',1).maybeSingle();
    if(error)throw error;
    if(data)restaurantSettings={vat_mode:data.vat_mode||'inclusive',vat_rate:Number(data.vat_rate??10)};
  }catch(e){console.warn('V8.2 settings unavailable, using defaults',e)}
  $('#vatRate').value=restaurantSettings.vat_rate;
  $('#vatModeLabel').textContent=restaurantSettings.vat_mode==='inclusive'?'VAT ລວມໃນລາຄາແລ້ວ':'VAT ບວກເພີ່ມທ້າຍບິນ';
}

// V9.1 category picker: prioritize drinks without modifying database order.
function isDrinksCategory(c){
  const norm=v=>String(v||'').normalize('NFC').trim().toLowerCase().replace(/\s+/g,'');
  return ['drink','drinks','beverage','beverages'].includes(norm(c.slug)) ||
    ['ເຄື່ອງດື່ມ','ໝວດເຄື່ອງດື່ມ','เครื่องดื่ม','หมวดเครื่องดื่ม','drink','drinks','beverage','beverages'].some(n=>[c.name_lo,c.name_th,c.name_en].some(v=>norm(v)===n));
}
function setCategoryPickerOpen(open,focusToggle=false){
  const toggle=$('#categoryToggle'),panel=$('#categoryOptions');
  if(!toggle||!panel)return;
  panel.hidden=!open;toggle.setAttribute('aria-expanded',String(open));
  if(focusToggle)toggle.focus({preventScroll:true});
}
function syncCategoryPicker(){
  const f=$('#categoryFilter'),label=$('#categoryCurrent'),panel=$('#categoryOptions');
  if(!f||!label||!panel)return;
  label.textContent=f.selectedOptions[0]?.textContent||'ທຸກໝວດ';
  for(const button of panel.querySelectorAll('button[data-category]')){
    button.setAttribute('aria-pressed',String(button.dataset.category===f.value));
  }
}
function renderCategoryFilter(){
  const f=$('#categoryFilter');if(!f)return;
  const old=f.value,priority=categories.filter(isDrinksCategory),rest=categories.filter(c=>!isDrinksCategory(c));
  const options=[...priority.map(c=>new Option(c.name_lo||c.name_th||c.name_en||'Category',c.id)),
    new Option('ທຸກໝວດ','all'),...rest.map(c=>new Option(c.name_lo||c.name_th||c.name_en||'Category',c.id))];
  f.replaceChildren(...options);
  f.value=options.some(o=>o.value===old)?old:'all';
  const toggle=$('#categoryToggle'),panel=$('#categoryOptions');
  if(toggle&&panel){
    const frag=document.createDocumentFragment();
    for(const option of options){
      const button=document.createElement('button');button.type='button';button.className='category-option';
      button.dataset.category=option.value;button.textContent=option.textContent;
      button.onclick=()=>{f.value=option.value;f.dispatchEvent(new Event('change',{bubbles:true}));setCategoryPickerOpen(false,true)};
      frag.appendChild(button);
    }
    panel.replaceChildren(frag);syncCategoryPicker();toggle.hidden=false;f.hidden=true;
  }
  if(old!==f.value)renderMenus();
}
async function loadCategories(){const {data,error}=await client.from('categories').select('*').eq('active',true).order('sort_order');if(error)throw error;categories=data||[];writeMenuCache();renderCategoryFilter()}
async function loadMenus(){const {data,error}=await client.from('menu_items').select('id,category_id,name_lo,name_th,name_en,price,image_url,sort_order,categories(name_lo)').eq('available',true).order('sort_order');if(error)throw error;menus=data||[];writeMenuCache();renderMenus()}
async function loadTables(){
  const {data,error}=await client.from('restaurant_tables').select('*').order('table_number');
  if(error){throw new Error('ກະລຸນາ Run V7-POS-MIGRATION.sql ກ່ອນ: '+error.message)}
  allTables=data||[];tables=allTables.filter(t=>t.active);renderTableSelect();renderTables();updateTableManager();
}
function renderTableSelect(){const old=$('#tableSelect').value;$('#tableSelect').innerHTML='<option value="">Takeaway</option>'+tables.map(t=>`<option value="${t.id}" data-number="${t.table_number}">ຕູບ ${t.table_number}</option>`).join('');if([...$('#tableSelect').options].some(o=>o.value===old))$('#tableSelect').value=old}
const loadOpenOrders=serialSnapshot(async()=>{
  const rows=[],size=500;
  for(let start=0;;start+=size){
    const {data,error}=await client.from('orders').select('*').in('status',['open','ready_to_pay']).order('opened_at',{ascending:false}).order('id').range(start,start+size-1);
    if(error)throw error;rows.push(...(data||[]));if((data||[]).length<size)break;
  }
  orders=[...new Map(rows.map(o=>[o.id,o])).values()];renderTables();updateTableManager();
});
const scheduleOrders=coalesceRefresh(loadOpenOrders);
let historyOffset=0,historyRequest=0;
async function loadHistory(more=false){
 const request=++historyRequest, offset=more?historyOffset:0, size=100;
 const status=$('#historyStatus');status.textContent='Loading…';
 try{
 let q=client.from('orders').select('*').eq('status','paid');
 const bill=$('#historySearch').value.trim();if(bill)q=q.ilike('order_number',`%${bill}%`);
 const {data,error}=await q.order('closed_at',{ascending:false,nullsFirst:false}).order('id').range(offset,offset+size-1);
 if(request!==historyRequest)return;if(error)throw error;
 history=more?[...history,...(data||[])]:data||[];historyOffset=offset+(data||[]).length;renderHistory();
 status.textContent=`${history.length} ບິນ • Supabase`;$('#moreHistory').hidden=(data||[]).length<size;
 }catch(e){if(request===historyRequest){status.textContent='Load failed / ໂຫຼດບໍ່ສຳເລັດ';throw e}}
}


function filteredMenus(){const q=$('#menuSearch').value.trim().toLowerCase(),cat=$('#categoryFilter').value;return menus.filter(m=>(cat==='all'||m.category_id===cat)&&`${m.name_lo||''} ${m.name_th||''} ${m.name_en||''}`.toLowerCase().includes(q))}
// V9.1: keep one card per menu item so changing categories never reloads
// an image merely because its DOM element was destroyed.
const menuCardsById=new Map();
const MAX_RETAINED_MENU_CARDS=240;
let lastMenuRenderKey=null;
function menuColumnCount(grid){
  if(window.innerWidth<=760)return 2;
  const tracks=getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).filter(v=>parseFloat(v)>0);
  return tracks.length||Math.max(1,Math.floor((grid.clientWidth+12)/187));
}
function setMenuPhoto(entry,src,name,priority){
  const img=entry.img;
  img.loading=priority==='low'?'lazy':'eager';
  img.setAttribute('fetchpriority',priority);
  if(entry.source===src&&!entry.failed)return;
  entry.source=src;entry.failed=false;
  img.onerror=()=>{
    // Clear a failed cached response rather than keeping a permanently broken image.
    if(entry.source!==src)return;
    entry.failed=true;img.onerror=null;img.src=placeholder(name);
    try{
      const url=new URL(src,location.href);
      if(url.protocol==='https:'||url.protocol==='http:'){
        navigator.serviceWorker?.controller?.postMessage({type:'TPG_INVALIDATE_MENU_IMAGE',url:url.href});
      }
    }catch(_){}
  };
  img.src=src;
}
function getMenuCard(m,priority){
  let entry=menuCardsById.get(m.id);
  if(!entry){
    const el=document.createElement('article');el.className='menu-card';
    el.innerHTML='<img alt="" decoding="async"><div><h3></h3><strong></strong></div>';
    entry={el,img:el.querySelector('img'),name:el.querySelector('h3'),price:el.querySelector('strong'),source:null,failed:false};
    menuCardsById.set(m.id,entry);
  }
  const name=m.name_lo||m.name_th||m.name_en||'';
  entry.name.textContent=name;entry.price.textContent=money(m.price);
  entry.el.onclick=()=>addToCart(m);
  setMenuPhoto(entry,m.image_url||placeholder(name),name,priority);
  return entry.el;
}
function renderMenus(){
  const grid=$('#menuGrid');if(!grid)return;
  if(menuRenderFrame)cancelAnimationFrame(menuRenderFrame);
  menuRenderFrame=requestAnimationFrame(()=>{
    menuRenderFrame=0;
    const list=filteredMenus(),key=JSON.stringify(list.map(m=>[m.id,m.category_id,m.name_lo,m.name_th,m.name_en,m.price,m.image_url]));
    // Prune deleted/unavailable items while retaining photos of other categories.
    const liveIds=new Set(menus.map(m=>m.id));
    for(const id of menuCardsById.keys())if(!liveIds.has(id))menuCardsById.delete(id);
    if(key===lastMenuRenderKey)return;
    const columns=menuColumnCount(grid),frag=document.createDocumentFragment();
    list.forEach((m,i)=>frag.appendChild(getMenuCard(m,i<columns?'high':i<columns*2?'auto':'low')));
    grid.replaceChildren(frag);
    // Bound retained, detached cards for restaurants with much larger catalogs.
    if(menuCardsById.size>MAX_RETAINED_MENU_CARDS){
      const visibleIds=new Set(list.map(m=>m.id));
      for(const id of menuCardsById.keys()){
        if(menuCardsById.size<=MAX_RETAINED_MENU_CARDS)break;
        if(!visibleIds.has(id))menuCardsById.delete(id);
      }
    }
    lastMenuRenderKey=key;
  });
}
let menuSearchTimer=0;$('#menuSearch').oninput=()=>{clearTimeout(menuSearchTimer);menuSearchTimer=setTimeout(renderMenus,60)};$('#categoryFilter').onchange=()=>{syncCategoryPicker();renderMenus()};
const categoryToggle=$('#categoryToggle'),categoryOptions=$('#categoryOptions');
if(categoryToggle&&categoryOptions){
  categoryToggle.onclick=()=>setCategoryPickerOpen(categoryOptions.hidden);
  const onCategoryEscape=e=>{if(e.key==='Escape'&&!categoryOptions.hidden){e.preventDefault();setCategoryPickerOpen(false,true)}};
  categoryToggle.addEventListener('keydown',onCategoryEscape);
  categoryOptions.addEventListener('keydown',onCategoryEscape);
}
let cartPulseTimer=0;
function pulseCartButton(){if(!cartToggleBtn)return;clearTimeout(cartPulseTimer);cartToggleBtn.classList.add('cart-pulse');cartPulseTimer=setTimeout(()=>cartToggleBtn.classList.remove('cart-pulse'),380)}
function addToCart(m){if(orderSaving||tableSwitching)return;let item=cart.find(x=>x.menu_item_id===m.id&&!x.variant);if(item)item.quantity++;else{item={menu_item_id:m.id,item_name:m.name_lo||m.name_th||m.name_en,unit_price:Number(m.price),quantity:1,variant:null,note:''};cart.push(item)}renderCart();revealAddedCartItem(item);if(window.innerWidth<=760)pulseCartButton()}
// Reveal only the item just added; never scroll the catalog or the whole page.
let addedCartRow=null,addedCartTimer=0;
function revealAddedCartItem(item){
  const host=$('#cartItems'),row=cartRows.get(item)?.row;
  if(!host||!row||row.parentElement!==host||!host.clientHeight)return;
  if(addedCartRow)addedCartRow.classList.remove('cart-just-added');
  clearTimeout(addedCartTimer);
  addedCartRow=row;row.classList.add('cart-just-added');
  const viewport=host.getBoundingClientRect(),bounds=row.getBoundingClientRect();
  const top=viewport.top+host.clientTop,bottom=top+host.clientHeight;
  if(bounds.height>host.clientHeight||bounds.top<top)host.scrollTop+=bounds.top-top;
  else if(bounds.bottom>bottom)host.scrollTop+=bounds.bottom-bottom;
  addedCartTimer=setTimeout(()=>{row.classList.remove('cart-just-added');if(addedCartRow===row)addedCartRow=null},1600);
}
function changeQty(i,d){if(orderSaving||tableSwitching)return;if(!cart[i])return;cart[i].quantity+=d;if(cart[i].quantity<=0)cart.splice(i,1);renderCart()}
function totals(){
  const itemTotal=cart.reduce((sum,x)=>sum+x.unit_price*x.quantity,0);
  const discount=Math.max(0,Number($('#discount').value||0));
  const vatRate=Math.max(0,Number(restaurantSettings.vat_rate||0));
  const afterDiscount=Math.max(0,itemTotal-discount);
  if(restaurantSettings.vat_mode==='inclusive'&&vatRate>0){
    const subtotal=afterDiscount/(1+vatRate/100);
    const vat=afterDiscount-subtotal;
    return{itemTotal,subtotal,discount,vatRate,vat,grand:afterDiscount,vatMode:'inclusive'};
  }
  const subtotal=afterDiscount;
  const vat=subtotal*vatRate/100;
  return{itemTotal,subtotal,discount,vatRate,vat,grand:subtotal+vat,vatMode:'exclusive'};
}
function updatePaymentActions(){
  const pending=currentOrder?.status==='ready_to_pay';
  const f=$('#finalizePaymentBtn'); if(f)f.hidden=!pending;
  const c=$('#checkoutBtn'); if(c)c.textContent=pending?'🧾 ບິນກວດສອບໃໝ່':'🧾 ບິນກວດສອບ';
  const m=$('#mobilePayBtn');
  if(m){
    m.hidden=!cart.length;
    m.textContent=pending?'💰 ຮັບເງິນ / ປິດບິນ':'💰 ຄິດເງິນຈາກມືຖື';
  }
  const cb=$('#mobileCheckBillBtn');
  if(cb)cb.hidden=!cart.length;
}
const cartRows=new WeakMap();
function renderCart(){
  const host=$('#cartItems');
  if(!cart.length){if(!host.querySelector('.empty'))host.innerHTML='<p class="empty">ແຕະເມນູເພື່ອເພີ່ມລົງບິນ</p>'}
  else{
    const keep=new Set();let pos=0;
    for(const x of cart){
      let r=cartRows.get(x);
      if(!r){
        const row=document.createElement('div');row.className='cart-row';
        row.innerHTML='<div class="cart-item-main"><h4></h4><small></small><label class="item-note">ໝາຍເຫດ<input type="text" placeholder="ເຊັ່ນ: ບໍ່ເຜັດ"></label><button class="remove" type="button">ລຶບລາຍການ</button></div><div class="qty"><button aria-label="ຫຼຸດ" type="button">−</button><b></b><button aria-label="ເພີ່ມ" type="button">+</button></div>';
        const bs=row.querySelectorAll('.qty button'),note=row.querySelector('input');
        bs[0].onclick=()=>changeQty(cart.indexOf(x),-1);bs[1].onclick=()=>changeQty(cart.indexOf(x),1);
        row.querySelector('.remove').onclick=()=>{if(orderSaving||tableSwitching)return;const i=cart.indexOf(x);if(i>=0){cart.splice(i,1);renderCart()}};
        note.oninput=e=>{if(cart.includes(x))x.note=e.target.value};
        r={row,name:row.querySelector('h4'),price:row.querySelector('small'),qty:row.querySelector('.qty b'),note};cartRows.set(x,r);
      }
      const text=(node,value)=>{if(node.textContent!==String(value))node.textContent=value};
      text(r.name,x.item_name);text(r.price,`${money(x.unit_price)} × ${x.quantity} = ${money(x.unit_price*x.quantity)}`);text(r.qty,x.quantity);
      if(r.note.value!==(x.note||''))r.note.value=x.note||'';
      keep.add(r.row);if(host.children[pos]!==r.row)host.insertBefore(r.row,host.children[pos]||null);pos++;
    }
    for(const child of Array.from(host.children))if(!keep.has(child))child.remove();
  }
  const t=totals(),count=cart.reduce((n,x)=>n+x.quantity,0);$('#cartCountBadge').textContent=count;const mobileTotal=$('#cartToggleTotal');if(mobileTotal)mobileTotal.textContent=money(t.grand);$('#subtotal').textContent=money(t.subtotal);$('#vatAmount').textContent=money(t.vat);$('#grandTotal').textContent=money(t.grand);updatePaymentActions();
}
$('#discount').oninput=renderCart;$('#vatRate').oninput=renderCart;$('#clearCartBtn').onclick=()=>{if(orderSaving||tableSwitching)return;if(!cart.length||confirm('ລ້າງລາຍການທັງໝົດ?')){cart=[];renderCart()}};

function generateOrderNo(){const d=new Date(),date=`${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}`,time=`${String(d.getHours()).padStart(2,'0')}${String(d.getMinutes()).padStart(2,'0')}${String(d.getSeconds()).padStart(2,'0')}`;return `TPG-${date}-${time}-${Math.floor(Math.random()*90+10)}`}
let orderSaving=false;
async function findActiveTableOrder(tableId){
  if(!tableId)return null;
  const {data,error}=await client.from('orders').select('*').eq('table_id',tableId).in('status',['open','ready_to_pay']).maybeSingle();
  if(error)throw error;
  return data;
}
async function createOrUpdateOrder(status='open'){
  if(orderSaving)throw new Error('ກຳລັງບັນທຶກ ກະລຸນາລໍຖ້າ');
  orderSaving=true;
  try{return await saveOrderInternal(status)}finally{orderSaving=false}
}
async function saveOrderInternal(status){
  if(tableSwitching)throw new Error('ກຳລັງເປີດຕູບ');
  if(!cart.length)throw new Error('ຍັງບໍ່ມີລາຍການອາຫານ');
  const t=totals(),opt=$('#tableSelect').selectedOptions[0],tableId=$('#tableSelect').value||null,tableNumber=tableId?Number(opt.dataset.number):null;
  if(tableId && !(await acquireTableLock(tableId))) throw new Error('ຕູບນີ້ຖືກລັອກໂດຍອຸປະກອນອື່ນ');
  if(currentOrder?.id && (currentOrder.table_id||null)!==tableId)throw new Error('ກະລຸນາເປີດບິນຂອງຕູບນີ້ກ່ອນ');
  if(tableId){
    const existing=await findActiveTableOrder(tableId);
    if(existing && existing.id!==currentOrder?.id){
      await offerExistingOrder(existing);
      throw new Error('ຕູບນີ້ມີບິນເກົ່າແລ້ວ. ກວດລາຍການ ແລ້ວກົດອີກຄັ້ງ');
    }
  }
  const payload={table_id:tableId,table_number:tableNumber,status,note:$('#orderNote').value.trim()||null,subtotal:t.subtotal,discount:t.discount,vat_rate:t.vatRate,vat_amount:t.vat,vat_mode:t.vatMode,grand_total:t.grand};
  if(currentOrder?.id){const {error}=await client.from('orders').update(payload).eq('id',currentOrder.id)[tableId?'eq':'is']('table_id',tableId).in('status',['open','ready_to_pay']).select('id').single();if(error)throw error;const {error:delError}=await client.from('order_items').delete().eq('order_id',currentOrder.id);if(delError)throw delError}
  else{payload.order_number=generateOrderNo();payload.opened_by=user.id;const {data,error}=await client.from('orders').insert(payload).select().single();if(error){if(error.code==='23505'&&tableId){const existing=await findActiveTableOrder(tableId);if(existing){await offerExistingOrder(existing);throw new Error('ຕູບນີ້ມີບິນແລ້ວ. ກວດລາຍການກ່ອນພິມ')}}throw error}currentOrder=data}
  const items=cart.map(x=>({...x,order_id:currentOrder.id}));const {error:itemError}=await client.from('order_items').insert(items);if(itemError)throw itemError;
  currentOrder={...currentOrder,...payload};updateOrderBadge();scheduleOrders();return currentOrder;
}
$('#saveOrderBtn').onclick=async()=>{const b=$('#saveOrderBtn');if(b.disabled)return;lockButton(b,true);try{await window.TPG_STABILITY.run(()=>createOrUpdateOrder('open'));alert('ບັນທຶກອໍເດີແລ້ວ')}catch(e){showError(e)}finally{lockButton(b,false)}};
$('#newOrderBtn').onclick=()=>{if(!orderSaving&&!tableSwitching)resetOrder(true)};
function resetOrder(confirmFirst=false){if(confirmFirst&&cart.length&&!confirm('ເປີດບິນໃໝ່ ແລະ ລ້າງລາຍການປັດຈຸບັນ?'))return;releaseTableLock().catch(console.warn);lastPaymentDetails=null;cart=[];currentOrder=null;$('#tableSelect').value='';$('#tableSelect').dataset.previous='';$('#orderNote').value='';$('#discount').value=0;$('#vatRate').value=restaurantSettings.vat_rate;updateOrderBadge();renderCart()}
function updateOrderBadge(){const pending=currentOrder?.status==='ready_to_pay';const label=currentOrder?.id?`${currentOrder.order_number} • ${currentOrder.table_number?'ຕູບ '+currentOrder.table_number:'Takeaway'}${pending?' • Pending Payment':''}`:'ບິນໃໝ່ (ຍັງບໍ່ບັນທຶກ)';$('#orderBadge').textContent=label;$('#orderBadge').classList.toggle('order-pending-badge',pending);$('#cartOrderNo').textContent=currentOrder?.order_number||'ບິນໃໝ່';updatePaymentActions()}

async function openExistingOrder(order,silent=false){try{
  if(order.table_id){
    const mine=lockedTableId===order.table_id;
    if(!mine && silent)return;
    if(!mine && !(await acquireTableLock(order.table_id)))return;
  }
  const {data,error}=await client.from('order_items').select('*').eq('order_id',order.id).order('created_at');if(error)throw error;
  const {data:fresh,error:freshError}=await client.from('orders').select('*').eq('id',order.id).single(); if(freshError)throw freshError;if(fresh.table_id!==order.table_id){await releaseTableLock();throw new Error('ບິນນີ້ຖືກຍ້າຍຕູບແລ້ວ. Refresh');}order=fresh;
  if(order.status==='paid'||order.status==='cancelled'){if(!silent)alert('ບິນນີ້ປິດແລ້ວ');await releaseTableLock();return}
  currentOrder=order;cart=(data||[]).map(x=>({menu_item_id:x.menu_item_id,item_name:x.item_name,unit_price:Number(x.unit_price),quantity:x.quantity,variant:x.variant,note:x.note||''}));$('#tableSelect').value=order.table_id||'';$('#tableSelect').dataset.previous=order.table_id||'';$('#orderNote').value=order.note||'';$('#discount').value=Number(order.discount||0);$('#vatRate').value=Number(order.vat_rate||0);updateOrderBadge();renderCart();if(!silent)document.querySelector('[data-view="sale"]').click();return true
}catch(e){if(!silent)showError(e);else console.warn(e);return false}}
let tableRenderKey=null;
function renderTables(){
  const grid=$('#tableGrid');if(!grid||!$('#view-tables').classList.contains('active'))return;
  const byTable=new Map(orders.filter(o=>o.table_id).map(o=>[o.table_id,o]));
  const locks=new Map(remoteLocks.filter(l=>l.device_id!==DEVICE_ID&&Date.parse(l.expires_at)>Date.now()).map(l=>[l.table_id,l]));
  const key=JSON.stringify(tables.map(t=>{const o=byTable.get(t.id),l=locks.get(t.id);return [t.id,t.table_number,t.capacity,o?.id,o?.status,o?.grand_total,l?lockOwnerText(l):null]}));
  if(key===tableRenderKey)return;
  const frag=document.createDocumentFragment();
  for(const t of tables){const o=byTable.get(t.id),l=locks.get(t.id),el=document.createElement('article');el.className=`table-card ${o?(o.status==='ready_to_pay'?'ready':'busy'):''} ${l?'device-locked':''}`;el.innerHTML=`<h3>ຕູບ ${t.table_number}</h3><span>${o?(o.status==='ready_to_pay'?'ລໍຖ້າຄິດເງິນ':'ກຳລັງໃຊ້'):`ວ່າງ • ${t.capacity} ຄົນ`}</span>${l?'<small class="lock-label"></small>':''}${o?`<p>${money(o.grand_total)}</p>`:''}`;
    if(l)el.querySelector('.lock-label').textContent='🔒 '+lockOwnerText(l);
    el.onclick=async()=>{const fresh=orders.find(x=>x.table_id===t.id);if(fresh)await openExistingOrder(fresh);else{resetOrder(false);if(await acquireTableLock(t.id)){$('#tableSelect').value=t.id;$('#tableSelect').dataset.previous=t.id;document.querySelector('[data-view="sale"]').click()}}};frag.appendChild(el);
  }
  grid.replaceChildren(frag);tableRenderKey=key;
}

async function offerExistingOrder(order){
  const draft=cart.map(x=>({...x}));
  if(draft.length && !confirm('ຕູບນີ້ມີບິນເກົ່າ. ເປີດບິນເກົ່າ ແລະ ເພີ່ມລາຍການໃໝ່ເຂົ້າໄປ?'))return false;
  const ok=await openExistingOrder(order,true);
  if(!ok)return false;
  // Keep original items, notes and discount. Append draft separately for review.
  cart.push(...draft);renderCart();return true;
}
let tableSwitching=false;
$('#tableSelect').addEventListener('change',async e=>{
  const select=e.target,id=select.value||null,previous=currentOrder?.table_id||select.dataset.previous||'';
  if(orderSaving||tableSwitching){select.value=previous;return}
  tableSwitching=true;select.disabled=true;
  try{
    if(currentOrder?.id && (currentOrder.table_id||null)!==id){
      if(!confirm('ປ່ຽນຕູບ? ລາຍການທີ່ຍັງບໍ່ບັນທຶກຈະຫາຍໄປ')){select.value=previous;return}
      cart=[];currentOrder=null;$('#orderNote').value='';$('#discount').value=0;updateOrderBadge();renderCart();
    }
    if(!id){await releaseTableLock();select.dataset.previous='';return}
    if(!(await acquireTableLock(id))){select.value=previous;return}
    const existing=await findActiveTableOrder(id);
    if(existing&&existing.id!==currentOrder?.id){if(!(await offerExistingOrder(existing))){select.value=previous;await releaseTableLock();return}}
    select.dataset.previous=id;
  }catch(e){select.value=previous;showError(e)}finally{tableSwitching=false;select.disabled=false}
});

$('#refreshTables').onclick=async()=>{try{await Promise.all([loadOpenOrders(),loadTables(),refreshLocks()])}catch(e){showError(e)}};

function updateTableManager(){const busy=orders.filter(o=>o.status==='open'&&o.table_id).length,ready=orders.filter(o=>o.status==='ready_to_pay'&&o.table_id).length;$('#activeTableCount').textContent=tables.length;const b=$('#busyTableCount'),r=$('#readyTableCount');if(b)b.textContent=busy;if(r)r.textContent=ready;if($('#targetTableCount')!==document.activeElement&&$('#targetTableCount').dataset.lastCount!==String(tables.length)){$('#targetTableCount').value=tables.length||90;$('#targetTableCount').dataset.lastCount=String(tables.length)}}
async function addOneTable(){
  const inactive=allTables.filter(t=>!t.active).sort((a,b)=>a.table_number-b.table_number)[0];
  if(inactive){const {error}=await client.from('restaurant_tables').update({active:true}).eq('id',inactive.id);if(error)throw error}
  else{const max=allTables.reduce((m,t)=>Math.max(m,Number(t.table_number)),0);const {error}=await client.from('restaurant_tables').insert({table_number:max+1,label:`ຕູບ ${max+1}`,capacity:4,active:true});if(error)throw error}
}
async function removeOneTable(){
  const candidates=[...tables].sort((a,b)=>b.table_number-a.table_number);const free=candidates.find(t=>!orders.some(o=>o.table_id===t.id));
  if(!free)throw new Error('ບໍ່ສາມາດຫຼຸດຕູບໄດ້ ເພາະຕູບທີ່ມີຢູ່ກຳລັງໃຊ້ງານ');
  const {error}=await client.from('restaurant_tables').update({active:false}).eq('id',free.id);if(error)throw error;
}
$('#addTableBtn').onclick=async()=>{try{await addOneTable();await loadTables()}catch(e){showError(e)}};
$('#removeTableBtn').onclick=async()=>{try{if(tables.length<=1)throw new Error('ຕ້ອງເຫຼືອຢ່າງໜ້ອຍ 1 ຕູບ');if(confirm('ຫຼຸດຕູບວ່າງຈຳນວນ 1 ຕູບ?')){await removeOneTable();await loadTables()}}catch(e){showError(e)}};
$('#setTableCountBtn').onclick=async()=>{try{const target=Math.floor(Number($('#targetTableCount').value));if(!Number.isFinite(target)||target<1||target>500)throw new Error('ຈຳນວນຕູບຕ້ອງຢູ່ລະຫວ່າງ 1–500');if(!confirm(`ຕັ້ງຈຳນວນຕູບເປັນ ${target} ຕູບ?`))return;while(tables.length<target){await addOneTable();await loadTables()}while(tables.length>target){await removeOneTable();await loadTables()}alert(`ຕອນນີ້ມີ ${tables.length} ຕູບ`)}catch(e){showError(e)}};

function openCheckout(){if(window.innerWidth<=1180)setCartOpen(false);const modal=$('#checkoutModal');modal.hidden=false;modal.setAttribute('aria-hidden','false');document.body.style.overflow='hidden'}
function closeCheckout(){const modal=$('#checkoutModal');modal.hidden=true;modal.setAttribute('aria-hidden','true');document.body.style.overflow=''}
$('#checkoutCloseBtn').onclick=closeCheckout;
$('#checkoutModal').addEventListener('click',e=>{if(e.target===$('#checkoutModal'))closeCheckout()});
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeCheckout()});
$('#checkoutBtn').onclick=async()=>{const b=$('#checkoutBtn');if(b.disabled)return;lockButton(b,true,'ກຳລັງອອກບິນ...');try{if(!cart.length)throw new Error('ກະລຸນາເລືອກອາຫານກ່ອນ');const order=await createOrUpdateOrder('ready_to_pay');showReceipt(order,totals(),'pending')}catch(e){showError(e)}finally{lockButton(b,false)}};
$('#finalizePaymentBtn').onclick=async()=>{try{if(!cart.length||!currentOrder?.id)throw new Error('ບໍ່ພົບບິນລໍຖ້າຊຳລະ');await createOrUpdateOrder('ready_to_pay');const t=totals();$('#payTotal').textContent=money(t.grand);$('#receivedAmount').value=Math.round(t.grand);calcChange();openCheckout()}catch(e){showError(e)}};
function calcChange(){const t=totals(),received=Number($('#receivedAmount').value||0);$('#changeAmount').textContent=money(Math.max(0,received-t.grand))}
$('#receivedAmount').oninput=calcChange;$('#paymentMethod').onchange=()=>{if($('#paymentMethod').value!=='cash')$('#receivedAmount').value=Math.round(totals().grand);calcChange()};
$('#confirmPaymentBtn').onclick=async()=>{
 const b=$('#confirmPaymentBtn');if(b.disabled)return;lockButton(b,true,'ກຳລັງຊຳລະ...');
 try{if(!currentOrder?.id)throw new Error('No active order');
 if(currentOrder.table_id && !(await acquireTableLock(currentOrder.table_id)))throw new Error('Table locked');
 const method=$('#paymentMethod').value,received=Number($('#receivedAmount').value||0);
 const {data,error}=await client.rpc('v9_pay_order',{p_order_id:currentOrder.id,p_method:method,p_received:received,p_device_id:DEVICE_ID});if(error)throw error;
 const o=data.order;lastPaidOrder=o;lastPaymentDetails=data.payment;closeCheckout();
 showReceipt(o,{subtotal:Number(o.subtotal),discount:Number(o.discount),vat:Number(o.vat_amount),grand:Number(o.grand_total)},'paid');
 loadPrinterSettings();if(printerSettings.autoPrintAfterPay)directPrintReceipt().catch(showError);
 resetOrder(false);scheduleOrders();if($('#view-history').classList.contains('active'))loadHistory().catch(showError);
 }catch(e){showError(e)}finally{lockButton(b,false)}
};

function paymentMethodLabel(method){
  return ({cash:'ເງິນສົດ',bank_transfer:'ໂອນທະນາຄານ',qr:'QR',other:'ອື່ນໆ'})[method]||method||'-';
}
function renderReceiptItems(body,items){
 body.replaceChildren();
 for(const x of items){
   const tr=document.createElement('tr');
   for(const value of [x.item_name,x.quantity,money(x.unit_price*x.quantity)]){
     const td=document.createElement('td');td.textContent=value;tr.append(td);
   }
   body.append(tr);
 }
}
// V9.1: exact byte payload from the shop's supplied static BCEL LAO QR.
// Embedded as a lossless PNG so browser, batch and QZ printing need no QR network request.
const PAYMENT_QR_PNG='data:image/png;base64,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';
function setReceiptPaymentQr(paper,pending,total){
  const section=paper?.querySelector('.receipt-payment-qr');
  const img=section?.querySelector('.receipt-payment-code');
  const show=Boolean(pending)&&Number.isFinite(Number(total))&&Number(total)>0;
  if(!section||!img){
    if(show)throw new Error('Payment QR layout unavailable / Refresh POS');
    return;
  }
  section.hidden=!show;
  if(show)img.src=PAYMENT_QR_PNG;
  else img.removeAttribute('src');
}
function showReceipt(order,t,mode='paid'){
  if(window.innerWidth<=1180)setCartOpen(false);
  const pending=mode==='pending';
  $('#rReceiptTitle').textContent=pending?'CHECK BILL / ບິນກວດສອບກ່ອນຄິດເງິນ':'RECEIPT / ໃບບິນຮັບເງິນ';
  $('#rPendingNotice').hidden=!pending;
  $('#rOrderNo').textContent=order.order_number;
  $('#rDate').textContent=new Date(order.closed_at||Date.now()).toLocaleString('en-GB',{calendar:'gregory',numberingSystem:'latn',timeZone:'Asia/Vientiane',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).replace(',','');
  $('#rTable').textContent=order.table_number||'Takeaway';
  $('#rTable').parentElement.classList.toggle('is-takeaway',!order.table_number);
  renderReceiptItems($('#rItems'),cart);
  $('#rSubtotal').textContent=money(t.subtotal);
  $('#rDiscount').textContent=money(t.discount);
  const receiptVatRate = pending ? (t.vatRate ?? order.vat_rate) : order.vat_rate;
  const validVatRate = receiptVatRate != null && receiptVatRate !== '' && Number.isFinite(Number(receiptVatRate)) && Number(receiptVatRate) >= 0;
  $('#rVatLabel').textContent = validVatRate ? `VAT (${Number(receiptVatRate)}%)` : 'VAT';
  $('#rVat').textContent=money(t.vat);
  $('#rTotal').textContent=money(t.grand);
  setReceiptPaymentQr($('#receipt .receipt-paper'),pending,t.grand);

  const paid=!pending && lastPaymentDetails;
  const methodRow=$('#rPaymentRow'),receivedRow=$('#rReceivedRow'),changeRow=$('#rChangeRow');
  if(methodRow)methodRow.hidden=!paid;
  if(receivedRow)receivedRow.hidden=!paid;
  if(changeRow)changeRow.hidden=!paid;
  if(paid){
    $('#rPaymentMethod').textContent=paymentMethodLabel(lastPaymentDetails.method);
    $('#rReceived').textContent=money(lastPaymentDetails.received_amount);
    $('#rChange').textContent=money(lastPaymentDetails.change_amount);
  }

  const mobile=/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)||window.innerWidth<=760;
  const direct=$('#directPrintBtn');
  if(direct)direct.hidden=mobile;
  const print=$('#printBtn');
  if(print){
    if(pending)print.textContent=mobile?'🖨️ ພິມ / Share ບິນກວດສອບ':'🖨️ Browser Print - Check Bill';
    else print.textContent=mobile?'🖨️ ພິມ / Share Receipt':'🖨️ Browser Print - Receipt';
  }
  $('#receipt').dataset.mode=mode;
  $('#receipt').hidden=false;
  document.body.style.overflow='hidden';
}

// V8.5.6 FIX: MOBILE BUTTON ACTIONS
const mobileCheckBillBtn = $('#mobileCheckBillBtn');
if (mobileCheckBillBtn) {
  mobileCheckBillBtn.onclick = async () => {
    if (mobileCheckBillBtn.disabled) return;
    lockButton(mobileCheckBillBtn, true, 'ກຳລັງສ້າງບິນ...');
    try {
      if (!cart.length) throw new Error('ກະລຸນາເລືອກອາຫານກ່ອນ');
      const saved = await createOrUpdateOrder('ready_to_pay');
      const t = totals();
      lastPaymentDetails = null;
      setCartOpen(false);
      showReceipt(saved || currentOrder, t, 'pending');
    } catch (e) {
      showError(e);
    } finally {
      lockButton(mobileCheckBillBtn, false);
      updatePaymentActions();
    }
  };
}

const mobilePayBtn = $('#mobilePayBtn');
if (mobilePayBtn) {
  mobilePayBtn.onclick = async () => {
    if (mobilePayBtn.disabled) return;
    lockButton(mobilePayBtn, true, 'ກຳລັງເປີດໜ້າຄິດເງິນ...');
    try {
      if (!cart.length) throw new Error('ກະລຸນາເລືອກອາຫານກ່ອນ');
      await createOrUpdateOrder('ready_to_pay');
      const t = totals();
      $('#payTotal').textContent = money(t.grand);
      $('#receivedAmount').value = Math.round(t.grand);
      calcChange();
      setCartOpen(false);
      openCheckout();
    } catch (e) {
      showError(e);
    } finally {
      lockButton(mobilePayBtn, false);
      updatePaymentActions();
    }
  };
}

// Standard receipt layout for single, batch, and QZ printing.
const RECEIPT_STANDARD_CSS = `
.receipt-paper,.receipt-paper *{box-sizing:border-box}
.receipt-paper{display:block;width:80mm;min-width:80mm;max-width:80mm;height:auto;min-height:0;max-height:none;margin:0;padding:3mm 4mm 3mm;background:#fff;color:#000;font-family:Arial,"Noto Sans Lao",sans-serif;font-size:17px;line-height:1.35;-webkit-print-color-adjust:exact;print-color-adjust:exact;text-rendering:optimizeLegibility}
.receipt-paper [hidden]{display:none!important}
.receipt-paper .receipt-logo{display:block;width:90px;height:90px;object-fit:contain;margin:0 auto 6px;filter:grayscale(100%) contrast(220%) brightness(.55);image-rendering:-webkit-optimize-contrast}
.receipt-paper h1,.receipt-paper h2,.receipt-paper>p{text-align:center;margin:4px 0;color:#000}
.receipt-paper h1{font-size:19px;font-weight:800;letter-spacing:.4px}
.receipt-paper h2{font-size:15px;font-weight:800;border-top:1px dashed #000;border-bottom:1px dashed #000;padding:6px}
.receipt-paper .pending-notice{font-size:12px;font-weight:700;line-height:1.4;border:1px dashed #000;padding:6px;text-align:center}
.receipt-paper .receipt-table{display:block;text-align:center;color:#000;font-size:48px;font-weight:900;line-height:1.25;margin:8px 0;white-space:nowrap}
.receipt-paper .receipt-table b{font-weight:900}
.receipt-paper .receipt-table.is-takeaway{font-size:20px}
.receipt-paper .receipt-meta{font-size:15px;display:grid;gap:4px;margin:8px 0;color:#000;overflow-wrap:anywhere}
.receipt-paper .receipt-meta b{font-weight:800}
.receipt-paper table{width:100%;border-collapse:collapse;font-size:15px;color:#000;table-layout:auto}
.receipt-paper th,.receipt-paper td{padding:4px 2px;border-bottom:1px dashed #000;text-align:left;vertical-align:top}
.receipt-paper th{font-weight:800}
.receipt-paper td{font-weight:600}
.receipt-paper th:first-child,.receipt-paper td:first-child{overflow-wrap:anywhere}
.receipt-paper th:nth-child(2),.receipt-paper td:nth-child(2){text-align:center;white-space:nowrap}
.receipt-paper th:last-child,.receipt-paper td:last-child{text-align:right;white-space:nowrap}
.receipt-paper .receipt-totals p{display:flex;justify-content:space-between;gap:6px;font-size:15px;margin:5px 0;color:#000}
.receipt-paper .receipt-totals p b{font-weight:800;text-align:right;overflow-wrap:anywhere}
.receipt-paper .receipt-totals .grand{font-size:17px;font-weight:800;color:#000;border-top:1px dashed #000;padding-top:8px;display:flex;flex-direction:column;align-items:stretch;gap:6px}
.receipt-paper .receipt-totals .grand span{text-align:left;font-size:14px;font-weight:700}
.receipt-paper .receipt-totals .grand b{display:block;text-align:right;font-size:24px;line-height:1.35;overflow-wrap:anywhere}
/* Static payment QR: keep the white quiet zone, no logo filters or clipping. */
.receipt-paper .receipt-payment-qr{text-align:center;display:block;margin:12px 0 0;color:#000;break-inside:avoid;page-break-inside:avoid}
.receipt-paper .receipt-payment-qr-title{font-size:15px;line-height:1.45;font-weight:800;color:#000}
.receipt-paper .receipt-payment-code{display:block;width:50mm;height:auto;max-width:100%;aspect-ratio:1;object-fit:contain;margin:3px auto;background:#fff;filter:none;image-rendering:crisp-edges;image-rendering:pixelated}
.receipt-paper .receipt-payment-qr-note{font-size:13px;line-height:1.5;font-weight:700;color:#000}
.receipt-paper .thanks{font-size:14px;font-weight:700;margin-top:18px!important;color:#000}
@media print{.receipt-paper tr,.receipt-paper .receipt-totals{break-inside:avoid;page-break-inside:avoid}}
`;
const RECEIPT_DOCUMENT_CSS = `
@page{size:auto;margin:0}
html,body{display:block;width:80mm;height:auto;min-height:0;margin:0;padding:0;background:#fff;color:#000;overflow:visible}
[hidden]{display:none!important}
`;
const standardReceiptStyle=document.createElement('style');
standardReceiptStyle.id='standardReceiptStyle';
standardReceiptStyle.textContent=RECEIPT_STANDARD_CSS+`@media screen{#receipt>.receipt-paper{width:min(80mm,100%);min-width:0;max-width:80mm;margin:0 auto}}`;
document.head.append(standardReceiptStyle);

// Embed the existing logo once at print resolution. No missing-image bills and
// no repeated downloads during batch printing. Reject instead of silently printing a blank logo.
let receiptLogoPromise=null;
function printImageReady(img,timeout=12000,errorMessage='ໂຫຼດໂລໂກ້ບໍ່ສຳເລັດ / Logo not loaded'){
 return new Promise((resolve,reject)=>{
   let timer;
   const cleanup=()=>{clearTimeout(timer);img.removeEventListener('load',loaded);img.removeEventListener('error',failed)};
   const loaded=()=>{cleanup();if(img.naturalWidth&&img.naturalHeight)resolve(img);else reject(new Error(errorMessage))};
   const failed=()=>{cleanup();reject(new Error(errorMessage))};
   if(img.complete){if(img.naturalWidth&&img.naturalHeight)loaded();else failed();return}
   img.addEventListener('load',loaded,{once:true});img.addEventListener('error',failed,{once:true});
   timer=setTimeout(failed,timeout);
 });
}
function prepareReceiptLogo(){
 if(!receiptLogoPromise){
   receiptLogoPromise=(async()=>{
     const img=new Image();
     img.src=new URL('logo.png',location.href).href;
     await printImageReady(img);
     if(typeof img.decode==='function')await img.decode();
     const ratio=Math.min(1,360/Math.max(img.naturalWidth,img.naturalHeight));
     const canvas=document.createElement('canvas');
     canvas.width=Math.max(1,Math.round(img.naturalWidth*ratio));
     canvas.height=Math.max(1,Math.round(img.naturalHeight*ratio));
     const ctx=canvas.getContext('2d');
     if(!ctx)throw new Error('Logo renderer unavailable');
     ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
     ctx.drawImage(img,0,0,canvas.width,canvas.height);
     const data=canvas.toDataURL('image/png');
     if(!data.startsWith('data:image/png;base64,'))throw new Error('Logo renderer unavailable');
     return data;
   })().catch(err=>{receiptLogoPromise=null;throw err});
 }
 return receiptLogoPromise;
}
let receiptPaymentQrPromise=null;
function prepareReceiptPaymentQr(source){
 const section=source.querySelector('.receipt-payment-qr');
 if(!section||section.hidden)return Promise.resolve();
 const img=section.querySelector('.receipt-payment-code');
 if(!img||img.getAttribute('src')!==PAYMENT_QR_PNG)return Promise.reject(new Error('Payment QR not prepared'));
 if(!receiptPaymentQrPromise){
   receiptPaymentQrPromise=(async()=>{
     const check=new Image();check.src=PAYMENT_QR_PNG;
     await printImageReady(check,12000,'Payment QR not loaded');
     if(typeof check.decode==='function')await check.decode();
   })().catch(err=>{receiptPaymentQrPromise=null;throw err});
 }
 return receiptPaymentQrPromise;
}
function clonePrintableReceipt(source,logo){
 const paper=source.cloneNode(true);
 // The live check-bill screen retains its pending status and warning.
 // All printed copies omit the check-bill heading and explanatory notice only.
 const pendingNotice=paper.querySelector('#rPendingNotice');
 const pending=Boolean(pendingNotice&&!pendingNotice.hidden);
 if(pending)paper.querySelector('#rReceiptTitle')?.remove();
 const qr=paper.querySelector('.receipt-payment-qr');
 // Paid receipts and zero-total check bills contain no payment QR, including in their printed HTML.
 if(!pending||qr?.hidden)qr?.remove();
 else if(!qr?.querySelector('.receipt-payment-code')||qr.querySelector('.receipt-payment-code').getAttribute('src')!==PAYMENT_QR_PNG)throw new Error('Payment QR not prepared');
 pendingNotice?.remove();
 if(!logo||!logo.startsWith('data:image/png;base64,'))throw new Error('Logo not prepared');
 const img=paper.querySelector('.receipt-logo');
 if(!img)throw new Error('Receipt logo unavailable');
 img.removeAttribute('srcset');img.removeAttribute('loading');img.src=logo;
 // Printable copies are isolated from the live POS and each other.
 paper.removeAttribute('id');paper.querySelectorAll('[id]').forEach(el=>el.removeAttribute('id'));
 return paper;
}
async function waitReceiptAssets(doc,root){
 await Promise.all(Array.from(root.querySelectorAll('.receipt-logo, .receipt-payment-qr:not([hidden]) .receipt-payment-code')).map(async img=>{
   await printImageReady(img,12000,img.classList.contains('receipt-payment-code')?'Payment QR not loaded':undefined);
   if(typeof img.decode==='function')await img.decode();
 }));
 if(doc.fonts)await doc.fonts.ready;
}
function browserRollHeightMm(paper){
 const px=Math.max(paper.getBoundingClientRect().height,paper.scrollHeight);
 if(!Number.isFinite(px)||px<=0)throw new Error('Cannot measure receipt for Browser Print');
 return Math.ceil(px*25.4/96)+2;
}
function installBrowserRollPages(doc,papers,named=false){
 if(!papers.length)throw new Error('No receipts to print');
 const heights=papers.map(browserRollHeightMm);
 let style=doc.getElementById('browserRollPageSize');
 if(!style){style=doc.createElement('style');style.id='browserRollPageSize';doc.head.append(style);}
 const rules=['@page{size:80mm '+Math.max(...heights)+'mm;margin:0}'];
 papers.forEach((paper,i)=>{
   if(!named){delete paper.dataset.rollPage;return}
   paper.dataset.rollPage=String(i);
   const name='tpgRollPage'+i;
   rules.push('@page '+name+'{size:80mm '+heights[i]+'mm;margin:0}');
   rules.push('.receipt-paper[data-roll-page="'+i+'"]{page:'+name+'}');
 });
 style.textContent='@media print{'+rules.join('')+'}';
 return heights;
}
function clearReceiptPrintRoot(){
 document.getElementById('receiptPrintRoot')?.remove();
 document.getElementById('browserRollPageSize')?.remove();
 document.body.classList.remove('receipt-printing');
}
window.addEventListener('afterprint',clearReceiptPrintRoot);
async function printReceiptBrowser(){
 const button=$('#printBtn'),receipt=$('#receipt'),source=receipt.querySelector('.receipt-paper');
 if(button.disabled||receipt.hidden)return;
 button.disabled=true;
 try{
   clearReceiptPrintRoot();
   // Snapshot immediately, even if another order is opened while assets load.
   const snapshot=source.cloneNode(true);
   const logo=await prepareReceiptLogo();
   if(receipt.hidden)return;
   const root=document.createElement('div');root.id='receiptPrintRoot';root.setAttribute('aria-hidden','true');
   const paper=clonePrintableReceipt(snapshot,logo);root.append(paper);document.body.append(root);
   await waitReceiptAssets(document,root);
   if(receipt.hidden){clearReceiptPrintRoot();return}
   installBrowserRollPages(document,[paper]);
   document.body.classList.add('receipt-printing');
   window.print();
   // Do not close the browser dialog or remove the copy until afterprint.
 }catch(e){clearReceiptPrintRoot();showError(e)}
 finally{button.disabled=false;}
}
$('#printBtn').onclick=printReceiptBrowser;
$('#directPrintBtn').onclick=async()=>{try{await directPrintReceipt()}catch(e){showError(e)}};
$('#closeReceiptBtn').onclick=()=>{$('#receipt').hidden=true;document.body.style.overflow='';clearReceiptPrintRoot()};

// V8.1 — SL-253 / ESC-POS direct printing through QZ Tray.
const PRINTER_KEY='tpg_printer_v81';
let lastPaymentDetails=null;
let printerSettings={printerName:'',autoCut:true,openDrawer:false,autoPrintAfterPay:false};
function loadPrinterSettings(){try{printerSettings={...printerSettings,...JSON.parse(localStorage.getItem(PRINTER_KEY)||'{}')}}catch(_){};if($('#printerName'))$('#printerName').value=printerSettings.printerName||'';if($('#autoCut'))$('#autoCut').checked=!!printerSettings.autoCut;if($('#openDrawer'))$('#openDrawer').checked=!!printerSettings.openDrawer;if($('#autoPrintAfterPay'))$('#autoPrintAfterPay').checked=!!printerSettings.autoPrintAfterPay}
function savePrinterSettings(){printerSettings={printerName:$('#printerName').value,autoCut:$('#autoCut').checked,openDrawer:$('#openDrawer').checked,autoPrintAfterPay:$('#autoPrintAfterPay').checked};localStorage.setItem(PRINTER_KEY,JSON.stringify(printerSettings));$('#printerStatus').textContent='ບັນທຶກແລ້ວ: '+(printerSettings.printerName||'ຍັງບໍ່ເລືອກປຣິນເຕີ')}
function qzReady(){return !!(window.qz&&qz.websocket&&qz.websocket.isActive())}
async function connectQz(){if(!window.qz)throw new Error('ໂຫຼດ QZ Tray library ບໍ່ສຳເລັດ. ກວດ internet ແລ້ວ refresh');if(!qzReady())await qz.websocket.connect();$('#printerStatus').textContent='QZ Tray: ເຊື່ອມຕໍ່ແລ້ວ'}
async function findPrinters(){await connectQz();const names=await qz.printers.find();const list=Array.isArray(names)?names:[names];$('#printerName').innerHTML='<option value="">-- ເລືອກປຣິນເຕີ --</option>'+list.map(n=>`<option value="${String(n).replace(/"/g,'&quot;')}">${n}</option>`).join('');const preferred=list.find(n=>/SL[- ]?253|receipt|thermal|80/i.test(n))||printerSettings.printerName;if(preferred&&list.includes(preferred))$('#printerName').value=preferred;$('#printerStatus').textContent=`ພົບ ${list.length} ປຣິນເຕີ`}
function openPrinterModal(){loadPrinterSettings();$('#printerModal').hidden=false;$('#printerModal').setAttribute('aria-hidden','false')}
function closePrinterModal(){$('#printerModal').hidden=true;$('#printerModal').setAttribute('aria-hidden','true')}
$('#printerSettingsBtn').onclick=openPrinterModal;$('#printerCloseBtn').onclick=closePrinterModal;$('#printerModal').addEventListener('click',e=>{if(e.target===$('#printerModal'))closePrinterModal()});$('#connectQzBtn').onclick=async()=>{try{await connectQz()}catch(e){showError(e)}};$('#findPrintersBtn').onclick=async()=>{try{await findPrinters()}catch(e){showError(e)}};$('#savePrinterBtn').onclick=()=>{savePrinterSettings();setTimeout(closePrinterModal,400)};
function receiptHtml(source,logo){
 const paper=clonePrintableReceipt(source,logo);
 return `<!doctype html><html lang="lo"><head><meta charset="utf-8"><style>${RECEIPT_DOCUMENT_CSS}${RECEIPT_STANDARD_CSS}</style></head><body>${paper.outerHTML}</body></html>`;
}
async function directPrintReceipt(){const source=$('.receipt-paper').cloneNode(true);loadPrinterSettings();if(!printerSettings.printerName){openPrinterModal();throw new Error('ກະລຸນາເລືອກປຣິນເຕີກ່ອນ')};await connectQz();const config=qz.configs.create(printerSettings.printerName,{copies:1,rasterize:true,margins:0,colorType:'grayscale'});const logo=await prepareReceiptLogo();await prepareReceiptPaymentQr(source);await qz.print(config,[{type:'pixel',format:'html',flavor:'plain',data:receiptHtml(source,logo)}]);const commands=[];if(printerSettings.openDrawer)commands.push('\x1B\x70\x00\x19\xFA');if(printerSettings.autoCut)commands.push('\x1D\x56\x00');if(commands.length)await qz.print(qz.configs.create(printerSettings.printerName),[{type:'raw',format:'command',flavor:'plain',data:commands.join('')}]);$('#printerStatus').textContent='ພິມສຳເລັດ'}
loadPrinterSettings();

function renderHistory(){
 const list=$('#historyList');list.replaceChildren();if(!history.length){list.textContent='ຍັງບໍ່ມີປະຫວັດ';return}
 history.forEach(o=>{const row=document.createElement('article');row.className='history-row';
 const info=document.createElement('div'),name=document.createElement('strong'),date=document.createElement('small'),total=document.createElement('b'),button=document.createElement('button');
 name.textContent=o.order_number;date.textContent=`${new Date(o.closed_at||o.created_at).toLocaleString()} • ${o.table_number?'ຕູບ '+o.table_number:'Takeaway'}`;info.append(name,document.createElement('br'),date);total.textContent=money(o.grand_total);button.textContent='ເບິ່ງ';row.append(info,total,button);list.append(row);
 button.onclick=async()=>{try{const [it,p]=await Promise.all([client.from('order_items').select('*').eq('order_id',o.id),client.from('payments').select('*').eq('order_id',o.id).order('paid_at',{ascending:false}).limit(1)]);if(it.error)throw it.error;if(p.error)throw p.error;
 const oldCart=cart,oldPayment=lastPaymentDetails;try{cart=it.data||[];lastPaymentDetails=p.data?.[0]||null;showReceipt(o,{subtotal:Number(o.subtotal),discount:Number(o.discount),vat:Number(o.vat_amount),grand:Number(o.grand_total)},'paid')}finally{cart=oldCart;lastPaymentDetails=oldPayment}
 }catch(e){showError(e)}}});
}
$('#moreHistory').onclick=()=>loadHistory(true).catch(showError);
$('#historySearch').onkeydown=e=>{if(e.key==='Enter')loadHistory().catch(showError)};

$('#refreshHistory').onclick=async()=>{try{await loadHistory()}catch(e){showError(e)}};
function renderAll(){renderMenus();renderCart();renderTables();renderHistory();updateOrderBadge();updateTableManager()}
initSession();


// V8.2 responsive cart drawer
const cartPanel=$('#cartPanel'),cartToggleBtn=$('#cartToggleBtn'),cartCloseBtn=$('#cartCloseBtn');
function setCartOpen(open){document.body.classList.toggle('cart-open',open);cartToggleBtn.setAttribute('aria-expanded',String(open));if(open)cartPanel.scrollTop=0}
cartToggleBtn.onclick=e=>{e.stopPropagation();setCartOpen(true)};
// A visible cart bar owns its entire touch area, even if a browser retargets a tap.
function tapWithinCartBar(e){
  if(window.innerWidth>1180||!cartToggleBtn.getClientRects().length)return false;
  const r=cartToggleBtn.getBoundingClientRect();
  return r.width>0&&r.height>0&&e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom;
}
document.addEventListener('click',e=>{
  if(window.innerWidth>1180||!(e.target instanceof Element)||!e.target.closest('#menuGrid .menu-card'))return;
  const isOpen=document.body.classList.contains('cart-open');
  const hitsBar=!isOpen&&tapWithinCartBar(e);
  if(!isOpen&&!hitsBar)return;
  e.preventDefault();e.stopImmediatePropagation();
  if(hitsBar)setCartOpen(true);
},true);
cartCloseBtn.onclick=()=>setCartOpen(false);
document.addEventListener('keydown',e=>{if(e.key==='Escape')setCartOpen(false)});
window.addEventListener('resize',()=>{if(window.innerWidth>1180)setCartOpen(false)});

// Batch check bills: mark ready after submission or explicit browser confirmation; no payment writes.
let batchOrders=[], batchBusy=false;
const batchInputs=()=>Array.from($('#batchList').querySelectorAll('input:checked'));
function batchCount(){const ids=new Set(batchInputs().map(x=>x.value));const chosen=batchOrders.filter(o=>ids.has(String(o.id)));$('#batchCount').textContent=`${chosen.length} ບິນ • ${money(chosen.reduce((a,o)=>a+Number(o.grand_total),0))}`;for(const id of ['batchDirect','batchBrowser'])$('#'+id).disabled=batchBusy||!chosen.length;}
function batchLock(b){batchBusy=b;for(const id of ['batchClose','batchAll','batchNone'])$('#'+id).disabled=b;$('#batchList').querySelectorAll('input').forEach(x=>x.disabled=b);batchCount();}
$('#batchOpen').onclick=async()=>{if(batchBusy)return;$('#batchModal').hidden=false;$('#batchList').replaceChildren();$('#batchStatus').textContent='Loading...';batchOrders=[];batchLock(true);try{await loadOpenOrders();batchOrders=orders.filter(o=>o.table_id&&o.table_number!=null).sort((a,b)=>Number(a.table_number)-Number(b.table_number));for(const o of batchOrders){const row=document.createElement('label');row.className='batch-row';const input=document.createElement('input');input.type='checkbox';input.value=o.id;input.onchange=batchCount;const name=document.createElement('span');name.textContent='ຕູບ '+o.table_number;const total=document.createElement('b');total.textContent=money(o.grand_total);row.append(input,name,total);$('#batchList').append(row)}$('#batchStatus').textContent=batchOrders.length?'':'ບໍ່ມີບິນທີ່ເປີດຢູ່';}catch(e){$('#batchStatus').textContent=e.message||String(e)}finally{batchLock(false)}};
$('#batchClose').onclick=()=>{if(!batchBusy)$('#batchModal').hidden=true};
$('#batchAll').onclick=()=>{$('#batchList').querySelectorAll('input').forEach(x=>x.checked=true);batchCount()};
$('#batchNone').onclick=()=>{$('#batchList').querySelectorAll('input').forEach(x=>x.checked=false);batchCount()};
function batchPaper(o,items){const paper=$('.receipt-paper').cloneNode(true);const put=(id,v)=>paper.querySelector('#'+id).textContent=v;put('rReceiptTitle','CHECK BILL / ບິນກວດສອບກ່ອນຄິດເງິນ');paper.querySelector('#rPendingNotice').hidden=false;for(const id of ['rPaymentRow','rReceivedRow','rChangeRow'])paper.querySelector('#'+id).hidden=true;put('rOrderNo',o.order_number);put('rDate',new Date().toLocaleString('en-GB',{calendar:'gregory',numberingSystem:'latn',timeZone:'Asia/Vientiane',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).replace(',',''));put('rTable',o.table_number);paper.querySelector('#rTable').parentElement.classList.remove('is-takeaway');renderReceiptItems(paper.querySelector('#rItems'),items);put('rSubtotal',money(o.subtotal));put('rDiscount',money(o.discount));put('rVatLabel',o.vat_rate!=null&&Number.isFinite(Number(o.vat_rate))?`VAT (${Number(o.vat_rate)}%)`:'VAT');put('rVat',money(o.vat_amount));put('rTotal',money(o.grand_total));setReceiptPaymentQr(paper,true,o.grand_total);return paper;}
async function batchSnapshot(o,logo){const a=await client.from('orders').select('*').eq('id',o.id).in('status',['open','ready_to_pay']).single();if(a.error)throw a.error;const b=await client.from('order_items').select('*').eq('order_id',o.id).order('created_at');if(b.error)throw b.error;if(!b.data?.length)throw new Error('Empty bill: '+o.table_number);const c=await client.from('orders').select('*').eq('id',o.id).in('status',['open','ready_to_pay']).single();if(c.error)throw c.error;if(JSON.stringify(a.data)!==JSON.stringify(c.data)||Number(c.data.grand_total)!==Number(o.grand_total))throw new Error('Bill changed: '+o.table_number+' — reopen selection');const gross=b.data.reduce((n,x)=>n+Number(x.unit_price)*Number(x.quantity),0);const net=Math.max(0,gross-Number(c.data.discount));const expected=c.data.vat_mode==='inclusive'?net:net*(1+Number(c.data.vat_rate)/100);if(!Number.isFinite(expected)||Math.abs(expected-Number(c.data.grand_total))>1)throw new Error('Bill total mismatch: '+o.table_number);const paper=batchPaper(c.data,b.data);await prepareReceiptPaymentQr(paper);return {order:c.data,html:receiptHtml(paper,logo)};}
async function batchMarkReady(snapshot){
 const o=snapshot.order;
 const {data,error}=await client.from('orders').update({status:'ready_to_pay'}).eq('id',o.id).eq('updated_at',o.updated_at).eq('status',o.status).select('*').maybeSingle();
 if(error)throw error;
 if(!data)throw new Error('Bill changed: '+o.table_number+' — check status before reprinting');
 if(currentOrder?.id===data.id){currentOrder={...currentOrder,status:data.status,updated_at:data.updated_at};updateOrderBadge();}
 const input=Array.from($('#batchList').querySelectorAll('input')).find(x=>x.value===String(o.id));if(input)input.checked=false;
}
async function batchPrint(direct){
 if(batchBusy)return;
 const ids=new Set(batchInputs().map(x=>x.value)), selected=batchOrders.filter(o=>ids.has(String(o.id)));if(!selected.length)return;
 let popup=null;if(!direct){popup=window.open('','_blank');if(!popup){$('#batchStatus').textContent='Allow pop-ups / ອະນຸຍາດ popup';return}popup.document.write('<p>Loading bills...</p>');popup.document.close()}
 batchLock(true);const sent=[],marked=[];let preview=false;
 try{
 if(direct){loadPrinterSettings();if(!printerSettings.printerName)throw new Error('Select printer in printer settings first');await connectQz()}
 const logo=await prepareReceiptLogo();const docs=[];for(const o of selected){$('#batchStatus').textContent='Loading: '+o.table_number;docs.push(await batchSnapshot(o,logo))}
 if(direct){const conf=qz.configs.create(printerSettings.printerName,{copies:1,rasterize:true,margins:0,colorType:'grayscale'});for(const d of docs){$('#batchStatus').textContent='Sending: '+d.order.table_number;await qz.print(conf,[{type:'pixel',format:'html',flavor:'plain',data:d.html}]);sent.push(d.order.table_number);if(printerSettings.autoCut)await qz.print(qz.configs.create(printerSettings.printerName),[{type:'raw',format:'command',flavor:'plain',data:'\x1D\x56\x00'}]);await batchMarkReady(d);marked.push(d.order.table_number)}$('#batchStatus').textContent='ລໍຖ້າຄິດເງິນ: '+marked.join(', ');}
 else{const parser=new DOMParser(),parsed=docs.map(d=>parser.parseFromString(d.html,'text/html')),style=RECEIPT_DOCUMENT_CSS+RECEIPT_STANDARD_CSS;popup.document.open();popup.document.write('<!doctype html><html><head><meta charset="utf-8"><style>'+style+'[hidden]{display:none!important}.receipt-paper{break-after:page;page-break-after:always}.receipt-paper:last-child{break-after:auto;page-break-after:auto}@media print{.batch-print-action{display:none!important}html,body{margin:0!important;padding:0!important;height:auto!important;overflow:visible!important}}</style></head><body><button class="batch-print-action" id="printAll">Print all</button><button class="batch-print-action" id="confirmPrinted">ຢືນຢັນພິມແລ້ວ</button>'+parsed.map(d=>d.body.innerHTML).join('')+'</body></html>');popup.document.close();preview=true;
 const print=popup.document.getElementById('printAll'),done=popup.document.getElementById('confirmPrinted');done.disabled=true;print.onclick=async()=>{
   if(print.disabled)return;
   print.disabled=true;
   try{
     await waitReceiptAssets(popup.document,popup.document.body);
     if(popup.closed)return;
     installBrowserRollPages(popup.document,Array.from(popup.document.querySelectorAll('.receipt-paper')),true);
     popup.print();
     done.disabled=false;
   }catch(e){if(!popup.closed)popup.alert(e.message||String(e))}
   finally{if(!popup.closed)print.disabled=false;}
 };done.onclick=async()=>{if(batchBusy||!popup.confirm('Confirm ALL selected bills were printed successfully?'))return;batchLock(true);done.disabled=true;try{for(const d of docs){await batchMarkReady(d);marked.push(d.order.table_number)}$('#batchStatus').textContent='ລໍຖ້າຄິດເງິນ: '+marked.join(', ');popup.close()}catch(e){$('#batchStatus').textContent='Updated: '+marked.join(', ')+' • '+(e.message||String(e));popup.close()}finally{try{await loadOpenOrders()}catch(e){console.warn(e)}batchLock(false)}};$('#batchStatus').textContent='Print all → ຢືນຢັນພິມແລ້ວ';}
 }catch(e){if(popup)popup.close();$('#batchStatus').textContent='Sent: '+sent.join(', ')+' • Updated: '+marked.join(', ')+' • '+(e.message||String(e))+' • Check printer before retrying';}finally{try{await loadOpenOrders()}catch(e){console.warn(e)}batchLock(false)}
}
$('#batchDirect').onclick=()=>batchPrint(true);$('#batchBrowser').onclick=()=>batchPrint(false);

// V9.1 Move Table — move the saved order, never copy/recreate its items.
let moveOrders=[],moveBusy=false;
const moveSource=$('#moveSource'),moveTarget=$('#moveTarget'),moveStatus=$('#moveStatus');
function moveOptions(select,rows,label,caption){
 select.replaceChildren(new Option(label,''));
 for(const r of rows)select.add(new Option(caption(r),r.id));
}
function moveControls(busy){
 moveBusy=busy;
 for(const id of ['moveClose','moveSource','moveTarget'])$('#'+id).disabled=busy;
 $('#moveConfirm').disabled=busy||!moveSource.value||!moveTarget.value;
}
function moveSummary(){
 const o=moveOrders.find(x=>x.id===moveSource.value);
 $('#moveSummary').textContent=o?`${o.order_number} • ${money(o.grand_total)}${o.status==='ready_to_pay'?' • ຕ້ອງພິມບິນກວດສອບໃໝ່':''}`:'';
 moveControls(moveBusy);
}
function moveLoadOptions(){
 moveOrders=orders.filter(o=>o.table_id&&tables.some(t=>t.id===o.table_id)).sort((a,b)=>a.table_number-b.table_number);
 const available=tables.filter(t=>!orders.some(o=>o.table_id===t.id)&&!remoteLocks.some(l=>l.table_id===t.id));
 moveOptions(moveSource,moveOrders,'ເລືອກຕູບເດີມ',o=>`ຕູບ ${o.table_number} • ${money(o.grand_total)}`);
 moveOptions(moveTarget,available,'ເລືອກຕູບໃໝ່',t=>`ຕູບ ${t.table_number}`);
 if(currentOrder?.id&&moveOrders.some(o=>o.id===currentOrder.id))moveSource.value=currentOrder.id;
 moveStatus.textContent=!moveOrders.length?'ບໍ່ມີບິນເປີດ':!available.length?'ບໍ່ມີຕູບວ່າງ':'';
 moveSummary();
}
$('#moveOpen').onclick=async()=>{
 if(moveBusy||orderSaving||tableSwitching||batchBusy)return;
 $('#moveModal').hidden=false;moveControls(true);moveStatus.textContent='ກຳລັງໂຫຼດ...';
 moveSource.replaceChildren();moveTarget.replaceChildren();$('#moveSummary').textContent='';
 try{await Promise.all([loadTables(),loadOpenOrders(),refreshLocks()]);moveLoadOptions()}
 catch(e){moveStatus.textContent=e.message||String(e)}finally{moveControls(false)}
};
$('#moveClose').onclick=()=>{if(!moveBusy)$('#moveModal').hidden=true};
moveSource.onchange=moveTarget.onchange=moveSummary;
// Refuse to discard local unsaved changes to the bill being moved.
function moveItemKey(x){return JSON.stringify([x.menu_item_id||null,x.item_name,Number(x.unit_price),Number(x.quantity),x.variant||'',x.note||''])}
async function checkMoveDraft(o,dest){
 if(cart.length&&$('#tableSelect').value===dest.id)throw new Error('ຕູບໃໝ່ມີລາຍການທີ່ຍັງບໍ່ບັນທຶກ');
 if(currentOrder?.id!==o.id){if(cart.length&&$('#tableSelect').value===o.table_id)throw new Error('ກະລຸນາບັນທຶກລາຍການກ່ອນຍ້າຍ');return;}
 const {data,error}=await client.from('order_items').select('*').eq('order_id',o.id);if(error)throw error;
 if(JSON.stringify(cart.map(moveItemKey).sort())!==JSON.stringify((data||[]).map(moveItemKey).sort())||$('#orderNote').value.trim()!==(o.note||'').trim()||Number($('#discount').value||0)!==Number(o.discount)||Number($('#vatRate').value)!==Number(o.vat_rate))throw new Error('ກະລຸນາບັນທຶກບິນກ່ອນຍ້າຍຕູບ / Save bill before moving');
}
$('#moveConfirm').onclick=async()=>{
 if(moveBusy||orderSaving||tableSwitching||batchBusy)return;
 const o=moveOrders.find(x=>x.id===moveSource.value),dest=tables.find(t=>t.id===moveTarget.value);
 if(!o||!dest)return;
 if(!confirm(`ຍ້າຍບິນ ${o.order_number}\nຕູບ ${o.table_number} → ຕູບ ${dest.table_number}\n${money(o.grand_total)}?`))return;
 moveControls(true);orderSaving=true;moveStatus.textContent='ກຳລັງຍ້າຍຕູບ...';
 let moved=false;
 try{
   await checkMoveDraft(o,dest);
   const {data,error}=await client.rpc('v91_move_table',{p_order_id:o.id,p_source_table_id:o.table_id,p_target_table_id:dest.id,p_expected_updated_at:o.updated_at,p_device_id:DEVICE_ID});
   if(error)throw error;
   moved=true;
   if(currentOrder?.id===o.id)resetOrder(false);
   else if(lockedTableId===o.table_id)await releaseTableLock();
   $('#moveSummary').textContent='';moveSource.replaceChildren();moveTarget.replaceChildren();
   moveStatus.textContent=`ຍ້າຍສຳເລັດ: ຕູບ ${o.table_number} → ຕູບ ${data.table_number} • ${money(data.grand_total)}`;
   await loadOpenOrders();await refreshLocks();
 }catch(e){moveStatus.textContent=(moved?'ຍ້າຍສຳເລັດ; Refresh ຕູບ: ':'')+(e.message||String(e));}
 finally{orderSaving=false;moveControls(false)}
};
