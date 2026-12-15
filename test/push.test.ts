import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, type ECDH, hkdfSync, verify } from "node:crypto";
import * as fs from "node:fs";
import { describe, it } from "node:test";
import { encrypt, Push, subscription } from "../src/server/push.ts";
import { closeProject, reopenProject } from "../src/server/closed-projects.ts";
import { pushEndedUnlocks, pushWhatNeedsYou } from "../src/server/server.ts";
import { Store } from "../src/store/store.ts";
import { addSession, testStore } from "./helpers.ts";

const b64 = (s: string) => Buffer.from(s, "base64url");
const APPLE = "https://web.push.apple.com/QGuQyavXutnMHjI_aA";

/** A phone's push keys, as PushSubscription.toJSON() gives them; `ua` holds its private key. */
function phone(endpoint = APPLE, ua = createECDH("prime256v1")) {
  return { endpoint, keys: { p256dh: ua.generateKeys().toString("base64url"), auth: Buffer.alloc(16, 7).toString("base64url") } };
}

/** What the phone reads of a push: RFC 8291 decryption with its own keys, one aes128gcm record. */
function opened(body: Buffer, ua: ECDH, auth: Buffer): unknown {
  const salt = body.subarray(0, 16);
  const asPublic = body.subarray(21, 21 + body.readUInt8(20));
  const ikm = Buffer.from(hkdfSync("sha256", ua.computeSecret(asPublic), auth, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]), 32));
  const key = (info: string, n: number) => Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from(`Content-Encoding: ${info}\0`), n));
  const decipher = createDecipheriv("aes-128-gcm", key("aes128gcm", 16), key("nonce", 12));
  const sealed = body.subarray(21 + asPublic.length);
  decipher.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
}

describe("push", () => {
  it("encrypts as RFC 8291's worked example (Appendix A)", () => {
    const as = createECDH("prime256v1");
    as.setPrivateKey(b64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"));
    const out = encrypt(
      Buffer.from("When I grow up, I want to be a watermelon"),
      b64("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"),
      b64("BTBZMqHH6r4Tts7J_aSIgg"),
      b64("DGv6ra1nlYgDCS1FRnbzlw"),
      as,
    );
    assert.equal(
      out.toString("base64url"),
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("accepts only the push services of Apple, Google and Mozilla, over https, with well-formed keys", () => {
    assert.equal(subscription(phone()).endpoint, APPLE);
    for (const endpoint of ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x"]) {
      assert.equal(subscription(phone(endpoint)).endpoint, endpoint);
    }
    const refused = [
      "http://web.push.apple.com/x",
      "https://push.apple.com.evil.example/x",
      "https://evilpush.apple.com/x",
      "http://fcm.googleapis.com/fcm/send/x",
      "https://fcm.googleapis.com.evil.example/x",
      "https://evil.fcm.googleapis.com/x",
      "https://storage.googleapis.com/x",
      "http://updates.push.services.mozilla.com/x",
      "https://evil.updates.push.services.mozilla.com/x",
      "https://mozilla.com/x",
      "not a url",
    ];
    for (const endpoint of refused) {
      assert.throws(() => subscription(phone(endpoint)), /endpoint/, endpoint);
    }
    assert.throws(() => subscription({ endpoint: APPLE, keys: { p256dh: "AAAA", auth: "AAAA" } }), /keys/);
  });

  it("sends to an Android phone's service as to an iPhone's, signed for that service", async () => {
    const store = testStore();
    const push = new Push(store.paths.push);
    const endpoint = "https://fcm.googleapis.com/fcm/send/android";
    push.subscribe(subscription(phone(endpoint)));
    const sent: { url: string; audience: unknown }[] = [];
    const post = (async (url: string, init: RequestInit) => {
      const token = /^vapid t=([^,]+),/.exec((init.headers as Record<string, string>).Authorization ?? "")?.[1] ?? "";
      sent.push({ url, audience: JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()).aud });
      return new Response(null, { status: 201 });
    }) as typeof fetch;
    assert.deepEqual(await push.send(JSON.stringify({ count: 2 }), post), []);
    assert.deepEqual(sent, [{ url: endpoint, audience: "https://fcm.googleapis.com" }]);
  });

  it("signs each push for its service, and drops a subscription the service reports gone", async () => {
    const store = testStore();
    const push = new Push(store.paths.push);
    assert.deepEqual(push.subscriptions(), [], "nothing subscribed, and no key made for nobody");
    assert.equal(fs.existsSync(store.paths.push), false);
    push.subscribe(subscription(phone()));
    push.subscribe(subscription(phone("https://api.push.apple.com/gone")));
    assert.equal((fs.statSync(store.paths.push).mode & 0o777).toString(8), "600");

    const sent: { url: string; init: RequestInit }[] = [];
    const post = (async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return new Response(null, { status: url.endsWith("/gone") ? 410 : 201 });
    }) as typeof fetch;
    assert.deepEqual(await push.send(JSON.stringify({ count: 2 }), post), []);
    assert.equal(sent.length, 2);
    const headers = sent[0]?.init.headers as Record<string, string>;
    assert.equal(headers["Content-Encoding"], "aes128gcm");
    const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec(headers.Authorization ?? "") ?? [];
    assert.equal(key, push.publicKey());
    const [head, claims, signature] = (token ?? "").split(".");
    assert.equal(JSON.parse(b64(claims ?? "").toString()).aud, "https://web.push.apple.com");
    const pub = b64(key ?? "");
    const jwk = { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") };
    assert.ok(verify("sha256", Buffer.from(`${head}.${claims}`), { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, b64(signature ?? "")), "ES256 signature");
    assert.deepEqual(push.subscriptions().map((s) => s.endpoint), [APPLE], "the gone one is dropped");

    sent.length = 0;
    push.subscribe(subscription(phone()), Date.now() - 1000);
    assert.deepEqual(await push.send("{}", post), []);
    assert.equal(sent.length, 0, "a device whose PIN unlock ended gets nothing");
    push.subscribe(subscription(phone()), Date.now() + 60_000);

    push.subscribe(subscription(phone("https://web.push.apple.com/ended")), Date.now() - 1000);
    sent.length = 0;
    assert.deepEqual(await push.sendEnded(JSON.stringify({ pinEnded: true }), post), []);
    assert.deepEqual(sent.map((s) => s.url), ["https://web.push.apple.com/ended"], "told when its unlock ends");
    assert.deepEqual(await push.sendEnded("{}", post), []);
    assert.equal(sent.length, 1, "and only once");
    push.unsubscribe("https://web.push.apple.com/ended");

    const failing = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    assert.match((await push.send("{}", failing))[0] ?? "", /web\.push\.apple\.com: HTTP 503 down/);
  });

  it("pushes how many questions wait when a new one opens, never for those already open", async () => {
    const store = testStore();
    addSession(store);
    store.ask({ sessionId: "s1", kind: "question", text: "Already open?" });
    const push = new Push(store.paths.push);
    const bodies: number[] = [];
    const post = (async (_url: string, init: RequestInit) => {
      bodies.push((init.body as Buffer).length);
      return new Response(null, { status: 201 });
    }) as typeof fetch;
    const check = pushWhatNeedsYou(store, push, post);
    store.ask({ sessionId: "s1", kind: "question", text: "Nobody subscribed yet" });
    await check();
    assert.equal(bodies.length, 0, "no subscription: nothing sent");
    push.subscribe(subscription(phone()));
    await check();
    assert.equal(bodies.length, 0, "a question seen on an earlier check is not pushed again");
    store.ask({ sessionId: "s1", kind: "permission", text: "Bash: rm -rf build" });
    await check();
    await check();
    assert.equal(bodies.length, 1);
    store.updateSession("s1", (s) => ({ ...s, process: { pid: process.pid, ancestors: [] } }));
    const writing = store.ask({ sessionId: "s1", kind: "question", text: "Being written?", writing: true });
    await check();
    assert.equal(bodies.length, 1, "nothing about a question still being written");
    store.releaseQuestions("s1");
    await check();
    assert.equal(bodies.length, 2, "told once it is complete");
    assert.equal(store.heldQuestions().has(writing.id), false);
  });

  it("counts nothing that waits in a closed project, and tells of none of it once the project is reopened", async () => {
    const store = testStore();
    store.upsertSession({ id: "s1", provider: "Test", project: { name: "shop", dir: "/work/shop" }, state: "ended" });
    store.upsertSession({ id: "s2", provider: "Test", project: { name: "api", dir: "/work/api" } });
    store.ask({ sessionId: "s1", kind: "question", text: "Left open in shop?" });
    store.publishReview({ sessionId: "s1", title: "Left unopened in shop", html: "<!doctype html><title>Cards</title><p>cards</p>" });
    const push = new Push(store.paths.push);
    const ua = createECDH("prime256v1");
    const device = phone(APPLE, ua);
    push.subscribe(subscription(device));
    const payloads: unknown[] = [];
    const post = (async (_url: string, init: RequestInit) => {
      payloads.push(opened(init.body as Buffer, ua, b64(device.keys.auth)));
      return new Response(null, { status: 201 });
    }) as typeof fetch;
    closeProject(store, "shop");
    const check = pushWhatNeedsYou(store, push, post);
    store.ask({ sessionId: "s2", kind: "question", text: "Merge it?" });
    await check();
    assert.deepEqual(payloads, [{ count: 1 }], "only the open project's question");
    reopenProject(store, "shop");
    await check();
    assert.deepEqual(payloads, [{ count: 1 }], "what waited in it before it was closed is not new");
    store.ask({ sessionId: "s2", kind: "question", text: "And this?" });
    await check();
    assert.deepEqual(payloads.at(-1), { count: 4 }, "and counts again");
  });

  it("counts a review round not opened yet as a question, pushes each new round once, and drops it once opened", async () => {
    const page = "<!doctype html><title>Cards</title><p>cards</p>";
    // A round left unopened before the desk first counted reviews never counts.
    const before = testStore();
    addSession(before);
    before.publishReview({ sessionId: "s1", title: "From before", html: page });
    fs.rmSync(before.paths.reviewAlerts);
    let t = Date.parse("2026-11-20T08:00:00.000Z");
    const store = new Store(before.paths.home, () => new Date((t += 1000)));
    const already = store.publishReview({ sessionId: "s1", title: "Already there", html: page, separate: true });
    const push = new Push(store.paths.push);
    const ua = createECDH("prime256v1");
    const device = phone(APPLE, ua);
    push.subscribe(subscription(device), Date.now() + 3600_000);
    const payloads: unknown[] = [];
    const post = (async (_url: string, init: RequestInit) => {
      payloads.push(opened(init.body as Buffer, ua, b64(device.keys.auth)));
      return new Response(null, { status: 201 });
    }) as typeof fetch;
    const check = pushWhatNeedsYou(store, push, post);
    await check();
    assert.deepEqual(payloads, [], "a round unopened when the desk started was already there to see");
    const review = store.publishReview({ sessionId: "s1", title: "Proposals", html: page, separate: true });
    await check();
    await check();
    assert.deepEqual(payloads, [{ count: 2 }], "told once, counting the round left unopened from before");
    store.markReviewOpened(already.id);
    store.markReviewOpened(review.id);
    store.ask({ sessionId: "s1", kind: "question", text: "Ready?" });
    await check();
    assert.deepEqual(payloads.at(-1), { count: 1 }, "opened rounds no longer count");
    store.publishReview({ sessionId: "s1", title: "Proposals", html: page });
    await check();
    assert.deepEqual(payloads.slice(1), [{ count: 1 }, { count: 2 }], "its next round is new again");
    store.closeReview(review.id);
    store.ask({ sessionId: "s1", kind: "question", text: "And now?" });
    await check();
    assert.deepEqual(payloads.at(-1), { count: 2 }, "a closed review counts no more");
  });

  it("starts, and keeps telling the phones how many questions wait, while a session file is unreadable", async () => {
    const store = testStore();
    addSession(store);
    fs.writeFileSync(store.paths.session("cut"), '{"id":"cut"');
    const push = new Push(store.paths.push);
    const ua = createECDH("prime256v1");
    const device = phone(APPLE, ua);
    push.subscribe(subscription(device), Date.now() + 3600_000);
    const payloads: unknown[] = [];
    const post = (async (_url: string, init: RequestInit) => {
      payloads.push(opened(init.body as Buffer, ua, b64(device.keys.auth)));
      return new Response(null, { status: 201 });
    }) as typeof fetch;
    const check = pushWhatNeedsYou(store, push, post);
    store.ask({ sessionId: "s1", kind: "question", text: "Ready?" });
    await check();
    assert.deepEqual(payloads, [{ count: 1 }]);
  });

  it("counts no question whose session left the store, as Waiting on you does not: the board has no card to show it in", async () => {
    const store = testStore();
    addSession(store);
    addSession(store, "left");
    const push = new Push(store.paths.push);
    const ua = createECDH("prime256v1");
    const device = phone(APPLE, ua);
    push.subscribe(subscription(device), Date.now() + 3600_000);
    const payloads: unknown[] = [];
    const post = (async (_url: string, init: RequestInit) => {
      payloads.push(opened(init.body as Buffer, ua, b64(device.keys.auth)));
      return new Response(null, { status: 201 });
    }) as typeof fetch;
    const check = pushWhatNeedsYou(store, push, post);
    store.ask({ sessionId: "left", kind: "question", text: "Asked before its record went?" });
    fs.rmSync(store.paths.session("left"));
    store.ask({ sessionId: "s1", kind: "question", text: "Ready?" });
    await check();
    assert.deepEqual(payloads, [{ count: 1 }]);
  });

  it("keeps in the error log a push that failed, for new questions and for an ended PIN", async () => {
    const store = testStore();
    addSession(store);
    const push = new Push(store.paths.push);
    push.subscribe(subscription(phone()), Date.now() + 3600_000);
    push.subscribe(subscription(phone("https://web.push.apple.com/ended")), Date.now() - 1000);
    const post = (async () => new Response("the service is down", { status: 500 })) as typeof fetch;
    const check = pushWhatNeedsYou(store, push, post);
    store.ask({ sessionId: "s1", kind: "question", text: "Ready?" });
    const said: string[] = [];
    const write = process.stderr.write;
    process.stderr.write = (chunk: string | Uint8Array) => (said.push(String(chunk)), true);
    try {
      await check();
      await pushEndedUnlocks(store, push, post);
    } finally {
      process.stderr.write = write;
    }
    // The same text twice: written once, the second counted (shown "so far" until its count is written).
    const lines = store.errors.last(10).filter((l) => / server push to web\.push\.apple\.com: HTTP 500 the service is down( \(1 more time until \S+ so far\))?$/.test(l));
    assert.equal(lines.length, 2, `${store.errors.last(10).join("\n")}\n${said.join("")}`);
  });
});
