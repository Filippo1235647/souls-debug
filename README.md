# Souls Debug

Souls-like cinematic banners with sound effects when you debug or run your code in VS Code.
The banner fades in on top of the code, in the middle of the window, then fades out.

| Event | Banner (default) |
| --- | --- |
| A debug session or a run starts | DEBUG STARTED |
| The debugger stops on an exception | PROGRAM CRASHED |
| The program exits with a non-zero exit code | PROGRAM CRASHED |
| The program exits with exit code 0 | VICTORY ACHIEVED |
| A breakpoint is hit (off by default) | BREAKPOINT REACHED |

Works with any debugger that speaks the Debug Adapter Protocol, in any language.
The exit code is read from the DAP `exited` event or, when the debugger does not send one (Node's js-debug, for example),
from the exit line it prints to the debug console. Tested with Python (debugpy) and Node.js (js-debug).
Stopping the session yourself (Stop / Shift+F5) shows no banner.

Programs run in the integrated terminal without the debugger, such as with the **Run Python File** button,
work too: their exit code comes from the terminal shell integration (on by default). On Windows the extension also watches the programs
the terminal shells start, which covers commands the shell integration misses (such as the first one in a new terminal).

## Install

Download `souls-debug-<version>.vsix` from the [latest release](https://github.com/Filippo1235647/souls-debug/releases/latest),
then in VS Code open the Extensions view, click `...` and choose **Install from VSIX...**.
Requires VS Code 1.90 or later.

## Commands

- `Souls Debug: Preview Effect`: preview each effect.
- `Souls Debug: Toggle On/Off`: turn everything on or off.
- `Souls Debug: Show Log`: what the extension saw (debug sessions, terminal commands, banners).

## Settings

- `soulsDebug.enabled`, `soulsDebug.sound`, `soulsDebug.duration` (ms)
- `soulsDebug.onStart`, `soulsDebug.onException`, `soulsDebug.onExitError`, `soulsDebug.onExitSuccess`, `soulsDebug.onBreakpoint`
- `soulsDebug.display`: `editor` (on top of the code, default) or `tab` (a temporary tab)
- `soulsDebug.onTerminalRun`, `soulsDebug.terminalCommands`: react to programs run in the terminal
- `soulsDebug.useImages`: use the pre-rendered banners (default texts only)
- `soulsDebug.texts`: text for `start`, `death`, `victory`, `breakpoint`
- `soulsDebug.customSounds`: absolute path to your own sound file for each event (`.wav` only on Windows; user settings only)

Example `settings.json`:

```json
"soulsDebug.texts": { "death": "YOU DIED", "victory": "BUG SLAIN" },
"soulsDebug.customSounds": { "death": "C:\\Sounds\\death.wav" }
```

## Banners and sounds

- Banners: rendered text in `media/images/`, made with the [FromSoft Image Macro Creator](https://rezuaq.be/new-area/image-creator/).
  They are used only with the default texts; custom texts are drawn as text. `soulsDebug.useImages: false` turns them off.
- Sounds: original effects synthesized by `tools/make-sounds.js`. Use `soulsDebug.customSounds` to play your own files instead.

This is an unofficial fan project. It contains no game assets and is not affiliated with or endorsed by FromSoftware or Bandai Namco.

## Programs it starts

VS Code has no API for sounds or for the exit code of every terminal program, so the extension starts small helper programs:

- Windows: a hidden `powershell.exe` that plays the sounds, and a second one that runs `watch-children.ps1` to see which programs
  the terminal shells start and their exit code. Both start with VS Code and stop when the extension stops.
- macOS: `afplay`, only while a sound plays. Linux: `paplay` or `aplay`, only while a sound plays.

With `soulsDebug.sound` and `soulsDebug.onTerminalRun` set to `false` none of them start (reload VS Code after the change).
The extension makes no network connections and collects no data.

## Build

`node tools/package.js` creates `souls-debug-<version>.vsix`, which you can install with:

```
code --install-extension souls-debug-0.5.3.vsix
```

## License

[MIT](https://github.com/Filippo1235647/souls-debug/blob/main/LICENSE)
