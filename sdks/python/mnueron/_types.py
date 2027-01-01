"""Data classes and errors of the Mnueron SDK."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional


@dataclass
class Memory:
    """One memory. Times are epoch milliseconds."""
    id: str
    namespace: str
    content: str
    tags: List[str] = field(default_factory=list)
    source: str = "sdk"
    score: Optional[float] = None
    source_ref: Optional[str] = None
    metadata: Optional[Dict[str, Any]] = None
    # Media references (images, video, ...), each {type, provider, ref: {...}}.
    media: List[Dict[str, Any]] = field(default_factory=list)
    created_at: Optional[int] = None
    updated_at: Optional[int] = None
    #: True when the server already had this exact text and saved nothing new.
    deduped: bool = False

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "Memory":
        return cls(
            id=d["id"],
            namespace=d.get("namespace", d.get("namespace_name", "default")),
            content=d.get("content") or "",
            tags=d.get("tags") or [],
            source=d.get("source") or "unknown",
            score=d.get("score"),
            source_ref=d.get("source_ref"),
            metadata=d.get("metadata"),
            media=d.get("media") or [],
            created_at=d.get("created_at"),
            updated_at=d.get("updated_at"),
            deduped=bool(d.get("deduped", False)),
        )


@dataclass
class Namespace:
    name: str
    #: The hosted service always sends 0 here; counting is too slow per call.
    count: int
    last_updated: int


@dataclass
class BulkSearchResult:
    """One query of a bulk search with its best matches."""
    query: str
    hits: List[Memory]


@dataclass
class Runbook:
    """Saved how-to steps (procedural memory)."""
    id: str
    title: str
    summary: Optional[str] = None
    trigger_phrases: List[str] = field(default_factory=list)
    #: Each step is {description, command?, check?, notes?}.
    steps: List[Dict[str, Any]] = field(default_factory=list)
    success_count: int = 0
    failure_count: int = 0
    match_kind: Optional[str] = None
    can_edit: Optional[bool] = None
    created_at: Optional[int] = None
    updated_at: Optional[int] = None
    last_used_at: Optional[int] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "Runbook":
        return cls(**{k: d[k] for k in cls.__dataclass_fields__ if d.get(k) is not None})


@dataclass
class RecallResult:
    """Memories and runbooks that fit a question."""
    memories: List[Memory]
    procedurals: List[Runbook]


@dataclass
class Prompt:
    """A saved prompt with what it produced."""
    id: str
    prompt: Optional[str] = None
    source_tool: Optional[str] = None
    namespace: Optional[str] = None
    output_url: Optional[str] = None
    output_kind: Optional[str] = None
    thumbnail_url: Optional[str] = None
    model: Optional[str] = None
    parameters: Optional[Dict[str, Any]] = None
    source_url: Optional[str] = None
    external_id: Optional[str] = None
    tags: List[str] = field(default_factory=list)
    score: Optional[float] = None
    created_at: Optional[int] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "Prompt":
        return cls(**{k: d[k] for k in cls.__dataclass_fields__ if d.get(k) is not None})


@dataclass
class WebhookEndpoint:
    """A webhook. ``secret`` is only there right after create_webhook()."""
    id: str
    url: str
    events: List[str]
    description: Optional[str] = None
    enabled: bool = True
    secret: Optional[str] = field(default=None, repr=False)
    consecutive_failures: int = 0
    last_success_at: Optional[int] = None
    last_failure_at: Optional[int] = None
    created_at: Optional[int] = None
    updated_at: Optional[int] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any]) -> "WebhookEndpoint":
        return cls(**{k: d[k] for k in cls.__dataclass_fields__ if d.get(k) is not None})


class MnueronError(Exception):
    """The API refused a request. ``status`` 0: the SDK stopped it before sending.

    ``code`` is the API's own error text, such as ``memory_quota_exceeded``.
    ``retry_after`` is how many seconds to wait, when the API said so.
    A lost connection or a timeout raises httpx's own error, as before.
    """
    def __init__(self, status: int, message: str, code: Optional[str] = None,
                 retry_after: Optional[float] = None):
        self.status = status
        self.code = code
        self.retry_after = retry_after
        super().__init__(f"mnueron API {status}: {message}")
