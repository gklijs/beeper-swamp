# @gklijs/beeper

Integrate the [Beeper Desktop](https://www.beeper.com/) local API with swamp.
Beeper Desktop is a unified chat client that bridges WhatsApp, Signal, Telegram,
Discord, Slack, Instagram, Messenger, iMessage, and more. Its local HTTP API
(default `http://127.0.0.1:23373`) exposes those networks over a single token,
so swamp workflows can monitor, search, triage, react, and deliver alerts across
networks that have no public API of their own.

## Installation

```sh
swamp extension install @gklijs/beeper
```

## Configure

Create a behavior instance with an access token from Beeper Desktop (**Settings
-> Developers -> Access token**). The token is marked sensitive, so store the
value in a vault and reference it:

```sh
swamp vault put default BEEPER_ACCESS_TOKEN
```

```yaml
# models/@gklijs/beeper.yaml
type: "@gklijs/beeper"
name: beeper
globalArguments:
  baseUrl: http://127.0.0.1:23373
  accessToken: ${{ vault.get(default, BEEPER_ACCESS_TOKEN) }}
  defaultChatID: "!room:example.com"
```

Verify connectivity and account bridge status:

```sh
swamp behavior run beeper health
```

## Usage

Send an alert from a workflow step (`chatID` falls back to
`globalArguments.defaultChatID` when omitted):

```yaml
# workflows/alert.yaml
steps:
  - name: notify
    type: model_method
    model: beeper
    method: sendMessage
    arguments:
      text: "Integration health check failed"
```

Common CLI operations:

```sh
# Discover unread primary chats or search across networks
swamp behavior run beeper searchChats --inbox primary --unreadOnly true
swamp behavior run beeper searchMessages --query 'incident' --chatType group

# Inspect a chat, read messages, and acknowledge with a reaction
swamp behavior run beeper getChat --chatID '!room:example.com'
swamp behavior run beeper listMessages --chatID '!room:example.com'
swamp behavior run beeper addReaction --messageID 'msg-42' --reactionKey '✅'

# Broadcast and flush transient failures stored in the persistent outbox
swamp behavior run beeper broadcast --chatIDs '["!a:example.com","!b:example.com"]' --text 'deploy done'
swamp behavior run beeper flushQueue
```

## Methods

| Method | Kind | Endpoint | Summary |
| --- | --- | --- | --- |
| `health` | `read` | `GET /v1/accounts` | Probe reachability, latency, and connected bridge counts. |
| `listChats` | `list` | `GET /v1/chats` | Page through recent chats across all accounts (forward or backward). |
| `searchChats` | `list` | `GET /v1/chats/search` | Search chats by query, inbox bucket, type, muted/unread state, label, or activity range. |
| `getChat` | `read` | `GET /v1/chats/{chatID}` | Fetch full chat metadata, reminder state, and participants. |
| `listMessages` | `list` | `GET /v1/chats/{chatID}/messages` | Read paginated message history from one chat. |
| `searchMessages` | `list` | `GET /v1/messages/search` | Literal word search across chats with chat, account, `chatType`, sender, and date filters. |
| `sendMessage` | `action` | `POST /v1/chats/{chatID}/messages` | Send a text message, optionally as a reply. |
| `editMessage` | `action` | `PUT /v1/chats/{chatID}/messages/{messageID}` | Edit the text of an existing message. |
| `deleteMessage` | `delete` | `DELETE /v1/chats/{chatID}/messages/{messageID}` | Delete a message by final ID (idempotent on 404). |
| `addReaction` | `action` | `POST /v1/chats/{chatID}/messages/{messageID}/reactions` | Add an emoji or shortcode reaction to a message. |
| `markChatRead` | `action` | `POST /v1/chats/{chatID}/read` | Mark a chat as read, optionally through a specific message ID. |
| `archiveChat` | `action` | `POST /v1/chats/{chatID}/archive` | Archive (`archived: true`) or unarchive (`archived: false`) a chat. |
| `setReminder` | `action` | `POST /v1/chats/{chatID}/reminders` | Set an ISO-8601 reminder on a chat. |
| `clearReminder` | `delete` | `DELETE /v1/chats/{chatID}/reminders` | Clear an active chat reminder (idempotent on 404). |
| `broadcast` | `action` | `POST /v1/chats/{chatID}/messages` | Send the same text to up to 50 chats; transient failures append to `outbox`. |
| `queueMessage` | `action` | local resource | Append a message to the persistent `outbox` resource for later delivery. |
| `flushQueue` | `action` | `POST /v1/chats/{chatID}/messages` | Deliver queued `outbox` entries (reads stored `outbox` when `pending` is omitted). |
| `checkToken` | `read` | `POST /oauth/introspect` | Introspect the access token and report its status and expiry. |

## Workflows

`workflows/workflow-poll-alerts.yaml` (`@gklijs/beeper-poll-alerts`) runs
`listMessages` and `searchMessages` in parallel, forwards a summary via
`sendMessage`, and drains any earlier transient failures from the stored
`outbox` with `flushQueue`.

## How it works

The extension issues authenticated `Bearer` requests to the Beeper Desktop API
with a 15-second timeout wired to the swamp execution signal, storing results in
non-colliding typed swamp resources (`health`, `chats`, `chats-search`,
`chat-detail-<slug>`, `chat-<slug>`, `msg-<id>`, `msg-update-<id>`,
`reaction-<id>`, `chat-action-<action>-<slug>`, `token`, `search`, `broadcast`,
and `outbox`).

- Paginated routes (`listChats`, `searchChats`, `listMessages`,
  `searchMessages`) preserve both `"before"` and `"after"` cursor directions up
  to a configurable cap and set `truncated` when capped.
- Throttled read requests (`429`) retry automatically honoring `Retry-After`.
- `queueMessage`, `broadcast` (`queueOnFailure: true`), and `flushQueue` share a
  persistent `outbox` resource via `readResource("outbox")` so queued retries
  accumulate safely instead of overwriting prior failures.

Requirements and caveats:

- Beeper Desktop must be running on the same host as the token, and the API is
  bound to loopback only. Under WSL2 the Windows loopback is not reachable from
  Linux; either enable
  [mirrored networking](https://learn.microsoft.com/windows/wsl/networking#mirrored-mode-networking)
  or point `baseUrl` at a Windows port proxy.
- Beeper's API is intended for personal automation. Do not use it for bulk or
  unsolicited messaging.
- The API is local-only; there is no cloud endpoint.

## License

MIT — see LICENSE for details.
