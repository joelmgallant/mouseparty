// The pages in headless Chromium, run by browser_test.go (which hosts the real
// App, and serves the window with stand-ins for Wails): node web/e2e/browser.cjs
// <test server> <seed>. Exits non-zero on the first thing wrong.
//
// 1. The window, walked at random: files dropped, Play, the link, rows clicked,
//    double-clicked and dragged, Backspace and the arrows, the slider; after
//    each step, the page must show the view it was last given.
// 2. Two viewers, Ann at a desk and Bob on a phone (upright, then on its side):
//    every app opened, drawn without an error and closed, played meanwhile by four
//    robot sockets and by Ann at its own controls; a line of chat from one reaching
//    the other; a call between them, sound both ways.
// 3. The party file through the window's own sheets: Settings (refused while
//    playing, and as broken JSON, then saved), sealed with a passcode, the
//    passcode changed, the app restarted locked and opened with it, unsealed;
//    then sealed again and the passcode forgotten: Start Over.
//
// Any uncaught error on any page fails it. BROWSER_SHOTS=<dir> keeps a picture
// of each app as Ann's page shows it, once the robots have played it.
'use strict';
const path = require('path');
const { chromium } = require('playwright');

const [base, seedText] = process.argv.slice(2);
let seed = Number(seedText) || 1;
const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = (list) => list[Math.floor(random() * list.length)];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const fail = (why) => {
    console.log('FAIL ' + why);
    process.exit(1);
};

// watch: a page's uncaught errors fail the walk; its console errors are only told
function watch(page, who) {
    page.on('pageerror', (e) => fail(`${who}: ${e.stack || e}`));
    page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && console.log(`${who} console: ${m.text()}`));
}

// the window shows the view it was last given (app.ts render)
async function windowMatches(page, what) {
    const wrong = await page.evaluate(() => {
        const v = window.__view;
        if (!v) return null;
        const rows = [...document.querySelectorAll('#list .row')];
        if (rows.length !== v.rows.length) return `${rows.length} rows shown, ${v.rows.length} in the view`;
        for (let i = 0; i < rows.length; i++) {
            const r = v.rows[i],
                el = rows[i];
            if (el.querySelector('.title').textContent !== r.title) return `row ${i} says ${el.querySelector('.title').textContent}`;
            if (el.querySelector('.icon').dataset.icon !== r.icon) return `row ${i} shows ${el.querySelector('.icon').dataset.icon}, not ${r.icon}`;
            for (const [cls, on] of [
                ['now', r.now],
                ['played', r.played],
                ['off', r.off],
                ['selected', i === v.selected],
            ])
                if (el.classList.contains(cls) !== on) return `row ${i} ${on ? "isn't" : 'is'} ${cls}`;
        }
        const play = document.getElementById('play');
        if (play.classList.contains('stop') !== (v.play === 'stop')) return `the big button, for ${v.play}`;
        if (play.classList.contains('on') !== v.playOn) return `Play ${v.playOn ? "isn't" : 'is'} on`;
        if (document.getElementById('slider').disabled === v.slider.on) return 'the slider';
        if ((document.getElementById('hint').style.display !== 'none') !== (v.rows.length === 0)) return 'the hint';
        return '';
    });
    if (wrong) fail(`the window, after ${what}: ${wrong}`);
}

// where row i is, scrolled into sight first, as a person would scroll to it (a long list runs past the window's foot)
async function rowCenter(page, i) {
    const row = page.locator('#list .row').nth(i);
    await row.scrollIntoViewIfNeeded().catch(() => {});
    const box = await row.boundingBox();
    return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

let platform = '';

async function ctrlKey(page, keys, method) {
    function calls() {
        return page.evaluate((m) => window.__calls[m] ?? 0, method);
    }
    const before = await calls();
    await page.keyboard.press(keys);
    await sleep(100);
    const made = (await calls()) - before;
    if (made !== (platform === 'darwin' ? 0 : 1)) fail(`${keys} on ${platform} called ${method} ${made} times`);
}

async function editsInTheWindow(page) {
    const kept = await page.evaluate(() => {
        window.__clipboard = 'kept';
        for (const what of ['selectAll', 'copy', 'cut', 'paste']) window.__edit(what);
        window.getSelection().removeAllRanges();
        return window.__clipboard;
    });
    if (kept !== 'kept') fail(`Edit > Copy took ${JSON.stringify(kept)} from the window, where nothing can be selected`);
}

async function editsInFields(page, link) {
    function valueIs(name, want, what) {
        return until(page, what, ([n, w]) => document.querySelector(`#sheet [name="${n}"]`).value === w, [name, want]);
    }
    function listUndos() {
        return page.evaluate(() => (window.__calls.UndoRemove ?? 0) + (window.__calls.RedoRemove ?? 0));
    }
    await page.focus('#sheet [name="pass"]');
    const kept = await page.evaluate(() => {
        window.__clipboard = 'kept';
        for (const what of ['selectAll', 'copy', 'cut']) window.__edit(what);
        return window.__clipboard;
    });
    if (kept !== 'kept' || (await page.inputValue('#sheet [name="pass"]')) !== 'pw') fail('Edit > Copy or Cut took the password');
    await page.focus('#sheet [name="link"]');
    await page.evaluate(() => ['selectAll', 'copy'].forEach((what) => window.__edit(what)));
    await until(page, 'copied the link with Edit > Copy', (l) => window.__clipboard === l, link);
    await page.evaluate(() => window.__edit('cut'));
    await valueIs('link', '', 'cut the link with Edit > Cut');
    await page.evaluate(() => window.__edit('paste'));
    await valueIs('link', link, 'pasted the link with Edit > Paste');
    const before = await listUndos();
    await page.evaluate(() => ['undo', 'redo'].forEach((what) => window.__edit(what)));
    if ((await listUndos()) !== before) fail('Edit > Undo or Redo in a field undid the list');
    await valueIs('user', 'ann', 'filled in the saved login again after the paste');
}

async function ctrlShortcuts(page) {
    function sheetHidden() {
        return page.evaluate(() => document.getElementById('sheet').hidden);
    }
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Control+,');
    if (platform === 'windows') {
        await until(page, 'opened Settings for Ctrl+,', () => !document.getElementById('sheet').hidden && !!document.querySelector('#sheet .pref-tab'));
        await page.keyboard.press('Escape');
        await sheetGone(page, 'Escape from Settings');
    }
    await page.keyboard.press('Control+/');
    if (platform === 'windows') {
        await sheetUp(page, 'Keyboard Shortcuts');
        await page.keyboard.press('Escape');
        await sheetGone(page, 'Escape from the shortcuts');
    }
    await sleep(300);
    if (!(await sheetHidden())) fail(`Ctrl+, or Ctrl+/ left a sheet open on ${platform}`);
}

// the slider, by the mouse: it follows the movie playing, still after a click on it that moves nothing, and a drag moves the movie
async function sliderFollows(page, long) {
    const now = () => page.evaluate(() => Number(document.getElementById('slider').value));
    const moving = async (what) => {
        const a = await now();
        await sleep(2000);
        const b = await now();
        if (!(b > a + 0.5)) fail(`the slider stood still (${a} then ${b}) ${what}`);
    };
    await page.evaluate((paths) => window.__drop(10, 10, paths), [long]);
    let i = -1;
    for (let n = 0; n < 40 && i < 0; n++, await sleep(250)) i = await page.evaluate(() => (window.__view?.rows ?? []).findIndex((r) => r.title.startsWith('Long Clip')));
    if (i < 0) fail('the long clip never came into the list');
    for (let n = 0; n < 60; n++, await sleep(500)) {
        const v = await page.evaluate(() => window.__view);
        if (v.rows[i]?.now && v.slider.on && v.slider.value > 0.5) break;
        if (n % 10 === 0) {
            const c = await rowCenter(page, i);
            await page.mouse.click(c.x, c.y, { clickCount: 2 });
        }
        if (n === 59) fail('the long clip never played');
    }
    await moving('while playing');
    const box = await page.locator('#slider').boundingBox();
    const thumb = async () => {
        const [v, max] = await page.evaluate(() => [Number(document.getElementById('slider').value), Number(document.getElementById('slider').max)]);
        return { x: box.x + 8 + (box.width - 16) * (v / max), y: box.y + box.height / 2 };
    };
    let t = await thumb();
    await page.mouse.click(t.x, t.y); // pressed and let go where it is: nothing to seek to
    await moving('after a click on it');
    t = await thumb();
    await page.mouse.move(t.x, t.y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.75, t.y, { steps: 8 });
    await page.mouse.up();
    for (let n = 0; n < 40; n++, await sleep(250)) {
        const v = await page.evaluate(() => window.__view);
        if (v.slider.value > v.slider.max * 0.6 && v.rows[i]?.now) return moving('after a drag');
    }
    fail('dragging the slider never moved the movie');
}

async function walkWindow(browser) {
    const page = await browser.newPage({ viewport: { width: 420, height: 640 } });
    watch(page, 'window');
    await page.goto(`${base}/window/`);
    platform = (await page.evaluate(() => window.runtime.Environment())).platform;
    // someone new, with nothing in the list: welcomed, once
    await sheetUp(page, 'Welcome to Mouse Party');
    await page.keyboard.press('Escape');
    await sheetGone(page, 'Escape from the welcome');
    const files = await (await fetch(`${base}/files`)).json();
    const kinds = ['clip', 'clip2', 'song', 'pdf', 'junk', 'gone'];
    // first, something to play
    await page.evaluate((paths) => window.__drop(10, 10, paths), [files.clip, files.song, files.pdf]);
    const steps = [
        ['drop', async () => page.evaluate((paths) => window.__drop(10, 300, paths), [files[pick(kinds)], files[pick(kinds)]])],
        ['Play', async () => page.click('#play')],
        ['the arrow keys', async () => page.keyboard.press(pick(['ArrowDown', 'ArrowUp', 'ArrowDown']))],
        ['Return', async () => page.keyboard.press('Enter')],
        ['Edit > Undo', async () => page.evaluate(() => window.__edit('undo'))],
        ['Edit > Redo', async () => page.evaluate(() => window.__edit('redo'))],
        ['Ctrl+Z', async () => ctrlKey(page, 'Control+z', 'UndoRemove')],
        ['Ctrl+Y', async () => ctrlKey(page, 'Control+y', 'RedoRemove')],
        ['Shift+Ctrl+Z', async () => ctrlKey(page, 'Control+Shift+z', 'RedoRemove')],
        ['Edit > Select All, Copy, Cut and Paste', async () => editsInTheWindow(page)],
        ['the link', async () => page.click('#link')],
        [
            'a click on a row',
            async () => {
                const n = await page.locator('#list .row').count();
                const c = n && (await rowCenter(page, Math.floor(random() * n)));
                if (c) await page.mouse.click(c.x, c.y);
            },
        ],
        [
            'a double-click on a row',
            async () => {
                const n = await page.locator('#list .row').count();
                const c = n && (await rowCenter(page, Math.floor(random() * n)));
                if (c) await page.mouse.click(c.x, c.y, { clickCount: 2 });
            },
        ],
        [
            'a drag',
            async () => {
                const n = await page.locator('#list .row').count();
                if (n < 2) return;
                const from = await rowCenter(page, Math.floor(random() * n)),
                    to = await rowCenter(page, Math.floor(random() * n));
                await page.mouse.move(from.x, from.y);
                await page.mouse.down();
                await page.mouse.move(to.x, to.y, { steps: 5 });
                await page.mouse.up();
            },
        ],
        ['Backspace', async () => page.keyboard.press('Backspace')],
        ['→', async () => page.keyboard.press('ArrowRight')],
        ['←', async () => page.keyboard.press('ArrowLeft')],
        [
            'the slider',
            async () =>
                page.evaluate((f) => {
                    const s = document.getElementById('slider');
                    if (s.disabled) return;
                    s.dispatchEvent(new Event('pointerdown'));
                    s.value = String(Number(s.min) + f * (Number(s.max) - Number(s.min)));
                    s.dispatchEvent(new Event('input'));
                    s.dispatchEvent(new Event('change'));
                }, random()),
        ],
        ['waiting', async () => sleep(500 + random() * 2500)],
    ];
    const taken = {};
    for (let i = 0; i < 45; i++) {
        const [what, act] = pick(steps);
        taken[what] = (taken[what] || 0) + 1;
        await act();
        await sleep(450); // a view or two later
        await windowMatches(page, what);
    }
    console.log(
        'window: ' +
            Object.entries(taken)
                .map(([k, n]) => `${k} ×${n}`)
                .join(', '),
    );
    await sliderFollows(page, files.long);
    // and Play, for the viewers: wait for the link and press it if it's off
    for (let i = 0; i < 60; i++) {
        const v = await page.evaluate(() => window.__view);
        if (v && v.rows.length && v.play === 'play' && v.playOn) await page.click('#play');
        if (v && v.play === 'stop') break;
        if (v && !v.rows.length) await page.evaluate((paths) => window.__drop(10, 10, paths), [files.clip]);
        await sleep(500);
    }
    return page;
}

async function viewer(browser, url, name, device = {}) {
    const context = await browser.newContext({ permissions: ['microphone'], ...device });
    await context.addInitScript(() => {
        // every connection, to read its stats
        const PC = window.RTCPeerConnection;
        window.__pcs = [];
        window.RTCPeerConnection = function (...a) {
            const pc = new PC(...a);
            window.__pcs.push(pc);
            return pc;
        };
        window.RTCPeerConnection.prototype = PC.prototype;
    });
    const page = await context.newPage();
    watch(page, name);
    page.on('dialog', (d) => d.dismiss().catch(() => {})); // a link's address asked for, say: no
    page.on('filechooser', () => {}); // a document to bring in: none
    await page.goto(url);
    if (name === 'Ann') {
        // "hi" in the name box (it's where the chat box goes) isn't taken for a name: it's asked again, the hi kept
        await page.fill('#usernameInput', 'hi');
        await page.press('#usernameInput', 'Enter');
        await sleep(200);
        if (await page.isVisible('#chatInputBox')) fail('"hi" was taken for a name');
        if (!(await page.locator('#joinAsk.nudge').isVisible())) fail('"hi" in the name box asked nothing more');
    }
    await page.fill('#usernameInput', name);
    await page.press('#usernameInput', 'Enter');
    await page.waitForSelector('#chatInputBox', { state: 'visible' });
    return page;
}

// a robot: a viewer with no page, a socket that says things. It keeps which
// apps are open (by name, from what the host tells every socket)
function robot(link, name) {
    return new Promise((ready, broke) => {
        const ws = new WebSocket(link.replace(/^http/, 'ws') + 'ws');
        const bot = { name, ws, open: new Map(), said: 0 };
        ws.onmessage = (e) => {
            const m = JSON.parse(e.data);
            if (m.type === 'hello') {
                for (const a of m.apps) bot.open.set(a.id, a.name);
                ws.send(JSON.stringify({ type: 'join', name }));
                ready(bot);
            } else if (m.type === 'apps' && m.op === 'open') bot.open.set(m.app.id, m.app.name);
            else if (m.type === 'apps' && m.op === 'close') bot.open.delete(m.id);
        };
        ws.onerror = () => broke(new Error(`${name}'s socket`));
    });
}

// a field's value, as apps/commands.go describes it: mostly what the app wants, sometimes not
const WORDS = ['cat', 'dog', 'the', 'party', 'mouse', 'ZEBRA', '', 'a'.repeat(300), '😀', '<b>x</b>', 'qzx'];
function value(f) {
    if (random() < 0.12) return pick([null, true, -1, 1e9, 'x', [], { x: 1 }]);
    const n = () => Math.floor(f.Lo + random() * (f.Hi - f.Lo + 1));
    switch (f.Type) {
        case 'int':
            return n();
        case 'num':
            return f.Lo + random() * (f.Hi - f.Lo);
        case 'bool':
            return random() < 0.5;
        case 'str':
            return pick(WORDS);
        case 'strs':
            return Array.from({ length: Math.floor(random() * 6) }, () => pick(WORDS));
        case 'points':
            return Array.from({ length: 2 + Math.floor(random() * 10) }, () => [random(), random()]);
        case 'tiles':
            return Array.from({ length: 1 + Math.floor(random() * 4) }, () => ({ r: Math.floor(random() * 15), c: Math.floor(random() * 15), l: pick('etaoinsr') }));
        case 'ops':
            return pick(['[]', '[{"op":"splice","at":0,"n":0,"blocks":[{"k":"p","t":"hi"}]}]', 'not json', '[{"op":"nope"}]']);
    }
    return null;
}

// play: each robot sends the app its commands at random, for a while
async function play(bots, commands, id, name, ms) {
    const cmds = commands[name] || [];
    // first the lobby, all of them, then start: a game gets going
    for (const kind of ['join', 'start']) if (cmds.some((c) => c.Kind === kind)) for (const b of bots) b.ws.send(JSON.stringify({ type: 'app', id, kind }));
    const end = Date.now() + ms;
    while (Date.now() < end && cmds.length) {
        for (const b of bots) {
            const c = pick(cmds),
                m = { type: 'app', id, kind: c.Kind };
            for (const f of c.Fields || []) if (random() < 0.92) m[f.Name] = value(f);
            b.ws.send(JSON.stringify(m));
            b.said++;
        }
        await sleep(60); // within the host's limit, a page's sixty a second
    }
}

// poke: someone at the page, using the open app's own controls at random:
// buttons and cells clicked, words typed into its fields, strokes drawn on its canvases
async function poke(page, n) {
    for (let i = 0; i < n; i++) {
        const targets = await page.evaluate(() => {
            const out = [];
            for (const body of document.querySelectorAll('.win .win-body'))
                for (const el of body.querySelectorAll('button, input, textarea, select, canvas, [contenteditable="true"], .cell')) {
                    const b = el.getBoundingClientRect();
                    if (b.width < 3 || b.height < 3 || b.bottom < 0 || b.right < 0 || b.top > innerHeight || b.left > innerWidth) continue;
                    if (document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('.win-body') !== body) continue; // under something else
                    out.push({ tag: el.tagName.toLowerCase(), type: el.type || '', editable: el.isContentEditable, x: b.x, y: b.y, w: b.width, h: b.height });
                }
            return out;
        });
        if (!targets.length) return;
        const t = pick(targets),
            at = () => ({ x: t.x + 2 + random() * (t.w - 4), y: t.y + 2 + random() * (t.h - 4) });
        const p = at();
        if (t.tag === 'canvas') {
            const q = at();
            await page.mouse.move(p.x, p.y);
            await page.mouse.down();
            await page.mouse.move(q.x, q.y, { steps: 6 });
            await page.mouse.up();
        } else if (t.tag === 'textarea' || t.editable || (t.tag === 'input' && !['button', 'checkbox', 'radio', 'range', 'file', 'submit', 'color'].includes(t.type))) {
            await page.mouse.click(p.x, p.y);
            await page.keyboard.type(pick(WORDS).slice(0, 24));
            if (random() < 0.6) await page.keyboard.press('Enter');
        } else await page.mouse.click(p.x, p.y);
        await sleep(100 + random() * 200);
    }
}

// show: on a phone, the app's tab (its window is the screen's, one at a time)
async function show(page, title) {
    const chip = page.locator('#appTabs .app-chip', { hasText: title.replace(/ \d\+$/, '') }).first();
    if ((await chip.count()) && !(await chip.getAttribute('class')).includes(' on')) await chip.click();
}

async function viewers(browser) {
    let link = '';
    for (let i = 0; i < 60 && !link; i++) {
        link = await (await fetch(`${base}/viewer`)).json();
        if (!link) await sleep(500);
    }
    if (!link) fail('no link to give the viewers');
    const url = link.replace(/^http:\/\/[^:/]+/, 'http://127.0.0.1'); // a secure context, for the microphone
    const ann = await viewer(browser, url, 'Ann'),
        bob = await viewer(browser, url, 'Bob', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); // a phone, upright
    const commands = await (await fetch(`${base}/commands`)).json();
    const bots = await Promise.all(['Robo', 'Bolt', 'Gizmo', 'Sprocket'].map((n) => robot(link.replace(/^http:\/\/[^:/]+/, 'http://127.0.0.1'), n)));

    // Ann's "hi", typed where her name went, said once she gave it
    await bob
        .waitForFunction(() => [...document.querySelectorAll('.msg')].some((m) => m.querySelector('.name')?.textContent.includes('Ann') && m.querySelector('.text')?.textContent === 'hi'), null, {
            timeout: 5000,
        })
        .catch(() => fail("Ann's hi never reached the chat"));

    // a line of chat, from one to the other
    await bob.fill('#messageInput', 'hello from Bob');
    await bob.press('#messageInput', 'Enter');
    await ann.waitForFunction(() => document.body.innerText.includes('hello from Bob'), null, { timeout: 5000 }).catch(() => fail('the chat line never reached Ann'));
    // a link suggested for the host's list: said in everyone's chat
    await ann.click('#suggestBtn');
    await ann.fill('#suggestInput', 'not a link');
    await ann.press('#suggestInput', 'Enter');
    if (!(await ann.isVisible('#suggestBox'))) fail('the suggest box took something that is not a link');
    await ann.fill('#suggestInput', 'https://archive.org/details/night_of_the_living_dead');
    await ann.press('#suggestInput', 'Enter');
    await bob.waitForFunction(() => document.body.innerText.includes('Ann suggested archive.org'), null, { timeout: 5000 }).catch(() => fail("Ann's suggestion never reached the chat"));
    if (!(await ann.isVisible('#messageInput'))) fail('the chat box never came back after suggesting');

    // every app: opened by Ann, drawn on both pages, closed by Bob
    const count = await (async () => {
        await ann.locator('.plus:visible').first().click();
        await ann.waitForSelector('.picker-app', { state: 'visible' });
        const n = await ann.locator('.picker-app').count();
        await ann.keyboard.press('Escape');
        return n;
    })();
    if (count < 10) fail(`the picker offers ${count} apps`);
    for (let i = 0; i < count; i++) {
        if (i === Math.floor(count / 2)) await bob.setViewportSize({ width: 844, height: 390 }); // the phone on its side
        await ann.locator('.plus:visible').first().click();
        await ann.waitForSelector('.picker-app', { state: 'visible' });
        const title = (await ann.locator('.picker-app').nth(i).innerText()).trim();
        await ann.locator('.picker-app').nth(i).click();
        for (const page of [ann, bob])
            await page
                .waitForFunction(() => document.querySelector('.win .win-body') && document.querySelector('.win .win-body').childElementCount > 0, null, { timeout: 8000 })
                .catch(() => fail(`${title} never drew`));
        await show(bob, title);
        await sleep(800); // its script running, a view or two
        // the robots play it, and Ann uses its controls, while both pages draw what comes of it
        const id = [...bots[0].open].find(([, n]) => n)?.[0];
        await Promise.all([id !== undefined && play(bots, commands, id, bots[0].open.get(id), 3000), poke(ann, 14)]);
        await sleep(600);
        if (process.env.BROWSER_SHOTS) await ann.screenshot({ path: `${process.env.BROWSER_SHOTS}/${String(i).padStart(2, '0')}-${title.replace(/\W+/g, '-')}.png` });
        // close what's open: Ann's clicks may have opened another (the reel opens Graffiti), and an editor's
        // dialog may be up over its window, which Escape puts away, as a person would
        await ann.keyboard.press('Escape');
        for (let n = 0; n < 4; n++) {
            await sleep(1100); // a page opens or closes one app a second
            if (!(await ann.locator('.win-close').count())) break;
            // a window's own ✕, or a bare one's (Stickies draws its own); one Ann hid (its –) has none to see, so its ✕ is pressed as is
            const shown = ann.locator('.win:not(.bare) .win-close:visible, .win.bare button[title^="Close"]:visible');
            if (await shown.count())
                await shown
                    .first()
                    .click({ timeout: 5000 })
                    .catch((e) => fail(`${title}: closing it: ${e.message}`));
            else await ann.locator('.win-close').first().dispatchEvent('click');
        }
        await ann.waitForFunction(() => !document.querySelector('.win'), null, { timeout: 5000 }).catch(() => fail(`${title}: its windows never closed`));
        await sleep(1100); // a page opens or closes one app a second
    }
    console.log(`viewers: ${count} apps opened, drawn, played by robots and poked at by Ann (${bots.map((b) => `${b.name} ${b.said}`).join(', ')} messages) and closed; chat went across`);
    for (const b of bots) b.ws.close();

    // a call: both in, sound both ways
    await ann.locator('.plus:visible').first().click();
    await ann.waitForSelector('.picker-app', { state: 'visible' });
    await ann.locator('.picker-app', { hasText: 'Call' }).click();
    await bob.waitForSelector('#appTabs .app-chip');
    await show(bob, 'Call');
    for (const page of [ann, bob]) {
        await page.getByRole('button', { name: 'Join the call' }).click({ timeout: 8000 });
    }
    await sleep(8000);
    for (const [who, page] of [
        ['Ann', ann],
        ['Bob', bob],
    ]) {
        const audio = await page.evaluate(async () => {
            let sent = 0,
                got = 0;
            for (const pc of window.__pcs) {
                // not the movie's: the one with video
                if (pc.connectionState === 'closed' || pc.getTransceivers().some((t) => t.receiver.track.kind === 'video')) continue;
                (await pc.getStats()).forEach((s) => {
                    if (s.kind !== 'audio') return;
                    if (s.type === 'outbound-rtp') sent += s.packetsSent;
                    if (s.type === 'inbound-rtp' && s.packetsReceived) got += s.packetsReceived;
                });
            }
            return { sent, got };
        });
        if (audio.sent < 50 || audio.got < 50) fail(`${who} in the call: sent ${audio.sent} packets, got ${audio.got}`);
        console.log(`call: ${who} sent ${audio.sent} sound packets, got ${audio.got}`);
    }
}

// ---------- the party file, through the window's own sheets (party.ts) ----------

const until = async (page, what, fn, arg, ms = 10000) => page.waitForFunction(fn, arg, { timeout: ms }).catch(() => fail(`the window: never ${what}`));
const sheetUp = (page, title) => until(page, `the "${title}" sheet`, (t) => !document.getElementById('sheet').hidden && document.querySelector('#sheet h1')?.textContent === t, title);
const sheetGone = (page, after) => until(page, `closed the sheet after ${after}`, () => document.getElementById('sheet').hidden, null, 20000);
const sheetSays = (page, what, words) => until(page, `said "${words}" for ${what}`, (w) => (document.querySelector('#sheet .sheet-error')?.textContent || '').includes(w), words, 20000);
async function fillSheet(page, values) {
    for (const [name, value] of Object.entries(values)) await page.fill(`#sheet [name="${name}"]`, value);
    await page.click('#sheet .go');
}
const viewIs = (page, what, fn) => until(page, what, fn, null, 30000);

// the Settings window (prefs.ts): every tab; a change kept, a bad one refused and put back; an account
// added, filled in by the link sheet for a link to its site, and removed; a sheet opened from it going back to it
async function settingsWindow(page) {
    const prefs = () => page.evaluate(() => window.go.main.App.Prefs());
    await page.evaluate(() => window.__ask('prefs'));
    await sheetUp(page, 'General');
    const tabs = await page.$$eval('#sheet .pref-tab', (b) => b.map((x) => x.textContent));
    if (tabs.join() !== 'General,Streaming,Network,Downloads,Accounts,Security') fail(`the Settings tabs: ${tabs}`);
    for (const t of tabs) {
        await page.click(`#sheet .pref-tab[data-tab="${t.toLowerCase()}"]`);
        await sheetUp(page, t);
        if (process.env.BROWSER_SHOTS) await page.screenshot({ path: `${process.env.BROWSER_SHOTS}/settings-${t}.png` });
    }
    await page.click('#sheet .pref-tab[data-tab="general"]');
    const general = await page.textContent('#sheet .pref-body');
    if (!general.includes('Development build') || !general.includes('Check automatically')) fail(`General, its updates: ${general}`);
    await page.fill('#sheet .pref-number >> nth=0', '3');
    await page.press('#sheet .pref-number >> nth=0', 'Tab');
    await until(page, 'kept the countdown', () => window.go.main.App.Prefs().then((p) => p.countdown === 3));
    await page.fill('#sheet .pref-number >> nth=0', '-5');
    await page.press('#sheet .pref-number >> nth=0', 'Tab');
    await sheetSays(page, 'a countdown below 0', 'The countdown is from 0');
    if ((await prefs()).countdown !== 3 || (await page.inputValue('#sheet .pref-number >> nth=0')) !== '3') fail('a refused countdown wasn’t put back');
    await page.click('#sheet .pref-tab[data-tab="streaming"]');
    await page.selectOption('#sheet .pref-select >> nth=0', '4000');
    await until(page, 'kept the bandwidth, its note following', () =>
        window.go.main.App.Prefs().then((p) => p.bitrate === 4000 && document.querySelector('#sheet .pref-note').textContent.includes('16.5 Mbit/s')),
    );
    await page.selectOption('#sheet .pref-select >> nth=0', '1500');
    // an account, filled in for its site's links, then removed
    await page.click('#sheet .pref-tab[data-tab="accounts"]');
    await page.click('#sheet .pref-add button');
    await sheetSays(page, 'an account with no site', 'Type the site');
    await page.fill('#sheet .pref-add [name="site"]', 'https://members.example.com/dl/x.mkv');
    await page.fill('#sheet .pref-add [name="user"]', 'ann');
    await page.fill('#sheet .pref-add [name="pass"]', 'pw');
    await page.click('#sheet .pref-add button');
    await until(page, 'listed the account', () => [...document.querySelectorAll('#sheet .pref-account')].map((r) => r.textContent).join() === 'example.comannRemove');
    await page.click('#sheet .pref-done');
    await sheetGone(page, 'Done');
    await page.evaluate(() => window.__ask('link'));
    await sheetUp(page, 'Add Download Link');
    await page.fill('#sheet [name="link"]', 'https://cdn.example.com/Some.Movie.mkv');
    await until(page, 'filled in the saved login', () => {
        const q = (n) => document.querySelector(`#sheet [name="${n}"]`);
        return (
            q('user').value === 'ann' && q('pass').value === 'pw' && q('pass').type === 'password' && q('save').checked && q('save').closest('label').textContent === 'Save this login for example.com'
        );
    });
    if (process.env.BROWSER_SHOTS) await page.screenshot({ path: `${process.env.BROWSER_SHOTS}/link-sheet.png` });
    await editsInFields(page, 'https://cdn.example.com/Some.Movie.mkv');
    await page.keyboard.press('Escape');
    await sheetGone(page, 'Escape');
    await page.evaluate(() => window.__ask('prefs'));
    await sheetUp(page, 'Accounts'); // where it was
    await page.click('#sheet .pref-account button');
    await until(page, 'removed the account', () => !document.querySelector('#sheet .pref-account'));
    if ((await prefs()).accounts.length) fail('the account is still kept');
    // a sheet opened from Settings goes back to it
    await page.click('#sheet .pref-tab[data-tab="security"]');
    await page.click('#sheet .pref-button >> text=Edit as Text…');
    await sheetUp(page, 'Edit as Text');
    await page.keyboard.press('Escape');
    await sheetUp(page, 'Security');
    await page.keyboard.press('Escape');
    await sheetGone(page, 'Escape from Settings');
    await windowMatches(page, 'the Settings window used');
    await ctrlShortcuts(page);
    // Help's sheets: the shortcuts, and the log, which has what the app said and copies it
    await page.evaluate(() => window.__ask('keys'));
    await sheetUp(page, 'Keyboard Shortcuts');
    const shown = await page.textContent('#sheet table');
    const ours = platform === 'darwin' ? '⌘Z' : platform === 'windows' ? 'Ctrl+Y' : 'Shift+Ctrl+Z';
    if (!shown.includes(ours) || shown.includes('⌘') !== (platform === 'darwin')) fail(`the shortcuts shown on ${platform}: ${shown}`);
    await page.click('#sheet .go');
    await sheetGone(page, 'Done');
    await page.evaluate(() => window.__ask('log'));
    await sheetUp(page, 'Log');
    await until(page, 'showed the log', () => (document.querySelector('#sheet .log')?.textContent || '').length > 20);
    await page.click('#sheet .log-box button');
    await until(page, 'copied the log', () => (window.__clipboard || '').length > 20);
    await page.keyboard.press('Escape');
    await sheetGone(page, 'Escape from the log');
}

async function party(page) {
    // Add Download Link: nothing, not a link, then a clip the test serves: a row downloading, then a movie
    const files = await (await fetch(`${base}/files`)).json();
    await page.evaluate(() => window.__ask('link'));
    await sheetUp(page, 'Add Download Link');
    await fillSheet(page, { link: ' ' });
    await sheetSays(page, 'no link', 'Paste a link');
    await fillSheet(page, { link: 'Some.Clip.mkv' });
    await sheetSays(page, 'not a link', "isn't a web link");
    await page.fill('#sheet [name="link"]', `${base}/served/${path.basename(files.clip)}`);
    await until(page, 'offered to save a login for the link’s site', () => {
        const label = document.querySelector('#sheet [name="save"]')?.closest('label');
        return label && !label.hidden && label.textContent === 'Save this login for 127.0.0.1';
    });
    await page.click('#sheet .go');
    await sheetGone(page, 'adding a link');
    await viewIs(page, 'the link downloaded, a movie now', () => {
        const last = window.__view.rows[window.__view.rows.length - 1];
        return last && last.icon === 'video' && !last.off;
    });
    await windowMatches(page, 'a download link added');
    // Clear Download Cache: the download gone, and its row (unless it's the one playing, which stays until it's done)
    // the walk's drops are added off the app's goroutine: the list settled first, so that one landing now isn't counted
    let before = -1;
    for (let n = await page.evaluate(() => window.__view.rows.length); n !== before; n = await page.evaluate(() => window.__view.rows.length)) {
        before = n;
        await sleep(1500);
    }
    await page.evaluate(() => window.__ask('clear'));
    await sheetUp(page, 'Clear Download Cache');
    await page.click('#sheet .go');
    await sheetGone(page, 'clearing the cache');
    await until(page, 'the download cleared, its row gone', (n) => window.__view.rows.length === n - 1 || window.__view.rows[n - 1]?.now, before, 30000);
    if (!(await page.evaluate(() => window.__view.rows[window.__view.rows.length - 1]?.now)) && (await page.evaluate(() => window.go.main.App.CacheText())) !== '')
        fail('the download cache isn’t empty after clearing it');
    await windowMatches(page, 'the cache cleared');
    const rows = await page.evaluate(() => window.__view.rows.length);
    // Settings: not while playing; not JSON that won't read; then saved
    const wasPlaying = await page.evaluate(() => window.__view.play === 'stop');
    if (wasPlaying) {
        await page.evaluate(() => window.__ask('settings'));
        await sheetUp(page, 'Edit as Text');
        await page.click('#sheet .go');
        await sheetSays(page, 'saving while playing', 'Stop first');
        await page.keyboard.press('Escape');
        await sheetGone(page, 'Escape');
        await page.click('#play');
        await viewIs(page, 'stopped', () => window.__view.play === 'play' && window.__view.playOn);
    }
    await page.evaluate(() => window.__ask('settings'));
    await sheetUp(page, 'Edit as Text');
    const text = await page.inputValue('#sheet [name="text"]');
    await fillSheet(page, { text: '{ "countdown": ' });
    await sheetSays(page, 'broken JSON', "isn't JSON");
    const settings = JSON.parse(text);
    settings.countdown = 2;
    await fillSheet(page, { text: JSON.stringify(settings, null, 2) });
    await sheetGone(page, 'saving the settings');
    await page.evaluate(() => window.__ask('settings'));
    await sheetUp(page, 'Edit as Text');
    if (JSON.parse(await page.inputValue('#sheet [name="text"]')).countdown !== 2) fail('the settings saved, and read back otherwise');
    await page.keyboard.press('Escape');
    await sheetGone(page, 'Escape');

    await settingsWindow(page);

    // Use Encryption: two passcodes that differ, then the same twice
    await page.evaluate(() => window.__ask('on'));
    await sheetUp(page, 'Use Encryption');
    await fillSheet(page, { next: 'pa55', again: 'pass' });
    await sheetSays(page, 'two passcodes', "aren't the same");
    await fillSheet(page, { next: 'pa55', again: 'pa55' });
    await sheetGone(page, 'sealing');
    await viewIs(page, 'sealed', () => window.__view.sealed);

    // Change Passcode: the wrong one now, then the right one
    await page.evaluate(() => window.__ask('change'));
    await sheetUp(page, 'Change Passcode');
    await fillSheet(page, { current: 'nope', next: 'word2', again: 'word2' });
    await until(page, 'refused a wrong passcode', () => (document.querySelector('#sheet .sheet-error')?.textContent || '') !== '', null, 20000);
    await fillSheet(page, { current: 'pa55', next: 'word2', again: 'word2' });
    await sheetGone(page, 'changing the passcode');

    // the app quits and opens again: locked, until its passcode
    await fetch(`${base}/restart`, { method: 'POST' });
    await viewIs(page, 'locked after a restart', () => window.__view && window.__view.locked);
    await sheetUp(page, 'Mouse Party');
    await fillSheet(page, { passcode: 'pa55' });
    await until(page, 'refused the old passcode', () => (document.querySelector('#sheet .sheet-error')?.textContent || '') !== '', null, 20000);
    await fillSheet(page, { passcode: 'word2' });
    await sheetGone(page, 'unlocking');
    await viewIs(page, 'open again', () => !window.__view.locked && window.__view.sealed);
    const after = await page.evaluate(() => window.__view.rows.length);
    if (after !== rows) fail(`the list had ${rows} rows sealed, and ${after} opened again`);

    // Stop Using Encryption
    await page.evaluate(() => window.__ask('off'));
    await sheetUp(page, 'Stop Using Encryption');
    await fillSheet(page, { current: 'word2' });
    await sheetGone(page, 'unsealing');
    await viewIs(page, 'unsealed', () => !window.__view.sealed);
    await windowMatches(page, 'the party file sealed, reopened and unsealed');

    // the passcode forgotten: sealed again, restarted, and started over (the locked file set aside, never deleted)
    await page.evaluate(() => window.__ask('on'));
    await sheetUp(page, 'Use Encryption');
    await fillSheet(page, { next: 'forgotten', again: 'forgotten' });
    await sheetGone(page, 'sealing again');
    await viewIs(page, 'sealed again', () => window.__view.sealed);
    await fetch(`${base}/restart`, { method: 'POST' });
    await viewIs(page, 'locked again', () => window.__view && window.__view.locked);
    await sheetUp(page, 'Mouse Party');
    await page.click('#sheet button.quiet'); // Forgot the passcode?
    await sheetUp(page, 'Start a New Party?');
    await page.click('#sheet button.quiet'); // Back
    await sheetUp(page, 'Mouse Party');
    await page.click('#sheet button.quiet');
    await sheetUp(page, 'Start a New Party?');
    await page.click('#sheet .go');
    await sheetGone(page, 'starting over');
    await viewIs(page, 'a new party', () => !window.__view.locked && !window.__view.sealed && window.__view.rows.length === 0);
    await windowMatches(page, 'starting over');
    console.log(
        `party: settings saved (refused ${wasPlaying ? 'while playing, and ' : ''}as broken JSON); sealed, passcode changed, restarted locked, opened with ${rows} rows, unsealed; sealed again, forgotten, started over`,
    );
}

(async () => {
    const browser = await chromium.launch({
        args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--allow-loopback-in-peer-connection'],
    });
    try {
        const win = await walkWindow(browser);
        await viewers(browser);
        await party(win);
    } finally {
        await browser.close();
    }
    console.log('ok');
})().catch((e) => fail(e.stack || String(e)));
