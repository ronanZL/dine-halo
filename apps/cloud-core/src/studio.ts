// Served inline by web.ts. All server and form values are rendered as text.
export const adminCode = String.raw`
$('store').textContent='门店 · Store / '+slug
$('logout').onclick=run(async()=>{await call('logout');location.replace('/login/'+slug)})
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
const show=(id,obj)=>$(id).textContent=JSON.stringify(obj,null,2)
const notice=$('notice'),receipt=$('receipt'),approve=$('approve'),publish=$('publish')
let base=null,busy=false,needsReport=true,blocked=false
let workspace={},reviewed=false,editing=false,workingMenu
const mode=$('mode'),draftField=$('draft'),item=$('item'),confirmReplace=$('confirmReplace')
function replacing(){return mode.value==='replace'||!!$('rollback').value}
const problems={
 STALE_BASIS:'门店菜单基准已变化，请重新读取发布记录并核对草稿。',
 ITEM_CONFLICT:'菜品编号重复、标识不匹配，或下架的菜品不存在。请核对草稿。',
 REPLACE_REQUIRED:'请再次确认整份替换。',
 REASON_REQUIRED:'请填写发布理由。 · Enter a release reason.',
 APPROVAL_REQUIRED:'请勾选确认，核实菜单、路由和样单。 · Confirm your review.',
 INVALID_MENU:'菜单校验失败，请核对菜品、价格和档口。 · Check products, prices and kitchen stations.',
 ROLLBACK_NOT_FOUND:'回退版本不存在，请核对发布历史。 · Choose a version from release history.',
 IMPORT_FORMAT:'分隔符不匹配。逗号分隔请选择 CSV，文本或模拟 AI 请用 | 。 · Choose CSV for commas or use | for text and mock AI.',
 UNAVAILABLE:'找不到菜品或当前时段不可售，请核对编号、导入格式和供应时段。 · Check the item code, import format and availability.',
 OPTION:'请核对套餐选项和试算时间。 · Check choices and sample time.',
 INVALID_SAMPLES:'样单需为 JSON 数组，每份包含 code 和 choices。 · Check the sample array, item codes and choices.',
 SAMPLE_MISMATCH:'样单金额或选项不一致，请重新试算。 · Review the sample totals and choices.',
 INVALID:'请检查菜单和样单的数据结构。 · Check the menu and sample format.'
}
function describe(err){
 if(err.local)return err.message
 const d=err.details
 if(!d)return '无法取得云端响应，请检查连接。 · Check your connection.'
 if(d.error==='STALE')return '基准版本 V'+base+' 已过期，云端已是 V'+d.latest+'。草稿已保留。请点击「读取发布记录与同步进度」，核对变化后重新勾选。 · Version changed. Refresh release history and review again.'
 const where=d.line?(['IMPORT_FORMAT','ITEM_CONFLICT'].includes(d.error)?'菜品第 ':'样单第 ')+d.line+' 行 '+(d.code||'')+' · ':''
 return where+(problems[d.error]||problems.INVALID)+(d.issues?' '+d.issues.join(' / '):'')
}
function invalid(message){throw Object.assign(Error(message),{local:true})}
function rollbackError(){
 const field=$('rollback')
 return field.validity.badInput||!field.validity.valid||(+field.value>0&&+field.value>base)
}
function update(){
 const missing=[]
 if(needsReport)missing.push('请先读取最新发布记录 · Refresh release history')
 if(rollbackError())missing.push(problems.ROLLBACK_NOT_FOUND)
 if(!$('rollback').value&&!$('draft').value.trim())missing.push('请生成菜单草稿 · Create a draft')
 if(blocked)missing.push('请修正后重新试算 · Correct and check samples again')
 if(!reviewed)missing.push('请先预览变更并核对样单')
 if(editing)missing.push('请先将正在编辑的菜品加入草稿')
 $('warning').hidden=!replacing()
 if(replacing()&&!confirmReplace.checked)missing.push(problems.REPLACE_REQUIRED)
 if(!$('reason').value.trim())missing.push(problems.REASON_REQUIRED)
 if(!approve.checked)missing.push(problems.APPROVAL_REQUIRED)
 $('requirements').textContent=receipt.hasChildNodes()&&!approve.checked?'':missing.join('\n')
 $('refresh').hidden=!needsReport
 publish.disabled=busy||missing.length>0
}
function resetReview(){
 reviewed=false
 confirmReplace.checked=false
 $('impact').replaceChildren()
 approve.checked=false
 blocked=false
 notice.textContent=''
 $('result').textContent=''
 receipt.replaceChildren()
 update()
}
for(const id of ['draft','samples','rollback'])$(id).oninput=resetReview
$('reason').oninput=()=>{receipt.replaceChildren();update()}
approve.onchange=update
confirmReplace.onchange=update
async function report(){
 const value=await call('report')
 if(!Number.isSafeInteger(value.version))throw Error()
 const changed=base!==null&&(base!==value.version||value.workspace.basis!==workspace.basis)
 if(changed)resetReview()
 const first=base===null
 workspace=value.workspace
 if(changed||!draftField.value.trim()||!reviewed)workingMenu=workspace.menu
 if(first&&workingMenu){
  $('samples').value='[]'
  $('source').value=''
 }
 base=value.version
 needsReport=false
 $('base').value=base
 $('rollback').max=base
 show('summary',{...value,workspace:undefined})
 listItems()
 $('versions').replaceChildren()
 el($('versions'),'span','云端菜单  '+(base?'V'+base:'尚未发布'))
 el($('versions'),'span','门店生效  '+(value.active?'V'+value.active:'本地菜单'))
 $('latest').textContent=base?'最近发布 · V'+base+'  '+value.history[0].reason:'首次发布将生成 V1。'
}
function perform(action,fn){
 return async()=>{
  if(busy)return
  busy=true
  notice.textContent=''
  const controls=document.querySelectorAll('main input,main textarea,main select,main button')
  for(const control of controls)control.disabled=true
  if(action==='publish')publish.textContent='正在发布… · Publishing…'
  try{await fn()}
  catch(err){
   if(action==='report'||['STALE','STALE_BASIS'].includes(err.details?.error))needsReport=true
   if(action==='publish'||action==='preview'||action==='report')approve.checked=false
   if(action==='preview'||action==='import'||action==='stage')blocked=true
   if(action==='publish'&&!err.details&&!err.local){
    needsReport=true
    notice.textContent='发布结果未确认，请先读取发布记录并核对版本和理由，避免重复发布。 · Result unknown. Check release history before retrying.'
   }else notice.textContent=describe(err)
  }finally{
   busy=false
   for(const control of controls)if(control!==publish)control.disabled=false
   publish.textContent='批准发布新版本'
   update()
  }
 }
}
$('report').onclick=perform('report',report)
$('refresh').onclick=$('report').onclick
$('report').onclick()
function parse(text,label){
 try{return JSON.parse(text)}catch{invalid(label+' JSON 格式错误，请检查引号、逗号和括号。 · Invalid JSON. Check quotes, commas and brackets.')}
}
function listItems(){
 const menu=workspace.menu,products=workingMenu?.products||[]
 const count=menu?.products.filter(p=>!p.archived).length||0
 const origin=workspace.initial?'门店当前菜单':menu?'云端 V'+base:'空菜单'
 $('basis').textContent=origin+' · '+count+' 道在售。'+(mode.value==='replace'?'仅保留本次提交的菜品。':workspace.pending?'未应用的 V'+base+' 不会自动覆盖门店。可将该版本的菜品加入草稿后再核对。':!workspace.basis&&!base?'尚未收到门店菜单。如要保留门店菜品，请先绑定并同步。':'未提交的菜品和字段保持不变。')
 if(workspace.pending&&mode.value==='merge'){
  const add=el($('basis'),'button','将 V'+base+' 的菜品加入草稿')
  add.onclick=perform('import',async()=>{setDraft({products:workspace.pending.products});await previewDraft()})
 }
 $('editor').hidden=mode.value==='replace'
 const selected=item.value
 item.replaceChildren()
 el(item,'option','＋ 新增菜品').value=''
 for(const p of products)el(item,'option',p.code+' · '+p.zh+' · '+(p.archived?'已下架':money(p.base))).value=p.code
 item.value=products.some(p=>p.code===selected)?selected:''
 if(!editing)loadItem()
}
function loadItem(){
 const p=workingMenu?.products.find(x=>x.code===item.value)
 $('code').readOnly=!!p
 for(const k of ['code','zh','en','station'])$(k).value=p?.[k]||''
 $('price').value=p?(p.base/100).toFixed(2):''
 $('definition').textContent=p?JSON.stringify(p,null,2):''
 $('fields').hidden=!p
 $('availability').value=p?.archived?'off':'on'
 editing=false
 $('editing').textContent=''
 update()
}
item.onchange=loadItem
for(const k of ['code','zh','en','price','station','availability'])$(k).oninput=()=>{
 editing=true
 $('editing').textContent='还有改动未加入草稿。'
 resetReview()
}
function clearDraft(){
 draftField.value=''
 $('rollback').value=''
 $('issues').textContent=''
 workingMenu=workspace.menu
 editing=false
 item.value=''
 listItems()
 resetReview()
}
$('discard').onclick=clearDraft
mode.onchange=()=>{
 if((editing||draftField.value.trim())&&!confirm('切换发布方式会清空当前草稿，确定继续？')){
  mode.value=mode.value==='merge'?'replace':'merge'
  return
 }
 clearDraft()
}
function setDraft(menu){
 if((editing||draftField.value.trim())&&!confirm('导入会覆盖当前草稿，确定继续？'))invalid('已保留原草稿。')
 editing=false
 resetReview()
 draftField.value=JSON.stringify(menu,null,2)
 $('rollback').value=''
}
$('stage').onclick=perform('stage',async()=>{
 const code=$('code').value.trim(),price=$('price')
 const row={code,zh:$('zh').value.trim(),en:$('en').value.trim(),station:$('station').value.trim(),base:Math.round(Number(price.value)*100),archived:$('availability').value==='off'}
 if(!code||!row.zh||!row.en||!row.station||!row.base||!price.validity.valid)invalid('请填写菜号、中英文名称、有效价格和档口。')
 const patch=draftField.value.trim()?parse(draftField.value,'菜单草稿'):{products:[]}
 if(!Array.isArray(patch.products))invalid(problems.INVALID_MENU)
 const old=workingMenu?.products.find(p=>p.code===code)
 const prior=patch.products.find(p=>p.code===code||(old&&old.id===p.id))
 if(!item.value&&(old||prior))invalid('菜号已存在，请从列表选择要修改的菜品。')
 const change=prior||{code,...(old?{id:old.id}:{})}
 for(const [k,v] of Object.entries(row)){
  if(k==='archived'?Boolean(old?.archived)===v:old?.[k]===v)continue
  change[k]=v
 }
 if(!prior)patch.products.push(change)
 draftField.value=JSON.stringify(patch,null,2)
 $('rollback').value=''
 editing=false
 await previewDraft()
 item.value=code
 loadItem()
})
const labels={zh:'中文名',en:'英文名',station:'档口',base:'基础价',spec:'规格',pool:'库存池',units:'扣减份数',categories:'分类',template:'模板',lunchOnly:'仅午市',web:'网页价',lunch:'午市价',cross:'网页午市价',fried:'炒饭加价',tax:'税率（基点）',modifiers:'附加选项',soups:'汤品',hidden:'隐藏选项',storeOff:'门店停售',webOff:'网页停售',distinct:'不可重复',alias:'别名',zone:'时区',cutoff:'营业日切点',hours:'营业时间',webHours:'网页营业',lunchHours:'午市'}
function renderChanges({menu,changes}){
 const node=$('impact'),before=workspace.menu
 const count=m=>m?.products.filter(p=>!p.archived).length||0
 el(node,'b','在售 '+count(before)+' → '+count(menu)+' 道 · '+changes.length+' 道有变动')
 const describe=(key,v)=>v==null?'默认':typeof v==='boolean'?(v?'是':'否'):['base','web','lunch','cross','fried'].includes(key)?money(v):typeof v==='object'?JSON.stringify(v):String(v)
 function field(parent,k,a,b){el(parent,'small',(labels[k]||k)+' · '+describe(k,a)+' → '+describe(k,b))}
 if(before)for(const k of Object.keys(menu))if(k!=='products'&&before[k]!==menu[k])field(node,k,before[k],menu[k])
 for(const {kind,code,fields} of changes){
  const a=before?.products.find(p=>p.code===code),b=menu.products.find(p=>p.code===code)
  const row=el(node,'article','')
  if(kind==='remove'||kind==='archive')row.className='loss'
  el(row,'b',({add:'新增',edit:'修改',remove:'移除',archive:'下架',restore:'恢复'})[kind]+' · '+code+' '+(b||a).zh)
  if(!a||!b)el(row,'small',money((a||b).base)+' · '+(a||b).station)
  else for(const k of fields)if(k!=='archived')field(row,k,a[k],b[k])
 }
}
$('import').onclick=perform('import',async()=>{
 resetReview()
 const source=$('source').value,format=$('format').value
 if(!source.trim())invalid('请输入菜单内容。 · Enter the menu.')
 if(format==='json')parse(source,'导入菜单')
 const x=await call('import',{source,format,mode:mode.value})
 setDraft(x.menu)
 $('issues').textContent='已导入 '+x.review.length+' 行。'+(format==='mock'?'模拟 AI 结果置信度低，请逐行核对。':'')
 await previewDraft()
})
function data(){
 if(rollbackError())invalid(problems.ROLLBACK_NOT_FOUND)
 const rollback=+$('rollback').value
 const menu=rollback?null:parse($('draft').value,'菜单草稿')
 const samples=parse($('samples').value,'样单')
 if(!Array.isArray(samples))invalid(problems.INVALID_SAMPLES)
 return {menu,samples,rollback,base,mode:mode.value,basis:workspace.basis,replaceConfirmed:confirmReplace.checked}
}
async function previewDraft(){
 resetReview()
 const x=await call('preview',data())
 renderChanges(x)
 if(!$('rollback').value){workingMenu=x.menu;listItems()}
 const bad=x.results.filter(row=>row.content==='different'||row.amountCheck==='different')
 blocked=bad.length>0||x.issues.length>0
 if(blocked)notice.textContent=bad.length?problems.SAMPLE_MISMATCH+' '+bad.map(row=>'#'+row.line+' '+row.code).join(', '):problems.INVALID_MENU
 reviewed=!blocked
 $('result').textContent=(blocked?'核对未通过 · Review required':x.results.length===0?'未提供样单 · No samples':x.results.some(row=>row.content==='unknown'||row.amountCheck==='unknown')?'部分数据缺少核对依据 · Partial evidence':'样单核对通过 · Samples matched')+(x.results.length?'\n'+JSON.stringify(x.results,null,2):'')
}
$('preview').onclick=perform('preview',previewDraft)
publish.onclick=perform('publish',async()=>{
 receipt.replaceChildren()
 const payload={...data(),base,reason:$('reason').value.trim(),approved:approve.checked}
 const x=await call('publish',payload)
 if(x.version!==base+1)throw Error()
 // A successful commit remains successful if the follow-up report fails.
 base=x.version
 $('base').value=base
 needsReport=true
 reviewed=false
 confirmReplace.checked=false
 $('impact').replaceChildren()
 approve.checked=false
 $('reason').value=''
 $('rollback').value=''
 $('result').textContent=''
 draftField.value=''
 mode.value='merge'
 $('samples').value='[]'
 $('source').value=''
 $('issues').textContent=''
 el(receipt,'b','✓ 云端发布成功 · V'+base)
 el(receipt,'div',(payload.rollback?'已从 V'+payload.rollback+' 回退 · ':'')+payload.reason)
 el(receipt,'div','请在 POS「设置 → 云端连接」确认应用 V'+base+'。')
 el(receipt,'small','Published V'+base+'. Apply it in POS Settings → Cloud connection.')
 receipt.focus({preventScroll:true})
 receipt.scrollIntoView({block:'center'})
 try{await report()}catch{
  notice.textContent='V'+base+' 已发布，记录刷新失败。请重新读取发布记录，无需重复发布。 · Published. Refresh history only.'
 }
})
`
