import test from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import {
  extractPlaceholders,
  toMetaBody,
  sanitizeParam,
  renderTemplate,
} from "../app/modules/whatsapp/whatsapp.templates.js";
import { verifyMetaSignature } from "../app/modules/whatsapp/whatsapp.webhook.js";

/**
 * Run with:  node --test __tests__/whatsapp-meta.node-test.js
 *
 * Deliberately uses node:test rather than Jest — the project's Jest setup
 * cannot load ES modules, so every suite under it currently fails to parse.
 *
 * These cover the two places where a silent bug would reach customers:
 * parameter ordering (wrong value in the wrong {{n}} slot) and webhook
 * signature verification (forged delivery statuses).
 */

test("placeholder order follows first appearance and de-duplicates", () => {
  assert.deepEqual(
    extractPlaceholders("Hi {name}, order {orderNumber} for {amount}"),
    ["name", "orderNumber", "amount"],
  );
  assert.deepEqual(extractPlaceholders("{a} {b} {a}"), ["a", "b"]);
  assert.deepEqual(extractPlaceholders("plain text"), []);
});

test("named placeholders convert to Meta positional form", () => {
  assert.equal(toMetaBody("Hi {name}, order {orderNumber}"), "Hi {{1}}, order {{2}}");
  assert.equal(toMetaBody("{a}-{b}-{a}"), "{{1}}-{{2}}-{{1}}");
});

test("send-time parameter order matches the submitted body's {{n}} indices", () => {
  // The regression that would matter most: if extractPlaceholders() ordered
  // differently at submission vs send, customers would get the balance in
  // the amount slot. Both paths derive order from the same function, so a
  // round-trip must reproduce renderTemplate()'s output exactly.
  const body = "Hi {name}, {amount} was {direction} your wallet. Reason: {reason}. Balance: {balance}.";
  const vars = {
    name: "Asha",
    amount: "Rs. 50",
    direction: "credited to",
    reason: "Refund",
    balance: "Rs. 90",
  };

  const keys = extractPlaceholders(body);
  let rebuilt = toMetaBody(body);
  keys.map((k) => vars[k]).forEach((value, i) => {
    rebuilt = rebuilt.replaceAll(`{{${i + 1}}}`, value);
  });

  assert.equal(rebuilt, renderTemplate(body, vars));
});

test("sanitizeParam strips what Meta rejects in a parameter value", () => {
  assert.equal(sanitizeParam("line one\nline two"), "line one line two");
  assert.equal(sanitizeParam("a\tb"), "a b");
  assert.equal(sanitizeParam("a      b"), "a   b");
  // Meta rejects an empty parameter outright.
  assert.equal(sanitizeParam(""), " ");
  assert.equal(sanitizeParam(null), " ");
  assert.equal(sanitizeParam(undefined), " ");

  assert.ok(!/[\r\n\t]/.test(sanitizeParam("a\r\nb\tc")));
  assert.ok(!/ {4,}/.test(sanitizeParam(`a${" ".repeat(50)}b`)));

  const truncated = sanitizeParam("x".repeat(2000));
  assert.equal(truncated.length, 900);
  assert.ok(truncated.endsWith("…"));
});

test("webhook signature verification accepts only a correct HMAC", () => {
  const secret = "test_app_secret";
  const raw = Buffer.from(JSON.stringify({ entry: [{ changes: [] }] }));
  const valid = `sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}`;

  assert.equal(verifyMetaSignature(raw, valid, secret), true);
  assert.equal(verifyMetaSignature(Buffer.from('{"evil":1}'), valid, secret), false);
  assert.equal(verifyMetaSignature(raw, valid, "wrong_secret"), false);
  assert.equal(verifyMetaSignature(raw, undefined, secret), false);
  assert.equal(verifyMetaSignature(raw, valid, ""), false);
  // A short header must fail cleanly, not throw from timingSafeEqual.
  assert.equal(verifyMetaSignature(raw, "sha256=abc", secret), false);
});
