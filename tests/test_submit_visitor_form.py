import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from submit_visitor_form import build_payload, parse_questions, prefill_url

# Minimal fixture shaped like FB_PUBLIC_LOAD_DATA_ question items:
# [item_id, title, description, type, [[entry_id, options]]]
FIXTURE = [
    None,
    [
        [
            [1, "戶別", None, 0, [[101, None]]],
            [2, "來訪日期", None, 9, [[102, None]]],
            [3, "訪客車牌", None, 0, [[103, None]]],
            [4, "停放車位", None, 0, [[104, None]]],
            [5, "預計抵達時間", None, 0, [[105, None]]],
            [6, "簡要備註", None, 1, [[106, None]]],
            [7, "放行確認", None, 4, [[107, [["本人確認此車輛由本戶邀請"]]]]],
            [8, "資料使用告知", None, 4, [[108, [["我已閱讀並同意上述說明"]]]]],
        ]
    ],
]

VALUES = {
    "unit": "A1-1",
    "visit_date": "2026-12-29",
    "plate": "ABC-1234",
    "parking_spot": "210",
    "arrival_time": "08:00",
    "note": "廠商施工",
}


def test_parse_questions():
    q = parse_questions(FIXTURE)
    assert q["戶別"]["entry_id"] == 101
    assert q["放行確認"]["options"] == ["本人確認此車輛由本戶邀請"]


def test_build_payload():
    payload = dict(build_payload(parse_questions(FIXTURE), VALUES))
    assert payload["entry.101"] == "A1-1"
    assert payload["entry.102_year"] == "2026"
    assert payload["entry.102_month"] == "12"
    assert payload["entry.102_day"] == "29"
    assert payload["entry.103"] == "ABC-1234"
    assert payload["entry.107"] == "本人確認此車輛由本戶邀請"
    assert payload["entry.108"] == "我已閱讀並同意上述說明"


def test_prefill_url_skips_consent():
    url = prefill_url(
        "https://docs.google.com/forms/d/e/FORMID/viewform",
        parse_questions(FIXTURE),
        VALUES,
    )
    assert "entry.101=A1-1" in url
    assert "entry.107" not in url
    assert "entry.108" not in url
