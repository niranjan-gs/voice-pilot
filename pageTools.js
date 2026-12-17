// These functions run inside the web page (injected with chrome.scripting.executeScript),
// so each one must be self-contained: no imports, no outside variables.

// List the visible things the user could mean: clickable controls for "click", plus headings and sections for "scroll".
// Each element gets a data-voice-pilot-id so actOnElement can find it again.
export function collectElements(action) {
  const MAX = 400;
  const ATTR = 'data-voice-pilot-id';
  document.querySelectorAll(`[${ATTR}]`).forEach((el) => el.removeAttribute(ATTR));

  const clickable = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, label[for], ' +
    '[role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="radio"], ' +
    '[role="switch"], [role="option"], [onclick], [contenteditable="true"]';
  const landmarks = 'h1, h2, h3, h4, h5, h6, [role="heading"], section[aria-label], section[id], article, ' +
    'nav[aria-label], [id*="comment" i], [class*="comments" i], footer';
  const selector = action === 'scroll' ? `${landmarks}, ${clickable}` : clickable;

  const vh = window.innerHeight;
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const labelOf = (el) => {
    const byId = el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    return clean(
      el.getAttribute('aria-label') ||
      (el.getAttribute('aria-labelledby') && document.getElementById(el.getAttribute('aria-labelledby'))?.innerText) ||
      (el.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes(el.type) ? el.value : '') ||
      el.innerText ||
      byId?.innerText ||
      el.getAttribute('placeholder') ||
      el.getAttribute('title') ||
      el.getAttribute('name') ||
      el.querySelector('img[alt]')?.alt ||
      el.querySelector('svg title')?.textContent ||
      '',
    ).slice(0, 90);
  };

  const found = [];
  for (const el of document.querySelectorAll(selector)) {
    if (el.closest('[aria-hidden="true"]') || el.disabled) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
    const label = labelOf(el);
    if (!label && !['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) continue;
    const href = el.tagName === 'A' ? (el.getAttribute('href') || '').slice(0, 80) : '';
    found.push({
      el,
      tag: el.tagName.toLowerCase() + (el.type && el.tagName === 'INPUT' ? `:${el.type}` : ''),
      role: el.getAttribute('role') || '',
      label,
      href,
      in_view: rect.bottom > 0 && rect.top < vh,
    });
  }

  // Too many? Keep everything on screen first, then the rest in page order.
  let keep = found;
  if (found.length > MAX) {
    const onScreen = found.filter((f) => f.in_view);
    const rest = found.filter((f) => !f.in_view).slice(0, Math.max(0, MAX - onScreen.length));
    const chosen = new Set([...onScreen.slice(0, MAX), ...rest]);
    keep = found.filter((f) => chosen.has(f));
  }
  return keep.map((f, i) => {
    f.el.setAttribute(ATTR, String(i + 1));
    return { id: i + 1, tag: f.tag, role: f.role, label: f.label, href: f.href, in_view: f.in_view };
  });
}

// Scroll to the element and, for "click", click it. Briefly outlines it so the user sees what was chosen.
export function actOnElement(id, action) {
  const el = document.querySelector(`[data-voice-pilot-id="${id}"]`);
  if (!el) return { ok: false };
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const prev = el.style.outline;
  el.style.outline = '3px solid #6d4aff';
  setTimeout(() => { el.style.outline = prev; }, 1500);
  if (action === 'click') {
    if (typeof el.focus === 'function') el.focus({ preventScroll: true });
    el.click();
  }
  return { ok: true };
}
