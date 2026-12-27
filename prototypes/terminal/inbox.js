"use strict";
(() => {
  const panel = document.createElement("dialog");
  panel.id = "desk";
  panel.setAttribute("aria-label", "订单中心");
  document.body.append(panel);
  const q = (s) => panel.querySelector(s);
  const button = (id, t, c = "", extra = "") =>
    `<button data-op="${id}" class="${c}" ${extra}>${t}</button>`;
  const safe = (t) =>
    String(t)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
  const labels = ["待处理", "待接单", "制作中", "待取餐", "已完成"];
  let data, selected, view, filter, quick, confirm, manager, search, expanded;
  function reset() {
    data = [
      [
        "WEB-8241",
        "自营网页",
        "左宗鸡午餐 · 炒饭 / 蛋花汤",
        1445,
        "已付",
        0,
        "ITEM_NOT_FOUND",
        "渠道菜号 L12 未匹配 · 尚未创建 POS 单",
      ],
      [
        "EXT-3102",
        "外部渠道",
        "鲜肉锅贴 × 1",
        895,
        "到店付",
        0,
        "PROCESS_ERROR",
        "建单时服务异常 · 本次事务已回滚",
      ],
      ["WEB-8240", "自营网页", "芝麻鸡午餐 · 白饭 / 蛋花汤", 1250, "到店付", 1],
      ["TEL-231", "电话", "西兰花牛肉 × 1", 1795, "到店付", 2],
      ["WEB-8239", "自营网页", "鸡肉捞面 × 1", 1295, "已付", 3],
      ["GO-350", "打包", "春卷 × 2", 650, "已付", 4],
    ].map(([id, channel, item, cents, pay, state, code, reason], j) => {
      let stamp = "12:" + String(20 - j).padStart(2, "0");
      return {
        id,
        channel,
        item,
        cents,
        pay,
        state,
        code,
        reason,
        rid: "IN-" + (604 - j),
        pos: state >= 2 ? "P" + (400 - j) : "",
        attempt: state === 1 ? 0 : 1,
        jobs: state >= 2 ? 1 : 0,
        events: [
          [stamp + ":01", "渠道接入 · 已保存来单 " + id],
          [stamp + ":02", code ? reason : labels[state]],
        ],
      };
    });
    selected = data[0];
    view = 0;
    filter = -1;
    manager = false;
    confirm = "";
    search = "";
    expanded = false;
  }
  function rows() {
    return [
      ...data,
      ...Object.values(orders)
        .filter((o) => o.pending)
        .map((o) => ({
          id: o.pending.ref,
          channel: o.id + " 桌 · 刷卡机 01",
          pos: String(o.num),
          item: "刷卡结果待查",
          cents: o.pending.amount,
          pay: "待核对",
          state: 0,
          code: "PAYMENT_UNKNOWN",
          reason: o.pending.escalated
            ? "已转经理 · 请勿再次收款"
            : "响应超时 · 请勿再次收款",
          tableId: o.id,
          events: log
            .filter((x) => x.num === o.num)
            .reverse()
            .map((x) => [x.t, x.msg]),
        })),
      ...history.map((o) => ({
        id: "POS-" + o.num,
        refs: o.paid.map(p=>p.ref).filter(Boolean).join(" "),
        channel: where(o),
        item: o.lines.map((x) => x.name + " × " + x.qty).join("、"),
        cents: total(o),
        pay: o.paid.some((p) => p.returned)
          ? o.paid.every((p) => p.returned === p.value + p.tip)
            ? "已退款"
            : "部分退款"
          : "已付",
        state: 4,
        pos: String(o.num),
        events: log
          .filter((x) => x.num === o.num)
          .reverse()
          .map((x) => [x.t, x.msg]),
      })),
    ];
  }
  function badge() {
    document.getElementById("issueCount").textContent =
      data.filter((x) => !x.state).length + Number(!!tender.busy()) + " 异常";
  }
  function open(short) {
    quick = short;
    confirm = "";
    expanded = !quick;
    search = "";
    filter = -1;
    selected = data.find((x) => !x.state) || data[0];
    panel.classList.toggle("drawer", quick);
    panel.innerHTML = `<div class="head"><h2>${quick ? "快捷查单" : "订单中心"}</h2>${quick ? button("full", "全部订单", "soft") : button("role", manager ? "经理 · 林悦" : "前台 · 林悦", "soft")}${button("exit", icon("close"), "", 'aria-label="返回点餐"')}</div>
 <div class="hintline">松庭小馆　/　01 号机　·　模拟营业，刷新重置</div>
 <div class="tools"><input aria-label="查找订单" placeholder="渠道单号、接收编号、POS 单号、菜名"><div id="views"></div></div>
 <div id="work"><div class="list"><div id="filters"></div><div id="results"></div></div><div id="detail"></div></div>`;
    q("input").oninput = (e) => {
      search = e.target.value.trim().toLowerCase();
      confirm = "";
      filter = -1;
      expanded = !quick;
      draw();
    };
    if (!panel.open) panel.showModal();
    draw();
  }
  function card(x) {
    return button(
      "pick:" + x.id,
      `<b>${safe(x.id)}<small>${safe(x.channel)}</small></b><span>${safe(x.item)}<small>${x.pos ? "POS " + x.pos : "未建单 · " + x.rid}</small></span><b>${money(x.cents)}<small>${x.pay}</small></b><span class="stage s${x.state}">${labels[x.state]}</span>`,
      "entry " + (selected?.id === x.id ? "sel" : ""),
    );
  }
  function draw() {
    badge();
    const all = rows().filter((x) =>
      [x.id, x.rid, x.item, x.channel, x.pos, x.code, x.refs].some(
        (v) => v && v.toLowerCase().includes(search),
      ),
    );
    const list = all.filter((x) => filter < 0 || x.state === filter);
    selected = list.find((x) => x.id === selected?.id) || list[0];
    const layout = quick ? 1 : view;
    q("#views").innerHTML = quick
      ? ""
      : ["表格", "卡片", "看板"]
          .map((v, i) => button("view:" + i, v, view === i ? "chosen" : ""))
          .join("");
    q("#filters").innerHTML = ["全部", ...labels]
      .map((v, i) =>
        button(
          "filter:" + (i - 1),
          v +
            " " +
            (i ? all.filter((x) => x.state === i - 1).length : all.length),
          filter === i - 1 ? "chosen" : "",
        ),
      )
      .join("");
    q("#results").className = "v" + layout;
    q("#results").innerHTML = !list.length
      ? "<p>没有匹配的接收记录。请核对门店与渠道单号，再向渠道查投递结果。</p>"
      : layout === 2
        ? labels
            .map((v, i) => {
              const group = list.filter((x) => x.state === i);
              return group.length
                ? `<div><h3>${v} · ${group.length}</h3>${group.map(card).join("")}</div>`
                : "";
            })
            .join("")
        : list.map(card).join("");
    q(".list").hidden = quick && expanded;
    q("#detail").hidden = !selected || !expanded;
    if (!selected) return;
    const x = selected,
      failed = !x.state;
    const action =
      x.state === 1
        ? "确认接单"
        : x.code === "ITEM_NOT_FOUND"
          ? "核对菜品并重试"
          : "重试建单";
    const permission = !manager && failed;
    q("#detail").innerHTML =
      `` +
      (quick ? button("back", "← 返回结果", "link") : "") +
      `<div class="between"><h2>${safe(x.id)}</h2><b class="stage s${x.state}">${labels[x.state]}</b></div>
 <small>${x.rid || "本机"} · ${x.pos ? "POS " + x.pos : "未生成 POS 单号"}</small>
 <p>${safe(x.item)}</p><div class="between"><b>${money(x.cents)} · ${x.pay}</b>${x.rid ? `<small>建单 ${x.attempt} 次 · 厨房任务 ${x.jobs}</small>` : ""}</div>
 ${failed ? `<div class="reason"><b>${x.reason}</b><small>${x.code} · ${x.pay === "已付" ? "请勿再次收款" : "未发厨房任务"}</small></div>` : ""}
 ${x.tableId ? button("queryTx", "返回原桌查交易", "primary widebtn") : x.state < 2 ? (confirm ? `<div class="checkarea">${x.code === "ITEM_NOT_FOUND" ? "本单映射 L12 → C12 左宗鸡午餐<br>炒饭 +$1.50 · 蛋花汤 · 总价 $14.45" : x.code ? "模拟服务已恢复，原事务已回滚" : "核对餐品及取餐状态"}<p>模拟复核通过 · 原单仍有效，无重复单。确认后生成一张厨房任务。</p>${button("commit", "确认并送厨", "primary")}${button("cancel", "返回")}</div>` : button(permission ? "role" : "check", permission ? "切换经理处理（模拟）" : action, "primary widebtn")) : ""}
 ${x.rid ? button("repeat", "模拟渠道重复推送", "soft widebtn") : ""}
 <h3>处理时间线</h3>
 ${[...x.events]
   .reverse()
   .map(
     ([t, m]) => `<div class="event"><small>${safe(t)}</small>${safe(m)}</div>`,
   )
   .join("")}`;
  }
  function event(x, msg) {
    x.events.push([new Date().toLocaleTimeString("en-GB"), msg]);
  }
  panel.onclick = (e) => {
    e.stopPropagation();
    const op = e.target.closest("button")?.dataset.op;
    if (!op) return;
    const [key, v] = op.split(":");
    const x = selected;
    if (key === "exit") return panel.close();
    if (key === "full") return open(false);
    if (key === "queryTx" && x.tableId) {
      panel.close();
      change(0);
      go(x.tableId);
      return checkout();
    }
    if (
      key === "commit" &&
      x &&
      confirm === x.id &&
      x.state < 2 &&
      !x.pos &&
      (manager || x.state === 1)
    ) {
      const actor = (manager ? "经理" : "前台") + "林悦 · 01 号机";
      if (x.code === "ITEM_NOT_FOUND")
        event(x, actor + " · 仅本单映射 L12 → C12，价格不变");
      x.attempt++;
      x.pos = "P-" + x.rid;
      x.jobs++;
      x.state = 2;
      filter = -1;
      event(x, actor + " · 已建单 " + x.pos + "，已排入厨房队列，未发起扣款");
    }
    confirm = "";
    if (key === "role") manager = !manager;
    if (key === "back") expanded = false;
    if (key === "view") view = +v;
    if (key === "filter") filter = +v;
    if (key === "pick") {
      selected = rows().find((y) => y.id === v);
      expanded = true;
    }
    if (key === "check" && x) confirm = x.id;
    if (key === "repeat" && x?.rid)
      event(x, "重复推送 · 命中 " + x.rid + "，保留现状，无新增交易或厨房任务");
    draw();
    if (key === "pick" && innerWidth <= 850) q("#detail").scrollIntoView();
  };
  panel.onclose = () => {
    manager = false;
  };
  window.orderDesk = { reset, open, badge };
  reset();
  badge();
  if (location.hash === "#orders") open(false);
})();
