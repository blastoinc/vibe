import assert from "node:assert/strict";
import test from "node:test";
import { redactContext } from "./context-redaction.mjs";

test("Core credential patterns and labeled secrets are masked in both scopes", () => {
  const samples = [
    // Shared examples from Core's trust and context_redaction tests.
    "AKIA1234567890123456", "sk_live_example123", "eyJxyz.abc.signature", "Bearer very-private",
    "-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----",
    "private_key: -----BEGIN RSA PRIVATE KEY-----\nfixture\n-----END RSA PRIVATE KEY-----",
    "ASIA1234567890123456", "Basic YWJjOmRlZg==", "Authorization: Bearer example123", "bt_" + "f".repeat(64),
    "sk-example123", "rk_live_example123", "rk_test_example123", "ghp_example", "gho_example", "ghu_example",
    "ghs_example", "ghr_example", "github_pat_example", "xoxb-example", "xoxp-example", "AIzaExample",
    'password: "example value"', "passwd='example value'", "token: example", 'api_key="example"',
    'secret_access_key: "example"', "refresh-token=example", "API key: example",
    "123-45-6789", "bank account # 123456789", "routing number: 012345678", "account_no=0123-4567",
    "bank: 123456789", "routing no. 123456789", "routing_number=123456789", "ABA - 123456789", "bank_acct_no: 0123",
    "OTP: 345678", "verification code 654321", "login code 654321",
    "OTP 123456", "OTP: 12AB-34", "Authentication code is 987654", "one-time code is 123 456",
    "verification code: 012345", "2FA code: 1234", "MFA: A1B2C3", "one time PIN - 1234",
    "postgres://user:pass@db.example/test", "redis://:example@cache.example", "mysql://test:pass%40word@localhost:123",
  ];
  for (const company of [false, true]) {
    for (const sample of samples) {
      assert.equal(redactContext("Keep " + sample + " here", company), "Keep [REDACTED] here");
    }
    assert.equal(redactContext("Start -----BEGIN OPENSSH PRIVATE KEY-----\nfixture", company), "Start [REDACTED]");
  }
});

test("card masking requires 13 through 19 digits and a valid Luhn checksum", () => {
  for (const card of ["4222222222222", "378282246310005", "4111 1111 1111 1111", "4111-1111-1111-1111", "4242-4242-4242-4242", "4000000000000000006"]) {
    assert.equal(redactContext("Pay " + card + " today"), "Pay [REDACTED] today");
  }
  for (const value of ["4111111111111112", "0".repeat(12), "0".repeat(20), "4242-4242-4242-4243",
    "4111 1111 1111 1112", "a4111111111111111deadbeef", "11111111-1111-4111-8111-111111111111",
    "a0170040-c879-4f6f-8703-565282321707"]) {
    assert.equal(redactContext(value, true), value);
  }
});

test("company screening additionally covers email addresses and phone numbers", () => {
  for (const contact of ["member+example@example.test", "+1 (202) 555-0137", "2025550137", "202.555.0137",
    "+44 20 7946 0123", "+49 (0) 177 1234567"]) {
    assert.equal(redactContext(contact), contact);
    assert.equal(redactContext(contact, true), "[REDACTED]");
  }
  for (const safe of ["Use password managers. On 2026-12-25 test postgres://user@host with 123456 items.",
    "OTP required for access", "2026-12-22T00:00:00.000Z", "Rotate the API key weekly", "postgres://db.example/test"]) {
    assert.equal(redactContext(safe, true), safe);
  }
  const mixed = "Contact team@example.org, OTP 012345 or Bearer example.";
  assert.equal(redactContext(mixed, true), "Contact [REDACTED], [REDACTED] or [REDACTED]");
});
