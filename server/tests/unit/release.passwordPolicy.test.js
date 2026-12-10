/**
 * Release review: bcrypt hashes only the first 72 bytes of a password, so the
 * policy refuses passwords longer than that (otherwise the tail is ignored).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { validatePassword, PASSWORD_MAX_BYTES } from "../../utils/passwordPolicy.js";

test("bcrypt really ignores bytes after 72 (why the limit exists)", () => {
  const prefix = "a1".repeat(36); // 72 bytes
  const hash = bcrypt.hashSync(prefix + "first-tail", 4);
  assert.equal(bcrypt.compareSync(prefix + "other-tail", hash), true);
});

test("72-byte passwords are accepted; 73 bytes are refused", () => {
  assert.equal(PASSWORD_MAX_BYTES, 72);
  assert.equal(validatePassword("a1".repeat(36)), null);
  assert.match(validatePassword("a1".repeat(36) + "b"), /at most 72 bytes/);
});

test("the limit counts UTF-8 bytes, not characters", () => {
  const accented = "é1a".repeat(18); // 54 characters, 72 bytes
  assert.equal(validatePassword(accented), null);
  assert.match(validatePassword(accented + "é"), /at most 72 bytes/); // 55 characters, 74 bytes
});

test("existing rules are unchanged", () => {
  assert.match(validatePassword("short1"), /at least 8/);
  assert.match(validatePassword("lettersonly"), /letter and one number/);
  assert.equal(validatePassword("Valid123"), null);
});
