// Code generated from openapi.yaml by contracts/generate.mjs. DO NOT EDIT.

package mnueron

type operation struct {
	method, path string
	safe         bool
}

// ContractVersion is the version of the API contract this SDK was built from.
const ContractVersion = "1.0.0"

var (
	opBatchDelete          = operation{"DELETE", "/api/memories/batch", false}
	opBatchUpdate          = operation{"PUT", "/api/memories/batch", false}
	opBulkSearch           = operation{"POST", "/api/memories/search/bulk", true}
	opCapturePrompt        = operation{"POST", "/api/prompts/capture", false}
	opCreateDoc            = operation{"POST", "/api/docs", false}
	opCreateRunbook        = operation{"POST", "/api/procedural", false}
	opCreateWebhook        = operation{"POST", "/api/webhooks", false}
	opDeleteDoc            = operation{"DELETE", "/api/docs/{id}", false}
	opDeleteMemory         = operation{"DELETE", "/api/memories/{id}", false}
	opDeleteRunbook        = operation{"DELETE", "/api/procedural/{id}", false}
	opDeleteWebhook        = operation{"DELETE", "/api/webhooks/{id}", false}
	opGetDoc               = operation{"GET", "/api/docs/{slug}", true}
	opGetMemory            = operation{"GET", "/api/memories/{id}", true}
	opGetRunbook           = operation{"GET", "/api/procedural/{id}", true}
	opGetWebhook           = operation{"GET", "/api/webhooks/{id}", true}
	opHealth               = operation{"GET", "/api/health", true}
	opListDocs             = operation{"GET", "/api/docs", true}
	opListMemories         = operation{"GET", "/api/memories", true}
	opListNamespaces       = operation{"GET", "/api/namespaces", true}
	opListRunbooks         = operation{"GET", "/api/procedural", true}
	opListWebhooks         = operation{"GET", "/api/webhooks", true}
	opMemoryHistory        = operation{"GET", "/api/memories/{id}/history", true}
	opRecall               = operation{"GET", "/api/recall/unified", true}
	opRecallPrompts        = operation{"POST", "/api/prompts/recall", true}
	opRecordRunbookOutcome = operation{"POST", "/api/procedural/{id}", false}
	opResolveMediaUrl      = operation{"POST", "/api/media/resolve", true}
	opSaveMemory           = operation{"POST", "/api/memories", false}
	opSearchMemories       = operation{"POST", "/api/memories/search", true}
	opSendFeedback         = operation{"POST", "/api/memories/feedback", false}
	opUpdateDoc            = operation{"PATCH", "/api/docs/{id}", false}
	opUpdateMemory         = operation{"PATCH", "/api/memories/{id}", false}
	opUpdateRunbook        = operation{"PATCH", "/api/procedural/{id}", false}
	opUpdateWebhook        = operation{"PUT", "/api/webhooks/{id}", false}
)
