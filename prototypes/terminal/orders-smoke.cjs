const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const assert = require("node:assert/strict");
const path = require("node:path");
(async () => {
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    for (const width of [1366, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(3000);
      const act = (k) => page.click('[data-act="' + k + '"]'),
        op = (k) => page.click('[data-op="' + k + '"]');
      const check = async (r) =>
        assert.match(await page.innerText("#detail"), r);
      await page.goto(
        require("node:url").pathToFileURL(path.join(__dirname, "index.html"))
          .href,
      );
      await act("orders");
      await check(/ITEM_NOT_FOUND/);
      if (process.env.PREVIEW)
        await page.screenshot({
          path: path.join(process.env.PREVIEW, "orders" + width + ".jpg"),
        });
      await op("view:2");
      await op("view:1");
      await op("filter:0");
      await op("repeat");
      await check(/厨房任务 0/);
      await op("role");
      await op("check");
      await op("cancel");
      await check(/未生成 POS/);
      await op("check");
      await op("commit");
      await op("repeat");
      await check(/建单 2 次 · 厨房任务 1/);
      await check(/L12 → C12/);
      await op("exit");
      await act("lookup");
      await page.fill("#desk input", "IN-603");
      await op("pick:EXT-3102");
      await check(/PROCESS_ERROR/);
      await op("role");
      await op("check");
      await op("commit");
      await check(/厨房任务 1/);
      await op("exit");
      assert.equal(await page.innerText("#issueCount"), "0 异常");
      assert.deepEqual(errors, []);
      console.log(width, "OK");
      await page.close();
    }
  } finally {
    await browser.close();
  }
})();
