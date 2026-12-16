const test = require("node:test");
const assert = require("node:assert/strict");

// Sensitive information held back from AI requests (src/model/aiRedact.js, docs/ai.md
// "Sensitive information").

const load = () => import("../../src/model/aiRedact.js");

test("passwords, keys, ID and card numbers become markers, labels stay, and the answer gets them back", async () => {
  const { createRedaction, redactSensitive, restoreHidden, describeHidden } = await load();
  const state = createRedaction();
  const note = [
    "서버 비밀번호: hunter2!x",
    "password=s3cret-Pass",
    "OpenAI key sk-proj-abcdefghijklmnopqrstuvwx1234",
    "주민번호 900101-1234567",
    "card 4111 1111 1111 1111",
    "계좌번호 110-123-456789",
    "Mina's phone 010-1234-5678, mina@example.com, meeting 20261030",
  ].join("\n");
  const sent = redactSensitive(note, state);
  for (const secret of ["hunter2!x", "s3cret-Pass", "sk-proj-", "900101-1234567", "4111 1111", "110-123-456789"]) {
    assert.equal(sent.includes(secret), false, secret);
  }
  assert.match(sent, /서버 비밀번호: \[\[hidden-\d\]\]/);
  // Not sensitive by this rule: phone, e-mail, dates.
  assert.match(sent, /010-1234-5678, mina@example\.com, meeting 20261030/);
  assert.equal(restoreHidden(sent, state), note);
  assert.equal(describeHidden(state), "1 API key or token, 2 passwords, 1 resident registration number, 1 card number and 1 bank account number");
});

test("the same value keeps one marker across texts, numbers that fail the card check stay, and markers the model made up stay", async () => {
  const { createRedaction, redactSensitive, restoreHidden, describeHidden } = await load();
  const state = createRedaction();
  const first = redactSensitive("pw: abc123", state);
  const second = redactSensitive("again pw: abc123", state);
  assert.equal(first, "pw: [[hidden-1]]");
  assert.equal(second, "again pw: [[hidden-1]]");
  assert.equal(redactSensitive("order 4111 1111 1111 1112", state), "order 4111 1111 1111 1112");
  assert.equal(restoreHidden("kept [[hidden-1]] and [[hidden-9]]", state), "kept abc123 and [[hidden-9]]");
  assert.equal(describeHidden(createRedaction()), "");
});
