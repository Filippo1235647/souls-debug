'use strict';

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { buildOverlayHtml, THEMES } = require('./overlay');
const { showInEditor } = require('./editorOverlay');

const KINDS = ['start', 'death', 'victory', 'breakpoint'];
const DEFAULT_TEXTS = {
  start: 'DEBUG STARTED',
  death: 'PROGRAM CRASHED',
  victory: 'VICTORY ACHIEVED',
  breakpoint: 'BREAKPOINT REACHED',
};
// A stronger moment may replace a weaker one on screen, never the other way round.
// A breakpoint outranks the start banner, so a breakpoint hit right after launch still shows.
const PRIORITY = { start: 1, breakpoint: 2, victory: 3, death: 4 };
// When the debugger stops, VS Code opens the stopped location; wait so the overlay lands on top.
const STOP_REVEAL_DELAY_MS = 400;

let extensionPath = '';
let current = null; // { kind, handle: { dispose() }, timer }
let soundProcess = null;
// Stop reasons that mean the program blew up. 'exception' is the DAP standard;
// some adapters (native debuggers, Go) use 'signal' or 'panic'.
const DEATH_REASONS = new Set(['exception', 'signal', 'panic']);
const BREAKPOINT_REASONS = new Set(['breakpoint', 'function breakpoint', 'data breakpoint', 'instruction breakpoint']);
// Not every adapter sends the DAP 'exited' event (js-debug for Node never does), but most
// print the exit code to the debug console, e.g.:
//   js-debug:          "Process exited with code 1"
//   C/C++, C# (.NET):  "The program '...' has exited with code 0 (0x0)."
//   CodeLLDB:          "Process exited with code 0."
//   Go (Delve):        "Process 1234 has exited with status 1"
const EXIT_CODE_PATTERN = /(?:exited|terminated) with (?:exit )?(?:code|status)\s*:?\s*(-?\d+)/i;
// Crash markers printed on stderr by common runtimes, used when no exit code is known.
const CRASH_PATTERN =
  /Uncaught\s|Traceback \(most recent call last\)|^panic:|panicked at|Segmentation fault|Unhandled exception|Exception in thread|fatal error|core dumped|SIGSEGV|SIGABRT/im;
// Root debug session id -> { exitCode, died, userStopped, naturalEnd, crashHint }
const sessions = new Map();

// Diagnostics: "Souls Debug" in the Output panel (also written to VS Code's log folder).
let logChannel = null;

function log(message) {
  if (logChannel) {
    logChannel.info(message);
  }
}

function config() {
  return vscode.workspace.getConfiguration('soulsDebug');
}

function rootOf(session) {
  let s = session;
  while (s && s.parentSession) {
    s = s.parentSession;
  }
  return s || session;
}

function freshState() {
  // naturalEnd: the adapter said the program ended (DAP 'terminated') before any stop from the user.
  // crashHint: stderr looked like a crash (used only when no exit code is known).
  return { exitCode: undefined, died: false, userStopped: false, naturalEnd: false, crashHint: false };
}

function stateFor(session) {
  const id = rootOf(session).id;
  let state = sessions.get(id);
  if (!state) {
    state = freshState();
    sessions.set(id, state);
  }
  return state;
}

function textFor(kind) {
  const texts = config().get('texts') || {};
  const text = texts[kind];
  return typeof text === 'string' && text.trim() ? text.trim() : DEFAULT_TEXTS[kind];
}

// The pre-rendered banners in media/images only match the default texts.
function imageFileFor(kind, text) {
  if (!config().get('useImages', true) || text !== DEFAULT_TEXTS[kind]) {
    return undefined;
  }
  const file = path.join(extensionPath, 'media', 'images', `${kind}.png`);
  return fs.existsSync(file) ? file : undefined;
}

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    return min;
  }
  return Math.min(max, Math.max(min, n));
}

function closeCurrent() {
  if (current) {
    const old = current;
    current = null;
    clearTimeout(old.timer);
    old.handle.dispose();
  }
}

// Fallback when there is no text editor on screen (or soulsDebug.display is "tab"):
// a webview tab covering the editor area.
function showInTab(kind, text, imageFile, duration) {
  const panel = vscode.window.createWebviewPanel(
    'soulsDebug.overlay',
    text,
    { viewColumn: vscode.ViewColumn.Active, preserveFocus: true },
    {
      enableScripts: false,
      retainContextWhenHidden: false,
      localResourceRoots: [vscode.Uri.file(path.join(extensionPath, 'media', 'images'))],
    }
  );
  panel.webview.html = buildOverlayHtml({
    kind,
    text,
    duration,
    cspSource: panel.webview.cspSource,
    imageUri: imageFile ? panel.webview.asWebviewUri(vscode.Uri.file(imageFile)).toString() : undefined,
  });
  panel.onDidDispose(() => {
    if (current && current.handle.panel === panel) {
      clearTimeout(current.timer);
      current = null;
    }
  });
  return { panel, dispose: () => panel.dispose() };
}

// Every banner shows right away. A program that ends quickly replaces the start banner (and its
// sound) with its result, since results have a higher priority.
function show(kind, { force = false } = {}) {
  log(`show(${kind})${force ? ' [preview]' : ''}`);
  showNow(kind, { force });
}

function showNow(kind, { force = false } = {}) {
  const cfg = config();
  if (!force && !cfg.get('enabled', true)) {
    log(`  skipped: soulsDebug.enabled is false`);
    return;
  }
  if (!force && current && PRIORITY[current.kind] >= PRIORITY[kind]) {
    log(`  skipped: ${current.kind} is still on screen`);
    return;
  }
  closeCurrent();

  const duration = clamp(cfg.get('duration', 4000), 1500, 15000);
  const text = textFor(kind);
  const imageFile = imageFileFor(kind, text);

  let handle;
  if (cfg.get('display', 'editor') === 'editor') {
    // In the editor the band is drawn in CSS: use the caption-only image.
    const caption = imageFile && path.join(extensionPath, 'media', 'images', 'textonly', `${kind}.webp`);
    const theme = THEMES[kind] || THEMES.start;
    try {
      handle = showInEditor({
        text,
        imageFile: caption && fs.existsSync(caption) ? caption : undefined,
        color: theme.color,
        glow: theme.glow,
        duration,
      });
      log(handle ? `  drawn in the editor` : `  no text editor open: using a tab`);
    } catch (e) {
      log(`  editor banner failed: ${e && e.stack ? e.stack : e}`);
      handle = undefined;
    }
  }
  if (!handle) {
    handle = showInTab(kind, text, imageFile, duration);
    log(`  drawn in a tab`);
  }

  const entry = { kind, handle, timer: undefined };
  entry.timer = setTimeout(() => {
    if (current === entry) {
      closeCurrent();
    }
  }, duration + 150);
  current = entry;

  if (cfg.get('sound', true)) {
    playSound(kind);
  }
}

function soundFileFor(kind) {
  const custom = (config().get('customSounds') || {})[kind];
  if (typeof custom === 'string' && custom.trim()) {
    const file = custom.trim();
    if (fs.existsSync(file)) {
      return file;
    }
    vscode.window.showWarningMessage(`Souls Debug: sound file not found: ${file}`);
  }
  return path.join(extensionPath, 'media', `${kind}.wav`);
}

// Windows: one long-lived PowerShell that plays through System.Media.SoundPlayer. Starting
// PowerShell for every sound added about 0.6 s of delay; writing to a running one takes ~0.1 s.
// A new Play() replaces the sound that is playing.
let windowsPlayer = null;

function getWindowsPlayer() {
  if (windowsPlayer) {
    return windowsPlayer;
  }
  const child = spawn(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'],
    { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] }
  );
  const forget = () => {
    if (windowsPlayer === child) {
      windowsPlayer = null;
    }
  };
  child.on('error', forget);
  child.on('exit', forget);
  child.stdin.on('error', forget);
  windowsPlayer = child;
  return child;
}

function stopSound() {
  if (windowsPlayer) {
    windowsPlayer.stdin.write('if ($global:soulsPlayer) { $global:soulsPlayer.Stop() }\n');
  }
  if (soundProcess) {
    try {
      soundProcess.kill();
    } catch {
      // already gone
    }
    soundProcess = null;
  }
}

function disposeSound() {
  stopSound();
  if (windowsPlayer) {
    const child = windowsPlayer;
    windowsPlayer = null;
    child.stdin.end();
    setTimeout(() => child.kill(), 500);
  }
}

function runPlayer(candidates) {
  const [next, ...rest] = candidates;
  if (!next) {
    return;
  }
  const child = spawn(next.cmd, next.args, { windowsHide: true, stdio: 'ignore' });
  soundProcess = child;
  child.on('error', () => {
    if (soundProcess === child) {
      soundProcess = null;
    }
    runPlayer(rest);
  });
  child.on('exit', () => {
    if (soundProcess === child) {
      soundProcess = null;
    }
  });
}

function playSound(kind) {
  const file = soundFileFor(kind);
  if (process.platform === 'win32') {
    // The path goes as base64: it cannot break out of the quotes (PowerShell also accepts typographic
    // ones), and non-ASCII folder names survive the console code page.
    const encoded = Buffer.from(file, 'utf8').toString('base64');
    const decoded = `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))`;
    // $global keeps the player alive while the sound plays asynchronously.
    getWindowsPlayer().stdin.write(
      `$global:soulsPlayer = New-Object System.Media.SoundPlayer (${decoded}); $global:soulsPlayer.Play()\n`
    );
    return;
  }
  stopSound();
  if (process.platform === 'darwin') {
    runPlayer([{ cmd: 'afplay', args: [file] }]);
  } else {
    runPlayer([
      { cmd: 'paplay', args: [file] },
      { cmd: 'aplay', args: ['-q', file] },
    ]);
  }
}

function onStart(session) {
  log(`debug session started: ${session.type} "${session.name}"${session.parentSession ? ' (child)' : ''}`);
  if (session.parentSession) {
    return;
  }
  sessions.set(session.id, freshState());
  if (config().get('onStart', true)) {
    show('start');
  }
}

function onException(session) {
  if (!config().get('onException', true)) {
    return;
  }
  stateFor(session).died = true;
  setTimeout(() => show('death'), STOP_REVEAL_DELAY_MS);
}

function onBreakpoint() {
  if (config().get('onBreakpoint', false)) {
    setTimeout(() => show('breakpoint'), STOP_REVEAL_DELAY_MS);
  }
}

function onTerminate(session) {
  log(`debug session ended: ${session.type} "${session.name}"${session.parentSession ? ' (child)' : ''}`);
  if (session.parentSession) {
    return;
  }
  const state = sessions.get(session.id);
  sessions.delete(session.id);
  if (!state || state.userStopped) {
    return;
  }
  let outcome;
  if (typeof state.exitCode === 'number') {
    outcome = state.exitCode === 0 ? 'victory' : 'death';
  } else if (state.crashHint) {
    outcome = 'death';
  } else if (state.naturalEnd && !state.died && session.configuration && session.configuration.request === 'launch') {
    // Ended on its own with no exit code and no sign of a crash: js-debug reports nothing for exit code 0.
    outcome = 'victory';
  }
  const cfg = config();
  if (outcome === 'victory' && cfg.get('onExitSuccess', true)) {
    show('victory');
  } else if (outcome === 'death' && !state.died && cfg.get('onExitError', true)) {
    show('death');
  }
}

function noteOutput(session, body) {
  const category = body.category || 'console';
  if (category === 'telemetry' || typeof body.output !== 'string') {
    return;
  }
  const state = stateFor(session);
  if (state.userStopped) {
    return;
  }
  const text = body.output.slice(0, 2000);
  if (category !== 'stdout') {
    // Exit-code lines come from the adapter (console/stderr), never from the program's stdout.
    const match = EXIT_CODE_PATTERN.exec(text);
    if (match && typeof state.exitCode !== 'number') {
      state.exitCode = Number(match[1]);
    }
  }
  if (category === 'stderr' && CRASH_PATTERN.test(text)) {
    state.crashHint = true;
  }
}

function createTracker(session) {
  return {
    onWillReceiveMessage(message) {
      // Requests VS Code sends to the debug adapter.
      if (!message || message.type !== 'request') {
        return;
      }
      const state = stateFor(session);
      if (message.command === 'restart') {
        Object.assign(state, freshState());
      } else if (
        (message.command === 'terminate' || message.command === 'disconnect') &&
        !state.naturalEnd &&
        typeof state.exitCode !== 'number'
      ) {
        // The user stopped the session before the program ended on its own.
        state.userStopped = true;
      }
    },
    onDidSendMessage(message) {
      // Events the debug adapter sends to VS Code.
      if (!message || message.type !== 'event') {
        return;
      }
      const body = message.body || {};
      if (message.event === 'stopped') {
        if (DEATH_REASONS.has(body.reason)) {
          onException(session);
        } else if (BREAKPOINT_REASONS.has(body.reason)) {
          onBreakpoint();
        }
      } else if (message.event === 'exited' && typeof body.exitCode === 'number') {
        const state = stateFor(session);
        if (!state.userStopped) {
          state.exitCode = body.exitCode;
        }
      } else if (message.event === 'terminated') {
        const state = stateFor(session);
        if (!state.userStopped) {
          state.naturalEnd = true;
        }
      } else if (message.event === 'output') {
        noteOutput(session, body);
      }
    },
  };
}

// --- Program runs in the integrated terminal ------------------------------------------
// The "Run Python File" button (and similar ones) runs the program in the terminal, without a
// debug session. VS Code's shell integration (1.93+) reports those commands and their exit code.
const DEFAULT_RUN_COMMANDS = [
  'python', 'python3', 'py', 'pythonw', 'node', 'deno', 'bun', 'ruby', 'php',
  'java', 'dotnet', 'go', 'cargo', 'perl', 'rscript',
];
const terminalRuns = new WeakSet(); // executions that showed the start banner
// Program runs that shell integration is reporting right now, per terminal (to skip the process watcher).
const siRunning = new Map();
const siAdd = (terminal, delta) => terminal && siRunning.set(terminal, Math.max(0, (siRunning.get(terminal) || 0) + delta));
// When shell integration last reported the end of a run, per terminal: the watcher can see a short
// program only after shell integration already reported it.
const siLastEnd = new Map();

function isProgramRun(commandLine) {
  if (typeof commandLine !== 'string' || !commandLine.trim()) {
    return false;
  }
  if (/debugpy|js-debug|bootloader/i.test(commandLine)) {
    return false; // a debugger launching in the terminal: the debug tracker handles it
  }
  const names = (config().get('terminalCommands') || DEFAULT_RUN_COMMANDS).map((n) => String(n).toLowerCase());
  // Check the first word of each part of e.g. `cd "dir" && python -u "file.py"`.
  return commandLine.split(/\s*(?:&&|\|\||;)\s*/).some((part) => {
    const first = part.trim().replace(/^&\s*/, '').match(/^("[^"]+"|'[^']+'|\S+)/);
    if (!first) {
      return false;
    }
    const exe = path
      .basename(first[1].replace(/^["']|["']$/g, ''))
      .toLowerCase()
      .replace(/\.(exe|cmd|bat)$/, '');
    return names.includes(exe);
  });
}

function commandLineOf(execution) {
  return execution && execution.commandLine ? execution.commandLine.value : undefined;
}

function onTerminalRunStart(event) {
  const commandLine = commandLineOf(event.execution);
  log(`terminal command started: ${JSON.stringify(commandLine)}`);
  if (!config().get('onTerminalRun', true) || vscode.debug.activeDebugSession) {
    log('  ignored: terminal runs off, or a debug session is active');
    return;
  }
  if (!isProgramRun(commandLine)) {
    log('  ignored: not a program run');
    return;
  }
  terminalRuns.add(event.execution);
  siAdd(event.terminal, 1);
  if (config().get('onStart', true)) {
    show('start');
  }
}

function onTerminalRunEnd(event) {
  const cfg = config();
  const tracked = terminalRuns.has(event.execution);
  if (tracked) {
    siAdd(event.terminal, -1);
    siLastEnd.set(event.terminal, Date.now());
  }
  log(`terminal command ended: ${JSON.stringify(commandLineOf(event.execution))} exit code ${event.exitCode} (tracked: ${tracked})`);
  terminalRuns.delete(event.execution);
  if (!tracked) {
    // The command line may only be known once the command has finished.
    if (!cfg.get('onTerminalRun', true) || vscode.debug.activeDebugSession || !isProgramRun(commandLineOf(event.execution))) {
      return;
    }
  }
  if (typeof event.exitCode !== 'number') {
    return;
  }
  if (event.exitCode === 0) {
    if (cfg.get('onExitSuccess', true)) {
      show('victory');
    }
  } else if (cfg.get('onExitError', true)) {
    show('death');
  }
}

// --- Process watcher (Windows) ----------------------------------------------------------
// Shell integration misses commands typed before it is ready (the Run button's first command in a
// brand-new terminal) and some terminals never get it. So on Windows a small PowerShell helper
// (watch-children.ps1) also watches the programs every terminal shell starts, and their exit code.
// Runs that shell integration is already reporting are skipped, so nothing shows twice.
const watchedShells = new Map(); // shell pid -> terminal
const watcherRuns = new Set(); // child pids that showed the start banner
let childWatcher = null;
let watcherPids = '';
let watcherUpdateTimer = null;

// Several terminals change at once at start-up: restart the helper once, not once per terminal.
function scheduleWatcherUpdate() {
  clearTimeout(watcherUpdateTimer);
  watcherUpdateTimer = setTimeout(updateChildWatcher, 300);
}

function updateChildWatcher() {
  const pids = [...watchedShells.keys()].sort((a, b) => a - b).join(',');
  if (pids === watcherPids && (childWatcher || !pids)) {
    return;
  }
  watcherPids = pids;
  if (childWatcher) {
    childWatcher.kill();
    childWatcher = null;
  }
  if (!pids) {
    return;
  }
  const names = (config().get('terminalCommands') || DEFAULT_RUN_COMMANDS).map((n) => String(n).toLowerCase()).join(',');
  const child = spawn(
    'powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(extensionPath, 'watch-children.ps1'), '-ShellPids', pids, '-Names', names],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
  );
  let buffer = '';
  child.stdout.on('data', (data) => {
    buffer += data;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      onWatcherLine(buffer.slice(0, end).trim());
      buffer = buffer.slice(end + 1);
    }
  });
  const forget = () => {
    if (childWatcher === child) {
      childWatcher = null;
      watcherPids = '';
    }
  };
  child.on('error', forget);
  child.on('exit', forget);
  childWatcher = child;
  log(`watching programs started in the terminals (shell pids ${pids})`);
}

function onWatcherLine(line) {
  const match = /^(START|EXIT) (\d+) (\d+) (\S+)$/.exec(line);
  if (!match) {
    return;
  }
  const [, what, shellPid, childPid, detail] = match;
  const terminal = watchedShells.get(Number(shellPid));
  if (what === 'START') {
    log(`program started in terminal "${terminal ? terminal.name : shellPid}": ${detail} (pid ${childPid})`);
    if (terminal && (siRunning.get(terminal) > 0 || Date.now() - (siLastEnd.get(terminal) || 0) < 1500)) {
      log('  ignored: shell integration is already reporting this run');
      return;
    }
    if (!config().get('onTerminalRun', true) || vscode.debug.activeDebugSession) {
      log('  ignored: terminal runs off, or a debug session is active');
      return;
    }
    watcherRuns.add(childPid);
    if (config().get('onStart', true)) {
      show('start');
    }
    return;
  }
  log(`program ended: pid ${childPid}, exit code ${detail}`);
  if (!watcherRuns.delete(childPid)) {
    return;
  }
  const code = Number(detail);
  const cfg = config();
  if (code === 0) {
    if (cfg.get('onExitSuccess', true)) {
      show('victory');
    }
  } else if (cfg.get('onExitError', true)) {
    show('death');
  }
}

async function watchTerminal(terminal) {
  if (process.platform !== 'win32' || !config().get('onTerminalRun', true)) {
    return;
  }
  const pid = await terminal.processId;
  if (pid) {
    watchedShells.set(pid, terminal);
    scheduleWatcherUpdate();
  }
}

function unwatchTerminal(terminal, delayMs = 0) {
  // A short delay lets the helper report the exit of a program that just ended.
  setTimeout(() => {
    for (const [pid, t] of watchedShells) {
      if (t === terminal) {
        watchedShells.delete(pid);
      }
    }
    scheduleWatcherUpdate();
  }, delayMs);
}

function stopChildWatcher() {
  clearTimeout(watcherUpdateTimer);
  watchedShells.clear();
  if (childWatcher) {
    childWatcher.kill();
    childWatcher = null;
  }
  watcherPids = '';
}

async function previewCommand() {
  const picked = await vscode.window.showQuickPick(
    KINDS.map((kind) => ({ label: textFor(kind), description: kind, kind })),
    { placeHolder: 'Which effect do you want to preview?' }
  );
  if (picked) {
    show(picked.kind, { force: true });
  }
}

async function toggleCommand() {
  const cfg = config();
  const next = !cfg.get('enabled', true);
  await cfg.update('enabled', next, vscode.ConfigurationTarget.Global);
  vscode.window.showInformationMessage(`Souls Debug ${next ? 'enabled' : 'disabled'}.`);
}

function activate(context) {
  extensionPath = context.extensionPath;
  if (typeof vscode.window.createOutputChannel === 'function') {
    logChannel = vscode.window.createOutputChannel('Souls Debug', { log: true });
    context.subscriptions.push(logChannel);
    context.subscriptions.push(vscode.commands.registerCommand('soulsDebug.showLog', () => logChannel.show(true)));
  }
  const version = context.extension && context.extension.packageJSON ? context.extension.packageJSON.version : '?';
  log(`Souls Debug ${version} active (VS Code ${vscode.version}, ${process.platform})`);
  context.subscriptions.push(
    vscode.debug.registerDebugAdapterTrackerFactory('*', { createDebugAdapterTracker: createTracker }),
    vscode.debug.onDidStartDebugSession(onStart),
    vscode.debug.onDidTerminateDebugSession(onTerminate),
    vscode.commands.registerCommand('soulsDebug.preview', previewCommand),
    vscode.commands.registerCommand('soulsDebug.toggle', toggleCommand),
    { dispose: () => { closeCurrent(); disposeSound(); } }
  );
  // Shell-integration events exist from VS Code 1.93; older versions simply skip terminal runs.
  if (typeof vscode.window.onDidStartTerminalShellExecution === 'function') {
    context.subscriptions.push(
      vscode.window.onDidStartTerminalShellExecution(onTerminalRunStart),
      vscode.window.onDidEndTerminalShellExecution(onTerminalRunEnd)
    );
    if (typeof vscode.window.onDidChangeTerminalShellIntegration === 'function') {
      context.subscriptions.push(
        vscode.window.onDidChangeTerminalShellIntegration((e) => {
          log(`shell integration ready in terminal "${e.terminal.name}"`);
        }),
        vscode.window.onDidOpenTerminal((t) => {
          log(`terminal opened: "${t.name}"`);
          watchTerminal(t);
        }),
        vscode.window.onDidCloseTerminal((t) => {
          siRunning.delete(t);
          siLastEnd.delete(t);
          unwatchTerminal(t);
        }),
        { dispose: stopChildWatcher }
      );
    }
    for (const t of vscode.window.terminals || []) {
      log(`terminal "${t.name}": shell integration ${t.shellIntegration ? 'active' : 'NOT active'}`);
      watchTerminal(t);
    }
  } else {
    log('this VS Code has no terminal shell-integration API: terminal runs are not detected');
  }
  // Warm up the Windows player now, so even the first sound has no start-up delay.
  if (process.platform === 'win32' && config().get('enabled', true) && config().get('sound', true)) {
    getWindowsPlayer();
  }
}

function deactivate() {
  stopChildWatcher();
  closeCurrent();
  disposeSound();
}

module.exports = { activate, deactivate };
