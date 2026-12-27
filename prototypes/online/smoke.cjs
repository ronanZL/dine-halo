const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const assert = require("node:assert/strict");
(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    for (const width of [1366, 390, 320]) {
      const page = await browser.newPage({ viewport: { width, height: 860 } });
      page.setDefaultTimeout(2500);
      let errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const click = (a) => page.locator('[data-a="' + a + '"]').click();
      const contains = async (s, t) =>
        assert((await page.locator(s).innerText()).includes(t), t);
      const snap = async (n) => {
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        if (process.env.PREVIEW)
          await page.screenshot({
            path: path.join(process.env.PREVIEW, n + width + ".jpg"),
            quality: 82,
          });
      };
      await page.goto(
        pathToFileURL(
          path.join(__dirname, process.env.DEMO_FILE || "index.html"),
        ).href,
      );
      await snap("menu");
      await click("ask:想吃不辣的鸡肉");
      assert.equal(await page.locator(".card").count(), 2);
      await click("filter:0");
      await click("pick:0");
      assert(await page.locator("[data-a=save]").isDisabled());
      await click("set:r:1");
      await click("set:s:1");
      await click("save");
      await contains(".bag", "$14.45");
      await click("bag");
      await click("remove:bag:0");
      await page.click("button[aria-label=关闭]");
      await click("ask:两份 C12，一份换炒饭");
      await click("soup:0");
      await click("soup:1");
      await contains(".bag", "$27.40");
      await click("mode:1");
      await snap("plan");
      await click("ask:四个人，预算 $60");
      assert.equal(await page.locator("article").count(), 5);
      await page.fill("#budget", "20");
      await page.press("#budget", "Tab");
      assert(await page.locator("[data-a=batch]").isDisabled());
      await click("mode:2");
      await snap("again");
      await click("ask:第一份换炒饭");
      await click("ask:去掉春卷");
      await contains(".total", "1.75");
      await click("batch");
      await contains("dialog", "$54.35");
      await page.fill("#checkout input", "Test");
      await page.click("#checkout button");
      await contains("dialog", "模拟接单");
      assert.deepEqual(errors, []);
      await page.close();
      console.log(width, "OK");
    }
  } finally {
    await browser.close();
  }
})();
