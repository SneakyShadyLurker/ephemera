<p align="center">
  <img src="apps/web/public/favicon.svg" width="72" height="72" alt="Ephemera">
</p>

<h1 align="center">Ephemera</h1>

<p align="center">
  <strong>Self-hosted AI roleplay that can remember your story without storing chat logs.</strong>
</p>

<p align="center">
  <a href="#get-started"><strong>Get started</strong></a> ·
  <a href="#set-up-with-ai">Set up with AI</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#model-providers">Model providers</a> ·
  <a href="#pictures-and-comfyui">Pictures</a> ·
  <a href="#documentation">Docs</a>
</p>

<p align="center">
  <img src="docs/images/chat.png" alt="Illustrative Friday Abbams story recap showing her portrait, Previously summary, Still open thread, rooftop opening, and Your story so far">
</p>

Picture a night at The Flamingo Lounge rooftop where someone swapped the VIP
guest list on Friday Abbams's clipboard. Bartender Marco saw a guest in cream
linen near Cabana Four, and Friday does not know about that guest yet.

Connect an OpenAI-compatible cloud or local model, and Ephemera tracks your
cast, updates story memory, and builds each prompt with no plugins or manual
character tracking. Accuracy still depends on your model.

Your library and story memory stay encrypted on your server.
[Memory](#storage-and-privacy) can preserve phrases from chats.

## How it works

**Three features are on by default.**

### Track the cast and who knows what

After each completed reply, Ephemera tracks who is present, what they wear,
what they are doing, and who knows what. Each alternate reply keeps its own
cast snapshot.

Only introduced female characters appear in the cast panel for inline
corrections (touch users press **Correct details** first). Everyone else,
including Marco, is still tracked for narration.

### Keep editable story memory

As a long chat unfolds, Ephemera automatically writes scene summaries and
updates an editable notebook of facts, relationships, and open threads.
Relevant past scenes and pinned memories return to the prompt when they matter.

In this example, you returned to Friday on the roof at 18:30 with your
recap and open thread waiting.

To keep a story on exit, pick **More > Clear chat > Remember and clear** when
offered. Unremembered turns disappear on reload or close.

### Assemble prompts automatically

A four-block default prompt preset and Author's Note cover game-master pacing,
NPC agency, physical consequences, and reply formatting. Before each reply,
Ephemera builds the prompt from cast notes, recalls matching memories, folds
old turns as context fills, selects matching lore, and trims history in stable
chunks to help cache reuse.

Open **More > Prompt** to compare the last prompt sent beside the next preview,
spot cache-reuse boundaries, check lorebook triggers and cast blocks, and read
session token counts by purpose.

**Manage helper calls and cost**

Cast and memory updates make extra helper calls using your reply model by
default, which can add to metered API costs. Pick cheaper models, tune
reasoning, run cast every two replies, or turn cast off in
**Settings > Memory & cast**.

You can pause **Memory** per character on its sheet or the **Memory** screen.
To permanently erase a character's story memory, use
**Memory actions > Forget everything** (three dots) on the **Memory** screen.
Pictures stay in the character's **Album**.

Any cloud provider you connect still sees what you send under its own policies
([Storage and privacy](#storage-and-privacy),
[Memory](docs/PRODUCT.md#memory), [Cast](docs/PRODUCT.md#cast)).

## Play, create, and import

In chat, swipe through alternate greetings or replies, extend turns with
**Continue**, or click **Write for me** when you want the model to draft your
next message. Moving between screens keeps your active chat open until you
clear, reload, or close the tab.

Authoring tools run only when you ask. Open **Characters > Create with AI** to
draft a card, or click **Change** to pick **Subject**, **Multiple Subjects**,
or **Scenario**. You can also start in **Brainstorm** with a mood to refine ten
ideas (like "keep 3 and 7, make the rest darker") before building a card and
optional ComfyUI portraits.

<p align="center">
  <img src="docs/images/create-with-ai.png" alt="Create with AI showing Subject, Multiple Subjects, and Scenario cards above Brainstorm">
</p>

On saved cards, [**AI Rework**](docs/AUTHORING.md#ai-rework) streams edits
inline with reasons so you can keep or reject each change before clicking
**Apply**, whether tightening prose or cleaning up imported SillyTavern blocks.

[Collection rework](docs/AUTHORING.md#ai-rework-for-the-whole-collection) runs one
instruction across your library or a filtered subset, up to three cards at a time
(like "Write every height in centimetres"), with inline review before **Apply**.

Import SillyTavern V2 and V3 cards (PNG or JSON with embedded lorebooks), World
Info, and Chat Completion presets with an import report of what was kept,
converted, or skipped. Exports use native Ephemera files.

## Built for long reading

Ephemera is built for comfortable reading on phones and wide screens.
Switch between **Light**, **Dark**, or **Match system** across six day-and-night
palettes (**Tokyo Night** by default), or make up to three custom palettes.
Turn on **Atmosphere** to tint surfaces gently from the active portrait,
with reduced-motion support.

Choose portrait, 3D figure, or both in
**Settings > Appearance > Character in chat**.

<p align="center">
  <img src="docs/images/phone-chat.png" width="25%" alt="Mobile chat showing Friday Abbams's portrait, Location header, original greeting, and composer">
  <img src="docs/images/appearance.png" width="62%" alt="Appearance settings showing Theme, six day-and-night palettes with Tokyo Night selected, Character in chat, and Atmosphere">
</p>

## Get started

Ephemera does not include an AI model. Before installing, choose one of two
OpenAI-compatible routes.

- **A cloud API account** with an API key (such as OpenRouter, DeepSeek, Groq,
  Mistral, or Together AI).
- **A local model server** already running on your computer with a chat model
  downloaded (such as Ollama or LM Studio).

  The example character Friday Abbams and the built-in instructions will
  not fit a 4,096-token window. Raise the context in your local server first.
  Try 32,768 tokens if your model and hardware allow. Larger contexts use more
  memory. In Ollama, use the app settings
  [context length](https://docs.ollama.com/context-length) slider and check
  the `CONTEXT` column of `ollama ps` with a model loaded.

You need Windows 10 or 11, macOS, or Linux, plus a current Chromium desktop
browser (Chrome, Edge, or Brave). Setup installs Bun automatically if missing
(version 1.5 or newer).

### Windows

Open PowerShell (right-click **Start**, choose **Terminal**) and run this
command.

```powershell
irm https://raw.githubusercontent.com/SneakyShadyLurker/ephemera/main/install.ps1 | iex
```

This installs Bun if needed and unpacks Ephemera to `%LOCALAPPDATA%\Ephemera`
with no Git required. It adds Start menu, desktop, and optional autostart
shortcuts plus the `ephemera` command for new terminals, then starts setup.
Use the shortcut afterward, or run `ephemera start` in a new terminal
(`.\ephemera.cmd start` in a Windows clone).

### macOS and Linux

Open a terminal and run these commands. You need Git and `ps`. Auto-installing
Bun also needs Bash and `curl`, plus `unzip` on Linux (`xdg-open` is optional
on Linux to open your browser).

```sh
git clone https://github.com/SneakyShadyLurker/ephemera.git
cd ephemera
./ephemera setup
```

### Setup wizard and first chat

1. Pick **Just me, on this computer** for local mode (no sign-in screen, so
   local accounts and programs on your computer can open it), then accept or
   change your library name and port (default `8780`).
2. Select a provider and confirm the suggested **Base URL**. Enter a key if needed.
   For example, pick **Ollama** on this computer, leave
   `http://localhost:11434/v1` as is, and skip the API key if your server has
   none.
3. Setup checks `/models` without generating a reply. Pick a starting model,
   or choose later in the app.
4. Say yes to **Start Ephemera now?** Setup builds and opens
   `http://localhost:8780` (default).
5. Choose a model if you deferred it. Click **Choose a character**, pick
   **Friday Abbams**, and send a message. Saved stories also appear under
   **Pick up a story**.

<p align="center">
  <img src="docs/images/opening.png" alt="Start screen with writing desk illustration, model picker, Choose a character button, and Pick up a story for Friday Abbams">
</p>

If you see **Context window unknown**, click **Set a context window**. Enter
the tokens your server actually allocates for a local model (not the advertised
maximum), or your provider's limit for the model if hosted, and return to chat.

For connection or startup issues, run `./ephemera doctor` (`ephemera doctor`
in a new Windows terminal, or `.\ephemera.cmd doctor` in a Windows clone).

> [!IMPORTANT]
> Back up `EPHEMERA_DATA_KEY` from `.env` (in your clone, or
> `%LOCALAPPDATA%\Ephemera` on Windows) in a password manager. Your library is
> encrypted with this key and cannot be recovered if lost. Back up `data`
> separately while stopped (`./ephemera stop` or `ephemera stop`).

### Set up with AI

<details>
<summary><strong>Copy the prompt for Claude Code, Codex, or another shell assistant</strong></summary>

```text
Install Ephemera from https://github.com/SneakyShadyLurker/ephemera in a local clone.
Ask for my provider and starting model ID, using the README's "Model providers" table
for base URLs. If a key is required, have me set EPHEMERA_UPSTREAM_API_KEY privately in
the launch environment instead of pasting it in chat. Run
./ephemera setup --yes --upstream "<base URL>" --model "<model ID>" on macOS or Linux,
or .\ephemera.cmd setup --yes --upstream "<base URL>" --model "<model ID>" on Windows.
Use the provider's listed model ID, resolve any setup error, and never print .env.
Finish with ./ephemera doctor (or .\ephemera.cmd doctor on Windows), report the served
address, and remind me to back up EPHEMERA_DATA_KEY from .env.
```

</details>

<details>
<summary><strong>Daily commands, updates, and Windows uninstall</strong></summary>

Use `./ephemera` on macOS and Linux, `ephemera` after the Windows installer, or
`.\ephemera.cmd` in a Windows clone (`./ephemera help` lists all flags).

| Command | What it does |
|---|---|
| `./ephemera start` | Starts in the background and opens your browser in local mode |
| `./ephemera stop` | Stops after saving all libraries |
| `./ephemera restart` | Restarts after editing `.env` |
| `./ephemera status` | Shows running state, address, and uptime |
| `./ephemera open` | Opens the running server in your browser |
| `./ephemera update` | Updates, rebuilds if needed, and restarts if running |
| `./ephemera doctor` | Checks your setup and reports anything to fix |

To uninstall on Windows, run `ephemera stop`, copy `data` and `.env` out of
`%LOCALAPPDATA%\Ephemera` if needed, then remove that folder, its user `Path`
entry, and its shortcuts.

</details>

<details>
<summary><strong>Phone access, multiple users, and Docker</strong></summary>

Local mode listens only on your computer with no sign-in, so other local
accounts and programs on that machine must be trusted. For phones or multiple
users, run setup and pick **Several people, or from other devices** behind your
own HTTPS authentication proxy (such as SWAG with Authelia). Each admitted user
gets a separate encrypted library.

Mobile access requires HTTPS through your proxy on Android Chromium or iPhone
Safari (iOS 27+, in Safari or as a Home Screen app). See
[Deployment](docs/ARCHITECTURE.md#deployment) and the
[deploy checklist](docs/ARCHITECTURE.md#deploy-checklist) for Docker.

</details>

## Model providers

Setup already configures `.env`. To edit `.env` (or `infra/docker/.env`) manually,
update `EPHEMERA_UPSTREAM_BASE_URL`, `EPHEMERA_UPSTREAM_API_KEY`, and optional
`EPHEMERA_DEFAULT_MODEL`. Restart after editing `.env` (`./ephemera restart`, `ephemera restart` on
Windows, or recreate the container).

Replace `<host>` with `localhost` for this machine. Inside Docker, `localhost`
is the container itself, so use a host-reachable address like `host.docker.internal`.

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

Choose **Use it anyway** if a local server is offline.
Pass `--no-check` (and optional `--model`) with `--yes` for offline servers,
type unlisted model IDs straight into the picker, and set missing context
windows in **Settings > Model setup > Context**
([Models](docs/PRODUCT.md#models), [Generation flow](docs/GENERATION.md)).

## Optional 3D figures

**Figure** renders locally in WebGPU from adult card details. Groups stand
at their relative heights in an animated **Idle** loop. Turn and touch a
figure, choose a gesture, or let a character wave as they say hello in chat.

Extracting measurements from a card may use your configured model
(**Settings > 3D**). Customize hair, eyes, makeup, accessories, anatomy,
and posture. **Reconstruct face** uses the card portrait and up to four
extra photos. It runs locally in WebAssembly without spending model tokens.

Release figures open bare. The dark training clothes below appear only
in development builds ([Figure](docs/PRODUCT.md#figure),
[3D figures](docs/FIGURE.md)).

<p align="center">
  <img src="docs/images/figure.png" alt="Two 3D figures of different heights standing in a sunlit reading room wearing dark development training clothes">
</p>

## Pictures and ComfyUI

Optional ComfyUI or [Atelier](#atelier) can generate character portraits and
chat pictures such as POV scenes, selected passages, developed chat photos, and
cast portraits. Generated character portraits are saved only when you keep a
new card or click **Use as portrait**. Finished chat pictures save to the
character's **Album** by default without prompts or chat text (toggle
**Keep pictures** off per character to stop saving new ones).

1. Add `COMFYUI_ALLOWED_ORIGINS=http://localhost:8188` to `.env`.
2. Restart Ephemera (`./ephemera restart` or `ephemera restart`).
3. Open **Settings > Pictures** and save your ComfyUI address.

Bearer tokens (`COMFYUI_API_KEY`) require `https://` (plain HTTP is refused
when a key is set) and go to every origin in `COMFYUI_ALLOWED_ORIGINS`, so list
only servers you trust. Set `COMFYUI_CA_FILE` only for a private CA
certificate.

Ephemera includes a built-in MiniMax H3 Image workflow. You must supply its
required models and nodes on ComfyUI. Import personal
workflows in **Settings > Pictures** or mount shared ones via
`EPHEMERA_WORKFLOWS_DIR` ([Image workflows](docs/CREATION.md#image-workflows)).

### Atelier

[Atelier](https://github.com/SneakyShadyLurker/atelier-studio) adds an optional
hardened ComfyUI worker with in-memory face references and direct image-to-card
creation in Ephemera.

## Storage and privacy

Chats, swipes, unsent drafts, prompts, reasoning, live cast state, and unkept
authoring or image prompts live only in browser memory and server RAM during
requests, vanishing on reload, close, or clear. Disconnected streams may stay
in server RAM for up to five minutes (`EPHEMERA_REPLY_HOLD_S`, default `300`,
`0` disables) for mobile reconnects.

Your encrypted library stores cards, personas, presets, lorebooks, events,
cast sheets, figure profiles, imported workflows, and settings.

**Memory** and **Albums** are also on by default per character. Memory can
preserve phrases from chats, and Albums save finished chat pictures and
captions without prompts or turns.

Ephemera makes no privacy promises outside its own server and browser tab.
External providers, image servers, operating systems, and browsers keep their
own policies. See **Settings > What is kept**, the
[data table](docs/PRODUCT.md#what-persists-and-what-vanishes),
[retention rules](docs/PRINCIPLES.md#1-zero-retention), and
[deployment checks](docs/ARCHITECTURE.md#deployment-checks).

## Development

<details>
<summary><strong>Local dev server and tests</strong></summary>

1. Run `bun install`.
2. Create root `.env` from `.env.example` (or run `./ephemera setup --no-start`)
   with `EPHEMERA_UPSTREAM_BASE_URL`, `EPHEMERA_PROXY_KEY`,
   `EPHEMERA_DATA_KEY`, and `EPHEMERA_ORIGIN=http://localhost:5173`.
3. Stop any launcher server (`./ephemera stop` or `ephemera stop`) so ports
   `5173` and `8790` are free.
4. Run `bun run dev` and open `http://localhost:5173` (signed in as `dev`,
   override with `EPHEMERA_DEV_USER`).

```sh
bun run e2e:browsers   # install Chromium once and after upgrades
bun run test:affected  # affected checks and specs
bun run check          # typecheck, lint, unit tests, audit
bun run test:e2e       # full browser and retention suite
```

See [Development](docs/ARCHITECTURE.md#development) and
[Tests](docs/ARCHITECTURE.md#tests).

</details>

## Documentation

[Browse by task](docs/README.md) · [Product guide](docs/PRODUCT.md) ·
[Authoring](docs/AUTHORING.md) · [3D figures](docs/FIGURE.md) ·
[Generation flow](docs/GENERATION.md) · [Principles](docs/PRINCIPLES.md) ·
[Architecture and deployment](docs/ARCHITECTURE.md)

## License

[GNU AGPL v3.0 only](LICENSE). Ephemera is meant for adults. Operators decide
who they admit.
