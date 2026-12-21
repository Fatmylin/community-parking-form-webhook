// Core logic for submitting the community visitor-parking Google Form.
// Runtime-agnostic: works in Cloudflare Workers / Pages Functions and Node 18+
// (anything with global fetch). No dependencies.
//
// Safety contract for callers:
// - Only call submitVisitorForm after the resident has ticked the same two
//   declarations in your UI (parking-spot consent + data-use notice), and
//   pass consentConfirmed: true. This module refuses to submit without it.
// - Dedupe per match in your own store (e.g. D1 unique match_id) before
//   calling; see functions/api/visitor-registration.js for an example.
// - The form URL is hardcoded below on purpose: field labels and consent
//   text are specific to this one form, so the coupling is explicit.
//   Callers can still override it (formUrl option / GOOGLE_FORM_URL env).

export const GOOGLE_FORM_URL =
  "https://docs.google.com/forms/d/e/1FAIpQLSd1MMKktgRWY9UzIu9lekpGI835fOzfJbB0aTMm6WPHs9Hvng/viewform";

export const FIELD_LABELS = {
  unit: "戶別",
  visitDate: "來訪日期",
  plate: "訪客車牌",
  parkingSpot: "停放車位",
  arrivalTime: "預計抵達時間",
  note: "簡要備註",
  releaseConsent: "放行確認",
  dataConsent: "資料使用告知",
};

const CONSENT_KEYS = ["releaseConsent", "dataConsent"];
const REQUIRED_KEYS = ["unit", "visitDate", "plate", "parkingSpot", "arrivalTime"];

/** Pull the FB_PUBLIC_LOAD_DATA_ JSON array out of the form page HTML. */
export function extractFormData(html) {
  const marker = html.indexOf("FB_PUBLIC_LOAD_DATA_");
  if (marker === -1) {
    throw new Error("FB_PUBLIC_LOAD_DATA_ not found; form layout may have changed");
  }
  const start = html.indexOf("[", marker);
  const scriptEnd = html.indexOf("</script>", start);
  const end = html.lastIndexOf("]", scriptEnd === -1 ? html.length : scriptEnd);
  return JSON.parse(html.slice(start, end + 1));
}

/**
 * Map question title -> { entryId, options } from the form structure.
 * A question item looks like:
 * [itemId, "title", "description", type, [[entryId, options, ...]]]
 */
export function parseQuestions(data) {
  const questions = {};
  const walk = (node) => {
    if (!Array.isArray(node)) return;
    if (
      node.length >= 5 &&
      typeof node[1] === "string" &&
      Array.isArray(node[4]) &&
      Array.isArray(node[4][0]) &&
      typeof node[4][0][0] === "number"
    ) {
      const entry = node[4][0];
      const options = [];
      if (Array.isArray(entry[1])) {
        for (const opt of entry[1]) {
          if (Array.isArray(opt) && typeof opt[0] === "string") options.push(opt[0]);
        }
      }
      questions[node[1].trim()] = { entryId: entry[0], options };
    }
    for (const child of node) walk(child);
  };
  walk(data);
  return questions;
}

export async function fetchQuestions(formUrl = GOOGLE_FORM_URL, fetchImpl = fetch) {
  const resp = await fetchImpl(formUrl, {
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  if (!resp.ok) throw new Error(`Fetching form failed: HTTP ${resp.status}`);
  return parseQuestions(extractFormData(await resp.text()));
}

function requireQuestions(questions) {
  for (const label of Object.values(FIELD_LABELS)) {
    if (!questions[label]) {
      throw new Error(`Question not found on form: ${label} (form may have changed)`);
    }
  }
}

function requireValues(values) {
  const missing = REQUIRED_KEYS.filter((k) => !values[k]);
  if (missing.length) throw new Error(`Missing required values: ${missing.join(", ")}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.visitDate)) {
    throw new Error("visitDate must be YYYY-MM-DD");
  }
}

/** Build the formResponse POST body. */
export function buildPayload(questions, values) {
  requireQuestions(questions);
  requireValues(values);
  const payload = new URLSearchParams();
  for (const [key, label] of Object.entries(FIELD_LABELS)) {
    const name = `entry.${questions[label].entryId}`;
    if (CONSENT_KEYS.includes(key)) {
      const [option] = questions[label].options;
      if (!option) throw new Error(`No checkbox options found for ${label}`);
      // Resident already consented in the calling UI; transmit the form's
      // own option text verbatim.
      payload.append(name, option);
    } else if (key === "visitDate") {
      const [year, month, day] = values.visitDate.split("-").map(Number);
      payload.append(`${name}_year`, String(year));
      payload.append(`${name}_month`, String(month));
      payload.append(`${name}_day`, String(day));
    } else if (values[key]) {
      payload.append(name, values[key]);
    }
  }
  return payload;
}

/** Prefilled viewform URL; resident reviews, ticks consent, and submits. */
export function prefillUrl(formUrl, questions, values) {
  requireValues(values);
  const params = new URLSearchParams({ usp: "pp_url" });
  for (const [key, label] of Object.entries(FIELD_LABELS)) {
    if (CONSENT_KEYS.includes(key)) continue;
    if (questions[label] && values[key]) {
      params.append(`entry.${questions[label].entryId}`, values[key]);
    }
  }
  return `${formUrl.split("?")[0]}?${params}`;
}

/**
 * Submit one visitor registration.
 * Returns { status } — note Google returns HTTP 200 even for some rejected
 * payloads, so verify the first real submission with the management office.
 */
export async function submitVisitorForm({
  formUrl = GOOGLE_FORM_URL,
  values,
  consentConfirmed,
  questions,
  fetchImpl = fetch,
}) {
  if (!consentConfirmed) {
    throw new Error("Refusing to submit: consentConfirmed is required");
  }
  const qs = questions ?? (await fetchQuestions(formUrl, fetchImpl));
  const payload = buildPayload(qs, values);
  const action = formUrl.split("?")[0].replace("/viewform", "/formResponse");
  const resp = await fetchImpl(action, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "Mozilla/5.0",
    },
    body: payload.toString(),
  });
  await resp.text().catch(() => "");
  return { status: resp.status };
}

export function maskPlate(plate) {
  return plate.length > 3 ? `${plate.slice(0, 2)}***${plate.slice(-1)}` : "***";
}
