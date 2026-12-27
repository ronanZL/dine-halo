"use strict";
const $ = (s) => document.querySelector(s),
  modal = $("dialog");
const ids = ["C12", "A05", "R03", "C08", "D12", "A01"];
const descriptions = [
  "微辣 · 配主食和汤",
  "香煎 · 6 只",
  "不辣 · 鸡肉时蔬",
  "不辣 · 配主食和汤",
  "不辣 · 鲜嫩牛肉",
  "香脆 · 1 条",
];
const modes = ["菜单助手", "智能配餐", "再来一单"],
  routes = ["menu", "plan", "again"];
const money = (v) => "$" + (v / 100).toFixed(2);
const line = (i, r = 0, s = 0) => ({ i, r, s, no: false, side: false });
const combo = (x) => [0, 3].includes(x.i);
const price = (x) =>
  dish(ids[x.i]).price + (combo(x) ? Object.values(rice)[x.r] : 0);
const sum = (a) => a.reduce((n, x) => n + price(x), 0);
const soups = ["蛋花汤", "酸辣汤"];
const detail = (x) =>
  [
    ...(combo(x) ? [Object.keys(rice)[x.r], soups[x.s] || "待选汤"] : []),
    x.no ? "免葱" : "",
    x.side ? "酱另放" : "",
  ]
    .filter(Boolean)
    .join(" · ");
const photo = (i) =>
  `<div class="food" style="background-position:${(i % 3) * 50}% ${i > 2 ? 100 : 0}%"></div>`;
const btn = (action, label, c = "", attrs = "") =>
  `<button class="${c}" data-a="${action}" ${attrs}>${label}</button>`;
const escapeText = (t) =>
  t.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
let mode = Math.max(0, routes.indexOf(location.hash.slice(1))),
  bag = [],
  draft,
  editing,
  guest = "",
  timer;
let count = 2,
  budget = 35,
  variant = 0,
  mild = false,
  plan = [],
  filter = 0;
const historyMeal = [line(0, 0, 1), line(3), line(5)];
let again = structuredClone(historyMeal);
let chats = [[], [], []];
const filters = [
  "全部",
  "午餐套餐",
  "主食",
  "小吃",
  "不辣鸡肉",
  "牛肉",
  "微辣",
  "鸡肉",
  "不辣",
];
const groups = [
  [0, 1, 2, 3, 4, 5],
  [0, 3],
  [2],
  [1, 5],
  [3, 2],
  [4],
  [0],
  [0, 2, 3],
  [1, 2, 3, 4, 5],
];
function makePlan() {
  const choices = mild ? [3, 2, 4] : [0, 3, 2, 4];
  plan = Array.from({ length: count }, (_, j) =>
    line(choices[(variant + j) % choices.length]),
  );
  if (sum(plan) > budget * 100)
    plan = Array.from({ length: count }, () => line(3));
  if (sum(plan) + 895 <= budget * 100) plan.push(line(1));
  else if (sum(plan) + 325 <= budget * 100) plan.push(line(5));
}
makePlan();
function chat() {
  const prompts = [
    ["想吃不辣的鸡肉", "看看午餐套餐", "两份 C12，一份换炒饭"],
    ["四个人，预算 $60", "都不要辣", "换一组"],
    ["第一份换炒饭", "去掉春卷", "第一份换蛋花汤"],
  ][mode];
  return `<aside><div class="intro"><div class="eyebrow">${icon("ai")} 松庭 AI</div><h2>${["今天想吃点什么？", "这顿怎么搭？", "还是老样子吗？"][mode]}</h2>
 <p>${["告诉我口味或想吃的菜，我来帮你挑。", "告诉我人数和预算，我来搭配主菜和小吃。", "这是上次的自取单，可以直接说想改哪里。"][mode]}</p></div>
 <div class="log" aria-live="polite">${chats[mode].map(([q, a]) => `<div class="you">${escapeText(q)}</div><div class="reply">${a}</div>`).join("")}</div>
 <div class="suggest">${prompts.map((q) => btn("ask:" + q, q + " ↗")).join("")}</div>
 <form id="ask"><input aria-label="询问松庭 AI" placeholder="${["试试「不辣的鸡肉」", "几个人，预算多少？", "说说想怎么改…"][mode]}" maxlength="100" required autocomplete="off"><button aria-label="发送">↑</button></form>
 <small>Powered by DineHalo · 模拟对话</small></aside>`;
}
function card(i) {
  const d = dish(ids[i]),
    n = bag.filter((x) => x.i === i).length;
  return btn(
    "pick:" + i,
    photo(i) +
      `<div class="caption"><b>${d.cn}</b><small>${d.en}</small><p>${descriptions[i]}</p><div class="row"><strong>${money(d.price)}</strong><span class="plus">${n ? n + " · " : ""}${icon("plus", 18)}</span></div></div>`,
    "card",
  );
}
function row(x, j, type) {
  let d = dish(ids[x.i]);
  return `<article>${photo(x.i)}<div class="grow"><b>${d.cn}</b><small>${detail(x) || descriptions[x.i]}</small>
 ${btn("edit:" + type + ":" + j, "调整", "link")} ${type === "plan" ? btn("swap:" + j, "换一道", "link") : btn("remove:" + type + ":" + j, "移除", "link")}</div><b>${money(price(x))}</b></article>`;
}
function content() {
  if (!mode)
    return `<div class="row"><h1>${filter ? filters[filter] : "人气好菜"} <em>${groups[filter].length}</em></h1><span class="status">● 营业中 · 自取 20 分钟</span></div>
 <div class="tabs">${filters
   .slice(0, Math.max(4, filter + 1))
   .map((t, i) =>
     i < 4 || i === filter
       ? btn("filter:" + i, t, filter === i ? "on" : "")
       : "",
   )
   .join("")}</div>
 <div class="grid">${groups[filter].map(card).join("")}</div>`;
  const a = mode === 1 ? plan : again,
    over = mode === 1 && sum(a) > budget * 100;
  return `<div class="row"><h1>${mode === 1 ? "搭一桌好菜" : "上次的午餐"}</h1>${btn(mode === 1 ? "shuffle" : "restore", icon("reset", 16) + (mode === 1 ? "换一组" : "恢复原单"), "link")}</div>
 ${
   mode === 1
     ? `<div class="settings">用餐人数 ${btn("count:-1", "−")}${count}${btn("count:1", "+")} <label>税前预算 $ <input type="number" id="budget" min="1" max="500" value="${budget}"></label>${btn("mild", mild ? "✓ 不辣" : "不辣", mild ? "on" : "")}</div>`
     : `<p>模拟历史订单 #1028 · 原价 ${money(sum(historyMeal))} · 仅在本页演示</p><div class="history">${historyMeal.map((x) => dish(ids[x.i]).cn + " " + detail(x)).join("　/　")}</div>`
 }
 ${mode === 1 ? `<div class="row"><b>每人约 ${money(Math.round(sum(plan) / count))}</b><span class="${over ? "warn" : ""}">已用预算 ${Math.round(sum(plan) / budget)}%</span></div><progress max="${budget * 100}" value="${sum(plan)}" aria-label="预算使用"></progress>` : ""}
 ${a.map((x, j) => row(x, j, mode === 1 ? "plan" : "again")).join("")}
 <div class="row total"><b>税前小计　${money(sum(a))}</b><span class="${over ? "warn" : ""}">${mode === 1 ? (over ? "超出预算 " : "预算剩余 ") + money(Math.abs(budget * 100 - sum(a))) : "比原单 " + (sum(a) >= sum(historyMeal) ? "+" : "−") + money(Math.abs(sum(a) - sum(historyMeal)))}</span></div>
 ${btn("batch", "整组加入购物袋 · " + money(sum(a)), "primary", over || !a.length ? "disabled" : "")}`;
}
function render() {
  $("header").innerHTML =
    `<div class="brand"><i>松</i><div>松庭小馆<small>PINE GARDEN</small></div></div><nav>${modes.map((t, i) => btn("mode:" + i, icon(["ai", "people", "reset"][i], 17) + t, i === mode ? "active" : "")).join("")}</nav>` +
    btn(
      "bag",
      icon("bag") +
        "购物袋 " +
        bag.length +
        (bag.length ? " · " + money(sum(bag)) : ""),
      "bag",
    );
  $("main").innerHTML = chat() + "<section>" + content() + "</section>";
  $(".log").scrollTop = $(".log").scrollHeight;
}
function notify(t) {
  $("#notice").textContent = t;
  clearTimeout(timer);
  timer = setTimeout(() => ($("#notice").textContent = ""), 2400);
}
function show(title, html, lock = false) {
  modal.innerHTML =
    `<div class="row"><h2>${title}</h2>${lock ? "" : btn("close", icon("close"), "", 'aria-label="关闭"')}</div>` +
    html;
  if (!modal.open) modal.showModal();
}
function source(k) {
  return { plan, again, bag }[k];
}
function options() {
  const d = dish(ids[draft.i]);
  const opt = (key, values) =>
    values
      .map((v, i) =>
        btn("set:" + key + ":" + i, v, draft[key] === i ? "on" : ""),
      )
      .join("");
  show(
    d.cn,
    photo(draft.i) +
      `<p>${d.en} · ${money(d.price)}</p>
 ${combo(draft) ? `<b>主食 · 必选</b><div class="tabs">${opt("r", ["白饭", "炒饭 +$1.50", "捞面 +$2"])}</div><b>汤 · 必选</b><div class="tabs">${opt("s", soups)}</div>` : ""}
 <b>做法 · 可选</b><div class="tabs">${btn("toggle:no", "免葱", draft.no ? "on" : "")}${btn("toggle:side", "酱另放", draft.side ? "on" : "")}</div>
 ${btn("save", (editing ? "保存调整" : "加入购物袋") + " · " + money(price(draft)), "primary", combo(draft) && draft.s < 0 ? "disabled" : "")}`,
  );
}
function cart() {
  show(
    "购物袋 · " + bag.length,
    bag.length
      ? bag.map((x, j) => row(x, j, "bag")).join("") +
          `<p>门店自取 · 到店付款 · 税费以门店为准</p><form id="checkout"><input required maxlength="24" placeholder="取餐名（请用化名）" aria-label="取餐名" value="${escapeText(guest).replaceAll('"', "&quot;")}"><button class="primary">模拟提交 · 税前 ${money(sum(bag))}</button></form>`
      : "<p>还没有选菜。</p>" + btn("close", "继续浏览", "primary"),
  );
}
let pair = null;
function ask(q) {
  let a = "",
    t = q.toLowerCase();
  if (mode === 0) {
    if (/两份|2份|two/.test(t) && /c12|左宗|tso/.test(t)) {
      chats[0] = chats[0].map(([q, a]) => [q, a.split("<button")[0]]);
      pair = [line(0, /炒饭|fried/.test(t) ? 1 : 0, -1), line(0, 0, -1)];
      filter = 1;
      a =
        "两份左宗鸡午餐，" +
        (pair[0].r ? "第一份换炒饭，" : "") +
        "每份还需要选汤。" +
        pairButtons();
    } else {
      const map = [
        [/不辣.*鸡|mild.*chicken|chicken.*mild/, 4],
        [/不辣|mild/, 8],
        [/套餐|午餐|lunch/, 1],
        [/小吃|锅贴|春卷|roll|potsticker/, 3],
        [/牛|beef/, 5],
        [/辣|spicy|左宗|tso|c12/, 6],
        [/面|noodle|mein/, 2],
        [/鸡|chicken/, 7],
        [/全部|all/, 0],
      ];
      const f = map.find(([r]) => r.test(t));
      if (f) {
        filter = f[1];
        a =
          "已显示" +
          filters[filter] +
          "，共 " +
          groups[filter].length +
          " 道。" +
          (filter === 4
            ? "芝麻鸡配饭和汤，想吃面可以选鸡肉捞面。"
            : "点击菜品调整做法。");
      }
    }
  } else if (mode === 1) {
    const n = t.match(/([一二两三四五六\d]+)\s*(?:人|位|个|people)/),
      b =
        t.match(/(?:预算\s*\$?|\$|under )\s*(\d+)/) ||
        t.match(/(\d+)\s*(?:元|美元|刀)/);
    const c = n
      ? Number(n[1]) ||
        { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6 }[n[1]]
      : count;
    if (!(c >= 1 && c <= 6) || (b && (+b[1] > 500 || +b[1] < 1)))
      a = "演示支持 1–6 人，税前预算 $1–500。";
    else if (n || b || /换|不辣|不要辣|mild/.test(t)) {
      count = c;
      if (b) budget = +b[1];
      if (/不辣|不要辣|mild/.test(t)) mild = true;
      if (/换/.test(t)) variant++;
      makePlan();
      a =
        sum(plan) > budget * 100
          ? "预算不足以每人配一份主餐，请调整预算。"
          : `已为 ${count} 人搭配，税前 ${money(sum(plan))}。可以逐道换菜。`;
    }
  } else {
    let x = again[/第二|第2/.test(t) ? 1 : 0];
    if (/去掉春卷|no spring/.test(t) && again.some((y) => y.i === 5)) {
      again = again.filter((y) => y.i !== 5);
      a = "已移除春卷。";
    } else if (x && combo(x) && /炒饭|白饭|蛋花|酸辣|fried rice/.test(t)) {
      if (/炒饭|fried rice/.test(t)) x.r = 1;
      if (/白饭/.test(t)) x.r = 0;
      if (/蛋花/.test(t)) x.s = 0;
      if (/酸辣/.test(t)) x.s = 1;
      a = dish(ids[x.i]).cn + "已调整为" + detail(x) + "。";
    }
  }
  chats[mode].push([
    q,
    a || "演示暂时无法处理这句话，未修改订单。试试下方的快捷提问。",
  ]);
  render();
}
function pairButtons() {
  return (
    " " +
    soups
      .map((s, i) =>
        btn("soup:" + i, "第" + (pair[0].s < 0 ? 1 : 2) + "份 · " + s, "link"),
      )
      .join("")
  );
}
document.addEventListener("submit", (e) => {
  e.preventDefault();
  const v = e.target.querySelector("input").value.trim();
  if (!v) return;
  if (e.target.id === "ask") ask(v);
  else {
    guest = v;
    show(
      "已模拟接单",
      `<h1># A108</h1><p>${escapeText(v)} · 预计 20 分钟后自取</p><b>到店付款 · 税前 ${money(sum(bag))}</b><p>仅用于体验，未收款，未发送至门店。</p>` +
        btn("close", "完成", "primary"),
      true,
    );
    bag = [];
    guest = "";
    render();
  }
});
document.addEventListener("input", (e) => {
  if (e.target.closest("#checkout")) guest = e.target.value;
});
document.addEventListener("change", (e) => {
  if (e.target.id === "budget") {
    budget = Math.max(1, Math.min(500, Math.round(+e.target.value)));
    makePlan();
    render();
  }
});
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-a]");
  if (!el) return;
  const [action, k, v] = el.dataset.a.split(":"),
    i = +k;
  switch (action) {
    case "mode":
      mode = i;
      clearTimeout(timer);
      $("#notice").textContent = "";
      history.replaceState(null, "", "#" + routes[i]);
      window.scrollTo(0, 0);
      break;
    case "filter":
      filter = i;
      break;
    case "ask":
      return ask(k);
    case "soup":
      if (!pair) return;
      pair.find((x) => x.s < 0).s = i;
      chats[0] = chats[0].map(([q, a]) => [q, a.split("<button")[0]]);
      if (pair[1].s < 0)
        chats[0].push([soups[i], "第二份呢？" + pairButtons()]);
      else {
        bag.push(...pair);
        chats[0].push([
          soups[i],
          "两份已加入购物袋，税前 " + money(sum(pair)) + "。",
        ]);
        pair = null;
      }
      break;
    case "count":
      count = Math.max(1, Math.min(6, count + i));
      makePlan();
      break;
    case "shuffle":
      variant++;
      makePlan();
      break;
    case "mild":
      mild = !mild;
      makePlan();
      break;
    case "swap": {
      const choices =
        plan[i].i === 5 || plan[i].i === 1
          ? [1, 5]
          : mild
            ? [2, 3, 4]
            : [0, 2, 3, 4];
      plan[i] = line(
        choices[(choices.indexOf(plan[i].i) + 1) % choices.length],
      );
      break;
    }
    case "restore":
      again = structuredClone(historyMeal);
      break;
    case "batch":
      bag.push(...structuredClone(mode === 1 ? plan : again));
      render();
      return cart();
    case "pick":
      draft = line(i, 0, -1);
      editing = null;
      return options();
    case "edit":
      editing = [k, +v];
      draft = { ...source(k)[v] };
      return options();
    case "set":
      draft[k] = +v;
      return options();
    case "toggle":
      draft[k] = !draft[k];
      return options();
    case "save":
      if (editing) source(editing[0])[editing[1]] = draft;
      else bag.push(draft);
      render();
      if (editing?.[0] === "bag") return cart();
      modal.close();
      return notify(editing ? "已保存" : "已加入购物袋");
    case "remove":
      source(k).splice(+v, 1);
      render();
      if (k === "bag") cart();
      return;
    case "bag":
      return cart();
    case "close":
      modal.close();
      return;
  }
  render();
});
render();
