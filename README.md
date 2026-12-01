# opencode-discord-presence

[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](./LICENSE)
[![Discord Rich Presence](https://img.shields.io/badge/Discord-Rich%20Presence-5865F2?style=flat-square&logo=discord&logoColor=white)](#features)
[![Latest release](https://img.shields.io/github/v/release/yume-real/opencode-discord-presence?style=flat-square)](https://github.com/yume-real/opencode-discord-presence/releases)
[![Stars](https://img.shields.io/github/stars/yume-real/opencode-discord-presence?style=flat-square)](https://github.com/yume-real/opencode-discord-presence/stargazers)
[![Last commit](https://img.shields.io/github/last-commit/yume-real/opencode-discord-presence?style=flat-square)](https://github.com/yume-real/opencode-discord-presence/commits/main)
[![OpenCode](https://img.shields.io/badge/OpenCode-plugin%20API%20v2-0f0f0f?style=flat-square)](https://opencode.ai)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey?style=flat-square)](#requirements)

Discord Rich Presence for [OpenCode](https://opencode.ai): your Discord profile shows the project you are working on and what the assistant is doing right now.

```
Playing OpenCode
OpenCode · my-project
Writing code…                    00:42 elapsed
```

## Features

- Shows the current project folder and a live activity status.
- Statuses: **Writing code…**, **Browsing the code**, **Waiting for approval…**, **Waiting for a response…**.
- Session timer, two optional buttons, and a full set of text options.
- Talks to Discord's local IPC socket directly: no bot token, no npm dependencies, no build step.
- Cleans up after itself: presence disappears when OpenCode exits or after a configurable idle time.
- One Discord connection shared by every OpenCode window, even with several projects open.

## Requirements

- OpenCode 2.x (plugin API v2).
- The **Discord desktop app** running on the same machine. Rich Presence does not work with Discord in a browser.
- Windows, macOS or Linux (Discord IPC is supported on all three).

## Installation

1. Copy this folder to your OpenCode config directory:

   ```
   ~/.config/opencode/plugins/discord-presence
   ```

   On Windows that is `C:\Users\<you>\.config\opencode\plugins\discord-presence`.

2. Register the plugin in `opencode.jsonc`:

   ```jsonc
   {
     "plugins": [
       {
         "package": "./plugins/discord-presence",
         "options": {
           "details": "OpenCode · {project}",
           "busy": "Writing code…"
         }
       }
     ]
   }
   ```

   A plain string also works if you are happy with the defaults:

   ```jsonc
   "plugins": ["./plugins/discord-presence"]
   ```

3. Restart OpenCode or reload the window. Your Discord profile should show the activity within a few seconds.

> The plugin uses the public **OpenCode** Discord application (`1466770544748662819`). To show your own app name or icon, create an application in the [Discord Developer Portal](https://discord.com/developers/applications), copy its Application ID and set `clientId`.

## Configuration

All options are optional and live under the plugin's `options` object.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | Turn the plugin off without removing it. |
| `clientId` | `string` | `1466770544748662819` | Discord application ID. Can also be set with the `OPENCODE_DISCORD_CLIENT_ID` environment variable. |
| `details` | `string` | `"OpenCode · {project}"` | First line of the presence. `{project}` is replaced with the folder name. |
| `showProject` | `boolean` | `true` | Set to `false` to keep the project name private; `{project}` is removed from `details`. |
| `busy` | `string` | `"Writing code…"` | Shown while the assistant is working. |
| `idle` | `string` | `"Browsing the code"` | Shown when nothing is happening. |
| `retry` | `string` | `"Waiting for a response…"` | Shown while a request is being retried. |
| `asking` | `string` | `"Waiting for approval…"` | Shown while a permission prompt is open. |
| `idleAfter` | `number` | `60000` | Silence in milliseconds before the status switches back to `idle`. |
| `clearAfter` | `number` | `1800000` | Milliseconds before the presence is removed completely. `0` keeps it forever. |
| `showElapsed` | `boolean` | `true` | Show the session timer. |
| `buttons` | `array` | `[{ "label": "OpenCode", "url": "https://opencode.ai" }]` | Up to two link buttons. |
| `debug` | `boolean` | `false` | Write connection details to `%TEMP%/opencode/discord-presence.log` (or the system temp directory). |

A complete example is in [`example.opencode.jsonc`](./example.opencode.jsonc).

## How it works

OpenCode loads the plugin once per open location. The plugin keeps a single Discord IPC connection per process and listens to session events:

- `session.step.*`, `session.tool.*`, `session.reasoning.delta` and friends mean the assistant is working.
- `session.status` and `session.idle` report the generic state.
- `permission.asked` / `permission.replied` drive the approval status.

Presence updates are throttled to stay inside Discord's rate limit, and the plugin picks the most recently active project when several are open.

## Troubleshooting

- **Nothing appears.** Make sure the Discord desktop app is running and that *Settings → Activity Privacy → Share your detected activities with others* is enabled.
- **Status is stuck.** Enable `debug` and check the log file; it records IPC connection attempts and status changes.
- **Conflicts with another presence plugin.** Only one Rich Presence can be shown per Discord account, so disable any other OpenCode presence plugin.

## License

[MIT](./LICENSE) © 2026 ✧✼ Y U M E ✼✧ (yume-real)
