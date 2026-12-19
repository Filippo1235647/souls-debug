'use strict';

// Draws the banner on top of the code, inside the text editor, instead of opening a new tab.
// VS Code has no overlay API, so the banner's CSS is passed through the `backgroundColor` value of a
// text decoration: the "CSS injection" technique used by extensions such as Power Mode. The injected
// value contains a nested rule that draws the banner as a pseudo-element of the editor's own
// container. That container has exactly the size of the editor, so the banner is always centred on
// it, whatever the length of the file, the scroll position or the size of the panels.
//
// Animation, souls style: fade in while slowly growing, stay, fade out. The decoration is created
// once and animated by the editor itself with keyframes that VS Code's own stylesheet defines
// (fadein, fadeOut, action-widget-scale-open), so nothing is redrawn frame by frame: no flicker.

const vscode = require('vscode');
const fs = require('fs');

const FADE_IN_MS = 1100;
const FADE_OUT_MS = 800;
const BANNER_LINES = 7; // banner height, in editor lines

const dataUriCache = new Map();

// Desktop VS Code serves extension files to the editor through vscode-file:// URLs.
// Elsewhere (e.g. VS Code for the Web) fall back to embedding the image.
function imageUrl(file) {
  if (vscode.env.uiKind === vscode.UIKind.Desktop) {
    return `vscode-file://vscode-app${encodeURI(vscode.Uri.file(file).path)}`;
  }
  if (!dataUriCache.has(file)) {
    const type = file.endsWith('.webp') ? 'webp' : 'png';
    dataUriCache.set(file, `data:image/${type};base64,${fs.readFileSync(file).toString('base64')}`);
  }
  return dataUriCache.get(file);
}

function escapeXml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Custom texts have no pre-rendered image: draw them as an SVG.
function textUri(text, color, glow) {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 240">` +
    `<defs><filter id="g"><feGaussianBlur stdDeviation="9"/></filter></defs>` +
    `<g font-family="Palatino Linotype, Book Antiqua, Palatino, Georgia, serif" font-size="140" letter-spacing="7" text-anchor="middle">` +
    `<text x="960" y="170" fill="${glow}" filter="url(#g)">${escapeXml(text)}</text>` +
    `<text x="960" y="170" fill="${color}">${escapeXml(text)}</text></g></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function lineHeightOf(editor) {
  const cfg = vscode.workspace.getConfiguration('editor', editor.document.uri);
  const fontSize = Number(cfg.get('fontSize')) || 14;
  const lineHeight = Number(cfg.get('lineHeight')) || 0;
  if (lineHeight > 0 && lineHeight < 8) {
    return Math.round(fontSize * lineHeight); // a multiplier of the font size
  }
  if (lineHeight >= 8) {
    return lineHeight;
  }
  return Math.round(fontSize * (process.platform === 'darwin' ? 1.5 : 1.35));
}

// The caption (text-only image) sits inside a dark band drawn in CSS that fades out on all four
// sides, so there is no hard-edged rectangle. Whatever passes the editor's edges is clipped by it.
const SIDE_FADE = 'linear-gradient(to right, transparent 0%, #000 16%, #000 84%, transparent 100%)';

// Fade in, then (from fadeOutAt) fade out; the slow grow runs the whole time. Both opacity
// animations target the same property: the later one wins once it starts, and it does not apply
// before its delay because it only fills forwards.
function animationCss(duration, fadeIn, fadeOut) {
  const fadeOutAt = Math.max(FADE_IN_MS, duration - FADE_OUT_MS);
  return `animation: ${fadeIn} ${FADE_IN_MS}ms ease-out both, ${fadeOut} ${FADE_OUT_MS}ms ease-in ${fadeOutAt}ms forwards`;
}

// Banners take turns between ::before and ::after. A banner that replaces another one at once (start,
// then crash) would otherwise reuse the same box, and its animation would not start again.
let useAfter = false;

function bannerCss(picture, height, duration) {
  useAfter = !useAfter;
  const box = [
    'content: ""',
    // Centred on the editor (no transform: the grow animation uses it).
    'position: absolute',
    'inset: 0',
    'margin: auto 0',
    `height: min(${height}px, 100%)`,
    `background-image: url("${picture}"), ` +
      'linear-gradient(to bottom, rgba(0,0,0,0) 0%, rgba(0,0,0,.94) 30%, rgba(0,0,0,.94) 70%, rgba(0,0,0,0) 100%)',
    'background-repeat: no-repeat, no-repeat',
    'background-position: center, center',
    'background-size: contain, 100% 100%',
    'background-origin: content-box, border-box',
    'box-sizing: border-box',
    `padding: ${Math.round(height * 0.2)}px 8%`,
    `-webkit-mask-image: ${SIDE_FADE}`,
    `mask-image: ${SIDE_FADE}`,
    'transform-origin: center',
    'z-index: 100',
    'pointer-events: none',
    `${animationCss(duration, 'fadein', 'fadeOut')}, action-widget-scale-open ${duration}ms linear both`,
  ].join('; ');
  // The first value closes the injected `background-color` declaration.
  return `transparent; .overflow-guard:has(&)::${useAfter ? 'after' : 'before'} { ${box} }`;
}

// Returns a handle { dispose() }, or undefined when there is no text editor to draw on.
function showInEditor({ text, imageFile, color, glow, duration }) {
  const editor = vscode.window.activeTextEditor || vscode.window.visibleTextEditors[0];
  if (!editor) {
    return undefined;
  }
  const picture = imageFile ? imageUrl(imageFile) : textUri(text, color, glow);
  const height = BANNER_LINES * lineHeightOf(editor);
  const lastLine = Math.max(0, editor.document.lineCount - 1);
  const banner = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: bannerCss(picture, height, duration),
  });
  // On every line, so that at least one decorated line is on screen while the user scrolls.
  editor.setDecorations(banner, [new vscode.Range(0, 0, lastLine, 0)]);

  let disposed = false;
  const handle = {
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      clearTimeout(timer);
      banner.dispose();
    },
  };
  const timer = setTimeout(() => handle.dispose(), duration + 100);
  return handle;
}

module.exports = { showInEditor };
