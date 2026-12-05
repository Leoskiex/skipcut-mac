// content.js  (v1.5.0)
// 1) "SkipCut" badge on video thumbnails  2) "不收" badge = YouTube "Not interested" + hide the card.
//
// 不收 works by driving YouTube's own UI: open the card's ⋮ menu, click the "Not interested /
// 不感興趣" item, then hide the card. (Old approach POSTed a feedbackToken to /youtubei/v1/feedback
// by hand; that needs YouTube's auth headers and the DOM it relied on is gone, so it silently failed.)

const SKIPCUT_BADGE_CLASS = 'skipcut-shortcut-badge';
const SKIPCUT_BADGE_ATTR = 'data-skipcut-badge-bound';
const NI_BADGE_CLASS = 'skipcut-ni-badge';
const NI_CARD_ATTR = 'data-skipcut-ni-card';
const NI_HIDDEN_ATTR = 'data-skipcut-hidden';
const NI_BUSY_CLASS = 'skipcut-ni-busy';
const NI_KEY = 'skipcut:notInterested';
const NI_MAX_STORED = 3000;

// "Not interested" label in en / zh-Hant / zh-Hans / ja / ko
const NI_TEXT_RE = /不感興趣|不感兴趣|not interested|興味なし|관심\s?없음/i;
// aria-label of the ⋮ button
const MENU_LABEL_RE = /^(more actions|action menu|more|更多動作|更多操作|更多選項|更多选项|動作選單|操作選單|動作選項|更多)$/i;

// outer wrappers (old renderers + home grid item) / new view-model cards
const OUTER_CARD_SEL = [
  'ytd-rich-item-renderer', 'ytd-compact-video-renderer', 'ytd-video-renderer',
  'ytd-grid-video-renderer', 'ytd-compact-rich-item-renderer'
].join(',');
const INNER_CARD_SEL = [
  'yt-lockup-view-model', 'ytm-shorts-lockup-view-model-v2', 'ytm-shorts-lockup-view-model'
].join(',');
const ANY_CARD_SEL = INNER_CARD_SEL + ',' + OUTER_CARD_SEL;

const MENU_BUTTON_SELECTORS = [
  '.yt-lockup-metadata-view-model__menu-button button',
  '.yt-lockup-metadata-view-model-wiz__menu-button button',
  '.ytLockupMetadataViewModelMenuButton button',
  '.shortsLockupViewModelHostOutsideMetadataMenu button',
  '.shortsLockupViewModelHostMetadataMenu button',
  'ytd-menu-renderer yt-icon-button button',
  'ytd-menu-renderer button#button',
  'ytd-menu-renderer button'
];

const MENU_ITEM_SEL = [
  'yt-list-item-view-model', 'ytd-menu-service-item-renderer', 'ytd-menu-navigation-item-renderer',
  'tp-yt-paper-item', '[role="menuitem"]', '[role="option"]'
].join(',');
const POPUP_SEL = 'ytd-popup-container, tp-yt-iron-dropdown, yt-sheet-view-model, ytd-menu-popup-renderer';

function videoIdOf(rawUrl) {
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    const v = parsed.searchParams.get('v');
    if (v) return v;
    const m = parsed.pathname.match(/^\/(?:shorts\/)?([\w-]{6,})/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/* ---------------- storage (all guarded: extension may be reloaded under a live tab) ---------------- */

let niSet = new Set();

function storageGet(cb) {
  try {
    chrome.storage.local.get({ [NI_KEY]: {} }, (res) => cb((res && res[NI_KEY]) || {}));
  } catch (e) { cb({}); }
}

function rememberNotInterested(vid) {
  if (!vid) return;
  niSet.add(vid);
  storageGet((cur) => {
    const next = Object.assign({}, cur, { [vid]: Date.now() });
    const keys = Object.keys(next);
    if (keys.length > NI_MAX_STORED) {
      keys.sort((a, b) => (next[a] || 0) - (next[b] || 0))
        .slice(0, keys.length - NI_MAX_STORED).forEach((k) => delete next[k]);
    }
    try { chrome.storage.local.set({ [NI_KEY]: next }); } catch (e) { /* ignore */ }
  });
}

function loadNiSet() {
  storageGet((cur) => { niSet = new Set(Object.keys(cur)); scheduleScan(); });
}

/* ---------------- DOM helpers ---------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isShown(el) {
  if (!el || !el.isConnected) return false;
  const rects = el.getClientRects();
  return !!(rects && rects.length > 0);
}

function innerCardOf(el) {
  return (el.closest && (el.closest(INNER_CARD_SEL) || el.closest(OUTER_CARD_SEL))) || null;
}

// what to hide: the outer grid item when it holds just this one card, else the card itself
function hideTargetOf(card) {
  const outer = card.closest(OUTER_CARD_SEL);
  if (outer && outer !== card) {
    const inners = outer.querySelectorAll(INNER_CARD_SEL);
    if (inners.length <= 1) return outer;
  }
  return card;
}

function isThumbAnchor(a) {
  if (!a) return false;
  if (a.id === 'thumbnail') return true;
  if (a.querySelector && a.querySelector('yt-thumbnail-view-model, ytd-thumbnail, yt-image, img')) return true;
  return /content-image|contentimage|thumbnail/i.test(a.className && a.className.toString ? a.className.toString() : '');
}

/* ---------------- find the ⋮ button / the "Not interested" item ---------------- */

function findMenuButton(card) {
  for (const sel of MENU_BUTTON_SELECTORS) {
    const b = card.querySelector(sel);
    if (b && !b.classList.contains(NI_BADGE_CLASS) && !b.classList.contains(SKIPCUT_BADGE_CLASS)) return b;
  }
  // fallback: anything labelled "More actions / 更多動作 / 動作選單"
  const cands = card.querySelectorAll('button, yt-icon-button, [role="button"]');
  for (const el of cands) {
    if (el.classList.contains(NI_BADGE_CLASS) || el.classList.contains(SKIPCUT_BADGE_CLASS)) continue;
    const label = (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
    if (MENU_LABEL_RE.test(label)) return el.tagName === 'BUTTON' ? el : (el.querySelector('button') || el);
  }
  return null;
}

function findNotInterestedItem() {
  const items = document.querySelectorAll(MENU_ITEM_SEL);
  for (const el of items) {
    if (!el.closest(POPUP_SEL)) continue;
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 40 || !NI_TEXT_RE.test(text)) continue;
    if (!isShown(el)) continue;
    return el;
  }
  return null;
}

function anyMenuItemShown() {
  for (const el of document.querySelectorAll(MENU_ITEM_SEL)) {
    if (el.closest(POPUP_SEL) && isShown(el)) return true;
  }
  return false;
}

// resolves with fn() as soon as it returns truthy (MutationObserver + light polling), or null on timeout
function waitFor(fn, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    let mo = null;
    let iv = null;
    let to = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      if (mo) mo.disconnect();
      clearInterval(iv);
      clearTimeout(to);
      resolve(v);
    };
    const check = () => { const v = fn(); if (v) finish(v); };
    check();
    if (done) return;
    mo = new MutationObserver(check);
    mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    iv = setInterval(check, 80);
    to = setTimeout(() => finish(null), timeoutMs);
  });
}

function fireMouse(el, type) {
  el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, view: window }));
}

function closeMenus() {
  const esc = (t) => t && t.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true, composed: true
  }));
  esc(document);
  esc(document.activeElement);
  setTimeout(() => {
    if (anyMenuItemShown() && document.body) document.body.click();
  }, 150);
}

/* ---------------- the actual 不收 action ---------------- */

let niBusy = false;

// -> 'ok' | 'busy' | 'no-menu' | 'no-item'
async function dismissViaMenu(card) {
  if (niBusy) return 'busy';
  const menuBtn = findMenuButton(card);
  if (!menuBtn) return 'no-menu';
  niBusy = true;
  document.documentElement.classList.add(NI_BUSY_CLASS);   // hide the flashing popup while we drive it
  try {
    menuBtn.click();
    let item = await waitFor(findNotInterestedItem, 1500);
    if (!item) {
      // some builds ignore a bare click(); replay a full pointer sequence once
      ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach((t) => fireMouse(menuBtn, t));
      item = await waitFor(findNotInterestedItem, 2000);
    }
    if (!item) {
      closeMenus();
      return 'no-item';
    }
    (item.closest('button') || item).click();
    await sleep(120);
    closeMenus();
    return 'ok';
  } finally {
    setTimeout(() => document.documentElement.classList.remove(NI_BUSY_CLASS), 400);
    niBusy = false;
  }
}

function hideCard(card, vid) {
  const target = hideTargetOf(card);
  target.style.setProperty('display', 'none', 'important');
  target.setAttribute(NI_HIDDEN_ATTR, vid || '1');
}

function ensureStyle() {
  if (document.getElementById('skipcut-ni-style')) return;
  const st = document.createElement('style');
  st.id = 'skipcut-ni-style';
  st.textContent = `html.${NI_BUSY_CLASS} ytd-popup-container { opacity: 0 !important; }`;
  (document.head || document.documentElement).appendChild(st);
}

function flash(btn, text, color, ms) {
  const oldText = btn.textContent;
  const oldColor = btn.style.color;
  btn.textContent = text;
  btn.style.color = color;
  if (ms) setTimeout(() => { btn.textContent = oldText; btn.style.color = oldColor; }, ms);
}

async function onNotInterestedClick(link, card, btn) {
  const vid = videoIdOf(link.href);
  if (btn.getAttribute('data-busy')) return;
  btn.setAttribute('data-busy', '1');
  flash(btn, '…', '#fff');
  try {
    const r = await dismissViaMenu(card);
    if (r === 'ok') {
      rememberNotInterested(vid);
      btn.textContent = '已不收';
      btn.style.color = '#7fd6a1';
      hideCard(card, vid);
    } else if (r === 'busy') {
      flash(btn, '不收', '#fff');
    } else {
      console.log('[skipcut] 不收 failed:', r === 'no-menu' ? 'menu button not found' : '"Not interested" item not found in menu', card);
      flash(btn, r === 'no-menu' ? '找不到⋮' : '找不到選項', '#ffb4a2', 2000);
      setTimeout(() => { btn.textContent = '不收'; }, 2000);
    }
  } finally {
    btn.removeAttribute('data-busy');
  }
}

function addNotInterestedBadge(link) {
  if (!link) return;
  const card = innerCardOf(link);
  if (!card || card.getAttribute(NI_CARD_ATTR) === 'true') return;
  card.setAttribute(NI_CARD_ATTR, 'true');
  ensureStyle();

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = NI_BADGE_CLASS;
  btn.textContent = '不收';
  btn.title = '不感興趣：送出 YouTube 的「不感興趣」並從頁面移除';

  Object.assign(btn.style, {
    position: 'absolute',
    right: '76px',
    bottom: '8px',
    zIndex: '9999',
    padding: '4px 8px',
    border: 'none',
    borderRadius: '999px',
    cursor: 'pointer',
    fontSize: '11px',
    fontWeight: '700',
    color: '#fff',
    background: 'rgba(28, 36, 48, 0.92)',
    boxShadow: '0 2px 8px rgba(0, 0, 0, 0.35)'
  });

  btn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    onNotInterestedClick(link, card, btn);
  });

  link.appendChild(btn);
}

/* ---------------- SkipCut badge (unchanged behaviour) ---------------- */

function isYoutubeVideoLink(rawUrl) {
  if (!rawUrl) return false;

  try {
    const parsed = new URL(rawUrl, window.location.origin);
    const host = parsed.hostname.replace(/^www\./, '');

    if (host === 'youtube.com' || host === 'm.youtube.com') {
      if (parsed.pathname === '/watch' && parsed.searchParams.get('v')) return true;
      if (parsed.pathname.startsWith('/shorts/')) return true;
      return false;
    }

    if (host === 'youtu.be') {
      return parsed.pathname.length > 1;
    }

    return false;
  } catch {
    return false;
  }
}

function addSkipCutShortcut(link, forceNi) {
  if (!link || link.getAttribute(SKIPCUT_BADGE_ATTR) === 'true') return;
  if (!isYoutubeVideoLink(link.href)) return;

  const style = getComputedStyle(link);
  if (style.display === 'inline') {
    link.style.display = 'inline-block';
  }

  if (style.position === 'static') {
    link.style.position = 'relative';
  }

  const badge = document.createElement('button');
  badge.type = 'button';
  badge.className = SKIPCUT_BADGE_CLASS;
  badge.textContent = 'SkipCut';
  badge.title = 'Open in SkipCut (and keep YouTube in background)';

  Object.assign(badge.style, {
    position: 'absolute',
    right: '8px',
    bottom: '8px',
    zIndex: '9999',
    padding: '4px 8px',
    border: 'none',
    borderRadius: '999px',
    cursor: 'pointer',
    fontSize: '11px',
    fontWeight: '700',
    color: '#fff',
    background: 'rgba(220, 38, 38, 0.95)',
    boxShadow: '0 2px 8px rgba(0, 0, 0, 0.35)'
  });

  badge.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    chrome.runtime.sendMessage({
      action: 'openSkipCutShortcut',
      url: link.href
    });
  });

  link.appendChild(badge);
  link.setAttribute(SKIPCUT_BADGE_ATTR, 'true');

  // 不收 only on real cards, and only on the thumbnail link (not the title link)
  if (forceNi || isThumbAnchor(link)) addNotInterestedBadge(link);
}

/* ---------------- scanning ---------------- */

function onSearchLikePage() {
  return /^\/(results|playlist|feed\/history)/.test(window.location.pathname);
}

function syncHiddenCards() {
  // un-hide cards YouTube recycled for a different video
  document.querySelectorAll('[' + NI_HIDDEN_ATTR + ']').forEach((el) => {
    const marked = el.getAttribute(NI_HIDDEN_ATTR);
    const a = el.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]');
    const vid = a ? videoIdOf(a.href) : null;
    if (vid && marked !== '1' && vid !== marked) {
      el.style.removeProperty('display');
      el.removeAttribute(NI_HIDDEN_ATTR);
    }
  });
  if (!niSet.size || onSearchLikePage()) return;
  // hide already-dismissed videos when they show up again
  document.querySelectorAll(INNER_CARD_SEL).forEach((card) => {
    const a = card.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]');
    const vid = a ? videoIdOf(a.href) : null;
    if (vid && niSet.has(vid)) hideCard(card, vid);
  });
}

function scanAndInjectShortcuts() {
  const host = window.location.hostname.replace(/^www\./, '');
  if (host !== 'youtube.com' && host !== 'm.youtube.com') return;

  // new cards: pick the thumbnail link of each (yt-lockup-view-model / shorts lockups)
  document.querySelectorAll(INNER_CARD_SEL).forEach((card) => {
    if (card.getAttribute(NI_CARD_ATTR) === 'true') return;
    const links = Array.from(card.querySelectorAll('a[href*="/watch?v="], a[href*="/shorts/"]'));
    const a = links.find(isThumbAnchor) || links[0];
    if (a) addSkipCutShortcut(a, true);
  });

  const selectors = [
    'a#thumbnail[href*="/watch?v="]',
    'a#thumbnail[href*="/shorts/"]',
    'a.ytd-thumbnail[href*="/watch?v="]',
    'a.ytd-thumbnail[href*="/shorts/"]',
    'a.ytp-title-link[href*="/watch?v="]',
    'a[href*="/watch?v="][aria-label]',
    'a[href*="/shorts/"][aria-label]'
  ];

  document.querySelectorAll(selectors.join(',')).forEach((l) => addSkipCutShortcut(l, false));
  syncHiddenCards();
}

let scanTimer = null;
function scheduleScan() {
  if (scanTimer) return;
  scanTimer = setTimeout(() => { scanTimer = null; scanAndInjectShortcuts(); }, 150);
}

document.addEventListener('mousedown', (event) => {
  // Check for Ctrl key (Windows/Linux) or Command key (Mac), and left mouse button
  if ((event.ctrlKey || event.metaKey) && event.button === 0) {
    const targetElement = event.target.closest('a');

    // Check if the link is a valid YouTube video link
    if (targetElement && isYoutubeVideoLink(targetElement.href)) {
      // Stop the browser from following the link normally
      event.preventDefault();
      event.stopImmediatePropagation();

      chrome.runtime.sendMessage({ action: 'openSkipCut', url: targetElement.href });
    }
  }
}, true); // Use capture phase to catch the event early

loadNiSet();
try {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[NI_KEY]) niSet = new Set(Object.keys(changes[NI_KEY].newValue || {}));
  });
} catch (e) { /* ignore */ }

scanAndInjectShortcuts();

const observer = new MutationObserver(scheduleScan);
observer.observe(document.documentElement, { childList: true, subtree: true });

// YouTube is a SPA: rescan after in-page navigation
window.addEventListener('yt-navigate-finish', scheduleScan, true);
document.addEventListener('yt-navigate-finish', scheduleScan, true);
document.addEventListener('yt-page-data-updated', scheduleScan, true);
