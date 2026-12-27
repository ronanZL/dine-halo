'use strict';
const originalMenu = structuredClone(menu);
let menuEvents;
function resetMenu() {
  menu.splice(0, menu.length, ...structuredClone(originalMenu));
  menuEvents = [];
  for (const m of menu) {
    m.listed = true;
    m.left = { C12: 8, D18: 3, A05: 12, D09: 0, C08: 6 }[m.code] ?? null;
  }
}
function statusText(m) {
  return !m.listed
    ? '已下架'
    : m.left === 0
      ? '已售罄'
      : m.left === null
        ? '不限量'
        : '余 ' + m.left + ' 份';
}
function changeMenu(m, text) {
  menuEvents.unshift({ code: m.code, t: time(), msg: text });
}
function card(m) {
  const blocked = !m.listed || m.left === 0;
  const note =
    m.left === null && m.listed
      ? ''
      : `<small class="balance ${blocked ? 'out' : m.left <= 3 ? 'low' : ''}">${statusText(m)}</small>`;
  return `<div class="itemCard ${blocked ? 'paused' : ''}">${btn('item', `<span class="code">${m.code}${m.tag ? '<em>' + m.tag + '</em>' : ''}</span><b>${escapeText(m.cn)}</b>${layout.en ? '<small>' + escapeText(m.en) + '</small>' : ''}<span class="price"><strong>${money(m.price)}</strong>${note}</span>`, 'product c' + m.cat, m.code, blocked ? 'disabled' : '')}
 ${btn('manage', icon('more', 20), 'manage', m.code, 'aria-label="' + m.code + ' 库存与菜单" title="库存与菜单"')}</div>`;
}
function manage(m) {
  dialog(
    escapeText(m.cn) + ' · ' + m.code,
    `<div class="between stockHeader"><b>${statusText(m)}</b>${btn('listing', m.listed ? '下架' : '重新上架', m.listed ? 'danger' : 'primary', m.code)}</div>
 <label for="stockCount">本店可售份数 · 已送厨的菜已扣除</label>
 <div class="row"><input type="number" min="0" max="9999" step="1" id="stockCount" value="${m.left ?? ''}" placeholder="留空表示不限量">${btn('stockSave', '更新份数', 'primary', m.code)}</div>
 <div class="chips stockOptions">${btn('stockZero', '一键售罄', 'soft', m.code)}${btn('stockClear', '不限量', 'soft', m.code)}</div>
 <small>影响本店各点单入口。下架保留余量，售罄后补足份数即可恢复。已送厨订单不受影响。</small>
 <div class="between stockHeader"><b>${money(m.price)}</b>${btn('editMenu', icon('edit', 18) + '编辑菜单', 'soft', m.code)}</div>
 <label>本次变更 · 林悦（模拟店长权限）</label>
 ${
   menuEvents
     .filter((e) => e.code === m.code)
     .slice(0, 6)
     .map((e) => `<small>${e.t}　${escapeText(e.msg)}</small>`)
     .join('') || '<small>暂无变更</small>'
 }`,
    btn('close', '完成', 'primary'),
  );
}
function menuAction(a, code) {
  const m = dish(code);
  if (a === 'manage') return manage(m);
  if (a === 'listing')
    return ask(
      (m.listed ? '下架' : '上架') + ' · ' + m.code,
      m.cn +
        ' 将在本店各点单入口' +
        (m.listed ? '停止加单。' : m.left === 0 ? '上架，余量为零仍不可售。' : '恢复可售。'),
      'listYes',
      '确认',
      code,
    );
  if (a === 'listYes') {
    m.listed = !m.listed;
    changeMenu(m, m.listed ? '上架' : '下架');
  }
  if (['stockSave', 'stockZero', 'stockClear'].includes(a)) {
    const x = $('#stockCount');
    if (a === 'stockSave' && !x.reportValidity()) return;
    const count = a === 'stockZero' ? 0 : a === 'stockClear' || !x.value ? null : x.valueAsNumber;
    changeMenu(m, '可售份数 ' + (m.left ?? '不限') + ' → ' + (count ?? '不限'));
    m.left = count;
  }
  if (a === 'editMenu')
    return dialog(
      '编辑菜单 · ' + code,
      `<small>${m.cat} · 仅更新此商品，已添加的菜品保留原名和价格。</small>
 <label for="itemCN">中文名称</label><input required maxlength="18" id="itemCN" value="${escapeText(m.cn)}">
 <label for="itemEN">英文名称</label><input required maxlength="48" id="itemEN" value="${escapeText(m.en)}">
 <label for="itemPrice">售价（美元）</label><input id="itemPrice" required type="number" step=".01" min=".01" max="9999" value="${(m.price / 100).toFixed(2)}">`,
      btn('manage', '返回', 'soft', code) + btn('menuSave', '保存并返回点单', 'primary', code),
    );
  if (a === 'menuSave') {
    const cn = $('#itemCN'),
      en = $('#itemEN'),
      price = $('#itemPrice');
    for (const x of [cn, en, price]) {
      x.setCustomValidity(!x.value.trim() ? '请填写内容' : '');
      if (!x.reportValidity()) return;
    }
    const next = Math.round(price.valueAsNumber * 100);
    changeMenu(
      m,
      m.cn +
        ' / ' +
        m.en +
        ' ' +
        money(m.price) +
        ' → ' +
        cn.value.trim() +
        ' / ' +
        en.value.trim() +
        ' ' +
        money(next),
    );
    Object.assign(m, { cn: cn.value.trim(), en: en.value.trim(), price: next });
    close();
    render();
    return toast('菜单已保存 · 当前订单保留原价');
  }
  render();
  manage(m);
}
// Unsent items are drafts, not reservations. Validate the entire batch before reducing a balance.
function available(lines, commit = false) {
  const demand = new Map();
  for (const l of lines) if (!l.sent) demand.set(l.code, (demand.get(l.code) || 0) + l.qty);
  for (const [code, qty] of demand) {
    const m = dish(code);
    if (!m.listed || (m.left !== null && qty > m.left)) {
      dialog(
        '请核对可售数量',
        `<p>${escapeText(m.cn)} · ${statusText(m)}，本次需要 ${qty} 份。</p><small>请修改待送厨明细或通过菜品右上角的「···」更新库存。</small>`,
        btn('close', '返回', 'primary'),
      );
      return false;
    }
  }
  if (commit)
    for (const [code, qty] of demand) {
      const m = dish(code);
      if (m.left !== null) {
        m.left -= qty;
        changeMenu(m, '送厨扣减 ' + qty + ' 份，余 ' + m.left);
      }
    }
  return true;
}
