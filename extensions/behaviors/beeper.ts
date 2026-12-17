/**
 * Beeper Desktop behavior for swamp.
 *
 * Talks to the Beeper Desktop local HTTP API (default
 * `http://127.0.0.1:23373`) to probe account health, list and search chats,
 * inspect chat details, read/search/send/edit/delete messages, react to
 * messages, triage chats (mark read, archive, reminders), broadcast with a
 * persistent retry outbox, and introspect the access token.
 *
 * @module
 */

import { z } from "npm:zod@4";

/** Default Beeper Desktop API base URL. */
const DEFAULT_BASE_URL = "http://127.0.0.1:23373";

/** Per-request timeout in milliseconds. */
const DEFAULT_TIMEOUT_MS = 15_000;

/** Maximum number of retries when the API answers 429. */
const MAX_THROTTLE_RETRIES = 2;

/** Global arguments accepted by every Beeper method. */
const BeeperGlobalArgsSchema = z.object({
  baseUrl: z
    .url()
    .default(DEFAULT_BASE_URL)
    .describe(
      "Base URL of the Beeper Desktop API. Defaults to http://127.0.0.1:23373. " +
        "When running under WSL2 use the Windows host IP or enable WSL mirrored networking.",
    ),
  accessToken: z
    .string()
    .min(1)
    .meta({ sensitive: true })
    .describe(
      "Beeper Desktop access token (Beeper Desktop -> Settings -> Developers -> Access token).",
    ),
  defaultChatID: z
    .string()
    .min(1)
    .optional()
    .describe("Chat ID used by methods whose arguments omit chatID."),
});

/** Resolved global arguments. */
type BeeperGlobalArgs = z.infer<typeof BeeperGlobalArgsSchema>;

/** Shared execution context passed by swamp to behavior methods. */
interface BeeperMethodContext {
  globalArgs: BeeperGlobalArgs;
  logger: {
    info(msg: string, ...args: unknown[]): void;
    warning?(msg: string, ...args: unknown[]): void;
  };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
  readResource?: (
    name: string,
    version?: number,
  ) => Promise<Record<string, unknown> | null>;
  signal?: AbortSignal;
}

/** One connected account as reported by the Beeper API. */
const AccountSchema = z.object({
  accountID: z.string(),
  network: z.string(),
  status: z.string(),
});

/** One chat participant as reported by the Beeper API. */
const ParticipantSchema = z.object({
  id: z.string(),
  fullName: z.string().optional(),
  username: z.string().optional(),
  isSelf: z.boolean(),
  isAdmin: z.boolean(),
  cannotMessage: z.boolean(),
});

/** Chat reminder metadata as reported by the Beeper API. */
const ReminderInfoSchema = z.object({
  remindAt: z.string(),
  dismissOnIncomingMessage: z.boolean(),
});

/** One chat summary as reported by the Beeper API. */
const ChatSchema = z.object({
  id: z.string(),
  localChatID: z.string().optional(),
  accountID: z.string(),
  network: z.string(),
  title: z.string().optional(),
  type: z.string().optional(),
  unreadCount: z.number().int(),
  isMuted: z.boolean(),
  isArchived: z.boolean(),
  lastActivity: z.string().optional(),
});

/** Detailed chat record returned by `getChat` and `markChatRead`. */
const ChatDetailSchema = ChatSchema.extend({
  isPinned: z.boolean(),
  isLowPriority: z.boolean(),
  isMarkedUnread: z.boolean(),
  isReadOnly: z.boolean(),
  unreadMentionsCount: z.number().int(),
  reminder: ReminderInfoSchema.optional(),
  participants: z.array(ParticipantSchema),
  participantTotal: z.number().int(),
  fetchedAt: z.string(),
});

/** One message as reported by the Beeper API. */
const MessageSchema = z.object({
  id: z.string(),
  senderID: z.string(),
  senderName: z.string().optional(),
  timestamp: z.string(),
  text: z.string().optional(),
  type: z.string().optional(),
  isSender: z.boolean(),
  isDeleted: z.boolean(),
  isHidden: z.boolean(),
  linkedMessageID: z.string().optional(),
});

/** Output of the `health` method. */
const HealthSchema = z.object({
  ok: z.boolean(),
  baseUrl: z.string(),
  latencyMs: z.number().int(),
  accountCount: z.number().int(),
  connectedCount: z.number().int(),
  degraded: z.boolean(),
  accounts: z.array(AccountSchema),
  checkedAt: z.string(),
});

/** Output of the `listChats` and `searchChats` methods. */
const ChatsSchema = z.object({
  chats: z.array(ChatSchema),
  count: z.number().int(),
  truncated: z.boolean(),
  oldestCursor: z.string().optional(),
  newestCursor: z.string().optional(),
  fetchedAt: z.string(),
});

/** Output of the `listMessages` method. */
const MessagesSchema = z.object({
  chatID: z.string(),
  messages: z.array(MessageSchema),
  count: z.number().int(),
  truncated: z.boolean(),
  oldestCursor: z.string().optional(),
  newestCursor: z.string().optional(),
  fetchedAt: z.string(),
});

/** Output of the `sendMessage` method. */
const SentMessageSchema = z.object({
  chatID: z.string(),
  pendingMessageID: z.string(),
  text: z.string(),
  replyToMessageID: z.string().optional(),
  sentAt: z.string(),
});

/** Output of the `editMessage` and `deleteMessage` methods. */
const MessageUpdateSchema = z.object({
  chatID: z.string(),
  messageID: z.string(),
  action: z.enum(["edit", "delete"]),
  text: z.string().optional(),
  forEveryone: z.boolean().optional(),
  alreadyDeleted: z.boolean().optional(),
  editedTimestamp: z.string().optional(),
  performedAt: z.string(),
});

/** Output of the `addReaction` method. */
const ReactionSchema = z.object({
  chatID: z.string(),
  messageID: z.string(),
  reactionKey: z.string(),
  success: z.boolean(),
  transactionID: z.string().optional(),
  reactedAt: z.string(),
});

/** Output of chat triage actions (`archiveChat`, `setReminder`, `clearReminder`). */
const ChatActionSchema = z.object({
  chatID: z.string(),
  action: z.enum(["archive", "unarchive", "setReminder", "clearReminder"]),
  remindAt: z.string().optional(),
  dismissOnIncomingMessage: z.boolean().optional(),
  alreadyCleared: z.boolean().optional(),
  performedAt: z.string(),
});

/** Output of the `searchMessages` method. */
const SearchResultsSchema = z.object({
  query: z.string(),
  messages: z.array(MessageSchema.extend({
    chatID: z.string().optional(),
  })),
  count: z.number().int(),
  truncated: z.boolean(),
  oldestCursor: z.string().optional(),
  newestCursor: z.string().optional(),
  fetchedAt: z.string(),
});

/** Output of the `broadcast` method. */
const BroadcastSchema = z.object({
  text: z.string(),
  sent: z.array(SentMessageSchema),
  failed: z.array(z.object({
    chatID: z.string(),
    error: z.string(),
  })),
  sentCount: z.number().int(),
  failedCount: z.number().int(),
  sentAt: z.string(),
});

/** One queued message stored in the `outbox` resource. */
const QueuedMessageSchema = z.object({
  chatID: z.string(),
  text: z.string(),
  replyToMessageID: z.string().optional(),
  queuedAt: z.string(),
  lastError: z.string().optional(),
});

/** Output of the `queueMessage` / `flushQueue` methods. */
const QueueSchema = z.object({
  pending: z.array(QueuedMessageSchema),
  flushed: z.array(SentMessageSchema).optional(),
  failed: z.array(z.object({
    chatID: z.string(),
    error: z.string(),
  })).optional(),
  fetchedAt: z.string(),
});

/** Output of the `checkToken` method. */
const TokenSchema = z.object({
  active: z.boolean(),
  tokenType: z.string().optional(),
  scope: z.string().optional(),
  clientID: z.string().optional(),
  issuedAt: z.string().optional(),
  expiresAt: z.string().optional(),
  expiresInSeconds: z.number().optional(),
  checkedAt: z.string(),
});

/** Arguments for `listChats`. */
const ListChatsArgsSchema = z.object({
  limit: z.number().int().min(1).max(200).default(100).describe(
    "Chats per page (Beeper maximum is 200).",
  ),
  maxChats: z.number().int().min(1).max(5_000).default(500).describe(
    "Overall cap across pages; sets `truncated` when reached.",
  ),
  accountIDs: z.array(z.string().min(1)).optional().describe(
    "Limit to specific account IDs.",
  ),
  cursor: z.string().optional().describe("Opaque pagination cursor."),
  direction: z.enum(["after", "before"]).optional().describe(
    "Pagination direction used with `cursor`.",
  ),
});

/** Arguments for `searchChats` (`GET /v1/chats/search`). */
const SearchChatsArgsSchema = z.object({
  query: z.string().min(1).optional().describe(
    "Literal words to match against chat title, network, or participant names.",
  ),
  inbox: z.enum(["primary", "low-priority", "archive"]).optional().describe(
    "Filter by Beeper inbox bucket.",
  ),
  type: z.enum(["single", "group", "any"]).optional().describe(
    "Filter by direct message (`single`), group (`group`), or `any`.",
  ),
  scope: z.enum(["titles", "participants"]).optional().describe(
    "Search scope: `titles` (title + network) or `participants`.",
  ),
  includeMuted: z.boolean().optional().describe(
    "Include muted chats (defaults to true on Beeper).",
  ),
  unreadOnly: z.boolean().optional().describe(
    "When true, return only chats with unread messages.",
  ),
  labelID: z.string().min(1).optional().describe(
    "Only include chats carrying this Beeper label ID.",
  ),
  accountIDs: z.array(z.string().min(1)).optional().describe(
    "Limit results to specific account IDs.",
  ),
  lastActivityAfter: z.string().optional().describe(
    "ISO-8601 lower bound on chat last activity.",
  ),
  lastActivityBefore: z.string().optional().describe(
    "ISO-8601 upper bound on chat last activity.",
  ),
  limit: z.number().int().min(1).max(200).default(50).describe(
    "Chats per page (Beeper maximum is 200).",
  ),
  maxChats: z.number().int().min(1).max(1_000).default(200).describe(
    "Overall cap across pages; sets `truncated` when reached.",
  ),
  cursor: z.string().optional().describe("Opaque pagination cursor."),
  direction: z.enum(["after", "before"]).optional().describe(
    "Pagination direction used with `cursor`.",
  ),
});

/** Arguments for `getChat` (`GET /v1/chats/{chatID}`). */
const GetChatArgsSchema = z.object({
  chatID: z.string().min(1).optional().describe(
    "Chat to inspect; falls back to globalArguments.defaultChatID.",
  ),
  maxParticipantCount: z.number().int().min(-1).max(500).optional().describe(
    "Maximum participants to return (-1 for all, 0-500, default 100).",
  ),
});

/** Arguments for `listMessages`. */
const ListMessagesArgsSchema = z.object({
  chatID: z.string().min(1).optional().describe(
    "Chat to read; falls back to globalArguments.defaultChatID.",
  ),
  maxMessages: z.number().int().min(1).max(2_000).default(50).describe(
    "Overall cap across pages; sets `truncated` when reached.",
  ),
  cursor: z.string().optional().describe("Opaque pagination cursor."),
  direction: z.enum(["after", "before"]).optional().describe(
    "Pagination direction used with `cursor`.",
  ),
});

/** Arguments for `sendMessage`. */
const SendMessageArgsSchema = z.object({
  chatID: z.string().min(1).optional().describe(
    "Destination chat; falls back to globalArguments.defaultChatID.",
  ),
  text: z.string().min(1).describe("Message body."),
  replyToMessageID: z.string().min(1).optional().describe(
    "Message ID to reply to.",
  ),
});

/** Arguments for `editMessage` (`PUT /v1/chats/{chatID}/messages/{messageID}`). */
const EditMessageArgsSchema = z.object({
  chatID: z.string().min(1).optional().describe(
    "Chat containing the message; falls back to globalArguments.defaultChatID.",
  ),
  messageID: z.string().min(1).describe("Final message ID to edit."),
  text: z.string().min(1).describe("Updated message text."),
});

/** Arguments for `deleteMessage` (`DELETE /v1/chats/{chatID}/messages/{messageID}`). */
const DeleteMessageArgsSchema = z.object({
  chatID: z.string().min(1).optional().describe(
    "Chat containing the message; falls back to globalArguments.defaultChatID.",
  ),
  messageID: z.string().min(1).describe(
    "Final message ID to delete (pending IDs are not accepted).",
  ),
  forEveryone: z.boolean().optional().describe(
    "Request deletion for everyone when the network supports it.",
  ),
});

/** Arguments for `addReaction` (`POST /v1/chats/{chatID}/messages/{messageID}/reactions`). */
const AddReactionArgsSchema = z.object({
  chatID: z.string().min(1).optional().describe(
    "Chat containing the message; falls back to globalArguments.defaultChatID.",
  ),
  messageID: z.string().min(1).describe("Message ID to react to."),
  reactionKey: z.string().min(1).describe(
    "Emoji, shortcode, or custom emoji key (for example `✅`).",
  ),
  transactionID: z.string().min(1).optional().describe(
    "Optional deduplication and send-tracking transaction ID.",
  ),
});

/** Arguments for `markChatRead` (`POST /v1/chats/{chatID}/read`). */
const MarkChatReadArgsSchema = z.object({
  chatID: z.string().min(1).optional().describe(
    "Chat to mark as read; falls back to globalArguments.defaultChatID.",
  ),
  messageID: z.string().min(1).optional().describe(
    "Optional message ID to mark read through.",
  ),
});

/** Arguments for `archiveChat` (`POST /v1/chats/{chatID}/archive`). */
const ArchiveChatArgsSchema = z.object({
  chatID: z.string().min(1).optional().describe(
    "Chat to archive or unarchive; falls back to globalArguments.defaultChatID.",
  ),
  archived: z.boolean().default(true).describe(
    "True to move to Archive, false to move back to inbox.",
  ),
});

/** Arguments for `setReminder` (`POST /v1/chats/{chatID}/reminders`). */
const SetReminderArgsSchema = z.object({
  chatID: z.string().min(1).optional().describe(
    "Chat to set a reminder on; falls back to globalArguments.defaultChatID.",
  ),
  remindAt: z.string().min(1).describe(
    "ISO-8601 timestamp when the reminder should trigger.",
  ),
  dismissOnIncomingMessage: z.boolean().optional().describe(
    "Cancel the reminder if someone sends a message in the chat.",
  ),
});

/** Arguments for `clearReminder` (`DELETE /v1/chats/{chatID}/reminders`). */
const ClearReminderArgsSchema = z.object({
  chatID: z.string().min(1).optional().describe(
    "Chat whose reminder to clear; falls back to globalArguments.defaultChatID.",
  ),
});

/** Arguments for `searchMessages` (`GET /v1/messages/search`). */
const SearchMessagesArgsSchema = z.object({
  query: z.string().min(1).describe("Literal word to search for."),
  maxMessages: z.number().int().min(1).max(200).default(50).describe(
    "Overall cap across pages (API returns max 20 per page).",
  ),
  chatIDs: z.array(z.string().min(1)).optional().describe(
    "Limit to specific chat IDs.",
  ),
  accountIDs: z.array(z.string().min(1)).optional().describe(
    "Limit to specific account IDs.",
  ),
  chatType: z.enum(["group", "single"]).optional().describe(
    "Filter by `group` or `single` chats.",
  ),
  sender: z.string().min(1).optional().describe(
    '"me", "others", or a user ID.',
  ),
  dateAfter: z.string().optional().describe("ISO-8601 lower bound."),
  dateBefore: z.string().optional().describe("ISO-8601 upper bound."),
  cursor: z.string().optional().describe("Opaque pagination cursor."),
  direction: z.enum(["after", "before"]).optional().describe(
    "Pagination direction used with `cursor`.",
  ),
});

/** Arguments for `broadcast`. */
const BroadcastArgsSchema = z.object({
  chatIDs: z.array(z.string().min(1)).min(1).max(50).describe(
    "Destination chats (max 50 per call).",
  ),
  text: z.string().min(1).describe("Message body sent to every chat."),
  replyToMessageID: z.string().min(1).optional().describe(
    "Message ID to reply to (same value used for every chat).",
  ),
  queueOnFailure: z.boolean().default(true).describe(
    "Append chats that fail with a transient error to the outbox for later flushQueue.",
  ),
});

/** Arguments for `queueMessage`. */
const QueueMessageArgsSchema = z.object({
  chatID: z.string().min(1).optional().describe(
    "Destination chat; falls back to globalArguments.defaultChatID.",
  ),
  text: z.string().min(1).describe("Message body."),
  replyToMessageID: z.string().min(1).optional().describe(
    "Message ID to reply to.",
  ),
});

/** Arguments for `flushQueue`. */
const FlushQueueArgsSchema = z.object({
  maxFlush: z.number().int().min(1).max(100).default(25).describe(
    "Maximum queued messages to attempt per call.",
  ),
  pending: z.array(QueuedMessageSchema).optional().describe(
    "Optional explicit queue entries; defaults to reading stored entries from the `outbox` resource.",
  ),
});

/** HTTP options for one Beeper request. */
interface BeeperRequestOptions {
  method: "GET" | "POST" | "PUT" | "DELETE";
  body?: string;
  contentType?: string;
  retryOnThrottle?: boolean;
  allowNotFound?: boolean;
}

/** Minimal shape shared by the Beeper list envelopes. */
interface BeeperListEnvelope {
  items: Record<string, unknown>[];
  hasMore: boolean;
  oldestCursor?: string;
  newestCursor?: string;
}

/**
 * Normalize a thrown value into a message string.
 *
 * @param error - The caught value.
 * @returns A human-readable message.
 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Truncate long text for inclusion in error messages.
 *
 * @param text - Input text.
 * @param max - Maximum length.
 * @returns The possibly-truncated text.
 */
function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}...`;
}

/**
 * Build a descriptive error string for a non-ok HTTP response.
 *
 * @param status - HTTP status code.
 * @param path - Request path.
 * @param body - Response body.
 * @returns A descriptive message.
 */
function httpError(status: number, path: string, body: string): string {
  const detail = truncate(body, 300);
  if (status === 401) {
    return `Beeper Desktop API rejected the access token (HTTP 401) for ${path}. ` +
      "Check globalArguments.accessToken and that it is enabled in Beeper Desktop -> Settings -> Developers.";
  }
  if (status === 404) {
    return `Beeper Desktop API returned 404 for ${path}. Check the chat or message ID. Response: ${detail}`;
  }
  if (status >= 500) {
    return `Beeper Desktop API returned ${status} for ${path} (transient). Response: ${detail}`;
  }
  return `Beeper Desktop API returned ${status} for ${path}. Response: ${detail}`;
}

/**
 * Sleep for a duration, aborting early if the signal fires.
 *
 * @param ms - Milliseconds to wait.
 * @param signal - Optional abort signal.
 * @returns A promise that resolves after the delay.
 */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new Error("Aborted while waiting to retry a Beeper request"));
    }, { once: true });
  });
}

/** Sentinel returned when `allowNotFound` is set and the API returns 404. */
const NOT_FOUND = Symbol("NOT_FOUND");

/**
 * Perform an authenticated request against the Beeper Desktop API.
 *
 * @param globalArgs - Resolved global arguments (base URL and token).
 * @param path - Path beginning with `/`.
 * @param options - Method, body and retry behaviour.
 * @param signal - Optional abort signal from the method context.
 * @returns Parsed JSON, `null` for an empty body, or `NOT_FOUND` on allowed 404.
 */
async function beeperRequest(
  globalArgs: BeeperGlobalArgs,
  path: string,
  options: BeeperRequestOptions,
  signal?: AbortSignal,
): Promise<unknown> {
  const url = `${globalArgs.baseUrl.replace(/\/+$/, "")}${path}`;
  const headers: Record<string, string> = {
    "Authorization": `Bearer ${globalArgs.accessToken}`,
    "Accept": "application/json",
  };
  if (options.body !== undefined) {
    headers["Content-Type"] = options.contentType ?? "application/json";
  }

  for (let attempt = 0;; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
    const onAbort = (): void => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });

    let response: Response;
    let text: string;
    try {
      response = await fetch(url, {
        method: options.method,
        headers,
        body: options.body,
        signal: controller.signal,
      });
      text = await response.text();
    } catch (error) {
      throw new Error(
        `Beeper request to ${path} failed: ${errorMessage(error)}. ` +
          `Is Beeper Desktop running and ${globalArgs.baseUrl} reachable?`,
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }

    if (
      response.status === 429 && options.retryOnThrottle &&
      attempt < MAX_THROTTLE_RETRIES
    ) {
      const retryAfter = Number.parseInt(
        response.headers.get("Retry-After") ?? "",
        10,
      );
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : 1000 * (attempt + 1);
      await sleep(waitMs, signal);
      continue;
    }

    if (response.status === 404 && options.allowNotFound) {
      return NOT_FOUND;
    }
    if (!response.ok) {
      throw new Error(httpError(response.status, path, text));
    }
    if (text.length === 0) {
      return null;
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(
        `Beeper returned ${response.status} with a non-JSON body for ${path}: ${
          truncate(text, 200)
        }`,
      );
    }
  }
}

/**
 * Narrow an unknown value to a plain object.
 *
 * @param value - The value to inspect.
 * @returns The object, or `null` when not a plain object.
 */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/**
 * Read a string field from a record.
 *
 * @param source - Source record.
 * @param key - Field name.
 * @returns The string value, or `undefined`.
 */
function readString(
  source: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = source[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * Read an integer field from a record.
 *
 * @param source - Source record.
 * @param key - Field name.
 * @returns The integer value, or `undefined`.
 */
function readInt(
  source: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = source[key];
  return typeof value === "number" && Number.isInteger(value)
    ? value
    : undefined;
}

/**
 * Read a boolean field from a record, defaulting to `false`.
 *
 * @param source - Source record.
 * @param key - Field name.
 * @returns The boolean value.
 */
function readBoolean(source: Record<string, unknown>, key: string): boolean {
  return source[key] === true;
}

/**
 * Parse the `{ items, hasMore, ... }` envelope returned by Beeper list routes.
 *
 * @param payload - Parsed JSON body.
 * @param path - Request path, used in error messages.
 * @returns The normalized envelope.
 */
function asListEnvelope(payload: unknown, path: string): BeeperListEnvelope {
  const record = asRecord(payload);
  const rawItems = record?.items;
  if (!record || !Array.isArray(rawItems)) {
    throw new Error(
      `Beeper returned an unexpected body for ${path}: expected an object with an "items" array.`,
    );
  }
  const items = rawItems
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => item !== null);
  return {
    items,
    hasMore: readBoolean(record, "hasMore"),
    oldestCursor: readString(record, "oldestCursor"),
    newestCursor: readString(record, "newestCursor"),
  };
}

/**
 * Sanitize an arbitrary identifier into a portable swamp resource slug.
 *
 * @param value - Raw identifier.
 * @returns A safe slug containing only ASCII letters, digits, `.`, `_`, `-`.
 */
function safeSlug(value: string): string {
  const slug = value.replace(/[^A-Za-z0-9._-]+/g, "_").replace(
    /^[_.-]+|[_.-]+$/g,
    "",
  ).slice(0, 80);
  return slug || "unknown";
}

/**
 * Derive a storage-safe instance name for chat messages.
 *
 * @param chatID - Raw chat ID.
 * @returns A slug suitable for a resource instance name.
 */
function chatInstanceName(chatID: string): string {
  return `chat-${safeSlug(chatID)}`;
}

/**
 * Resolve the chat ID for a call, falling back to the default.
 *
 * @param explicit - Chat ID from method arguments, if any.
 * @param fallback - Chat ID from global arguments, if any.
 * @returns The resolved chat ID.
 */
function resolveChatID(
  explicit: string | undefined,
  fallback: string | undefined,
): string {
  const chatID = explicit ?? fallback;
  if (!chatID) {
    throw new Error(
      "No chat ID supplied. Pass chatID as a method argument or set globalArguments.defaultChatID.",
    );
  }
  return chatID;
}

/**
 * Compute the next cursor and direction for paginated Beeper routes.
 *
 * Preserves `"after"` traversal (using `newestCursor`) so callers polling
 * forward do not silently reverse direction on page 2.
 *
 * @param envelope - Current page envelope.
 * @param direction - Active pagination direction, if any.
 * @param previousCursor - Cursor sent on the current page.
 * @returns Next cursor and direction, or `undefined` cursor when paging ends.
 */
function nextPageCursor(
  envelope: BeeperListEnvelope,
  direction: "after" | "before" | undefined,
  previousCursor: string | undefined,
): { cursor: string | undefined; direction: "after" | "before" } {
  const activeDirection: "after" | "before" = direction ?? "before";
  const nextCursor = activeDirection === "after"
    ? envelope.newestCursor
    : envelope.oldestCursor;
  if (!nextCursor || nextCursor === previousCursor) {
    return { cursor: undefined, direction: activeDirection };
  }
  return { cursor: nextCursor, direction: activeDirection };
}

/**
 * Parse one chat summary record into the ChatSchema shape.
 *
 * @param chat - Raw chat record from the API.
 * @returns Normalized chat summary.
 */
function parseChat(chat: Record<string, unknown>): z.infer<typeof ChatSchema> {
  return {
    id: readString(chat, "id") ?? "",
    localChatID: readString(chat, "localChatID"),
    accountID: readString(chat, "accountID") ?? "",
    network: readString(chat, "network") ?? "unknown",
    title: readString(chat, "title"),
    type: readString(chat, "type"),
    unreadCount: readInt(chat, "unreadCount") ?? 0,
    isMuted: readBoolean(chat, "isMuted"),
    isArchived: readBoolean(chat, "isArchived"),
    lastActivity: readString(chat, "lastActivity"),
  };
}

/**
 * Parse a full chat response into the ChatDetailSchema shape.
 *
 * @param chat - Raw chat object from the API.
 * @param fetchedAt - ISO-8601 fetch timestamp.
 * @returns Normalized detailed chat record.
 */
function parseChatDetail(
  chat: Record<string, unknown>,
  fetchedAt: string,
): z.infer<typeof ChatDetailSchema> {
  const participantsBox = asRecord(chat.participants);
  const rawParticipants = Array.isArray(participantsBox?.items)
    ? participantsBox.items
    : [];
  const participants = rawParticipants
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => item !== null)
    .map((user) => ({
      id: readString(user, "id") ?? "",
      fullName: readString(user, "fullName"),
      username: readString(user, "username"),
      isSelf: readBoolean(user, "isSelf"),
      isAdmin: readBoolean(user, "isAdmin"),
      cannotMessage: readBoolean(user, "cannotMessage"),
    }));
  const rawReminder = asRecord(chat.reminder);
  const remindAt = rawReminder
    ? readString(rawReminder, "remindAt")
    : undefined;
  const reminder = remindAt
    ? {
      remindAt,
      dismissOnIncomingMessage: readBoolean(
        rawReminder!,
        "dismissOnIncomingMessage",
      ),
    }
    : undefined;
  return {
    ...parseChat(chat),
    isPinned: readBoolean(chat, "isPinned"),
    isLowPriority: readBoolean(chat, "isLowPriority"),
    isMarkedUnread: readBoolean(chat, "isMarkedUnread"),
    isReadOnly: readBoolean(chat, "isReadOnly"),
    unreadMentionsCount: readInt(chat, "unreadMentionsCount") ?? 0,
    reminder,
    participants,
    participantTotal:
      (participantsBox ? readInt(participantsBox, "total") : undefined) ??
        participants.length,
    fetchedAt,
  };
}

/**
 * Parse one message record into the MessageSchema shape.
 *
 * @param message - Raw message record from the API.
 * @param includeChatID - Whether to retain `chatID` (for cross-chat search).
 * @returns The normalized message.
 */
function parseMessage(
  message: Record<string, unknown>,
  includeChatID = false,
): Record<string, unknown> {
  const parsed: Record<string, unknown> = {
    id: readString(message, "id") ?? "",
    senderID: readString(message, "senderID") ?? "",
    senderName: readString(message, "senderName"),
    timestamp: readString(message, "timestamp") ?? "",
    text: readString(message, "text"),
    type: readString(message, "type"),
    isSender: readBoolean(message, "isSender"),
    isDeleted: readBoolean(message, "isDeleted"),
    isHidden: readBoolean(message, "isHidden"),
    linkedMessageID: readString(message, "linkedMessageID"),
  };
  if (includeChatID) {
    parsed.chatID = readString(message, "chatID");
  }
  return parsed;
}

/**
 * Send one text message, returning the SentMessageSchema shape.
 *
 * @param globalArgs - Resolved global arguments (base URL and token).
 * @param chatID - Destination chat.
 * @param text - Message body.
 * @param replyToMessageID - Optional message ID to reply to.
 * @param signal - Optional abort signal.
 * @returns The sent-message record.
 */
async function postText(
  globalArgs: BeeperGlobalArgs,
  chatID: string,
  text: string,
  replyToMessageID: string | undefined,
  signal?: AbortSignal,
): Promise<z.infer<typeof SentMessageSchema>> {
  const body: Record<string, unknown> = { text };
  if (replyToMessageID) {
    body.replyToMessageID = replyToMessageID;
  }
  const payload = asRecord(
    await beeperRequest(
      globalArgs,
      `/v1/chats/${encodeURIComponent(chatID)}/messages`,
      { method: "POST", body: JSON.stringify(body) },
      signal,
    ),
  );
  const pendingMessageID = payload
    ? readString(payload, "pendingMessageID")
    : undefined;
  if (!pendingMessageID) {
    throw new Error(
      "Beeper did not return a pendingMessageID; the message may not have been accepted.",
    );
  }
  return {
    chatID: readString(payload ?? {}, "chatID") ?? chatID,
    pendingMessageID,
    text,
    replyToMessageID,
    sentAt: new Date().toISOString(),
  };
}

/**
 * Read currently queued outbox messages from stored state.
 *
 * @param context - Method execution context.
 * @returns Validated pending entries, or an empty array when no outbox exists.
 */
async function readPendingOutbox(
  context: BeeperMethodContext,
): Promise<z.infer<typeof QueuedMessageSchema>[]> {
  if (!context.readResource) {
    return [];
  }
  const stored = await context.readResource("outbox");
  if (!stored || !Array.isArray(stored.pending)) {
    return [];
  }
  const entries: z.infer<typeof QueuedMessageSchema>[] = [];
  for (const raw of stored.pending) {
    const parsed = QueuedMessageSchema.safeParse(raw);
    if (parsed.success) {
      entries.push(parsed.data);
    }
  }
  return entries;
}

/**
 * Decide whether a send error is transient (worth queueing for retry).
 *
 * @param message - Error message from postText.
 * @returns True for throttling, 5xx, timeouts and network failures.
 */
function isTransientError(message: string): boolean {
  return /429|5\d\d|timeout|timed out|failed|transient|ECONN|ENOTFOUND|retry/i
    .test(message);
}

/** Behavior definition for the Beeper Desktop integration. */
export const behavior = {
  type: "@gklijs/beeper",
  version: "2026.12.17.1",
  globalArguments: BeeperGlobalArgsSchema,
  upgrades: [
    {
      toVersion: "2026.12.17.1",
      description:
        "No globalArguments changes; enables chat/message v1 methods, persistent outbox, forward pagination, and non-colliding resource names.",
      upgradeAttributes: (
        old: Record<string, unknown>,
      ): Record<string, unknown> => old,
    },
  ],
  resources: {
    "health": {
      description: "Account connectivity snapshot from the Beeper Desktop API",
      schema: HealthSchema,
      lifetime: "7d",
      garbageCollection: 20,
    },
    "chats": {
      description:
        "Paginated chat list or search results across Beeper accounts",
      schema: ChatsSchema,
      lifetime: "7d",
      garbageCollection: 10,
    },
    "chat": {
      description:
        "Detailed metadata and participants for a single Beeper chat",
      schema: ChatDetailSchema,
      lifetime: "7d",
      garbageCollection: 20,
    },
    "messages": {
      description: "Recent messages read from one Beeper chat",
      schema: MessagesSchema,
      lifetime: "30d",
      garbageCollection: 10,
    },
    "message": {
      description: "A message sent through Beeper",
      schema: SentMessageSchema,
      lifetime: "90d",
      garbageCollection: 50,
    },
    "messageUpdate": {
      description: "Record of an edited or deleted Beeper message",
      schema: MessageUpdateSchema,
      lifetime: "30d",
      garbageCollection: 50,
    },
    "reaction": {
      description: "Record of a reaction added to a Beeper message",
      schema: ReactionSchema,
      lifetime: "30d",
      garbageCollection: 50,
    },
    "chatAction": {
      description:
        "Record of a chat triage action (archive, unarchive, reminder)",
      schema: ChatActionSchema,
      lifetime: "30d",
      garbageCollection: 30,
    },
    "token": {
      description: "Access-token introspection result",
      schema: TokenSchema,
      lifetime: "7d",
      garbageCollection: 10,
    },
    "search": {
      description: "Cross-chat message search results",
      schema: SearchResultsSchema,
      lifetime: "7d",
      garbageCollection: 10,
    },
    "broadcast": {
      description: "Multi-chat broadcast result",
      schema: BroadcastSchema,
      lifetime: "30d",
      garbageCollection: 20,
    },
    "outbox": {
      description:
        "Persistent retry queue for messages deferred or failed with transient errors",
      schema: QueueSchema,
      lifetime: "30d",
      garbageCollection: 10,
    },
  },
  checks: {
    "beeper-configured": {
      description:
        "Verify the Beeper access token and default chat ID are configured",
      labels: ["policy"],
      execute: (context: {
        globalArgs: BeeperGlobalArgs;
      }): { pass: boolean; errors?: string[] } => {
        const errors: string[] = [];
        if (!context.globalArgs.accessToken.trim()) {
          errors.push("globalArguments.accessToken is empty");
        }
        if (
          context.globalArgs.defaultChatID !== undefined &&
          !context.globalArgs.defaultChatID.trim()
        ) {
          errors.push("globalArguments.defaultChatID is set but empty");
        }
        return errors.length > 0 ? { pass: false, errors } : { pass: true };
      },
    },
  },
  methods: {
    health: {
      description:
        "Check that the Beeper Desktop API is reachable and summarize account connectivity",
      kind: "read",
      arguments: z.object({}),
      execute: async (
        _args: Record<string, never>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        context.logger.info("Probing Beeper Desktop API at {baseUrl}", {
          baseUrl: context.globalArgs.baseUrl,
        });
        const startedAt = Date.now();
        const payload = await beeperRequest(
          context.globalArgs,
          "/v1/accounts",
          { method: "GET", retryOnThrottle: true },
          context.signal,
        );
        const latencyMs = Date.now() - startedAt;
        if (!Array.isArray(payload)) {
          throw new Error(
            "Beeper returned an unexpected body for /v1/accounts: expected an array.",
          );
        }
        const accounts = payload
          .map((item) => asRecord(item))
          .filter((item): item is Record<string, unknown> => item !== null)
          .map((account) => ({
            accountID: readString(account, "accountID") ?? "",
            network: readString(account, "network") ?? "unknown",
            status: readString(account, "status") ?? "unknown",
          }));
        const connectedCount =
          accounts.filter((account) => account.status === "connected").length;
        const degraded = connectedCount < accounts.length;
        const checkedAt = new Date().toISOString();
        const handle = await context.writeResource("health", "health", {
          ok: true,
          baseUrl: context.globalArgs.baseUrl,
          latencyMs,
          accountCount: accounts.length,
          connectedCount,
          degraded,
          accounts,
          checkedAt,
        });
        context.logger.info(
          "Beeper reachable: {accountCount} account(s), {connectedCount} connected",
          { accountCount: accounts.length, connectedCount },
        );
        return { dataHandles: [handle] };
      },
    },
    listChats: {
      description: "List recent chats across all Beeper accounts, newest first",
      kind: "list",
      arguments: ListChatsArgsSchema,
      execute: async (
        args: z.infer<typeof ListChatsArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        context.logger.info(
          "Listing Beeper chats (limit {limit}, cap {maxChats})",
          { limit: args.limit, maxChats: args.maxChats },
        );
        const chats: z.infer<typeof ChatSchema>[] = [];
        let cursor = args.cursor;
        let direction = args.direction;
        let truncated = false;
        let oldestCursor: string | undefined;
        let newestCursor: string | undefined;

        for (;;) {
          const query = new URLSearchParams();
          query.set("limit", String(args.limit));
          for (const accountID of args.accountIDs ?? []) {
            query.append("accountIDs", accountID);
          }
          if (cursor) {
            query.set("cursor", cursor);
            query.set("direction", direction ?? "before");
          }
          const envelope = asListEnvelope(
            await beeperRequest(
              context.globalArgs,
              `/v1/chats?${query.toString()}`,
              { method: "GET", retryOnThrottle: true },
              context.signal,
            ),
            "/v1/chats",
          );
          oldestCursor = envelope.oldestCursor ?? oldestCursor;
          newestCursor = envelope.newestCursor ?? newestCursor;
          for (const chat of envelope.items) {
            chats.push(parseChat(chat));
          }
          const next = nextPageCursor(envelope, direction, cursor);
          cursor = next.cursor;
          direction = next.direction;
          if (!envelope.hasMore || !cursor || chats.length >= args.maxChats) {
            truncated = (envelope.hasMore && chats.length >= args.maxChats) ||
              chats.length > args.maxChats;
            break;
          }
        }

        const written = chats.slice(0, args.maxChats);
        const handle = await context.writeResource("chats", "chats", {
          chats: written,
          count: written.length,
          truncated,
          oldestCursor,
          newestCursor,
          fetchedAt: new Date().toISOString(),
        });
        context.logger.info("Listed {count} Beeper chat(s)", {
          count: written.length,
        });
        return { dataHandles: [handle] };
      },
    },
    searchChats: {
      description:
        "Search chats by title, network, participants, inbox bucket, or unread state",
      kind: "list",
      arguments: SearchChatsArgsSchema,
      execute: async (
        args: z.infer<typeof SearchChatsArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        context.logger.info(
          "Searching Beeper chats (query {query}, cap {maxChats})",
          { query: args.query ?? "*", maxChats: args.maxChats },
        );
        const chats: z.infer<typeof ChatSchema>[] = [];
        let cursor = args.cursor;
        let direction = args.direction;
        let truncated = false;
        let oldestCursor: string | undefined;
        let newestCursor: string | undefined;

        for (;;) {
          const query = new URLSearchParams();
          query.set("limit", String(args.limit));
          if (args.query) query.set("query", args.query);
          if (args.inbox) query.set("inbox", args.inbox);
          if (args.type) query.set("type", args.type);
          if (args.scope) query.set("scope", args.scope);
          if (args.includeMuted !== undefined) {
            query.set("includeMuted", String(args.includeMuted));
          }
          if (args.unreadOnly !== undefined) {
            query.set("unreadOnly", String(args.unreadOnly));
          }
          if (args.labelID) query.set("labelID", args.labelID);
          if (args.lastActivityAfter) {
            query.set("lastActivityAfter", args.lastActivityAfter);
          }
          if (args.lastActivityBefore) {
            query.set("lastActivityBefore", args.lastActivityBefore);
          }
          for (const accountID of args.accountIDs ?? []) {
            query.append("accountIDs", accountID);
          }
          if (cursor) {
            query.set("cursor", cursor);
            query.set("direction", direction ?? "before");
          }
          const envelope = asListEnvelope(
            await beeperRequest(
              context.globalArgs,
              `/v1/chats/search?${query.toString()}`,
              { method: "GET", retryOnThrottle: true },
              context.signal,
            ),
            "/v1/chats/search",
          );
          oldestCursor = envelope.oldestCursor ?? oldestCursor;
          newestCursor = envelope.newestCursor ?? newestCursor;
          for (const chat of envelope.items) {
            chats.push(parseChat(chat));
          }
          const next = nextPageCursor(envelope, direction, cursor);
          cursor = next.cursor;
          direction = next.direction;
          if (!envelope.hasMore || !cursor || chats.length >= args.maxChats) {
            truncated = (envelope.hasMore && chats.length >= args.maxChats) ||
              chats.length > args.maxChats;
            break;
          }
        }

        const written = chats.slice(0, args.maxChats);
        const handle = await context.writeResource("chats", "chats-search", {
          chats: written,
          count: written.length,
          truncated,
          oldestCursor,
          newestCursor,
          fetchedAt: new Date().toISOString(),
        });
        context.logger.info("Found {count} matching Beeper chat(s)", {
          count: written.length,
        });
        return { dataHandles: [handle] };
      },
    },
    getChat: {
      description:
        "Retrieve full metadata, reminder state, and participants for a single chat",
      kind: "read",
      arguments: GetChatArgsSchema,
      execute: async (
        args: z.infer<typeof GetChatArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        const chatID = resolveChatID(
          args.chatID,
          context.globalArgs.defaultChatID,
        );
        context.logger.info("Fetching details for Beeper chat {chatID}", {
          chatID,
        });
        const query = new URLSearchParams();
        if (args.maxParticipantCount !== undefined) {
          query.set("maxParticipantCount", String(args.maxParticipantCount));
        }
        const suffix = query.size > 0 ? `?${query.toString()}` : "";
        const payload = asRecord(
          await beeperRequest(
            context.globalArgs,
            `/v1/chats/${encodeURIComponent(chatID)}${suffix}`,
            { method: "GET", retryOnThrottle: true },
            context.signal,
          ),
        );
        if (!payload) {
          throw new Error(
            `Beeper returned an unexpected body for /v1/chats/${chatID}.`,
          );
        }
        const detail = parseChatDetail(payload, new Date().toISOString());
        const handle = await context.writeResource(
          "chat",
          `chat-detail-${safeSlug(chatID)}`,
          detail,
        );
        context.logger.info(
          "Fetched Beeper chat {chatID} ({participantTotal} participant(s))",
          { chatID, participantTotal: detail.participantTotal },
        );
        return { dataHandles: [handle] };
      },
    },
    listMessages: {
      description: "Read recent messages from a Beeper chat",
      kind: "list",
      arguments: ListMessagesArgsSchema,
      execute: async (
        args: z.infer<typeof ListMessagesArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        const chatID = resolveChatID(
          args.chatID,
          context.globalArgs.defaultChatID,
        );
        context.logger.info(
          "Reading up to {maxMessages} message(s) from Beeper chat {chatID}",
          { maxMessages: args.maxMessages, chatID },
        );
        const messages: Array<Record<string, unknown>> = [];
        let cursor = args.cursor;
        let direction = args.direction;
        let truncated = false;
        let oldestCursor: string | undefined;
        let newestCursor: string | undefined;

        for (;;) {
          const query = new URLSearchParams();
          if (cursor) {
            query.set("cursor", cursor);
            query.set("direction", direction ?? "before");
          }
          const suffix = query.size > 0 ? `?${query.toString()}` : "";
          const envelope = asListEnvelope(
            await beeperRequest(
              context.globalArgs,
              `/v1/chats/${encodeURIComponent(chatID)}/messages${suffix}`,
              { method: "GET", retryOnThrottle: true },
              context.signal,
            ),
            "/v1/chats/{chatID}/messages",
          );
          oldestCursor = envelope.oldestCursor ?? oldestCursor;
          newestCursor = envelope.newestCursor ?? newestCursor;
          for (const message of envelope.items) {
            if (!readString(message, "id")) continue;
            messages.push(parseMessage(message));
          }
          const next = nextPageCursor(envelope, direction, cursor);
          cursor = next.cursor;
          direction = next.direction;
          if (
            !envelope.hasMore || !cursor || messages.length >= args.maxMessages
          ) {
            truncated =
              (envelope.hasMore && messages.length >= args.maxMessages) ||
              messages.length > args.maxMessages;
            break;
          }
        }

        const written = messages.slice(0, args.maxMessages);
        const handle = await context.writeResource(
          "messages",
          chatInstanceName(chatID),
          {
            chatID,
            messages: written,
            count: written.length,
            truncated,
            oldestCursor,
            newestCursor,
            fetchedAt: new Date().toISOString(),
          },
        );
        context.logger.info("Read {count} message(s) from {chatID}", {
          count: written.length,
          chatID,
        });
        return { dataHandles: [handle] };
      },
    },
    sendMessage: {
      description: "Send a text message to a Beeper chat",
      kind: "action",
      arguments: SendMessageArgsSchema,
      execute: async (
        args: z.infer<typeof SendMessageArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        const chatID = resolveChatID(
          args.chatID,
          context.globalArgs.defaultChatID,
        );
        context.logger.info("Sending a message to Beeper chat {chatID}", {
          chatID,
        });
        const sent = await postText(
          context.globalArgs,
          chatID,
          args.text,
          args.replyToMessageID,
          context.signal,
        );
        const handle = await context.writeResource(
          "message",
          `msg-${safeSlug(sent.pendingMessageID)}`,
          sent,
        );
        context.logger.info("Sent message {pendingMessageID} to {chatID}", {
          pendingMessageID: sent.pendingMessageID,
          chatID,
        });
        return { dataHandles: [handle] };
      },
    },
    editMessage: {
      description: "Edit the text of an existing message in a Beeper chat",
      kind: "action",
      arguments: EditMessageArgsSchema,
      execute: async (
        args: z.infer<typeof EditMessageArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        const chatID = resolveChatID(
          args.chatID,
          context.globalArgs.defaultChatID,
        );
        context.logger.info(
          "Editing message {messageID} in Beeper chat {chatID}",
          { messageID: args.messageID, chatID },
        );
        const payload = asRecord(
          await beeperRequest(
            context.globalArgs,
            `/v1/chats/${encodeURIComponent(chatID)}/messages/${
              encodeURIComponent(args.messageID)
            }`,
            { method: "PUT", body: JSON.stringify({ text: args.text }) },
            context.signal,
          ),
        );
        const performedAt = new Date().toISOString();
        const handle = await context.writeResource(
          "messageUpdate",
          `msg-update-${safeSlug(args.messageID)}`,
          {
            chatID: readString(payload ?? {}, "chatID") ?? chatID,
            messageID: readString(payload ?? {}, "id") ?? args.messageID,
            action: "edit",
            text: readString(payload ?? {}, "text") ?? args.text,
            editedTimestamp: readString(payload ?? {}, "editedTimestamp"),
            performedAt,
          },
        );
        context.logger.info("Edited message {messageID} in {chatID}", {
          messageID: args.messageID,
          chatID,
        });
        return { dataHandles: [handle] };
      },
    },
    deleteMessage: {
      description:
        "Delete an existing message by final message ID (idempotent on 404)",
      kind: "delete",
      arguments: DeleteMessageArgsSchema,
      execute: async (
        args: z.infer<typeof DeleteMessageArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        const chatID = resolveChatID(
          args.chatID,
          context.globalArgs.defaultChatID,
        );
        context.logger.info(
          "Deleting message {messageID} in Beeper chat {chatID}",
          { messageID: args.messageID, chatID },
        );
        const query = new URLSearchParams();
        if (args.forEveryone !== undefined) {
          query.set("forEveryone", String(args.forEveryone));
        }
        const suffix = query.size > 0 ? `?${query.toString()}` : "";
        const result = await beeperRequest(
          context.globalArgs,
          `/v1/chats/${encodeURIComponent(chatID)}/messages/${
            encodeURIComponent(args.messageID)
          }${suffix}`,
          { method: "DELETE", allowNotFound: true },
          context.signal,
        );
        const alreadyDeleted = result === NOT_FOUND;
        const handle = await context.writeResource(
          "messageUpdate",
          `msg-update-${safeSlug(args.messageID)}`,
          {
            chatID,
            messageID: args.messageID,
            action: "delete",
            forEveryone: args.forEveryone,
            alreadyDeleted,
            performedAt: new Date().toISOString(),
          },
        );
        context.logger.info(
          "Deleted message {messageID} in {chatID} (alreadyDeleted={alreadyDeleted})",
          { messageID: args.messageID, chatID, alreadyDeleted },
        );
        return { dataHandles: [handle] };
      },
    },
    addReaction: {
      description: "Add an emoji or shortcode reaction to a Beeper message",
      kind: "action",
      arguments: AddReactionArgsSchema,
      execute: async (
        args: z.infer<typeof AddReactionArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        const chatID = resolveChatID(
          args.chatID,
          context.globalArgs.defaultChatID,
        );
        context.logger.info(
          "Adding reaction {reactionKey} to message {messageID} in {chatID}",
          { reactionKey: args.reactionKey, messageID: args.messageID, chatID },
        );
        const body: Record<string, unknown> = {
          reactionKey: args.reactionKey,
        };
        if (args.transactionID) {
          body.transactionID = args.transactionID;
        }
        const payload = asRecord(
          await beeperRequest(
            context.globalArgs,
            `/v1/chats/${encodeURIComponent(chatID)}/messages/${
              encodeURIComponent(args.messageID)
            }/reactions`,
            { method: "POST", body: JSON.stringify(body) },
            context.signal,
          ),
        );
        const handle = await context.writeResource(
          "reaction",
          `reaction-${safeSlug(args.messageID)}`,
          {
            chatID: readString(payload ?? {}, "chatID") ?? chatID,
            messageID: readString(payload ?? {}, "messageID") ?? args.messageID,
            reactionKey: readString(payload ?? {}, "reactionKey") ??
              args.reactionKey,
            success: payload ? readBoolean(payload, "success") : true,
            transactionID: readString(payload ?? {}, "transactionID") ??
              args.transactionID,
            reactedAt: new Date().toISOString(),
          },
        );
        context.logger.info("Added reaction to message {messageID}", {
          messageID: args.messageID,
        });
        return { dataHandles: [handle] };
      },
    },
    markChatRead: {
      description:
        "Mark a Beeper chat as read, optionally through a specific message ID",
      kind: "action",
      arguments: MarkChatReadArgsSchema,
      execute: async (
        args: z.infer<typeof MarkChatReadArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        const chatID = resolveChatID(
          args.chatID,
          context.globalArgs.defaultChatID,
        );
        context.logger.info("Marking Beeper chat {chatID} as read", { chatID });
        const body = args.messageID
          ? JSON.stringify({ messageID: args.messageID })
          : undefined;
        const payload = asRecord(
          await beeperRequest(
            context.globalArgs,
            `/v1/chats/${encodeURIComponent(chatID)}/read`,
            { method: "POST", body },
            context.signal,
          ),
        );
        const detail = parseChatDetail(
          payload ?? { id: chatID, unreadCount: 0 },
          new Date().toISOString(),
        );
        const handle = await context.writeResource(
          "chat",
          `chat-detail-${safeSlug(chatID)}`,
          detail,
        );
        context.logger.info(
          "Marked Beeper chat {chatID} as read (unreadCount={unreadCount})",
          { chatID, unreadCount: detail.unreadCount },
        );
        return { dataHandles: [handle] };
      },
    },
    archiveChat: {
      description: "Archive or unarchive a Beeper chat",
      kind: "action",
      arguments: ArchiveChatArgsSchema,
      execute: async (
        args: z.infer<typeof ArchiveChatArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        const chatID = resolveChatID(
          args.chatID,
          context.globalArgs.defaultChatID,
        );
        const action = args.archived ? "archive" : "unarchive";
        context.logger.info("Running {action} on Beeper chat {chatID}", {
          action,
          chatID,
        });
        await beeperRequest(
          context.globalArgs,
          `/v1/chats/${encodeURIComponent(chatID)}/archive`,
          { method: "POST", body: JSON.stringify({ archived: args.archived }) },
          context.signal,
        );
        const handle = await context.writeResource(
          "chatAction",
          `chat-action-${action}-${safeSlug(chatID)}`,
          {
            chatID,
            action,
            performedAt: new Date().toISOString(),
          },
        );
        context.logger.info("Completed {action} for Beeper chat {chatID}", {
          action,
          chatID,
        });
        return { dataHandles: [handle] };
      },
    },
    setReminder: {
      description: "Set a reminder timestamp on a Beeper chat",
      kind: "action",
      arguments: SetReminderArgsSchema,
      execute: async (
        args: z.infer<typeof SetReminderArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        const chatID = resolveChatID(
          args.chatID,
          context.globalArgs.defaultChatID,
        );
        context.logger.info(
          "Setting reminder on Beeper chat {chatID} for {remindAt}",
          { chatID, remindAt: args.remindAt },
        );
        const reminderBody: Record<string, unknown> = {
          remindAt: args.remindAt,
        };
        if (args.dismissOnIncomingMessage !== undefined) {
          reminderBody.dismissOnIncomingMessage = args.dismissOnIncomingMessage;
        }
        await beeperRequest(
          context.globalArgs,
          `/v1/chats/${encodeURIComponent(chatID)}/reminders`,
          {
            method: "POST",
            body: JSON.stringify({ reminder: reminderBody }),
          },
          context.signal,
        );
        const handle = await context.writeResource(
          "chatAction",
          `chat-action-setReminder-${safeSlug(chatID)}`,
          {
            chatID,
            action: "setReminder",
            remindAt: args.remindAt,
            dismissOnIncomingMessage: args.dismissOnIncomingMessage,
            performedAt: new Date().toISOString(),
          },
        );
        context.logger.info("Set reminder on Beeper chat {chatID}", { chatID });
        return { dataHandles: [handle] };
      },
    },
    clearReminder: {
      description:
        "Clear an active reminder on a Beeper chat (idempotent on 404)",
      kind: "delete",
      arguments: ClearReminderArgsSchema,
      execute: async (
        args: z.infer<typeof ClearReminderArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        const chatID = resolveChatID(
          args.chatID,
          context.globalArgs.defaultChatID,
        );
        context.logger.info("Clearing reminder on Beeper chat {chatID}", {
          chatID,
        });
        const result = await beeperRequest(
          context.globalArgs,
          `/v1/chats/${encodeURIComponent(chatID)}/reminders`,
          { method: "DELETE", allowNotFound: true },
          context.signal,
        );
        const alreadyCleared = result === NOT_FOUND;
        const handle = await context.writeResource(
          "chatAction",
          `chat-action-clearReminder-${safeSlug(chatID)}`,
          {
            chatID,
            action: "clearReminder",
            alreadyCleared,
            performedAt: new Date().toISOString(),
          },
        );
        context.logger.info(
          "Cleared reminder on Beeper chat {chatID} (alreadyCleared={alreadyCleared})",
          { chatID, alreadyCleared },
        );
        return { dataHandles: [handle] };
      },
    },
    checkToken: {
      description:
        "Introspect the Beeper access token and report its status and expiry",
      kind: "read",
      arguments: z.object({}),
      execute: async (
        _args: Record<string, never>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        context.logger.info("Introspecting the Beeper access token");
        const form = new URLSearchParams({
          token: context.globalArgs.accessToken,
        });
        const payload = asRecord(
          await beeperRequest(
            context.globalArgs,
            "/oauth/introspect",
            {
              method: "POST",
              body: form.toString(),
              contentType: "application/x-www-form-urlencoded",
            },
            context.signal,
          ),
        );
        if (!payload) {
          throw new Error(
            "Beeper returned an empty body for /oauth/introspect.",
          );
        }
        const exp = readInt(payload, "exp");
        const iat = readInt(payload, "iat");
        const checkedAt = new Date().toISOString();
        const handle = await context.writeResource("token", "token", {
          active: readBoolean(payload, "active"),
          tokenType: readString(payload, "token_type"),
          scope: readString(payload, "scope"),
          clientID: readString(payload, "client_id"),
          issuedAt: iat !== undefined
            ? new Date(iat * 1000).toISOString()
            : undefined,
          expiresAt: exp !== undefined
            ? new Date(exp * 1000).toISOString()
            : undefined,
          expiresInSeconds: exp !== undefined && iat !== undefined
            ? exp - iat
            : undefined,
          checkedAt,
        });
        context.logger.info("Token active: {active}", {
          active: readBoolean(payload, "active"),
        });
        return { dataHandles: [handle] };
      },
    },
    searchMessages: {
      description:
        "Search messages across chats via /v1/messages/search (literal word match)",
      kind: "list",
      arguments: SearchMessagesArgsSchema,
      execute: async (
        args: z.infer<typeof SearchMessagesArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        context.logger.info(
          "Searching Beeper messages for {query} (cap {max})",
          { query: args.query, max: args.maxMessages },
        );
        const messages: Array<Record<string, unknown>> = [];
        let cursor = args.cursor;
        let direction = args.direction;
        let truncated = false;
        let oldestCursor: string | undefined;
        let newestCursor: string | undefined;

        for (;;) {
          const query = new URLSearchParams();
          query.set("query", args.query);
          query.set("limit", "20");
          for (const chatID of args.chatIDs ?? []) {
            query.append("chatIDs", chatID);
          }
          for (const accountID of args.accountIDs ?? []) {
            query.append("accountIDs", accountID);
          }
          if (args.chatType) query.set("chatType", args.chatType);
          if (args.sender) query.set("sender", args.sender);
          if (args.dateAfter) query.set("dateAfter", args.dateAfter);
          if (args.dateBefore) query.set("dateBefore", args.dateBefore);
          if (cursor) {
            query.set("cursor", cursor);
            query.set("direction", direction ?? "before");
          }
          const envelope = asListEnvelope(
            await beeperRequest(
              context.globalArgs,
              `/v1/messages/search?${query.toString()}`,
              { method: "GET", retryOnThrottle: true },
              context.signal,
            ),
            "/v1/messages/search",
          );
          oldestCursor = envelope.oldestCursor ?? oldestCursor;
          newestCursor = envelope.newestCursor ?? newestCursor;
          for (const message of envelope.items) {
            if (!readString(message, "id")) continue;
            messages.push(parseMessage(message, true));
          }
          const next = nextPageCursor(envelope, direction, cursor);
          cursor = next.cursor;
          direction = next.direction;
          if (
            !envelope.hasMore || !cursor || messages.length >= args.maxMessages
          ) {
            truncated =
              (envelope.hasMore && messages.length >= args.maxMessages) ||
              messages.length > args.maxMessages;
            break;
          }
        }

        const written = messages.slice(0, args.maxMessages);
        const handle = await context.writeResource("search", "search", {
          query: args.query,
          messages: written,
          count: written.length,
          truncated,
          oldestCursor,
          newestCursor,
          fetchedAt: new Date().toISOString(),
        });
        context.logger.info("Found {count} message(s) for {query}", {
          count: written.length,
          query: args.query,
        });
        return { dataHandles: [handle] };
      },
    },
    broadcast: {
      description:
        "Send the same text to multiple chats; transient failures append to the outbox for flushQueue",
      kind: "action",
      arguments: BroadcastArgsSchema,
      execute: async (
        args: z.infer<typeof BroadcastArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        context.logger.info("Broadcasting to {count} chat(s)", {
          count: args.chatIDs.length,
        });
        const sent: Array<Record<string, unknown>> = [];
        const failed: Array<Record<string, unknown>> = [];
        const queued: z.infer<typeof QueuedMessageSchema>[] = [];
        for (const chatID of args.chatIDs) {
          try {
            sent.push(
              await postText(
                context.globalArgs,
                chatID,
                args.text,
                args.replyToMessageID,
                context.signal,
              ),
            );
          } catch (error) {
            const message = errorMessage(error);
            failed.push({ chatID, error: message });
            if (args.queueOnFailure && isTransientError(message)) {
              queued.push({
                chatID,
                text: args.text,
                replyToMessageID: args.replyToMessageID,
                queuedAt: new Date().toISOString(),
                lastError: message,
              });
            }
          }
        }
        const sentAt = new Date().toISOString();
        const handle = await context.writeResource("broadcast", "broadcast", {
          text: args.text,
          sent,
          failed,
          sentCount: sent.length,
          failedCount: failed.length,
          sentAt,
        });
        const handles = [handle];
        if (queued.length > 0) {
          const existing = await readPendingOutbox(context);
          handles.push(
            await context.writeResource("outbox", "outbox", {
              pending: [...existing, ...queued],
              fetchedAt: sentAt,
            }),
          );
        }
        context.logger.info("Broadcast: {sent} sent, {failed} failed", {
          sent: sent.length,
          failed: failed.length,
        });
        return { dataHandles: handles };
      },
    },
    queueMessage: {
      description:
        "Append a message to the persistent outbox for later delivery via flushQueue",
      kind: "action",
      arguments: QueueMessageArgsSchema,
      execute: async (
        args: z.infer<typeof QueueMessageArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        const chatID = resolveChatID(
          args.chatID,
          context.globalArgs.defaultChatID,
        );
        const existing = await readPendingOutbox(context);
        const entry = {
          chatID,
          text: args.text,
          replyToMessageID: args.replyToMessageID,
          queuedAt: new Date().toISOString(),
        };
        const pending = [...existing, entry];
        context.logger.info(
          "Queueing a message for chat {chatID} (outbox size {size})",
          { chatID, size: pending.length },
        );
        const handle = await context.writeResource("outbox", "outbox", {
          pending,
          fetchedAt: entry.queuedAt,
        });
        context.logger.info("Queued message for chat {chatID}", { chatID });
        return { dataHandles: [handle] };
      },
    },
    flushQueue: {
      description:
        "Attempt delivery of queued outbox messages (reads stored outbox when pending is omitted)",
      kind: "action",
      arguments: FlushQueueArgsSchema,
      execute: async (
        args: z.infer<typeof FlushQueueArgsSchema>,
        context: BeeperMethodContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        const source = args.pending ?? await readPendingOutbox(context);
        if (source.length === 0) {
          const fetchedAt = new Date().toISOString();
          context.logger.info("Outbox is empty; nothing to flush");
          const handle = await context.writeResource("outbox", "outbox", {
            pending: [],
            flushed: [],
            failed: [],
            fetchedAt,
          });
          return { dataHandles: [handle] };
        }
        const batch = source.slice(0, args.maxFlush);
        context.logger.info("Flushing {count} queued message(s)", {
          count: batch.length,
        });
        const flushed: Array<Record<string, unknown>> = [];
        const failed: Array<Record<string, unknown>> = [];
        const remaining: Array<Record<string, unknown>> = source.slice(
          args.maxFlush,
        );
        for (const entry of batch) {
          try {
            flushed.push(
              await postText(
                context.globalArgs,
                entry.chatID,
                entry.text,
                entry.replyToMessageID,
                context.signal,
              ),
            );
          } catch (error) {
            const message = errorMessage(error);
            failed.push({ chatID: entry.chatID, error: message });
            remaining.push({ ...entry, lastError: message });
          }
        }
        const fetchedAt = new Date().toISOString();
        const handle = await context.writeResource("outbox", "outbox", {
          pending: remaining,
          flushed,
          failed,
          fetchedAt,
        });
        context.logger.info("Flush: {ok} delivered, {left} remaining", {
          ok: flushed.length,
          left: remaining.length,
        });
        return { dataHandles: [handle] };
      },
    },
  },
};
