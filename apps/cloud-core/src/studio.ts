// Served inline by web.ts. All server and form values are rendered as text.
export const adminCode = String.raw`
$('store').textContent='门店 · Store / '+slug
$('logout').onclick=run(async()=>{await call('logout');location.replace('/login/'+slug)})
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
const show=(id,obj)=>$(id).textContent=JSON.stringify(obj,null,2)
const notice=$('notice'),receipt=$('receipt'),approve=$('approve'),publish=$('publish')
let base=null,busy=false,needsReport=true,blocked=false
const problems={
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
 const where=d.line?(d.error==='IMPORT_FORMAT'?'导入第 ':'样单第 ')+d.line+' 行 '+(d.code||'')+' · ':''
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
 if(!$('reason').value.trim())missing.push(problems.REASON_REQUIRED)
 if(!approve.checked)missing.push(problems.APPROVAL_REQUIRED)
 $('requirements').textContent=receipt.hasChildNodes()&&!approve.checked?'':missing.join('\n')
 $('refresh').hidden=!needsReport
 publish.disabled=busy||missing.length>0
}
function resetReview(){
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
async function report(){
 const value=await call('report')
 if(!Number.isSafeInteger(value.version))throw Error()
 if(base!==null&&base!==value.version)approve.checked=false
 base=value.version
 needsReport=false
 $('base').value=base
 $('rollback').max=base
 show('summary',value)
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
   if(action==='report'||err.details?.error==='STALE')needsReport=true
   if(action==='publish'||action==='preview'||action==='report')approve.checked=false
   if(action==='preview'||action==='import')blocked=true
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
$('import').onclick=perform('import',async()=>{
 resetReview()
 const source=$('source').value,format=$('format').value
 if(!source.trim())invalid('请输入菜单内容。 · Enter the menu.')
 if(format==='json')parse(source,'导入菜单')
 const x=await call('import',{source,format})
 $('draft').value=JSON.stringify(x.menu,null,2)
 $('rollback').value=''
 show('issues',{issues:x.issues,source:x.source,review:x.review})
 if(x.issues.length){
  blocked=true
  notice.textContent=problems.INVALID_MENU+' '+x.issues.join(' / ')
 }
})
function data(){
 if(rollbackError())invalid(problems.ROLLBACK_NOT_FOUND)
 const rollback=+$('rollback').value
 const menu=rollback?null:parse($('draft').value,'菜单草稿')
 const samples=parse($('samples').value,'样单')
 if(!Array.isArray(samples))invalid(problems.INVALID_SAMPLES)
 return {menu,samples,rollback}
}
$('preview').onclick=perform('preview',async()=>{
 resetReview()
 const x=await call('preview',data())
 const bad=x.results.filter(row=>row.content==='different'||row.amountCheck==='different')
 blocked=bad.length>0||x.issues.length>0
 if(blocked)notice.textContent=bad.length?problems.SAMPLE_MISMATCH+' '+bad.map(row=>'#'+row.line+' '+row.code).join(', '):problems.INVALID_MENU
 $('result').textContent=(blocked?'核对未通过 · Review required':x.results.length===0?'未提供样单 · No samples':x.results.some(row=>row.content==='unknown'||row.amountCheck==='unknown')?'部分数据缺少核对依据 · Partial evidence':'样单核对通过 · Samples matched')+'\n'+JSON.stringify(x,null,2)
})
publish.onclick=perform('publish',async()=>{
 receipt.replaceChildren()
 const payload={...data(),base,reason:$('reason').value.trim(),approved:approve.checked}
 const x=await call('publish',payload)
 if(x.version!==base+1)throw Error()
 // A successful commit remains successful if the follow-up report fails.
 base=x.version
 $('base').value=base
 needsReport=true
 approve.checked=false
 $('reason').value=''
 $('rollback').value=''
 if(payload.rollback)$('result').textContent=''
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
