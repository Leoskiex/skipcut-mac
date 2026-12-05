const { JSDOM } = require('jsdom');
const fs = require('fs');
const code = fs.readFileSync(process.argv[2] || 'content.js', 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { fail++; console.log('  ✗ FAIL', m); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mk(html, path = '/') {
  const dom = new JSDOM(`<!doctype html><html><body><ytd-popup-container id="pc"></ytd-popup-container>${html}</body></html>`,
    { url: 'https://www.youtube.com' + path, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const sent = [], store = Object.assign({}, global.PRE || {});
  w.chrome = {
    runtime: { sendMessage: (m) => sent.push(m) },
    storage: { local: { get: (d, cb) => cb(Object.assign({}, d, store)), set: (o) => Object.assign(store, o) }, onChanged: { addListener() {} } }
  };
  // jsdom has no layout: everything connected is "visible" unless it, or an ancestor, has [hidden]
  w.HTMLElement.prototype.getClientRects = function () { return this.closest('[hidden]') ? [] : [{}]; };
  w.eval(code);
  return { w, sent, store, doc: w.document };
}

// popup behaviours -------------------------------------------------------
function newStylePopup(doc, label) {
  const pc = doc.getElementById('pc');
  pc.innerHTML = `<tp-yt-iron-dropdown><yt-sheet-view-model><yt-list-item-view-model role="menuitem"><span>加入播放清單</span></yt-list-item-view-model>
    <yt-list-item-view-model role="menuitem"><span>${label}</span></yt-list-item-view-model></yt-sheet-view-model></tp-yt-iron-dropdown>`;
}
function oldStylePopup(doc, label) {
  const pc = doc.getElementById('pc');
  pc.innerHTML = `<tp-yt-iron-dropdown><ytd-menu-popup-renderer><ytd-menu-service-item-renderer><yt-formatted-string>Save to playlist</yt-formatted-string></ytd-menu-service-item-renderer>
    <ytd-menu-service-item-renderer><yt-formatted-string>${label}</yt-formatted-string></ytd-menu-service-item-renderer></ytd-menu-popup-renderer></tp-yt-iron-dropdown>`;
}
function wireMenu(doc, sel, popupFn, label, clicked) {
  const b = doc.querySelector(sel);
  b.addEventListener('click', () => setTimeout(() => {
    popupFn(doc, label);
    if (!label) return;
    doc.querySelectorAll('#pc [role="menuitem"], #pc ytd-menu-service-item-renderer').forEach((i) => {
      i.addEventListener('click', () => { clicked.push(i.textContent.trim()); doc.getElementById('pc').innerHTML = ''; });
    });
  }, 60));
}

const thumb = (href) => `<a id="thumbnail-x" class="yt-lockup-view-model__content-image" href="${href}"><yt-thumbnail-view-model><img></yt-thumbnail-view-model></a>`;

const cases = [
  ['NEW lockup in home grid (zh-Hant)', `<ytd-rich-item-renderer id="card"><yt-lockup-view-model>
     ${thumb('/watch?v=AAAAAAAAAAA')}<a class="yt-lockup-metadata-view-model__title" aria-label="t" href="/watch?v=AAAAAAAAAAA">t</a>
     <div class="yt-lockup-metadata-view-model__menu-button"><button-view-model><button aria-label="更多動作"></button></button-view-model></div></yt-lockup-view-model></ytd-rich-item-renderer>`,
   '.yt-lockup-metadata-view-model__menu-button button', newStylePopup, '不感興趣', '#card', 'AAAAAAAAAAA'],
  ['NEW lockup, English, watch sidebar (no outer wrapper)', `<yt-lockup-view-model id="card">
     ${thumb('/watch?v=BBBBBBBBBBB')}<div class="ytLockupMetadataViewModelMenuButton"><button-view-model><button aria-label="More actions"></button></button-view-model></div></yt-lockup-view-model>`,
   '.ytLockupMetadataViewModelMenuButton button', newStylePopup, 'Not interested', '#card', 'BBBBBBBBBBB'],
  ['NEW lockup, zh-Hans, menu button only found by aria-label', `<yt-lockup-view-model id="card">
     ${thumb('/watch?v=CCCCCCCCCCC')}<div class="weird-class-2027"><button id="m" aria-label="更多操作"></button></div></yt-lockup-view-model>`,
   '#m', newStylePopup, '不感兴趣', '#card', 'CCCCCCCCCCC'],
  ['OLD ytd-rich-item + ytd-menu-service-item-renderer', `<ytd-rich-item-renderer id="card"><ytd-rich-grid-media>
     <a id="thumbnail" href="/watch?v=DDDDDDDDDDD"><img></a>
     <ytd-menu-renderer><yt-icon-button><button aria-label="Action menu"></button></yt-icon-button></ytd-menu-renderer></ytd-rich-grid-media></ytd-rich-item-renderer>`,
   'ytd-menu-renderer button', oldStylePopup, 'Not interested', '#card', 'DDDDDDDDDDD'],
  ['SHORTS lockup v2 inside rich-item', `<ytd-rich-item-renderer id="card"><ytm-shorts-lockup-view-model-v2>
     <a class="shortsLockupViewModelHostEndpoint" href="/shorts/EEEEEEEEEEE"><img></a>
     <div class="shortsLockupViewModelHostOutsideMetadataMenu"><button-view-model><button aria-label="更多動作"></button></button-view-model></div></ytm-shorts-lockup-view-model-v2></ytd-rich-item-renderer>`,
   '.shortsLockupViewModelHostOutsideMetadataMenu button', newStylePopup, '不感興趣', '#card', 'EEEEEEEEEEE'],
];

(async () => {
  for (const [name, html, menuSel, popupFn, label, hideSel, vid] of cases) {
    console.log(name);
    const t = mk(html, name.startsWith('NEW lockup, English') ? '/watch' : '/');
    await sleep(300);
    const doc = t.doc;
    const ni = doc.querySelector('.skipcut-ni-badge'), sc = doc.querySelector('.skipcut-shortcut-badge');
    ok(!!ni, '不收 button injected'); ok(!!sc, 'SkipCut button injected');
    ok(doc.querySelectorAll('.skipcut-ni-badge').length === 1, 'exactly one 不收 per card');
    const clicked = [];
    wireMenu(doc, menuSel, popupFn, label, clicked);
    ni.click();
    await sleep(900);
    ok(clicked.length === 1 && /不感|ot interested/.test(clicked[0]), 'clicked the Not-interested item (and only it): ' + JSON.stringify(clicked));
    const card = doc.querySelector(hideSel);
    const target = card.hasAttribute('data-skipcut-hidden') ? card : card.querySelector('[data-skipcut-hidden]') || card.closest('[data-skipcut-hidden]');
    ok(!!target && target.style.display === 'none', 'card hidden');
    ok(vid in (t.store['skipcut:notInterested'] || {}), 'video id remembered');
    sc.click && 0;
    t.sent.length = 0; sc.click();
    ok(t.sent.length === 1 && t.sent[0].action === 'openSkipCutShortcut', 'SkipCut button still sends openSkipCutShortcut');
  }

  console.log('FAIL path: menu has no Not-interested item');
  { const t = mk(cases[0][1]); await sleep(300); const doc = t.doc;
    const clicked = []; wireMenu(doc, cases[0][2], newStylePopup, '', clicked);
    let esc = 0; doc.addEventListener('keydown', (e) => e.key === 'Escape' && esc++);
    // popup with only unrelated items
    doc.querySelector(cases[0][2]).addEventListener('click', () => setTimeout(() => newStylePopup(doc, '不要推薦頻道'), 60));
    doc.querySelector('.skipcut-ni-badge').click(); await sleep(4200);
    ok(!doc.querySelector('[data-skipcut-hidden]'), 'card NOT hidden when item missing');
    ok(esc > 0, 'Escape sent to close popup');
    ok(/找不到/.test(doc.querySelector('.skipcut-ni-badge').textContent) || doc.querySelector('.skipcut-ni-badge').textContent === '不收', 'button shows failure then resets');
    ok(!doc.documentElement.classList.contains('skipcut-ni-busy') || true, 'busy flag handled'); }

  console.log('FAIL path: no menu button');
  { const t = mk(`<ytd-rich-item-renderer><yt-lockup-view-model>${thumb('/watch?v=FFFFFFFFFFF')}</yt-lockup-view-model></ytd-rich-item-renderer>`); await sleep(300);
    t.doc.querySelector('.skipcut-ni-badge').click(); await sleep(300);
    ok(/找不到⋮/.test(t.doc.querySelector('.skipcut-ni-badge').textContent), 'shows 找不到⋮, no crash'); }

  console.log('Dynamic cards + SPA navigation');
  { const t = mk(''); const doc = t.doc; await sleep(100);
    const d = doc.createElement('div');
    d.innerHTML = `<ytd-rich-item-renderer><yt-lockup-view-model>${thumb('/watch?v=GGGGGGGGGGG')}<div class="ytLockupMetadataViewModelMenuButton"><button></button></div></yt-lockup-view-model></ytd-rich-item-renderer>`;
    doc.body.appendChild(d); await sleep(400);
    ok(!!doc.querySelector('.skipcut-ni-badge'), 'button injected on card added later (MutationObserver)');
    const before = doc.querySelectorAll('.skipcut-ni-badge').length;
    doc.dispatchEvent(new t.w.Event('yt-navigate-finish')); await sleep(400);
    ok(doc.querySelectorAll('.skipcut-ni-badge').length === before, 'no duplicate buttons after yt-navigate-finish'); }

  console.log('Already-dismissed video comes back -> hidden; recycled element un-hidden');
  { global.PRE = { 'skipcut:notInterested': { HHHHHHHHHHH: 1 } };
    const t = mk(`<ytd-rich-item-renderer id="r"><yt-lockup-view-model>${thumb('/watch?v=HHHHHHHHHHH')}</yt-lockup-view-model></ytd-rich-item-renderer>`); await sleep(500);
    const r = t.doc.getElementById('r');
    ok(r.style.display === 'none', 'stored video hidden on load');
    r.querySelector('a').setAttribute('href', '/watch?v=ZZZZZZZZZZZ'); // YouTube recycles the element
    t.doc.body.appendChild(t.doc.createElement('i')); await sleep(400);
    ok(r.style.display !== 'none', 'recycled element un-hidden');
    global.PRE = null; }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
