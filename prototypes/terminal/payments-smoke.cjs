const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core"),
  assert = require("node:assert/strict");
const path = require("node:path");
(async () => {
  const browser = await chromium.launch({ channel: "msedge" });
  try {
    for (const width of [1366, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 820 } }),
        errors = [];
      page.setDefaultTimeout(3000);
      page.on("pageerror", (e) => errors.push(e.message));
      const go = async () =>
        page.goto(
          require("node:url").pathToFileURL(path.join(__dirname, "index.html"))
            .href + "#payment",
        );
      const click = (a, v) =>
        page
          .locator(
            '[data-act="' +
              a +
              '"]' +
              (v === undefined ? "" : '[data-v="' + v + '"]'),
          )
          .first()
          .click();
      const get = (s) => page.evaluate(s);
      const shot = async (s) => {
        if (process.env.PREVIEW)
          await page.screenshot({
            path: path.join(process.env.PREVIEW, s + width + ".jpg"),
          });
      };
      await go();
      await click("byItem");
      await click("share", "0-1");
      await shot("split");
      assert.equal(await get("sum(payment.map(p=>p.value))"), 6480);
      if (width > 500)
        await page.dragAndDrop('[data-food="0"]', '[data-seat="0"]');
      await click("startPay");
      await shot("charge");
      await click("cancelPay");
      await click("pay");
      await page.fill("#dollars", "20");
      await click("charge", "现金");
      assert.equal(await get("current().paid[0].value"), 2000);
      await click("timeout");
      await shot("hold");
      await click("checkTx");
      await click("resolved", "unknown");
      await click("table", "A01");
      await click("pay");
      assert(
        await page.locator('[data-act="charge"][data-v="刷卡"]').isDisabled(),
      );
      await click("cancelPay");
      await click("orders");
      await page.fill("#desk input", "TX-");
      await page.click('[data-op="queryTx"]');
      await click("checkTx");
      await click("resolved", "ok");
      assert.deepEqual(
        await get("history[0].paid.map(x=>x.value)"),
        [2000, 4480],
      );
      await click("orders");
      await page.fill("#desk input", await get("history[0].paid[1].ref"));
      assert.match(await page.innerText("#detail"), /原交易成功/);
      await page.click('[data-op="exit"]');
      await click("history");
      await click("tip");
      await page.fill("#tip", "5.00");
      await click("tipYes");
      await click("refund");
      await page.fill("#why", "菜品差价");
      await page.fill("#dollars", "60");
      await click("refundOk");
      assert(await page.innerText("#amtError"));
      await page.fill("#dollars", "3.50");
      await click("refundOk");
      assert.equal(await get("history[0].paid[1].returned"), 350);
      await page.reload();
      await click("startPay");
      await click("timeout");
      await click("checkTx");
      await click("resolved", "no");
      assert.equal(await get("current().paid.length"), 0);
      assert.equal(await get("!!tender.busy()"), false);
      assert.deepEqual(errors, []);
      console.log(width, "payment OK");
      await page.close();
    }
  } finally {
    await browser.close();
  }
})();
