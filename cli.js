#!/usr/bin/env node
// CLI for inspecting the form, dry-running, generating a prefill URL, and
// submitting one registration. Dry-run is the default.
//
//   GOOGLE_FORM_URL=... node cli.js --inspect
//   GOOGLE_FORM_URL=... node cli.js --unit A1-1 --visit-date 2026-12-29 \
//     --plate ABC-1234 --parking-spot 210 --arrival-time 08:00
//   ... add --prefill for a prefilled URL
//   ... add --submit --consent-confirmed to actually submit

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  FIELD_LABELS,
  buildPayload,
  fetchQuestions,
  maskPlate,
  prefillUrl,
  submitVisitorForm,
} from "./src/visitor-form.js";

const here = dirname(fileURLToPath(import.meta.url));
const STATE_FILE = join(here, ".state.json");
const LOG_FILE = join(here, "submissions.jsonl");

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    if (["inspect", "prefill", "submit", "consent-confirmed", "force"].includes(key)) {
      args[key] = true;
    } else {
      args[key] = argv[++i];
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const formUrl = args["form-url"] || process.env.GOOGLE_FORM_URL;
if (!formUrl) {
  console.error("Set --form-url or GOOGLE_FORM_URL");
  process.exit(2);
}

const questions = await fetchQuestions(formUrl);

if (args.inspect) {
  for (const [key, label] of Object.entries(FIELD_LABELS)) {
    console.log(key.padEnd(16), label, questions[label] ?? "NOT FOUND");
  }
  process.exit(0);
}

const values = {
  unit: args.unit || "",
  visitDate: args["visit-date"] || "",
  plate: args.plate || "",
  parkingSpot: args["parking-spot"] || "",
  arrivalTime: args["arrival-time"] || "",
  note: args.note || "",
};

if (args.prefill) {
  console.log(prefillUrl(formUrl, questions, values));
  process.exit(0);
}

const payload = buildPayload(questions, values);
const digest = createHash("sha256").update(payload.toString()).digest("hex");

if (!args.submit) {
  console.log("DRY-RUN payload (nothing sent):");
  for (const [name, value] of payload) {
    console.log(`  ${name} = ${value === values.plate ? maskPlate(value) : value}`);
  }
  console.log(`payload sha256: ${digest}`);
  process.exit(0);
}

if (!args["consent-confirmed"]) {
  console.error("Refusing to submit: --consent-confirmed is required.");
  process.exit(2);
}

const state = existsSync(STATE_FILE)
  ? JSON.parse(readFileSync(STATE_FILE, "utf8"))
  : { submitted: [] };
if (state.submitted.includes(digest) && !args.force) {
  console.error("Already submitted this exact registration; use --force to resend.");
  process.exit(3);
}

const { status } = await submitVisitorForm({
  formUrl,
  values,
  consentConfirmed: true,
  questions,
});
state.submitted.push(digest);
writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
appendFileSync(
  LOG_FILE,
  JSON.stringify({
    ts: new Date().toISOString(),
    unit: values.unit,
    visitDate: values.visitDate,
    plateMasked: maskPlate(values.plate),
    parkingSpot: values.parkingSpot,
    httpStatus: status,
    payloadSha256: digest,
  }) + "\n",
);
console.log(
  `Submitted. HTTP ${status}. Note: Google returns 200 even for some rejected ` +
    "payloads, so verify the first real submission with the management office.",
);
