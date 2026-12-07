<p align="center">
  <img src="apps/web/public/favicon.svg" width="96" height="96" alt="Ephemera">
</p>

<h1 align="center">Ephemera</h1>

<p align="center">
  <strong>A modern, opinionated roleplay interface where your characters stay and your conversations don't.</strong><br>
  Bring your SillyTavern cards. Every chat vanishes when you close the tab.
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
  <a href="#sister-project-atelier">Sister project: Atelier</a>
</p>

<p align="center">
  <img src="docs/images/chat.png" alt="A chat with Friday Abbams in Tokyo Night, dark: her portrait and live cast entry on the left, a streamed reply with scene, actions and dialogue on the right">
</p>

Ephemera is a self-hosted roleplay chat that makes the choices for you: cards
written for models, one formatting language, memory and story events that work
without tuning. Your characters, personas, lorebooks and presets are saved and
encrypted per user. Your conversations never touch a disk.

- **Opinionated.** It ships with defaults that work, so there is little to
  tune. Replies arrive in one consistent format of scene, actions and speech,
  and a keeper tracks who is present and what they wear.
- **Fully featured.** AI card creation and rework, memory, story events,
  lorebooks, presets, SillyTavern import, pictures, themes and a phone layout,
  all in one interface.
- **Private by design.** Chats live in the open tab and nowhere else. What is
  saved is encrypted per user on your own server. The browser loads nothing
  from third parties, and the server talks only to the model upstream and image
  backend you configure.

The screenshots show the real interface. Chats and AI Rework use real model
output with the bundled example character, Friday Abbams.

## Highlights

### ✦ Create with AI
Describe a character, a group or a whole scenario in a few words, or let it
brainstorm ten ideas from a mood and pick one. The model writes a complete
card, consistent with the persona you play, and paints portrait candidates
when an image backend is connected.

<p align="center">
  <img src="docs/images/create-with-ai.png" alt="Create with AI: engraved illustrations for Subject, Multiple Subjects and Scenario, with Brainstorm below">
</p>

### ✦ AI Rework
Tell the model what should change in an existing card. Its edits arrive as
tracked changes, each with a reason, for you to accept or reject one by one.
From Characters, one request reworks every card, or the ones your search and
tags show, with the same review per card before anything is saved.

<p align="center">
  <img src="docs/images/ai-rework.png" alt="AI Rework on Friday Abbams: proposed edits marked inline with reasons, and Discard and Apply controls below">
</p>

### ✦ Memory
Characters remember. An editable notebook of where the story stands, memories
of what happened and the next chat's opening carry over, saved encrypted as
character data. The turns themselves are never saved. On by default, switchable
per character.

<p align="center">
  <img src="docs/images/memory.png" alt="Friday Abbams's memory: the current situation, the opening of the next chat, relationships and facts, all written from the chat">
</p>

### ✦ Cast register
After a completed reply, a keeper updates the cast register with each person's
mood, outfit, position and activity. Open a record from the cast panel to read
or correct it, so outfits, positions and names stay consistent.

<p align="center">
  <img src="docs/images/cast.png" alt="Friday Abbams's cast record open over the chat: her current activity, mood, outfit, position and personality">
</p>

### ✦ Events
One-line story directions that fire by chance, with cooldowns and scopes, so
scenes keep moving without you steering every turn.

### ✦ Phones and themes
Layouts built for phones, tablets and desktops, in light and dark themes and
six palettes, Tokyo Night by default, with custom palettes of your own.
Engraved illustrations take your palette's colours in both themes. While a
reply is being written, light travels around the portrait's frame. On phones,
or without a portrait, it follows the line after the character's name. Motion
follows your system's reduced-motion preference.

Here the next chat with Friday opens where the last one left off, the morning
after.

<p align="center">
  <img src="docs/images/phone-memory-opening.png" width="300" alt="A phone in the light theme: a new chat with Friday opens on the memory's opening, the next morning at her home">
  &nbsp;&nbsp;
  <img src="docs/images/phone-chat.png" width="300" alt="A phone in the light theme: Friday discusses croissants and fundraiser plans, with a compact portrait header above the story">
</p>

## Also included

- **SillyTavern import**: Character Card V2 and V3 from PNG or JSON with
  embedded lorebooks, World Info books and Chat Completion presets, with a
  report of what was kept, changed or left out
- **Chat**: streaming, swipes, regenerate, continue, impersonate, edits with
  undo, and a prompt inspector that shows exactly what was sent
- **Lorebooks and presets**: a lorebook library linked to any character,
  ordered prompt blocks, an Author's Note, independent sampler presets and a
  macro engine for `{{char}}`, `{{user}}` and more
- **Pictures**: portraits and scene pictures through ComfyUI or [Atelier](https://github.com/SneakyShadyLurker/atelier-studio), with
  your own ComfyUI workflows imported in Settings or mounted on the server
- **An example character**: one card ships with the server, Friday Abbams with
  her portrait, so a new library has someone to talk to from the first visit

## Zero chat retention

Chat messages, drafts, assembled prompts and replies live only in the open tab
and, for one request, in server memory. Cards you keep, reworks you apply and
character memory become saved, encrypted character data. Automated tests scan
the browser and test server; your model provider and image backend need the
settings in [retention rules](docs/PRINCIPLES.md#1-zero-retention), such as
request logging off, and operators check their deployed services separately
with the [deployment checks](docs/ARCHITECTURE.md#deployment-checks).

<p align="center">
  <img src="docs/images/what-is-kept.png" alt="Settings, What is kept: characters, personas, presets, settings, memories and cast sheets stay on the server; messages, drafts, replies, the chat's cast and scene pictures are not saved">
</p>

Settings > What is kept lists the same split inside the app.

## Get started

Run the server on Windows 10 or 11, macOS or Linux. Use a current Chromium
browser on desktop or Android and an OpenAI-compatible model provider. The clone
instructions require Git. On macOS or Linux, the launcher uses `ps`, and
installing Bun requires curl and Bash. On Linux, automatic browser launch uses
`xdg-open`. If Bun is already installed, use version 1.4 or newer.

### With your AI assistant

Paste this into Claude Code, Codex or any assistant that can run commands:

```text
Install Ephemera on this computer from https://github.com/SneakyShadyLurker/ephemera.
Clone it and work in the clone. Ask for my provider and starting model ID (base URLs are
in the README's "Model providers" table; local servers need no key). If the provider
requires a key, have me set EPHEMERA_UPSTREAM_API_KEY privately in the launch
environment. Run ./ephemera setup --yes --upstream '<base URL>' --model '<model ID>'
(.\ephemera.cmd on Windows). Use the provider's listed model ID and resolve any setup
error. Never print .env. Finish with the same launcher's doctor command, give me the
address it serves, and remind me to back up EPHEMERA_DATA_KEY from .env.
```

### On Windows

Open PowerShell (right-click Start, then Terminal) and paste:

```powershell
irm https://raw.githubusercontent.com/SneakyShadyLurker/ephemera/main/install.ps1 | iex
```

It installs everything into your user account, adds an Ephemera shortcut
to the Start menu and the desktop, asks whether to start Ephemera when you
sign in, and runs the setup below. Afterwards the shortcut starts Ephemera
and opens it, and `ephemera update` in any terminal updates it. Your
settings and library live in `%LOCALAPPDATA%\Ephemera`. To uninstall, run `ephemera stop`. To keep your library, first copy its data
directory and `.env` somewhere private. Delete the install folder, remove its
entry from your user `Path`, and remove the Start menu, desktop and any Startup
shortcut.

### On macOS and Linux

```sh
git clone https://github.com/SneakyShadyLurker/ephemera.git
cd ephemera
./ephemera setup
```

Setup installs Bun if it is missing, asks for your model provider and key,
checks that the provider lists models, lets you pick the model chats start
with, builds the app and offers to start it. The default local address is
`http://localhost:8780`. From then on:

| Command | Does |
|---|---|
| `./ephemera start` | Starts in the background and opens a local install in your browser |
| `./ephemera stop` | Stops, saving your library first |
| `./ephemera status` | Shows whether it runs, where and since when |
| `./ephemera update` | Updates this copy, rebuilds as needed and restarts it if it was running |
| `./ephemera doctor` | Checks the setup and says what to fix |

On Windows, use `ephemera` after the installer, or `.\ephemera.cmd` from the
clone in PowerShell. `./ephemera help` lists the rest. Each new library starts
with the example character; delete her like any card, or set
`EPHEMERA_STARTER_CHARACTER=off` in `.env` before creating a library to start
without a character.

> [!IMPORTANT]
> Your library is encrypted under `EPHEMERA_DATA_KEY` in `.env` (in the clone, or
> in `%LOCALAPPDATA%\Ephemera` after the Windows installer). Copy it into your
> password manager: without it, nothing can open your library again.

### For several people

To share one server, or reach it from other devices, run `./ephemera
setup` and choose "Several people, or from other devices". Ephemera then
waits behind a trusted authentication proxy of yours that signs people in
and passes their username (for example SWAG with Authelia). The hardened
container and its [deploy checklist](docs/ARCHITECTURE.md#deploy-checklist) are
in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#deployment).

### Development

If setup started the local server, stop it with the launcher (`./ephemera stop`
in a Unix clone) first to free the API port. Development uses the `dev` library
unless you set `EPHEMERA_DEV_USER`. `bun run dev` serves the app with live
reload at `http://localhost:5173`
from the same `.env`. `bun run check` runs typecheck, lint, unit tests and
the persistence audit; `bun run test:e2e` runs the Playwright flows and
retention scans in Chromium, which `bun run e2e:browsers` installs once and
again after a Playwright update.

## Model providers

Ephemera talks to one OpenAI-compatible upstream. `./ephemera setup` writes the
server's model provider to `.env` in the install home. For Docker, configure
`infra/docker/.env` separately:

```sh
EPHEMERA_UPSTREAM_BASE_URL=https://openrouter.ai/api/v1
EPHEMERA_UPSTREAM_API_KEY=your-key   # leave empty for a local server without one
EPHEMERA_DEFAULT_MODEL=vendor/model  # optional: the model new libraries start with
```

After an edit, run `./ephemera restart` for a launcher install or recreate the
container using the [deploy checklist](docs/ARCHITECTURE.md#deploy-checklist).
The model list comes from the provider's `/models`, and the app's text-model
pickers also accept an unlisted model ID. Setup checks the provider's plain
model list, without generating a reply. If your server is offline, choose Use it
anyway, or pass `--no-check` with `--model` for noninteractive setup. Where the
provider reports a model's context window, reasoning levels or image input,
Ephemera uses them; where it does not, set the window in Settings > Model setup,
under Context, before chatting with that model.

| Provider | Base URL | Key | Context windows reported |
|---|---|---|---|
| OpenRouter | `https://openrouter.ai/api/v1` | Required | Yes |
| DeepSeek | `https://api.deepseek.com` | Required | Yes |
| Groq | `https://api.groq.com/openai/v1` | Required | Yes |
| Mistral | `https://api.mistral.ai/v1` | Required | Yes |
| Together AI | `https://api.together.ai/v1` | Required | Yes |
| vLLM | `http://<host>:8000/v1` | Only if started with one | Yes |
| llama.cpp server | `http://<host>:8080/v1` | Only if started with one | No |
| Ollama | `http://<host>:11434/v1` | None | No |
| LM Studio | `http://<host>:1234/v1` | Only if enabled | No |
| CLIProxyAPI | `http://<host>:8317/v1` | One of its client keys | Yes |

Chats send `prompt_cache_key` and `x-session-affinity` unless
`EPHEMERA_UPSTREAM_SESSION_CACHE=off`. A 400 or 422 naming a refused cache key,
output cap or usage request triggers a retry without it. After a successful
retry, the server omits a refused cache key or usage request until restart. It
tries the output cap again on the next call. Unreported token counts stay
unknown. Inside the container, `localhost` is the container itself: for a
provider running on the host, set `EPHEMERA_UPSTREAM_BASE_URL` to an address
the container can reach. On Docker Desktop, use `host.docker.internal` with the
provider's port and API path.

## Sister project: Atelier

**[Atelier](https://github.com/SneakyShadyLurker/atelier-studio)** is a
self-hosted image and video studio from the same author, also AGPL and built
on Bun. One prompt box reaches cloud, bring-your-own-key and local ComfyUI
models, and your images stay yours.

The two apps run independently and work well together:

- **Pictures in chat**: Ephemera can use Atelier as its image backend for
  portraits and scene pictures.
- **Image to card**: an optional action on a finished Atelier image sends it
  to Ephemera, which writes a character card from it.

Neither app needs the other.

## Documentation

[Product](docs/PRODUCT.md) · [Principles](docs/PRINCIPLES.md) ·
[Architecture](docs/ARCHITECTURE.md)

## License

[GNU AGPL v3.0 only](LICENSE). Ephemera is meant for adults; operators decide
who they admit.
