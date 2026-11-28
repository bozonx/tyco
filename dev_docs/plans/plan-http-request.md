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

One tool covers both everyday and developer use. What differs is which
destinations a profile or command may reach (see "Network access"), and Rust
enforces that whatever the model is told.

Threat model: the model and everything it reads (web pages, API responses,
selected text given to an AI command) are untrusted. The webview is trusted to
collect the user's interactive decisions, as for every other tool. Rust cannot
verify that a user answered "allow once", but it enforces everything that is
configuration: tool availability, network access, command rules, credential
grants and address classes.

## Behavior

### Input

```jsonc
{
  "method": "GET", // GET HEAD POST PUT PATCH DELETE
  "url": "https://api.example.com/v1/items?limit=10",
  "headers": { "Accept": "application/json" },
  "credential": "EXAMPLE_TOKEN", // optional secret variable name
  "json": { "name": "…" }, // a JSON body, or
  "body": "…", // a text body; at most 1 MB either way
  "timeoutSeconds": 30, // 1–120
}
```

- `http` and `https` only; no user info in the URL. Which scheme may reach
  which destination is up to the network access (below).
- `json` and `body` exclude each other. `json` sets `Content-Type:
application/json` unless a header sets it; `body` sets nothing by default.
- Hop-by-hop headers are dropped as for every request (`DROPPED_HEADERS`);
  `Cookie` and `Proxy-Authorization` are dropped too: there is no cookie jar,
  no browser session and no proxy.

### Credentials

In the profile or AI command settings, the user grants an existing secret
variable to an exact HTTP origin (scheme, host and port), with a destination
header and an optional prefix such as `Bearer `. The grant stores the stable
variable ID; the value stays in the device secret store under `var.<id>`.

The tool description lists the names and origins of the variables granted in
the current context. The assistant selects one by name with `credential`; Rust
resolves the pair (name, request origin) to a grant, so one variable may be
granted to several origins. Rust looks up the value only after checking the
saved grant and the destination. A missing grant, missing device value or
conflicting caller-supplied header is an error.

- Only user secret variables are eligible; app provider keys are excluded.
- Configured header names follow the same restrictions as request headers.
- A grant confers permission to use the credential; request approval is
  checked independently.
- The value is injected only into the configured header. Secret references
  (`tyco-secret:`) in raw request fields are rejected.
- `http_request` reads the value itself and never through the reference
  mechanism of the proxy: a grant does not add its origin to
  `NetworkPolicy::bind_variable_secrets`, so a granted variable stays
  unusable for `fetch_url` and webhooks other than its own.
- Injection requires HTTPS, except to an `http://` origin on this computer
  (loopback) or on the local network when that network access is enabled for
  the context. Never over plain HTTP to the internet. The approval card marks
  an unencrypted credential.
- Checking whether a granted value exists on the device (preparation, the
  settings) must not unlock the vault; reading the value at send time may.

### Output

```jsonc
{
  "status": 200,
  "statusText": "OK",
  "headers": { "content-type": "application/json", "…": "…" },
  "body": "…", // text, cut to the tool's output budget
  "isTruncated": false,
  "bodyBytes": 1234,
}
```

- Headers: a short allowlist the model needs (`content-type`,
  `content-length`, `location`, `retry-after`, `etag`, `last-modified`,
  `link`, `x-ratelimit-*`, `www-authenticate`); `set-cookie` never.
- Text bodies (`text/*`, JSON, XML, form, JavaScript, a missing type that
  decodes as UTF-8) are returned as text. A binary body gives only its type
  and size. Saving it to the profile files is a later step.
- The text is cut to `outputLimitCharacters`, the budget every tool gets
  (as `web_fetch`), at most 50 000 characters. There is no offset paging:
  repeating a request is not guaranteed to give the same response.
- The response is read up to 5 MB, then the transfer stops.
- Redact exact matches of the injected secret in returned headers, body,
  errors and logs. Sanitize errors before they cross IPC and redact before
  truncation, including at a response size boundary. The destination server
  receives the credential and may transform it, so substring redaction
  cannot guarantee removal of all representations.
- A 4xx or 5xx status is a result, not a tool error: the model reads the
  error body. Network, DNS, TLS and timeout failures are tool errors.
- The result says whether it is sensitive: a response to a request with a
  credential or from a loopback or private address. See "Leak protection".

### Redirects

Follow redirects by hand, up to five hops. Follow same-origin redirects only
when the method and request body stay the same. If a 303 or a 301/302 after
POST would change the method, or the origin changes, return the 3xx and a
sanitized `Location`. A subsequent tool call goes through its own approval,
destination and credential checks. Use the same pinned addresses for
same-origin hops and check each redirect target before sending.

### Addresses

Resolve and classify all addresses in Rust. Move the address checks of
`net/image.rs` into a shared `net/address.rs` that returns a class instead of
a yes/no:

| Class    | Addresses                                                                                                                    |
| -------- | ---------------------------------------------------------------------------------------------------------------------------- |
| public   | everything not listed below                                                                                                  |
| loopback | `127.0.0.0/8`, `::1`                                                                                                         |
| private  | `10/8`, `172.16/12`, `192.168/16`, CGNAT `100.64/10`, ULA `fc00::/7`                                                         |
| blocked  | link-local (`169.254/16`, `fe80::/10`, cloud metadata), unspecified, multicast, broadcast, reserved and documentation ranges |

- Normalize IPv4-mapped IPv6 before classifying. Classify the IPv4 address
  embedded in NAT64 (`64:ff9b::/96`), 6to4 (`2002::/16`) and Teredo
  (`2001::/32`) addresses as that IPv4 address.
- Reject resolution results that mix classes.
- Disable ambient proxies for all calls. Pin the classified addresses with
  `resolve_to_addrs`, keeping the original hostname for HTTP routing and TLS
  verification.
- TLS uses the system roots only; a self-signed certificate fails (see "Out
  of scope").

## Permissions

New core source `core:http` with one tool, `http_request`, risk `external`.

| Where            | State                                                              |
| ---------------- | ------------------------------------------------------------------ |
| Ask AI           | Never offered                                                      |
| Profile          | Asks by default                                                    |
| AI command       | Requires the tool in the whitelist; command rules bound every call |
| Settings → Tools | Global on/off switch                                               |

### Network access

The destinations a call may reach, by address class and scheme. A profile and
an AI command each have the setting; Rust checks it on every call.

| Access                   | Profile default     | AI command default |
| ------------------------ | ------------------- | ------------------ |
| Internet over HTTPS      | regular approvals   | allowed            |
| Internet over plain HTTP | asks for every call | off                |
| Local network (private)  | asks for every call | off                |
| This computer (loopback) | asks for every call | off                |
| Blocked class            | never               | never              |

- "Asks for every call": the call runs only after "allow once"; the card
  offers no chat-wide or persistent choice and calls out plain HTTP, local
  network or this computer. No rule or chat approval skips this question.
- An advanced user turns an access to "regular" in the profile: its calls
  then follow the same approvals as internet HTTPS calls. An access can also
  be turned off.
- Local network and loopback settings are device fields of the profile
  (`x-scope: device`): an address such as `192.168.1.10` means another
  machine on another network. The same holds for credential grants and rules
  whose origin is a private or loopback address or a single-label host name.
- AI commands run without questions, so plain HTTP, local network and
  loopback are off unless the command enables them; even then only listed
  origins are reachable (below).

### Profile approvals

The approval key is `http_request:<read|write:<method>>:<origin>:<credential
name or none>`, plus the address class when the URL host is an IP literal or
`localhost`. A key for a host name assumes `public`. The frontend decides
synchronously and cannot know the resolved class; Rust receives the class
the approval assumed and refuses the call with `addressClassChanged` when the
resolution differs. The chat then drops the chat approval of that key, so the
model's next call asks again with the real class on the card.

- GET and HEAD: allow once, for this chat at this origin, or always at this
  origin.
- POST, PUT, PATCH and DELETE: allow once, or always for this method at this
  origin. No chat-wide approval.
- "Always" writes an origin/method rule into the profile, recording the
  address class; the profile settings list these rules for removal. There is
  no editor for entering rules by hand. A rule covers only its address class.
- A decision never grants the tool unrestricted access; the card shows the
  scope of a remembered decision on the action that grants it.
- The approval card shows the method, URL, headers and a bounded body
  preview, with sensitive values obscured, the credential name, unencrypted
  HTTP and the address class.
- Calls of one step with POST, PUT, PATCH or DELETE are not offered "allow
  all": each is answered on its own card.
- Calls with a write method or a credential set `asksAfterUntrustedContent`:
  once the chat took in untrusted content, they ask even under a rule, unless
  allowed for the chat. A response is untrusted content for every other
  origin; a call to the origin whose response alone made the chat untrusted
  does not ask for that reason.

### AI commands

AI commands run without interactive approvals. The tool whitelist makes
`http_request` available, then Rust checks every call:

- GET and HEAD over HTTPS to public addresses are allowed anywhere, like
  `web_fetch` in a command (`commandRisk` already counts that as `external`).
- Write methods, plain HTTP, local network and loopback need an explicit
  origin rule with its methods. A credential needs a grant, which already
  names its origin.
- A call outside the rules fails without a connection.
- A profile invoking an AI command is still subject to TyCo's existing
  approval policy for invoking the command itself.

### Leak protection

- The leak target is `origin:<origin>`. `web_fetch` keeps `host:<host>`;
  consent given to one does not cover the other.
- If the chat holds personal data, a call to an origin without leak consent
  asks even when a rule allows it. An origin/method rule and a chat approval
  give leak consent for their origin. Leak consent does not grant other
  methods or credentials.
- Only a sensitive result (credential, loopback, private) marks the chat as
  holding personal data. Every result is untrusted content
  (`givesUntrustedContent`). A public response without a credential is no
  more personal than a fetched page.
- The sensitivity mark is per result: the tool result keeps it, and restoring
  the chat reads it. A stored `http_request` result without the mark counts
  as personal.
- AI commands have no interactive leak approval; their rules bound what the
  command can send.

### Enforcement

Rust enforces global/source availability, network access, command rules,
address policy and credential grants from the actual `ToolCallContext`.
Prepare a request in Rust without sending it, then use the resolved address
class in the profile approval card. Execute the same immutable prepared
request through an opaque, short-lived, single-use handle bound to its
context. The handle guarantees that what is sent is what the card showed; it
does not prove the user answered. Recheck policy at execution so a revoked
rule or grant takes effect. Preparation must not read the secret value or
send an HTTP request.

Quiet runs: add `core:http` to `isQuietTool` and
`command_library::quiet_run_error`.

## Implementation

Rust, `src-tauri/src/services/ai_tools/http.rs` (logic, no `AppHandle`):

1. Define the request, prepared metadata and response wire types (`ts_rs`).
   Validate method, scheme, size, timeout, headers, `json`/`body` and
   credential selection.
2. Add `net/address.rs` with the classes, then the pinned client, prepared
   request lifecycle, redirect handling, capped response reading, decoding,
   redaction and the sensitivity mark.
3. Reuse the controlled fetch abort handle so cancellation stops resolution
   and transfer. Apply the timeout across the request and redirect chain,
   excluding time spent waiting for user approval.
4. Add network access, origin/method rules and credential grants to profile
   and command settings, the local ones as device fields. Keep credential
   values device-local. Enforce global disable, network access and command
   rules in `ai_tools/permissions.rs`.
5. Add thin preparation and execution adapters in `commands/`, then run
   `pnpm generate:desktop`.

Frontend:

1. Add `lib/chat-tools/http-tools.ts` and wire preparation, approval preview,
   approval keys, `addressClassChanged` and execution into the chat tool
   lifecycle.
2. Support a per-result sensitivity mark in the chat tool loop and history
   restore, and approvals without "allow all" for some calls.
3. Add `HTTP_SOURCE` and `mdi:api` to the catalog and enable quiet-run support.
4. Wire the provider into profiles and AI commands. Leave `ASK_AI_CORE_IDS`
   unchanged.
5. Add global tool availability and profile/command settings for network
   access, saved rules and credential grants. Show missing device credentials
   and incomplete command rules before running where possible.
6. Add localized messages in every locale.

Docs: update `docs/assistant-capabilities.md` and the relevant sections of
`dev_docs/architecture.md` (approvals, leak protection),
`dev_docs/desktop-api.md` and `dev_docs/config-storage.md` when shipping.

## Tests

- Rust unit tests: validation, grant lookup by name and origin, exact origin
  matching, injection scheme rules, header conflicts, address classes
  (embedded IPv4, mapped IPv6), network access per context, command rules,
  redirect rules, stale or replayed handles, `addressClassChanged`,
  truncation, redaction and the sensitivity mark.
- Rust `integration_http_*`: local destination policy, pinned resolution,
  blocked mixed DNS answers, redirects, timeout, cancellation and size cap.
  Check that no HTTP connection starts during preparation or after denial.
- Frontend tests: approval keys and their scope by method, origin, class and
  credential; "asks for every call" offering only "allow once"; saved rules;
  no "allow all" for write methods; asking after untrusted content; leak
  consent from rules; sensitivity restored from history; credential names
  without values; quiet-run behavior.

## Out of scope for now

- Secrets in the query or body, OAuth flows, client certificates.
- Self-signed or pinned certificates for local HTTPS services.
- Path prefixes in rules and grants.
- Saving a binary response to the profile files.
- Global method and destination rules, OPTIONS, custom network proxies.
- Streaming responses (SSE), WebSocket.
