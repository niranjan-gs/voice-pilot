# Voice Pilot – voice commands for Chrome

Control Chrome by speaking: fold your tabs into groups, search the web, summarize the page you're reading, and more.

## Install (2 minutes)

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top-right switch).
3. Click **Load unpacked** and pick this folder (`chrome-chatbot`).
4. A setup tab opens and asks for your **microphone**. Click **Allow**. You only do this once, because Chrome can't ask for the mic from inside a popup.
5. Pin the extension: click the puzzle-piece icon in the toolbar, then the pin next to **Voice Pilot**.

## Turn on the AI brain (Python + Claude)

With the AI server running, you don't need exact phrases. Claude reads what you said, picks the right actions
(it returns them as structured output, checked against a Pydantic schema), the extension runs them, speaks the
reply, and listens again. Without the server, Voice Pilot falls back to the keyword commands below.

```powershell
cd server
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$env:ANTHROPIC_API_KEY = "sk-ant-..."        # or sign in once with: ant auth login
.\.venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 8765
```

The **AI** badge in the panel turns purple when the server is reachable. Optional settings (environment variables):

| Variable | Default | What it does |
|---|---|---|
| `VOICE_PILOT_MODEL` | `claude-opus-5-5` | Claude model. `claude-haiku-5-5` is faster and cheaper. |
| `VOICE_PILOT_PLAN_EFFORT` | `low` | Thinking effort for picking actions. Higher is slower but handles harder requests. |
| `VOICE_PILOT_PAGE_EFFORT` | `medium` | Thinking effort for summaries and page questions. |

Things you can now say: "get rid of the copies", "what's this article about?", "does this page mention pricing?",
"play some lofi", "go to the Gmail one", "tidy my tabs and then mute this one", "that's all, thanks" (stops listening).

**Click and scroll by voice (AI only):** "click sign in", "open the second result", "scroll to the comments",
"go to the pricing section". Voice Pilot lists the visible links, buttons and headings on the page, Claude picks the
one you described, and it's outlined in purple as it's clicked. Before a click that could buy, send, post, delete or
sign out, Voice Pilot asks first; say "yes" or "no", or use the buttons.

## Use it

- Click the toolbar icon or press **Alt+Shift+V**. Voice Pilot opens in the side panel and starts listening.
- Say a command. You'll see what it heard, and then the result. With **Keep listening** on (Settings), it listens again after each reply; stay quiet or say "that's all" to stop.
- Press **Space** in the panel to listen again. You can also type a command in the text box.
- To change the keyboard shortcut, go to `chrome://extensions/shortcuts`.

## Commands

| What you want | Say |
|---|---|
| Group tabs by site and fold them | "Collapse tabs", "Group my tabs", "Organize tabs" |
| Unfold or remove groups | "Expand tabs", "Ungroup tabs" |
| Clean up | "Close duplicate tabs", "Close other tabs" |
| Web search | "Search for …", "Google …", "How tall is Everest?" |
| Search one site | "Search YouTube for lofi music", "Python tutorials on Reddit" (also Amazon, Wikipedia, GitHub, Maps, Images, Stack Overflow) |
| Open a site | "Open github.com", "Open github dot com", "Open Gmail", "Go to YouTube" |
| Summarize | "Summarize this page", "Give me the gist". If you select text first, only the selection is summarized. |
| Listen | "Read the summary", "Stop" |
| Tabs | "New tab", "Close tab", "Next/Previous tab", "Go to tab 3", "Last tab", "Switch to Gmail", "Reopen closed tab", "Pin / Mute / Duplicate tab" |
| Page | "Scroll down/up", "Scroll to top/bottom", "Go back/forward", "Reload", "Zoom in/out", "Reset zoom" |
| Help | "What can I say?" |

## Good to know

- **How "Collapse tabs" works:** every site with 2 or more open tabs gets its own colored, named group. All groups are then folded, except the one holding your current tab, because Chrome won't fold the group you're looking at. Pinned tabs are never touched.
- **Where your data goes.** With the AI server on, each command sends what you said plus the titles and addresses of the tabs in the current window to Claude (Anthropic's API), and "summarize" or questions about a page also send that page's text. With the AI off or the server stopped, summaries are made in your browser and nothing leaves your computer: the built-in summarizer picks the most representative sentences from the page rather than writing new ones.
- **Page access.** Voice Pilot asks for access to all websites so it can read, summarize, click and scroll whichever tab you're on, including tabs you switched to by voice. When you load it, Chrome shows this as "Read and change all your data on all websites".
- **What clicking can't reach:** content inside embedded frames from other sites (many video players, payment and login widgets), apps drawn on a canvas (Google Docs and Sheets), and the rare site that ignores clicks made by scripts.
- **The server only accepts Chrome extensions.** Requests from ordinary web pages are refused, so a site you visit can't use your API key through it.
- **Speech recognition** uses Chrome's built-in engine, which sends your audio to Google's speech service. That means it needs an internet connection.
- Chrome blocks extensions from reading its own pages (`chrome://…`) and the Chrome Web Store, so summarize and scroll don't work there.
- **Settings** (at the bottom of the popup): start listening when opened, speak replies out loud, and recognition language (for example English (India)).

## Files

| File | Purpose |
|---|---|
| `manifest.json` | Extension config, permissions, side panel, Alt+Shift+V shortcut |
| `popup.html/css/js` | The side panel: mic, listen loop, transcript, results, typed input, help, settings |
| `brain.js` | Sends the transcript and tab list to the AI server and runs the tools Claude picks |
| `commands.js` | All tab, search and page actions, plus the keyword parser used when the AI is off |
| `summarizer.js` | Pulls the main text from a page; builds the offline summary |
| `pageTools.js` | Runs in the page: lists clickable elements and headings, then clicks or scrolls to one |
| `permission.html/css/js` | One-time microphone setup page |
| `background.js` | Opens the side panel on click; opens the setup page on install |
| `server/schemas.py` | Pydantic models: the `Plan` Claude must return (tools + args + reply), and request bodies |
| `server/llm.py` | The Claude calls, system prompt, and argument checks |
| `server/app.py` | FastAPI server: `POST /plan`, `POST /page`, `POST /locate`, `GET /health` |

## Adding your own command

1. Write the action in `commands.js` and add it to `ACTIONS`.
2. Add the tool name to `ToolName` in `server/schemas.py`, describe it in `TOOL_GUIDE` in `server/llm.py` (and in `REQUIRED_ARGS` if it needs arguments).
3. Map the tool name to the action in `TOOLS` in `brain.js`.
4. Optional, for the offline fallback: add a rule to `RULES` in `commands.js`, written as `[regex, 'actionName', optionalArgFn]`, above the catch-all `search` and `open` rules.
