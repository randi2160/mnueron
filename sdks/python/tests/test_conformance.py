"""Runs the shared SDK fixtures (contracts/fixtures) on both clients."""
import dataclasses
import json
import pathlib
import unittest

import httpx

import mnueron

DATA = json.loads((pathlib.Path(__file__).parents[3] / "contracts/fixtures/conformance.json").read_text("utf-8"))
RENAME = {"get": {"id": "memory_id"}, "update": {"id": "memory_id"}, "delete": {"id": "memory_id"},
          "history": {"id": "memory_id"}, "get_webhook": {"id": "endpoint_id"},
          "update_webhook": {"id": "endpoint_id"}, "delete_webhook": {"id": "endpoint_id"}}


def server(case, left):
    def answer(request):
        assert left, f"unexpected extra request: {request.method} {request.url}"
        ex = left.pop(0)
        want = ex["request"]
        raw_path, _, raw_query = request.url.raw_path.decode().partition("?")
        assert (request.method, raw_path) == (want["method"], want["path"]), (request.method, raw_path)
        assert request.headers["authorization"] == "Bearer synthetic"
        if "query" in want:
            assert dict(httpx.QueryParams(raw_query)) == want["query"], raw_query
        if "body" in want:
            assert json.loads(request.content) == want["body"], request.content
        if ex.get("network_error"):
            raise httpx.ConnectError("made-up failure")
        r = ex["response"]
        kind = {"text": r["body"]} if isinstance(r.get("body"), str) else {"json": r["body"]} if "body" in r else {}
        return httpx.Response(r["status"], headers=r.get("headers"), **kind)
    return httpx.MockTransport(answer)


def plain(v):
    if dataclasses.is_dataclass(v):
        return dataclasses.asdict(v)
    return [plain(x) for x in v] if isinstance(v, (list, tuple)) else v


def subset(want, got, where="result"):
    if isinstance(want, dict):
        for k, v in want.items():
            assert k in got, f"{where}.{k} is missing"
            subset(v, got[k], f"{where}.{k}")
    elif isinstance(want, list):
        assert len(want) == len(got), f"{where}: {len(got)} items instead of {len(want)}"
        for i, v in enumerate(want):
            subset(v, got[i], f"{where}[{i}]")
    else:
        assert want == got, f"{where}: {got!r} instead of {want!r}"


def arguments(case):
    names = RENAME.get(case["call"], {"id": "runbook_id"} if "runbook" in case["call"] else {})
    return {names.get(k, k): v for k, v in case["args"].items()
            if not (case["call"] == "capture_prompt" and k == "user_id")}


def check(case, left, result, error):
    want = case["expect"]
    if "error" in want:
        assert error is not None, "expected an error"
        e = want["error"]
        assert error.status == e["status"], error
        for k in ("code", "retry_after"):
            assert k not in e or getattr(error, k) == e[k], (k, getattr(error, k))
        assert e.get("message_contains", "") in str(error), error
    else:
        if error is not None:
            raise error
        subset(want["result"], plain(result))
    assert not left, f"{len(left)} requests were never made"


class Conformance(unittest.IsolatedAsyncioTestCase):
    def test_sync(self):
        for case in DATA["cases"]:
            with self.subTest(case["id"]):
                left = list(case["exchanges"])
                client = mnueron.Mnueron("synthetic", "https://example.invalid", **case.get("options", {}))
                client._client = httpx.Client(transport=server(case, left), base_url="https://example.invalid", headers=client._client.headers)
                result = error = None
                try:
                    result = getattr(client, case["call"])(**arguments(case))
                    if case["call"] == "list_all":
                        result = list(result)
                except mnueron.MnueronError as e:
                    error = e
                check(case, left, result, error)

    async def test_async(self):
        for case in DATA["cases"]:
            with self.subTest(case["id"]):
                left = list(case["exchanges"])
                client = mnueron.AsyncMnueron("synthetic", "https://example.invalid", **case.get("options", {}))
                client._client = httpx.AsyncClient(transport=server(case, left), base_url="https://example.invalid", headers=client._client.headers)
                result = error = None
                try:
                    if case["call"] == "list_all":
                        result = [m async for m in client.list_all(**arguments(case))]
                    else:
                        result = await getattr(client, case["call"])(**arguments(case))
                except mnueron.MnueronError as e:
                    error = e
                check(case, left, result, error)

    def test_signatures(self):
        for s in DATA["webhook_signatures"]:
            with self.subTest(s["name"]):
                self.assertEqual(mnueron.verify_webhook_signature(s["secret"], s["body"].encode(), s["signature"]), s["ok"])

    def test_details(self):
        with self.assertRaises(mnueron.MnueronError):
            mnueron.Mnueron("synthetic").update("m1")
        c = mnueron.Mnueron("synthetic", "http://mnueron.com/")
        self.assertEqual(str(c._client.base_url).rstrip("/"), "https://www.mnueron.com")
        self.assertEqual(c.memory.add, c.save)
        self.assertNotIn("hush", repr(mnueron.WebhookEndpoint("w", "u", [], secret="hush")))

    def test_both_clients_offer_the_same(self):
        public = lambda t: {n for n in vars(t) if not n.startswith("_")}
        self.assertEqual(public(mnueron.Mnueron), public(mnueron.AsyncMnueron))

    def test_logs_hold_no_token_or_text(self):
        case = next(c for c in DATA["cases"] if c["id"] == "save sends the defaults")
        client = mnueron.Mnueron("synthetic", "https://example.invalid")
        client._client = httpx.Client(transport=server(case, list(case["exchanges"])), base_url="https://example.invalid", headers=client._client.headers)
        with self.assertLogs("mnueron", "DEBUG") as logs:
            client.save("Likes short answers")
        self.assertNotIn("synthetic", str(logs.output))
        self.assertNotIn("Likes short", str(logs.output))


if __name__ == "__main__":
    unittest.main()
