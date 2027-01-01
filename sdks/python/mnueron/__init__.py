"""
mnueron — Python SDK for the Mnueron memory API.

    pip install mnueron

    from mnueron import Mnueron
    with Mnueron(api_key="mnu_...") as client:
        client.save("User prefers concise replies", user_id="user_123")
        for m in client.search("how does the user like replies?", user_id="user_123"):
            print(m.content)

Tokens: https://www.mnueron.com/account-settings/tokens. Keep them on a server.
Errors, retries, filters and webhooks are explained in the README.
"""
from __future__ import annotations

from ._async import AsyncMnueron
from ._core import DEFAULT_BASE, VERSION as __version__
from ._sync import Mnueron
from ._types import (BulkSearchResult, Memory, MnueronError, Namespace, Prompt,
                     RecallResult, Runbook, WebhookEndpoint)


def verify_webhook_signature(secret: str, body: bytes, signature_header: str) -> bool:
    """Check that a webhook really came from Mnueron.

    Pass the raw request body, before any JSON parsing, and the
    ``X-Mnueron-Signature`` header. Answer 401 when this is False::

        if not verify_webhook_signature(secret, request.body, request.headers["X-Mnueron-Signature"]):
            return Response(status=401)
    """
    import hashlib
    import hmac

    if not signature_header:
        return False
    expected = "sha256=" + hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected.encode(), signature_header.strip().encode())


__all__ = ["Mnueron", "AsyncMnueron", "Memory", "Namespace", "BulkSearchResult", "Runbook", "RecallResult",
           "Prompt", "WebhookEndpoint", "MnueronError", "verify_webhook_signature", "DEFAULT_BASE", "__version__"]
