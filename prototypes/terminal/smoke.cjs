const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core'),
  assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || 'msedge',
    headless: true,
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(2400);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const file = require('node:url').pathToFileURL(require('node:path').join(__dirname, 'index.html')).href;
    await page.goto(file);
    const click = (a, v) =>
      page
        .locator('[data-act="' + a + '"]' + (v !== undefined ? '[data-v="' + v + '"]' : ''))
        .first()
        .click();
    const get = (exp) => page.evaluate(exp);
    const size = (width, height) => page.setViewportSize({ width, height });
    assert.equal(await get('total(current())'), 6480);
    await click('split');
    assert.deepEqual(await get('payment.map(x=>x.value)'), [2744, 2144, 349, 1243]);
    await click('startPay');
    await click('charge', '刷卡');
    await click('close');
    await click('pay');
    for (let i = 0; i < 3; i++) await click('charge', '现金');
    assert.equal(await get('history.length'), 2);
    await click('history');
    await click('tip');
    await page.fill('#tip', '5.11');
    await click('tipYes');
    assert.equal(await get('history[0].paid[0].tip'), 511);
    await click('close');
    await click('open');
    await click('openN', 2);
    await click('seat', 1);
    await click('item', 'C12');
    assert(await page.locator('[data-act=save]').isDisabled());
    await click('rice', '炒饭');
    await click('soup', '蛋花汤');
    await click('mod', '免葱');
    await click('save');
    await click('seat', 2);
    await click('switch', 1);
    await click('item', 'A01');
    await click('switch', 0);
    assert.equal(await get('seat'), 2);
    await click('item', 'C12');
    await click('soup', '酸辣汤');
    await click('save');
    assert.equal(await get('total(current())'), 2740);
    await click('send');
    await click('sent');
    await click('edit', 0);
    await click('rice', '白饭');
    await click('save');
    assert.equal(await get('total(current())'), 2590);
    await click('actions');
    await click('transfer');
    await click('selectDesk', 'A01');
    await click('move');
    assert.equal(await get('current().n'), 4);
    assert.equal(await get('current().lines.every(l=>l.sent)'), true);
    console.log('Dine-in OK');
    await click('switch', 1);
    assert.equal(await get('total(current())'), 325);
    await page.fill('#search', 'D18');
    await page.press('#search', 'Enter');
    assert.equal(await get('total(current())'), 2020);
    await click('fastPay');
    await click('fastCharge', '现金');
    assert.equal(await get('history[0].lines.every(l=>l.sent)'), true);
    console.log('Counter OK');
    await click('switch', 2);
    await click('repeat');
    await click('wait', 30);
    await click('send');
    await click('sent');
    assert.equal(await get("queue.filter(q=>q.o.id==='phone').length"), 1);
    const num = await get('queue[0].o.num');
    await click('queue');
    await click('recall', num);
    assert.equal(await get('phoneInfo.wait'), 30);
    await click('park');
    await click('queue');
    await click('pick', num);
    await click('collect');
    await click('pickCard');
    await click('ready');
    await click('hand');
    await click('delivered');
    assert.equal(await get('history.length'), 4);
    await click('switch', 2);
    console.log('Phone OK');
    await click('layout');
    await click('suggest');
    await click('toggle', 'left');
    await click('apply');
    assert.equal(await get('layout.left'), true);
    await click('layout');
    await click('undoLayout');
    assert.equal(await get('layout.left'), false);
    await click('reset');
    await click('resetYes');
    assert.equal(await get('history.length'), 1);
    console.log('Layout and reset OK');
    await click('switch', 1);
    await click('item', 'C12');
    await click('soup', '酸辣汤');
    await click('qty', 1);
    await click('save');
    await click('edit', 0);
    await click('one', 1);
    await click('mod', '免葱');
    await click('rice', '炒饭');
    await click('save');
    assert.equal(await get('total(current())'), 2740);
    assert.deepEqual(await get('current().lines.map(l=>l.mods.length)'), [0, 1]);
    await click('layout');
    await click('suggest');
    await click('apply');
    assert(await get('layout.dense'));
    await click('switch', 0);
    assert.equal(await get('layout.dense'), false);
    await click('edit', 4);
    await click('one', 1);
    await click('assign', '座 3');
    await click('save');
    assert.equal(await get('current().lines[5].s'), 3);
    await click('switch', 1);
    assert.equal(await get('layout.dense'), true);
    await click('switch', 2);
    await click('repeat');
    await click('wait', 30);
    await click('send');
    await click('sent');
    await click('next');
    await click('repeat');
    await click('send');
    await click('sent');
    assert.equal(await get("queue.filter(q=>q.o.id==='phone').length"), 2);
    console.log('Selective modifiers, seats, mode layouts and multiple calls OK');
    await click('reset');
    await click('resetYes');
    await click('switch', 3);
    await page.fill('#pickSearch', '0286');
    assert.equal(await page.locator('[data-act=pick]').count(), 1);
    assert.equal(await page.locator('[data-act=collect]').count(), 0);
    await click('hand');
    await click('delivered');
    await click('pick', 1052);
    assert.equal(await page.locator('[data-act=hand]').count(), 0);
    await click('ready');
    await click('collect');
    await click('pickCash');
    await click('hand');
    await click('delivered');
    assert.equal(await get('queue.length'), 0);
    await click('newPickup');
    await page.fill('#booking', 'Test');
    await click('item', 'D18');
    await click('fulfill', 'now');
    await click('item', 'A05');
    await click('manage', 'A05');
    await click('stockZero');
    await click('close');
    await click('fastPay');
    assert.match(await page.textContent('#dialog-title'), /可售/);
    await click('close');
    await click('manage', 'A05');
    await page.fill('#stockCount', '2');
    await click('stockSave');
    await click('listing');
    await click('listYes');
    await click('close');
    assert(await page.locator('[data-act=item][data-v=A05]').isDisabled());
    await click('manage', 'A05');
    await click('listing');
    await click('listYes');
    await click('editMenu');
    await page.fill('#itemPrice', '10.50');
    await page.fill('#itemCN', '新锅贴');
    await click('menuSave');
    assert.equal(await get('total(current())'), 895);
    await click('item', 'A05');
    assert.equal(await get('total(current())'), 1945);
    await click('fastPay');
    await click('fastCharge', '刷卡');
    assert.equal(await get("dish('A05').left"), 0);
    assert(await page.locator('[data-act=item][data-v=A05]').isDisabled());
    await click('fulfill', 'later');
    assert.equal(await page.inputValue('#booking'), 'Test');
    await click('send');
    await click('sent');
    await click('switch', 3);
    assert.equal(await get('queue.length'), 2);
    await page.fill('#pickSearch', '现场');
    assert.equal(await page.locator('[data-act=collect]').count(), 0);
    await click('ready');
    await click('hand');
    await click('delivered');
    assert.equal(await get('queue.length'), 1);
    await click('switch', 1);
    await click('layout');
    await click('template', 1);
    await page.dragAndDrop('[data-act=pin][data-v=C12]', '[data-act=pin][data-v=R01]');
    await click('apply');
    assert.equal(await get('layout.faves[2]'), 'C12');
    console.log('Prepaid, cash, To Go, reservations, stock, menu snapshots and drag sort OK');
    for (const [w, h] of [
      [1440, 900],
      [1366, 768],
      [1024, 768],
      [1280, 720],
      [390, 844],
      [820, 1180],
    ]) {
      await size(w, h);
      for (let m = 0; m < 4; m++) {
        await click('switch', m);
        assert(
          await get(
            "document.body.scrollWidth<=innerWidth && ['main','aside'].every(t=>document.querySelector(t).scrollWidth<=document.querySelector(t).clientWidth)",
          ),
          'Overflow ' + w + ' / mode ' + m,
        );
      }
    }
    assert.deepEqual(errors, []);
    console.log('6 viewport widths OK');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
