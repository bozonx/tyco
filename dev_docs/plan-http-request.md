# Plan: the `http_request` tool

A built-in tool that lets an assistant call an HTTP API: fetch data from a
service, create or update something remotely. It is not `web_fetch`: that one
reads pages (GET, HTML to Markdown, through Jina); this one sends a request as
given and returns the response as it is.

Why built in, not cURL or MCP:

- the request goes through the Rust network layer (`services/net`), where every
  call is checked again, as the web tools are;
- secrets stay in the secret store: the model writes `tyco-secret:<id>`, Rust
  puts the value in only for the origins the secret is bound to
  (`request::prepare`), so a key can never be sent elsewhere;
- structured input and output, the same on Linux and Windows, no shell quoting;
- the chat's approvals and leak protection apply; an MCP server bypasses both.

## Behavior

### Input

```jsonc
{
  "method": "GET", // GET HEAD POST PUT PATCH DELETE
  "url": "https://api.example.com/v1/items?limit=10",
  "headers": { "Authorization": "Bearer tyco-secret:var.example_token" },
  "body": "…", // text, at most 1 MB; JSON as a string
  "timeoutSeconds": 30, // 1–120
}
```

- `http` and `https` only; no user info in the URL. `http` is allowed (local
  services often have no TLS) but the approval shows it as unencrypted.
- Hop-by-hop headers are dropped as for every request (`DROPPED_HEADERS`);
  `Cookie` is dropped too: there is no cookie jar and no browser session.
- Secrets: only secret variables (`var.*`, set by the user, bound to origins)
  may be referenced, in headers and the query string. Provider keys
  (`llm.*`, `stt.*`, `translation.*`, `web.*`) are refused even at their own
  origin: the user stored them for the app, not for the agent. The tool
  description lists the secret variables by id with their origins, never
  their values. Secrets in the body: not in the first version.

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
- Every value of a secret the request used is replaced by `[secret]` in the
  returned headers and body: an echo service must not show the key to the
  model.
- A 4xx or 5xx status is a result, not a tool error: the model reads the
  error body. Network, DNS, TLS and timeout failures are tool errors.

### Redirects

Followed by hand, at most 5. A redirect within the same origin is followed;
`303`, and `301`/`302` after a POST, turn into GET without a body. A redirect
to another origin is not followed: the result is the `3xx` with its
`Location`, and the model calls again. That call is a new one for approvals,
leak protection and secret binding.

### Addresses

The resolved addresses are checked and pinned (`resolve_to_addrs`), like
`net/image.rs` does, so DNS rebinding cannot reach a different address than
the one checked. Move `is_public_address` from `image.rs` to a shared
`net/address.rs`.

- Public addresses: allowed.
- Loopback, private, link-local, CGNAT and the like (`169.254.169.254`, the
  router, `localhost`): **local network**. A profile reaches it only when its
  "Local network" switch is on (off by default); the approval of such a call
  says so. An AI command reaches it when the tool is on its whitelist: the
  whitelist is full access.
- No ambient proxy for local addresses (`no_proxy`); public requests use the
  same client settings as the rest of the app's requests.

## Permissions

New core source `core:http` with one tool, `http_request`, risk `external`.

| Where            | State                                                                               |
| ---------------- | ----------------------------------------------------------------------------------- |
| Ask AI           | never                                                                               |
| Profile          | on, **asks** (`defaultPolicy` from the `external` risk), can be set to allow or off |
| AI command       | only on its whitelist; then it runs without asking, quiet runs too                  |
| Settings → Tools | can be switched off everywhere                                                      |

Approvals in a profile chat:

- The approval key is the origin plus the kind of the method (`read` for GET
  and HEAD, `write` for the rest), via `approvalScope`: "allow in this chat"
  for `GET api.github.com` does not allow `DELETE` there, nor another host.
- "Always allow" raises the tool's policy for the profile, as for other
  tools. Per-origin rules in the profile are a later step if needed.
- The approval card shows the method, the whole URL, the headers (a secret as
  its id), the first lines of the body, and a mark for `http` and for a local
  address (`preview`).

Leak protection:

- `leakTarget`: `origin:<origin>`. Once the chat holds personal data, a call
  to a new origin asks even when the tool is allowed; "allow in this chat"
  remembers the origin.
- `readsPersonalData`: a call is personal when it sent a secret or reached the
  local network: an authenticated API answers with the user's own data.
  This needs a per-call flag; the registry has `readsPersonalData` per tool,
  so add `readsPersonalDataFor?(input)` next to it.
- `givesUntrustedContent: true`: whatever a server returns may try to steer
  the model, so memory changes ask afterwards.

Rust checks every call again (`ensure_http_tool_allowed` in
`ai_tools/permissions.rs`, by `ToolCallContext`): the source and the tool are
not switched off, the profile has it on, or the command's whitelist names it;
the local network only for a profile with the switch on or an AI command. It
does not know whether the user was asked, as for every tool.

Quiet runs: add `core:http` to `isQuietTool` and to
`command_library::quiet_run_error`.

## Implementation

Rust, `src-tauri/src/services/ai_tools/http.rs` (logic, no `AppHandle`):

1. `HttpToolRequest` / `HttpToolResponse` wire types (`ts_rs`), validation
   (method, scheme, size, timeout, headers), secret check (only `var.*`).
2. Address resolution and classification, pinned client, manual redirects,
   capped body reading, decoding and truncation, secret redaction.
3. Cancellation: reuse the controlled fetch of `net/http.rs`
   (`run_fetch_controlled`) or its abort handle, so an aborted chat step stops
   the transfer.
4. `ensure_http_tool_allowed` and the local-network rule in `permissions.rs`;
   the profile switch `AiProfile.tools.isLocalNetworkAllowed` (or next to the
   project permissions; decide with `config-storage.md`).
5. Command `ai_http_request` in `commands/` as an adapter only; then
   `pnpm generate:desktop`.

Frontend:

1. `lib/chat-tools/http-tools.ts`: the provider, its description (with the
   secret variable ids and origins), `approvalScope`, `leakTarget`,
   `readsPersonalDataFor`, `preview`; through `lib/desktop/`.
2. Catalog: `HTTP_SOURCE` in `tool-catalog-entries.ts`, labels and risk, the
   icon (`mdi:api`), `isQuietTool`.
3. Wire the provider into the profile chat and the AI command providers
   (`stores/operations.ts`), never into Ask AI (`ASK_AI_CORE_IDS` unchanged).
4. Settings: the tool appears in Settings → Tools, the profile tools section
   and the AI command "Add tool" dialog by the catalog; the profile gets the
   "Local network" switch with a hint.
5. i18n in every locale.

Docs:

- `docs/assistant-capabilities.md`: what the tool can reach, the default
  (asks), the local network switch, secrets, AI commands with full access.
- `dev_docs/architecture.md`, "Tool sources and permissions": the source, the
  approval key, the leak rules; `dev_docs/desktop-api.md` for the command;
  `dev_docs/config-storage.md` for the new profile field.

## Tests

- Rust unit (`ai_tools/http.rs`): validation, refused provider secrets, a
  secret not bound to the origin, address classes (reuse the `image.rs`
  cases), redirect rules, header allowlist, truncation, binary bodies,
  redaction of secret values, permission checks per context.
- Rust `integration_http_*` with a local server: redirects, the size cap, the
  timeout, cancellation, the pinned address, local network refused without
  the switch.
- Frontend: `http-tools.test.ts` (approval scope, leak target, personal data
  per call, the description listing secrets without values), `tool-catalog`
  states in every scope, the quiet-tool check, the profile switch in the
  settings component test.

## Out of scope for now

- Secrets in the body, OAuth flows, client certificates.
- Saving a binary response to the workspace.
- Per-origin rules in the profile.
- Streaming responses (SSE), WebSocket.
