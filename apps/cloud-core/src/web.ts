import { adminCode } from './studio.ts'
// Static pages. Remote values enter text nodes or form values only.
export function page(manager: boolean, login = false) {
  return (
    '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    (login
      ? '经理登录 · Manager sign in'
      : manager
        ? '菜单工作室 · Menu studio'
        : 'Pine Garden · 松庭小馆') +
    '</title>' +
    style +
    '<header><div>' +
    (manager ? '<b>DineHalo</b> CLOUD CORE' : '<b>松庭小馆</b> PINE GARDEN') +
    '</div><span>' +
    (manager ? '菜单工作室 · Menu studio' : '<button id="lang">English</button>') +
    '</span></header><main>' +
    (login ? signIn : manager ? admin : shop) +
    '</main><footer>DEMO · 虚构测试门店 · No real payments</footer><script>' +
    common +
    (login ? signInCode : manager ? adminCode : shopCode) +
    '</script></html>'
  )
}
const style = `<style>
*{box-sizing:border-box}body{margin:0;background:#f6f4ec;color:#143b30;font:16px/1.55 system-ui,sans-serif}header{display:flex;align-items:center;justify-content:space-between;padding:16px 5vw;background:#103d33;color:white;font-size:13px;letter-spacing:2px}header b{font:600 24px Georgia,serif}
main,footer{max-width:1150px;margin:auto;padding:24px 5vw}h1{font:500 clamp(32px,5vw,52px) Georgia,serif;margin:16px 0}h2,h3,p{margin:5px 0 12px}
section,aside,article{border-radius:12px;background:#fff;padding:20px;margin:14px 0;border:1px solid #dedfd3}section article{background:#f7f8f2}aside{position:sticky;top:10px;align-self:start}button,select,input,textarea{font:inherit;max-width:100%;padding:10px;border-radius:8px;border:1px solid #bdc9bd;background:white;color:inherit;margin:4px 4px 4px 0}button{cursor:pointer;background:#154f40;color:white;border:none;padding-inline:16px;font-weight:600}button:hover{background:#286450}button:disabled{opacity:.45}header button,button.alt{background:#f5d5a7;color:#4a351c}button.danger{background:#993f29}label{display:block;margin-top:8px}input,textarea{width:100%}input[type=checkbox]{width:auto}pre,textarea{white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.6 Consolas,monospace}pre{max-height:350px;overflow:auto}small,footer{color:#567268}strong{font-size:18px;color:#995127}.grid{display:grid;grid-template-columns:1.4fr 1fr;gap:22px}.row{display:flex;justify-content:space-between;align-items:center;gap:8px}#notice{position:sticky;top:0;z-index:2;background:#ffe4cf;color:#732f1f;border-radius:6px;padding:8px}#notice:empty{display:none}footer{font-size:12px;letter-spacing:2px}@media(max-width:760px){.grid{display:block}aside{position:static}header{letter-spacing:0}section,aside,article{padding:14px}}
#signin{max-width:480px;margin:clamp(24px,9vh,96px) auto;padding:clamp(20px,4vw,36px)}
#signin h1{font-size:34px;margin:0}#login{width:100%;margin-top:18px}
#store{overflow-wrap:anywhere;color:#567268}#studio{flex-wrap:wrap}
#studio~.grid{grid-template-columns:minmax(0,1.2fr) minmax(330px,1fr)}
#studio~.grid aside{position:static}
#studio~section,#studio~.grid>*{overflow-wrap:anywhere}
#versions{display:flex;gap:8px 28px;flex-wrap:wrap;font-weight:650}
#release{margin-top:20px;border-top:1px solid #dedfd3;padding-top:16px}
#publish{width:100%;min-height:48px}
#base{background:#f3f5ef;color:#436154}
#requirements{display:block;white-space:pre-line;margin:8px 0;color:#85451f}
#receipt:not(:empty){background:#e5f6ec;border-left:5px solid #157248;padding:16px;margin:12px 0;border-radius:8px;outline:none}
#receipt b{display:block;color:#09583b;font-size:21px;margin-bottom:6px}
#receipt small{display:block;margin-top:6px}
#studio~section summary{cursor:pointer;padding:8px 0}
#studio~.grid pre:empty{display:none}
#basis,#impact{background:#edf5ee;border-radius:8px;padding:12px;margin:10px 0}
#impact:empty,[hidden]{display:none!important}
#impact article{margin:8px 0 0;padding:10px;background:white}
#impact .loss,#warning{color:#913a24;background:#fff2e5;padding:10px;border-radius:8px}
#impact small{display:block}
#editor select,#mode{width:100%}
#editor .pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px}
#editor button,#preview{margin-top:12px}
#studio~.grid summary{cursor:pointer;font-weight:600}
#draft{max-height:230px}
@media(max-width:850px){#studio~.grid{display:block}}
</style>`
const common = `
const $=id=>document.getElementById(id), slug=location.pathname.split('/').pop(),money=n=>'$'+(n/100).toFixed(2)
async function call(action,input={}){
 const headers={'Content-Type':'application/json'}
 const manager=location.pathname.startsWith('/manage/')
 if(manager)headers['X-Manager-Session']='1'
 const x=await fetch('/api/'+encodeURIComponent(slug)+'/'+action,{method:'POST',headers,body:JSON.stringify(input),...(manager?{signal:AbortSignal.timeout(15000)}:{})})
 if(manager&&x.status===403){
   document.querySelector('main').hidden=true
   location.replace('/login/'+slug+'?expired')
   throw Error('登录已失效 · Session expired')
 }
 const result=await x.json()
 if(!result.ok){
   if(!manager&&result.error==='PAUSED'){
     reset()
     if(menu){menu={...menu,open:false};redraw(true)}
     throw Error(tr('暂停接单','Orders paused'))
   }
   if(manager&&x.status===409)throw Object.assign(Error(result.error),{details:result})
   throw Error(result.error)
 }
 return result
}
function run(fn){return async e=>{const b=e?.currentTarget;if(b)b.disabled=true;$('notice').textContent='';try{await fn()}catch(err){$('notice').textContent=err.message+' · Please check and retry / 请重新核对'}finally{if(b)b.disabled=b.id==='send'&&!reference}}}
function el(parent,tag,txt){const n=document.createElement(tag);n.textContent=txt;parent.append(n);return n}
`
const signIn = `<section id="signin">
<h1>经理登录</h1><p>Manager sign in</p><p id="store"></p>
<form id="credentials" autocomplete="off">
<label>经理访问凭据 · Manager access token
<input type="password" id="token" required autocomplete="off" autofocus></label>
<p id="notice" role="alert"></p>
<button id="login" disabled>登录 · Sign in</button></form></section>`
const signInCode = `
$('store').textContent='门店 · Store / '+slug
const field=$('token'), button=$('login'), notice=$('notice')
if(location.search==='?expired')notice.textContent='登录已失效，请重新登录。 · Session expired. Sign in again.'
field.oninput=()=>{button.disabled=!field.value.trim()}
$('credentials').onsubmit=async e=>{
 e.preventDefault()
 const value=field.value.trim()
 if(!value||button.disabled)return
 button.disabled=field.disabled=true
 field.value=''
 notice.textContent=''
 try{
   const invalid='经理访问凭据错误，请核对门店和凭据。 · Invalid manager token. Check the store and token.'
   if(!/^[\\w-]{24,100}$/.test(value)){notice.textContent=invalid;return}
   const response=await fetch('/api/'+slug+'/login',{method:'POST',headers:{
     'Content-Type':'application/json',Authorization:'Bearer '+value
   },body:'{}'})
   if(response.status===403){notice.textContent=invalid;return}
   if(!response.ok)throw Error()
   location.replace('/manage/'+slug)
 }catch{notice.textContent='暂时无法登录，请重试。 · Unable to sign in. Please retry.'}
 finally{field.disabled=false;field.focus()}
}
`
const admin = `<div id="studio" class="row"><h1>菜单工作室</h1><button id="logout" class="alt">退出登录 · Sign out</button></div>
<p id="store"></p><p id="notice" role="alert"></p><section>
<div class="row" style="flex-wrap:wrap"><div id="versions" aria-live="polite">正在读取版本…</div>
<button id="report">读取发布记录与同步进度</button></div>
<p id="latest"></p><details><summary>发布历史与同步详情 · Release history &amp; sync</summary><pre id="summary"></pre></details></section>
<div class="grid"><div><section><h2>1 更新菜单</h2>
<label>发布方式<select id="mode"><option value="merge">增量更新 · 保留未改动的菜品</option><option value="replace">整份替换 · 移除未列出的菜品</option></select></label>
<div id="basis"></div>
<div id="editor">
<label>选择菜品<select id="item"></select></label>
<div class="pair"><label>菜品编号<input id="code" maxlength="64"></label><label>基础价（美元）<input id="price" type="number" min="0.01" step="0.01"></label></div>
<label>中文名<input id="zh" maxlength="160"></label><label>英文名<input id="en" maxlength="160"></label>
<div class="pair"><label>档口<input id="station" maxlength="160"></label>
<label>菜单状态<select id="availability"><option value="on">上架</option><option value="off">下架</option></select></label></div>
<button id="stage">加入草稿并核对</button><button id="discard" class="alt">清空草稿</button>
<small id="editing"></small>
<details id="fields" hidden><summary>查看菜品完整字段与选项</summary><pre id="definition"></pre></details>
</div></section>
<section><h2>批量导入</h2>
<p>编号、中文、英文、价格（美分）、档口、炒饭加价、下架或恢复。CSV 用英文逗号，文本和模拟 AI 用 | 分隔。增量时空列保留原值，例如 T01,,,320 仅改价至 $3.20。JSON 可填写 products 数组。</p>
<select id="format"><option>csv</option><option>text</option><option>json</option><option value="mock">模拟 AI · 逐行复核</option></select>
<textarea rows="4" id="source">C12,左宗鸡午餐套餐,General Tso Lunch,1295,热档,150
A01,素春卷,Vegetable Spring Rolls,495,热档</textarea>
<button id="import">生成可编辑草稿</button><pre id="issues"></pre></section>
<section><h2>2 核对草稿</h2><p>可直接编辑 JSON。套餐选项等数组按整组更新。</p><textarea id="draft" rows="8" aria-label="菜单草稿"></textarea></section></div>
<aside><h2>3 变更预览与试算</h2>
<div id="impact" aria-live="polite"></div>
<label>虚构样单（无需试算时填 []）<textarea id="samples" rows="4">[{"code":"C12","choices":["egg","white"],"expected":["egg","white"],"total":1295},{"code":"C12","choices":["hot","fried"],"expected":["hot","fried"],"total":1445}]</textarea></label>
<button id="preview">预览变更并核对样单</button><pre id="result"></pre>
<div id="release"><h2>4 审核与发布</h2>
<label>基准版本 · 自动读取<input id="base" readonly placeholder="正在读取…"></label>
<label>回退来源版本（留空发布当前草稿）<input id="rollback" type="number" min="1"></label>
<label>发布理由（必填）<input id="reason" required maxlength="160" placeholder="例如：调整午餐套餐价格"></label>
<label id="warning" hidden><input type="checkbox" id="confirmReplace"> 我确认整份替换，未列出的菜品将被移除</label>
<label><input id="approve" type="checkbox" required> 我已核实菜单、路由和样单</label>
<small id="requirements" aria-live="polite"></small>
<button id="refresh" class="alt" hidden>读取发布记录与同步进度 · Refresh</button>
<button id="publish" disabled aria-describedby="requirements" class="danger">批准发布新版本</button>
<div id="receipt" role="status" aria-live="polite" tabindex="-1"></div></div></aside></div>`
const shop = `<h1 id="title"></h1><p id="notice" role="alert"></p><div class="grid">
<div><section><label id="time"></label><input id="due" type="datetime-local"><small id="offset"></small><p><button id="reload"></button></p><p id="hours" role="status"></p></section><div id="list"></div></div>
<aside><h2 id="basket"></h2><div id="bag"></div><label id="who"></label><input id="name" maxlength="40" autocomplete="off">
<label id="delivery"><input type="checkbox" id="ship"> Delivery · 配送</label>
<div id="area" hidden><input id="zip" maxlength="5" placeholder="ZIP · 邮编"><input id="address" maxlength="120" placeholder="Address · 地址" autocomplete="off"><small id="policy"></small></div>
<label id="lab"><input type="checkbox" id="prepaid"> Simulated prepayment · 模拟预付</label>
<p><button id="quote"></button></p><strong id="price"></strong><p><button id="send" disabled></button></p>
<hr><button id="track" class="alt"></button><p id="tracking" role="status"></p></aside></div>`
const shopCode = `
let en=false,menu,bag=[],quoted,reference,edit=-1
const tr=(a,b)=>en?b:a
const key='pg-order-'+slug
let lastTime,chosenTime
function due(){const v=$('due').value;const d=new Date(v);if(!v||!Number.isFinite(+d)||local(d)!==v)throw Error('Invalid time');if(v===lastTime)return chosenTime;const repeat=new Date(+d+3600000);lastTime=v;chosenTime=local(repeat)===v&&!confirm('First occurrence · '+d.toString()+'? Cancel to choose '+repeat.toString())?repeat.toISOString():d.toISOString();return chosenTime}
function local(d){return new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,16)}
$('due').value=local(new Date(Date.now()+30*60000))
function reset(){quoted=null;reference=null;$('price').textContent='';$('send').disabled=true}
function redraw(refresh=false){
 document.documentElement.lang=en?'en':'zh'
 $('lang').textContent=tr('English','中文')
 $('title').textContent=tr('今日菜单','Order ahead')
 $('time').textContent=tr('预计取餐时间 · 当前设备时区','Pickup time · device time zone')
 $('reload').textContent=tr('查看此时段菜单','View menu')
 $('basket').textContent=tr('购物袋','Your bag')
 $('who').textContent=tr('取餐称呼','Pickup name')
 $('quote').textContent=tr('核对金额','Review total')
 $('send').textContent=tr('提交并等待门店确认','Submit for confirmation')
 $('track').textContent=tr('查询最近一单','Track last order')
 if(!menu)return
 $('offset').textContent=new Date(due()).toString()
 $('hours').textContent=(menu.open?tr('营业中','Open'):tr('暂停接单 · 请稍后再试','Orders paused · check back soon'))+' · '+(menu.zone||'')+' '+(menu.hours||'')
 $('delivery').hidden=!menu.delivery?.zips.length;$('lab').hidden=!menu.lab
 if(menu.delivery)$('policy').textContent=menu.delivery.zips.join(', ')+' · '+tr('起送','Minimum')+' '+money(menu.delivery.minimum)+' · '+tr('配送费','Delivery fee')+' '+money(menu.delivery.fee)
 const selected=new Map()
 if(refresh)for(const input of $('list').querySelectorAll('select'))selected.set(input.dataset.key,input.value)
 $('list').replaceChildren()
 for(const item of menu.offers){
 const pane=el($('list'),'article',''),row=el(pane,'div','');row.className='row'
 el(row,'h3',item.code+' · '+(en?item.en:item.zh));el(row,'strong',money(item.base))
 if(item.blocked){el(pane,'small',en?'Unavailable at this time':item.blocked);continue}
 const inputs=item.groups.map(g=>{const label=el(pane,'label',en?g.id+' ':g.zh+' '),select=el(label,'select','')
 select.dataset.key=JSON.stringify([item.code,g.id])
 for(const o of g.options){const opt=el(select,'option',(en?o.en:o.zh)+(o.extra?' +'+money(o.extra):''));opt.value=o.id;opt.disabled=!!o.blocked;opt.selected=edit>=0&&bag[edit].code===item.code?bag[edit].choices.includes(o.id):g.defaultId===o.id}
 const choice=selected.get(select.dataset.key)
 if(g.options.some(o=>!o.blocked&&o.id===choice))select.value=choice
 return select})
 const modifying=edit>=0&&bag[edit].code===item.code
 const add=el(pane,'button',modifying?tr('保存修改','Save changes'):tr('加入购物袋','Add to bag'));add.disabled=!menu.open
 add.onclick=()=>{const line={code:item.code,choices:inputs.map(i=>i.value)};if(modifying)bag[edit]=line;else bag.push(line);edit=-1;reset();redraw()}
 if(modifying&&!refresh)pane.scrollIntoView()
 }
 $('bag').replaceChildren()
 bag.forEach((l,i)=>{const row=el($('bag'),'p',l.code+' · '+l.choices.join(' / ')+' ');el(row,'button',tr('修改','Edit')).onclick=()=>{edit=i;reset();redraw()};el(row,'button','×').onclick=()=>{bag.splice(i,1);edit=-1;reset();redraw()}})
}
let loading=0,polling=false
async function load(){reset();const seq=++loading,next=await call('menu',{due:due()});if(seq===loading){menu=next;redraw()}}
async function refreshMenu(){
 if(document.hidden||polling||!menu||lastTime!==$('due').value||chosenTime<=new Date().toISOString())return
 polling=true
 const previous=menu,seq=loading
 try{
   const next=await call('menu',{due:chosenTime})
   if(menu!==previous||loading!==seq||lastTime!==$('due').value||JSON.stringify(next)===JSON.stringify(menu))return
   if(reference&&$('send').disabled)return
   reset()
   menu=next
   redraw(true)
 }catch{ /* A failed refresh does not discard a bag or a pending submission. */ }
 finally{polling=false}
}
setInterval(refreshMenu,5000)
document.addEventListener('visibilitychange',refreshMenu)
$('lang').onclick=run(()=>{en=!en;redraw()})
$('reload').onclick=run(load)
$('due').onchange=run(load)
$('ship').onchange=()=>{$('area').hidden=!$('ship').checked;reset()}
for(const id of ['name','zip','address','prepaid'])$(id).oninput=reset
const request=()=>({name:$('name').value,lines:bag,due:due(),version:menu.version,prepaid:$('prepaid').checked,...($('ship').checked?{zip:$('zip').value,address:$('address').value}:{})})
$('quote').onclick=run(async()=>{reset();if($('ship').checked&&!/^\\d{5}$/.test($('zip').value))throw Error('ZIP');const snapshot=menu,r=request(),key=JSON.stringify(r),q=await call('quote',r);if(snapshot!==menu||key!==JSON.stringify(request()))return;quoted=q;reference={id:crypto.randomUUID(),secret:crypto.randomUUID()};$('price').textContent=money(q.subtotal)+' + '+money(q.fee)+' = '+money(q.total)+' · '+(r.prepaid?tr('模拟预付','Simulation'):tr('到店付款','Pay at pickup'));$('send').disabled=false})
function display(r){$('tracking').textContent=[r.id,r.status,r.payment,r.pickup,r.reason,new Date(r.updated).toLocaleString()].filter(Boolean).join(' · ')}
$('send').onclick=run(async()=>{if(!reference||!quoted)return;sessionStorage.setItem(key,JSON.stringify(reference));const result=await call('submit',{...request(),...reference,total:quoted.total});display(result);bag=[];reset();redraw()})
$('track').onclick=run(async()=>display(await call('track',JSON.parse(sessionStorage.getItem(key)||'{}'))))
redraw();run(load)()
`
