"""Everything the sync and async clients share: what to send and how to read it."""
from __future__ import annotations

import json
import logging
import os
import random
from typing import Any, Callable, Dict, List, Mapping, NamedTuple, Optional, Sequence
from urllib.parse import quote, urlsplit, urlunsplit

import httpx

from ._operations import OPERATIONS
from ._types import (BulkSearchResult, Memory, MnueronError, Namespace, Prompt,
                     RecallResult, Runbook, WebhookEndpoint)

DEFAULT_BASE = "https://www.mnueron.com"
VERSION = "0.5.0"
MAX_BULK_K = 50

# Method, path, status and time only. Never the token, the text or the query.
log = logging.getLogger("mnueron")


def settings(api_key: Optional[str], base_url: Optional[str]) -> Dict[str, Any]:
    key = api_key or os.getenv("MNUERON_API_KEY") or os.getenv("MNUERON_API_TOKEN")
    if not key:
        raise MnueronError(0, "api_key not provided; set MNUERON_API_KEY or pass api_key=")
    parts = urlsplit((base_url or os.getenv("MNUERON_API_URL") or DEFAULT_BASE).rstrip("/"))
    if parts.hostname == "mnueron.com":  # redirects to www, and the redirect drops the token
        parts = parts._replace(scheme="https", netloc="www.mnueron.com")
    return {
        "base_url": urlunsplit(parts),
        "headers": {"Authorization": f"Bearer {key}", "User-Agent": f"mnueron-python/{VERSION}"},
    }


class Call(NamedTuple):
    op: str
    read: Callable[[Any], Any] = lambda _: None
    id: Optional[str] = None
    params: Optional[Dict[str, Any]] = None
    body: Optional[Dict[str, Any]] = None
    missing_ok: bool = False


def request_args(call: Call) -> Dict[str, Any]:
    op = OPERATIONS[call.op]
    path = op.path.replace("{id}", quote(call.id, safe="")) if call.id is not None else op.path
    args: Dict[str, Any] = {"method": op.method, "url": path}
    if call.params:
        args["params"] = {k: v for k, v in call.params.items() if v is not None}
    if call.body is not None:
        args["json"] = call.body
    return args


def retry_wait(call: Call, attempt: int, max_retries: int, max_wait: float,
               response: Optional[httpx.Response]) -> Optional[float]:
    """Seconds to wait before trying again, or None to stop."""
    if attempt >= max_retries:
        return None
    status = response.status_code if response is not None else 0
    # A write is only sent again after 429: the server refuses those before it
    # does anything. After any other failure it may already have been done.
    if status != 429 and not (OPERATIONS[call.op].safe and status in (0, 408, 502, 503, 504)):
        return None
    told = retry_after(response)
    if told is not None:
        return told if told <= max_wait else None
    return min(max_wait, 0.25 * 2 ** attempt) * (0.5 + random.random() / 2)


def retry_after(response: Optional[httpx.Response]) -> Optional[float]:
    try:
        return max(0.0, float(response.headers["retry-after"])) if response is not None else None
    except (KeyError, ValueError):
        return None


def read_response(call: Call, r: httpx.Response) -> Any:
    if r.status_code == 404 and call.missing_ok:
        return None
    if r.status_code >= 400:
        code = message = None
        try:
            payload = r.json()
            code, message = payload.get("error"), payload.get("message")
        except Exception:
            pass
        text = f"{code}: {message}" if code and message else code or message or r.text[:500] or r.reason_phrase
        raise MnueronError(r.status_code, text, code if isinstance(code, str) else None, retry_after(r))
    return call.read(None if r.status_code == 204 or not r.content else r.json())


# -- metadata filters --------------------------------------------------------

def contains(have: Any, want: Any) -> bool:
    """Same rule as Postgres ``@>``: everything in ``want`` is in ``have``."""
    if isinstance(want, Mapping):
        return isinstance(have, Mapping) and all(k in have and contains(have[k], v) for k, v in want.items())
    if isinstance(want, (list, tuple)):
        return isinstance(have, list) and all(any(contains(h, w) for h in have) for w in want)
    return type(have) is type(want) and have == want if isinstance(want, bool) or isinstance(have, bool) else have == want


def with_user(metadata: Optional[Mapping[str, Any]], user_id: Optional[str]) -> Optional[Dict[str, Any]]:
    if user_id is None:
        return dict(metadata) if metadata is not None else None
    return {**(metadata or {}), "end_user_id": user_id}


def memories(rows: Any, only: Optional[Mapping[str, Any]] = None) -> List[Memory]:
    """Read memories, and drop any the filter doesn't allow. The server should
    have done that already; one user's memories must never reach another."""
    return [Memory.from_dict(d) for d in rows or [] if not only or contains(d.get("metadata") or {}, only)]


def compact(**kw: Any) -> Dict[str, Any]:
    return {k: v for k, v in kw.items() if v is not None}


def need(body: Dict[str, Any], what: str) -> Dict[str, Any]:
    if not body:
        raise MnueronError(0, f"{what}() requires at least one field")
    return body


# -- one function per call ---------------------------------------------------

def save(content, namespace, tags, source, source_ref, metadata, media, user_id) -> Call:
    return Call("saveMemory", Memory.from_dict, body={
        "content": content, "namespace": namespace, "tags": list(tags or []), "source": source,
        **compact(source_ref=source_ref, metadata=with_user(metadata, user_id),
                  media=[dict(m) for m in media] if media is not None else None)})


def _list_params(limit, offset, namespace, dates, only, q=None) -> Dict[str, Any]:
    return {"limit": limit, "offset": offset, "q": q, "namespace": namespace, **dates,
            "metadata_filter": json.dumps(only, separators=(",", ":")) if only else None}


def search(query, namespace, k, dates, metadata_filter, user_id) -> Call:
    only = with_user(metadata_filter, user_id)
    if only and k <= MAX_BULK_K and not (dates["updated_after"] or dates["updated_before"]):
        return Call("bulkSearch", lambda d: memories((d.get("results") or [{}])[0].get("hits"), only),
                    body={"queries": [query], "k": k, "metadata_filter": only,
                          **compact(namespace=namespace, created_after=dates["created_after"],
                                    created_before=dates["created_before"])})
    return Call("listMemories", lambda d: memories(d, only), params=_list_params(k, 0, namespace, dates, only, query))


def list_(namespace, limit, offset, dates, metadata_filter, user_id) -> Call:
    only = with_user(metadata_filter, user_id)
    return Call("listMemories", lambda d: memories(d, only), params=_list_params(limit, offset, namespace, dates, only))


def page(namespace, size, offset, dates, metadata_filter, user_id) -> Call:
    """Like list_, but also says how many the server sent, to know if there's more."""
    call = list_(namespace, size, offset, dates, metadata_filter, user_id)
    return call._replace(read=lambda d: (call.read(d), len(d or [])))


def update(id, content, tags, namespace, metadata) -> Call:
    return Call("updateMemory", Memory.from_dict, id, body=need(compact(
        content=content, tags=list(tags) if tags is not None else None, namespace=namespace,
        metadata=dict(metadata) if metadata is not None else None), "update"))


def bulk_search(queries, namespace, k, created_after, created_before, metadata_filter, user_id) -> Call:
    only = with_user(metadata_filter, user_id)
    return Call("bulkSearch", lambda d: [BulkSearchResult(r.get("query", ""), memories(r.get("hits"), only))
                                         for r in d.get("results") or []],
                body={"queries": list(queries), "k": k, **compact(
                    namespace=namespace, created_after=created_after, created_before=created_before,
                    metadata_filter=only)})


def recall(query, namespace, limit) -> Call:
    return Call("recall", lambda d: RecallResult(memories(d.get("memories")),
                                                 [Runbook.from_dict(r) for r in d.get("procedurals") or []]),
                params={"q": query, "limit": limit, "namespace": namespace})


def namespaces() -> Call:
    return Call("listNamespaces", lambda d: [Namespace(r["name"], int(r.get("count") or 0), int(r.get("last_updated") or 0))
                                             for r in d or []])


def list_runbooks(q, trigger, limit, offset) -> Call:
    return Call("listRunbooks", lambda d: [Runbook.from_dict(r) for r in d.get("procedurals") or []],
                params={"q": q, "trigger": trigger, "limit": limit, "offset": offset})


def runbook_body(title, summary, trigger_phrases, steps, metadata) -> Dict[str, Any]:
    return compact(title=title, summary=summary,
                   trigger_phrases=list(trigger_phrases) if trigger_phrases is not None else None,
                   steps=[dict(s) for s in steps] if steps is not None else None,
                   metadata=dict(metadata) if metadata is not None else None)


def prompts(d: Any) -> List[Prompt]:
    return [Prompt.from_dict(p) for p in d.get("prompts") or []]


def webhooks(d: Any) -> List[WebhookEndpoint]:
    return [WebhookEndpoint.from_dict(e) for e in d.get("endpoints") or []]
