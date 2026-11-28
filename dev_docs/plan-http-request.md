# Plan: the `http_request` tool

A built-in tool that lets an assistant call an HTTP API: fetch data from a
service, create or update something remotely. It is not `web_fetch`: that one
reads pages (GET, HTML to Markdown, through Jina); this one sends a request as
given and returns the response as it is.

Why built in, not cURL or MCP:

- the request goes through the Rust network layer (`services/net`), where every
  call is checked again, as the web tools are;
- Rust supplies explicitly granted credentials at send time. The assistant
  sees the variable name and destination while the value stays on the device;
- structured input and output, the same on Linux and Windows, no shell quoting;
- TyCo applies its chat approvals and leak protection to HTTP calls and
  checks network and credential permissions again in Rust.

## Behavior

### Input

```jsonc
{
  "method": "GET", // GET HEAD POST PUT PATCH DELETE
  "url": "https://api.example.com/v1/items?limit=10",
  "headers": { "Accept": "application/json" },
  "credential": "EXAMPLE_TOKEN", // optional secret variable name
  "body": "…", // text, at most 1 MB; JSON as a string
  "timeoutSeconds": 30, // 1–120
}
```

- `http` and `https` only; no user info in the URL. `http` is allowed (local
  services often have no TLS) but the approval shows it as unencrypted.
- Hop-by-hop headers are dropped as for every request (`DROPPED_HEADERS`);
  `Cookie` is dropped too: there is no cookie jar and no browser session.

### Credentials

In the profile or AI command settings, the user selects an existing secret
variable, an exact HTTP origin (scheme, host and port), a destination header,
and an optional prefix such as `Bearer `. Store the stable variable ID in
the grant. The value stays in the device secret store under `var.<id>`.
Existing webhook bindings are specific to webhooks.

The tool description lists the names and origins of the variables granted
in the current context. The assistant selects one by name with `credential`.
Rust resolves the name to the configured variable ID and looks up the value
only after checking the saved grant and the destination. A missing grant,
missing device value or conflicting caller-supplied header is an error.
Validate configured header names against the same restrictions as request
headers. Only user secret variables are eligible. App provider keys are
excluded. Credential grants confer permission to use the credential, while
request approval is checked independently.

Credential injection requires HTTPS and is limited to the configured header.
Reject secret references in raw request fields. Plain HTTP remains available
for requests without a configured credential.

### Output

```jsonc
{
  "status": 200,
  "statusText": "OK",
  "headers": { "content-type": "application/json", "…": "…" },
  "body": "…", // text, cut at 50 000 characters
  "isTruncated": false,
  "bodyBytes": 1234,
}
```

- Headers: a short allowlist the model needs (`content-type`,
  `content-length`, `location`, `retry-after`, `etag`, `last-modified`,
  `link`, `x-ratelimit-*`, `www-authenticate`); `set-cookie` never.
- Text bodies (`text/*`, JSON, XML, form, JavaScript, a missing type that
  decodes as UTF-8) are returned as text. A binary body gives only its type
  and size. Saving it to a workspace file is a later step.
- The response is read up to 5 MB, then the transfer stops.
- Redact exact matches of the injected secret in returned headers, body,
  errors and logs. Sanitize errors before they cross IPC and redact before
  truncation, including at a response size boundary. The destination server
  receives the credential and may transform it, so substring redaction
  cannot guarantee removal of all representations.
- A 4xx or 5xx status is a result, not a tool error: the model reads the
  error body. Network, DNS, TLS and timeout failures are tool errors.

### Redirects

Follow redirects by hand, up to five hops. Follow same-origin redirects only
when the method and request body stay the same. If a 303 or a 301/302 after
POST would change the method, or the origin changes, return the 3xx and a
sanitized `Location`. A subsequent tool call goes through its own approval,
destination and credential checks. Use the same pinned addresses for
same-origin hops and check each redirect target before sending.

### Addresses

Resolve and classify all addresses in Rust. Reuse the address checks from
`net/image.rs` in a shared `net/address.rs`, with distinct classes for this
tool:

- Public addresses follow the regular request approval policy.
- Loopback and private network addresses follow the same approval policy.
  The card explicitly calls out that the connection is local or private.
- Link-local addresses (including cloud metadata), unspecified addresses,
  multicast, broadcast and reserved ranges are blocked. Reject resolution
  results that mix address classes, and normalize IPv4-mapped IPv6 before
  classifying. Treat CGNAT as private.
- Disable ambient proxies for all calls. Pin approved addresses with
  `resolve_to_addrs` so the socket uses the addresses Rust classified.
  Keep the original hostname for HTTP routing and TLS verification.

## Permissions

New core source `core:http` with one tool, `http_request`, risk `external`.

| Where            | State                                                                        |
| ---------------- | ---------------------------------------------------------------------------- |
| Ask AI           | Never offered                                                                |
| Profile          | Asks by default for public and local destinations                            |
| AI command       | Requires the tool and explicit origin and method rules, including quiet runs |
| Settings → Tools | Global on/off switch                                                         |

Profile approvals:

- Allow once for any eligible request. For GET and HEAD, also offer
  permission to read from that exact origin in this chat. Include the
  address class and credential identity (or absence) in the session scope.
- POST, PUT, PATCH and DELETE ask for each call by default. Profile settings
  can explicitly allow a specific method at an exact origin. Persistent
  origin/method rules are also available for GET and HEAD. A rule records
  the approved address class so a public hostname moving to private IPs
  needs a fresh approval. OPTIONS is outside the initial method set.
- The approval card shows the method, URL, headers and a bounded body
  preview, with sensitive values obscured. Show the credential name,
  unencrypted HTTP and local/private destinations where applicable. Show
  the scope of any remembered decision on the action that grants it.
- Show only rule-scoped choices on the approval card. A decision on one
  request never grants unrestricted access to the tool.

AI commands run without interactive approvals. The tool whitelist makes
`http_request` available, then Rust checks the configured origin, method
and address class for every call. Credential grants use the same model as
profiles and are independent of network rules. A call outside the rules fails without a
connection. A profile invoking an AI command is still subject to TyCo's
existing approval policy for invoking the command itself.

Leak protection:

- Use `origin:<origin>` as the leak target. If the chat holds personal data,
  an outgoing call to an origin without leak consent asks even when an
  origin/method rule would otherwise allow it. Leak consent does not grant
  permission to run other methods or to use credentials.
- Treat every HTTP response as potentially personal and untrusted
  (`readsPersonalData` and `givesUntrustedContent`). Preserve those marks when
  restoring the chat. In a batch, do not send later requests on an approval
  decision made before newly read personal data was recorded.
- AI commands have no interactive leak approval. Their configured
  destinations and methods bound what the command can send.

Rust enforces global/source availability, command rules, address policy and
credential grants from the actual `ToolCallContext`. Prepare a request in
Rust without sending it, then use the resolved address class in the profile
approval card. Execute the same immutable prepared request through an
opaque, short-lived, single-use handle bound to its context. Recheck policy
at execution so a revoked rule or grant takes effect. Preparation must not
read the secret value or send an HTTP request. Profile interaction continues
to use the chat approval flow.

Quiet runs: add `core:http` to `isQuietTool` and
`command_library::quiet_run_error`.

## Implementation

Rust, `src-tauri/src/services/ai_tools/http.rs` (logic, no `AppHandle`):

1. Define the request, prepared metadata and response wire types (`ts_rs`).
   Validate method, scheme, size, timeout, headers and credential selection.
2. Add DNS classification, the pinned client, prepared request lifecycle,
   redirect handling, capped response reading, decoding and redaction.
3. Reuse the controlled fetch abort handle so cancellation stops resolution
   and transfer. Apply the timeout across the request and redirect chain,
   excluding time spent waiting for user approval.
4. Add context-specific origin/method rules and credential grants. Store
   the metadata in user settings and keep credential values device-local.
   Enforce global disable and command rules in `ai_tools/permissions.rs`.
5. Add thin preparation and execution adapters in `commands/`, then run
   `pnpm generate:desktop`.

Frontend:

1. Add `lib/chat-tools/http-tools.ts` and wire preparation, approval preview,
   scoped approval keys and execution into the chat tool lifecycle.
2. Add `HTTP_SOURCE` and `mdi:api` to the catalog and enable quiet-run support.
3. Wire the provider into profiles and AI commands. Leave `ASK_AI_CORE_IDS`
   unchanged.
4. Add global tool availability and profile/command settings for origin and
   method rules and credential grants. Show missing device credentials and
   incomplete command rules before running where possible.
5. Add localized messages in every locale.

Docs: update `docs/assistant-capabilities.md` and the relevant sections of
`dev_docs/architecture.md`, `dev_docs/desktop-api.md` and
`dev_docs/config-storage.md` when shipping.

## Tests

- Rust unit tests: validation, grant and namespace checks, exact origin
  matching, HTTPS-only injection, header conflicts, IP classes, redirect
  rules, handling of stale or replayed handles, truncation and redaction.
- Rust `integration_http_*`: local destination policy, pinned resolution,
  blocked mixed DNS answers, redirects, timeout, cancellation and size cap.
  Check that no HTTP connection starts during preparation or after denial.
- Frontend tests: local approval preview, scoping by origin, method and
  credential, profile rules, credential names without values, and quiet-run
  behavior. Include a batch regression for leak consent and method approval.

## Out of scope for now

- Secrets in the query or body, OAuth flows, client certificates.
- Saving a binary response to the workspace.
- Global method and destination rules, OPTIONS, custom network proxies.
- Streaming responses (SSE), WebSocket.
