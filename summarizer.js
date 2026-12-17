// Local, extractive summarizer: no API key, nothing leaves the browser.
// It scores sentences by how many of the page's most frequent meaningful words they contain,
// gives a small bonus to sentences near the start, and skips near-duplicates.

const STOP = new Set(`a about above after again against all almost also am an and any are aren't as at be because been before
being below between both but by can can't cannot could couldn't did didn't do does doesn't doing don't down during each either
even ever every few for from further get gets got had hadn't has hasn't have haven't having he he'd he'll he's her here here's
hers herself him himself his how how's however i i'd i'll i'm i've if in into is isn't it it's its itself just let's like made
make many may me might more most much must mustn't my myself new no nor not now of off often on once one only or other others
ought our ours ourselves out over own per really said same say says see shan't she she'd she'll she's should shouldn't since so
some still such than that that's the their theirs them themselves then there there's these they they'd they'll they're they've
this those though through thus to too two under until up upon us use used using very via was wasn't way we we'd we'll we're
we've well were weren't what what's when when's where where's whether which while who who's whom whose why why's will with
within without won't would wouldn't yet you you'd you'll you're you've your yours yourself yourselves`.split(/\s+/));

const tokenize = (s) =>
  (s.toLowerCase().match(/\p{L}[\p{L}\p{N}']*/gu) || [])
    .map((w) => w.replace(/'s$/, ''))
    .filter((w) => w.length > 2 && !STOP.has(w));

function jaccard(a, b) {
  const A = new Set(a), B = new Set(b);
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter || 1);
}

export function summarize(text, { count } = {}) {
  const clean = text.replace(/\s+/g, ' ').trim();
  const words = clean ? clean.split(' ').length : 0;
  const minutes = Math.max(1, Math.round(words / 230));

  const raw = clean.match(/[^.!?。！？]+(?:[.!?。！？]+["'”’)\]]*|$)/g) || [];
  const sentences = raw
    .map((s) => s.trim())
    .filter((s) => {
      const wc = s.split(/\s+/).length;
      return wc >= 6 && wc <= 60;
    });

  if (!sentences.length) {
    return { bullets: clean ? [clean.slice(0, 300) + (clean.length > 300 ? '…' : '')] : [], keywords: [], words, minutes };
  }

  const tokens = sentences.map(tokenize);
  const freq = new Map();
  tokens.flat().forEach((w) => freq.set(w, (freq.get(w) || 0) + 1));
  const maxF = Math.max(1, ...freq.values());

  const n = count || (sentences.length < 8 ? Math.min(3, sentences.length) : sentences.length < 40 ? 5 : 7);

  const scored = sentences.map((s, i) => {
    const toks = tokens[i];
    let score = 0;
    if (toks.length) {
      const sum = toks.reduce((acc, w) => acc + freq.get(w) / maxF, 0);
      score = sum / Math.pow(toks.length, 0.6);
    }
    if (i < 3) score *= 1.25;
    else if (i < sentences.length * 0.2) score *= 1.1;
    return { s, i, toks, score };
  });

  const chosen = [];
  for (const c of [...scored].sort((a, b) => b.score - a.score)) {
    if (chosen.length >= n) break;
    if (chosen.some((x) => jaccard(x.toks, c.toks) > 0.5)) continue;
    chosen.push(c);
  }

  const keywords = [...freq.entries()]
    .filter(([, f]) => f >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([w]) => w.charAt(0).toUpperCase() + w.slice(1));

  return {
    bullets: chosen.sort((a, b) => a.i - b.i).map((c) => c.s),
    keywords,
    words,
    minutes,
  };
}

// Runs inside the web page (injected with chrome.scripting), so it must be self-contained.
export function extractPageText() {
  const selection = window.getSelection()?.toString().trim();
  if (selection && selection.length > 200) {
    return { title: document.title, url: location.href, text: selection, fromSelection: true };
  }

  const root =
    document.querySelector('article') ||
    document.querySelector('[role="main"]') ||
    document.querySelector('main') ||
    document.body;

  const skip = 'nav, footer, aside, header, form, menu, [role="navigation"], [role="banner"], [role="contentinfo"], [aria-hidden="true"]';
  const parts = [];
  root.querySelectorAll('p, li, blockquote, dd').forEach((el) => {
    if (el.closest(skip)) return;
    if (el.tagName === 'LI' && el.querySelector('p, li')) return; // avoid double-counting nested content
    const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
    const min = el.tagName === 'LI' ? 60 : 40;
    if (t.length < min) return;
    parts.push(/[.!?。！？"”]$/.test(t) ? t : t + '.');
  });

  let text = parts.join(' ');
  if (text.length < 500) text = root.innerText || document.body.innerText || '';
  return { title: document.title, url: location.href, text: text.slice(0, 300000), fromSelection: false };
}
