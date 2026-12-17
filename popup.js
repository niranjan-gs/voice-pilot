import { parseCommand, runCommand, COMMAND_HELP, speak } from './commands.js';
import { runWithLLM, checkServer, confirmPending, ServerUnavailable } from './brain.js';

const $ = (id) => document.getElementById(id);
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

const settings = {
  autoListen: true,
  speakReplies: true,
  converse: true, // listen again after each voice command
  useLLM: true,
  serverUrl: 'http://127.0.0.1:8765',
  lang: '',
};
let recognition = null;
let listening = false;
let busy = false;
let currentSummary = null;
const history = []; // recent turns, sent to the LLM so follow-ups ("close that one") make sense
const MAX_HISTORY = 6;
let pending = null; // a risky click waiting for the user's yes: { tabId, elementId, label, at }
const YES = /^(yes|yeah|yep|yup|sure|ok(ay)?|do it|go ahead|confirm|please do|click it)\b/i;
const NO = /^(no|nope|cancel|don'?t|stop|never ?mind|wait)\b/i;

/* ---------------- UI helpers ---------------- */
function setState(state, text) {
  const mic = $('mic');
  mic.classList.toggle('listening', state === 'listening');
  mic.classList.toggle('working', state === 'working');
  mic.setAttribute('aria-label', state === 'listening' ? 'Stop listening' : 'Start listening');
  if (text !== undefined) $('status').textContent = text;
}

function showTranscript(text, interim = false) {
  const el = $('transcript');
  el.textContent = text ? `“${text}”` : '';
  el.classList.toggle('final', !interim);
}

function respond(text, { error = false, actions = [] } = {}) {
  $('response').hidden = false;
  $('response').classList.toggle('error', error);
  $('responseText').textContent = text;
  const box = $('responseActions');
  box.replaceChildren();
  for (const { label, onClick } of actions) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', onClick);
    box.append(b);
  }
}

function renderSummary(s) {
  currentSummary = s;
  $('summary').hidden = false;
  $('sumTitle').textContent = s.title || 'Untitled page';
  $('sumMeta').textContent = `${s.fromSelection ? 'Selected text · ' : ''}${s.words.toLocaleString()} words · ~${s.minutes} min read`;
  $('sumKeywords').replaceChildren(...s.keywords.map((k) => Object.assign(document.createElement('span'), { textContent: k })));
  $('sumBullets').replaceChildren(...s.bullets.map((b) => Object.assign(document.createElement('li'), { textContent: b })));
}

const openMicSetup = () => chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') });

/* ---------------- Command execution ---------------- */
function remember(user, reply, results = []) {
  history.push({ user, reply, results });
  if (history.length > MAX_HISTORY) history.shift();
}

// LLM path: Claude picks the tools (structured output), we run them. Returns whether to keep listening.
async function executeWithLLM(text) {
  setState('working', 'Thinking…');
  const r = await runWithLLM(text, history, settings.serverUrl);
  remember(text, r.reply, r.results);
  if (r.openHelp) $('help').open = true;
  if (r.summary) renderSummary(r.summary);
  if (r.confirm) {
    pending = { ...r.confirm, at: Date.now() };
    respond(r.reply, {
      actions: [
        { label: `Click “${r.confirm.label}”`, onClick: () => execute('yes') },
        { label: 'Cancel', onClick: () => execute('no') },
      ],
    });
  } else {
    respond(r.reply, { error: r.errors.length > 0 });
  }
  if (settings.speakReplies && !r.silent && r.reply) speak(r.reply);
  setAiStatus(true);
  return !r.end;
}

// Keyword path: the original regex parser, used when the AI is off or its server is down.
async function executeWithRules(text, note = '') {
  const cmd = parseCommand(text);
  if (!cmd) {
    respond(`${note}I didn't recognize “${text}”.`, {
      error: true,
      actions: [
        { label: `Search the web for it`, onClick: () => execute(`search ${text}`) },
        { label: 'Show commands', onClick: () => { $('help').open = true; } },
      ],
    });
    return true;
  }
  const res = await runCommand(cmd);
  if (res.openHelp) $('help').open = true;
  if (res.summary) renderSummary(res.summary);
  respond(note + res.message);
  if (settings.speakReplies && !res.silent && cmd.id !== 'stopSpeaking') {
    speak(res.summary ? `${res.message}. ${res.summary.bullets.join(' ')}` : res.message);
  }
  return true;
}

async function execute(rawText, { fromVoice = false } = {}) {
  const text = rawText.trim();
  if (!text || busy) return;
  busy = true;
  showTranscript(text);
  setState('working', 'Working…');

  let keepListening = false;
  try {
    // A risky click is waiting for an answer: "yes" clicks it, "no" cancels, anything else cancels and runs normally.
    const waiting = pending && Date.now() - pending.at < 60000 ? pending : null;
    pending = null;
    if (waiting && (YES.test(text) || NO.test(text))) {
      const reply = YES.test(text) ? (await confirmPending(waiting)).message : "Okay, I won't click it.";
      remember(text, reply);
      respond(reply);
      if (settings.speakReplies) speak(reply);
      keepListening = true;
    } else if (settings.useLLM) {
      try {
        keepListening = await executeWithLLM(text);
      } catch (err) {
        if (!(err instanceof ServerUnavailable)) throw err;
        setAiStatus(false);
        keepListening = await executeWithRules(text, `${err.message} Using basic commands. `);
      }
    } else {
      keepListening = await executeWithRules(text);
    }
    setState('idle', 'Done — tap the mic for another command');
  } catch (err) {
    const msg = err.message || String(err);
    respond(msg, { error: true });
    if (settings.speakReplies) speak(msg);
    setState('idle', 'Tap the mic to try again');
    keepListening = true;
  } finally {
    busy = false;
  }
  if (fromVoice && settings.converse && keepListening) listenWhenQuiet();
  else if (fromVoice && !keepListening) setState('idle', 'Stopped listening — tap the mic to start again');
}

// Wait until the spoken reply finishes (so the mic doesn't hear it), then listen for the next command.
async function listenWhenQuiet() {
  setState('idle', 'Replying…');
  while (await chrome.tts.isSpeaking()) {
    await new Promise((r) => setTimeout(r, 250));
    if (listening || busy) return; // the user took over
  }
  await new Promise((r) => setTimeout(r, 300));
  if (!listening && !busy) toggleListening();
}

/* ---------------- Speech recognition ---------------- */
async function micPermission() {
  try {
    return (await navigator.permissions.query({ name: 'microphone' })).state;
  } catch {
    return 'unknown';
  }
}

async function toggleListening() {
  if (!SR) {
    respond("Speech recognition isn't available in this browser. You can still type commands below.", { error: true });
    return;
  }
  if (listening) { recognition?.stop(); return; }
  if (busy) return;

  const perm = await micPermission();
  if (perm === 'prompt' || perm === 'denied') {
    setState('idle', 'Microphone access needed');
    respond(
      perm === 'denied'
        ? 'Microphone access is blocked for Voice Pilot. Open the setup page to allow it.'
        : 'Voice Pilot needs one-time microphone access. Open the setup page to grant it.',
      { error: true, actions: [{ label: 'Grant microphone access', onClick: openMicSetup }] },
    );
    return;
  }

  chrome.tts.stop();
  recognition = new SR();
  recognition.lang = settings.lang || navigator.language || 'en-US';
  recognition.interimResults = true;
  recognition.continuous = false;
  recognition.maxAlternatives = 1;

  let finalText = '';
  let failed = false;

  recognition.onstart = () => {
    listening = true;
    setState('listening', 'Listening…');
    showTranscript('');
  };
  recognition.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript;
      else interim += r[0].transcript;
    }
    showTranscript((finalText + ' ' + interim).trim(), !!interim);
  };
  recognition.onerror = (e) => {
    failed = true;
    const messages = {
      'not-allowed': ['Microphone access is blocked for Voice Pilot.', true],
      'service-not-allowed': ['Microphone access is blocked for Voice Pilot.', true],
      'no-speech': ["I didn't hear anything. Tap the mic and try again.", false],
      'audio-capture': ['No microphone was found.', false],
      network: ["Speech recognition needs an internet connection (Chrome sends audio to Google's speech service).", false],
      aborted: ['Stopped listening.', false],
    };
    const [msg, needsSetup] = messages[e.error] || [`Speech error: ${e.error}`, false];
    respond(msg, {
      error: e.error !== 'aborted',
      actions: needsSetup ? [{ label: 'Grant microphone access', onClick: openMicSetup }] : [],
    });
  };
  recognition.onend = () => {
    listening = false;
    if (finalText.trim()) execute(finalText, { fromVoice: true });
    else setState('idle', failed ? 'Tap the mic to try again' : "Didn't catch that — tap the mic to try again");
  };

  try {
    recognition.start();
  } catch (err) {
    respond(`Couldn't start listening: ${err.message}`, { error: true });
  }
}

/* ---------------- Wiring ---------------- */
function buildHelp() {
  const frag = document.createDocumentFragment();
  for (const [heading, items] of COMMAND_HELP) {
    const h = document.createElement('h3');
    h.textContent = heading;
    const ul = document.createElement('ul');
    for (const item of items) {
      const li = document.createElement('li');
      li.textContent = item;
      const example = item.match(/"([^"]+)"/)?.[1];
      if (example) {
        li.title = `Click to run: ${example}`;
        li.addEventListener('click', () => execute(example.replace(/\s*\(.*\)$/, '').split(/\s*[·/]\s*/)[0]));
      }
      ul.append(li);
    }
    frag.append(h, ul);
  }
  $('helpList').replaceChildren(frag);
}

async function loadSettings() {
  try {
    Object.assign(settings, await chrome.storage.sync.get(settings));
  } catch { /* defaults */ }
  $('optAuto').checked = settings.autoListen;
  $('optSpeak').checked = settings.speakReplies;
  $('optConverse').checked = settings.converse;
  $('optLLM').checked = settings.useLLM;
  $('optServer').value = settings.serverUrl;
  $('optLang').value = settings.lang;
}

function setAiStatus(online) {
  const el = $('aiStatus');
  if (!settings.useLLM) { el.textContent = 'Basic'; el.className = 'ai-status off'; el.title = 'AI is turned off in Settings'; return; }
  el.textContent = online ? 'AI' : 'AI offline';
  el.className = `ai-status ${online ? 'on' : 'off'}`;
  el.title = online ? `Claude picks the action (${settings.serverUrl})` : `Start the Python server at ${settings.serverUrl}. Using keyword commands meanwhile.`;
}

async function refreshAiStatus() {
  if (!settings.useLLM) return setAiStatus(false);
  setAiStatus(!!(await checkServer(settings.serverUrl)));
}

function saveSetting(key, value) {
  settings[key] = value;
  chrome.storage.sync.set({ [key]: value });
}

$('mic').addEventListener('click', toggleListening);
$('typeForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('typeInput').value;
  $('typeInput').value = '';
  execute(v);
});
$('optAuto').addEventListener('change', (e) => saveSetting('autoListen', e.target.checked));
$('optSpeak').addEventListener('change', (e) => saveSetting('speakReplies', e.target.checked));
$('optLang').addEventListener('change', (e) => saveSetting('lang', e.target.value));
$('optConverse').addEventListener('change', (e) => saveSetting('converse', e.target.checked));
$('optLLM').addEventListener('change', (e) => { saveSetting('useLLM', e.target.checked); refreshAiStatus(); });
$('optServer').addEventListener('change', (e) => {
  saveSetting('serverUrl', e.target.value.trim() || 'http://127.0.0.1:8765');
  refreshAiStatus();
});
$('micSetup').addEventListener('click', openMicSetup);
$('sumRead').addEventListener('click', () => {
  if (currentSummary) speak(`${currentSummary.title}. ${currentSummary.bullets.join(' ')}`);
});
$('sumCopy').addEventListener('click', async () => {
  if (!currentSummary) return;
  const text = `${currentSummary.title}\n${currentSummary.url || ''}\n\n${currentSummary.bullets.map((b) => `• ${b}`).join('\n')}`;
  await navigator.clipboard.writeText(text);
  $('sumCopy').textContent = 'Copied!';
  setTimeout(() => { $('sumCopy').textContent = 'Copy'; }, 1500);
});

document.addEventListener('keydown', (e) => {
  const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName);
  if (e.code === 'Space' && !typing) { e.preventDefault(); toggleListening(); }
  if (e.key === 'Escape' && listening) { e.preventDefault(); recognition?.abort(); }
});

buildHelp();
loadSettings().then(() => {
  refreshAiStatus();
  if (settings.autoListen) toggleListening();
});
