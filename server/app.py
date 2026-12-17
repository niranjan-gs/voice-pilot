"""Voice Pilot brain: a local HTTP server the Chrome extension calls with each voice transcript.

Run:  python -m uvicorn app:app --host 127.0.0.1 --port 8765     (from the server/ folder)

POST /plan   transcript + browser state -> Plan (which tools to run, what to say)   [structured output]
POST /page   page text (+ question)     -> PageResult (summary bullets or answer)  [structured output]
POST /locate page elements + description -> ElementChoice (what to click/scroll to) [structured output]
GET  /health

The extension runs the chosen tools itself (only it can use Chrome's APIs) and then listens again.
"""

import logging

import anthropic
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

import llm
from schemas import LocateRequest, PageRequest, PlanRequest

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("voice_pilot")

app = FastAPI(title="Voice Pilot brain")

# Only Chrome extensions may call this server. A web page you visit could otherwise POST to localhost
# and spend your API credits; the CORS preflight plus this Origin check stop that.
EXTENSION_ORIGIN = r"^chrome-extension://[a-p]{32}$"
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=EXTENSION_ORIGIN,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


@app.middleware("http")
async def only_extensions(request: Request, call_next):
    origin = request.headers.get("origin")
    if origin and not origin.startswith("chrome-extension://"):
        return JSONResponse({"detail": "Forbidden origin"}, status_code=403)
    return await call_next(request)


def _as_http_error(err: Exception) -> HTTPException:
    if isinstance(err, llm.LLMError):
        return HTTPException(status_code=422, detail=str(err))
    if isinstance(err, anthropic.AuthenticationError):
        return HTTPException(status_code=502, detail="The Claude API key is missing or invalid. Check the server setup.")
    if isinstance(err, anthropic.RateLimitError):
        return HTTPException(status_code=503, detail="Claude is rate limited right now. Try again in a moment.")
    if isinstance(err, anthropic.APIStatusError):
        log.error("Claude API error %s: %s", err.status_code, err.message)
        return HTTPException(status_code=502, detail="Claude returned an error. Check the server log.")
    if isinstance(err, anthropic.APIConnectionError):
        return HTTPException(status_code=504, detail="The server couldn't reach Claude. Check your internet connection.")
    log.exception("Unexpected error")
    return HTTPException(status_code=500, detail="Something went wrong on the Voice Pilot server.")


@app.get("/health")
async def health():
    return {"ok": True, "model": llm.MODEL}


@app.post("/plan")
async def plan(req: PlanRequest):
    log.info("heard: %r", req.transcript)
    try:
        return await llm.plan_command(req)
    except Exception as err:  # noqa: BLE001 - mapped to a clean HTTP error the extension can show
        raise _as_http_error(err) from err


@app.post("/page")
async def page(req: PageRequest):
    try:
        return await llm.read_page(req)
    except Exception as err:  # noqa: BLE001
        raise _as_http_error(err) from err


@app.post("/locate")
async def locate(req: LocateRequest):
    try:
        return await llm.locate_element(req)
    except Exception as err:  # noqa: BLE001
        raise _as_http_error(err) from err
