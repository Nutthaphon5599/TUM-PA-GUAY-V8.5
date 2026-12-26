
const cfg=window.TPG_CONFIG;
const $=s=>document.querySelector(s);
let client=null, categories=[], menuItems=[], bookings=[], selectedFile=null;
let calendarDate=new Date(), selectedDate=null;
let categoryLoading=false, categoryBusy=false, categoriesLoaded=false, menuSaving=false;

function configured(){return cfg.SUPABASE_URL.startsWith("https://")&&!cfg.SUPABASE_ANON_KEY.includes("PASTE_")}
function placeholder(label="Menu"){return "data:image/svg+xml;charset=UTF-8,"+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800"><rect width="100%" height="100%" fill="#173e2a"/><text x="50%" y="49%" text-anchor="middle" fill="white" font-family="Arial" font-size="34" font-weight="700">${String(label).replace(/[<>&"]/g,"")}</text><text x="50%" y="57%" text-anchor="middle" fill="#d8ad56" font-family="Arial" font-size="18">Image coming soon</text></svg>`)}

if(configured()){client=window.TPG_STABILITY.createClient(cfg.SUPABASE_URL,cfg.SUPABASE_ANON_KEY);$("#connectionInfo").textContent="ເຊື່ອມຕໍ່ Supabase configuration ແລ້ວ"}
else{$("#loginStatus").textContent="ກະລຸນາໃສ່ Publishable Key ໃນ config.js";$("#connectionInfo").textContent="ຍັງບໍ່ໄດ້ໃສ່ Publishable Key"}

async function checkSession(){if(!client)return;const session=await window.TPG_STABILITY.ensureSession();if(session)showDashboard(session.user)}
$("#loginButton").onclick=async()=>{if(!client)return;$("#loginStatus").textContent="ກຳລັງເຂົ້າລະບົບ...";const {data,error}=await client.auth.signInWithPassword({email:$("#loginEmail").value.trim(),password:$("#loginPassword").value});if(error)$("#loginStatus").textContent=error.message;else showDashboard(data.user)}
async function showDashboard(user){$("#loginPanel").hidden=true;$("#dashboard").hidden=false;$("#logoutButton").hidden=false;$("#adminUser").textContent=user.email||"Admin";await Promise.all([loadCategories(),loadMenus(),loadBookings(),loadRestaurantSettings()])}
$("#logoutButton").onclick=async()=>{await client.auth.signOut();location.reload()}

document.querySelectorAll("[data-tab]").forEach(b=>b.onclick=()=>{document.querySelectorAll("[data-tab]").forEach(x=>x.classList.toggle("active",x===b));document.querySelectorAll(".tab-panel").forEach(p=>p.classList.toggle("active",p.id===`panel-${b.dataset.tab}`));if(b.dataset.tab==="calendar")renderCalendar()})

// Categories are stored in the existing Supabase categories table. The existing
// categories/menu_items FK (ON DELETE RESTRICT) prevents accidental menu loss.
function categoryMessage(message="",error=false,selector="#categoryStatus"){
 const node=$(selector);node.textContent=message;node.dataset.error=String(error);
}
function updateCategoryControls(){
 const locked=categoryLoading||categoryBusy||menuSaving||!categoriesLoaded;
 $("#categoryAddBtn").disabled=locked;
 $("#categoryDeleteBtn").disabled=locked||!$("#itemCategory").value;
 $("#itemCategory").disabled=categoryLoading||categoryBusy||menuSaving;
 $("#saveMenuBtn").disabled=locked||!$("#itemCategory").value;
 $("#saveCategoryBtn").disabled=categoryBusy;
 $("#cancelCategoryBtn").disabled=categoryBusy;
}
function renderCategoryOptions(preferredId){
 const menuSelect=$("#itemCategory"),filter=$("#adminCategory");
 const oldMenu=preferredId===undefined?menuSelect.value:preferredId,oldFilter=filter.value;
 menuSelect.replaceChildren(new Option("ເລືອກໝວດ",""),...categories.map(c=>new Option(c.name_lo,c.id)));
 filter.replaceChildren(new Option("ທຸກໝວດ","all"),...categories.map(c=>new Option(c.name_lo,c.id)));
 menuSelect.value=preferredId===""?"":categories.some(c=>c.id===oldMenu)?oldMenu:(categories[0]?.id||"");
 filter.value=categories.some(c=>c.id===oldFilter)?oldFilter:"all";
 updateCategoryControls();renderMenus();
}
async function loadCategories(){
 if(categoryLoading||categoryBusy||menuSaving)return;
 categoryLoading=true;updateCategoryControls();
 try{
   const {data,error}=await client.from("categories").select("*").order("sort_order").order("id");
   if(error)throw error;
   categories=data||[];categoriesLoaded=true;renderCategoryOptions();categoryMessage();
 }catch(error){categoryMessage("ໂຫຼດໝວດບໍ່ສຳເລັດ: "+(error.message||String(error)),true)}
 finally{categoryLoading=false;updateCategoryControls()}
}
function normalizedCategoryName(name){return String(name||"").trim().normalize("NFC").toLowerCase()}
function categoryPayload(){
 const lo=$("#categoryNameLo").value.trim().normalize("NFC");
 const th=$("#categoryNameTh").value.trim().normalize("NFC");
 const en=$("#categoryNameEn").value.trim().normalize("NFC");
 if(!lo)throw new Error("ກະລຸນາໃສ່ຊື່ໝວດພາສາລາວ");
 if([lo,th,en].some(v=>v.length>80))throw new Error("ຊື່ໝວດຕ້ອງບໍ່ເກີນ 80 ຕົວອັກສອນ");
 if(categories.some(c=>normalizedCategoryName(c.name_lo)===normalizedCategoryName(lo)))throw new Error("ມີໝວດນີ້ແລ້ວ");
 const maxOrder=categories.reduce((n,c)=>Math.max(n,Number(c.sort_order)||0),0);
 return {slug:"custom-"+encodeURIComponent(normalizedCategoryName(lo)),name_lo:lo,name_th:th||null,name_en:en||null,sort_order:Math.min(2147483647,maxOrder+1),active:true};
}
$("#itemCategory").onchange=()=>{categoryMessage();updateCategoryControls()};
$("#categoryAddBtn").onclick=()=>{
 if(categoryBusy||categoryLoading||menuSaving||!categoriesLoaded)return;
 $("#categoryForm").reset();categoryMessage("",false,"#categoryDialogStatus");
 $("#categoryDialog").showModal();$("#categoryNameLo").focus();
};
$("#cancelCategoryBtn").onclick=()=>{if(!categoryBusy)$("#categoryDialog").close()};
$("#categoryDialog").addEventListener("cancel",e=>{if(categoryBusy)e.preventDefault()});
$("#categoryForm").onsubmit=async e=>{
 e.preventDefault();
 if(categoryBusy||categoryLoading||menuSaving||!categoriesLoaded)return;
 let payload;
 try{payload=categoryPayload()}catch(error){categoryMessage(error.message,true,"#categoryDialogStatus");return}
 categoryBusy=true;updateCategoryControls();categoryMessage("ກຳລັງບັນທຶກ...",false,"#categoryDialogStatus");
 try{
   const {data,error}=await client.from("categories").insert(payload).select("*").single();
   if(error)throw error;
   if(!data?.id)throw new Error("ບໍ່ພົບຂໍ້ມູນໝວດທີ່ບັນທຶກ");
   categories=[...categories.filter(c=>c.id!==data.id),data];
   renderCategoryOptions(data.id);
   $("#categoryDialog").close();
   categoryMessage("ເພີ່ມໝວດສຳເລັດ: "+data.name_lo);
 }catch(error){categoryMessage(error.code==="23505"?"ມີໝວດນີ້ແລ້ວ":(error.message||String(error)),true,"#categoryDialogStatus")}
 finally{categoryBusy=false;updateCategoryControls()}
};
$("#categoryDeleteBtn").onclick=async()=>{
 if(categoryBusy||categoryLoading||menuSaving||!categoriesLoaded)return;
 const category=categories.find(c=>c.id===$("#itemCategory").value);
 if(!category)return;
 categoryBusy=true;updateCategoryControls();categoryMessage("ກຳລັງກວດສອບເມນູ...");
 try{
   // Count every menu, including unavailable items, on the server (not the cached UI list).
   const {count,error:countError}=await client.from("menu_items").select("id",{count:"exact",head:true}).eq("category_id",category.id);
   if(countError)throw countError;
   if(!Number.isInteger(count)||count<0)throw new Error("ກວດສອບຈຳນວນເມນູບໍ່ສຳເລັດ");
   if(count>0){categoryMessage("ລຶບບໍ່ໄດ້: ຍັງມີ "+count+" ເມນູ. ກະລຸນາຍ້າຍເມນູໄປໝວດອື່ນກ່ອນ.",true);return}
   if(!confirm("ຢືນຢັນລຶບໝວດ: "+category.name_lo+" ?")){categoryMessage();return}
   const {data,error}=await client.from("categories").delete().eq("id",category.id).select("id").maybeSingle();
   if(error)throw error;
   if(data?.id!==category.id)throw new Error("ລຶບໝວດບໍ່ສຳເລັດ — ກວດສອບສິດ Admin ຫຼື Refresh");
   categories=categories.filter(c=>c.id!==category.id);
   renderCategoryOptions("");
   categoryMessage("ລຶບໝວດສຳເລັດ: "+category.name_lo);
 }catch(error){categoryMessage(error.code==="23503"?"ລຶບບໍ່ໄດ້: ຍັງມີເມນູໃນໝວດນີ້. ຍ້າຍເມນູກ່ອນ.":(error.message||String(error)),true)}
 finally{categoryBusy=false;updateCategoryControls()}
};
async function loadMenus(){const {data,error}=await client.from("menu_items").select("*,categories(name_lo)").order("sort_order");if(error)return alert(error.message);menuItems=data||[];renderMenus();updateStats()}
function filteredMenus(){const q=$("#adminSearch").value.trim().toLowerCase(),cat=$("#adminCategory").value,state=$("#adminAvailability").value;return menuItems.filter(i=>{const matchCat=cat==="all"||i.category_id===cat;const matchText=`${i.name_lo||""} ${i.name_th||""} ${i.name_en||""}`.toLowerCase().includes(q);const matchState=state==="all"||(state==="available"&&i.available)||(state==="unavailable"&&!i.available)||(state==="featured"&&i.featured);return matchCat&&matchText&&matchState})}
function renderMenus(){$("#adminMenuGrid").innerHTML="";filteredMenus().forEach(item=>{const card=document.createElement("article");card.className="admin-card";card.innerHTML=`<img alt="${item.name_lo}"><div class="admin-card-body"><h3>${item.name_lo}</h3><p></p><span class="availability ${item.available?"":"unavailable"}">${item.available?"ພ້ອມຂາຍ":"ປິດຂາຍ"}</span> ${item.featured?'<span class="availability featured">ແນະນຳ</span>':""}<div class="admin-card-actions"><button class="edit">Edit</button><button class="delete">Delete</button></div></div>`;card.querySelector("p").textContent=`${item.categories?.name_lo||""} • ${Number(item.price).toLocaleString()} ກີບ`;const img=card.querySelector("img");img.onerror=()=>{img.onerror=null;img.src=placeholder(item.name_lo)};img.src=item.image_url||placeholder(item.name_lo);card.querySelector(".edit").onclick=()=>startEdit(item);card.querySelector(".delete").onclick=()=>removeItem(item);$("#adminMenuGrid").appendChild(card)})}
function startEdit(i){$("#editId").value=i.id;$("#formTitle").textContent="ແກ້ໄຂເມນູ";$("#itemNameLo").value=i.name_lo||"";$("#itemNameTh").value=i.name_th||"";$("#itemNameEn").value=i.name_en||"";$("#itemCategory").value=i.category_id;updateCategoryControls();$("#itemPrice").value=i.price;$("#itemOrder").value=i.sort_order||999;$("#itemVariants").value=(i.variants||[]).join(" / ");$("#itemAvailable").checked=i.available;$("#itemFeatured").checked=i.featured;selectedFile=null;$("#imagePreview").hidden=!i.image_url;if(i.image_url)$("#imagePreview").src=i.image_url;window.scrollTo({top:0,behavior:"smooth"})}
function resetForm(){$("#menuForm").reset();$("#itemCategory").value=categories[0]?.id||"";updateCategoryControls();$("#editId").value="";$("#formTitle").textContent="ເພີ່ມເມນູໃໝ່";$("#itemPrice").value=1000;$("#itemOrder").value=999;$("#itemAvailable").checked=true;selectedFile=null;$("#imagePreview").hidden=true}
$("#cancelEdit").onclick=resetForm;

const dz=$("#dropZone"),fileInput=$("#itemImage");
dz.onclick=()=>fileInput.click();
["dragenter","dragover"].forEach(ev=>dz.addEventListener(ev,e=>{e.preventDefault();dz.classList.add("dragover")}));
["dragleave","drop"].forEach(ev=>dz.addEventListener(ev,e=>{e.preventDefault();dz.classList.remove("dragover")}));
dz.addEventListener("drop",e=>handleFile(e.dataTransfer.files[0]));
fileInput.onchange=e=>handleFile(e.target.files[0]);
function handleFile(file){if(!file)return;if(file.size>5*1024*1024)return alert("ໄຟລ໌ຕ້ອງບໍ່ເກີນ 5 MB");if(!["image/jpeg","image/png","image/webp"].includes(file.type))return alert("ຮອງຮັບ JPG, PNG ແລະ WEBP");selectedFile=file;$("#imagePreview").src=URL.createObjectURL(file);$("#imagePreview").hidden=false}
// Shrink new menu photos before uploading; preserve aspect ratio and alpha.
async function optimizeMenuImage(file){
  if(file.size<=180*1024)return file;
  let objectUrl;
  try{
    objectUrl=URL.createObjectURL(file);
    const img=await new Promise((resolve,reject)=>{
      const image=new Image();image.onload=()=>resolve(image);image.onerror=reject;image.src=objectUrl;
    });
    const width=img.naturalWidth,height=img.naturalHeight;
    if(!width||!height)return file;
    const scale=Math.min(1,1200/Math.max(width,height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
    const context=canvas.getContext('2d');if(!context)return file;
    context.drawImage(img,0,0,canvas.width,canvas.height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/webp',0.84));
    // Older browsers may not support encoding WebP. Never upload a larger replacement.
    if(!blob||blob.type!=='image/webp'||blob.size>=file.size)return file;
    return blob;
  }catch(_){return file}
  finally{if(objectUrl)URL.revokeObjectURL(objectUrl)}
}
async function uploadImage(file,itemId){
  if(!file)return null;
  const asset=await optimizeMenuImage(file);
  const ext=({'image/webp':'webp','image/jpeg':'jpg','image/png':'png'})[asset.type]||(file.name.split('.').pop()||'jpg').toLowerCase();
  // Each change gets a fresh URL; existing cached photos cannot mask the new image.
  const path=`menus/${itemId}-${Date.now()}.${ext}`;
  const {error}=await client.storage.from(cfg.STORAGE_BUCKET).upload(path,asset,{cacheControl:'604800',upsert:false,contentType:asset.type});
  if(error)throw error;
  return {url:client.storage.from(cfg.STORAGE_BUCKET).getPublicUrl(path).data.publicUrl,path};
}

$("#menuForm").onsubmit=async e=>{e.preventDefault();if(menuSaving||categoryBusy||categoryLoading||!categoriesLoaded)return;if(!categories.some(c=>c.id===$("#itemCategory").value))return alert("ກະລຸນາເລືອກໝວດ");const editId=$("#editId").value,id=editId||crypto.randomUUID();const payload={name_lo:$("#itemNameLo").value.trim(),name_th:$("#itemNameTh").value.trim()||null,name_en:$("#itemNameEn").value.trim()||null,category_id:$("#itemCategory").value,price:Number($("#itemPrice").value),sort_order:Number($("#itemOrder").value),variants:$("#itemVariants").value.split("/").map(x=>x.trim()).filter(Boolean),available:$("#itemAvailable").checked,featured:$("#itemFeatured").checked};menuSaving=true;updateCategoryControls();try{const image=await uploadImage(selectedFile,id);if(image){payload.image_url=image.url;payload.image_path=image.path}const query=editId?client.from("menu_items").update(payload).eq("id",editId):client.from("menu_items").insert({...payload,id});const {error}=await query;if(error)throw error;resetForm();await loadMenus();alert("ບັນທຶກສຳເລັດ")}catch(err){alert(err.message)}finally{menuSaving=false;updateCategoryControls()}}
async function removeItem(item){if(!confirm(`ລຶບ ${item.name_lo}?`))return;const {error}=await client.from("menu_items").delete().eq("id",item.id);if(error)alert(error.message);else loadMenus()}
$("#adminSearch").oninput=renderMenus;$("#adminCategory").onchange=renderMenus;$("#adminAvailability").onchange=renderMenus;$("#refreshMenus").onclick=async()=>{await Promise.all([loadCategories(),loadMenus()])};

async function loadBookings(){const {data,error}=await client.from("reservations").select("*").order("booking_date").order("booking_time");if(error)return console.error(error);bookings=data||[];renderBookings();renderCalendar();updateStats()}
function renderBookings(){const q=$("#bookingSearch").value.trim().toLowerCase();$("#bookingRows").innerHTML="";bookings.filter(b=>`${b.customer_name} ${b.phone}`.toLowerCase().includes(q)).forEach(b=>{const tr=document.createElement("tr");tr.innerHTML=`<td>${b.booking_date}</td><td>${b.booking_time}</td><td>${b.customer_name}</td><td>${b.phone}</td><td>${b.guest_count}</td><td>${b.note||""}</td><td><select><option ${b.status==="new"?"selected":""}>new</option><option ${b.status==="confirmed"?"selected":""}>confirmed</option><option ${b.status==="cancelled"?"selected":""}>cancelled</option><option ${b.status==="completed"?"selected":""}>completed</option><option ${b.status==="no_show"?"selected":""}>no_show</option></select></td>`;tr.querySelector("select").onchange=async e=>{await client.from("reservations").update({status:e.target.value}).eq("id",b.id);loadBookings()};$("#bookingRows").appendChild(tr)})}
$("#bookingSearch").oninput=renderBookings;$("#refreshBookings").onclick=loadBookings;

function dateKey(d){return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`}
function renderCalendar(){const year=calendarDate.getFullYear(),month=calendarDate.getMonth();$("#calendarTitle").textContent=new Intl.DateTimeFormat("lo-LA",{month:"long",year:"numeric"}).format(calendarDate);const first=new Date(year,month,1),start=new Date(year,month,1-first.getDay());$("#calendarGrid").innerHTML="";for(let i=0;i<42;i++){const d=new Date(start);d.setDate(start.getDate()+i);const key=dateKey(d),dayBookings=bookings.filter(b=>b.booking_date===key);const cell=document.createElement("div");cell.className=`calendar-day ${d.getMonth()!==month?"muted":""} ${selectedDate===key?"selected":""}`;cell.innerHTML=`<strong>${d.getDate()}</strong>${dayBookings.length?`<span class="booking-dot">${dayBookings.length} ການຈອງ</span>`:""}`;cell.onclick=()=>{selectedDate=key;renderCalendar();renderDayBookings(key)};$("#calendarGrid").appendChild(cell)}}
function renderDayBookings(key){const list=bookings.filter(b=>b.booking_date===key);$("#dayBookings").innerHTML=`<h3>ການຈອງวันที่ ${key}</h3>`+(list.length?list.map(b=>`<div class="day-booking"><strong>${b.booking_time} • ${b.customer_name}</strong><div>${b.guest_count} ຄົນ • ${b.phone} • ${b.status}</div><small>${b.note||""}</small></div>`).join(""):"<p>ยังไม่มีການຈອງ</p>")}
$("#prevMonth").onclick=()=>{calendarDate.setMonth(calendarDate.getMonth()-1);renderCalendar()};$("#nextMonth").onclick=()=>{calendarDate.setMonth(calendarDate.getMonth()+1);renderCalendar()};

async function loadRestaurantSettings(){
  try{
    const {data,error}=await client.from("restaurant_settings").select("vat_mode,vat_rate").eq("id",1).maybeSingle();
    if(error)throw error;
    const row=data||{vat_mode:"inclusive",vat_rate:10};
    $("#vatModeSetting").value=row.vat_mode||"inclusive";
    $("#vatRateSetting").value=Number(row.vat_rate??10);
    $("#settingsStatus").textContent="ໂຫຼດການຕັ້ງຄ່າແລ້ວ";
  }catch(err){
    $("#settingsStatus").textContent="ກະລຸນາ Run ໄຟລ໌ V8.2-UPGRADE.sql ກ່ອນ: "+err.message;
  }
}

$("#saveRestaurantSettings").onclick=async()=>{
  const payload={id:1,vat_mode:$("#vatModeSetting").value,vat_rate:Math.max(0,Number($("#vatRateSetting").value||0)),updated_at:new Date().toISOString()};
  $("#settingsStatus").textContent="ກຳລັງບັນທຶກ...";
  const {error}=await client.from("restaurant_settings").upsert(payload,{onConflict:"id"});
  $("#settingsStatus").textContent=error?error.message:"ບັນທຶກສຳເລັດ — POS ทุกเครื่องจะใช้ค่าใหม่นี้";
};

function updateStats(){$("#statMenu").textContent=menuItems.length;$("#statAvailable").textContent=menuItems.filter(i=>i.available).length;$("#statFeatured").textContent=menuItems.filter(i=>i.featured).length;$("#statBookings").textContent=bookings.length}
updateCategoryControls();
checkSession();
