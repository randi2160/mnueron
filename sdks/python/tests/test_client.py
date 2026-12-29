import unittest
from unittest.mock import patch

import httpx

import mnueron


def respond(request):
    if request.url.path != "/api/health" or request.method != "GET":
        raise AssertionError("Unexpected health request")
    return httpx.Response(200, json={"ok": True})


class HealthTests(unittest.IsolatedAsyncioTestCase):
    def test_sync(self):
        client_type = httpx.Client
        with patch.object(httpx, "Client", lambda **kw: client_type(
            transport=httpx.MockTransport(respond), **kw
        )):
            with mnueron.Mnueron(api_key="synthetic", base_url="https://example.invalid") as client:
                self.assertTrue(client.health())

    async def test_async(self):
        client_type = httpx.AsyncClient
        with patch.object(httpx, "AsyncClient", lambda **kw: client_type(
            transport=httpx.MockTransport(respond), **kw
        )):
            async with mnueron.AsyncMnueron(api_key="synthetic", base_url="https://example.invalid") as client:
                self.assertTrue(await client.health())
