'use strict';
const $ = (s) => document.querySelector(s);
const app = $('#app'),
  modal = $('#modal');
const money = (n) => '$' + (n / 100).toFixed(2);
const escapeText = (v) =>
  String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const btn = (a, t, c = '', v = '', attr = '') =>
  `<button type="button" data-act="${a}" data-v="${v}" class="${c}" ${attr}>${t}</button>`;
const sum = (arr) => arr.reduce((a, b) => a + b, 0);
const time = () => new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const heads = ['堂食', '打包', '电话', '取餐'];
const sections = ['大厅', '包间', '露台'];
let mode,
  zone,
  table,
  menuOpen,
  seat,
  orders,
  log,
  history,
  cat,
  query,
  layout,
  previous,
  preview,
  edit,
  draft,
  payment,
  seq,
  timer,
  phoneInfo,
  searchScroll = 0;
const current = () => orders[mode === 0 ? table : mode === 1 ? (reserve ? 'reserve' : 'quick') : 'phone'];
function blank(id, n = 0) {
  return { id, n, lines: [], mins: 0, bills: null, paid: [], state: '', note: '' };
}
function line(code, s = 0, sent = false) {
  const combo = dish(code).tag === '套餐';
  return {
    code,
    name: dish(code).cn,
    unit: dish(code).price,
    s,
    sent,
    qty: 1,
    rice: combo ? '白饭' : '',
    soup: combo ? '蛋花汤' : '',
    mods: [],
    note: '',
  };
}
let queue,
  contexts,
  layouts,
  single = false;
const defaultLayout = () => ({
  dense: false,
  en: true,
  left: false,
  faves: menu.slice(0, 12).map((m) => m.code),
});
function reset() {
  window.orderDesk?.reset();
  queue = [];
  resetMenu();
  contexts = [];
  layouts = [];
  $('#toast').classList.remove('show');
  mode = zone = seat = 0;
  menuOpen = false;
  table = 'A03';
  history = [];
  log = [];
  orders = { quick: blank('quick'), phone: blank('phone') };
  cat = '常用';
  query = '';
  seq = 1058;
  searchScroll = 0;
  layout = defaultLayout();
  previous = null;
  for (const [z, num] of [12, 4, 8].entries())
    for (let i = 1; i <= num; i++) {
      const id = 'ABC'[z] + String(i).padStart(2, '0');
      orders[id] = blank(id);
    }
  for (const [id, n, mins, state, codes] of [
    ['A01', 2, 26, '用餐中', ['D06', 'R01', 'B02']],
    ['A03', 4, 18, '用餐中', ['D18', 'D12', 'R01', 'A05', 'B01']],
    ['A04', 2, 43, '待结账', ['C12', 'S02', 'A05']],
    ['A06', 5, 36, '用餐中', ['D06', 'A01', 'R05', 'D15']],
    ['A08', 2, 12, '待送厨', ['R03', 'B01']],
    ['A10', 3, 51, '待结账', ['R01', 'D09', 'D18', 'A02']],
    ['A11', 4, 9, '用餐中', ['D04', 'D12', 'A01']],
    ['B02', 6, 28, '用餐中', ['D15', 'R05', 'S01']],
    ['C04', 2, 7, '待送厨', ['B02']],
  ]) {
    let o = orders[id];
    Object.assign(o, {
      n,
      mins,
      state,
      num: seq++,
      lines: codes.map((c, i) => line(c, i === 2 ? 0 : (i % n) + 1, state !== '待送厨')),
    });
    if (id === 'A03') {
      o.lines[0].mods = ['免葱'];
      o.lines[4].qty = 2;
    }
    log.unshift({
      id,
      num: o.num,
      t: '示例',
      msg: state === '待送厨' ? '已开桌，菜品待送厨' : '开桌并送厨 · ' + codes.join(' / '),
    });
  }
  phoneInfo = { phone: people[0].phone, name: people[0].name, wait: 20 };
  initPickup();
  render();
}
const total = (o) => sum(o.lines.map(amount));
const amount = (l) => l.qty * (l.unit + (rice[l.rice] || 0));
const desc = (l) => [l.rice, l.soup, ...l.mods, l.note].filter(Boolean).join(' · ');
const where = (o) =>
  ({ quick: '现场打包', reserve: '预约自取', web: '自营网页', phone: '电话自取' })[o.id] || o.id;
function record(o, msg) {
  o.num ??= seq++;
  log.unshift({ id: o.id, num: o.num, t: time(), msg });
}
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(timer);
  timer = setTimeout(() => el.classList.remove('show'), 2600);
}
function dialog(title, body, foot = '', wide = false) {
  modal.className = wide ? 'wide' : '';
  modal.innerHTML = `<header><h2 id="dialog-title">${title}</h2>${btn('close', icon('close'), 'icon', '', 'aria-label="关闭"')}</header><div class="body">${body}</div>${foot ? '<' + 'footer>' + foot + '</footer>' : ''}`;
  if (!modal.open) modal.showModal();
}
function close() {
  modal.close();
  modal.innerHTML = '';
}
function title(o) {
  return mode === 0 ? o.id + ' 桌' : where(o);
}
function render() {
  const o = current(),
    onFloor = !mode && !menuOpen;
  app.className = (layout.dense ? 'dense ' : '') + (layout.left ? 'left' : '');
  app.innerHTML = `<nav>
 <div class="brand">${icon('logo', 32)}<b>松庭</b></div>
 ${heads.map((x, i) => btn('switch', icon(['floor', 'fast', 'phone', 'bag'][i], 23) + x + (i === 3 ? '<sup>' + queue.length + '</sup>' : ''), mode === i ? 'active' : '', i)).join('')}
 ${btn('orders', icon('search', 23) + '订单')}
 ${btn('history', icon('receipt', 23) + '账单')}
 <div class="space"></div>${mode === 3 ? '' : btn('layout', icon('tune', 23) + '布局')}${btn('reset', icon('reset', 21) + '重置')}
 </nav><div class="top">
 <div class="row">${onFloor ? '<h1>堂食桌台</h1>' : mode === 0 ? btn('floor', icon('back') + '桌台', 'soft') + '<h1>' + o.id + ' 点餐</h1>' : mode === 1 ? '<h1>打包 · To Go</h1>' : mode === 3 ? '<h1>取餐台 · Pick Up</h1>' : '<h1>电话接单</h1>'}
 <button class="demo" data-act="lookup">查单 <span id="issueCount"></span></button></div>
 <div class="row info"><span class="shop">松庭小馆 · 01 号机</span><span id="clock">${time()}</span><span class="avatar">林</span><strong>林悦</strong></div></div>
 <main>${mode === 3 ? pickupMain() : onFloor ? floorView() : catalog(o)}</main><aside>${mode === 3 ? '' : ticket(o, onFloor)}</aside>`;
  window.orderDesk?.badge();
  if (mode === 3) return updatePickup();
  if (!onFloor) $('#products').scrollTop = searchScroll;
}
setInterval(() => {
  if ($('#clock')) $('#clock').textContent = time();
}, 10000);
const statusClass = (s) => ({ 用餐中: 'eating', 待结账: 'due', 待送厨: 'pending', '': 'idle' })[s];
function floorView() {
  const list = Object.values(orders).filter((o) => o.id[0] === 'ABC'[zone]);
  const available = list.filter((o) => !o.n).length;
  return `<div class="bar"><div class="seg">${sections.map((name, i) => btn('zone', name, zone === i ? 'active' : '', i)).join('')}</div>
 <span class="muted">${list.length} 桌<span class="dotsep">·</span>${sum(list.map((o) => o.n))} 位用餐</span></div>
 <div class="floor">
 <div class="legend">${['', '用餐中', '待送厨', '待结账'].map((s) => `<span class="${statusClass(s)}"><i></i>${s || '空闲'} <b>${s ? list.filter((o) => o.state === s).length : available}</b></span>`).join('')}</div>
 <div class="map z${zone}">${list
   .map((o, i) => {
     const cap = zone === 1 ? 8 : [2, 4, 4, 2, 4, 6, 6, 2, 2, 4, 4, 4][i];
     const cls =
       'desk ' + statusClass(o.state) + (o.id === table ? ' selected' : '') + (cap >= 6 ? ' round' : '');
     return btn(
       'table',
       `<span class="surface cap${cap}">
  <span class="chairs">${Array.from({ length: cap }, (_, j) => `<i style="--j:${j}"></i>`).join('')}</span>
  <b><i></i>${o.id}</b>
  <small>${o.n ? o.n + ' 位 · ' + o.mins + ' 分钟' : cap + ' 人桌'}</small>
  ${o.n ? '<strong>' + money(total(o)) + '</strong>' : ''}
  </span>`,
       cls,
       o.id,
       'aria-label="' + o.id + ' ' + (o.state || '空闲') + '" aria-pressed="' + (o.id === table) + '"',
     );
   })
   .join('')}</div>
 <div class="door"><span>入 口</span></div>
 </div>
 <div class="floorfoot"><span>${icon('seats')} ${available} 张空桌</span><span>${icon('people')} ${list.length - available} 桌已开</span></div>`;
}
function catalog(o) {
  return `${mode === 0 ? `<div class="seats">${Array.from({ length: o.n + 1 }, (_, i) => btn('seat', i ? '座 ' + i : '全桌共享', i === seat ? 'chosen' : '', i)).join('')}</div>` : mode === 2 ? caller() : reserveFields()}
 <div class="search"><label>${icon('search')}<input id="search" value="${escapeText(query)}" placeholder="菜号 / 中文 / English" aria-label="搜索菜品"><kbd>/</kbd></label>${btn('clear', '清除', 'soft')}</div>
 <div class="cats">${['常用', '全部', '午餐', '热菜', '饭面', '小吃', '汤羹', '饮品'].map((c) => btn('cat', (c === '常用' ? icon('star', 16) : '') + c, !query && cat === c ? 'chosen' : '', c)).join('')}</div>
 <div id="products">${products()}</div>`;
}
function results() {
  const q = query.trim().toLowerCase();
  return q
    ? menu.filter((m) => [m.code, m.cn, m.en].join(' ').toLowerCase().includes(q))
    : cat === '常用'
      ? layout.faves.map(dish)
      : menu.filter((m) => cat === '全部' || m.cat === cat);
}
function products() {
  return results().map(card).join('') || '<p class="muted">没有匹配的菜品</p>';
}
const patron = () => people.find((p) => p.phone === phoneInfo.phone);
function recent() {
  const p = patron();
  return p
    ? `<div class="recent"><div><b>上次点单</b>　${escapeText(p.last.map((c) => dish(c).cn).join('、'))}<small>${p.note}</small></div>${btn('repeat', '再来一单', 'soft')}</div>`
    : '';
}
function caller() {
  return `<div class="between calls"><b>${icon('phone', 17)} 来电信息</b>${btn('queue', icon('bag', 18) + '待取餐 · ' + queue.length, 'soft')}</div><div class="caller"><div class="row"><span class="call">${icon('phone', 21)}</span><input id="phone" ${current().lines.some((l) => l.sent) ? 'readonly' : ''} inputmode="tel" aria-label="电话号码" placeholder="电话号码" maxlength="14" value="${phoneInfo.phone}"><input id="name" ${current().lines.some((l) => l.sent) ? 'readonly' : ''} maxlength="25" aria-label="取餐姓名" placeholder="取餐姓名" value="${escapeText(phoneInfo.name)}">${btn('next', '切换来电', 'plain')}</div><div id="recent">${recent()}</div></div>`;
}
function ticket(o, onFloor) {
  const un = o.lines.filter((l) => !l.sent),
    paid = sum(o.paid.map((p) => p.value));
  const stamp = o.state ? `<span class="badge ${statusClass(o.state)}">${o.state}</span>` : '';
  return `<div class="tickethead"><div class="between"><h2>${title(o)} ${stamp}</h2>${btn('actions', icon('more', 25), 'icon', '', 'aria-label="订单操作"')}</div>
 <div class="meta">${o.num ? '#' + o.num : '新订单'} ${mode === 0 && o.n ? `<span>${icon('people', 17)}${o.n} 位</span><span>${icon('clock', 16)}${o.mins} 分钟</span>` : ''}
 ${btn('trace', icon('receipt', 16) + '记录', 'link')}</div></div>
 ${mode === 2 || (mode === 1 && reserve) ? `<div class="pickup"><b>预计取餐</b>${[15, 20, 30, 45].map((n) => btn('wait', n + '′', n === (mode === 2 ? phoneInfo : reservation).wait ? 'chosen' : '', n)).join('')}</div>` : ''}
 <div class="lines">${
   !o.lines.length
     ? `<div class="empty">${icon(mode === 0 ? 'seats' : 'bag', 42)}<b>${onFloor && !o.n ? '空闲桌台' : '还没有菜品'}</b><span>${onFloor && !o.n ? '选择人数后开始点餐' : onFloor ? '点击下方按钮开始点菜' : '点击菜品加单，点击明细改做法'}</span></div>`
     : [false, true]
         .map((sent) => {
           const ls = o.lines.map((l, i) => ({ ...l, i })).filter((l) => l.sent === sent);
           if (!ls.length) return '';
           return (
             `<div class="group">${sent ? icon('check', 15) + ' 已送厨' : '待送厨'} · ${sum(ls.map((l) => l.qty))} 份</div>` +
             ls
               .map((l) =>
                 btn(
                   'edit',
                   `<span class="qty">${l.qty}</span><span class="food">${escapeText(l.name)}<small>${[mode === 0 ? (l.s ? '座 ' + l.s : '共享') : '', escapeText(desc(l))].filter(Boolean).join(' · ')}</small></span><strong>${money(amount(l))}</strong>`,
                   'line',
                   l.i,
                 ),
               )
               .join('')
           );
         })
         .join('')
 }</div>
 <div class="bottom">${o.lines.length ? `<div class="between muted"><span>菜品共 ${sum(o.lines.map((l) => l.qty))} 份</span><span>${paid ? '已付 ' + money(paid) : '模拟 · 未含税'}</span></div><div class="between amount">${paid ? '剩余应收' : '应收金额'}<b>${money(total(o) - paid)}</b></div>` : ''}
 ${
   !mode && !o.n
     ? btn('open', icon('plus') + '开桌点餐', 'primary big full')
     : `<div class="buttons">${onFloor && !o.bills ? btn('menu', icon('plus') + '点菜', 'soft big') : !mode && !onFloor && !o.bills ? btn('floor', '返回桌台', 'soft big') : ''}
 ${mode === 1 && un.length ? btn('fastPay', '收款并送厨', 'primary big') : ''}
 ${mode === 2 && !un.length && o.lines.length ? btn('park', '放回取餐台', 'primary big') : ''}
 ${un.length ? btn('send', icon('send') + '送厨 (' + sum(un.map((l) => l.qty)) + ')', mode === 1 ? 'soft big' : 'primary big') : mode === 2 && o.lines.length ? '' : btn('pay', icon('card') + (o.pending ? '支付待查 · 查原交易' : o.bills ? '继续收款' : '结账'), 'primary big', '', o.lines.length ? '' : 'disabled')}
 </div>`
 }
 ${o.lines.length && !un.length && !o.bills && mode === 0 ? btn('split', icon('split', 18) + '分单结账', 'plain full') : ''}
 </div>`;
}
function go(id) {
  table = id;
  zone = 'ABC'.indexOf(id[0]);
  seat = 0;
  menuOpen = false;
  query = '';
  searchScroll = 0;
  render();
}
function change(modeIndex) {
  contexts[mode] = { seat, menuOpen, cat, query, searchScroll };
  layouts[mode] = { layout, previous };
  mode = modeIndex;
  ({ layout, previous } = layouts[mode] || { layout: defaultLayout(), previous: null });
  ({ seat, menuOpen, cat, query, searchScroll } = contexts[mode] || {
    seat: 0,
    menuOpen: false,
    cat: '常用',
    query: '',
    searchScroll: 0,
  });
  render();
}
function add(code) {
  const o = current();
  if (o.bills) return toast('分单收款中，请先完成结账');
  const l = line(code, seat);
  if (!available([...o.lines, l])) return;
  if (l.soup) {
    single = false;
    draft = l;
    draft.soup = '';
    edit = -1;
    return editor();
  }
  o.lines.push(l);
  o.state = '待送厨';
  record(o, '加菜 · ' + dish(code).cn);
  render();
}
function editor() {
  const l = draft,
    m = dish(l.code),
    before = current().lines[edit];
  function options(key, t, opts, value) {
    return `<label>${t}</label><div class="chips">${opts.map((x) => btn(key, x + (key === 'rice' && rice[x] ? ' +' + money(rice[x]) : ''), Array.isArray(value) ? (value.includes(x) ? 'chosen' : '') : value === x ? 'chosen' : '', x)).join('')}</div>`;
  }
  dialog(
    escapeText(l.name) + ' · ' + m.code,
    (l.sent ? '<p class="notice">已送厨。保存会记录变更并模拟通知厨房。</p>' : '') +
      (before?.qty > 1
        ? `<div class="chips"><span>原单 ${before.qty} 份</span>${btn('one', '改全部', single ? 'soft' : 'chosen', 0)}${btn('one', '只改一份', single ? 'chosen' : 'soft', 1)}</div>`
        : '') +
      (edit >= 0 && !mode
        ? options(
            'assign',
            '菜品归属',
            Array.from({ length: current().n + 1 }, (_, i) => (i ? '座 ' + i : '共享')),
            l.s ? '座 ' + l.s : '共享',
          )
        : '') +
      (l.rice
        ? options('rice', '主食 · 选一', Object.keys(rice), l.rice) +
          options('soup', '汤品 · 必选一项', ['蛋花汤', '酸辣汤'], l.soup)
        : '') +
      options('mod', '做法 · 可多选', ['免葱', '酱另放', '少辣', '加辣', '少油'], l.mods) +
      `<label for="note">备注</label><input id="note" maxlength="50" placeholder="补充厨房要求" value="${escapeText(l.note)}">
 <div class="between quantity" ${single ? 'style="display:none"' : ''}>${btn('qty', icon('minus'), 'soft', -1, 'aria-label="减少数量"')}<b>${l.qty} 份</b>${btn('qty', icon('plus'), 'soft', 1, 'aria-label="增加数量"')}</div>`,
    (edit >= 0 && !single
      ? btn('remove', l.sent ? '退菜' : '移除', 'danger') + btn('copy', '复制一份', 'soft')
      : '') +
      btn(
        'save',
        (edit < 0 ? '加入' : l.sent ? '确认改单' : '保存') + ' ' + money(amount(l)),
        'primary',
        '',
        l.rice && !l.soup ? 'disabled' : '',
      ),
  );
}
function actions() {
  const o = current(),
    lock = o.bills ? 'disabled' : '';
  dialog(
    title(o) + ' · 操作',
    `<div class="actions">
 ${!mode && o.n ? btn('transfer', '转桌 / 合桌', 'soft', '', lock) + btn('guests', '修改用餐人数', 'soft', '', lock) : ''}
 ${o.lines.length ? btn('clearDraft', '清除未送厨菜品', 'soft', '', o.lines.some((l) => !l.sent) ? '' : 'disabled') : ''}
 ${!mode && o.n && !o.lines.length ? btn('vacate', '释放空桌', 'soft') : ''}
 ${btn('trace', '查看操作记录', 'soft')}
 ${btn('history', '已结账单 / 补小费', 'soft')}</div>`,
  );
}
function trace(num) {
  const rows = log.filter((e) => num === e.num);
  dialog(
    '操作记录' + (num ? ' · #' + num : ''),
    `<div class="muted">林悦 · 01 号机 · 本次模拟</div>` +
      rows.map((e) => `<div class="event"><time>${e.t}</time>${escapeText(e.msg)}</div>`).join('') ||
      '暂无记录',
    btn('close', '完成', 'primary'),
  );
  if (!rows.length) modal.querySelector('.body').insertAdjacentHTML('beforeend', '<p>暂无操作</p>');
}
function send() {
  const o = current(),
    ls = o.lines.filter((l) => !l.sent);
  if (mode === 2 && (!phoneInfo.name.trim() || phoneInfo.phone.length !== 10))
    return toast('请填写姓名和 10 位模拟号码');
  if (!ls.length || !available(ls)) return;
  if (
    mode === 1 &&
    reserve &&
    (!reservation.name.trim() || (reservation.phone && reservation.phone.length !== 4))
  )
    return toast('填写取餐名，尾号可留空或填四位');
  dialog(
    '核对送厨 · ' + title(o),
    (mode === 2
      ? `<p class="notice">${escapeText(phoneInfo.name)} · ${phoneInfo.phone} · ${phoneInfo.wait} 分钟后自取</p>`
      : mode === 1 && reserve
        ? `<p class="notice">${escapeText(reservation.name)} · ${reservation.wait} 分钟后取餐</p>`
        : '') +
      ls
        .map(
          (l) =>
            `<div class="summary"><b>${l.qty} × ${escapeText(l.name)}</b><span>${!mode ? (l.s ? '座 ' + l.s : '全桌共享') : ''}</span><small>${escapeText(desc(l))}</small></div>`,
        )
        .join(''),
    btn('close', '返回修改', 'soft') + btn('sent', mode ? '送厨并加入取餐台' : '确认送厨', 'primary'),
  );
}
function allocate(amt, n) {
  return Array.from({ length: n }, (_, i) => Math.floor(amt / n) + (i < amt % n ? 1 : 0));
}
function divide(method) {
  const o = current(),
    whole = total(o);
  let values, labels;
  if (method === 'seat') {
    values = allocate(sum(o.lines.filter((l) => !l.s).map(amount)), o.n);
    o.lines.filter((l) => l.s).forEach((l) => (values[l.s - 1] += amount(l)));
    labels = values.map((_, i) => '座 ' + (i + 1));
  } else {
    values = allocate(whole, +method);
    labels = values.map((_, i) => (values.length === 1 ? '整单' : '账单 ' + (i + 1)));
  }
  payment = values.map((v, i) => ({ value: v, label: labels[i] })).filter((p) => p.value);
  dialog(
    '分单结账',
    `<p class="muted">按座分单时，共享菜由全部座位均摊。余分按座号顺序分配。</p>
 <div class="chips">${['seat', '2', '3', '4'].map((x) => btn('divide', x === 'seat' ? '按座分' : '均分 ' + x, method === x ? 'chosen' : '', x)).join('')}</div>` +
      payment
        .map((p) => `<div class="event between">${p.label} <strong>${money(p.value)}</strong></div>`)
        .join(''),
    btn('byItem', '按菜分摊', 'soft') + btn('startPay', '开始收款 · ' + money(whole), 'primary'),
  );
}
function checkout() {
  const o = current();
  if (o.pending) return tender.review(o);
  const p = o.bills[o.paid.length];
  dialog(
    '收款 · ' + title(o),
    `<div class="paytotal">${p.label} · ${o.paid.length + 1} / ${o.bills.length}<b>${money(p.value)}</b><small>模拟交易，不会发起真实扣款</small></div>
 ${tender.options(o,p)}`,
    (o.paid.length ? '' : btn('cancelPay', o.bills.length === 1 ? '取消收款' : '取消分单', 'plain')) +
      btn('close', '稍后收款', 'soft'),
  );
}
function charge(kind, fast = false, ref = '') {
  const o = current(),
    p = o.bills[o.paid.length];
  if (o.pending || !p || (kind === '刷卡' && tender.busy())) return;
  ref ||= tender.reference();
  o.paid.push({ ...p, kind, tip: 0, ref });
  record(o, ref + ' · ' + p.label + ' · ' + kind + ' ' + money(p.value));
  if (fast) {
    record(
      o,
      '收款后送厨 · ' +
        o.lines
          .filter((l) => !l.sent)
          .map((l) => l.name + ' × ' + l.qty)
          .join('、'),
    );
    o.lines.forEach((l) => (l.sent = true));
  }
  if (o.bills.length > o.paid.length) {
    render();
    checkout();
    return;
  }
  history.unshift(o);
  if (mode) park();
  else orders[o.id] = blank(o.id);
  if (mode === 2) phoneInfo = { phone: '', name: '', wait: 20 };
  close();
  seat = 0;
  menuOpen = false;
  query = '';
  render();
  toast(
    (fast ? '#' + o.num + ' 已加入取餐台 · ' : '') +
      '已结清 ' +
      money(total(o)) +
      (o.paid.some((p) => p.kind === '刷卡') ? ' · 可在账单中补小费' : ''),
  );
}
function bills() {
  dialog(
    '已结账单 · 本次模拟',
    history.length
      ? history
          .map(
            (o, i) => `<section class="bill">
 <div class="between"><b>${where(o)} · #${o.num}</b>${btn('billLog', '记录', 'link', o.num)}</div>
 <p>${escapeText(o.lines.map((l) => l.name + ' × ' + l.qty).join('、'))}</p>
 ${o.paid.map((p, j) => tender.receipt(p,i+'-'+j)).join('')}</section>`,
          )
          .join('')
      : '<p class="muted">本次还没有结账。模拟刷卡后，可在这里补小费。</p>',
    btn('close', '完成', 'primary'),
  );
}
function settings() {
  const opts = [
    ['dense', '紧凑菜品网格', '标准', '紧凑'],
    ['en', '显示菜品英文', '关闭', '开启'],
    ['left', '订单栏位置', '右侧', '左侧'],
  ];
  dialog(
    heads[mode] + ' · 终端布局',
    `<div class="hint">${icon('ai', 23)}<div><b>AI 布局建议 · 模拟</b><small>${['堂食保留双语大按钮，常用菜以热菜优先。', '快餐优先显示午餐和饮品，使用紧凑网格。', '电话接单保留双语，优先显示午餐和小吃。'][mode]}</small></div>${btn('suggest', '预览建议', 'soft')}</div>
 <div class="chips templates">${['标准双语', '紧凑中文', '左侧订单'].map((t, i) => btn('template', t, 'soft', i)).join('')}</div>
 <div class="mini ${preview.left ? 'flip' : ''}"><div>${preview.faves
   .slice(0, preview.dense ? 10 : 6)
   .map(
     (c) =>
       `<span>${escapeText(dish(c).cn)}${preview.en ? '<small>' + escapeText(dish(c).en) + '</small>' : ''}</span>`,
   )
   .join('')}</div><b>订单</b></div>
 ${opts.map(([k, t, no, yes]) => `<div class="between setting">${t}${btn('toggle', preview[k] ? yes : no, preview[k] ? 'chosen' : 'soft', k)}</div>`).join('')}
 <label>常用菜排序 · 拖动排序或点击置顶</label><div class="chips">${preview.faves.map((c) => btn('pin', escapeText(dish(c).cn), preview.faves[0] === c ? 'chosen' : '', c, 'draggable="true"')).join('')}</div>`,
    (previous ? btn('undoLayout', '撤回上次', 'plain') : '') +
      btn('close', '取消', 'soft') +
      btn('apply', '应用到' + heads[mode], 'primary'),
    true,
  );
  modal.querySelector('.mini>div').style.gridTemplateColumns =
    'repeat(' + (preview.dense ? 5 : 3) + ',1fr)';
}
function ask(title, msg, action, label, v = '') {
  dialog(
    title,
    '<p>' + escapeText(msg) + '</p>',
    btn('close', '取消', 'soft') + btn(action, label, 'primary', v),
  );
}
function move(id) {
  const o = current(),
    t = orders[id];
  if (!t.n) {
    orders[id] = { ...o, id };
    record(orders[id], '从 ' + table + ' 转入');
  } else {
    t.lines.push(...o.lines.map((l) => ({ ...l, s: l.s ? l.s + t.n : 0 })));
    t.n += o.n;
    t.state = t.lines.some((l) => !l.sent) ? '待送厨' : '用餐中';
    record(t, '合并 ' + table + ' #' + o.num + ' · 已送厨项目不重复出单');
    log = log.map((e) => (e.num === o.num ? { ...e, num: t.num, msg: '原 ' + table + ' · ' + e.msg } : e));
  }
  orders[table] = blank(table);
  close();
  go(id);
  toast('桌台已更新');
}
document.addEventListener('input', (e) => {
  const { id, value } = e.target;
  if (id === 'search') {
    query = value;
    $('#products').innerHTML = products();
    $('#products').scrollTop = 0;
    document
      .querySelectorAll('.cats button')
      .forEach((b) => b.classList.toggle('chosen', !query && cat === b.dataset.v));
  }
  if (id === 'note') draft.note = value;
  if (id === 'phone') {
    phoneInfo.phone = value.replace(/\D/g, '').slice(0, 10);
    e.target.value = phoneInfo.phone;
    phoneInfo.name = patron()?.name || '';
    $('#name').value = phoneInfo.name;
    $('#recent').innerHTML = recent();
  }
  if (id === 'name') phoneInfo.name = value;
});
document.addEventListener('keydown', (e) => {
  if (document.querySelector('#desk[open]')) return;
  if (modal.open) return;
  if (e.target.id === 'search') {
    if (e.key === 'Enter' && results().length === 1) {
      const c = results()[0].code;
      query = '';
      add(c);
    }
    if (e.key === 'Escape') {
      query = '';
      render();
    }
  } else if (e.key === '/' && $('#search')) {
    e.preventDefault();
    $('#search').focus();
  }
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  const { act: a, v } = b.dataset;
  const o = current(),
    n = Number(v);
  if ($('#products')) searchScroll = $('#products').scrollTop;
  if (a === 'close') return close();
  if (tender.actions.includes(a)) return tender.handle(a,v);
  if ((a === 'fastCharge' && v === '刷卡' || a === 'pickCard') && tender.busy()) return toast('01 号设备有待查交易，请先查原交易');
  if (a === 'orders' || a === 'lookup') return window.orderDesk.open(a === 'lookup');
  if (a === 'switch') {
    window.scrollTo(0, 0);
    return change(n);
  }
  if (
    [
      'manage',
      'listing',
      'listYes',
      'stockSave',
      'stockClear',
      'stockZero',
      'editMenu',
      'menuSave',
    ].includes(a)
  )
    return menuAction(a, v);
  if (
    [
      'recall',
      'pick',
      'queue',
      'pickClear',
      'pickFilter',
      'fulfill',
      'newPickup',
      'ready',
      'collect',
      'pickCash',
      'pickCard',
      'hand',
      'delivered',
    ].includes(a)
  )
    return pickAction(a, v);
  if (a === 'zone') return go('ABC'[n] + '01');
  if (a === 'table') {
    if (table !== v) {
      go(v);
      if (innerWidth <= 700) $('aside').scrollIntoView({ block: 'start' });
      return;
    }
    if (o.n && !o.bills) menuOpen = true;
    else if (o.bills) return checkout();
    else return actionsOpen();
  }
  if (a === 'seat') seat = n;
  if (a === 'menu') menuOpen = true;
  if (a === 'floor') {
    menuOpen = false;
    seat = 0;
  }
  if (a === 'cat' || a === 'clear') {
    cat = v || '常用';
    query = '';
    searchScroll = 0;
  }
  if (a === 'item') return add(v);
  if (a === 'actions') return actions();
  if (a === 'open' || a === 'guests') return actionsOpen();
  if (a === 'trace') return trace(o.num);
  if (a === 'billLog') return trace(n);
  if (a === 'vacate') {
    record(o, '释放空桌');
    orders[table] = blank(table);
    menuOpen = false;
  }
  if (a === 'clearDraft') return ask('清除未送厨菜品', '已送厨菜品将保留。', 'clearYes', '确认清除');
  if (a === 'clearYes') {
    o.lines = o.lines.filter((l) => l.sent);
    o.state = o.lines.length ? (mode ? '待结账' : '用餐中') : o.n ? '待送厨' : '';
    record(o, '清除未送厨菜品');
    if (!o.lines.length && mode) orders[o.id] = blank(o.id);
  }
  if (a === 'transfer') {
    return dialog(
      '选择目标桌台',
      '<p>空桌可转入，已开桌可合并。已进入收款的桌台不可选。</p><div class="chips">' +
        Object.values(orders)
          .filter((t) => !['phone', 'reserve', 'quick', table].includes(t.id))
          .map((t) =>
            btn(
              'selectDesk',
              t.id + ' · ' + (t.n ? '合桌' : '转桌'),
              t.n ? 'chosen' : 'soft',
              t.id,
              t.bills || t.n + o.n > 16 ? 'disabled' : '',
            ),
          )
          .join('') +
        '</div>',
    );
  }
  if (a === 'selectDesk')
    return ask(
      '确认' + (orders[v].n ? '合桌' : '转桌'),
      table + ' → ' + v + '。原桌将释放，保留已送厨标记。',
      'move',
      '确认',
      v,
    );
  if (a === 'move') return move(v);
  if (a === 'openN') {
    record(o, (o.n ? '修改人数' : '开桌') + ' · ' + n + ' 位');
    o.n = n;
    seat = 0;
    menuOpen = true;
    o.state = o.lines.length ? o.state : '待送厨';
  }
  if (a === 'next') {
    if (o.lines.length)
      return dialog(
        '当前有未完成的电话单',
        '请先完成本单，或清除尚未送厨的菜品。',
        btn('close', '知道了', 'primary'),
      );
    const p = patron() === people[0] ? people[1] : people[0];
    phoneInfo = { phone: p.phone, name: p.name, wait: 20 };
  }
  if (a === 'wait') {
    (mode === 2 ? phoneInfo : reservation).wait = n;
    if (mode === 2) delete phoneInfo.due;
    if (o.lines.length) record(o, '取餐时间调整为 ' + n + ' 分钟');
  }
  if (a === 'repeat') {
    if (o.lines.length)
      return dialog('当前已有菜品', '请先核对当前订单，避免重复加菜。', btn('close', '知道了', 'primary'));
    const p = patron();
    const repeat = p.last.map((c) => line(c));
    if (!available(repeat)) return;
    o.lines = repeat;
    o.lines[p === people[0] ? 0 : 1].mods = p === people[0] ? ['免葱', '酱另放'] : ['少辣'];
    record(o, '复用历史菜品，按当前价格试算');
    o.state = '待送厨';
    toast('已带入上次点单，请与客人核对');
  }
  if (a === 'edit') {
    if (o.bills) return toast('收款中，菜品已锁定');
    single = false;
    edit = n;
    draft = structuredClone(o.lines[n]);
    return editor();
  }
  if (a === 'one') {
    single = !!n;
    draft.qty = single ? 1 : o.lines[edit].qty;
    return editor();
  }
  if (a === 'assign') {
    draft.s = Number(v.split(' ')[1]) || 0;
    return editor();
  }
  if (['soup', 'rice', 'mod', 'qty'].includes(a)) {
    if (a === 'mod') {
      if (draft.mods.includes(v)) draft.mods = draft.mods.filter((x) => x !== v);
      else {
        if (v.endsWith('辣')) draft.mods = draft.mods.filter((x) => !x.endsWith('辣'));
        draft.mods.push(v);
      }
    } else if (a === 'qty') draft.qty = Math.min(20, Math.max(1, draft.qty + n));
    else draft[a] = v;
    return editor();
  }
  if (a === 'remove')
    return ask(
      draft.sent ? '确认退菜' : '移除菜品',
      draft.name + (draft.sent ? ' · 将记录退菜并模拟通知厨房。' : ' × ' + draft.qty),
      'removeYes',
      '确定',
    );
  if (a === 'removeYes') {
    const old = o.lines.splice(edit, 1)[0];
    record(o, (old.sent ? '退菜' : '移除') + ' · ' + old.name + ' × ' + old.qty);
    if (!o.lines.length && mode) orders[o.id] = blank(o.id);
  }
  if (a === 'copy' || a === 'save') {
    const d = dish(draft.code),
      old = o.lines[edit],
      before = old ? desc(old) : '';
    if (a === 'copy') {
      draft = { ...draft, name: d.cn, unit: d.price, sent: false, qty: 1 };
      edit = -1;
    }
    if (!draft.sent) {
      const others = o.lines.filter((l, i) => i !== edit);
      if (single) others.push({ ...old, qty: old.qty - 1 });
      if (!available([...others, draft])) return;
    } else if (
      !single &&
      draft.qty > old.qty &&
      !available([{ code: d.code, qty: draft.qty - old.qty }], true)
    )
      return;
    if (single) {
      old.qty--;
      o.lines.splice(edit + 1, 0, draft);
    } else if (edit < 0) o.lines.push(draft);
    else o.lines[edit] = draft;
    record(
      o,
      (edit < 0 ? '加菜' : single ? '仅改单份' : '改单') +
        ' · ' +
        draft.name +
        ' ' +
        (edit >= 0 ? (single ? 1 : old.qty) + ' 份 ' + before + ' → ' : '') +
        draft.qty +
        ' 份 ' +
        desc(draft) +
        ' ' +
        money(amount(draft)),
    );
    if (draft.sent) toast('变更已模拟通知厨房');
  }
  if (['removeYes', 'copy', 'save'].includes(a))
    o.state = o.lines.some((l) => !l.sent) || !o.lines.length ? '待送厨' : mode ? '待结账' : '用餐中';
  if (a === 'send') return send();
  if (a === 'park') {
    park();
    render();
    return toast('已放回取餐台');
  }
  if (a === 'fastPay') {
    if (!available(o.lines)) return;
    if (reserve && (!reservation.name.trim() || (reservation.phone && reservation.phone.length !== 4)))
      return toast('填写取餐名，尾号可留空或填四位');
    return dialog(
      where(o) + ' · 收款并送厨',
      `<div class="paytotal">${sum(o.lines.map((l) => l.qty))} 份 · 未含税<b>${money(total(o))}</b><small>模拟收款成功后，只发送未送厨的菜品</small></div><div class="actions">${btn('fastCharge', icon('card') + '刷卡并送厨', 'primary', '刷卡')}${btn('fastCharge', icon('cash') + '现金收齐并送厨', 'soft', '现金')}</div>`,
      btn('close', '返回修改', 'soft'),
    );
  }
  if (a === 'fastCharge') {
    if (!available(o.lines, true)) return;
    o.bills = [{ label: '整单', value: total(o) }];
    return charge(v, true);
  }
  if (a === 'sent') {
    if (!available(o.lines, true)) return;
    if (mode === 2) o.note = phoneInfo.name + ' · ' + phoneInfo.wait + ' 分钟后取餐';
    record(
      o,
      '送厨 · ' +
        o.lines
          .filter((l) => !l.sent)
          .map((l) => l.name + ' × ' + l.qty)
          .join('、') +
        (o.note ? ' · ' + o.note : ''),
    );
    o.lines.forEach((l) => (l.sent = true));
    o.state = mode ? '待结账' : '用餐中';
    toast('已模拟送厨，未重复发送旧菜品');
    menuOpen = false;
    seat = 0;
    if (mode) {
      park();
      toast('已送厨 · #' + o.num + ' 已加入取餐台');
    }
  }
  if (a === 'split' || a === 'divide') return divide(v || 'seat');
  if (a === 'pay' || a === 'startPay') {
    o.bills ??= a === 'startPay' ? payment : [{ label: '整单', value: total(o) }];
    o.state = '待结账';
    render();
    return checkout();
  }
  if (a === 'cancelPay') {
    o.bills = null;
    if (mode === 0) o.state = '用餐中';
  }
  if (a === 'charge') return tender.collect(v, false);
  if (a === 'history') return bills();
  if (a === 'tip' || a === 'tipYes') {
    const [i, j] = v.split('-'),
      h = history[i],
      p = h.paid[j];
    if (a === 'tip')
      return dialog(
        '卡款 ' + money(p.value) + ' · ' + p.label,
        '<label for="tip">小费金额（美元）</label><input id="tip" type="number" min="0" step="0.01" value="' +
          (p.tip / 100).toFixed(2) +
          '"><small id="tiperror"></small>',
        btn('history', '取消', 'soft') + btn('tipYes', '确认小费', 'primary', v),
      );
    const x = $('#tip');
    if (!x.value || !x.checkValidity() || x.valueAsNumber > 9999) {
      $('#tiperror').textContent = '请输入 0 至 9999，最多两位小数';
      return;
    }
    const prev = p.tip;
    p.tip = Math.round(x.valueAsNumber * 100);
    record(h, p.label + ' 小费 ' + money(prev) + ' → ' + money(p.tip));
    return bills();
  }
  if (a === 'layout') {
    preview = structuredClone(layout);
    return settings();
  }
  if (a === 'suggest') {
    preview.dense = mode === 1;
    preview.en = mode !== 1;
    const types = [['热菜'], ['午餐', '饮品'], ['午餐', '小吃']][mode];
    preview.faves = menu
      .slice()
      .sort((x, y) => Number(types.includes(y.cat)) - Number(types.includes(x.cat)))
      .slice(0, 12)
      .map((m) => m.code);
    return settings();
  }
  if (a === 'template') {
    Object.assign(preview, { left: n === 2, dense: n === 1, en: n !== 1 });
    return settings();
  }
  if (a === 'pin') {
    preview.faves = [v, ...preview.faves.filter((c) => c !== v)];
    return settings();
  }
  if (a === 'toggle') {
    preview[v] = !preview[v];
    return settings();
  }
  if (a === 'apply') {
    previous = layout;
    layout = preview;
    cat = '常用';
    query = '';
    toast(heads[mode] + '布局已应用');
  }
  if (a === 'undoLayout') {
    layout = previous;
    previous = null;
    toast('已撤回上次布局');
  }
  if (a === 'reset') return ask('重置演示', '所有操作和布局将恢复到示例状态。', 'resetYes', '确认重置');
  if (a === 'resetYes') {
    close();
    return reset();
  }
  close();
  render();
  if (['menu', 'openN', 'floor'].includes(a)) window.scrollTo(0, 0);
});
modal.addEventListener('dragstart', (e) => {
  const pin = e.target.closest('[data-act=pin]');
  if (pin) e.dataTransfer.setData('text/plain', pin.dataset.v);
});
modal.addEventListener('dragover', (e) => {
  if (e.target.closest('[data-act=pin]')) e.preventDefault();
});
modal.addEventListener('drop', (e) => {
  const pin = e.target.closest('[data-act=pin]');
  if (!pin) return;
  e.preventDefault();
  const from = preview.faves.indexOf(e.dataTransfer.getData('text/plain')),
    to = preview.faves.indexOf(pin.dataset.v);
  if (from >= 0 && from !== to) {
    preview.faves.splice(to, 0, ...preview.faves.splice(from, 1));
    settings();
  }
});
function actionsOpen() {
  const o = current(),
    min = Math.max(1, ...o.lines.map((l) => l.s));
  dialog(
    o.id + (o.n ? ' · 修改人数' : ' · 开桌'),
    '<p class="muted">选择用餐人数</p><div class="chips">' +
      Array.from({ length: Math.max(o.n, 8) }, (_, i) =>
        btn(
          'openN',
          i + 1 + ' 位',
          i + 1 === o.n ? 'chosen' : 'soft',
          i + 1,
          i + 1 < min ? 'disabled' : '',
        ),
      ).join('') +
      '</div>',
  );
}
reset();
if (['#quick', '#togo'].includes(location.hash)) change(1);
if (location.hash === '#pickup') change(3);
if (location.hash === '#phone') change(2);
