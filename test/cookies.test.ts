import assert from "node:assert/strict";
import { createCipheriv, createHash, pbkdf2Sync } from "node:crypto";
import test from "node:test";
import { decryptCookie } from "../src/cookies.ts";

/**
 * The format, written the way Chromium writes it: AES-128-CBC under a `v10`
 * prefix, keyed by a Keychain password and a fixed salt, optionally carrying a
 * SHA-256 of the cookie's host in front of the value.
 */
function encrypt(value: Buffer, password: string, hostKey: string, digest = true): Buffer {
  const key = pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
  const payload = digest
    ? Buffer.concat([createHash("sha256").update(hostKey).digest(), value])
    : value;
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, " "));
  return Buffer.concat([Buffer.from("v10", "latin1"), cipher.update(payload), cipher.final()]);
}

const PASSWORD = "a-keychain-password";

test("a host-bound cookie decrypts to its value", () => {
  const blob = encrypt(Buffer.from("d3e1f7fd-e172-4e16-92cc"), PASSWORD, ".zeit.de");
  assert.equal(decryptCookie(blob, PASSWORD, ".zeit.de"), "d3e1f7fd-e172-4e16-92cc");
});

test("an older cookie with no host digest still decrypts", () => {
  const blob = encrypt(Buffer.from("plain-old-value"), PASSWORD, ".example.com", false);
  assert.equal(decryptCookie(blob, PASSWORD, ".example.com"), "plain-old-value");
});

test("the digest is only stripped when it matches the host it came from", () => {
  // A value that happens to start with a 32-byte prefix is still a value; the
  // digest is checked, not assumed.
  const value = Buffer.from("x".repeat(40));
  const blob = encrypt(value, PASSWORD, ".example.com", false);
  assert.equal(decryptCookie(blob, PASSWORD, ".example.com"), "x".repeat(40));
});

test("a wrong key yields nothing rather than mojibake", () => {
  const blob = encrypt(Buffer.from("secret"), PASSWORD, ".example.com");
  assert.equal(decryptCookie(blob, "a-different-password", ".example.com"), null);
});

test("a value that is not printable ASCII is refused", () => {
  // A Cookie header may only carry printable ASCII, and one bad cookie would
  // break the entire request.
  const blob = encrypt(Buffer.from([0x00, 0x01, 0x02, 0xff]), PASSWORD, ".example.com", false);
  assert.equal(decryptCookie(blob, PASSWORD, ".example.com"), null);
});

test("a value with no v10 prefix is not ours to read", () => {
  assert.equal(decryptCookie(Buffer.from("not-encrypted"), PASSWORD, ".example.com"), null);
});
