// Talks to the local Python server (server/app.py), which asks Claude which tools to run.
// Claude's choice arrives as structured output (a Plan); this file runs each tool with Chrome's APIs.
import { runAction, inPage, setLastSummary, getLastSummary, NO_GROUP } from './commands.js';
import { extractPageText } from './summarizer.js';
import { collectElements, actOnElement } from './pageTools.js';

export class ServerUnavailable extends Error {}

async function post(serverUrl, path, body, timeoutMs) {
  let res;
  try {
    res = await fetch(`${serverUrl.replace(/\/+$/, '')}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    // Network failure or timeout: the server isn't running or didn't answer in time.
    throw new ServerUnavailable(err.name === 'TimeoutError' ? 'The AI server took too long to answer.' : 'The AI server is not running.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `AI server error (${res.status}).`);
  return data;
}

export async function checkServer(serverUrl) {
  try {
    const res = await fetch(`${serverUrl.replace(/\/+$/, '')}/health`, { signal: AbortSignal.timeout(2000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

async function browserState() {
  const [tabs, win] = await Promise.all([chrome.tabs.query({ currentWindow: true }), chrome.windows.getCurrent()]);
  const groups = await chrome.tabGroups.query({ windowId: win.id });
  const summary = await getLastSummary();
  return {
    tabs: tabs.map((t, i) => ({
      index: i + 1,
      title: t.title || '',
      url: t.pendingUrl || t.url || '',
      active: t.active,
      pinned: t.pinned,
      grouped: t.groupId !== NO_GROUP,
    })),
    group_count: groups.length,
    has_summary: !!summary,
    summary_title: summary?.title || null,
  };
}

/* ---------------- Page tools (page text goes to the server, then to Claude) ---------------- */
async function readPage(serverUrl, mode, question) {
  const { tab, result } = await inPage(extractPageText);
  if (!result?.text || result.text.trim().length < 80) {
    throw new Error("I couldn't find enough readable text on this page.");
  }
  const data = await post(serverUrl, '/page', {
    mode,
    question: question || null,
    title: result.title || tab.title || '',
    url: tab.url || '',
    text: result.text,
    from_selection: !!result.fromSelection,
  }, 120000);
  return { tab, page: result, data };
}

async function summarizePage(serverUrl) {
  try {
    const { tab, page, data } = await readPage(serverUrl, 'summarize');
    const words = page.text.trim().split(/\s+/).length;
    const summary = {
      title: page.title || tab.title,
      url: tab.url,
      fromSelection: page.fromSelection,
      bullets: data.bullets,
      keywords: data.keywords,
      words,
      minutes: Math.max(1, Math.round(words / 230)),
    };
    await setLastSummary(summary);
    return { message: data.answer || 'Page summary', summary, speech: data.answer };
  } catch (err) {
    if (!(err instanceof ServerUnavailable)) throw err;
    return runAction('summarize'); // offline: fall back to the in-browser summarizer
  }
}

/* ---------------- Click / scroll to an element: list the page's elements, Claude picks one ---------------- */
async function act(tabId, elementId, action, label) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: actOnElement, args: [elementId, action] });
  if (!res?.result?.ok) throw new Error('That part of the page changed before I could reach it. Please ask again.');
  return { message: action === 'click' ? `Clicked “${label}”.` : `Scrolled to “${label}”.` };
}

// Runs a click the user confirmed ("yes") after a risky-click question.
export async function confirmPending(pending) {
  return act(pending.tabId, pending.elementId, 'click', pending.label);
}

async function locateAndAct(serverUrl, action, target) {
  const { tab, result: elements } = await inPage(collectElements, [action]);
  if (!elements?.length) throw new Error(action === 'click' ? "I couldn't find anything clickable on this page." : "I couldn't find any sections on this page.");
  const choice = await post(serverUrl, '/locate', { action, target, title: tab.title || '', url: tab.url || '', elements }, 45000);
  const el = elements.find((e) => e.id === choice.element_id);
  if (!el) return { message: choice.reply, speech: choice.reply };
  const label = el.label || el.tag;
  if (action === 'click' && choice.risky) {
    // Don't click yet: ask, and let the user's next "yes" do it.
    return { message: choice.reply, speech: choice.reply, confirm: { tabId: tab.id, elementId: el.id, label } };
  }
  return act(tab.id, el.id, action, label);
}

/* ---------------- Tool name (from the Plan) -> extension action ---------------- */
const lower = (s) => (s || '').toLowerCase().trim();

const TOOLS = {
  summarize_page: (a, url) => summarizePage(url),
  ask_page: async (a, url) => {
    const { data } = await readPage(url, 'ask', a.question);
    return { message: data.answer, speech: data.answer };
  },
  read_aloud: () => runAction('readAloud'),
  stop_speaking: () => runAction('stopSpeaking'),
  collapse_tabs: () => runAction('collapse'),
  expand_tabs: () => runAction('expand'),
  ungroup_tabs: () => runAction('ungroup'),
  close_duplicate_tabs: () => runAction('closeDuplicates'),
  close_other_tabs: () => runAction('closeOthers'),
  close_tab: () => runAction('closeTab'),
  new_tab: () => runAction('newTab'),
  new_window: () => runAction('newWindow'),
  reopen_closed_tab: () => runAction('reopen'),
  next_tab: () => runAction('nextTab'),
  previous_tab: () => runAction('prevTab'),
  last_tab: () => runAction('lastTab'),
  go_to_tab_number: (a) => runAction('tabN', a.number),
  switch_to_tab: (a) => runAction('switchTo', lower(a.target)),
  pin_tab: () => runAction('pin'),
  unpin_tab: () => runAction('unpin'),
  mute_tab: () => runAction('mute'),
  unmute_tab: () => runAction('unmute'),
  duplicate_tab: () => runAction('duplicate'),
  go_back: () => runAction('back'),
  go_forward: () => runAction('forward'),
  reload: () => runAction('reload'),
  scroll: (a) => runAction('scroll', a.direction),
  scroll_to: (a, url) => locateAndAct(url, 'scroll', a.target),
  click_element: (a, url) => locateAndAct(url, 'click', a.target),
  zoom: (a) => runAction('zoom', a.direction),
  web_search: (a) => runAction('search', a.query),
  site_search: (a) => runAction('siteSearch', { site: a.site, q: a.query }),
  open_site: (a) => runAction('open', lower(a.target)),
  show_help: () => runAction('help'),
  end_conversation: async () => ({ message: 'Okay, I stopped listening.', end: true }),
};

/**
 * Send one transcript to Claude, run the tools it chose, and report what happened.
 * Throws ServerUnavailable when the Python server can't be reached (the caller then uses the basic keyword parser).
 */
export async function runWithLLM(transcript, history, serverUrl) {
  const plan = await post(serverUrl, '/plan', { transcript, state: await browserState(), history }, 45000);

  const out = { plan, results: [], summary: null, openHelp: false, silent: false, end: !plan.listen_again, errors: [], confirm: null };
  const speeches = [];
  for (const call of plan.tool_calls) {
    const run = TOOLS[call.tool];
    if (!run) { out.errors.push(`Unknown tool ${call.tool}`); continue; }
    try {
      const res = await run(call.args, serverUrl);
      out.results.push(`${call.tool}: ${res.message}`);
      if (res.summary) out.summary = res.summary;
      if (res.openHelp) out.openHelp = true;
      if (res.silent) out.silent = true; // the tool is already speaking (read aloud)
      if (res.end) out.end = true;
      if (res.speech) speeches.push(res.speech);
      if (res.confirm) { out.confirm = res.confirm; out.end = false; break; } // wait for the user's yes/no
    } catch (err) {
      const msg = err.message || String(err);
      out.errors.push(msg);
      out.results.push(`${call.tool} failed: ${msg}`);
      break; // later steps usually depend on this one
    }
  }

  // What to say: an error beats the plan's reply; an answer read from the page beats a generic "checking the page".
  out.reply = out.errors[0] || (speeches.length ? speeches.join(' ') : plan.reply);
  return out;
}
