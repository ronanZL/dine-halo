"use strict";
const $ = (s) => document.querySelector(s),
  modal = $("dialog");
const tabs = ["厨房 KDS", "打包台 Expo", "打印任务", "厨票预览", "档口配置"],
  keys = ["kds", "expo", "print", "ticket", "setup"];
const names = ["炒锅", "油锅", "汤面", "饮品"],
  devices = [
    "P01 · 热厨 LAN",
    "P02 · 油锅 LAN",
    "P03 · 打包 USB",
    "P04 · Windows 队列",
  ];
const btn = (a, t, c = "", off = false) =>
  `<button data-a="${a}" class="${c}" ${off ? "disabled" : ""}>${t}</button>`;
const select = (key, values, v, label) =>
  `<select data-key="${key}" aria-label="${label}">${values.map((t, i) => `<option value="${i}" ${v === i ? "selected" : ""}>${t}</option>`).join("")}</select>`;
const now = () => new Date().toTimeString().slice(0, 8);
let page = Math.max(0, keys.indexOf(location.hash.slice(1))),
  station = -1,
  kind = 0,
  only = false,
  orders = [],
  jobs = [],
  job,
  serial = 0,
  format = { lang: 0, font: 0, width: 0, note: true },
  timer;
const config = names.map((_, i) => ({
  main: [0, 1, 0, 2][i],
  spare: 3,
  output: 0,
}));
const states = ["待制作", "制作中", "已完成"];
const line = (id, st, status = 0, note = "") => ({
  id,
  st,
  status,
  note,
  packed: false,
});
const parts = () => [
  line("C12", 0, 0, "免葱 · 酱另放"),
  line("R01", 0),
  line("S02", 2),
  line("A01", 1),
  line("B01", 3),
];
const text = (x) =>
  x.side ? ["炒饭", "Fried rice"] : [dish(x.id).cn, dish(x.id).en];
const issues = (j) => ["连接失败", "结果未知", "待重发"].includes(j.status);
function ticket(o, st, items, type = "新单", status = "已发送") {
  const route = config[st];
  if (route.output === 2 && type !== "测试") return;
  const j = {
    id: ++serial,
    no: o.no,
    source: o.source,
    st,
    items: structuredClone(items),
    type,
    main: route.main,
    spare: route.spare,
    format: { ...format },
    status,
    log: [now() + " · " + devices[route.main] + " · " + status],
  };
  jobs.unshift(j);
  return j;
}
function add(no, source, minutes, items, seed = false) {
  const o = {
    no,
    source,
    start: Date.now() - minutes * 60000,
    items,
    done: false,
  };
  orders.unshift(o);
  for (const st of new Set(items.map((x) => x.st))) {
    const list = items.filter((x) => x.st === st);
    ticket(
      o,
      st,
      list,
      "新单",
      seed && st === 1 ? "连接失败" : seed && st === 2 ? "结果未知" : "已发送",
    );
  }
}
function sample() {
  const a = parts();
  a[1].side = true;
  return a;
}
add(106, "堂食 · A03", 4, [
  line("D12", 0, 1),
  line("A05", 1, 1),
  line("S01", 2, 2),
]);
add(107, "电话 · 自取", 7, [
  line("D06", 0, 1, "少辣"),
  line("A01", 1, 2),
  line("B02", 3, 2),
]);
add(108, "网页 · 自取", 11, sample(), true);
job = jobs.find((x) => x.status === "结果未知");
function toast(t) {
  $("#notice").textContent = t;
  clearTimeout(timer);
  timer = setTimeout(() => ($("#notice").textContent = ""), 2400);
}
function popup(title, html, footer = "") {
  modal.innerHTML =
    `<div class="row"><h2 id="title">${title}</h2>${btn("close", "关闭")}</div>` +
    html +
    footer;
  if (!modal.open) modal.showModal();
}
function clock() {
  document.querySelectorAll("[data-time]").forEach((n) => {
    let t = Math.floor((Date.now() - Number(n.dataset.time)) / 1000);
    n.textContent = Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0");
  });
}
function render() {
  const count = jobs.filter(issues).length;
  $("header").innerHTML =
    `<div class="brand">${icon("logo", 28)} 松庭小馆</div><nav>${tabs.map((t, i) => btn("tab:" + i, t + (i === 2 && count ? ` <i>${count}</i>` : ""), i === page ? "active" : "")).join("")}</nav>` +
    btn("reset", icon("reset", 16) + " 重置");
  $("main").innerHTML =
    `<div class="row title"><div><small>01 号店　/　午市演示 · 无真实打印</small><h1>${["厨房出餐", "核对与打包", "打印任务中心", "厨票模板", "档口与设备"][page]}</h1></div>${btn("new", icon("plus") + "模拟来单", "primary")}</div>` +
    [board, expo, printing, preview, setup][page]();
  clock();
}
function board() {
  const active = orders.filter((o) => !o.done);
  const visible = active.filter((o) =>
    o.items.some(
      (x) =>
        (station < 0 || x.st === station) &&
        (kind === 0 ||
          (kind === 1 && x.status < 2) ||
          (kind === 2 && x.status === 2)),
    ),
  );
  return `<div class="row tools"><div class="group">${["全部档口", ...names].map((n, i) => btn("station:" + (i - 1), n, station === i - 1 ? "selected" : "")).join("")}</div>${select("kind", ["全部进度", "未完成", "已完成 / 召回"], kind, "进度")}</div>
 <div class="cards">${
   visible
     .map((o) => {
       const rows = o.items
         .map((x, k) => [x, k])
         .filter(
           ([x]) =>
             (station < 0 || x.st === station) &&
             (!kind || (kind === 1 ? x.status < 2 : x.status === 2)),
         );
       const ready = o.items.every((x) => x.status === 2);
       return `<section class="card"><div class="cap ${ready ? "green" : Date.now() - o.start >= 600000 ? "amber" : ""}"><div class="row"><b>#${o.no}</b><strong>${o.source}</strong><time data-time="${o.start}"></time></div></div>
 ${rows.map(([x, k]) => `<div class="item s${x.status}"><div><small>${names[x.st]} · ${states[x.status]}</small><b>1 × ${text(x)[0]}</b>${x.note ? `<em>${x.note}</em>` : ""}</div>${btn("step:" + o.no + ":" + k, ["开始", "完成", "召回"][x.status], x.status === 1 ? "primary" : "")}</div>`).join("")}
 <div class="foot row"><span>整单 ${o.items.filter((x) => x.status === 2).length} / ${o.items.length}</span>${o.items[0].id === "C12" ? btn("change:" + o.no, "模拟改单", "link") : ""}${ready ? btn("tab:1", "去核对", "primary") : btn("finish:" + o.no, "本页菜品完成", "", kind === 2 || rows.every(([x]) => x.status === 2))}</div></section>`;
     })
     .join("") || "<p>当前筛选下没有任务。</p>"
 }</div>`;
}
function expo() {
  return (
    `<p>逐项核对已完成的菜品。召回或改单会撤销对应勾选。堂食在此核对上菜。</p><div class="cards">` +
    orders
      .map((o) => {
        const done = o.items.filter((x) => x.packed).length;
        return `<section class="card"><div class="cap row ${o.done ? "green" : ""}"><b>#${o.no}</b>${o.source}<strong>${done} / ${o.items.length}</strong></div>
 ${o.items.map((x, k) => btn("pack:" + o.no + ":" + k, `<span>${x.packed ? "☑" : "□"}　${text(x)[0]}${x.note ? `<em>${x.note}</em>` : ""}</span><small>${x.packed ? "已核对" : states[x.status]}</small>`, "pack " + (x.packed ? "checked" : ""), o.done || x.status !== 2)).join("")}
 <div class="foot">${btn("handoff:" + o.no, o.done ? "已交付" : o.source.includes("堂食") ? "确认上菜" : "确认交付", "primary full", o.done || done !== o.items.length)}</div></section>`;
      })
      .join("") +
    "</div>"
  );
}
function paper(j) {
  const f = j.format;
  return `<div class="paper ${f.font ? "large" : ""} ${f.width ? "slim" : ""}"><center>松庭小馆 · ${names[j.st]}<h2>${j.type}　#${j.no}</h2>${j.source}</center><hr>${j.items.map((x) => `<div>1 × ${text(x)[f.lang === 1 ? 1 : 0]}${f.lang === 0 ? `<small>${text(x)[1]}</small>` : ""}${x.note ? `<em class="${f.note ? "bold" : ""}">★ ${x.note}</em>` : ""}</div>`).join("")}<hr><center>${j.type === "改单" ? "仅改做法 · 不增加份数" : j.type.startsWith("补打") ? "补打核对 · 不增加份数" : "共 " + j.items.length + " 份"}</center></div>`;
}
function started(j) {
  return orders
    .find((o) => o.no === j.no)
    ?.items.some((x) => x.st === j.st && x.status > 0);
}
function printing() {
  const list = jobs.filter((x) => !only || issues(x));
  if (!list.includes(job)) job = list[0];
  const j = job;
  return `<div class="row tools"><div class="group">${btn("all", "全部 " + jobs.length, !only ? "selected" : "")}${btn("issues", "异常 " + jobs.filter(issues).length, only ? "selected" : "")}</div>${btn("fault", "模拟发送中断")}</div><div class="split"><section class="card list">${list.map((x) => btn("select:" + x.id, `<span>#${x.no} · ${names[x.st]}<small>任务 T${x.id} · ${x.type} · ${devices[x.main]}</small></span><strong class="${issues(x) ? "bad" : ""}">${x.status}</strong>`, x === j ? "focus" : "")).join("") || "<p>没有待核对的打印任务。</p>"}</section>
 ${
   j
     ? `<section class="card pad" id="trace"><div class="row"><h2>任务 T${j.id}</h2>${btn("snapshot", "原票快照")}</div>
 <p>${issues(j) && started(j) ? "档口已有制作进度，请先与厨房核对，停止重发。" : j.status === "结果未知" ? "发送途中断连。请先到档口确认纸票和制作情况，禁止自动转印。" : issues(j) ? "已确认未送达，可重试或转到备用设备。" : "记录的是发送或人工处置结果。制作进度请在 KDS 核对。"}</p>
 <div class="group">${issues(j) && started(j) ? btn("seen", "确认已在制作 · 关闭异常", "primary") : j.status === "结果未知" ? btn("seen", "已收到 / 已在做", "primary") + btn("missing", "确认未出纸且未制作") : issues(j) ? btn("retry", "重试原设备", "primary") + btn("backup", "转印 " + devices[j.spare]) : j.type === "测试" ? "" : btn("copy", "人工补打")}</div>
 <h3>处理记录</h3>${j.log.map((l) => `<p class="log">${l}</p>`).join("")}</section>`
     : ""
 }</div>`;
}
function preview() {
  const j = {
    type: "新单",
    no: 108,
    st: 0,
    source: "网页 · 自取",
    items: sample().slice(0, 2),
    format,
  };
  return `<div class="split"><section class="card pad"><h2>炒锅 · 新单示例</h2><p>模板应用于后续新票。菜名随语言切换，顾客备注保留原文。</p>${[
    ["lang", "菜名语言", ["中英双语", "English", "中文"]],
    ["width", "纸宽示意", ["80 mm", "58 mm"]],
    ["font", "字号", ["标准", "放大"]],
  ]
    .map(
      ([k, t, v]) =>
        `<label class="row">${t}${select(k, v, format[k], t)}</label>`,
    )
    .join("")}
 <label class="row">强调特殊做法<input type="checkbox" data-key="note" ${format.note ? "checked" : ""}></label>${btn("test", "模拟测试打印", "primary")}</section><div class="mat">${paper(j)}</div></div>`;
}
function setup() {
  return (
    `<p>每个档口可选择主打与备用设备。设置只影响新来单。KDS 总览保留全部档口，纯纸档口可由前台代录进度。</p><div class="cards">` +
    config
      .map(
        (
          r,
          i,
        ) => `<section class="card pad"><h2>${names[i]}</h2><p>${["热菜、米饭", "春卷、锅贴", "汤羹", "茶饮"][i]}</p>
 ${["output", "main", "spare"].map((k, b) => `<label class="row">${["输出", "主打", "备用"][b]}${select(k + ":" + i, b ? devices : ["纸票 + KDS", "仅纸票", "仅 KDS"], r[k], names[i] + k)}</label>`).join("")}</section>`,
      )
      .join("") +
    "</div>"
  );
}
document.onchange = (e) => {
  const [k, i] = e.target.dataset.key.split(":"),
    v = +e.target.value;
  if (k === "kind") kind = v;
  else if (i !== undefined) {
    const r = config[i];
    if (k !== "output" && v === r[k === "main" ? "spare" : "main"])
      toast("主打与备用设备不能相同");
    else r[k] = v;
  } else format[k] = k === "note" ? e.target.checked : v;
  render();
};
function changeJob(status, msg) {
  job.status = status;
  job.log.push(now() + " · 林悦 · " + msg);
  only = false;
}
document.onclick = (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const [a, n, k] = b.dataset.a.split(":"),
    o = orders.find((y) => y.no === +n),
    x = o?.items[k];
  if (a === "close") return modal.close();
  if (a === "reset") return location.reload();
  if (a === "tab") {
    $("#notice").textContent = "";
    page = +n;
    window.history.replaceState(null, "", "#" + keys[page]);
    window.scrollTo(0, 0);
  }
  if (a === "station") station = +n;
  if (a === "new") {
    add(orders[0].no + 1, "网页 · 自取", 0, sample());
    station = -1;
    kind = 0;
    only = false;
    job = jobs[0];
    toast("已送厨 #" + orders[0].no + " · 5 项制作任务");
  }
  if (a === "step") {
    x.status = (x.status + 1) % 3;
    x.packed = false;
  }
  if (a === "finish")
    o.items
      .filter((y) => station < 0 || y.st === station)
      .forEach((y) => (y.status = 2));
  if (a === "pack" && x.status === 2) x.packed = !x.packed;
  if (a === "handoff" && o.items.every((y) => y.packed)) o.done = true;
  if (a === "change") {
    const y = o.items[0],
      before = y.note;
    y.note = before.includes("免葱") ? "少辣 · 酱另放" : "免葱 · 酱另放";
    y.status = 0;
    y.packed = false;
    ticket(o, 0, [{ ...y, note: before + " → " + y.note }], "改单");
    toast("已更新左宗鸡做法，请核对原任务");
  }
  if (a === "all" || a === "issues") only = a === "issues";
  if (a === "select") job = jobs.find((j) => j.id === +n);
  if (a === "fault") {
    job = ticket(
      { no: 999, source: "测试 · 不制作" },
      0,
      sample().slice(0, 1),
      "测试",
      "结果未知",
    );
    only = false;
  }
  if (a === "snapshot") return popup("任务 T" + job.id, paper(job));
  if (a === "seen") changeJob("已核对", "已收到或已在做，停止重发");
  if (a === "missing") changeJob("待重发", "人工确认未收到且未制作，允许重发");
  if (
    (a === "retry" || a === "backup") &&
    job.status !== "结果未知" &&
    !started(job)
  )
    changeJob(
      "已发送",
      (a === "backup"
        ? "转印至 " + devices[job.spare]
        : "重试 " + devices[job.main]) + " · 模拟发送成功",
    );
  if (a === "copy")
    return popup(
      "补打确认",
      "<p>请确认厨房知情。补打标明原任务号，不新增制作任务。</p>",
      btn("confirm", "确认补打", "primary"),
    );
  if (a === "confirm") {
    const original = job;
    original.log.push(now() + " · 林悦 · 补打 T" + (serial + 1));
    job = {
      ...original,
      id: ++serial,
      type: "补打 T" + original.id,
      status: "已发送",
      log: [
        now() +
          " · 林悦 · 补打原任务 T" +
          original.id +
          " → " +
          devices[original.main],
      ],
    };
    jobs.unshift(job);
    modal.close();
  }
  if (a === "test") {
    window.history.replaceState(null, "", "#print");
    job = ticket(
      { no: 108, source: "测试 · 不制作" },
      0,
      sample().slice(0, 2),
      "测试",
    );
    only = false;
    page = 2;
  }
  render();
  if (a === "select" && innerWidth < 760) $("#trace").scrollIntoView();
};
render();
setInterval(clock, 1000);
