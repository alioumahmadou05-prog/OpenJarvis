"""Live link between Nour's Python server and the animated Nx monkey.

The monkey page connects to ``/v1/nxxr/companion/ws``. Python (the server itself, or any
script through the HTTP endpoints / :mod:`openjarvis.nxxr.companion_client`) can then:

- set the animation state (any of :data:`STATES`: idle, listening, thinking, speaking, working,
  walking, running, dancing, waving, sleeping, waking, celebrating, confused, sad, angry, error,
  success, translating, waiting, greeting, jumping, landing, surprised)
- make Nour say something out loud (the page speaks it with Nour's voice and lip-syncs)
- ask Nour a question: the server thinks with its engine (Ollama, Claude, ...) and the
  monkey speaks the answer

Messages are small JSON objects with a ``type`` field.
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any, Dict, List, Optional, Set

from fastapi import APIRouter, HTTPException, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

from openjarvis.nxxr import persona

logger = logging.getLogger(__name__)

STATES = (
    "idle", "listening", "thinking", "speaking", "working", "walking", "running", "dancing",
    "waving", "sleeping", "waking", "celebrating", "confused", "sad", "angry", "error",
    "success", "translating", "waiting", "greeting", "jumping", "landing", "surprised",
)
HISTORY_TURNS = 8  # conversation turns kept for context (cheap on small models)
MAX_REPLY_TOKENS = 400  # spoken replies stay short


class CompanionHub:
    """Connected monkey pages + the shared state and short conversation history."""

    def __init__(self) -> None:
        self.clients: Set[WebSocket] = set()
        self.state = "idle"
        self.history: List[Dict[str, str]] = []
        self.last_reply = ""
        self._lock = asyncio.Lock()

    async def broadcast(self, event: Dict[str, Any]) -> int:
        if event.get("type") == "state":
            self.state = event["state"]
        dead = []
        for ws in list(self.clients):
            try:
                await ws.send_json(event)
            except Exception:  # client went away mid-send
                dead.append(ws)
        for ws in dead:
            self.clients.discard(ws)
        return len(self.clients)

    async def set_state(self, state: str) -> int:
        if state not in STATES:
            raise ValueError(
                f"unknown state {state!r}; expected one of {', '.join(STATES)}"
            )
        return await self.broadcast({"type": "state", "state": state})

    async def say(self, text: str) -> int:
        return await self.broadcast({"type": "say", "text": text})

    async def ask(
        self, app: Any, text: str, *, store: Any = None, tz: Optional[str] = None
    ) -> str:
        """Think with the server's engine and have the monkey speak the answer."""
        text = (text or "").strip()
        if not text:
            return ""
        engine = getattr(app.state, "engine", None)
        model = getattr(app.state, "model", None)
        async with self._lock:  # one question at a time keeps the monkey coherent
            await self.broadcast({"type": "heard", "text": text})
            await self.set_state("thinking")
            if engine is None or not model:
                reply = "My brain isn't connected yet. Start the server with a model, and try again."
                await self.set_state("error")
                await self.say(reply)
                return reply
            memories = []
            try:
                if store is not None:
                    memories = store.list_memories()[:30]
            except Exception:  # memory is a bonus, never a blocker
                memories = []
            system = persona.system_prompt(
                "companion",
                memories=memories,
                tz=tz,
                extra="Your reply is spoken aloud by your animated avatar: keep it short and natural, no markdown, no lists.",
            )
            from openjarvis.core.types import Message, Role

            msgs = [Message(role=Role.SYSTEM, content=system)]
            for turn in self.history[-HISTORY_TURNS * 2 :]:
                msgs.append(
                    Message(
                        role=Role.USER if turn["role"] == "user" else Role.ASSISTANT,
                        content=turn["content"],
                    )
                )
            msgs.append(Message(role=Role.USER, content=text))
            started = time.time()
            try:
                result = await asyncio.to_thread(
                    engine.generate, msgs, model=model, max_tokens=MAX_REPLY_TOKENS
                )
                raw = (
                    result.get("content", "")
                    if isinstance(result, dict)
                    else str(result)
                )
            except Exception as exc:
                logger.warning("companion ask failed: %s", exc)
                reply = (
                    "Something went wrong on my side. Give me a second and try again."
                )
                await self.set_state("error")
                await self.say(reply)
                return reply
            reply = (
                persona.visible(raw)
                or "Hmm. I've got nothing. Try asking that another way."
            )
            self.history += [
                {"role": "user", "content": text},
                {"role": "assistant", "content": reply},
            ]
            self.history = self.history[-HISTORY_TURNS * 2 :]
            self.last_reply = reply
            await self.broadcast(
                {
                    "type": "reply",
                    "text": reply,
                    "ms": int((time.time() - started) * 1000),
                }
            )
            await self.say(reply)
            return reply


class StateIn(BaseModel):
    state: str
    say: Optional[str] = None


class SayIn(BaseModel):
    text: str = Field(..., min_length=1, max_length=4000)


class AskIn(BaseModel):
    text: str = Field(..., min_length=1, max_length=4000)
    tz: Optional[str] = None


def create_companion_router(hub: CompanionHub, store: Any = None) -> APIRouter:
    router = APIRouter(prefix="/v1/nxxr/companion", tags=["nxxr-companion"])

    @router.get("/status")
    async def status() -> Dict[str, Any]:
        return {
            "clients": len(hub.clients),
            "state": hub.state,
            "states": list(STATES),
            "last_reply": hub.last_reply,
        }

    @router.post("/state")
    async def set_state(body: StateIn) -> Dict[str, Any]:
        try:
            n = await hub.set_state(body.state)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        if body.say:
            n = await hub.say(body.say)
        return {"ok": True, "clients": n, "state": hub.state}

    @router.post("/say")
    async def say(body: SayIn) -> Dict[str, Any]:
        return {"ok": True, "clients": await hub.say(body.text)}

    @router.post("/ask")
    async def ask(body: AskIn, request: Request) -> Dict[str, Any]:
        reply = await hub.ask(request.app, body.text, store=store, tz=body.tz)
        return {"ok": True, "reply": reply, "clients": len(hub.clients)}

    @router.websocket("/ws")
    async def ws(websocket: WebSocket) -> None:
        from openjarvis.server.auth_middleware import authenticate_websocket

        authorized, subprotocol = authenticate_websocket(
            websocket, getattr(websocket.app.state, "api_key", "")
        )
        if not authorized:
            await websocket.close(code=1008)
            return
        await websocket.accept(subprotocol=subprotocol)
        hub.clients.add(websocket)
        tasks: Set[asyncio.Task] = set()
        try:
            await websocket.send_json(
                {"type": "hello", "state": hub.state, "states": list(STATES)}
            )
            while True:
                msg = await websocket.receive_json()
                kind = msg.get("type")
                if kind == "ask":
                    t = asyncio.create_task(
                        hub.ask(
                            websocket.app,
                            str(msg.get("text", "")),
                            store=store,
                            tz=msg.get("tz"),
                        )
                    )
                    tasks.add(t)
                    t.add_done_callback(tasks.discard)
                elif kind == "state" and msg.get("state") in STATES:
                    hub.state = msg["state"]  # the page reports what it is showing
                elif kind == "ping":
                    await websocket.send_json({"type": "pong"})
        except (WebSocketDisconnect, RuntimeError):
            pass
        except Exception as exc:  # malformed message etc.
            logger.debug("companion socket closed: %s", exc)
        finally:
            hub.clients.discard(websocket)

    return router
