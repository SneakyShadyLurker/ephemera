<p align="center">
  <img src="apps/web/public/favicon.svg" width="96" height="96" alt="Ephemera">
</p>

<h1 align="center">Ephemera</h1>

<p align="center">
  <strong>Self-hosted roleplay chat with a private character library.</strong><br>
  Bring your SillyTavern cards. Close the tab to clear the conversation.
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
  <img src="docs/images/opening.png" alt="An engraved writing desk beside the model picker and the option to choose a character">
</p>

Pick a reply model, then write the first line or choose a character. By
default, new libraries include Friday Abbams and her portrait. In Characters,
select her name or portrait to chat, or use the pencil to edit her card.

Ephemera saves your library and settings encrypted per user. It keeps no
chat transcript. **Memory is on by default.** It can save details and phrases
from a conversation. [What stays and what vanishes](#zero-chat-retention)
explains the difference.

<p align="center">
  <img src="docs/images/chat.png" alt="Friday Abbams’s opening message beside her portrait, with Persona and Sampler below the writing field">
</p>

## Highlights

### Create with AI

Describe a character, group or scenario. If you only have a mood in mind,
choose Brainstorm and pick from ten ideas. The model writes a card for the
persona you play. With an image backend, you can also generate portraits.

<p align="center">
  <img src="docs/images/create-with-ai.png" alt="Create with AI: engraved illustrations for Subject, Multiple Subjects and Scenario, with Brainstorm below">
</p>

### AI Rework

Describe what should change and review each suggested edit before saving.
You can [rework a collection](docs/AUTHORING.md#ai-rework-for-the-whole-collection)
or filter it first. Each selected card gets its own model call, up to three
at a time.

### Memory

Each character has an editable notebook and scene summaries. A new chat can
open where the last one ended, and the start page and the gallery show which
stories wait. Turn memory off to pause it for that character.
**Forget everything** permanently deletes that character’s notebook,
memories and next opening.

### Album

Pictures from your chats stay with the character. Each one is kept as it is
finished and grouped under the memory of its scene, ready to open, caption and
browse long after the chat is gone. **Keep pictures** turns this off for a character.

### Figures

See the people of a card in 3D: lifelike bodies built from the age, height,
weight, build and looks the card gives them, side by side at true sizes for a
group. They are calculated in your browser when you open one, and need WebGPU.

<p align="center">
  <img src="docs/images/figure.png" alt="Two people of one card as 3D figures standing side by side, with the values each is built from">
</p>

### Cast register

A card is read once when you save it, so a chat opens with its people in
place and their records showing what your persona would know. After a reply,
the keeper tracks who is present, what they’re wearing and what they’re
doing. Open a record in the cast panel to look someone up or correct a
detail.

### Events

Give the story a direction, choose which characters it applies to and set
how often it can happen.

### Phones and themes

Choose light, dark or the system setting. Each of six palettes, including
the default Tokyo Night, previews both schemes. You can create three more.
The illustrations follow your palette and animations respect reduced motion.

<p align="center">
  <img src="docs/images/phone-chat.png" width="260" alt="Friday’s portrait beside a crescent moon and stars above her greeting on a phone">
  <img src="docs/images/appearance.png" width="60%" alt="Appearance settings with day and night previews for each palette">
</p>

## Also included

- **SillyTavern import**: Character Card V2 and V3 from PNG or JSON with
  embedded lorebooks, World Info books and Chat Completion presets, with a
  report of what was kept, changed or left out
- **Chat**: streaming, swipes, New reply, Continue, Write for me, message
  editing, undo and a prompt inspector with preview and last sent views
- **Lorebooks and presets**: a lorebook library linked to any character,
  ordered prompt blocks, an Author's Note, independent sampler presets and a
  macro engine for `{{char}}`, `{{user}}` and more
- **Pictures**: portraits, and pictures of a scene, a selected passage or
  someone of the cast, through ComfyUI or [Atelier](https://github.com/SneakyShadyLurker/atelier-studio), with
  your own ComfyUI workflows imported in Settings or mounted on the server

## Zero chat retention

Messages, drafts, assembled prompts and replies stay in the open tab between
requests. Refreshing or closing it clears them. Ephemera processes requests in
server memory. Saved cards, accepted edits, character memory, albums and cast
sheets belong to your encrypted library. **The album is on by default** and
keeps finished pictures, never the prompts or messages behind them.

See **Settings > What is kept** or the [data table](docs/PRODUCT.md#what-persists-and-what-vanishes).
Your model provider, image backend and browser may retain data independently.
Operators should follow the [retention rules](docs/PRINCIPLES.md#1-zero-retention)
and [deployment checks](docs/ARCHITECTURE.md#deployment-checks).

## Get started

Run the server on Windows 10 or 11, macOS or Linux. Use a current Chromium
browser on desktop or Android and an OpenAI-compatible model provider. The clone
instructions require Git. On macOS or Linux, the launcher uses `ps`, and
installing Bun requires curl and Bash. On Linux, automatic browser launch uses
`xdg-open`. If Bun is already installed, use version 1.5 or newer.

### With your AI assistant

Paste this into Claude Code, Codex or any assistant that can run commands:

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

Stop any launcher server in the clone to free the API port. Set
`EPHEMERA_ORIGIN=http://localhost:5173` for development, run `bun run dev`
and open that exact address. Vite uses the root `.env` and the `dev` library
unless you set `EPHEMERA_DEV_USER`. The [local gateway](docs/ARCHITECTURE.md#local-gateway)
sets its own origin at runtime. Keep any shared proxy’s origin separate.

Run `bun run check` before merging. Install Chromium with
`bun run e2e:browsers` once and after Playwright upgrades. Use
`bun run test:e2e` for the full browser suite or
[`bun run test:affected`](docs/ARCHITECTURE.md#affected-tests) for a change.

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
Setup checks the provider’s `/models` list without generating a reply.
If the provider is offline, choose Use it anyway or pass `--no-check` with
`--model` for noninteractive setup. In the app, type an unlisted model ID
directly into the picker. Catalog metadata varies by server and model. If
the context window is missing, set it in **Settings > Model setup > Context**
before chatting. See [Models](docs/PRODUCT.md#models) for limits and overrides.

The setup wizard offers these presets. Optional keys depend on how you run
the server.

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

Ephemera sends `prompt_cache_key` and `x-session-affinity` for related
requests unless `EPHEMERA_UPSTREAM_SESSION_CACHE=off`. A shared key helps
a provider reuse a prompt prefix. Check its reported cached tokens to
confirm a hit.
If a provider rejects an optional field, Ephemera remembers a successful
adjustment for that model for 15 minutes.

A content refusal stops the call immediately on cloud and unknown targets.
Local models can retry up to five times within the original deadline.
List dedicated local inference hosts in `EPHEMERA_LOCAL_HOSTS`. These
names also identify local model prefixes on a local gateway. If a proxy
hides the target, list the exact local model ID in `EPHEMERA_LOCAL_MODELS`.
Separate entries with commas. Recognized cloud providers take precedence.
See [Generation flow](docs/GENERATION.md)
for how Ephemera handles interrupted replies and provider errors.

Inside the container, `localhost` is the container itself. For a
provider running on the host, set `EPHEMERA_UPSTREAM_BASE_URL` to an address
the container can reach. On Docker Desktop, use `host.docker.internal` with the
provider's port and API path.

## Sister project: Atelier

[Atelier](https://github.com/SneakyShadyLurker/atelier-studio) is an optional,
self-hosted image and video studio. It can supply portraits and scene pictures.
Sending a finished image from Atelier to Ephemera creates and saves a character
card with that portrait.

## Documentation

[Browse by task](docs/README.md) · [Product](docs/PRODUCT.md) · [Principles](docs/PRINCIPLES.md) ·
[Architecture](docs/ARCHITECTURE.md)

## License

[GNU AGPL v3.0 only](LICENSE). Ephemera is meant for adults; operators decide
who they admit.
