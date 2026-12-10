# Centralized Safe HTTP Error Handling
## 1. Error Classification Model (`src/errors/app-error.ts`)
HarvestLedger separates expected domain/operational failures from unexpected software defects at the Fastify application boundary (`src/errors/http-error-handler.ts`):
| Category | Application Error Class | HTTP Status | Machine Code | Client Response Behaviour |
| :--- | :--- | :--- | :--- | :--- |
| **Client Input / Schema / Body Failure** | ValidationAppError, Fastify FST_ERR_VALIDATION, FST_ERR_CTP_INVALID_JSON_BODY, or FST_ERR_CTP_EMPTY_JSON_BODY | 400 | VALIDATION_ERROR | Safe validation description ({ error: { code, message } }, 'Malformed JSON request body', or 'Empty JSON request body') + x-request-id header. Arbitrary thrown errors carrying statusCode: 400 or synthetic alidation arrays without FST_ERR_VALIDATION are treated as untrusted faults and mapped to 500 INTERNAL_SERVER_ERROR. |
| **Oversized Request Body** | Fastify FST_ERR_CTP_BODY_TOO_LARGE | 413 | PAYLOAD_TOO_LARGE | Fixed 'Request body exceeds maximum allowed size' without echoing payload content + x-request-id header. |
| **Unknown Route / Method** | Global `setNotFoundHandler` | `404` | `not_found` | Fixed `{ error: "not_found", message: "Route not found" }` without echoing path input + `x-request-id` header. |
| **Duplicate / State Conflict** | `ConflictAppError` | `409` | `CONFLICT` | Safe conflict message + `x-request-id` header. |
| **Unsupported Content-Type** | `UnsupportedMediaTypeAppError` | `415` | `UNSUPPORTED_MEDIA_TYPE` | `"Unsupported Media Type: expected application/json"` + `x-request-id` header. |
| **Domain Rule Rejection** | `UnprocessableDomainAppError` | `422` | `UNPROCESSABLE_ENTITY` | Safe domain rule explanation + `x-request-id` header. |
| **Invalid Configuration** | `ConfigurationAppError` / `ConfigError` | `500` | `CONFIGURATION_ERROR` | Generic `"Service configuration error"`—never exposes setting values or URLs. |
| **Unavailable Dependency** | `DependencyUnavailableAppError` | `503` | `DEPENDENCY_UNAVAILABLE` | Generic `"Service dependency unavailable"`—never exposes hostnames, sockets, or credentials. |
| **Unexpected Software Defect** | Any unhandled `Error` or throwable | `500` | `INTERNAL_SERVER_ERROR` | Generic `"Internal Server Error"`—strips stack traces, SQL text, and connection strings. |
## 2. Client Contract Stability vs. Operator Diagnostics Trade-Off
Centralized error handling deliberately balances two competing needs:
1. **Why API Clients Receive Minimal, Stable Contracts:** External supplier ERPs and warehouse systems require deterministic HTTP status codes and machine-readable `error.code` values so automated retries and alerting work reliably. Exposing raw stack traces, PostgreSQL constraint SQL, or connection strings in HTTP responses would create security vulnerabilities (credential/topology disclosure) and brittle client coupling to internal implementation details.
2. **Why Operators Receive Bounded, Sanitized Structured Logs:** When a client reports a failed request using its `x-request-id` response header, on-call engineers need immediate root-cause context (`requestId`, `method`, `url`, `statusCode`, `errorCode`, `errorType`, and safe `diagnosticDetail`). `sanitizeDiagnosticText()` redacts `user:password@` credentials from curated operational diagnostics, while unexpected runtime exceptions record bounded metadata (`errorType` and `'Unhandled runtime exception'`) without logging raw untrusted error messages or stack traces that could carry arbitrary secret tokens.
