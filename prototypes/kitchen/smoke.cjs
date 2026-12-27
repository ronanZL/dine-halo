const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const assert = require("node:assert/strict"),
  path = require("node:path");
(async () => {
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    for (const width of [1366, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 860 } });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(2600);
      const el = (a) => page.locator('[data-a="' + a + '"]'),
        click = (a) => el(a).first().click(),
        get = (s) => page.evaluate(s);
      const check = async (n) => {
        assert(
          await get("document.documentElement.scrollWidth<=innerWidth"),
          n,
        );
        if (process.env.PREVIEW)
          await page.screenshot({
            path: path.join(process.env.PREVIEW, n + width + ".jpg"),
          });
      };
      await page.goto(
        require("node:url").pathToFileURL(path.join(__dirname, "index.html"))
          .href,
      );
      await check("kds");
      await click("station:0");
      await click("finish:108");
      await click("tab:1");
      await click("pack:108:0");
      assert(await el("handoff:108").isDisabled());
      await check("expo");
      await click("tab:0");
      await click("step:108:0");
      assert.equal(await get("orders[0].items[0].packed"), false);
      await click("change:108");
      assert.equal(await get("jobs[0].type"), "改单");
      await click("tab:2");
      await click("issues");
      await check("print");
      assert.equal(await el("backup").count(), 0);
      await click("seen");
      await click("issues");
      await click("backup");
      assert.equal(await get("jobs.filter(issues).length"), 0);
      await click("copy");
      await click("confirm");
      assert.equal(await get("orders[0].items.length"), 5);
      await click("tab:3");
      await page.selectOption("[data-key=lang]", "1");
      await check("preview");
      await click("test");
      await click("snapshot");
      assert.match(await page.innerText("dialog"), /General Tso/);
      await click("close");
      await click("tab:4");
      await check("setup");
      await page.selectOption('[data-key="main:0"]', "2");
      await click("new");
      assert.equal(await get("jobs.find(j=>j.no===109&&j.st===0).main"), 2);
      await click("tab:0");
      await click("finish:108");
      await click("tab:1");
      for (let i = 0; i < 5; i++) await click("pack:108:" + i);
      await click("handoff:108");
      assert(await get("orders.find(o=>o.no===108).done"));
      await page.reload();
      await click("tab:0");
      await click("step:108:3");
      await click("tab:2");
      await click("issues");
      await click("select:9");
      assert.equal(await el("backup").count(), 0);
      await click("seen");
      await click("fault");
      await click("missing");
      await click("retry");
      assert.equal(await get("job.status"), "已发送");
      assert.deepEqual(errors, []);
      console.log(width, "OK");
      await page.close();
    }
  } finally {
    await browser.close();
  }
})();
