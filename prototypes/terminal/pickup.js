'use strict';
// A kitchen can finish a ticket before or after it is paid.
let selectedOrder, pickupQuery, pickupFilter, reserve, reservation;
function initPickup() {
  reserve = false;
  reservation = { name: '', phone: '', wait: 20 };
  orders.reserve = blank('reserve');
  pickupQuery = '';
  pickupFilter = '全部';
  selectedOrder = null;
  for (const [num, name, tail, ready, paid, wait, codes] of [
    [1051, 'Jason Wu', '0286', true, true, 0, ['D18', 'R01', 'B02']],
    [1052, 'Sophie Lee', '0169', false, false, 12, ['C08', 'A05']],
  ]) {
    const o = blank('web');
    o.num = num;
    o.lines = codes.map((c) => line(c, 0, true));
    if (paid) o.paid.push({ kind: '网页预付', value: total(o), tip: 0, label: '整单' });
    queue.push({ o, info: { name, phone: tail }, ready, due: Date.now() + wait * 60000 });
    if (paid) history.push(o);
    record(o, '自营网页 · 已接单并送厨' + (paid ? ' · 已预付' : ' · 到店付款'));
  }
}
function reserveFields() {
  return `<div class="toGo"><div class="seg">${btn('fulfill', '立即打包', reserve ? '' : 'active', 'now')}${btn('fulfill', '预约自取', reserve ? 'active' : '', 'later')}</div>${reserve ? `<input id="booking" maxlength="24" aria-label="取餐名" placeholder="取餐名 · 必填" value="${escapeText(reservation.name)}"><input id="tail" maxlength="4" inputmode="numeric" aria-label="电话尾号" placeholder="尾号 · 可选" value="${reservation.phone}">` : '<span class="muted">按单号叫号 · 现场等餐</span>'}</div>`;
}
function startPickup() {
  reserve = true;
  pickupFilter = '全部';
  pickupQuery = '';
  change(1);
  window.scrollTo(0, 0);
}
function park() {
  const o = current(),
    info =
      mode === 2 ? phoneInfo : reserve ? reservation : { name: '柜台 · #' + o.num, phone: '', wait: 10 };
  record(o, '加入取餐台 · ' + info.name);
  queue.unshift({ o, info: { ...info }, ready: false, due: info.due ?? Date.now() + info.wait * 60000 });
  selectedOrder = o.num;
  pickupFilter = '全部';
  pickupQuery = '';
  if (mode === 2) phoneInfo = { name: '', phone: '', wait: 20 };
  else if (reserve) reservation = { name: '', phone: '', wait: 20 };
  orders[o.id] = blank(o.id);
  query = '';
  cat = '常用';
  searchScroll = 0;
}
const isPaid = (q) => q.o.paid.length > 0;
const dueTime = (q) => new Date(q.due).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const source = (q) => ({ quick: '现场打包', phone: '电话', reserve: '柜台预约', web: '自营网页' })[q.o.id];
function pickupList() {
  const q = pickupQuery.trim().toLowerCase();
  return queue
    .filter(
      (t) =>
        [t.info.name, '#' + t.o.num, t.info.phone.slice(-4), source(t)].some((s) =>
          s.toLowerCase().includes(q),
        ) &&
        (pickupFilter === '全部' ||
          (pickupFilter === '待收款' && !isPaid(t)) ||
          pickupFilter === (t.ready ? '可取餐' : '制作中')),
    )
    .sort((a, b) => a.due - b.due);
}
function pickupMain() {
  return `<div class="between"><div class="muted">${queue.length} 笔待交付 · ${queue.filter((q) => q.ready).length} 笔可取餐</div>${btn('newPickup', icon('plus') + '新建自取单', 'primary')}</div>
 <div class="search"><label>${icon('search')}<input id="pickSearch" value="${escapeText(pickupQuery)}" placeholder="取餐名 / 单号 / 电话尾号 / 来源" aria-label="查找取餐单"></label>${btn('pickClear', '清除', 'soft')}</div>
 <div class="cats">${['全部', '制作中', '可取餐', '待收款'].map((x) => btn('pickFilter', x, pickupFilter === x ? 'chosen' : '', x)).join('')}</div>
 <div id="pickList"></div>`;
}
function updatePickup() {
  const visible = pickupList();
  const t = visible.find((q) => q.o.num === selectedOrder) || visible[0];
  selectedOrder = t?.o.num;
  $('#pickList').innerHTML =
    visible
      .map((q) =>
        btn(
          'pick',
          `<span><b>#${q.o.num}</b><small>${source(q)}</small></span>
 <span><b>${escapeText(q.info.name)}</b><small>${q.info.phone ? '尾号 ' + q.info.phone.slice(-4) + ' · ' : ''}${sum(q.o.lines.map((l) => l.qty))} 份</small></span>
 <span><b>${dueTime(q)}</b><small>预计取餐</small></span>
 <span class="badge ${q.ready ? 'eating' : 'pending'}">${q.ready ? '可取餐' : '制作中'}</span>
 <span><strong>${money(total(q.o))}</strong><small class="${isPaid(q) ? 'ok' : 'unpaid'}">${isPaid(q) ? '已付款' : '待收款'}</small></span>`,
          'pickRow ' + (q === t ? 'selected' : ''),
          q.o.num,
        ),
      )
      .join('') || '<p class="muted">没有符合条件的取餐单</p>';
  const side = $('aside');
  if (!t) {
    side.innerHTML = '<div class="empty">选择一张取餐单查看明细</div>';
    return;
  }
  const { o, info } = t;
  side.innerHTML = `<div class="tickethead"><div class="between"><h2>#${o.num} <span class="badge ${t.ready ? 'eating' : 'pending'}">${t.ready ? '可取餐' : '制作中'}</span></h2>${btn('billLog', '记录', 'link', o.num)}</div><h3>${escapeText(info.name)}</h3><small>${source(t)} · ${info.phone ? '尾号 ' + info.phone.slice(-4) + ' · ' : ''}预计 ${dueTime(t)} 取餐</small></div>
 <div class="lines">${o.lines.map((l) => `<div class="line"><span class="qty">${l.qty}</span><span class="food">${escapeText(l.name)}<small>${escapeText(desc(l))}</small></span><strong>${money(amount(l))}</strong></div>`).join('')}</div>
 <div class="bottom"><div class="between amount"><span class="${isPaid(t) ? 'ok' : 'unpaid'}">${isPaid(t) ? o.paid[0].kind + ' · 已付' : '待收款'}</span><b>${money(total(o))}</b></div><div class="dispatch">
 ${!isPaid(t) && !t.ready && o.id === 'phone' ? btn('recall', '调回电话单修改', 'plain', o.num) : ''}
 ${!t.ready ? btn('ready', icon('check') + '标记已出齐', 'soft big', o.num) : ''}
 ${!isPaid(t) ? btn('collect', icon('card') + '收款', 'primary big', o.num) : ''}
 ${t.ready && isPaid(t) ? btn('hand', icon('bag') + '核对并交付', 'primary big', o.num) : ''}</div></div>`;
}
function pickAction(a, v) {
  if (a === 'queue') return change(3);
  if (a === 'newPickup') return startPickup();
  if (a === 'fulfill') {
    reserve = v === 'later';
    return render();
  }
  if (a === 'pickFilter') {
    pickupFilter = v;
    return updatePickup();
  }
  if (a === 'pickClear') {
    pickupFilter = '全部';
    pickupQuery = '';
    return render();
  }
  const i = queue.findIndex((t) => t.o.num === Number(v)),
    t = queue[i];
  if (!t) return;
  const { o, info } = t;
  if (a === 'pick') {
    selectedOrder = o.num;
    updatePickup();
    if (innerWidth <= 700) $('aside').scrollIntoView();
    return;
  }
  if (a === 'recall' && !isPaid(t) && !t.ready && o.id === 'phone') {
    if (orders.phone.lines.length) return toast('请先完成当前电话单');
    queue.splice(i, 1);
    orders.phone = o;
    phoneInfo = { ...info, due: t.due };
    record(o, '从取餐台调回修改');
    return change(2);
  }
  if (a === 'ready') {
    pickupFilter = '全部';
    t.ready = true;
    record(o, '菜品已出齐');
  }
  if (a === 'collect' && !isPaid(t))
    return dialog(
      '取餐收款 · #' + o.num,
      `<div class="paytotal">${escapeText(info.name)}<b>${money(total(o))}</b><small>模拟收款，收款后仍需核对交付</small></div>`,
      btn('pickCash', '现金收齐', 'soft', v) + btn('pickCard', '刷卡', 'primary', v),
    );
  if ((a === 'pickCash' || a === 'pickCard') && !isPaid(t)) {
    const kind = a === 'pickCash' ? '现金' : '刷卡';
    o.paid.push({ kind, value: total(o), label: '整单', tip: 0 });
    record(o, kind + ' · ' + money(total(o)));
    history.unshift(o);
    pickupFilter = '全部';
    toast('收款成功 · 交付后才会移出取餐台');
  }
  if (a === 'hand' && isPaid(t) && t.ready)
    return ask(
      '核对取餐 · #' + o.num,
      info.name +
        (info.phone ? ' · 尾号 ' + info.phone.slice(-4) : '') +
        ' · ' +
        sum(o.lines.map((l) => l.qty)) +
        ' 份 · 已付款',
      'delivered',
      '确认交付',
      v,
    );
  if (a === 'delivered' && isPaid(t) && t.ready) {
    record(o, '核对完成，已交付');
    queue.splice(i, 1);
    if (!history.includes(o)) history.unshift(o);
    toast('#' + o.num + ' 已交付');
    pickupQuery = '';
    pickupFilter = '全部';
  }
  close();
  render();
}
document.addEventListener('input', (e) => {
  if (e.target.id === 'booking') reservation.name = e.target.value;
  if (e.target.id === 'tail')
    reservation.phone = e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);
  if (e.target.id === 'pickSearch') {
    pickupQuery = e.target.value;
    updatePickup();
  }
});
