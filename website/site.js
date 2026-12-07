const toggle = document.querySelector('.menu-toggle');
const nav = document.getElementById('navigation');
if (toggle && nav) {
  toggle.addEventListener('click', () => {
    const open = nav.getAttribute('data-open') === 'true';
    nav.setAttribute('data-open', String(!open));
    toggle.setAttribute('aria-expanded', String(!open));
  });
  nav.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => {
      nav.setAttribute('data-open', 'false');
      toggle.setAttribute('aria-expanded', 'false');
    });
  });
}

document.querySelectorAll('[data-copy-target]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const id = btn.getAttribute('data-copy-target');
    const el = id ? document.getElementById(id) : null;
    if (!el) return;
    const text = el.textContent?.trim() ?? '';
    try {
      await navigator.clipboard.writeText(text);
      const prev = btn.textContent;
      btn.textContent = 'COPIED';
      setTimeout(() => { btn.textContent = prev || 'COPY'; }, 1600);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  });
});

// Interactive technical code tabs
document.querySelectorAll('.code-showcase').forEach((box) => {
  const tabs = box.querySelectorAll('.code-tab');
  const panels = box.querySelectorAll('.code-panel');
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.getAttribute('data-tab');
      tabs.forEach((t) => t.setAttribute('aria-selected', String(t === tab)));
      panels.forEach((p) => { p.hidden = p.getAttribute('data-panel') !== target; });
    });
  });
});

// Docs mobile table-of-contents toggle
const docsNav = document.querySelector('.docs-nav');
if (docsNav && !document.querySelector('.docs-mobile-nav')) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'docs-mobile-nav';
  btn.textContent = 'On this page +';
  btn.setAttribute('aria-expanded', 'false');
  btn.addEventListener('click', () => {
    const open = docsNav.getAttribute('data-open') === 'true';
    docsNav.setAttribute('data-open', String(!open));
    btn.setAttribute('aria-expanded', String(!open));
  });
  docsNav.parentElement?.insertBefore(btn, docsNav);
}
