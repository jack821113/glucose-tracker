// v15: batch review reuses the original browser-side meter OCR, not a cloud image service.
const BATCH_LIMIT=20, BATCH_BYTES=100*1024*1024, SHARE_TTL=15*60*1000;
const PERIODS=['空腹','餐前','餐後','睡前','其他'];
let batchRows=[],batchRunning=false,batchSaving=false,batchGeneration=0,pendingShared=[],sharedNotice='',batchOwner=null;
const rootURL=new URL('./',location.href);
const shareCacheName='glucose-share-inbox:'+rootURL.href;
const periodPrefix=/^\[時段：(空腹|餐前|餐後|睡前|其他)\](?:\n|$)/;
function isFastingRecord(r){const m=(r.notes||'').match(periodPrefix);return !m||m[1]==='空腹'||m[1]==='餐前'}
function batchNote(row){return '[時段：'+row.period+']'+(row.notes.trim()?'\n'+row.notes.trim():'')}
function selectedBatch(){return batchRows.filter(r=>r.selected)}
function batchValid(r){const n=Number(r.glucose);return Number.isInteger(n)&&n>=20&&n<=800&&!!r.date&&!!r.time&&Number.isFinite(new Date(r.date+'T'+r.time).getTime())&&PERIODS.includes(r.period)&&r.confirmed}
function batchControls(){
 const selected=selectedBatch();
 $('batchCount').textContent=batchRows.length+' 張照片 · 已勾選 '+selected.length+' 張 · 已核對 '+selected.filter(batchValid).length+' 張';
 $('batchSave').disabled=batchRunning||batchSaving||!selected.length||!selected.every(batchValid);
 $('batchApply').disabled=batchRunning||batchSaving;
 $('batchAll').disabled=batchRunning||batchSaving;$('batchNone').disabled=batchRunning||batchSaving;
 $('batchClose').disabled=batchSaving;
 $('batchCards').querySelectorAll('input,select,textarea,button').forEach(el=>el.disabled=batchRunning||batchSaving);
}
function closeBatchZoom(){const d=$('batchZoom');if(d.open)d.close();$('batchZoomImage').removeAttribute('src')}
$('batchZoomClose').onclick=closeBatchZoom;
$('batchZoom').addEventListener('close',()=>$('batchZoomImage').removeAttribute('src'));
function clearBatch({silent=false}={}){
 batchGeneration++;batchRunning=false;batchRows.forEach(r=>{URL.revokeObjectURL(r.url);r.file=null});batchRows=[];batchOwner=null;closeBatchZoom();
 $('batchCards').replaceChildren();$('batchPanel').classList.add('hidden');$('app').classList.remove('batch-mode');$('batchPhoto').value='';$('batchStatus').textContent='';
 if(!silent)$('recordPanel').scrollIntoView({block:'start'});
}
function selectOptions(select,placeholder){
 const empty=new Option(placeholder,'');select.add(empty);for(const p of PERIODS)select.add(new Option(p,p));
}
selectOptions($('batchPeriod'),'選擇測量時段');
function renderBatch(){
 const holder=$('batchCards');holder.replaceChildren();
 for(const [i,r] of batchRows.entries()){
  const card=document.createElement('article');card.className='batchCard';
  card.innerHTML='<div class="batchHead"><label class="batchCheck"><input type="checkbox" data-field="selected"> 照片 '+(i+1)+'</label><span class="batchTag"></span></div><details class="batchPreview"><summary>查看／放大原始照片</summary><button type="button" class="secondary batchZoomBtn">放大照片</button><img loading="lazy" alt="待辨識照片 '+(i+1)+'"></details><div class="batchFields"><div><label>血糖值（mg/dL）</label><input type="number" min="20" max="800" step="1" data-field="glucose" placeholder="請輸入"></div><div><label>測量時段</label><select data-field="period"></select></div><div><label>測量日期</label><input type="date" data-field="date"><div class="muted batchHint"></div></div><div><label>測量時間（24 小時制）</label><input type="time" data-field="time"></div></div><label>備註（選填）</label><textarea data-field="notes" rows="2"></textarea><label class="batchCheck batchVerify"><input type="checkbox" data-field="confirmed"> 已對照照片確認 mg/dL、日期（含年份）、時間及血糖值</label><p class="muted batchOCR"></p>';
  card.querySelector('img').src=r.url;card.querySelector('details').open=true;card.querySelector('.batchZoomBtn').onclick=()=>{$('batchZoomImage').src=r.url;$('batchZoom').showModal()};
  selectOptions(card.querySelector('select'),'請選擇');
  card.querySelector('.batchTag').textContent=r.status;
  card.querySelector('.batchHint').textContent=r.monthDay?'辨識月日：'+r.monthDay+'；年份未辨識，請選擇完整日期。':'日期未辨識時留空。';
  card.querySelector('.batchOCR').textContent=r.error||'原始照片只供本次核對，不會上傳。';
  for(const el of card.querySelectorAll('[data-field]')){
   const field=el.dataset.field;
   if(el.type==='checkbox')el.checked=r[field];else el.value=r[field]||'';
   el.addEventListener(el.type==='checkbox'||el.tagName==='SELECT'?'change':'input',()=>{
    r[field]=el.type==='checkbox'?el.checked:el.value;
    if(!['confirmed','selected','notes','period'].includes(field)){r.confirmed=false;card.querySelector('[data-field="confirmed"]').checked=false;}
    if(field==='period'){r.confirmed=false;card.querySelector('[data-field="confirmed"]').checked=false;}
    batchControls();
   });
  }
  holder.append(card);
 }
 batchControls();
}
async function decodeBatch(row,token){
 let c;
 try{
  const im=new Image();im.src=row.url;await im.decode();if(token!==batchGeneration)return;
  c=document.createElement('canvas');const scale=Math.min(1,2000/Math.max(im.naturalWidth,im.naturalHeight));
  c.width=Math.max(1,Math.round(im.naturalWidth*scale));c.height=Math.max(1,Math.round(im.naturalHeight*scale));
  c.getContext('2d').drawImage(im,0,0,c.width,c.height);
  const box=c.width/c.height>.85?[.15,.15,.7,.7]:preset;
  const results={};
  for(const k of ['glucose','date','time']){
   await new Promise(resolve=>setTimeout(resolve,25));if(token!==batchGeneration)return;
   const [x,y,w,h]=box,[a,b,d,e]=relativeRegions[k];
   const region=prepared(c,[x+a*w,y+b*h,d*w,e*h]);
   const best=segmentRead(region,k).find(v=>v.score>=.70);results[k]=best?.value||'';
   region.width=region.height=0;
  }
  row.glucose=results.glucose;row.monthDay=results.date?results.date.slice(0,2)+'-'+results.date.slice(2):'';
  // The meter's existing OCR recognizes month/day only, never invent the year.
  row.date='';row.time=results.time?formatted('time',results.time):'';
  row.status=results.glucose&&results.date&&results.time?'待核對／補年份':'需手動補充';
 }catch(e){row.status='辨識失敗';row.error='無法自動辨識此照片，請手動輸入資料。'}
 finally{if(c)c.width=c.height=0}
}
async function startBatch(files,source){
 if(!currentUser||saving||busy||batchRunning||batchSaving)return false;
 const images=Array.from(files).filter(isImageFile);
 if(!images.length){setStatus('saveStatus','沒有收到有效圖片。','err');return false}
 if(images.length>BATCH_LIMIT||images.reduce((n,f)=>n+f.size,0)>BATCH_BYTES){setStatus('saveStatus','每次最多 20 張、合計 100 MB，請分批匯入。','err');return false}
 if(batchRows.length&&!confirm('開啟新的批次會清除尚未儲存的匯入，是否繼續？'))return false;
 clearBatch({silent:true});batchOwner=currentUser.id;
 batchRows=images.map(file=>({file,url:URL.createObjectURL(file),selected:true,confirmed:false,glucose:'',date:'',time:'',monthDay:'',period:'',notes:'',status:'等待辨識',error:''}));
 $('batchPanel').classList.remove('hidden');$('app').classList.add('batch-mode');$('batchSource').textContent=source==='share'?'由 Android 分享匯入':'由裝置選取匯入';
 batchRunning=true;const token=++batchGeneration;renderBatch();$('batchPanel').scrollIntoView({block:'start'});
 for(let i=0;i<batchRows.length;i++){
  if(token!==batchGeneration)return false;
  $('batchStatus').textContent='正在辨識 '+(i+1)+' / '+batchRows.length+' 張…';
  batchRows[i].status='辨識中';renderBatch();
  await decodeBatch(batchRows[i],token);
 }
 if(token!==batchGeneration)return false;
 batchRunning=false;renderBatch();setStatus('batchStatus','辨識完成。請逐張檢視原始照片、補齊日期年份及測量時段，再勾選確認。','ok');
 return true;
}
$('batchPhoto').addEventListener('change',e=>{const files=Array.from(e.target.files);e.target.value='';if(files.length)void startBatch(files,'file')});
$('batchOpen').onclick=()=>$('batchPhoto').click();
$('batchApply').onclick=()=>{const period=$('batchPeriod').value;if(!period){setStatus('batchStatus','請先選擇時段。','err');return}for(const row of selectedBatch()){row.period=period;row.confirmed=false}renderBatch()};
$('batchAll').onclick=()=>{batchRows.forEach(r=>r.selected=true);renderBatch()};
$('batchNone').onclick=()=>{batchRows.forEach(r=>r.selected=false);renderBatch()};
$('batchClose').onclick=()=>{if(!batchSaving&&confirm('確定取消匯入？未儲存的紀錄及暫存照片將清除。'))clearBatch()};
function duplicateKey(payload){return payload.measured_at.slice(0,16)+'|'+payload.glucose_mg_dl}
async function saveBatch(){
 if(batchSaving||batchRunning||batchOwner!==currentUser?.id||!selectedBatch().length||!selectedBatch().every(batchValid))return;
 batchSaving=true;batchControls();let committed=false;
 try{
  const owner=currentUser.id,rows=selectedBatch(),payloads=rows.map(r=>({id:r.saveId||(r.saveId=crypto.randomUUID()),user_id:owner,measured_at:new Date(r.date+'T'+r.time).toISOString(),glucose_mg_dl:Number(r.glucose),notes:batchNote(r),photo_path:null}));
  const chosen=new Set(),accepted=[];
  for(let i=0;i<payloads.length;i++){
   const payload=payloads[i],key=duplicateKey(payload);
   const prior=await sb.from('glucose_records').select('id,measured_at,glucose_mg_dl,notes').eq('user_id',owner).eq('id',payload.id).maybeSingle();
   if(prior.error)throw prior.error;
   if(prior.data){
    if(new Date(prior.data.measured_at).toISOString()!==payload.measured_at||prior.data.glucose_mg_dl!==payload.glucose_mg_dl||(prior.data.notes||'')!==payload.notes)throw Error('先前儲存已成功，但再次送出的資料已變更；請取消此批次並於歷史紀錄編輯。');
    accepted.push(payload);chosen.add(key);continue;
   }
   const start=new Date(payload.measured_at);start.setSeconds(0,0);
   const {data,error}=await sb.from('glucose_records').select('id,measured_at,glucose_mg_dl').eq('user_id',owner).gte('measured_at',start.toISOString()).lt('measured_at',new Date(+start+60000).toISOString()).eq('glucose_mg_dl',payload.glucose_mg_dl);
   if(error)throw error;
   // Stable IDs prevent accidental extra insertion after retrying a response lost in transit.
   if(data?.some(r=>r.id===payload.id)){accepted.push(payload);chosen.add(key);continue}
   if((data?.length||chosen.has(key))&&!confirm('照片 '+(batchRows.indexOf(rows[i])+1)+'：疑似重複紀錄\n'+displayRecordTime(payload.measured_at)+' · '+payload.glucose_mg_dl+' mg/dL\n要仍然新增嗎？（取消將略過此筆）'))continue;
   chosen.add(key);accepted.push(payload);
  }
  if(!accepted.length){setStatus('batchStatus','沒有新增資料，請修改或取消匯入。','');return}
  if(!confirm('確認儲存 '+accepted.length+' 筆血糖紀錄？'))return;
  // Single atomic insert; ignore the same explicit primary keys on a retry, never overwrite existing rows.
  const {error}=await sb.from('glucose_records').upsert(accepted,{onConflict:'id',ignoreDuplicates:true});if(error)throw error;
  committed=true;clearBatch({silent:true});
  setStatus('saveStatus','批次儲存完成：'+accepted.length+' 筆已保存；未採用的照片已清除。','ok');
  await refresh();
 }catch(e){setStatus(committed?'saveStatus':'batchStatus',(committed?'已儲存但更新畫面失敗：':'儲存失敗，資料仍保留供重試：')+formatError(e),'err')}
 finally{batchSaving=false;batchControls()}
}
$('batchSave').onclick=saveBatch;
async function consumeShared(){
 const url=new URL(location.href),token=url.searchParams.get('shareToken'),err=url.searchParams.get('shareError');
 if(!('caches' in window))return;
 try{
  const cache=await caches.open(shareCacheName);
  for(const key of await cache.keys()){
   const t=new URL(key.url).searchParams.get('token')||'',time=Number(t.split('-')[0]);
   if(!time||Date.now()-time>SHARE_TTL)await cache.delete(key);
  }
  if(token){
   const key=new URL('./__share_inbox__?token='+encodeURIComponent(token),rootURL);
   const response=await cache.match(key.href);
   if(response){try{pendingShared=(await response.formData()).getAll('photos').filter(isImageFile)}finally{await cache.delete(key.href)}}
   if(!pendingShared.length)sharedNotice='分享照片已過期或讀取失敗，請重新分享。';
   else setTimeout(()=>{if(pendingShared.length){pendingShared=[];$('shareLoginNotice').textContent='待登入的照片已逾時，請重新從 LINE 分享。'}},SHARE_TTL);
  }
  if(err)sharedNotice=err==='limit'?'分享超過 20 張或 100 MB，請分批分享。':err==='empty'?'未收到照片，請確認分享的是圖片。':'接收分享失敗，請重新分享。';
 }catch(e){sharedNotice='無法讀取暫存分享照片，請重新分享。'}
 finally{
  if(token||err){url.searchParams.delete('shareToken');url.searchParams.delete('shareError');history.replaceState(null,'',url.href)}
  if(currentUser)void maybeOpenSharedBatch();else if(pendingShared.length)$('shareLoginNotice').textContent='已接收 '+pendingShared.length+' 張照片，登入後即可核對匯入。';
  else if(sharedNotice)$('shareLoginNotice').textContent=sharedNotice;
 }
}
async function maybeOpenSharedBatch(){
 if(!currentUser)return;
 if(sharedNotice){setStatus('saveStatus',sharedNotice,'err');sharedNotice=''}
 if(pendingShared.length){const files=pendingShared;pendingShared=[];$('shareLoginNotice').textContent='';await startBatch(files,'share')}
}
if('serviceWorker' in navigator && isSecureContext){
 $('shareHelp').textContent='LINE 分享功能初始化中…';
 navigator.serviceWorker.register('./sw.js',{scope:'./'}).then(()=>navigator.serviceWorker.ready).then(()=>{
  const ready=()=>{if(navigator.serviceWorker.controller)$('shareHelp').textContent='LINE 分享接收已就緒：請以 Chrome 安裝血糖紀錄，再從 LINE 分享選單匯入。';};
  ready();navigator.serviceWorker.addEventListener('controllerchange',ready);
 }).catch(()=>{$('shareHelp').textContent='LINE 分享接收尚未啟用，請確認 HTTPS 與部署檔案完整。'});
}else $('shareHelp').textContent='LINE 分享需 HTTPS 網站及安裝 PWA；本機仍可批次選取照片。';
void consumeShared();
