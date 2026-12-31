<p align="center">
  <img src="apps/web/public/favicon.svg" width="96" height="96" alt="Ephemera">
</p>

<h1 align="center">Ephemera</h1>

<p align="center">
  <strong>Self-hosted roleplay chat with an encrypted character library.</strong><br>
  Import your SillyTavern cards. Close the tab to clear the chat.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-2668cf"></a>
  <img alt="Runtime: Bun" src="https://img.shields.io/badge/runtime-Bun-1a1b26">
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-1a1b26">
  <img alt="Self-hosted" src="https://img.shields.io/badge/self--hosted-yes-2668cf">
  <img alt="Chat retention: zero" src="https://img.shields.io/badge/chat%20retention-zero-2668cf">
</p>

<p align="center">
  <a href="#get-started"><strong>Get started</strong></a> ·
  <a href="#with-your-ai-assistant">Set up with AI</a> ·
  <a href="#model-providers">Model providers</a> ·
  <a href="#pictures-and-comfyui">Pictures</a> ·
  <a href="#documentation">Docs</a>
</p>

<p align="center">
  <img src="docs/images/opening.png" alt="Ephemera start screen showing the model picker and Choose a character button beside a writing desk illustration">
</p>

Ephemera is a self-hosted roleplay chat app. Your character cards, personas,
lorebooks, presets, and settings are encrypted per user on the server, while
chat transcripts stay only in your open browser tab and vanish when you clear,
reload, or close it.

**Memory and photo albums are on by default.** Memory can save summaries and
story details with each character, and albums keep finished pictures from your
chats. You can turn either off per character. See
[Zero chat retention](#zero-chat-retention) for what stays and what disappears.

New libraries include an example character, Friday Abbams, so you can try a
chat right away. Pick a model and start typing, or open Characters to chat
with her or click the pencil button to edit her card.

<p align="center">
  <img src="docs/images/chat.png" alt="Friday Abbams's opening message beside her portrait, with Persona and Sampler controls below the composer">
</p>

## Get started

You need Windows 10 or 11, macOS, or Linux, a current Chromium-based browser
(Chrome, Edge, or Brave on desktop or Android), and an OpenAI-compatible AI
provider (such as OpenRouter, DeepSeek, Groq, Ollama, or LM Studio). An
installation you reach over HTTPS also works in Safari on iPhone, from iOS 27. Setup
installs Bun automatically if it is missing; if Bun is already installed, use
version 1.5 or newer.

### On Windows

Open PowerShell (right-click Start, then choose Terminal) and run:

```powershell
irm https://raw.githubusercontent.com/SneakyShadyLurker/ephemera/main/install.ps1 | iex
```

This installs Bun if needed, downloads Ephemera into `%LOCALAPPDATA%\Ephemera`
(no Git needed), adds Start menu and desktop shortcuts, asks whether to start
Ephemera at sign-in, and runs the setup wizard.

After setup, use the Ephemera shortcut to start the server and open it in your
browser, and run `ephemera update` in any terminal to update. To uninstall,
run `ephemera stop`, copy `data` and `.env` out of `%LOCALAPPDATA%\Ephemera`
if you want to keep your library, then delete that folder, remove it from your
user `Path`, and remove the Start menu, desktop, and Startup shortcuts.

### On macOS and Linux

Requires Git, `ps`, and (if Bun is not installed yet) `curl` and Bash. On
Linux, automatic browser opening uses `xdg-open`.

```sh
git clone https://github.com/SneakyShadyLurker/ephemera.git
cd ephemera
./ephemera setup
```

Setup installs Bun if missing, asks for your model provider and API key, checks
that the provider lists models, lets you pick a starting reply model, builds
the app, and offers to start it. Once running, open `http://localhost:8780`.

### With your AI assistant

Paste this into Claude Code, Codex, or any assistant that can run shell
commands:

```text
Install Ephemera on this computer from https://github.com/SneakyShadyLurker/ephemera.
Clone it and work in the clone. Ask for my provider and starting model ID.
Use the README's "Model providers" table for base URLs. If the provider
requires a key, have me set EPHEMERA_UPSTREAM_API_KEY privately in the launch
environment. Run ./ephemera setup --yes --upstream '<base URL>' --model '<model ID>'
(.\ephemera.cmd on Windows). Use the provider's listed model ID and resolve any setup
error. Never print .env. Finish with the same launcher's doctor command, give me the
address it serves, and remind me to back up EPHEMERA_DATA_KEY from .env.
```

> [!IMPORTANT]
> Back up `EPHEMERA_DATA_KEY` from `.env` (inside your clone, or in
> `%LOCALAPPDATA%\Ephemera` on Windows) in your password manager. Your library
> is encrypted with this key, and nothing can recover your data without it.

### Daily commands

Run these from your clone on macOS or Linux (use `ephemera` on Windows after
the installer, or `.\ephemera.cmd` inside a Windows clone):

| Command | What it does |
|---|---|
| `./ephemera start` | Starts the server in the background (and opens your browser in local mode) |
| `./ephemera stop` | Stops the server after saving all libraries |
| `./ephemera restart` | Restarts the server (needed after editing `.env`) |
| `./ephemera status` | Shows whether it is running, its address, and uptime |
| `./ephemera open` | Opens the running server in your browser |
| `./ephemera update` | Updates to the latest version, rebuilds if needed, and restarts if running |
| `./ephemera doctor` | Checks your setup and reports anything that needs fixing |

Run `./ephemera help` to see all flags. To start new libraries without the
Friday Abbams example character, add `EPHEMERA_STARTER_CHARACTER=off` to
`.env` before creating a library.

### Multiple users or remote access

To share one server or reach it from other devices, run `./ephemera setup` and
choose "Several people, or from other devices". Ephemera will then sit behind
your own authentication proxy (such as SWAG with Authelia) that signs users in
and passes their username.

For a hardened Docker deployment and step-by-step deploy guide, see
[Deployment](docs/ARCHITECTURE.md#deployment) and the
[deploy checklist](docs/ARCHITECTURE.md#deploy-checklist).

## Model providers

Ephemera talks to one OpenAI-compatible API endpoint. `./ephemera setup` writes
these settings to `.env` in your install directory; for Docker, configure
`infra/docker/.env` separately:

```sh
EPHEMERA_UPSTREAM_BASE_URL=https://openrouter.ai/api/v1
EPHEMERA_UPSTREAM_API_KEY=your-key   # leave empty if your local server needs no key
EPHEMERA_DEFAULT_MODEL=vendor/model  # optional: starting reply model for new libraries
```

After editing `.env`, run `./ephemera restart` (or recreate the Docker
container).

Setup presets:

| Provider | Base URL | Key in setup |
|---|---|---|
| OpenRouter | `https://openrouter.ai/api/v1` | Required |
| DeepSeek | `https://api.deepseek.com` | Required |
| Groq | `https://api.groq.com/openai/v1` | Required |
| Mistral | `https://api.mistral.ai/v1` | Required |
| Together AI | `https://api.together.ai/v1` | Required |
| Ollama | `http://<host>:11434/v1` | Optional |
| LM Studio | `http://<host>:1234/v1` | Optional |
| vLLM | `http://<host>:8000/v1` | Optional |
| llama.cpp server | `http://<host>:8080/v1` | Optional |
| CLIProxyAPI | `http://<host>:8317/v1` | Required |

Setup checks the provider's `/models` list without generating a reply. If your
provider is offline, pick "Use it anyway" during setup, or pass `--no-check`
(and optionally `--model`) when using `--yes`. In the app, you can type any
unlisted model ID straight into the picker. If your provider does not report a
model's context window, set it in Settings > Model setup > Context before
chatting (see [Models](docs/PRODUCT.md#models)).

Ephemera sends `prompt_cache_key` and `x-session-affinity` to help providers
reuse cached prompt prefixes unless `EPHEMERA_UPSTREAM_SESSION_CACHE=off`. If a
provider rejects an optional parameter, Ephemera adjusts automatically and
remembers the workaround for that model for 15 minutes.

Cloud and unknown endpoints stop immediately on content refusals. Recognized
local servers retry up to five times within the same request timeout. List
dedicated local hosts in `EPHEMERA_LOCAL_HOSTS` (also matched against model
prefixes on a local gateway) or exact local model IDs behind a proxy in
`EPHEMERA_LOCAL_MODELS`, separated by commas. Known cloud providers always take
precedence. See [Generation flow](docs/GENERATION.md).

Inside Docker, `localhost` refers to the container itself. To reach a provider
running on the host machine, use an address reachable from the container, such
as `host.docker.internal` on Docker Desktop.

## Features

### Chat, lorebooks, and SillyTavern import

Import SillyTavern Character Cards (V2 and V3 PNG or JSON, with embedded
lorebooks), World Info books, and Chat Completion presets. Each import reports
what was kept, converted, or skipped.

Chat supports streaming, swipes, New reply, Continue, Write for me, message
editing, Undo, keyboard shortcuts, and a prompt inspector comparing the next
preview against the last prompt sent. You also get a shared lorebook library
linked to any character, ordered prompt blocks, Author's Note, independent
sampler presets, and macros (`{{char}}`, `{{user}}`, `{{random}}`, `{{pick}}`,
variables, and conditionals).

### Create with AI and AI Rework

Describe a character, group, or scenario and let a model write the card for
your persona. If you only have a mood or rough premise, open Brainstorm to
generate ten ideas and refine them before creating a card. With ComfyUI
configured, you can generate four portraits alongside the card.

<p align="center">
  <img src="docs/images/create-with-ai.png" alt="Create with AI screen showing Subject, Multiple Subjects, and Scenario cards with Brainstorm below">
</p>

On saved characters, AI Rework proposes inline edits with reasons so you can
accept or reject each change before saving. You can also
[rework your whole collection](docs/AUTHORING.md#ai-rework-for-the-whole-collection)
(or a filtered subset), up to three cards at a time.

### Memory and album

Each character has an editable notebook and scene summaries. New chats can
open where the last story left off, and the start page and gallery show active
stories ready to continue. Turn memory off on a character's sheet to pause it,
or use Forget everything to delete that character's notebook, summaries, and
saved opening permanently.

Finished chat pictures (scenes, selected passages, developed photos, and cast
portraits) are saved in the character's album and grouped under their scene
memories so you can browse, caption, or download them after closing the chat.
Turn off Keep pictures on the character sheet or album page to stop saving new
ones.

### 3D figures

View a card's characters in 3D, built from the age, height, weight, build,
face, and hair described on the card. Groups stand side by side at true
relative heights. Figure saves each person's measurements and your adjustments
for reuse. In **Settings > 3D**, choose the default pose, starting view,
figure extraction model and reasoning effort. Rendering runs in your browser
and requires WebGPU. Keep a figure in view while you play under
**Settings > Appearance > Character in chat**. Figures open bare. The training clothes shown here are
available only in development builds.

<p align="center">
  <img src="docs/images/figure.png" alt="Two 3D figures of different heights standing side by side in the sunlit reading room">
</p>

### Cast register and events

When you save a card, Ephemera reads its characters into a cast sheet so chats
start with the right people and starting knowledge already loaded. After
replies, the cast keeper tracks who is present, what they wear, and what they
are doing. Open any record in the cast panel to inspect or correct details.

Events let you add optional story directions scoped to specific characters or
tags, with configurable chance and cooldown.

### Themes and mobile layout

Pick Light, Dark, or Match system across six built-in palettes (Tokyo Night by
default), or create up to three custom palettes. Illustrations match your
palette, animations respect reduced motion, and layouts scale from phones to
wide monitors.

<p align="center">
  <img src="docs/images/phone-chat.png" width="260" alt="Mobile chat layout showing Friday's portrait and opening message">
  <img src="docs/images/appearance.png" width="60%" alt="Appearance settings showing day and night previews for each color palette">
</p>

## Zero chat retention

Messages, drafts, prompts, and replies stay only in your open tab and in server
memory while requests run. Refreshing or closing the tab clears them.

Saved cards, accepted edits, character memory, albums, cast sheets, and figure profiles live
encrypted in your per-user library on the server. **Albums are on by default**
and store only the finished images and metadata, never the prompts or chat
messages behind them.

See Settings > What is kept or the
[data table](docs/PRODUCT.md#what-persists-and-what-vanishes) for details.
Model providers, image backends, and browsers have their own retention
behavior. Operators should follow the
[retention rules](docs/PRINCIPLES.md#1-zero-retention) and
[deployment checks](docs/ARCHITECTURE.md#deployment-checks).

## Pictures and ComfyUI

Image generation is optional. Ephemera can paint character portraits, scene
pictures, selected passages, developed chat photos, and cast portraits using
ComfyUI or [Atelier](#sister-project-atelier).

To turn on pictures for a local install:

1. Add your ComfyUI server origin to `.env`:
   ```sh
   COMFYUI_ALLOWED_ORIGINS=http://localhost:8188
   ```
   If your ComfyUI server requires a bearer token (`COMFYUI_API_KEY`), it must
   use `https://` (HTTP is refused when a bearer token is set). The same token
   is sent to every origin listed in `COMFYUI_ALLOWED_ORIGINS`, so list only
   trusted servers. Set `COMFYUI_CA_FILE` only if the server uses a private or
   custom CA certificate.
2. Run `./ephemera restart`.
3. Open Settings > Pictures in the app and save your ComfyUI address.

Ephemera includes a MiniMax H3 Image workflow out of the box. You can also
import personal ComfyUI workflows in Settings > Pictures or mount shared ones
via `EPHEMERA_WORKFLOWS_DIR`. See [Image workflows](docs/CREATION.md#image-workflows)
for node and retention requirements.

### Sister project: Atelier

[Atelier](https://github.com/SneakyShadyLurker/atelier-studio) is an optional
self-hosted image and video studio. It provides a hardened private ComfyUI
worker that supports in-memory face references for scenes, and it can send a
finished image straight to Ephemera to create and save a character card with
that portrait.

## Development

To run the dev server from a clone:

1. Run `bun install`.
2. Create a root `.env` from `.env.example` (or run `./ephemera setup --no-start`
   to generate keys), making sure it sets `EPHEMERA_UPSTREAM_BASE_URL`,
   `EPHEMERA_PROXY_KEY`, `EPHEMERA_DATA_KEY`, and
   `EPHEMERA_ORIGIN=http://localhost:5173`.
3. Stop any running launcher server (`./ephemera stop`) to free port `8790`.
4. Run `bun run dev` and open `http://localhost:5173`.

Vite proxies `/api` using the root `.env` and signs you in as `dev` (override
with `EPHEMERA_DEV_USER`). The launcher's
[local gateway](docs/ARCHITECTURE.md#local-gateway) overrides `EPHEMERA_ORIGIN`
at runtime, so keeping `http://localhost:5173` in root `.env` works for both.
Keep any shared production proxy config separate.

Tests and checks:

```sh
bun run test:affected  # checks, unit tests and browser specs your changes call for
bun run e2e:browsers   # install Chromium once and after Playwright upgrades
bun run check          # typecheck, lint, all unit tests, and persistence audit
bun run test:e2e       # full Playwright browser and retention suite
```

See [Tests](docs/ARCHITECTURE.md#tests) for focused runs and what earns a test.

## Documentation

[Browse by task](docs/README.md) · [Product guide](docs/PRODUCT.md) ·
[Authoring characters](docs/AUTHORING.md) · [Principles](docs/PRINCIPLES.md) ·
[Architecture & deployment](docs/ARCHITECTURE.md)

## License

[GNU AGPL v3.0 only](LICENSE). Ephemera is meant for adults; operators decide
who they admit.
