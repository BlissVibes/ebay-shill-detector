#!/usr/bin/env python3
"""
Daily eBay Watchlist Scanner for Simplified Chinese Exclusive Pokemon TCG Products.
Uses ~40 eBay Browse API calls/day (<1% of the 5,000/day limit), auto-flags
0-feedback and low-reputation sellers directly to Firebase Firestore, and exports
watchlists/seller_audit_queue.json for deep feedback-page inspection.
"""
import base64
import datetime
import json
import os
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WATCHLIST_PATH = ROOT / "watchlists" / "chinese_exclusives.json"
QUEUE_OUT = ROOT / "watchlists" / "seller_audit_queue.json"

FB_API_KEY = "AIzaSyD4O-ArXWP7N7qg6eEG00zOnsLQl2hiqpU"
FB_PROJECT = "ebayshilldetector"
FB_BASE = f"https://firestore.googleapis.com/v1/projects/{FB_PROJECT}/databases/(default)/documents"


def load_env():
    env_path = ROOT / ".env"
    if env_path.exists():
        for line in env_path.read_text().splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def get_ebay_token():
    cid = os.environ.get("EBAY_CLIENT_ID") or os.environ.get("EBAY_APP_ID")
    csec = os.environ.get("EBAY_CLIENT_SECRET") or os.environ.get("EBAY_CERT_ID")
    if not cid or not csec:
        raise RuntimeError("Missing EBAY_CLIENT_ID / EBAY_CLIENT_SECRET in environment or .env")
    auth = base64.b64encode(f"{cid}:{csec}".encode()).decode()
    req = urllib.request.Request(
        "https://api.ebay.com/identity/v1/oauth2/token",
        data=b"grant_type=client_credentials&scope=https%3A%2F%2Fapi.ebay.com%2Foauth%2Fapi_scope",
        headers={"Authorization": f"Basic {auth}", "Content-Type": "application/x-www-form-urlencoded"},
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode())["access_token"]


def fb_anon_auth():
    req = urllib.request.Request(
        f"https://identitytoolkit.googleapis.com/v1/accounts:signUp?key={FB_API_KEY}",
        data=json.dumps({"returnSecureToken": True}).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode())


def fb_upload_flag(auth, seller, status, reasons):
    sid = urllib.parse.quote(re.sub(r"[^a-z0-9._-]", "_", seller.lower()), safe="")
    now_iso = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    body = {
        "fields": {
            "seller": {"stringValue": seller},
            "status": {"stringValue": status},
            "reasons": {"arrayValue": {"values": [{"stringValue": r} for r in reasons[:10]]}},
            "checkedAt": {"stringValue": now_iso},
        }
    }
    hdrs = {"Content-Type": "application/json", "Authorization": f"Bearer {auth['idToken']}"}
    req = urllib.request.Request(f"{FB_BASE}/sellers/{sid}", data=json.dumps(body).encode(), headers=hdrs, method="PATCH")
    with urllib.request.urlopen(req, timeout=15) as r:
        return r.status == 200


def search_ebay(token, query, limit=25):
    q = urllib.parse.quote(query)
    url = f"https://api.ebay.com/buy/browse/v1/item_summary/search?q={q}&limit={limit}"
    req = urllib.request.Request(
        url,
        headers={"Authorization": f"Bearer {token}", "X-EBAY-C-MARKETPLACE-ID": "EBAY_US"},
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode()).get("itemSummaries", [])


def main():
    load_env()
    watchlist = json.loads(WATCHLIST_PATH.read_text(encoding="utf-8"))
    token = get_ebay_token()
    auth = fb_anon_auth()

    sellers_seen = {}
    flagged_uploaded = 0

    for idx, entry in enumerate(watchlist, 1):
        try:
            items = search_ebay(token, entry["query"], limit=25)
        except Exception as e:
            print(f"[{idx}/{len(watchlist)}] eBay err for {entry['name']}: {e}")
            if "429" in str(e):
                print("Hit eBay 429 rate limit — stopping early.")
                break
            continue

        for it in items:
            s = it.get("seller") or {}
            uname = (s.get("username") or "").strip()
            if not uname:
                continue
            score = int(s.get("feedbackScore") or 0)
            try:
                pct = float(s.get("feedbackPercentage") or 0)
            except Exception:
                pct = 0.0

            key = uname.lower()
            if key not in sellers_seen:
                sellers_seen[key] = {
                    "seller": uname,
                    "feedbackScore": score,
                    "feedbackPercentage": pct,
                    "products": [],
                    "feedbackUrl": f"https://www.ebay.com/fdbk/feedback_profile/{urllib.parse.quote(uname)}?filter=feedback_page%3ARECEIVED_AS_SELLER",
                }
            if entry["name"] not in sellers_seen[key]["products"]:
                sellers_seen[key]["products"].append(entry["name"])

            reasons = []
            if score == 0:
                reasons.append(f"Zero-feedback (0) seller listing {entry['name']}")
            elif score < 15 and pct < 97.0:
                reasons.append(f"Low-rep seller ({score} feedback, {pct}%) listing {entry['name']}")

            if reasons and not sellers_seen[key].get("uploaded"):
                try:
                    fb_upload_flag(auth, uname, "flagged" if score == 0 else "suspicious", reasons)
                    sellers_seen[key]["uploaded"] = True
                    flagged_uploaded += 1
                except Exception as e:
                    print(f"FB upload err ({uname}): {e}")

        time.sleep(0.2)

    queue = sorted(sellers_seen.values(), key=lambda x: (x["feedbackScore"], -len(x["products"])))
    QUEUE_OUT.write_text(json.dumps({
        "updated_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "watchlist_count": len(watchlist),
        "unique_sellers": len(queue),
        "auto_flagged_to_firebase": flagged_uploaded,
        "sellers": queue,
    }, indent=2), encoding="utf-8")
    print(f"DONE: scanned {len(watchlist)} Chinese exclusives -> {len(queue)} unique sellers, {flagged_uploaded} auto-flagged to Firebase.")


if __name__ == "__main__":
    main()
