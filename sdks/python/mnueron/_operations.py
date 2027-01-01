# Generated from openapi.yaml by contracts/generate.mjs. Do not edit.
from typing import Dict, NamedTuple


class Operation(NamedTuple):
    method: str
    path: str
    safe: bool


CONTRACT_VERSION = "1.0.0"
OPERATIONS: Dict[str, Operation] = {
    "batchDelete": Operation("DELETE", "/api/memories/batch", False),
    "batchUpdate": Operation("PUT", "/api/memories/batch", False),
    "bulkSearch": Operation("POST", "/api/memories/search/bulk", True),
    "capturePrompt": Operation("POST", "/api/prompts/capture", False),
    "createDoc": Operation("POST", "/api/docs", False),
    "createRunbook": Operation("POST", "/api/procedural", False),
    "createWebhook": Operation("POST", "/api/webhooks", False),
    "deleteDoc": Operation("DELETE", "/api/docs/{id}", False),
    "deleteMemory": Operation("DELETE", "/api/memories/{id}", False),
    "deleteRunbook": Operation("DELETE", "/api/procedural/{id}", False),
    "deleteWebhook": Operation("DELETE", "/api/webhooks/{id}", False),
    "getDoc": Operation("GET", "/api/docs/{slug}", True),
    "getMemory": Operation("GET", "/api/memories/{id}", True),
    "getRunbook": Operation("GET", "/api/procedural/{id}", True),
    "getWebhook": Operation("GET", "/api/webhooks/{id}", True),
    "health": Operation("GET", "/api/health", True),
    "listDocs": Operation("GET", "/api/docs", True),
    "listMemories": Operation("GET", "/api/memories", True),
    "listNamespaces": Operation("GET", "/api/namespaces", True),
    "listRunbooks": Operation("GET", "/api/procedural", True),
    "listWebhooks": Operation("GET", "/api/webhooks", True),
    "memoryHistory": Operation("GET", "/api/memories/{id}/history", True),
    "recall": Operation("GET", "/api/recall/unified", True),
    "recallPrompts": Operation("POST", "/api/prompts/recall", True),
    "recordRunbookOutcome": Operation("POST", "/api/procedural/{id}", False),
    "resolveMediaUrl": Operation("POST", "/api/media/resolve", True),
    "saveMemory": Operation("POST", "/api/memories", False),
    "searchMemories": Operation("POST", "/api/memories/search", True),
    "sendFeedback": Operation("POST", "/api/memories/feedback", False),
    "updateDoc": Operation("PATCH", "/api/docs/{id}", False),
    "updateMemory": Operation("PATCH", "/api/memories/{id}", False),
    "updateRunbook": Operation("PATCH", "/api/procedural/{id}", False),
    "updateWebhook": Operation("PUT", "/api/webhooks/{id}", False),
}
