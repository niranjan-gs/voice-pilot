"""Pydantic models: the structured output Claude must return, and the HTTP request bodies.

The tool-selection output (`Plan`) is enforced by structured outputs: `client.messages.parse(output_format=Plan)`
constrains Claude's reply to this schema, and the SDK validates it back into a `Plan` instance.
"""

from typing import Literal

from pydantic import BaseModel, Field

# Every browser action the extension can run. The extension maps each name to a Chrome API call (llm.js -> TOOL_MAP).
ToolName = Literal[
    # Reading
    "summarize_page",
    "ask_page",
    "read_aloud",
    "stop_speaking",
    # Tab organizing
    "collapse_tabs",
    "expand_tabs",
    "ungroup_tabs",
    "close_duplicate_tabs",
    "close_other_tabs",
    # Tabs
    "close_tab",
    "new_tab",
    "new_window",
    "reopen_closed_tab",
    "next_tab",
    "previous_tab",
    "last_tab",
    "go_to_tab_number",
    "switch_to_tab",
    "pin_tab",
    "unpin_tab",
    "mute_tab",
    "unmute_tab",
    "duplicate_tab",
    # Page
    "go_back",
    "go_forward",
    "reload",
    "scroll",
    "scroll_to",
    "click_element",
    "zoom",
    # Search & open
    "web_search",
    "site_search",
    "open_site",
    # Session
    "show_help",
    "end_conversation",
]

SearchSite = Literal["youtube", "amazon", "wikipedia", "github", "reddit", "maps", "images", "stack overflow"]
Direction = Literal["up", "down", "top", "bottom", "in", "out", "reset"]


class ToolArgs(BaseModel):
    """One flat argument object shared by all tools. Set only what the chosen tool needs; leave the rest null."""

    query: str | None = Field(description="Search text, for web_search and site_search.")
    site: SearchSite | None = Field(description="Which site to search, for site_search.")
    target: str | None = Field(
        description="open_site: a site name or URL (e.g. 'gmail', 'github.com'). "
        "switch_to_tab: words from the title or address of the tab to switch to. "
        "click_element / scroll_to: the user's description of the thing on the page "
        "(e.g. 'sign in button', 'the second search result', 'comments section')."
    )
    number: int | None = Field(description="1-based tab position, for go_to_tab_number.")
    direction: Direction | None = Field(
        description="scroll: up, down, top or bottom. zoom: in, out or reset."
    )
    question: str | None = Field(description="The user's question about the current page, for ask_page.")


class ToolCall(BaseModel):
    tool: ToolName
    args: ToolArgs


class Plan(BaseModel):
    """Claude's decision for one voice command."""

    intent: str = Field(description="A few words naming what the user wants, for the log.")
    tool_calls: list[ToolCall] = Field(
        description="Actions to run, in order. Empty when the request needs no browser action "
        "(small talk, a question you can answer directly, or a request you need to clarify)."
    )
    reply: str = Field(
        description="What to say back to the user, spoken aloud: one short, natural sentence. "
        "Say what you are doing, give the direct answer, or ask a short clarifying question."
    )
    listen_again: bool = Field(
        description="True to keep the conversation going and listen for the next command. "
        "False only when the user says they are done (e.g. 'that's all', 'goodbye', 'stop listening')."
    )


class PageResult(BaseModel):
    """Structured output for summarize_page and ask_page."""

    bullets: list[str] = Field(description="Key points, each one short sentence. Empty for ask mode.")
    keywords: list[str] = Field(description="Up to 6 topic keywords. Empty for ask mode.")
    answer: str = Field(
        description="ask mode: a direct answer to the question from the page text, two or three sentences, "
        "or a plain statement that the page does not say. summarize mode: a one-sentence overview."
    )


class ElementChoice(BaseModel):
    """Structured output for click_element and scroll_to: which listed page element the user means."""

    element_id: int | None = Field(
        description="The id of the element that best matches the user's description, or null if none matches well."
    )
    risky: bool = Field(
        description="True if clicking it could buy, pay, send, post, submit, delete, sign out, or otherwise do "
        "something hard to undo. Always false for scrolling."
    )
    reply: str = Field(
        description="One short spoken sentence. Found and safe: say what you're doing ('Clicking Sign in.'). "
        "Risky: ask for confirmation ('Do you want me to click Place order?'). "
        "Not found: say so, and name the closest option if there is one."
    )


# ---------------------------------------------------------------- HTTP request bodies


class PageElement(BaseModel):
    id: int
    tag: str = ""
    role: str = ""
    label: str = ""
    href: str = ""
    in_view: bool = False


class LocateRequest(BaseModel):
    action: Literal["click", "scroll"]
    target: str
    title: str = ""
    url: str = ""
    elements: list[PageElement]


class TabInfo(BaseModel):
    index: int
    title: str = ""
    url: str = ""
    active: bool = False
    pinned: bool = False
    grouped: bool = False


class BrowserState(BaseModel):
    tabs: list[TabInfo] = []
    group_count: int = 0
    has_summary: bool = False
    summary_title: str | None = None


class Turn(BaseModel):
    user: str
    reply: str = ""
    results: list[str] = []


class PlanRequest(BaseModel):
    transcript: str
    state: BrowserState = BrowserState()
    history: list[Turn] = []


class PageRequest(BaseModel):
    mode: Literal["summarize", "ask"]
    title: str = ""
    url: str = ""
    text: str
    question: str | None = None
    from_selection: bool = False
