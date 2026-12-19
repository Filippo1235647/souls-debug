'use strict';

// Builds the full-editor "cinematic" webview shown for each debug event.
// Pure HTML + CSS (no scripts), so the webview runs with scripts disabled.

const THEMES = {
  death: { color: '#a3191c', glow: 'rgba(163, 25, 28, 0.55)' },
  victory: { color: '#e0c27a', glow: 'rgba(224, 194, 122, 0.45)' },
  start: { color: '#e9a64e', glow: 'rgba(233, 140, 52, 0.45)' },
  breakpoint: { color: '#e9c75a', glow: 'rgba(233, 199, 90, 0.40)' },
};

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// imageUri: optional pre-rendered banner (text + shadow bar on a transparent background).
// When given, it replaces the CSS band and the HTML title.
function buildOverlayHtml({ kind, text, duration, cspSource, imageUri }) {
  const theme = THEMES[kind] || THEMES.start;
  const d = Math.max(1500, Math.round(duration));
  const csp = cspSource
    ? `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${cspSource}; style-src 'unsafe-inline' ${cspSource};">`
    : '';
  const title = imageUri
    ? `<div class="title-wrap"><img class="banner" src="${escapeHtml(imageUri)}" alt="${escapeHtml(text)}"></div>`
    : `<div class="band"></div>
    <div class="title-wrap"><h1>${escapeHtml(text)}</h1></div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
${csp}
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(text)}</title>
<style>
  :root { --d: ${d}ms; --c: ${theme.color}; --g: ${theme.glow}; }
  html, body {
    margin: 0;
    height: 100%;
    overflow: hidden;
    background: var(--vscode-editor-background, #1e1e1e);
  }
  .stage {
    position: fixed;
    inset: 0;
    animation: stage-out 700ms ease-in calc(var(--d) - 700ms) forwards;
  }
  .veil {
    position: absolute;
    inset: 0;
    background: radial-gradient(ellipse at center, rgba(0,0,0,.15) 0%, rgba(0,0,0,.55) 70%, rgba(0,0,0,.8) 100%);
    opacity: 0;
    animation: fade-in 700ms ease-out forwards;
  }
  .band {
    position: absolute;
    left: 0;
    right: 0;
    top: 50%;
    height: 30vh;
    min-height: 140px;
    transform: translateY(-50%);
    background: linear-gradient(to bottom,
      rgba(0,0,0,0) 0%, rgba(0,0,0,.88) 28%, rgba(0,0,0,.88) 72%, rgba(0,0,0,0) 100%);
    opacity: 0;
    animation: fade-in 900ms ease-out 150ms forwards;
  }
  .title-wrap {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  h1 {
    margin: 0;
    padding: 0 4vw;
    font-family: "Palatino Linotype", "Book Antiqua", Palatino, "Times New Roman", Georgia, serif;
    font-weight: 400;
    font-size: clamp(40px, 9vw, 150px);
    letter-spacing: .05em;
    line-height: 1;
    white-space: nowrap;
    color: var(--c);
    text-shadow: 0 0 24px var(--g), 0 0 3px rgba(0,0,0,.9);
    opacity: 0;
    animation:
      text-in 1600ms ease-out 350ms forwards,
      zoom var(--d) linear forwards;
  }
  .banner {
    display: block;
    flex: none;
    /* Never narrower than 1200px, so the caption stays big in narrow editors; extra bar width overflows evenly. */
    width: max(100vw, 1200px);
    height: auto;
    opacity: 0;
    animation:
      text-in 1600ms ease-out 250ms forwards,
      zoom var(--d) linear forwards;
  }
  @keyframes fade-in { to { opacity: 1; } }
  @keyframes stage-out { to { opacity: 0; } }
  @keyframes text-in {
    from { opacity: 0; filter: blur(6px); }
    to { opacity: 1; filter: blur(0); }
  }
  @keyframes zoom {
    from { transform: scale(.96); }
    to { transform: scale(1.08); }
  }
  @media (prefers-reduced-motion: reduce) {
    h1, .banner { animation: text-in 600ms ease-out forwards; }
  }
</style>
</head>
<body>
  <div class="stage">
    <div class="veil"></div>
    ${title}
  </div>
</body>
</html>`;
}

module.exports = { buildOverlayHtml, THEMES };
