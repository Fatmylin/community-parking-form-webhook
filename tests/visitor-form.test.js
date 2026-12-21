import assert from "node:assert/strict";
import test from "node:test";

import {
  buildPayload,
  parseQuestions,
  prefillUrl,
  submitVisitorForm,
} from "../src/visitor-form.js";

// Minimal fixture shaped like FB_PUBLIC_LOAD_DATA_ question items:
// [itemId, title, description, type, [[entryId, options]]]
const FIXTURE = [
  null,
  [
    [
      [1, "戶別", null, 0, [[101, null]]],
      [2, "來訪日期", null, 9, [[102, null]]],
      [3, "訪客車牌", null, 0, [[103, null]]],
      [4, "停放車位", null, 0, [[104, null]]],
      [5, "預計抵達時間", null, 0, [[105, null]]],
      [6, "簡要備註", null, 1, [[106, null]]],
      [7, "放行確認", null, 4, [[107, [["本人確認此車輛由本戶邀請"]]]]],
      [8, "資料使用告知", null, 4, [[108, [["我已閱讀並同意上述說明"]]]]],
    ],
  ],
];

const VALUES = {
  unit: "A1-1",
  visitDate: "2026-12-29",
  plate: "ABC-1234",
  parkingSpot: "210",
  arrivalTime: "08:00",
  note: "廠商施工",
};

test("parseQuestions maps titles to entry ids and options", () => {
  const q = parseQuestions(FIXTURE);
  assert.equal(q["戶別"].entryId, 101);
  assert.deepEqual(q["放行確認"].options, ["本人確認此車輛由本戶邀請"]);
});

test("buildPayload splits the date and transmits consent options", () => {
  const payload = buildPayload(parseQuestions(FIXTURE), VALUES);
  assert.equal(payload.get("entry.101"), "A1-1");
  assert.equal(payload.get("entry.102_year"), "2026");
  assert.equal(payload.get("entry.102_month"), "12");
  assert.equal(payload.get("entry.102_day"), "29");
  assert.equal(payload.get("entry.103"), "ABC-1234");
  assert.equal(payload.get("entry.107"), "本人確認此車輛由本戶邀請");
  assert.equal(payload.get("entry.108"), "我已閱讀並同意上述說明");
});

test("prefillUrl skips consent fields", () => {
  const url = prefillUrl(
    "https://docs.google.com/forms/d/e/FORMID/viewform",
    parseQuestions(FIXTURE),
    VALUES,
  );
  assert.ok(url.includes("entry.101=A1-1"));
  assert.ok(!url.includes("entry.107"));
  assert.ok(!url.includes("entry.108"));
});

test("submitVisitorForm refuses without consent", async () => {
  await assert.rejects(
    submitVisitorForm({
      formUrl: "https://docs.google.com/forms/d/e/FORMID/viewform",
      values: VALUES,
      consentConfirmed: false,
      questions: parseQuestions(FIXTURE),
      fetchImpl: async () => {
        throw new Error("should not be called");
      },
    }),
    /consentConfirmed/,
  );
});

test("submitVisitorForm posts to formResponse", async () => {
  let seenUrl;
  let seenBody;
  const { status } = await submitVisitorForm({
    formUrl: "https://docs.google.com/forms/d/e/FORMID/viewform",
    values: VALUES,
    consentConfirmed: true,
    questions: parseQuestions(FIXTURE),
    fetchImpl: async (url, init) => {
      seenUrl = url;
      seenBody = new URLSearchParams(init.body);
      return { status: 200, text: async () => "" };
    },
  });
  assert.equal(status, 200);
  assert.equal(seenUrl, "https://docs.google.com/forms/d/e/FORMID/formResponse");
  assert.equal(seenBody.get("entry.104"), "210");
});
