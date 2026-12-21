#!/usr/bin/env python3
"""Submit the community visitor-parking Google Form from a matched booking.

Safety defaults:
- Dry-run unless --submit is passed.
- --submit also requires --consent-confirmed, meaning the resident has ticked
  the same two declarations in the calling UI (parking-spot consent and the
  data-use notice) before this script is invoked.
- A payload hash is recorded locally so the same registration is not sent
  twice by accident (override with --force).

The form URL is read from --form-url or the GOOGLE_FORM_URL environment
variable so the form ID does not need to live in source control.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from datetime import date, datetime, timezone
from pathlib import Path

# Form question titles (as shown on the form) -> CLI argument names.
FIELD_LABELS = {
    "unit": "戶別",
    "visit_date": "來訪日期",
    "plate": "訪客車牌",
    "parking_spot": "停放車位",
    "arrival_time": "預計抵達時間",
    "note": "簡要備註",
    "release_consent": "放行確認",
    "data_consent": "資料使用告知",
}

STATE_FILE = Path(__file__).with_name(".state.json")
LOG_FILE = Path(__file__).with_name("submissions.jsonl")


def extract_form_data(html: str) -> list:
    """Pull the FB_PUBLIC_LOAD_DATA_ JSON array out of the form page."""
    match = re.search(r"FB_PUBLIC_LOAD_DATA_\s*=\s*(\[.*?\]);\s*</script>", html, re.S)
    if not match:
        # Fallback: grab from the assignment to the last bracket before </script>.
        start = html.find("FB_PUBLIC_LOAD_DATA_")
        if start == -1:
            raise ValueError("FB_PUBLIC_LOAD_DATA_ not found; form layout may have changed")
        bracket = html.find("[", start)
        end = html.rfind("]", bracket, html.find("</script>", bracket))
        raw = html[bracket : end + 1]
    else:
        raw = match.group(1)
    return json.loads(raw)


def parse_questions(data: list) -> dict[str, dict]:
    """Map question title -> {entry_id, options} from the form structure."""
    questions: dict[str, dict] = {}

    def walk(node):
        if isinstance(node, list):
            # A question item looks like:
            # [item_id, "title", "description", type, [[entry_id, options, ...]]]
            if (
                len(node) >= 5
                and isinstance(node[1], str)
                and isinstance(node[4], list)
                and node[4]
                and isinstance(node[4][0], list)
                and node[4][0]
                and isinstance(node[4][0][0], int)
            ):
                entry = node[4][0]
                options = []
                if len(entry) > 1 and isinstance(entry[1], list):
                    for opt in entry[1]:
                        if isinstance(opt, list) and opt and isinstance(opt[0], str):
                            options.append(opt[0])
                questions[node[1].strip()] = {"entry_id": entry[0], "options": options}
            for child in node:
                walk(child)

    walk(data)
    return questions


def fetch_questions(form_url: str) -> dict[str, dict]:
    req = urllib.request.Request(form_url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        html = resp.read().decode("utf-8", errors="replace")
    return parse_questions(extract_form_data(html))


def build_payload(questions: dict[str, dict], values: dict[str, str]) -> list[tuple[str, str]]:
    """Build the formResponse POST body as (name, value) pairs."""
    payload: list[tuple[str, str]] = []
    for key, label in FIELD_LABELS.items():
        if label not in questions:
            raise ValueError(f"Question not found on form: {label!r} (form may have changed)")
        entry_id = questions[label]["entry_id"]
        name = f"entry.{entry_id}"

        if key in ("release_consent", "data_consent"):
            options = questions[label]["options"]
            if not options:
                raise ValueError(f"No checkbox options found for {label!r}")
            # The resident already consented in the calling UI; transmit the
            # form's own option text verbatim.
            payload.append((name, options[0]))
        elif key == "visit_date":
            d = date.fromisoformat(values[key])
            payload.append((f"{name}_year", str(d.year)))
            payload.append((f"{name}_month", str(d.month)))
            payload.append((f"{name}_day", str(d.day)))
        else:
            value = values.get(key, "")
            if value:
                payload.append((name, value))
    return payload


def prefill_url(form_url: str, questions: dict[str, dict], values: dict[str, str]) -> str:
    """Build a prefilled viewform URL (resident reviews and submits)."""
    params: list[tuple[str, str]] = [("usp", "pp_url")]
    for key, label in FIELD_LABELS.items():
        if key in ("release_consent", "data_consent"):
            continue  # resident ticks these themselves
        if label not in questions:
            continue
        value = values.get(key, "")
        if value:
            params.append((f"entry.{questions[label]['entry_id']}", value))
    base = form_url.split("?")[0]
    return base + "?" + urllib.parse.urlencode(params)


def payload_hash(payload: list[tuple[str, str]]) -> str:
    return hashlib.sha256(urllib.parse.urlencode(payload).encode()).hexdigest()


def load_state() -> dict:
    if STATE_FILE.exists():
        return json.loads(STATE_FILE.read_text())
    return {"submitted": []}


def mask_plate(plate: str) -> str:
    return plate[:2] + "***" + plate[-1:] if len(plate) > 3 else "***"


def submit(form_url: str, payload: list[tuple[str, str]]) -> int:
    action = form_url.split("?")[0].replace("/viewform", "/formResponse")
    body = urllib.parse.urlencode(payload).encode()
    req = urllib.request.Request(
        action,
        data=body,
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": "Mozilla/5.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        resp.read()
        return resp.status


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--form-url", default=os.environ.get("GOOGLE_FORM_URL", ""))
    parser.add_argument("--inspect", action="store_true", help="Print field mapping and exit")
    parser.add_argument("--prefill", action="store_true", help="Print a prefilled URL and exit")
    parser.add_argument("--submit", action="store_true", help="Actually submit (default: dry-run)")
    parser.add_argument(
        "--consent-confirmed",
        action="store_true",
        help="Resident ticked both declarations in the calling UI",
    )
    parser.add_argument("--force", action="store_true", help="Allow duplicate submission")
    parser.add_argument("--unit")
    parser.add_argument("--visit-date", help="YYYY-MM-DD")
    parser.add_argument("--plate")
    parser.add_argument("--parking-spot")
    parser.add_argument("--arrival-time", help='e.g. "19:00" or "19:00左右"')
    parser.add_argument("--note", default="")
    args = parser.parse_args(argv)

    if not args.form_url:
        parser.error("set --form-url or GOOGLE_FORM_URL")

    questions = fetch_questions(args.form_url)

    if args.inspect:
        for key, label in FIELD_LABELS.items():
            q = questions.get(label)
            print(f"{key:16s} {label}: {q if q else 'NOT FOUND'}")
        return 0

    values = {
        "unit": args.unit or "",
        "visit_date": args.visit_date or "",
        "plate": args.plate or "",
        "parking_spot": args.parking_spot or "",
        "arrival_time": args.arrival_time or "",
        "note": args.note or "",
    }
    missing = [k for k in ("unit", "visit_date", "plate", "parking_spot", "arrival_time") if not values[k]]
    if missing:
        parser.error(f"missing required values: {', '.join(missing)}")

    if args.prefill:
        print(prefill_url(args.form_url, questions, values))
        return 0

    payload = build_payload(questions, values)
    digest = payload_hash(payload)

    if not args.submit:
        print("DRY-RUN payload (nothing sent):")
        for name, value in payload:
            shown = mask_plate(value) if value == values["plate"] else value
            print(f"  {name} = {shown}")
        print(f"payload sha256: {digest}")
        return 0

    if not args.consent_confirmed:
        print("Refusing to submit: --consent-confirmed is required.", file=sys.stderr)
        return 2

    state = load_state()
    if digest in state["submitted"] and not args.force:
        print("Already submitted this exact registration; use --force to resend.", file=sys.stderr)
        return 3

    status = submit(args.form_url, payload)
    state["submitted"].append(digest)
    STATE_FILE.write_text(json.dumps(state, indent=2))
    with LOG_FILE.open("a") as fh:
        fh.write(
            json.dumps(
                {
                    "ts": datetime.now(timezone.utc).isoformat(),
                    "unit": values["unit"],
                    "visit_date": values["visit_date"],
                    "plate_masked": mask_plate(values["plate"]),
                    "parking_spot": values["parking_spot"],
                    "http_status": status,
                    "payload_sha256": digest,
                },
                ensure_ascii=False,
            )
            + "\n"
        )
    print(f"Submitted. HTTP {status}. Note: Google returns 200 even for some "
          "rejected payloads, so verify the first real submission with the "
          "management office.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
