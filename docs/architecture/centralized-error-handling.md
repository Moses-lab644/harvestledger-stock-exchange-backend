# Centralized Safe HTTP Error Handling
## 1. Error Classification Model (`src/errors/app-error.ts`)
HarvestLedger separates expected domain/operational failures from unexpected software defects at the Fastify application boundary (`src/errors/http-error-handler.ts`):
| Category | Application Error Class | HTTP Status | Machine Code | Client Response Behaviour |
| :--- | :--- | :--- | :--- | :--- |
| **Client Input / Schema Failure** | `ValidationAppError`, Fastify AJV `validation`, or JSON syntax error | `400` | `VALIDATION_ERROR` | Safe validation description (`{ error: { code, message } }`) + `x-request-id` header. Unrecognized errors carrying `statusCode: 400` are treated as untrusted faults and mapped to `500 INTERNAL_SERVER_ERROR`. |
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
2. **Why Operators Receive Rich, Sanitized Structured Logs:** When a client reports a failed request using its `x-request-id` response header, on-call engineers need immediate root-cause context (`requestId`, `method`, `url`, `statusCode`, `errorCode`, `errorType`, `diagnosticDetail`, and sanitized `stack` for `5xx` faults). `sanitizeDiagnosticText()` strips `user:password@` credentials from any PostgreSQL URLs before writing logs so logs remain both actionable and secret-safe.

