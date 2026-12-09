# Token Tide

A calm, local dashboard for your Claude Code token usage: today, this week, and for each of your projects, wherever they live.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png">
  <img alt="Token Tide dashboard: total tokens for the last 30 days, token-type tiles and a daily stacked bar chart" src="docs/screenshots/overview.png">
</picture>

<details>
<summary><b>More screenshots</b>: efficiency, distribution, trends and projects</summary>

![Efficiency and distribution: cache hit rate, context per response, concentration curve, session size vs. length, sessions per project and spike days](docs/screenshots/insights.png)

![Trends and projects: model mix over time, subagent share, project movers and per-project totals](docs/screenshots/trends-projects.png)

</details>

<sub>Screenshots use made-up demo data (`npm run demo`).</sub>

Everything runs on your computer. Token Tide reads only token counts and a few identifiers from your Claude Code logs. It never reads message text into storage, makes no network requests (fonts ship with the app), and never changes anything inside `~/.claude`.

> Token Tide is an independent project, not affiliated with or endorsed by Anthropic. Claude and Claude Code are trademarks of Anthropic.

### What it covers

Token Tide counts **Claude Code** usage only: the CLI, the IDE extensions and the desktop app's Claude Code sessions, which all write logs to `~/.claude/projects`. It does **not** see chats on claude.ai, the Claude desktop or mobile apps, or direct API calls from your own code, because those leave no local logs. Claude Code on the web can be added by hand (see [Cloud sessions](#cloud-sessions-claude-code-on-the-web)).

Numbers are tokens, not money: no prices are applied.

## Start

Requires Node.js 18 or newer ([nodejs.org](https://nodejs.org), or `brew install node`, `winget install OpenJS.NodeJS.LTS`, or your Linux package manager). There are no npm dependencies, so there is no `npm install` step.

```sh
git clone https://github.com/MujahidAQ/token-tide.git
cd token-tide
npm start        # serves http://127.0.0.1:4747 and opens your browser
npm test         # runs the tests
```

The same commands work in Terminal (macOS), PowerShell or Command Prompt (Windows) and any Linux shell. Tests run on macOS, Windows and Linux on every push.

The server only listens on `127.0.0.1`, so nothing is reachable from other computers. If no browser opens (for example on a server without a desktop), open the address it prints.

### Permissions

Token Tide needs no administrator rights, no `sudo` and no network access. It reads your Claude Code logs, reads folder names when you browse for project folders, and writes only to `~/.token-tide`. What to expect on each system:

**macOS.** The first time Token Tide reads a protected folder (Documents, Desktop, Downloads or iCloud Drive), macOS may ask whether your terminal app (Terminal, iTerm, VS Code, …) may access it. Click **Allow**. If you clicked **Don't Allow** earlier, the folder picker shows *No permission to open this folder* and projects in that folder are grouped under **Other folders**. To fix it, open **System Settings → Privacy & Security → Files and Folders**, turn on the folder for your terminal app (or add it under **Full Disk Access**), then quit and reopen the terminal and run `npm start` again. Folders like `~/Projects` or `~/code` are not protected and need nothing.

**Windows.** Nothing to approve. Token Tide listens only on `127.0.0.1`, which doesn't trigger a Windows Firewall prompt. If PowerShell refuses to run `npm` with *running scripts is disabled on this system*, run `node server.js` instead, or allow npm's script once with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`. OneDrive "files on demand" are fine: Token Tide lists folders, it doesn't download files.

**Linux.** Nothing to approve. The browser opens with `xdg-open` when it's available.

**WSL.** Run Token Tide where Claude Code runs. If Claude Code runs inside WSL, start Token Tide inside WSL too; it opens your Windows browser, and `http://127.0.0.1:4747` works from Windows. If you run Token Tide on Windows but Claude Code in WSL, point it at the WSL logs: `$env:CLAUDE_CONFIG_DIR="\\wsl$\Ubuntu\home\<you>\.claude"; npm start` (use your distribution and user name).

If the dashboard stays empty, check the terminal: when no logs are found, Token Tide prints the folders it looked in.

### Try it with made-up data

```sh
npm run demo     # same dashboard, generated sample projects and usage
```

Demo mode never reads your logs or writes to `~/.token-tide`. Use it for screenshots, so your real project names stay private. Settings, cloud uploads and the folder picker are turned off in demo mode.

### Options

| Setting | Default | What it does |
|---|---|---|
| `TOKEN_TIDE_PORT` | `4747` | Port to serve on, e.g. `TOKEN_TIDE_PORT=5050 npm start` if 4747 is taken. |
| `TOKEN_TIDE_HOME` | `~/.token-tide` | Folder for settings, history and uploaded cloud logs. |
| `TOKEN_TIDE_NO_OPEN=1` or `--no-open` | off | Start without opening a browser. |
| `TOKEN_TIDE_DEMO=1` or `--demo` | off | Demo mode (made-up data). |
| `CLAUDE_CONFIG_DIR` | unset | Extra Claude Code config folder(s) to read logs from; separate several with `:` (`;` on Windows). Usually not needed: use **Settings → Claude folders** instead. |

On Windows (PowerShell), set a variable like this: `$env:TOKEN_TIDE_PORT=5050; npm start`.

## Where the data comes from

Token Tide reads every `*.jsonl` file (including nested `subagents/` folders) under:

- `~/.claude/projects`
- `~/.config/claude/projects`
- `~/.claude-<name>/projects` for every such folder in your home folder (found on each scan)
- `<folder>/projects` for each folder under **Settings → Claude folders**, and in `$CLAUDE_CONFIG_DIR` if that variable is set (a folder already named `projects` is used as is)

**More than one Claude account?** Each account keeps its logs in its own config folder. Folders in your home folder named `.claude-<name>` (for example `~/.claude-company`) are picked up automatically, with no setup. For a Claude folder anywhere else, open **Settings**, click **Add Claude folder** and choose it. Settings lists every Claude folder being read, with its number of log files.

On Windows, `~` is `%USERPROFILE%`.

It uses only `timestamp`, `sessionId`, `cwd`, `requestId`, `uuid`, `message.id`, `message.model` and the four `message.usage` token counts. Responses that Claude Code wrote more than once are counted once (key: `message.id|requestId`). `<synthetic>` entries are skipped. Days and hours use your local time zone.

Logs are rescanned every 60 seconds; only files whose size or modification time changed are read again.

## Where Token Tide keeps its data

Everything lives in `~/.token-tide/`:

| File | What it holds |
|---|---|
| `settings.json` | Your project folders and the sessions you tagged as Cloud |
| `history.json` | Token totals per session, day, hour, model, project and source |
| `cloud/` | Cloud logs you added, stripped down to the fields above |

Claude Code deletes logs older than 30 days (`cleanupPeriodDays`). Token Tide saves totals to `history.json` on every scan, so older days stay on the dashboard after the logs are gone. Sessions whose log files still exist are always recalculated from the logs.

All files are written atomically (temp file, then rename). Set `TOKEN_TIDE_HOME` to use a different folder.

## Choose your project folders

On first start, Token Tide asks where your projects live. Until you choose, every top-level folder in these places counts as a project:

- `~/Documents`, plus OneDrive's Documents on Windows and the translated Documents folder on Linux desktops (for example `~/Dokumente`)
- any of these folders in your home folder that exist: `Projects`, `projects`, `Developer`, `dev`, `code`, `Code`, `src`, `repos`, `git`, `workspace`, `source/repos`

Click **Choose folders** in that prompt, or **Settings** in the filter bar, then **Add folder** or **Browse…**. The folder picker lists folders on this computer through the local server (browsers can't give a web page real folder paths). It offers shortcuts such as Home, Documents and Projects, plus the folders you recently used Claude Code in. You can also type or paste a path; `~` means your home folder.

Each folder has a type:

| Type | Use it when | Example |
|---|---|---|
| **Contains projects** | One folder holds many projects. Each top-level folder inside is a project; hidden folders are skipped. | `~/Projects` → `shop-app`, `blog`, … |
| **Is one project** | A project lives on its own, anywhere. All work inside it counts as that project. | `D:\clients\acme-site` |

The picker suggests **Is one project** when the folder has a `.git` folder, `package.json`, `pyproject.toml`, `go.mod` or a similar project file.

- The most specific folder wins: a single-project folder inside a "contains projects" folder is its own project, and a "contains projects" folder inside another is listed by its children.
- A session's project comes from its working directory: `~/Projects/shop-app/backend` belongs to `shop-app`.
- Work outside every folder is grouped under **Other folders**, with the real folder name shown.
- Logs without a working directory are matched by their log folder name, or shown as **Unknown**.

## Cloud sessions (Claude Code on the web)

Web sessions leave no logs on your computer, and claude.ai doesn't export exact token counts. Two ways to include them:

1. **Tag a session.** If you open a web session locally with `claude --teleport`, it appears in your local logs. Turn on the **Cloud** switch in its row in the Sessions table. The tag is saved in `settings.json`.
2. **Add cloud logs.** Click **Add cloud logs** and pick `.jsonl` files. They are copied into `~/.token-tide/cloud/` with only the allowed fields kept. Responses that also appear in your local logs are counted once, as Cloud.

A cloud session whose folder isn't under your project folders (for example `/home/user/shop-app`) is matched to the project with the same folder name.

Use the **Source** filter (All / This computer / Cloud) to split them.

## Files

```
server.js         local server and API
lib/parse.js      reads log lines into usage records
lib/projects.js   maps folders to projects
lib/browse.js     lists folders for the in-app folder picker
lib/demo.js       made-up data for demo mode
lib/scan.js       cached scanning, history merge, dashboard payload
lib/store.js      settings and history (atomic writes)
public/           index.html, styles.css, app.js (no build step, hand-drawn SVG charts)
public/fonts/     Nunito and Caveat (SIL Open Font License)
test/             node:test tests (incl. an end-to-end server test) and fixture logs
.github/          CI: tests on macOS, Windows and Linux
```

## License

MIT, see [LICENSE](LICENSE). The bundled Nunito and Caveat fonts are under the SIL Open Font License 1.1, see `public/fonts/OFL-*.txt`.
