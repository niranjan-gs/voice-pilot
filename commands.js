import { summarize, extractPageText } from './summarizer.js';

/* ------------------------------------------------------------------ */
/* Help text shown in the popup                                        */
/* ------------------------------------------------------------------ */
export const COMMAND_HELP = [
  ['Organize tabs', ['"Collapse tabs" – group tabs by site and fold them', '"Expand tabs"', '"Ungroup tabs"', '"Close duplicate tabs"']],
  ['Search & open', ['"Search for best biryani near me"', '"Search YouTube for lofi music"', '"Python tutorials on Reddit"', '"Open github.com" · "Open Gmail"', '"How tall is Mount Everest"']],
  ['Read', ['"Summarize this page" (or select text first)', '"Read the summary"', '"Stop"']],
  ['Tabs', ['"New tab" · "Close tab"', '"Close other tabs"', '"Next tab" · "Previous tab"', '"Go to tab 3" · "Last tab"', '"Switch to Gmail"', '"Reopen closed tab"', '"Pin / Mute / Duplicate tab"']],
  ['Page', ['"Scroll down" · "Scroll up"', '"Scroll to top" · "bottom"', '"Go back" · "Go forward"', '"Reload"', '"Zoom in" · "Zoom out" · "Reset zoom"']],
];

/* ------------------------------------------------------------------ */
/* Parsing                                                             */
/* ------------------------------------------------------------------ */
const NUMBERS = {
  one: 1, first: 1, two: 2, to: 2, too: 2, second: 2, three: 3, third: 3, four: 4, for: 4, fourth: 4,
  five: 5, fifth: 5, six: 6, sixth: 6, seven: 7, seventh: 7, eight: 8, eighth: 8, nine: 9, ninth: 9,
  ten: 10, tenth: 10,
};
const NUM = `(\\d+|${Object.keys(NUMBERS).join('|')})`;
const toNumber = (w) => (/^\d+$/.test(w) ? parseInt(w, 10) : NUMBERS[w]);

const SITES = {
  youtube: (q) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
  amazon: (q) => `https://www.amazon.in/s?k=${encodeURIComponent(q)}`,
  wikipedia: (q) => `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(q)}`,
  github: (q) => `https://github.com/search?q=${encodeURIComponent(q)}`,
  reddit: (q) => `https://www.reddit.com/search/?q=${encodeURIComponent(q)}`,
  maps: (q) => `https://www.google.com/maps/search/${encodeURIComponent(q)}`,
  'google maps': (q) => `https://www.google.com/maps/search/${encodeURIComponent(q)}`,
  images: (q) => `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(q)}`,
  'stack overflow': (q) => `https://stackoverflow.com/search?q=${encodeURIComponent(q)}`,
};
const SITE_NAMES = Object.keys(SITES).sort((a, b) => b.length - a.length).join('|');

const KNOWN = {
  gmail: 'https://mail.google.com', mail: 'https://mail.google.com', email: 'https://mail.google.com',
  google: 'https://www.google.com', youtube: 'https://www.youtube.com', maps: 'https://maps.google.com',
  'google maps': 'https://maps.google.com', drive: 'https://drive.google.com', 'google drive': 'https://drive.google.com',
  calendar: 'https://calendar.google.com', 'google calendar': 'https://calendar.google.com',
  docs: 'https://docs.google.com', 'google docs': 'https://docs.google.com', sheets: 'https://sheets.google.com',
  twitter: 'https://x.com', x: 'https://x.com', whatsapp: 'https://web.whatsapp.com',
  'stack overflow': 'https://stackoverflow.com', claude: 'https://claude.ai', chatgpt: 'https://chatgpt.com',
  settings: 'chrome://settings', history: 'chrome://history', downloads: 'chrome://downloads',
  extensions: 'chrome://extensions', bookmarks: 'chrome://bookmarks',
};

// Order matters: specific phrases first, catch-alls ("search…", "open…") last.
const RULES = [
  [/^(help|what can (i|you) (say|do)|(show )?commands?|options)$/, 'help'],
  [/^(stop|stop (reading|talking|speaking)|be quiet|quiet|silence|shut up|pause)$/, 'stopSpeaking'],
  [/^read( out)?( (the|this|that|it))?( (summary|page|article))?( (aloud|out loud))?$|^read (it |this )?(aloud|out loud)$/, 'readAloud'],
  [/\b(summari[sz]e|summary|tl ?;? ?dr|gist|key points)\b/, 'summarize'],

  [/\bungroup\b/, 'ungroup'],
  [/\b(collapse|fold|group|organi[sz]e|tidy|clean up|declutter)\b.*\b(tabs?|groups?)\b|^(collapse|fold)( (all|everything))?$/, 'collapse'],
  [/\b(expand|uncollapse|unfold)\b.*\b(tabs?|groups?)\b|^(expand|unfold)( all)?$/, 'expand'],
  [/\bclose\b.*\bduplicates?\b|\b(remove|kill) duplicate/, 'closeDuplicates'],
  [/\bclose (all )?(the )?other tabs\b|\bclose all (tabs )?(except|but) (this|the current)/, 'closeOthers'],
  [/^close( (this|the|current|that))?( tab)?$/, 'closeTab'],
  [/^(open )?(a )?new tab$/, 'newTab'],
  [/^(open )?(a )?new window$/, 'newWindow'],
  [/\b(reopen|restore|undo close|bring back)\b/, 'reopen'],

  [/^(go to |switch to )?(the )?(next|right) tab$/, 'nextTab'],
  [/^(go to |switch to )?(the )?(previous|prev|left) tab$/, 'prevTab'],
  [/^(go to |switch to )?(the )?last tab$/, 'lastTab'],
  [new RegExp(`^(?:go to |switch to |open )?(?:the )?tab (?:number )?${NUM}$`), 'tabN', (m) => toNumber(m[1])],
  [new RegExp(`^(?:go to |switch to |open )?(?:the )?${NUM} tab$`), 'tabN', (m) => toNumber(m[1])],

  [/^unpin( (this|the))?( tab)?$/, 'unpin'],
  [/^pin( (this|the))?( tab)?$/, 'pin'],
  [/^unmute( (this|the))?( tab)?$/, 'unmute'],
  [/^(mute|silence)( (this|the))?( tab)?$/, 'mute'],
  [/^(duplicate|clone|copy)( (this|the))?( tab)?$/, 'duplicate'],

  [/^(go )?back$|^previous page$/, 'back'],
  [/^(go )?forward$|^next page$/, 'forward'],
  [/^(reload|refresh)( (the|this))?( page| tab)?$/, 'reload'],
  [/^scroll (?:to )?(?:the )?(top|bottom|up|down)\b/, 'scroll', (m) => m[1]],
  [/^(?:go to |jump to )?(?:the )?(top|bottom)(?: of (?:the )?page)?$/, 'scroll', (m) => m[1]],
  [/^page (up|down)$/, 'scroll', (m) => m[1]],
  [/^zoom (in|out)$/, 'zoom', (m) => m[1]],
  [/^(reset zoom|zoom reset|actual size|normal size)$/, 'zoom', () => 'reset'],

  [/^switch to (?:the )?(.+?)(?: tab)?$/, 'switchTo', (m) => m[1]],

  [new RegExp(`^(?:search|look up|find)(?: on)? (${SITE_NAMES})(?: for)? (.+)$`), 'siteSearch', (m) => ({ site: m[1], q: m[2] })],
  [new RegExp(`^(?:search (?:for )?|look up |find )?(.+) on (${SITE_NAMES})$`), 'siteSearch', (m) => ({ site: m[2], q: m[1] })],
  [/^(?:search(?: the web| google| online)?(?: for)?|google|look up|find)\s+(.+)$/, 'search', (m) => m[1]],
  [/^(what|who|where|when|why|how|which|is|are|does|can)\b.+/, 'search', (m) => m[0]],
  [/^(?:open|go to|navigate to|visit|launch|take me to)\s+(.+)$/, 'open', (m) => m[1]],
];

export function normalize(text) {
  return text
    .toLowerCase()
    .trim()
    .replace(/[.!?,]+$/g, '')
    .replace(/^(hey|hi|ok|okay)\s+(chrome|pilot|voice pilot)[,\s]*/, '')
    .replace(/^(please|can you|could you|would you)\s+/, '')
    .replace(/\s+please$/, '')
    .trim();
}

export function parseCommand(text) {
  const t = normalize(text);
  if (!t) return null;
  for (const [re, id, getArg] of RULES) {
    const m = t.match(re);
    if (m) return { id, arg: getArg ? getArg(m) : undefined, text: t };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */
const NONE = chrome.tabGroups?.TAB_GROUP_ID_NONE ?? -1;
const COLORS = ['blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange', 'grey'];

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) throw new Error('No active tab found.');
  return tab;
}

const windowTabs = async () => chrome.tabs.query({ currentWindow: true });

function siteKey(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return u.protocol.replace(':', '');
    return u.hostname.replace(/^www\./, '');
  } catch {
    return 'other';
  }
}

function siteLabel(host) {
  const parts = host.split('.');
  if (parts.length <= 1) return host;
  // "mail.google.com" -> "google", "bbc.co.uk" -> "bbc"
  const sld = parts.length > 2 && parts[parts.length - 2].length <= 3 ? parts[parts.length - 3] : parts[parts.length - 2];
  return sld.charAt(0).toUpperCase() + sld.slice(1);
}

function isRestricted(url = '') {
  return /^(chrome|edge|about|chrome-extension|devtools|view-source):/.test(url) ||
    /^https:\/\/chrome(web)?\.google\.com\/webstore/.test(url) ||
    /^https:\/\/chromewebstore\.google\.com/.test(url);
}

async function inPage(func, args = []) {
  const tab = await activeTab();
  if (isRestricted(tab.url)) {
    throw new Error("Chrome doesn't let extensions touch this page (browser pages and the Web Store). Try a regular website.");
  }
  const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args });
  return { tab, result: res?.result };
}

function resolveOpenTarget(raw) {
  let s = raw.trim().replace(/^(the )?(website |site |page )?/, '').replace(/\s+dot\s+/g, '.').replace(/\s+slash\s+/g, '/');
  if (KNOWN[s]) return KNOWN[s];
  if (/^https?:\/\//.test(s)) return s;
  const compact = s.replace(/\s+/g, '');
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(compact)) return `https://${compact}`;
  if (/^[\w-]+$/.test(s)) return `https://www.${s}.com`;
  return null; // multi-word phrase -> caller falls back to a search
}

let lastSummary = null; // { url, title, bullets, ... }

function speak(text) {
  chrome.tts.stop();
  chrome.tts.speak(text, { rate: 1.05, enqueue: false });
}

const ACTIONS = {
  help: async () => ({ message: 'Here are some things you can say.', openHelp: true }),

  stopSpeaking: async () => { chrome.tts.stop(); return { message: 'Stopped.' }; },

  async summarize() {
    const { tab, result } = await inPage(extractPageText);
    if (!result?.text || result.text.trim().length < 80) {
      throw new Error("I couldn't find enough readable text on this page to summarize.");
    }
    const s = summarize(result.text);
    lastSummary = { ...s, title: result.title || tab.title, url: tab.url, fromSelection: result.fromSelection };
    try { await chrome.storage.session.set({ lastSummary }); } catch { /* optional */ }
    return { message: result.fromSelection ? 'Summary of your selection' : 'Page summary', summary: lastSummary };
  },

  async readAloud() {
    const tab = await activeTab();
    await getLastSummary();
    let result = null;
    if (!lastSummary || lastSummary.url !== tab.url) result = await ACTIONS.summarize();
    speak(`${lastSummary.title}. ${lastSummary.bullets.join(' ')}`);
    return { message: 'Reading the summary aloud. Say "stop" to end.', summary: result?.summary, silent: true };
  },

  async collapse() {
    const win = await chrome.windows.getCurrent();
    const tabs = await windowTabs();
    const loose = tabs.filter((t) => !t.pinned && t.groupId === NONE);

    const byDomain = new Map();
    for (const t of loose) {
      const key = siteKey(t.pendingUrl || t.url);
      if (!byDomain.has(key)) byDomain.set(key, []);
      byDomain.get(key).push(t.id);
    }

    const existing = await chrome.tabGroups.query({ windowId: win.id });
    let colorIdx = existing.length;
    let grouped = 0, made = 0;
    for (const [domain, ids] of byDomain) {
      if (ids.length < 2) continue;
      const groupId = await chrome.tabs.group({ tabIds: ids, createProperties: { windowId: win.id } });
      await chrome.tabGroups.update(groupId, { title: siteLabel(domain), color: COLORS[colorIdx++ % COLORS.length] });
      grouped += ids.length;
      made++;
    }

    const active = await activeTab();
    const groups = await chrome.tabGroups.query({ windowId: win.id });
    let collapsed = 0;
    for (const g of groups) {
      if (g.id === active.groupId) continue; // Chrome won't fold the group you're looking at
      if (!g.collapsed) { await chrome.tabGroups.update(g.id, { collapsed: true }); collapsed++; }
    }

    if (!groups.length) return { message: 'Every site has only one tab open, so there was nothing to group.' };
    const parts = [];
    if (made) parts.push(`Grouped ${grouped} tabs into ${made} group${made > 1 ? 's' : ''}`);
    parts.push(`collapsed ${collapsed} group${collapsed === 1 ? '' : 's'}`);
    const msg = parts.join(' and ');
    return { message: msg.charAt(0).toUpperCase() + msg.slice(1) + '.' };
  },

  async expand() {
    const win = await chrome.windows.getCurrent();
    const groups = await chrome.tabGroups.query({ windowId: win.id });
    await Promise.all(groups.map((g) => chrome.tabGroups.update(g.id, { collapsed: false })));
    return { message: groups.length ? `Expanded ${groups.length} group${groups.length > 1 ? 's' : ''}.` : 'There are no tab groups to expand.' };
  },

  async ungroup() {
    const ids = (await windowTabs()).filter((t) => t.groupId !== NONE).map((t) => t.id);
    if (!ids.length) return { message: 'No tabs are grouped.' };
    await chrome.tabs.ungroup(ids);
    return { message: `Ungrouped ${ids.length} tabs.` };
  },

  async closeDuplicates() {
    const tabs = await windowTabs();
    const active = tabs.find((t) => t.active);
    const seen = new Map();
    const remove = [];
    for (const t of tabs) {
      const key = (t.url || '').replace(/#.*$/, '');
      if (!seen.has(key)) { seen.set(key, t); continue; }
      // keep the active tab if it's one of the duplicates
      if (t.id === active?.id) { remove.push(seen.get(key).id); seen.set(key, t); } else remove.push(t.id);
    }
    if (remove.length) await chrome.tabs.remove(remove);
    return { message: remove.length ? `Closed ${remove.length} duplicate tab${remove.length > 1 ? 's' : ''}.` : 'No duplicate tabs found.' };
  },

  async closeOthers() {
    const ids = (await windowTabs()).filter((t) => !t.active && !t.pinned).map((t) => t.id);
    if (ids.length) await chrome.tabs.remove(ids);
    return { message: `Closed ${ids.length} other tab${ids.length === 1 ? '' : 's'} (pinned tabs kept).` };
  },

  async closeTab() { await chrome.tabs.remove((await activeTab()).id); return { message: 'Closed the tab.' }; },
  async newTab() { await chrome.tabs.create({}); return { message: 'Opened a new tab.' }; },
  async newWindow() { await chrome.windows.create({}); return { message: 'Opened a new window.' }; },
  async reopen() {
    const s = await chrome.sessions.restore();
    return { message: s ? 'Reopened the last closed tab.' : 'Nothing to reopen.' };
  },

  async nextTab() { return moveTab(1); },
  async prevTab() { return moveTab(-1); },
  async lastTab() {
    const tabs = await windowTabs();
    await chrome.tabs.update(tabs[tabs.length - 1].id, { active: true });
    return { message: 'Switched to the last tab.' };
  },
  async tabN(n) {
    const tabs = await windowTabs();
    if (!n || n > tabs.length) return { message: `There are only ${tabs.length} tabs in this window.` };
    await chrome.tabs.update(tabs[n - 1].id, { active: true });
    return { message: `Switched to tab ${n}.` };
  },
  async switchTo(name) {
    const q = name.replace(/\s+dot\s+/g, '.');
    const tabs = await chrome.tabs.query({});
    const hit = tabs.find((t) => (t.title || '').toLowerCase().includes(q)) ||
      tabs.find((t) => (t.url || '').toLowerCase().includes(q.replace(/\s+/g, '')));
    if (hit) {
      await chrome.tabs.update(hit.id, { active: true });
      await chrome.windows.update(hit.windowId, { focused: true });
      return { message: `Switched to "${hit.title}".` };
    }
    return ACTIONS.open(name);
  },

  async pin() { await chrome.tabs.update((await activeTab()).id, { pinned: true }); return { message: 'Pinned the tab.' }; },
  async unpin() { await chrome.tabs.update((await activeTab()).id, { pinned: false }); return { message: 'Unpinned the tab.' }; },
  async mute() { await chrome.tabs.update((await activeTab()).id, { muted: true }); return { message: 'Muted the tab.' }; },
  async unmute() { await chrome.tabs.update((await activeTab()).id, { muted: false }); return { message: 'Unmuted the tab.' }; },
  async duplicate() { await chrome.tabs.duplicate((await activeTab()).id); return { message: 'Duplicated the tab.' }; },

  async back() { await chrome.tabs.goBack((await activeTab()).id).catch(() => {}); return { message: 'Went back.' }; },
  async forward() { await chrome.tabs.goForward((await activeTab()).id).catch(() => {}); return { message: 'Went forward.' }; },
  async reload() { await chrome.tabs.reload((await activeTab()).id); return { message: 'Reloaded.' }; },

  async scroll(dir) {
    await inPage((d) => {
      const el = document.scrollingElement || document.documentElement;
      const step = window.innerHeight * 0.8;
      const opts = { behavior: 'smooth' };
      if (d === 'top') window.scrollTo({ top: 0, ...opts });
      else if (d === 'bottom') window.scrollTo({ top: el.scrollHeight, ...opts });
      else window.scrollBy({ top: d === 'up' ? -step : step, ...opts });
    }, [dir]);
    return { message: dir === 'top' || dir === 'bottom' ? `Scrolled to the ${dir}.` : `Scrolled ${dir}.` };
  },

  async zoom(dir) {
    const tab = await activeTab();
    if (dir === 'reset') { await chrome.tabs.setZoom(tab.id, 0); return { message: 'Zoom reset.' }; }
    const cur = await chrome.tabs.getZoom(tab.id);
    const next = Math.min(5, Math.max(0.25, Math.round((cur + (dir === 'in' ? 0.1 : -0.1)) * 100) / 100));
    await chrome.tabs.setZoom(tab.id, next);
    return { message: `Zoom ${Math.round(next * 100)}%.` };
  },

  async search(q) {
    await chrome.search.query({ text: q, disposition: 'NEW_TAB' });
    return { message: `Searching the web for "${q}".` };
  },

  async siteSearch({ site, q }) {
    await chrome.tabs.create({ url: SITES[site](q) });
    return { message: `Searching ${site} for "${q}".` };
  },

  async open(target) {
    const url = resolveOpenTarget(target);
    if (!url) return ACTIONS.search(target);
    await chrome.tabs.create({ url });
    return { message: `Opening ${url.replace(/^https?:\/\/(www\.)?/, '')}.` };
  },
};

async function moveTab(delta) {
  const tabs = await windowTabs();
  const idx = tabs.findIndex((t) => t.active);
  const next = tabs[(idx + delta + tabs.length) % tabs.length];
  await chrome.tabs.update(next.id, { active: true });
  return { message: `Switched to "${next.title}".` };
}

export async function runCommand(cmd) {
  return runAction(cmd.id, cmd.arg);
}

// Used by brain.js to run the tools the LLM picked.
export async function runAction(id, arg) {
  const fn = ACTIONS[id];
  if (!fn) throw new Error(`Unknown command: ${id}`);
  return fn(arg);
}

export async function setLastSummary(summary) {
  lastSummary = summary;
  try { await chrome.storage.session.set({ lastSummary }); } catch { /* optional */ }
}

export async function getLastSummary() {
  if (!lastSummary) {
    try { ({ lastSummary } = await chrome.storage.session.get('lastSummary')); } catch { /* ignore */ }
  }
  return lastSummary || null;
}

export { speak, inPage, NONE as NO_GROUP };
