/**
 * Unit tests for the Beeper Desktop behavior.
 *
 * All HTTP calls are intercepted with `withMockedFetch`, so no real Beeper
 * Desktop instance or network access is required.
 *
 * @module
 */

import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import {
  createModelTestContext,
  withMockedFetch,
} from "jsr:@swamp-club/swamp-testing@0.20261014.55";
import { behavior } from "./beeper.ts";

/** Context type accepted by one of the behavior's methods. */
type ExecuteContext<M extends keyof typeof behavior.methods> = Parameters<
  (typeof behavior.methods)[M]["execute"]
>[1];

Deno.test("health summarizes account connectivity", async () => {
  const { result: resource, calls } = await withMockedFetch(
    (req) => {
      assertEquals(new URL(req.url).pathname, "/v1/accounts");
      assertEquals(req.headers.get("authorization"), "Bearer test-token");
      return Response.json([
        { accountID: "matrix", network: "Beeper", status: "connected" },
        {
          accountID: "local-whatsapp_x",
          network: "WhatsApp",
          status: "connecting",
        },
      ]);
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: {
          baseUrl: "http://127.0.0.1:23373",
          accessToken: "test-token",
        },
      });
      await behavior.methods.health.execute(
        {},
        context as unknown as ExecuteContext<"health">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(calls.length, 1);
  assertEquals(resource.specName, "health");
  const data = resource.data as Record<string, unknown>;
  assertEquals(data.ok, true);
  assertEquals(data.accountCount, 2);
  assertEquals(data.connectedCount, 1);
  assertEquals(data.degraded, true);
});

Deno.test("health throws a clear error on 401", async () => {
  const { context } = createModelTestContext({
    globalArgs: { baseUrl: "http://127.0.0.1:23373", accessToken: "bad" },
  });
  await assertRejects(
    () =>
      withMockedFetch(
        () => new Response("nope", { status: 401 }),
        () =>
          behavior.methods.health.execute(
            {},
            context as unknown as ExecuteContext<"health">,
          ),
      ),
    Error,
    "HTTP 401",
  );
});

Deno.test("health rejects a non-JSON body", async () => {
  const { context } = createModelTestContext({
    globalArgs: { baseUrl: "http://127.0.0.1:23373", accessToken: "t" },
  });
  await assertRejects(
    () =>
      withMockedFetch(
        () => new Response("not json", { status: 200 }),
        () =>
          behavior.methods.health.execute(
            {},
            context as unknown as ExecuteContext<"health">,
          ),
      ),
    Error,
    "non-JSON",
  );
});

Deno.test("listChats maps chats and reports truncation", async () => {
  const { result: resource } = await withMockedFetch(
    () =>
      Response.json({
        hasMore: true,
        items: [
          {
            id: "!chat_1:beeper.com",
            accountID: "matrix",
            network: "Beeper",
            title: "Alice",
            type: "single",
            unreadCount: 3,
            isMuted: false,
            isArchived: false,
            lastActivity: "2026-05-05T20:20:12.497Z",
          },
        ],
        newestCursor: "n1",
        oldestCursor: "o1",
      }),
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: { baseUrl: "http://127.0.0.1:23373", accessToken: "t" },
      });
      await behavior.methods.listChats.execute(
        { limit: 100, maxChats: 1 },
        context as unknown as ExecuteContext<"listChats">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(resource.specName, "chats");
  const data = resource.data as Record<string, unknown>;
  assertEquals(data.count, 1);
  assertEquals(data.truncated, true);
  const chats = data.chats as Array<Record<string, unknown>>;
  assertEquals(chats[0].title, "Alice");
  assertEquals(chats[0].unreadCount, 3);
});

Deno.test("listMessages uses defaultChatID and writes a chat-scoped name", async () => {
  const { result: resource } = await withMockedFetch(
    (req) => {
      assertEquals(
        new URL(req.url).pathname,
        "/v1/chats/!room_x%3Abeeper.com/messages",
      );
      return Response.json({
        hasMore: false,
        items: [
          {
            id: "m1",
            senderID: "@alice:beeper.com",
            senderName: "Alice",
            timestamp: "2026-05-05T20:20:12.497Z",
            text: "hello",
            type: "TEXT",
            isSender: false,
            isDeleted: false,
          },
        ],
        newestCursor: "n",
        oldestCursor: "o",
      });
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: {
          baseUrl: "http://127.0.0.1:23373",
          accessToken: "t",
          defaultChatID: "!room_x:beeper.com",
        },
      });
      await behavior.methods.listMessages.execute(
        { maxMessages: 50 },
        context as unknown as ExecuteContext<"listMessages">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(resource.specName, "messages");
  assertEquals(resource.name, "chat-room_x_beeper.com");
  const data = resource.data as Record<string, unknown>;
  assertEquals(data.chatID, "!room_x:beeper.com");
  assertEquals(data.count, 1);
  const messages = data.messages as Array<Record<string, unknown>>;
  assertEquals(messages[0].text, "hello");
  assertEquals(messages[0].isHidden, false);
});

Deno.test("listMessages requires a chat ID", async () => {
  const { context } = createModelTestContext({
    globalArgs: { baseUrl: "http://127.0.0.1:23373", accessToken: "t" },
  });
  await assertRejects(
    () =>
      behavior.methods.listMessages.execute(
        { maxMessages: 50 },
        context as unknown as ExecuteContext<"listMessages">,
      ),
    Error,
    "No chat ID supplied",
  );
});

Deno.test("sendMessage posts text and records the pending message", async () => {
  const { result: resource, calls } = await withMockedFetch(
    (req) => {
      assertEquals(req.method, "POST");
      return Response.json({
        chatID: "!room:beeper.com",
        pendingMessageID: "pending-1",
      });
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: { baseUrl: "http://127.0.0.1:23373", accessToken: "t" },
      });
      await behavior.methods.sendMessage.execute(
        { chatID: "!room:beeper.com", text: "hi" },
        context as unknown as ExecuteContext<"sendMessage">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(calls.length, 1);
  assertEquals(calls[0].body, JSON.stringify({ text: "hi" }));
  assertEquals(resource.specName, "message");
  assertEquals(resource.name, "msg-pending-1");
  const data = resource.data as Record<string, unknown>;
  assertEquals(data.pendingMessageID, "pending-1");
  assertEquals(data.text, "hi");
});

Deno.test("checkToken derives expiry from introspect", async () => {
  const { result: resource, calls } = await withMockedFetch(
    (req) => {
      assertEquals(new URL(req.url).pathname, "/oauth/introspect");
      assertEquals(
        req.headers.get("content-type"),
        "application/x-www-form-urlencoded",
      );
      return Response.json({
        active: true,
        token_type: "Bearer",
        scope: "read",
        client_id: "beeper-desktop",
        iat: 1_700_000_000,
        exp: 1_700_003_600,
      });
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: {
          baseUrl: "http://127.0.0.1:23373",
          accessToken: "test-token",
        },
      });
      await behavior.methods.checkToken.execute(
        {},
        context as unknown as ExecuteContext<"checkToken">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(calls[0].body, "token=test-token");
  assertEquals(resource.specName, "token");
  const data = resource.data as Record<string, unknown>;
  assertEquals(data.active, true);
  assertEquals(data.expiresInSeconds, 3600);
  assertEquals(data.expiresAt, new Date(1_700_003_600 * 1000).toISOString());
});

Deno.test("searchMessages queries /v1/messages/search", async () => {
  const { result: resource, calls } = await withMockedFetch(
    (req) => {
      const url = new URL(req.url);
      assertEquals(url.pathname, "/v1/messages/search");
      assertEquals(url.searchParams.get("query"), "dinner");
      return Response.json({
        hasMore: false,
        items: [
          {
            id: "m9",
            chatID: "!room:beeper.com",
            senderID: "@bob:beeper.com",
            timestamp: "2026-05-05T20:20:12.497Z",
            text: "dinner at 7?",
            isSender: false,
            isDeleted: false,
            isHidden: false,
          },
        ],
        newestCursor: "n",
        oldestCursor: "o",
      });
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: { baseUrl: "http://127.0.0.1:23373", accessToken: "t" },
      });
      await behavior.methods.searchMessages.execute(
        { query: "dinner", maxMessages: 50 },
        context as unknown as ExecuteContext<"searchMessages">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(calls.length, 1);
  assertEquals(resource.specName, "search");
  const data = resource.data as Record<string, unknown>;
  assertEquals(data.query, "dinner");
  assertEquals(data.count, 1);
});

Deno.test("broadcast sends to every chat and reports failures", async () => {
  const { result: resource, calls } = await withMockedFetch(
    (req) => {
      if (new URL(req.url).pathname.endsWith("chat-b/messages")) {
        return Response.json({ chatID: "chat-b", pendingMessageID: "p-b" });
      }
      return new Response("boom", { status: 500 });
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: { baseUrl: "http://127.0.0.1:23373", accessToken: "t" },
      });
      await behavior.methods.broadcast.execute(
        { chatIDs: ["chat-a", "chat-b"], text: "alert", queueOnFailure: false },
        context as unknown as ExecuteContext<"broadcast">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(calls.length, 2);
  assertEquals(resource.specName, "broadcast");
  const data = resource.data as Record<string, unknown>;
  assertEquals(data.sentCount, 1);
  assertEquals(data.failedCount, 1);
});

Deno.test("broadcast queues transient failures to the outbox", async () => {
  const { result: resources, calls } = await withMockedFetch(
    () => new Response("slow down", { status: 429 }),
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: { baseUrl: "http://127.0.0.1:23373", accessToken: "t" },
      });
      await behavior.methods.broadcast.execute(
        { chatIDs: ["chat-a"], text: "alert", queueOnFailure: true },
        context as unknown as ExecuteContext<"broadcast">,
      );
      return getWrittenResources();
    },
  );
  assertEquals(calls.length, 1);
  assertEquals(resources.length, 2);
  assertEquals(resources[0].specName, "broadcast");
  assertEquals(resources[1].specName, "outbox");
  const outbox = resources[1].data as Record<string, unknown>;
  const pending = outbox.pending as Array<Record<string, unknown>>;
  assertEquals(pending.length, 1);
  assertEquals(pending[0].chatID, "chat-a");
});

Deno.test("queueMessage writes an outbox entry", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: {
      baseUrl: "http://127.0.0.1:23373",
      accessToken: "t",
      defaultChatID: "!room:beeper.com",
    },
  });
  await behavior.methods.queueMessage.execute(
    { text: "later" },
    context as unknown as ExecuteContext<"queueMessage">,
  );
  const resources = getWrittenResources();
  assertEquals(resources[0].specName, "outbox");
  const data = resources[0].data as Record<string, unknown>;
  const pending = data.pending as Array<Record<string, unknown>>;
  assertEquals(pending.length, 1);
  assertEquals(pending[0].text, "later");
});

Deno.test("flushQueue delivers pending and keeps failures", async () => {
  const { result: resource, calls } = await withMockedFetch(
    (req) => {
      if (new URL(req.url).pathname.includes("good")) {
        return Response.json({ chatID: "good", pendingMessageID: "p-1" });
      }
      return new Response("down", { status: 503 });
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: { baseUrl: "http://127.0.0.1:23373", accessToken: "t" },
      });
      await behavior.methods.flushQueue.execute(
        {
          maxFlush: 25,
          pending: [
            {
              chatID: "good",
              text: "hi",
              queuedAt: "2026-01-01T00:00:00.000Z",
            },
            {
              chatID: "bad",
              text: "yo",
              queuedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        },
        context as unknown as ExecuteContext<"flushQueue">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(calls.length, 2);
  assertEquals(resource.specName, "outbox");
  const data = resource.data as Record<string, unknown>;
  const flushed = data.flushed as Array<unknown>;
  const pending = data.pending as Array<unknown>;
  assertEquals(flushed.length, 1);
  assertEquals(pending.length, 1);
});

Deno.test("listChats retries once when the API is throttled", async () => {
  const { result: resource, calls } = await withMockedFetch([
    new Response("slow down", {
      status: 429,
      headers: { "Retry-After": "0" },
    }),
    Response.json({
      hasMore: false,
      items: [],
      newestCursor: "n",
      oldestCursor: "o",
    }),
  ], async () => {
    const { context, getWrittenResources } = createModelTestContext({
      globalArgs: { baseUrl: "http://127.0.0.1:23373", accessToken: "t" },
    });
    await behavior.methods.listChats.execute(
      { limit: 100, maxChats: 500 },
      context as unknown as ExecuteContext<"listChats">,
    );
    return getWrittenResources()[0];
  });
  assertEquals(calls.length, 2);
  assertEquals((resource.data as Record<string, unknown>).count, 0);
  assertEquals(resource.name, "chats");
});

Deno.test("broadcast and outbox write distinct non-colliding instance names", async () => {
  const { result: resources } = await withMockedFetch(
    () => new Response("slow down", { status: 429 }),
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: { baseUrl: "http://127.0.0.1:23373", accessToken: "t" },
        storedResources: {
          outbox: {
            pending: [
              {
                chatID: "chat-prev",
                text: "earlier",
                queuedAt: "2026-01-01T00:00:00.000Z",
              },
            ],
            fetchedAt: "2026-01-01T00:00:00.000Z",
          },
        },
      });
      await behavior.methods.broadcast.execute(
        { chatIDs: ["chat-new"], text: "alert", queueOnFailure: true },
        context as unknown as ExecuteContext<"broadcast">,
      );
      return getWrittenResources();
    },
  );
  assertEquals(resources.length, 2);
  assertEquals(resources[0].name, "broadcast");
  assertEquals(resources[1].name, "outbox");
  const pending = (resources[1].data as Record<string, unknown>)
    .pending as Array<
      Record<string, unknown>
    >;
  assertEquals(pending.length, 2);
  assertEquals(pending[0].chatID, "chat-prev");
  assertEquals(pending[1].chatID, "chat-new");
});

Deno.test("queueMessage appends to existing stored outbox entries", async () => {
  const { context, getWrittenResources } = createModelTestContext({
    globalArgs: {
      baseUrl: "http://127.0.0.1:23373",
      accessToken: "t",
      defaultChatID: "!room:example.com",
    },
    storedResources: {
      outbox: {
        pending: [
          {
            chatID: "!first:example.com",
            text: "first",
            queuedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        fetchedAt: "2026-01-01T00:00:00.000Z",
      },
    },
  });
  await behavior.methods.queueMessage.execute(
    { text: "second" },
    context as unknown as ExecuteContext<"queueMessage">,
  );
  const resource = getWrittenResources()[0];
  assertEquals(resource.name, "outbox");
  const pending = (resource.data as Record<string, unknown>).pending as Array<
    Record<string, unknown>
  >;
  assertEquals(pending.length, 2);
  assertEquals(pending[0].text, "first");
  assertEquals(pending[1].text, "second");
});

Deno.test("flushQueue reads stored outbox automatically and handles empty outbox", async () => {
  const { result: resource, calls } = await withMockedFetch(
    () =>
      Response.json({ chatID: "!room:example.com", pendingMessageID: "p-9" }),
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: { baseUrl: "http://127.0.0.1:23373", accessToken: "t" },
        storedResources: {
          outbox: {
            pending: [
              {
                chatID: "!room:example.com",
                text: "stored-alert",
                queuedAt: "2026-01-01T00:00:00.000Z",
              },
            ],
            fetchedAt: "2026-01-01T00:00:00.000Z",
          },
        },
      });
      await behavior.methods.flushQueue.execute(
        { maxFlush: 25 },
        context as unknown as ExecuteContext<"flushQueue">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(calls.length, 1);
  const data = resource.data as Record<string, unknown>;
  assertEquals((data.flushed as unknown[]).length, 1);
  assertEquals((data.pending as unknown[]).length, 0);

  const emptyCtx = createModelTestContext({
    globalArgs: { baseUrl: "http://127.0.0.1:23373", accessToken: "t" },
  });
  await behavior.methods.flushQueue.execute(
    { maxFlush: 25 },
    emptyCtx.context as unknown as ExecuteContext<"flushQueue">,
  );
  const emptyData = emptyCtx.getWrittenResources()[0].data as Record<
    string,
    unknown
  >;
  assertEquals((emptyData.pending as unknown[]).length, 0);
  assertEquals((emptyData.flushed as unknown[]).length, 0);
});

Deno.test("listMessages preserves forward direction=after across pages", async () => {
  const { result: resource, calls } = await withMockedFetch([
    Response.json({
      hasMore: true,
      items: [
        {
          id: "m1",
          senderID: "@a:example.com",
          timestamp: "2026-05-05T20:00:00.000Z",
          text: "first",
          isSender: false,
          isDeleted: false,
        },
      ],
      oldestCursor: "old-1",
      newestCursor: "new-1",
    }),
    Response.json({
      hasMore: false,
      items: [
        {
          id: "m2",
          senderID: "@a:example.com",
          timestamp: "2026-05-05T20:01:00.000Z",
          text: "second",
          isSender: false,
          isDeleted: false,
        },
      ],
      oldestCursor: "old-2",
      newestCursor: "new-2",
    }),
  ], async () => {
    const { context, getWrittenResources } = createModelTestContext({
      globalArgs: {
        baseUrl: "http://127.0.0.1:23373",
        accessToken: "t",
        defaultChatID: "!room:example.com",
      },
    });
    await behavior.methods.listMessages.execute(
      { maxMessages: 50, cursor: "start-cursor", direction: "after" },
      context as unknown as ExecuteContext<"listMessages">,
    );
    return getWrittenResources()[0];
  });
  assertEquals(calls.length, 2);
  const secondUrl = new URL(calls[1].url);
  assertEquals(secondUrl.searchParams.get("cursor"), "new-1");
  assertEquals(secondUrl.searchParams.get("direction"), "after");
  assertEquals((resource.data as Record<string, unknown>).count, 2);
});

Deno.test("searchChats sends filters to /v1/chats/search and uses chats-search name", async () => {
  const { result: resource, calls } = await withMockedFetch(
    (req) => {
      const url = new URL(req.url);
      assertEquals(url.pathname, "/v1/chats/search");
      assertEquals(url.searchParams.get("query"), "ops");
      assertEquals(url.searchParams.get("inbox"), "primary");
      assertEquals(url.searchParams.get("unreadOnly"), "true");
      assertEquals(url.searchParams.get("includeMuted"), "false");
      return Response.json({
        hasMore: false,
        items: [
          {
            id: "!ops:example.com",
            accountID: "matrix",
            network: "Beeper",
            title: "Ops Alerts",
            type: "group",
            unreadCount: 2,
            isMuted: false,
            isArchived: false,
          },
        ],
      });
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: { baseUrl: "http://127.0.0.1:23373", accessToken: "t" },
      });
      await behavior.methods.searchChats.execute(
        {
          query: "ops",
          inbox: "primary",
          unreadOnly: true,
          includeMuted: false,
          limit: 50,
          maxChats: 200,
        },
        context as unknown as ExecuteContext<"searchChats">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(calls.length, 1);
  assertEquals(resource.specName, "chats");
  assertEquals(resource.name, "chats-search");
  assertEquals((resource.data as Record<string, unknown>).count, 1);
});

Deno.test("getChat retrieves participants and reminder metadata", async () => {
  const { result: resource, calls } = await withMockedFetch(
    (req) => {
      const url = new URL(req.url);
      assertEquals(url.pathname, "/v1/chats/!ops%3Aexample.com");
      assertEquals(url.searchParams.get("maxParticipantCount"), "20");
      return Response.json({
        id: "!ops:example.com",
        accountID: "matrix",
        network: "WhatsApp",
        title: "Ops",
        type: "group",
        unreadCount: 1,
        isMuted: false,
        isArchived: false,
        isPinned: true,
        unreadMentionsCount: 1,
        reminder: {
          remindAt: "2026-12-18T09:00:00.000Z",
          dismissOnIncomingMessage: true,
        },
        participants: {
          total: 2,
          items: [
            {
              id: "@alice:example.com",
              fullName: "Alice",
              isSelf: false,
              isAdmin: true,
              cannotMessage: false,
            },
          ],
        },
      });
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: { baseUrl: "http://127.0.0.1:23373", accessToken: "t" },
      });
      await behavior.methods.getChat.execute(
        { chatID: "!ops:example.com", maxParticipantCount: 20 },
        context as unknown as ExecuteContext<"getChat">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(calls.length, 1);
  assertEquals(resource.specName, "chat");
  assertEquals(resource.name, "chat-detail-ops_example.com");
  const data = resource.data as Record<string, unknown>;
  assertEquals(data.isPinned, true);
  assertEquals(data.participantTotal, 2);
  assertEquals(
    (data.reminder as Record<string, unknown>).remindAt,
    "2026-12-18T09:00:00.000Z",
  );
});

Deno.test("editMessage and deleteMessage handle update and idempotent 404 delete", async () => {
  const { result: edited, calls: editCalls } = await withMockedFetch(
    (req) => {
      assertEquals(req.method, "PUT");
      assertEquals(
        new URL(req.url).pathname,
        "/v1/chats/!room%3Aexample.com/messages/m-1",
      );
      return Response.json({
        id: "m-1",
        chatID: "!room:example.com",
        text: "updated",
        editedTimestamp: "2026-12-17T10:00:00.000Z",
      });
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: {
          baseUrl: "http://127.0.0.1:23373",
          accessToken: "t",
          defaultChatID: "!room:example.com",
        },
      });
      await behavior.methods.editMessage.execute(
        { messageID: "m-1", text: "updated" },
        context as unknown as ExecuteContext<"editMessage">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(editCalls[0].body, JSON.stringify({ text: "updated" }));
  assertEquals(edited.specName, "messageUpdate");
  assertEquals((edited.data as Record<string, unknown>).action, "edit");

  const { result: deleted, calls: delCalls } = await withMockedFetch(
    (req) => {
      assertEquals(req.method, "DELETE");
      assertEquals(new URL(req.url).searchParams.get("forEveryone"), "true");
      return new Response("not found", { status: 404 });
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: {
          baseUrl: "http://127.0.0.1:23373",
          accessToken: "t",
          defaultChatID: "!room:example.com",
        },
      });
      await behavior.methods.deleteMessage.execute(
        { messageID: "m-1", forEveryone: true },
        context as unknown as ExecuteContext<"deleteMessage">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(delCalls.length, 1);
  assertEquals((deleted.data as Record<string, unknown>).alreadyDeleted, true);
});

Deno.test("addReaction, markChatRead, archiveChat, and reminders call expected endpoints", async () => {
  const { result: reaction } = await withMockedFetch(
    (req) => {
      assertEquals(req.method, "POST");
      assertEquals(
        new URL(req.url).pathname,
        "/v1/chats/!room%3Aexample.com/messages/m-2/reactions",
      );
      return Response.json({
        chatID: "!room:example.com",
        messageID: "m-2",
        reactionKey: "✅",
        success: true,
        transactionID: "txn-1",
      });
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: {
          baseUrl: "http://127.0.0.1:23373",
          accessToken: "t",
          defaultChatID: "!room:example.com",
        },
      });
      await behavior.methods.addReaction.execute(
        { messageID: "m-2", reactionKey: "✅", transactionID: "txn-1" },
        context as unknown as ExecuteContext<"addReaction">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(reaction.specName, "reaction");
  assertEquals((reaction.data as Record<string, unknown>).success, true);

  const { result: readRes } = await withMockedFetch(
    (req) => {
      assertEquals(
        new URL(req.url).pathname,
        "/v1/chats/!room%3Aexample.com/read",
      );
      return Response.json({
        id: "!room:example.com",
        accountID: "matrix",
        network: "Beeper",
        unreadCount: 0,
      });
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: {
          baseUrl: "http://127.0.0.1:23373",
          accessToken: "t",
          defaultChatID: "!room:example.com",
        },
      });
      await behavior.methods.markChatRead.execute(
        { messageID: "m-2" },
        context as unknown as ExecuteContext<"markChatRead">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals((readRes.data as Record<string, unknown>).unreadCount, 0);

  const { result: archived, calls: archiveCalls } = await withMockedFetch(
    (req) => {
      assertEquals(
        new URL(req.url).pathname,
        "/v1/chats/!room%3Aexample.com/archive",
      );
      return new Response(null, { status: 204 });
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: {
          baseUrl: "http://127.0.0.1:23373",
          accessToken: "t",
          defaultChatID: "!room:example.com",
        },
      });
      await behavior.methods.archiveChat.execute(
        { archived: true },
        context as unknown as ExecuteContext<"archiveChat">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(archiveCalls[0].body, JSON.stringify({ archived: true }));
  assertEquals((archived.data as Record<string, unknown>).action, "archive");

  const { result: remSet, calls: remSetCalls } = await withMockedFetch(
    (req) => {
      assertEquals(
        new URL(req.url).pathname,
        "/v1/chats/!room%3Aexample.com/reminders",
      );
      return new Response(null, { status: 204 });
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: {
          baseUrl: "http://127.0.0.1:23373",
          accessToken: "t",
          defaultChatID: "!room:example.com",
        },
      });
      await behavior.methods.setReminder.execute(
        {
          remindAt: "2026-12-18T09:00:00.000Z",
          dismissOnIncomingMessage: true,
        },
        context as unknown as ExecuteContext<"setReminder">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(
    remSetCalls[0].body,
    JSON.stringify({
      reminder: {
        remindAt: "2026-12-18T09:00:00.000Z",
        dismissOnIncomingMessage: true,
      },
    }),
  );
  assertEquals((remSet.data as Record<string, unknown>).action, "setReminder");

  const { result: remCleared } = await withMockedFetch(
    (req) => {
      assertEquals(req.method, "DELETE");
      return new Response("missing", { status: 404 });
    },
    async () => {
      const { context, getWrittenResources } = createModelTestContext({
        globalArgs: {
          baseUrl: "http://127.0.0.1:23373",
          accessToken: "t",
          defaultChatID: "!room:example.com",
        },
      });
      await behavior.methods.clearReminder.execute(
        {},
        context as unknown as ExecuteContext<"clearReminder">,
      );
      return getWrittenResources()[0];
    },
  );
  assertEquals(
    (remCleared.data as Record<string, unknown>).alreadyCleared,
    true,
  );
});

Deno.test("upgrades preserves globalArguments unchanged across 2026.12.17.1", () => {
  const original = {
    baseUrl: "http://127.0.0.1:23373",
    accessToken: "secret",
    defaultChatID: "!room:example.com",
  };
  assertEquals(behavior.upgrades.length, 1);
  assertEquals(behavior.upgrades[0].toVersion, behavior.version);
  assertEquals(behavior.upgrades[0].upgradeAttributes(original), original);
});
