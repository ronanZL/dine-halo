const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core"),
  assert = require("node:assert/strict"),
  path = require("node:path");
(async () => {
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    for (const width of [1366, 390]) {
      const p = await browser.newPage({ viewport: { width, height: 860 } }),
        errors = [];
      p.setDefaultTimeout(3000);
      p.on("pageerror", (e) => errors.push(e.message));
      const el = (a) => p.locator('[data-a="' + a + '"]').first(),
        c = (a) => el(a).click(),
        get = (s) => p.evaluate(s);
      const shot = async (n) => {
        assert(
          await get("document.documentElement.scrollWidth<=innerWidth"),
          n,
        );
        if (process.env.PREVIEW)
          await p.screenshot({
            path: path.join(process.env.PREVIEW, "op-" + n + width + ".jpg"),
          });
      };
      const settle = async (i, m) => {
        await c("settle:" + i);
        await c("settled:" + i + ":" + m);
      };
      await p.goto(
        require("node:url").pathToFileURL(path.join(__dirname, "index.html"))
          .href,
      );
      await shot("open");
      await p.selectOption("#device", "1");
      assert(await el("open").isDisabled());
      await p.selectOption("#device", "4");
      await c("open");
      assert.equal(await get("expected()"), 21000);
      await shot("cash");
      await c("move:1");
      await p.fill("#value", "300");
      await p.fill("#why", "TEST");
      await c("post:1");
      assert(await p.innerText("#error"));
      await c("close");
      await c("page:2");
      await shot("shift");
      await settle(0, 0);
      await settle(1, 2);
      assert.equal(await get("expected()"), 39000);
      await c("page:3");
      await c("input:1");
      await shot("count");
      assert(!(await p.innerText("body")).includes("$390.00"));
      await p.fill('[data-coin="0"]', "3");
      await p.fill('[data-coin="2"]', "4");
      await c("submit");
      assert.equal(await get("variance()"), -1000);
      await c("recount");
      await c("input:0");
      await p.fill("#actual", "388.00");
      await c("submit");
      await c("approve");
      await c("accept");
      assert(await p.innerText("#error"));
      await p.fill("#why", "复查差额");
      await c("accept");
      await c("page:4");
      assert(await el("final").isDisabled());
      await shot("close");
      await c("query");
      await p.fill("#why", "周宁 次日核对");
      await c("assign");
      await c("final");
      await c("seal");
      assert(
        await get(
          "snap.net+snap.tax+snap.tips===snap.paid&&snap.paid===snap.cash+snap.card+snap.web&&snap.wages===4700",
        ),
      );
      await shot("report");
      await c("trace");
      assert.match(await p.innerText("dialog"), /188.00/);
      await c("close");
      await c("evidence");
      await c("close");
      const before = await get("JSON.stringify(snap)");
      await c("page:4");
      await c("resolve");
      await p.fill("#why", "TX-1088");
      await c("append");
      assert.equal(await get("JSON.stringify(snap)"), before);
      await p.reload();
      await c("mode:1");
      await c("open");
      await c("move:1");
      await p.fill("#value", "5.01");
      await p.fill("#why", "杯子");
      await c("post:1");
      await c("page:2");
      await p.selectOption("#staff0", "1");
      await settle(0, 1);
      await p.selectOption("#staff1", "1");
      await settle(1, 1);
      assert.equal(await get("expected()"), 33799);
      await c("page:3");
      await c("skip");
      await p.fill("#why", "复核");
      await c("skipped");
      await c("page:4");
      await c("query");
      await c("result:1");
      await c("final");
      await c("seal");
      assert(
        await get(
          "snap.skip&&snap.count===null&&snap.wages===0&&snap.decision===1",
        ),
      );
      await p.reload();
      await c("open");
      await c("move:3");
      await p.fill("#value", "20");
      await p.fill("#why", "B");
      await c("post:3");
      assert.equal(await get("expected()+sum(transfers,x=>x.value)"), 31000);
      await c("page:2");
      await settle(0, 0);
      await settle(1, 2);
      await c("page:3");
      await p.fill("#actual", "370");
      await c("submit");
      await c("approve");
      await c("accept");
      await c("page:4");
      await c("query");
      await c("result:2");
      await c("page:0");
      await p.selectOption("#device", "1");
      await c("page:4");
      assert(await el("final").isDisabled());
      await c("page:0");
      await p.selectOption("#device", "0");
      await c("page:4");
      await c("final");
      await c("seal");
      assert(
        await get("snap.paid===89300&&snap.variance===0&&snap.decision===2"),
      );
      assert.deepEqual(errors, []);
      console.log(width, "OK", await get("snap.paid"));
      await p.close();
    }
  } finally {
    await browser.close();
  }
})();
