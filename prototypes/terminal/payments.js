"use strict";
// Offline interaction model. No reader, processor, network or card data.
const tender = (() => {
  let serial = 1000,
    shares = [];
  const reference = () => "TX-" + ++serial;
  const busy = () => Object.values(orders).find((o) => o.pending);
  const actions = [
    "byItem",
    "share",
    "shareAll",
    "timeout",
    "checkTx",
    "resolved",
    "refund",
    "refundOk",
  ];
  const seats = (o) => Array.from({ length: o.n }, (_, i) => i);
  const currentBill = (o) => o.bills[o.paid.length];
  const readAmount = () => {
    const raw = $("#dollars").value.trim();
    return /^\d{1,6}(\.\d{1,2})?$/.test(raw)
      ? Math.round(Number(raw) * 100)
      : 0;
  };
  const dollars = (label, placeholder) =>
    `<label for="dollars">${label}</label><input type="text" inputmode="decimal" id="dollars" placeholder="${placeholder}" autocomplete="off"><small id="amtError" role="alert"></small>`;
  function split() {
    const o = current(),
      ids = seats(o),
      totals = ids.map(() => 0);
    const rows = o.lines.map((l, k) => {
      const list = shares[k];
      const values = allocate(amount(l), list.length);
      list.forEach((i, j) => (totals[i] += values[j]));
      return `<div class="splitrow" draggable="true" data-food="${k}"><div class="between"><b>⠿　${escapeText(l.name)} × ${l.qty}</b><b>${money(amount(l))}</b></div>
 <div class="chips">${ids.map((i) => btn("share", "座 " + (i + 1), list.includes(i) ? "chosen" : "", k + "-" + i)).join("")}${btn("shareAll", "全桌", "", k)}</div></div>`;
    });
    payment = totals
      .map((value, i) => ({ value, label: "座 " + (i + 1) }))
      .filter((x) => x.value);
    dialog(
      "按菜分摊 · " + o.id,
      '<p class="muted">点选多个座位均摊该行，或把菜拖到某个座位单独付款。余分按座号分配。</p><div class="targets">' +
        ids
          .map(
            (i) =>
              `<div data-seat="${i}">座 ${i + 1}<b>${money(totals[i])}</b></div>`,
          )
          .join("") +
        "</div>" +
        rows.join(""),
      btn("split", "返回", "soft") +
        btn("startPay", "开始收款 · " + money(sum(totals)), "primary"),
      true,
    );
  }
  modal.addEventListener("dragstart", (e) => {
    const row = e.target.closest("[data-food]");
    if (row) e.dataTransfer.setData("application/x-dish", row.dataset.food);
  });
  modal.addEventListener("dragover", (e) => {
    if (e.target.closest("[data-seat]")) e.preventDefault();
  });
  modal.addEventListener("drop", (e) => {
    const target = e.target.closest("[data-seat]"),
      k = e.dataTransfer.getData("application/x-dish");
    if (target && k !== "" && shares[k]) {
      e.preventDefault();
      shares[k] = [Number(target.dataset.seat)];
      split();
    }
  });
  function options(o, p) {
    const hold = busy();
    return `<div class="reader">${icon("card")} 01 号机 → 门店主机 → 刷卡机 01<small>${hold ? "占用中 · " + hold.id + " 桌待查" : "空闲 · 局域网模拟"}</small></div>
 ${dollars("本次收款金额（美元）", "留空收齐 " + money(p.value))}
 <div class="actions">${btn("charge", "刷卡 / 移动钱包", "primary", "刷卡", hold ? "disabled" : "")}${btn("charge", "现金", "soft", "现金")}${btn("timeout", "模拟刷卡超时", "plain", "", hold ? "disabled" : "")}</div>`;
  }
  function collect(kind, timeout) {
    const o = current(),
      p = currentBill(o);
    if (!p || o.pending || (kind === "刷卡" && busy())) return;
    const amount = $("#dollars").value.trim() ? readAmount() : p.value;
    if (amount <= 0 || amount > p.value) {
      $("#amtError").textContent =
        "金额应大于零，不超过 " + money(p.value) + "，最多两位小数";
      return;
    }
    const ref = reference();
    if (timeout) {
      o.pending = { ref, amount, checked: false };
      record(
        o,
        ref + " · 刷卡机 01 · 请求 " + money(amount) + "，响应超时，结果待查",
      );
      render();
      return review(o);
    }
    settle(o, kind, amount, ref);
  }
  function settle(o, kind, amount, ref) {
    const p = currentBill(o);
    if (amount < p.value) {
      o.bills.splice(
        o.paid.length,
        1,
        { ...p, value: amount },
        { ...p, value: p.value - amount },
      );
    }
    charge(kind, false, ref);
  }
  function review(o) {
    const p = o.pending;
    dialog(
      "支付结果待查 · " + o.id,
      `<div class="paytotal">${p.ref} · 刷卡机 01<b>${money(p.amount)}</b>${currentBill(o).label} · 林悦 · 01 号机</div>
 <p class="notice">尚未确认扣款结果。请勿重刷或改收现金。关闭后可从订单中心继续查询。</p>` +
        (p.checked
          ? `<p>请选择模拟渠道本次返回的结果</p><div class="actions">${btn("resolved", "原交易成功 · 登记已付", "primary", "ok")}${btn("resolved", "确认未扣款 · 恢复收款", "soft", "no")}${btn("resolved", "仍然未知 · 转经理核对", "soft", "unknown")}</div>`
          : btn("checkTx", "查询原交易", "primary full")),
      btn("close", "保留待查", "soft"),
    );
  }
  function receipt(p, key) {
    const dineIn = /^[ABC]\d+$/.test(history[key.split("-")[0]].id);
    const returned = p.returned || 0;
    return `<div class="txline"><div>${p.label} · ${p.kind} ${money(p.value)}${p.tip ? " + 小费 " + money(p.tip) : ""}<small>${p.ref || "外部交易"}${returned ? " · 已退 " + money(returned) + " · 净收 " + money(p.value + p.tip - returned) : ""}</small></div>
 ${p.kind === "刷卡" && !returned ? btn("tip", p.tip ? "改小费" : "补小费", "soft", key) : ""}
 ${dineIn && p.ref && p.kind === "刷卡" && returned < p.value + p.tip ? btn("refund", "退款", "plain", key) : ""}</div>`;
  }
  function refund(key, commit) {
    const [i, j] = key.split("-"),
      h = history[i],
      p = h.paid[j],
      max = p.value + p.tip - (p.returned || 0);
    if (!commit)
      return dialog(
        "原路退款 · 经理模拟",
        `<p>#${h.num} · ${p.label} · ${p.ref}</p><b>可退 ${money(max)}（含已补小费）</b>` +
          dollars("退款金额（美元）", money(max)) +
          '<label for="why">退款原因</label><input id="why" maxlength="80" placeholder="必填"><small>本次演示退款立即成功，原付款记录保留。</small>',
        btn("history", "返回", "soft") +
          btn("refundOk", "经理确认退款", "primary", key),
      );
    const val = readAmount(),
      why = $("#why").value.trim();
    if (val <= 0 || val > max || !why) {
      $("#amtError").textContent =
        "请填写原因及有效金额，最多可退 " + money(max);
      return;
    }
    p.returned = (p.returned || 0) + val;
    record(
      h,
      reference() +
        " · 经理模拟退款 " +
        money(val) +
        " · 原交易 " +
        p.ref +
        " · " +
        why,
    );
    bills();
  }
  function handle(a, v) {
    const o = current();
    if (a === "byItem") {
      shares = o.lines.map((l) => (l.s ? [l.s - 1] : seats(o)));
      return split();
    }
    if (a === "share" || a === "shareAll") {
      const [k, i] = v.split("-").map(Number),
        list = shares[k];
      if (a === "shareAll") shares[k] = seats(o);
      else if (list.includes(i)) {
        if (list.length > 1) list.splice(list.indexOf(i), 1);
      } else {
        list.push(i);
        list.sort((a, b) => a - b);
      }
      return split();
    }
    if (a === "refund" || a === "refundOk") return refund(v, a === "refundOk");
    if (a === "timeout") return collect("刷卡", true);
    const p = o.pending;
    if (!p) return;
    if (a === "checkTx") {
      p.checked = true;
      record(o, p.ref + " · 发起原交易查询");
      return review(o);
    }
    if (a === "resolved" && p.checked) {
      if (v === "unknown") {
        p.checked = false;
        p.escalated = true;
        record(o, p.ref + " · 查询无结论，经理待核对");
        close();
        return toast("待查状态保留，已标记经理核对");
      }
      delete o.pending;
      record(
        o,
        p.ref +
          (v === "ok"
            ? " · 原交易成功，补登记，不再扣款"
            : " · 已确认未扣款，解除锁定"),
      );
      render();
      if (v === "ok") return settle(o, "刷卡", p.amount, p.ref);
      checkout();
    }
  }
  return {
    actions,
    handle,
    busy,
    collect,
    review,
    options,
    receipt,
    reference,
  };
})();
if (location.hash === "#payment") divide("seat");
