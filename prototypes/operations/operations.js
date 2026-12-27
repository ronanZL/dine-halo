"use strict";
const $ = (s) => document.querySelector(s),
  modal = $("dialog");
const tabs = [
  "开业检查",
  "钱箱流水",
  "员工结账",
  "现金清点",
  "门店日结",
  "经营日报",
];
const icons = ["logo", "cash", "people", "tune", "check", "receipt"];
const amounts = [10000, 5000, 2000, 1000, 500, 100, 25, 10, 5, 1];
const usd = (n) =>
  n == null
    ? "—"
    : (n < 0 ? "−" : "") +
      "$" +
      (Math.abs(n) / 100).toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
const safe = (v) =>
  String(v)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const sum = (a, fn) => a.reduce((s, x) => s + fn(x), 0);
const btn = (id, t, c = "", disabled = false) =>
  `<button type="button" data-a="${id}" class="${c}" ${disabled ? "disabled" : ""}>${t}</button>`;
const tag = (t, c = "") => `<span class="tag ${c}">${t}</span>`;
const row = (t, v) =>
  `<div class="row line"><span>${t}</span><strong>${v}</strong></div>`;
const metric = (t, v, h = "") =>
  `<div class="metric"><small>${t}</small><b>${v}</b><small>${h}</small></div>`;
const select = (id, opts, n = 0) =>
  `<select id="${id}">${opts.map((t, i) => `<option value="${i}" ${n === i ? "selected" : ""}>${t}</option>`).join("")}</select>`;
const field = (id, t, v = "") =>
  `<label>${t}<input id="${id}" value="${v}" inputmode="decimal" placeholder="0.00"></label>`;
const note = (t) =>
  `<label>${t}<input id="why" maxlength="80" placeholder="必填，写入操作记录"></label>`;
const parse = (id) => {
  const v = $("#" + id).value.trim();
  return /^\d{1,6}(\.\d{1,2})?$/.test(v) ? Math.round(+v * 100) : null;
};
const day = "2026-12-26",
  tz = "America/New_York";
const modes = ["标准管理", "简易营业"],
  payout = ["现金抵扣", "钱箱发放", "工资周期"];
const movements = [
  "现金存入",
  "费用支出",
  "存入保险柜",
  "转至钱箱 B",
  "无销售开箱",
];
const details = ["食材采购", "包装耗材", "清洁用品", "设备维修", "其他"];
const dev = ["门店主机 · 本地存储", "前台钱箱 A", "厨房打印机", "云端同步"];
// Fixed demo sales in cents. Sales are before tax, after discounts.
const tx = [
  ["1051", "11:15", "林悦", "现金", 8500, 500, 0],
  ["1052", "11:50", "Alice", "现金", 14000, 1000, 0],
  ["1053", "12:30", "Alice", "刷卡", 12000, 960, 2000],
  ["1054", "13:00", "林悦", "现金", 6000, 500, 0],
  ["1054-R", "13:10", "林悦", "现金", -1400, -100, 0],
  ["1055", "13:40", "Alice", "现金", 4600, 400, 0],
  ["1056", "18:05", "林悦", "刷卡", 20000, 1600, 3500],
  ["1057", "20:45", "林悦", "网页", 5000, 400, 0],
  ["1058", "次日 00:20", "林悦", "刷卡", 8000, 640, 1200],
];
const gross = (x) => x[4] + x[5] + x[6];
let page = 0,
  mode = 0,
  start = 0,
  problem = -1,
  open = false,
  seed = false,
  entries = [],
  transfers = [],
  events = [],
  staff = [null, null],
  count = null,
  accepted = false,
  skip = false,
  recounts = [],
  blind = true,
  denom = false,
  decision = 0,
  owner = "",
  snap = null,
  adjustment = "",
  ai = 0,
  filter = 0,
  timer;
const users = ["Alice", "林悦"];
const sales = () => (seed ? tx : []);
const staffCash = (i) =>
  i === 0
    ? sum(
        sales().filter((x) => x[2] === users[i] && x[3] === "现金"),
        gross,
      )
    : 0;
const tip = (i) =>
  sum(
    sales().filter((x) => x[2] === users[i]),
    (x) => x[6],
  );
const expected = () => sum(entries, (x) => x.value);
const variance = () => (count === null ? null : count - expected());
const frozen = () => !!snap || accepted || count !== null;
const pending = () => seed && !decision;
const finalized = () => staff.every(Boolean);
function audit(msg) {
  events.push({ seq: events.length + 1, msg });
}
function move(type, value, source, reason, at = "班末", expense = false) {
  entries.push({
    id: "M" + (entries.length + 1),
    type,
    value,
    source,
    reason,
    at,
    expense,
  });
  if ([movements[2], movements[3]].includes(type))
    transfers.push({
      to: type === movements[2] ? "保险柜 S01" : "钱箱 B",
      value: -value,
      id: "M" + entries.length,
    });
  audit(type + " " + usd(value) + " · " + source + " · " + reason);
}
function loadShift() {
  if (seed || !open || frozen()) return;
  seed = true;
  for (const x of tx)
    if (x[2] === "林悦" && x[3] === "现金")
      move(
        x[4] < 0 ? "现金退款" : "现金销售",
        gross(x),
        "林悦",
        "#" + x[0],
        x[1],
      );
  move("费用支出", -3000, "林悦", "包装耗材 · 餐盒", "14:20", true);
  move("存入保险柜", -10000, "林悦", "保险柜 S01", "18:40");
  audit("TX-1088 · $44.80 待查 · 未计入实收或样例销售");
}
function toast(t) {
  $("#toast").textContent = t;
  clearTimeout(timer);
  timer = setTimeout(() => ($("#toast").textContent = ""), 2500);
}
function popup(t, html, ok = "", label = "确认") {
  modal.innerHTML =
    `<div class="row"><h2 id="subject">${t}</h2>${btn("close", icon("close"), "quiet")}</div>` +
    html +
    '<p id="error" role="alert"></p>' +
    (ok ? btn(ok, label, "primary full") : "");
  if (!modal.open) modal.showModal();
}
function error(t) {
  $("#error").textContent = t;
}
function go(n) {
  page = n;
  window.scrollTo(0, 0);
  render();
}
function render() {
  const locked = page === 3 && blind && count === null && !skip;
  $("nav").innerHTML =
    `<div class="logo">${icon("logo", 32)}<b>松庭小馆<small>DineHalo POS</small></b></div>` +
    tabs
      .map((t, i) =>
        btn(
          "page:" + i,
          icon(icons[i]) + t,
          page === i ? "active" : "",
          (i > 0 && !open) || (locked && i !== 3),
        ),
      )
      .join("") +
    `<div class="bottom">${btn("reset", icon("reset", 17) + "重置演示")}</div>`;
  $("main").innerHTML =
    `<header class="row"><span>营业管理　/　${day}</span><div class="group">${tag(!open ? "待开业" : snap ? "已日结" : "营业中", snap ? "" : "mint")}${locked ? "清点员" : btn("audit", icon("receipt", 17) + "操作记录", "quiet")}</div></header>
 <div class="layout"><div class="row title"><div><small>松庭小馆　·　01 号店　 /　离线模拟</small><h1>${tabs[page]}</h1></div>${open ? tag(modes[mode]) : ""}</div>
 ${open && !seed ? '<div class="alert">尚未载入模拟交易。' + btn("seed", "载入当班交易", "primary") + "</div>" : ""}
 ${[opening, cash, shift, counter, closing, report][page]()}</div>`;
}
function opening() {
  return `<div class="hero"><div><small>纽约 · 周六　 /　${tz}</small><h2>${snap ? "营业日已归档" : open ? "本班营业概览" : "早上好，林悦"}</h2>
 <p>营业日 12 月 26 日　·　跨午夜营业至次日 02:00</p></div><div class="stamp">松</div></div>
 <div class="split"><section><h2>${open ? "本班配置" : "选择营业模板"}</h2>
 <div class="choices">${modes.map((m, i) => btn("mode:" + i, m, mode === i ? "selected" : "", open)).join("")}</div>
 <p>${mode ? "共享钱箱，明点现金，可授权跳过清点。" : "指定责任人，默认盲点，差异超过 $5 需经理复核。"}</p>
 ${open ? row("起始备用金", usd(start)) + row("开启方式", "模拟手动开业") : field("float", "起始备用金 · USD", "200.00")}
 ${open ? btn("page:" + (snap ? 5 : 1), snap ? "查看正式日报" : "进入钱箱", "primary full") : btn("open", "开始营业并载入模拟班次　→", "primary full", problem === 0)}
 </section><section><div class="row"><h2>设备自检</h2>${tag(problem === -1 ? "4 / 4 正常" : "3 / 4 正常", problem === -1 ? "mint" : "amber")}</div>
 ${dev.map((d, i) => row(d, tag(problem === i ? "离线" : "在线", problem === i ? "amber" : "mint"))).join("")}
 <label>模拟设备状态${select("device", ["全部在线", "本地存储不可用", "钱箱断开", "打印机离线", "云端离线"], problem + 1)}</label>
 <small>${problem === 0 ? "本地无法可靠保存，禁止开业和日结。" : "外设异常需人工处理。断网可在本机继续营业。"}</small></section></div>`;
}
function cash() {
  const list = entries.filter(
    (x) =>
      !filter || (filter === 1 && x.expense) || (filter === 2 && x.value < 0),
  );
  return `<div class="metrics">${
    metric(
      "钱箱 A · 理论余额",
      usd(expected()),
      mode ? "全店共享" : "责任人 · 林悦",
    ) +
    metric(
      "员工代管现金",
      usd(staff[0] ? 0 : staffCash(0)),
      "未交回前不计入钱箱",
    ) +
    metric(
      "保险柜 S01",
      usd(
        -sum(
          entries.filter((x) => x.type === movements[2]),
          (x) => x.value,
        ),
      ),
      "转存不计费用",
    ) +
    metric(
      "本班费用",
      usd(
        -sum(
          entries.filter((x) => x.expense),
          (x) => x.value,
        ),
      ),
      "关联钱箱支出",
    )
  }</div>
 <section><div class="row"><h2>钱箱 A</h2>${btn("dest", "查看转入账户", "quiet")}${tag(frozen() ? "已锁定" : "进行中", "mint")}</div>
 <div class="group moves">${movements.map((t, i) => btn("move:" + i, t, "", frozen())).join("")}</div>
 <div class="row"><h3>现金明细</h3>${select("filter", ["全部流水", "仅费用", "全部流出"], filter)}</div>
 ${
   list
     .slice()
     .reverse()
     .map(
       (x) =>
         `<div class="entry"><small>${x.at} · ${x.id}</small><b>${x.type}</b><span>${x.source} · ${safe(x.reason)}</span><strong>${usd(x.value)}</strong></div>`,
     )
     .join("") || "暂无流水"
 }</section>
 <div class="end">${btn("page:2", "核对员工与小费　→", "primary")}</div>`;
}
function staffSummary(i, m) {
  const cash = staffCash(i),
    tips = tip(i),
    paid = m === 2 ? 0 : tips;
  return (
    row("代管现金", usd(cash)) +
    row("卡款小费", usd(tips)) +
    row("应交回钱箱", usd(cash - (m === 0 ? paid : 0))) +
    row("钱箱另付", usd(m === 1 ? tips : 0)) +
    row("留待工资发放", usd(m === 2 ? tips : 0))
  );
}
function shift() {
  return (
    `<div class="split">` +
    users
      .map((u, i) => {
        const s = staff[i],
          m = s?.method ?? (i === 0 ? 0 : 2);
        return `<section><div class="row"><h2>${u}</h2>${tag(s ? "已结账" : "待交班", s ? "mint" : "amber")}</div><p>${i ? "前台 · 现金直接入箱" : "堂食服务 · 自行保管现金"}</p>
 <div id="summary${i}">${staffSummary(i, m)}</div>
 ${s ? row("发放方式", payout[m]) : `<label>小费处理<select id="staff${i}">${payout.map((v, k) => `<option value="${k}" ${m === k ? "selected" : ""} ${!k && staffCash(i) < tip(i) ? "disabled" : ""}>${v}</option>`).join("")}</select></label>`}
 ${btn("settle:" + i, s ? "已完成交接" : "核对交接", "primary full", !!s || !seed)}</section>`;
      })
      .join("") +
    `</div><p>抵扣只记录净上交现金。工资待发不减少钱箱现金。已结账员工不能重复领取。</p><div class="end">${btn("page:3", "进入清点　→", "primary", !finalized())}</div>`
  );
}
function counter() {
  if (skip)
    return (
      "<section>经理已保留未清点事项，余额未核实。" +
      btn("page:4", "返回日结") +
      "</section>"
    );
  if (count !== null) {
    const diff = variance(),
      review = Math.abs(diff) > 500;
    return `<section><div class="row"><h2>钱箱 A · 第 ${recounts.length} 次清点</h2>${tag(accepted ? "已交接" : review ? "需经理复核" : "待确认", accepted ? "mint" : "amber")}</div>
 <div class="metrics">${metric("理论余额", usd(expected())) + metric("实点金额", usd(count)) + metric("差异", usd(diff), diff < 0 ? "短款" : diff ? "长款" : "一致")}</div>
 ${row("留作下班备用金", usd(Math.min(start, count))) + row("应交保管人", usd(Math.max(count - start, 0)))}
 ${accepted ? btn("page:4", "前往日结", "primary full") : `<div class="group moves">${btn("recount", "重新清点") + btn("approve", review ? "经理复核并交接" : "确认交接", "primary")}</div>`}</section>`;
  }
  return `<section><div class="row"><h2>钱箱 A · ${blind ? "盲点" : "明点"}</h2>${tag("清点人 · 林悦")}</div>
 <p>${blind ? "清点期间隐藏理论余额和历史记录。请清点箱内全部现金，含备用金。" : "理论余额 " + usd(expected()) + "，含备用金。"}</p>
 <div class="choices">${btn("input:0", "直接输入", !denom ? "selected" : "") + btn("input:1", "按面额清点", denom ? "selected" : "")}</div>
 ${denom ? `<div class="coins">${amounts.map((n, i) => `<label>${usd(n)}<input class="coin" data-coin="${i}" type="number" min="0" max="9999" placeholder="0"></label>`).join("")}</div><h2 id="sum">实点 $0.00</h2>` : field("actual", "箱内实点金额 · USD")}
 <p class="bad" id="invalid"></p>
 <div class="group">${btn("abort", "退出清点") + btn("submit", "提交清点结果", "primary") + (mode ? btn("skip", "经理保留未清点") : "")}</div></section>`;
}
function totals() {
  const list = sales().slice();
  if (decision === 1)
    list.push(["1088", "次日 00:35", "林悦", "刷卡", 4200, 280, 0]);
  const paid = (m) =>
    sum(
      list.filter((t) => t[3] === m),
      gross,
    );
  return {
    list,
    net: sum(list, (x) => x[4]),
    tax: sum(list, (x) => x[5]),
    tips: sum(list, (x) => x[6]),
    paid: sum(list, gross),
    card: paid("刷卡"),
    cash: paid("现金"),
    web: paid("网页"),
    cost: -sum(
      entries.filter((x) => x.expense),
      (x) => x.value,
    ),
    expected: expected(),
    count,
    variance: variance(),
    wages: sum(
      staff.map((s, i) => (s?.method === 2 ? tip(i) : 0)),
      (x) => x,
    ),
    decision,
    owner,
    skip,
  };
}
function canClose() {
  return (
    seed &&
    finalized() &&
    (accepted || skip) &&
    (!pending() || owner) &&
    problem !== 0 &&
    !snap
  );
}
function closing() {
  const z = !!snap;
  const check = (t, h, ok, action, label) =>
    `<div class="row line"><div><b>${t}</b><small>${h}</small></div>${ok ? tag("已核对", "mint") : btn(action, label, "warn")}</div>`;
  return `<div class="split"><section><h2>${z ? "归档清单" : "关店前核对"}</h2>
 ${check("员工与小费", staff.filter(Boolean).length + " / 2 已交接", finalized(), "page:2", "处理")}
 ${skip ? row("钱箱未清点", tag("经理跟进", "amber")) : check("现金交接", accepted ? "差异 " + usd(variance()) : "请在员工结账后清点", accepted, "page:3", "清点")}
 ${check("本地数据保存", "门店主机模拟", problem !== 0, "page:0", "检查")}
 ${row("云端同步", problem === 3 ? "待联网" : "在线")}
 ${row("支付批次", "独立核对 · 未模拟")}
 </section><section><div class="row"><h2>TX-1088</h2>${tag(adjustment ? "次日已跟进" : ["原交易待查", "已补登记", "确认未扣款"][decision], pending() && !adjustment ? "amber" : "mint")}</div>
 <p>次日 00:35 · 堂食 A03 · $44.80<br>${adjustment ? "原日结保持待查，另有次日调整。" : pending() ? "不计入已收，不能据此再次扣款。" : "已按模拟渠道结果处理。"}</p>
 ${owner ? row("经理授权保留", safe(owner)) : ""}
 ${pending() && !snap ? btn("query", "查询或指定责任人", "full") : ""}
 ${z && pending() && !adjustment ? btn("resolve", "办理次日跟进", "full") : ""}
 ${adjustment ? "<p>" + safe(adjustment) + "</p>" : ""}
 </section></div>
 <section class="row closing"><div><h2>${z ? "Z-0126 · 已封存" : "已确认实收 " + usd(totals().paid)}</h2><small>${z ? "原始快照不随次日处理变化" : "日结前可查看 X 报表。未决事项必须指定责任人。"}</small></div>
 <div class="group">${btn("page:5", z ? "查看 Z 报表" : "查看 X 报表") + (z ? "" : btn("final", pending() || skip ? "带异常日结" : "确认日结", "primary", !canClose()))}</div></section>`;
}
function report() {
  const t = snap || totals(),
    ledger = t.entries || entries;
  const flow = (label) =>
    sum(
      ledger.filter((x) => x.type === label),
      (x) => x.value,
    );
  const nonSale =
    t.expected - start - flow("现金销售") - flow("现金退款") - flow("代管交回");
  const explain = [
    `现金净收 ${usd(t.cash)} 含员工代收。箱内从 ${usd(start)} 起步，柜台净入 ${usd(flow("现金销售") + flow("现金退款"))}，员工交回 ${usd(flow("代管交回"))}，其余变动合计 ${usd(nonSale)}，理论余额 ${usd(t.expected)}。${t.count === null ? "尚未实点，不能判断差额。" : "实点差额 " + usd(t.variance) + "。差异原因需查交接记录。"}`,
    `卡款小费 ${usd(t.tips)}。工资待发 ${usd(t.wages)}，尚未结账的员工小费不计入已发。抵扣与另付见员工记录。`,
    `TX-1088 ${t.decision === 0 ? "结果未定，$44.80 未计入本表。" : t.decision === 1 ? "成功，已计入 $44.80。" : "确认未扣款，不计入本表。"}${t.skip ? " 钱箱未点，不能确认实际余额。" : ""}`,
  ];
  return `<div class="row"><h2>${snap ? "Z-0126 · 日结快照" : "X · 营业中汇总"}</h2>${btn("print", "打印报表")}</div>
 <div class="metrics">${metric("净销售额", usd(t.net), "销售扣除退款 · 不含税") + metric("已确认实收", usd(t.paid), "含税及卡款小费") + metric("现金差异", usd(t.variance), t.count === null ? "未清点" : "实点减理论")}</div>
 <div class="split"><section><h2>交易核对</h2>${row("净销售额", usd(t.net)) + row("税款", usd(t.tax)) + row("卡款小费", usd(t.tips)) + row("现金净收", usd(t.cash)) + row("刷卡含小费", usd(t.card)) + row("网页已付", usd(t.web)) + row("另列费用", usd(t.cost))}
 ${btn("evidence", "查看交易明细", "full")}${btn("trace", "查钱箱与交接依据", "full")}</section>
 <section><h2>✧ 经营助手</h2><small>本地规则演示 · 依据本班流水</small><div class="group moves">${["现金为何不同", "小费去哪了", "还有未决吗"].map((v, i) => btn("ai:" + i, v, ai === i ? "selected" : "")).join("")}</div><p class="answer">${explain[ai]}</p>
 ${btn(["page:1", "page:2", "page:4"][ai], "查看依据 →", "quiet")}
 ${!t.decision ? "<p>报表未计 TX-1088 · $44.80 " + safe(t.owner) + "</p>" : ""}
 ${adjustment ? "<p>后续附记 · " + safe(adjustment) + "</p>" : ""}</section></div>`;
}
function coinTotal() {
  const inputs = [...document.querySelectorAll(".coin")];
  if (
    !inputs.some((x) => x.value) ||
    inputs.some((x) => !x.validity.valid || (x.value && !/^\d+$/.test(x.value)))
  )
    return null;
  return sum(inputs, (x) => Number(x.value) * amounts[x.dataset.coin]);
}
document.oninput = (e) => {
  if (e.target.matches(".coin"))
    $("#sum").textContent = "实点 " + usd(coinTotal());
};
document.onchange = (e) => {
  const el = e.target,
    i = +el.value;
  if (el.id === "device") {
    problem = i - 1;
    const f = $("#float")?.value;
    render();
    if ($("#float")) $("#float").value = f;
  }
  if (el.id === "filter") {
    filter = i;
    render();
  }
  if (el.id.startsWith("staff")) {
    const id = +el.id.slice(-1);
    $("#summary" + id).innerHTML = staffSummary(id, i);
  }
};
document.onclick = (e) => {
  const b = e.target.closest("button[data-a]");
  if (!b || b.disabled) return;
  const [a, s, r] = b.dataset.a.split(":"),
    i = +s,
    n = +r,
    reason = $("#why")?.value.trim();
  if (a === "close") return modal.close();
  if (a === "reset")
    return popup(
      "重置本次演示",
      "<p>清空当前页面中的全部模拟记录。</p>",
      "reload",
      "重新开始",
    );
  if (a === "reload") return location.reload();
  if (a === "dest")
    return popup(
      "转入账户 · 同一流水号",
      transfers.map((x) => row(x.id + " → " + x.to, usd(x.value))).join("") ||
        "无转入流水",
    );
  if (a === "audit")
    return popup(
      "本班操作记录",
      events
        .slice()
        .reverse()
        .map((x) => row("NO. " + x.seq, safe(x.msg)))
        .join("") || "暂无操作",
    );
  if (a === "mode" && !open) {
    const v = $("#float").value;
    mode = i;
    blind = !mode;
    render();
    $("#float").value = v;
    return;
  }
  if (a === "page") {
    if (i === 3 && !finalized()) {
      toast("请先完成两位员工结账");
      return go(2);
    }
    return go(i);
  }
  if (a === "open" && !open && problem !== 0) {
    const v = parse("float");
    if (v === null) return toast("请填写有效备用金，精确到美分");
    open = true;
    start = v;
    move("起始备用金", v, "林悦", modes[mode], "10:00");
    loadShift();
    return go(1);
  }
  if (a === "trace") {
    const t = snap || totals();
    return popup(
      "钱箱 A · 交接依据",
      row("箱内应有", usd(t.expected)) +
        row("实际清点", usd(t.count)) +
        row("现金差额", usd(t.variance)) +
        row(
          "留存备用金",
          usd(t.count == null ? null : Math.min(start, t.count)),
        ) +
        row(
          "应交保管人",
          usd(t.count == null ? null : Math.max(0, t.count - start)),
        ) +
        (t.events || events)
          .map((x) => row("NO. " + x.seq, safe(x.msg)))
          .join(""),
    );
  }
  if (a === "evidence")
    return popup(
      "实收明细 · 含税与小费",
      (snap || totals()).list
        .map((x) =>
          row(
            "#" +
              x[0] +
              " · " +
              x[1] +
              "<small>" +
              x[2] +
              " · " +
              x[3] +
              " · 税 " +
              usd(x[5]) +
              " · 小费 " +
              usd(x[6]) +
              "</small>",
            usd(gross(x)),
          ),
        )
        .join(""),
    );
  if (a === "print") return window.print();
  if (a === "ai") {
    ai = i;
    return render();
  }
  if (a === "resolve" && snap && !adjustment)
    return popup(
      "次日核对 · TX-1088",
      "<p>模拟渠道确认原交易成功。生成关联调整记录，不回写 Z-0126。</p>" +
        note("核对依据"),
      "append",
      "登记次日调整",
    );
  if (a === "append" && snap && !adjustment) {
    if (problem === 0) return error("请先恢复本地存储");
    if (!reason) return error("请填写核对依据");
    adjustment = "12/27 · ADJ-01 · TX-1088 补登记 +$44.80 · " + reason;
    audit(adjustment);
    modal.close();
    return go(5);
  }
  if (snap) return;
  if (open && problem === 0 && !["abort", "input"].includes(a))
    return toast("请先在开业检查恢复本地存储");
  if (a === "move" && !frozen())
    return popup(
      movements[i],
      (i !== 4 ? field("value", "金额 · USD") : "") +
        (i === 1
          ? "<label>费用分类" + select("category", details) + "</label>"
          : "") +
        note("操作原因"),
      "post:" + i,
      "记录流水",
    );
  if (a === "post" && !frozen()) {
    const val = i === 4 ? 0 : parse("value");
    if (!reason || (i !== 4 && !val))
      return error("金额须大于零且最多两位小数，原因必填");
    if (i > 0 && val > expected()) return error("超出可用现金");
    const detail =
      i === 1
        ? details[+$("#category").value] + " · "
        : i === 3
          ? "钱箱 B · "
          : "";
    move(
      movements[i],
      i ? -val : val,
      "林悦",
      detail + reason,
      "班末",
      i === 1,
    );
  }
  if (a === "settle" && !staff[i]) {
    const m = +$("#staff" + i).value;
    return popup(
      users[i] + " · 交接确认",
      staffSummary(i, m) +
        "<p>方式 · " +
        payout[m] +
        "。确认后写入交接记录。</p>",
      "settled:" + i + ":" + m,
      "员工与接收人确认（模拟）",
    );
  }
  if (a === "settled" && !staff[i]) {
    const cash = staffCash(i),
      tips = tip(i),
      deposit = cash - (n === 0 ? tips : 0);
    if (deposit < 0 || (n === 1 && expected() + deposit < tips))
      return error("现金不足，请改用其他发放方式");
    if (deposit) move("代管交回", deposit, users[i], payout[n]);
    if (n === 1) move("小费发放", -tips, users[i], "卡款小费");
    staff[i] = { method: n };
    audit(
      users[i] + " · 小费 " + usd(tips) + " · " + payout[n] + " · 交接人 周宁",
    );
  }
  if (a === "input") {
    denom = !!i;
    return render();
  }
  if (a === "abort") return go(2);
  if (a === "submit") {
    const v = denom ? coinTotal() : parse("actual");
    if (v === null) {
      $("#invalid").textContent = "请填写有效金额或整数张数。";
      return;
    }
    count = v;
    recounts.push(v);
    audit("林悦 · 清点 " + usd(count) + " · 差异 " + usd(variance()));
  }
  if (a === "recount" && !accepted) {
    count = null;
    return render();
  }
  if (a === "approve")
    return popup(
      "交接 · 林悦 → 周宁",
      row("实点差额", usd(variance())) +
        (variance() ? note("差异说明") : "") +
        "<p>已核对留存备用金及应交金额。</p>",
      "accept",
      Math.abs(variance()) > 500
        ? "经理复核并签收（模拟）"
        : "双人确认（模拟）",
    );
  if (a === "accept" && !accepted) {
    if (variance() && !reason) return error("请记录差异原因或待查说明");
    accepted = true;
    audit(
      "林悦 → 周宁 · " +
        (Math.abs(variance()) > 500 ? "经理复核 · " : "") +
        "实点 " +
        usd(count) +
        " · 应交 " +
        usd(Math.max(count - start, 0)) +
        " · " +
        (reason || "一致"),
    );
  }
  if (a === "skip" && mode)
    return popup(
      "保留未清点事项",
      note("经理周宁跟进 · 说明"),
      "skipped",
      "经理确认（模拟）",
    );
  if (a === "skipped" && mode) {
    if (!reason) return error("请说明原因");
    skip = accepted = true;
    audit("经理周宁接管未清点事项 · " + reason);
  }
  if (a === "query" && pending())
    return popup(
      "原交易核对 · $44.80",
      '<p>选择模拟查询结果。未确认时保留异常，不再次扣款。</p><div class="stack">' +
        btn("result:1", "渠道确认成功") +
        btn("result:2", "确认未扣款且订单已取消") +
        "</div>" +
        note("仍未确认 · 请填责任人与跟进计划"),
      "assign",
      "经理授权保留（模拟）",
    );
  if (a === "result" && pending()) {
    decision = i;
    owner = "";
    audit(
      "TX-1088 · " + (i === 1 ? "原交易已确认收款" : "确认未扣款，订单已取消"),
    );
  }
  if (a === "assign" && pending()) {
    if (!reason) return error("请指定责任人和计划");
    owner = reason;
    audit("经理周宁 · TX-1088 · " + owner);
  }
  if (a === "final" && canClose())
    return popup(
      "关闭营业日 · " + day,
      row("本班实收", usd(totals().paid)) +
        row("现金差额", usd(variance())) +
        "<p>将封存原始快照。" +
        (pending() ? "TX-1088 待查 · " + safe(owner) : "") +
        (skip ? " 钱箱未清点。" : "") +
        "</p>",
      "seal",
      "经理确认日结（模拟）",
    );
  if (a === "seal" && canClose()) {
    audit("周宁 · 封存 Z-0126");
    snap = structuredClone({
      ...totals(),
      entries,
      transfers,
      events,
      staff,
      recounts,
      problem,
      start,
      mode,
    });
    modal.close();
    return go(5);
  }
  modal.close();
  render();
};
render();
