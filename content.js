const POST = '[data-stream-item-id]';
// The clickable header that expands a Classwork row (not the "more" menu).
const TOGGLE = '[role="button"][aria-expanded]:not([aria-haspopup])';
const EXPORTS = {
  document: 'export?format=docx',
  spreadsheets: 'export?format=xlsx',
  presentation: 'export/pptx',
  drawings: 'export/png',
};

// Turns a Drive/Docs link into a direct download link, or null if it isn't a file.
function downloadUrl(href) {
  let url = new URL(href);
  // Unwrap google.com/url redirect links.
  if (url.hostname === 'www.google.com' && url.pathname === '/url' && url.searchParams.get('q')) {
    url = new URL(url.searchParams.get('q'));
  }
  const account = location.pathname.match(/^\/u\/(\d+)/)?.[1] ?? 0;
  const key = url.searchParams.get('resourcekey');
  const extra = `authuser=${account}` + (key ? `&resourcekey=${encodeURIComponent(key)}` : '');
  const fromDrive = (id) =>
    `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t&${extra}`;

  if (url.hostname === 'drive.google.com') {
    const id = url.pathname.match(/\/file\/(?:u\/\d+\/)?d\/([\w-]+)/)?.[1]
      || (url.pathname === '/open' && url.searchParams.get('id'));
    return id ? fromDrive(id) : null;
  }
  if (url.hostname === 'docs.google.com') {
    const match = url.pathname.match(/\/(document|spreadsheets|presentation|drawings)\/(?:u\/\d+\/)?d\/([\w-]{10,})/);
    if (!match) return null;
    const [, kind, id] = match;
    // Word/Excel/PowerPoint files opened in Docs download as normal Drive files.
    if (url.searchParams.get('rtpof') === 'true') return fromDrive(id);
    const path = EXPORTS[kind];
    return `https://docs.google.com/${kind}/d/${id}/${path}${path.includes('?') ? '&' : '?'}${extra}`;
  }
  return null;
}

const linksIn = (root) => [...root.querySelectorAll('a[href*="google.com"]')];
const filesIn = (root) => [...new Set(linksIn(root).map((a) => downloadUrl(a.href)).filter(Boolean))];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function toast(message) {
  document.querySelector('.cda-toast')?.remove();
  const note = Object.assign(document.createElement('div'), { className: 'cda-toast', textContent: message });
  note.setAttribute('role', 'status');
  document.body.append(note);
  setTimeout(() => note.remove(), 3500);
}

function makeButton(style, label, getFiles) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `cda ${style}`;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation(); // never open the file or post
    button.disabled = true;
    button.classList.add('cda-busy');
    try {
      const urls = await getFiles();
      if (!urls.length) toast('No downloadable files found');
      else {
        const { started, failed } = await chrome.runtime.sendMessage({ urls });
        toast(failed ? `${started} started, ${failed} failed` : `Downloads started: ${started}`);
      }
    } catch (error) {
      console.error(error);
      toast('Download failed. Reload the page and try again.');
    }
    button.disabled = false;
    button.classList.remove('cda-busy');
  });
  return button;
}

// Classwork loads a row's files only when it's opened, so each row is checked
// once (hidden from view) and the result is remembered.
const failed = new Set();
let checking = false;
let lastInput = 0;
for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
  addEventListener(type, () => { lastInput = Date.now(); }, { capture: true, passive: true });
}

const cacheKey = (row) =>
  `cda:${location.pathname.match(/^\/u\/(\d+)/)?.[1] ?? 0}:${row.dataset.streamItemId}`;

function remember(row, files) {
  try { localStorage.setItem(cacheKey(row), JSON.stringify({ files, at: Date.now() })); } catch {}
}

function recall(row) {
  try {
    const hit = JSON.parse(localStorage.getItem(cacheKey(row)));
    // "No files" expires after 12 hours, in case the teacher adds some later.
    if (hit && (hit.files.length || Date.now() - hit.at < 43200000)) return hit.files;
  } catch {}
  return null;
}

async function checkRow(row, toggle) {
  if (checking || document.hidden || Date.now() - lastInput < 1500) return;
  // Never close a row the person has open.
  const open = document.querySelectorAll(`${POST} ${TOGGLE}[aria-expanded="true"]`);
  if ([...open].some((el) => el.offsetHeight)) return;

  checking = true;
  const began = Date.now();
  const y = scrollY;
  row.setAttribute('data-cda-probe', '');
  toggle.click();
  let files = [];
  let previous = -1;
  let steady = 0;
  let loaded = false;
  for (let i = 0; i < 30 && !loaded; i++) {
    await sleep(200);
    files = filesIn(row);
    const ready = files.length > 0 || row.querySelector('a[href*="/details"]');
    steady = ready && files.length === previous ? steady + 1 : 0;
    previous = files.length;
    loaded = steady >= (files.length ? 1 : 5);
  }
  if (toggle.getAttribute('aria-expanded') === 'true') toggle.click();
  await sleep(400);
  row.removeAttribute('data-cda-probe');
  if (lastInput < began) scrollTo(scrollX, y);
  if (loaded) remember(row, files);
  else failed.add(row.dataset.streamItemId);
  checking = false;
  scan();
}

// Shows the row's icon only if it has files. Returns true if it still needs checking.
function addRowButton(row, toggle) {
  const collapsed = toggle.getAttribute('aria-expanded') === 'false';
  if (!row.hasAttribute('data-cda-probe')) {
    const live = filesIn(row);
    if (live.length || (!collapsed && row.querySelector('a[href*="/details"]'))) remember(row, live);
  }
  const files = recall(row);
  let button = row.querySelector('.cda-row');
  if (!files?.length) {
    button?.remove();
    return !files && collapsed && row.offsetHeight > 0 && !failed.has(row.dataset.streamItemId);
  }
  if (!button) {
    button = makeButton('cda-icon cda-row', 'Download all files', () => button.files);
    const header = toggle.parentElement;
    let menu = header.querySelector('[aria-haspopup]');
    while (menu && menu.parentElement !== header) menu = menu.parentElement;
    if (menu) menu.before(button);
    else header.append(button);
  }
  button.files = files;
  return false;
}

// On the Stream, float the button beside the post's menu so nothing shifts down.
function placeBar(post, bar) {
  if (getComputedStyle(post).position === 'static') post.style.position = 'relative';
  let top = 18;
  let right = 60;
  const menu = post.querySelector('[aria-haspopup]');
  if (menu?.offsetHeight) {
    const p = post.getBoundingClientRect();
    const m = menu.getBoundingClientRect();
    const y = m.top - p.top - post.clientTop + (m.height - 36) / 2;
    if (y < 80) {
      top = y;
      right = p.left + post.clientLeft + post.clientWidth - m.left + 4;
    }
  }
  const style = { top: `${Math.round(top)}px`, right: `${Math.round(right)}px` };
  for (const [name, value] of Object.entries(style)) {
    if (bar.style[name] !== value) bar.style[name] = value;
  }
}

function addPostButton(post) {
  const count = filesIn(post).length;
  let bar = post.querySelector(':scope > .cda-bar');
  // Highlight posts with files, on the Stream page only.
  const onStream = /\/c\/[^/]+\/?$/.test(location.pathname);
  post.toggleAttribute('data-cda-files', onStream && count > 0);
  if (!count) return bar?.remove();
  if (!bar) {
    bar = Object.assign(document.createElement('div'), { className: 'cda-bar' });
    bar.append(makeButton('cda-pill', 'Download all files', () => filesIn(post)));
    post.prepend(bar);
  }
  const label = count === 1 ? 'Download' : `Download all (${count})`;
  if (post.hasAttribute('data-cda-files')) placeBar(post, bar);
  const button = bar.firstChild;
  if (button.textContent !== label) {
    button.textContent = button.title = label;
    button.setAttribute('aria-label', label);
  }
}

// One download icon on each attachment card.
function addFileButtons() {
  const cards = new Map(); // post + file -> biggest card showing it
  const posts = new Map(); // gives each post its own key
  for (const link of linksIn(document)) {
    const url = downloadUrl(link.href);
    if (!url || link.closest('[data-cda-probe]')) continue;
    let card = link.closest('.KlRXdf, .luto0c, [data-attachment-id]');
    if (!card || filesIn(card).length > 1) card = link;
    if (card.offsetHeight < 40) continue; // hidden, or a plain text link
    const post = link.closest(POST);
    if (!posts.has(post)) posts.set(post, posts.size);
    const key = `${posts.get(post)} ${url}`;
    const area = (el) => el.offsetWidth * el.offsetHeight;
    if (!cards.has(key) || area(card) > area(cards.get(key).card)) cards.set(key, { card, url });
  }

  const used = new Set();
  for (const { card, url } of cards.values()) {
    const host = card.parentElement;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    let button = [...host.children].find((el) => el.dataset.cdaUrl === url && !used.has(el));
    if (!button) {
      button = makeButton('cda-icon cda-file', 'Download this file', () => [url]);
      button.dataset.cdaUrl = url;
      host.append(button);
    }
    used.add(button);
    const top = `${card.offsetTop + (card.offsetHeight - 36) / 2}px`;
    const left = `${card.offsetLeft + card.offsetWidth - 44}px`;
    if (button.style.top !== top) button.style.top = top;
    if (button.style.left !== left) button.style.left = left;
  }
  for (const button of document.querySelectorAll('.cda-file')) {
    if (!used.has(button)) button.remove();
  }
}

function scan() {
  const onClasswork = location.pathname.includes('/w/');
  let unchecked;
  for (const post of document.querySelectorAll(POST)) {
    if (post.parentElement.closest(POST)) continue;
    const toggle = onClasswork && post.querySelector(TOGGLE);
    if (!toggle) addPostButton(post);
    else if (addRowButton(post, toggle)) unchecked ??= [post, toggle];
  }
  addFileButtons();
  if (unchecked) checkRow(...unchecked);
}

// A steady timer is calmer than reacting to every one of Classroom's page changes.
setInterval(scan, 1000);
scan();
