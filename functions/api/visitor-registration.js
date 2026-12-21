// Example Cloudflare Pages Function: POST /api/visitor-registration
//
// Integration checklist for the host web app:
// 1. The form URL is hardcoded in src/visitor-form.js (field labels and
//    consent text are specific to that form). Override with the
//    GOOGLE_FORM_URL environment variable only if the form ever moves.
// 2. Verify the resident's session (e.g. LINE login) and that the match
//    belongs to them — replace getResidentMatch() with your own lookup.
// 3. Dedupe: create the table below in D1 so one match registers once.
//      CREATE TABLE visitor_registrations (
//        match_id TEXT PRIMARY KEY,
//        created_at TEXT NOT NULL,
//        http_status INTEGER
//      );
// 4. The frontend must show the two consent declarations and only send
//    consentConfirmed: true after the resident ticks both.

import {
  GOOGLE_FORM_URL,
  maskPlate,
  submitVisitorForm,
} from "../../src/visitor-form.js";

async function getResidentMatch(request, env, matchId) {
  // TODO(host app): verify session + match ownership, return match or null.
  // Expected shape: { unit, visitDate, plate, parkingSpot, arrivalTime, note }
  throw new Error("getResidentMatch is not implemented");
}

export async function onRequestPost({ request, env }) {
  const { matchId, consentConfirmed } = await request.json().catch(() => ({}));
  if (!matchId) return Response.json({ error: "matchId required" }, { status: 400 });
  if (!consentConfirmed) {
    return Response.json({ error: "consent not confirmed" }, { status: 400 });
  }

  const match = await getResidentMatch(request, env, matchId);
  if (!match) return Response.json({ error: "match not found" }, { status: 404 });

  // Claim the match first so concurrent retries cannot double-submit.
  const claim = await env.DB.prepare(
    "INSERT OR IGNORE INTO visitor_registrations (match_id, created_at) VALUES (?, ?)",
  )
    .bind(matchId, new Date().toISOString())
    .run();
  if (claim.meta.changes === 0) {
    return Response.json({ ok: true, duplicate: true });
  }

  try {
    const { status } = await submitVisitorForm({
      formUrl: env.GOOGLE_FORM_URL || GOOGLE_FORM_URL,
      values: match,
      consentConfirmed: true,
    });
    await env.DB.prepare(
      "UPDATE visitor_registrations SET http_status = ? WHERE match_id = ?",
    )
      .bind(status, matchId)
      .run();
    console.log(
      JSON.stringify({
        event: "visitor_registration",
        matchId,
        unit: match.unit,
        visitDate: match.visitDate,
        plate: maskPlate(match.plate),
        parkingSpot: match.parkingSpot,
        httpStatus: status,
      }),
    );
    return Response.json({ ok: true, status });
  } catch (err) {
    // Release the claim so the resident can retry (or use the prefill link).
    await env.DB.prepare("DELETE FROM visitor_registrations WHERE match_id = ?")
      .bind(matchId)
      .run();
    console.error("visitor registration failed", err);
    return Response.json({ error: "submission failed" }, { status: 502 });
  }
}
