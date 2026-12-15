#!/usr/bin/env python3
"""Build the encrypted entity files for the portal from the campaign ledger.

    python tools/build.py LEDGER [--out data] [--date YYYY-MM-DD] [--keep-stale]
    python tools/build.py --new-id [N]
    python tools/build.py --check-code "RPK1...."

LEDGER can be any of:
  * an .xlsx file (Google Sheets: File > Download > Microsoft Excel)
  * a .json file of raw tab values: {"Entities": [[...], ...], "Assets": [...], ...}
  * a text export with "## Sheet name: <tab>" headings followed by CSV rows

Each entity needs a Portal ID and a Registration code on the Entities tab. Entities
without both are skipped. Only encrypted files are written; nothing readable is
printed, so the output is safe for public build logs.
"""
import argparse
import base64
import csv
import datetime as dt
import hashlib
import io
import json
import os
import re
import secrets
import sys

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

DATA_INFO = b"rpgportal-data-v1|"
CODE_PREFIX = "RPK1."
PAD_TO = 4096
ID_RE = re.compile(r"^[A-Za-z0-9_-]{16,64}$")

EXPOSURE_BANDS = {0: "Quiet", 1: "Noticed", 2: "Watched", 3: "Under investigation", 4: "Hunted"}
LOYALTY_MOODS = {0: "Disloyal", 1: "Wavering", 2: "Steady", 3: "Loyal", 4: "Devoted"}


# ---------------------------------------------------------------- encoding helpers
def b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def unb64u(s: str) -> bytes:
    if not isinstance(s, str) or not re.fullmatch(r"[A-Za-z0-9_-]*", s):
        raise ValueError("bad base64url")
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def fingerprint(pub: bytes) -> str:
    h = hashlib.sha256(pub).hexdigest()[:12].upper()
    return "-".join(h[i:i + 4] for i in range(0, 12, 4))


def parse_code(code: str) -> dict:
    """Validate a registration code and return its key record plus label and fingerprint."""
    code = re.sub(r"\s+", "", str(code or ""))
    if not code.startswith(CODE_PREFIX):
        raise ValueError("not a portal registration code")
    payload = json.loads(unb64u(code[len(CODE_PREFIX):]).decode("utf-8"))
    kdf = payload.get("kdf") or {}
    if kdf.get("alg") != "argon2id" or not (19456 <= int(kdf.get("m", 0)) <= 262144) \
            or not (1 <= int(kdf.get("t", 0)) <= 10) or int(kdf.get("p", 0)) != 1:
        raise ValueError("unsupported key settings")
    salt, iv, wrapped, pub = (unb64u(payload[k]) for k in ("salt", "iv", "wrapped", "pub"))
    if len(salt) != 16 or len(iv) != 12 or not (100 <= len(wrapped) <= 300) or len(pub) != 65:
        raise ValueError("malformed key")
    ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), pub)  # raises if not a valid P-256 point
    key = {"v": 1, "kdf": {"alg": "argon2id", "m": int(kdf["m"]), "t": int(kdf["t"]), "p": 1},
           "salt": payload["salt"], "iv": payload["iv"], "wrapped": payload["wrapped"], "pub": payload["pub"]}
    return {"key": key, "label": str(payload.get("label", ""))[:80], "fingerprint": fingerprint(pub), "pub": pub}


def seal(pub: bytes, file_id: str, obj: dict) -> dict:
    """Encrypt obj so only the holder of the private key for pub can read it."""
    recipient = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), pub)
    eph = ec.generate_private_key(ec.SECP256R1())
    shared = eph.exchange(ec.ECDH(), recipient)
    info = DATA_INFO + file_id.encode()
    salt = secrets.token_bytes(32)
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=salt, info=info).derive(shared)
    plain = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    plain += b" " * (-len(plain) % PAD_TO)  # hide the exact size; JSON ignores trailing spaces
    iv = secrets.token_bytes(12)
    ct = AESGCM(key).encrypt(iv, plain, info)
    eph_pub = eph.public_key().public_bytes(encoding=Encoding.X962, format=PublicFormat.UncompressedPoint)
    return {"eph": b64u(eph_pub), "salt": b64u(salt), "iv": b64u(iv), "ct": b64u(ct)}


# ---------------------------------------------------------------- reading the ledger
# The ledger now says "session" where it used to say "turn". Exact header and label
# strings are mapped back to the names this script looks for, so old and new ledgers
# both work. Only cells that match a label exactly are renamed; data is untouched.
SESSION_LABELS = {
    "Current session": "Current turn",
    "Years passed before this session": "Years passed before this turn",
    "In-game years this session": "In-game years this turn",
    "Session built": "Turn built",
    "From session": "From turn",
    "To session": "To turn",
    "This session": "This turn",
    "Income this session": "Income this turn",
    "Costs this session": "Costs this turn",
    "Loan payments this session": "Loan payments this turn",
    "Net this session": "Net this turn",
    "Payment this session": "Payment this turn",
    "Funds after session": "Funds after turn",
}


def normalise_tabs(tabs: dict) -> dict:
    if "Turn" not in tabs and "Session" in tabs:
        tabs["Turn"] = tabs.pop("Session")
    for title, rows in tabs.items():
        for r, row in enumerate(rows):
            for c, v in enumerate(row):
                if isinstance(v, str):
                    k = v.strip()
                    if k in SESSION_LABELS:
                        row[c] = SESSION_LABELS[k]
                    elif title == "History" and r == 0 and k == "Session":
                        row[c] = "Turn"
    return tabs


def load_tabs(path: str) -> dict:
    return normalise_tabs(_load_tabs(path))


def _load_tabs(path: str) -> dict:
    low = path.lower()
    if low.endswith(".xlsx"):
        import openpyxl
        wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
        return {ws.title: [list(r) for r in ws.iter_rows(values_only=True)] for ws in wb.worksheets}
    with open(path, encoding="utf-8-sig") as f:
        raw = f.read()
    if low.endswith(".json"):
        data = json.loads(raw)
        return data.get("sheets", data)
    tabs, name, lines = {}, None, []
    for line in raw.splitlines():
        m = re.match(r"^## Sheet name:\s*(.+?)\s*$", line)
        if m:
            if name is not None:
                tabs[name] = list(csv.reader(io.StringIO("\n".join(lines))))
            name, lines = m.group(1), []
        elif name is not None:
            lines.append(line)
    if name is not None:
        tabs[name] = list(csv.reader(io.StringIO("\n".join(lines))))
    return tabs


def clean(v):
    if v is None:
        return ""
    return v.strip() if isinstance(v, str) else v


def num(v):
    """Parse a sheet value as a number: 1,234 · -40% · +20% · −7 · 0.60 · TRUE. Blank gives None."""
    v = clean(v)
    if v == "" or v is None:
        return None
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).replace(",", "").replace("−", "-").replace("×", "").replace(" ", "")
    pct = s.endswith("%")
    if pct:
        s = s[:-1]
    try:
        x = float(s)
    except ValueError:
        return None
    return x / 100 if pct else x


def truthy(v) -> bool:
    v = clean(v)
    return v is True or (isinstance(v, str) and v.upper() == "TRUE") or (isinstance(v, (int, float)) and v == 1)


def intish(v):
    x = num(v)
    return None if x is None else (int(x) if abs(x - round(x)) < 1e-9 else x)


def table(rows, required):
    """Find the header row holding every label in `required`; return a list of dicts for the rows below."""
    for i, row in enumerate(rows or []):
        labels = [str(clean(c)) for c in row]
        if all(r in labels for r in required):
            out = []
            for r in rows[i + 1:]:
                rec = {labels[j]: clean(r[j]) if j < len(r) else "" for j in range(len(labels)) if labels[j]}
                if any(v not in ("", None) for v in rec.values()):
                    out.append(rec)
            return out
    return []


def label_value(rows, label):
    for row in rows or []:
        if row and str(clean(row[0])) == label and len(row) > 1:
            return clean(row[1])
    return None


# ---------------------------------------------------------------- what each player sees
def modifier_applies(m, asset, entity):
    def ok(field, value):
        f = str(m.get(field) or "")
        return f == "" or f == str(value or "")
    return ok("Entity", entity) and ok("Region", asset.get("Region")) and ok("Category", asset.get("Category")) and ok("Asset", asset.get("Asset"))


def scope_text(m):
    if m.get("Asset"):
        return str(m["Asset"])
    parts = []
    if m.get("Category"):
        parts.append(f'{m["Category"]} income')
    if m.get("Region"):
        parts.append(f'in {m["Region"]}')
    if parts:
        return " ".join(parts)
    return "All your income" if m.get("Entity") else "All income (everyone)"


def entity_view(name, ent, tabs_data, turn, built_at, years_elapsed=None):
    assets = [a for a in tabs_data["assets"] if a.get("Entity") == name and a.get("Asset")]
    # A contract whose end year has passed has left its pool: leave it off the player's page.
    def years_left(a):
        end = num(a.get("Contract ends (year)"))
        if end is None or years_elapsed is None:
            return None
        return max(0, intish(end - years_elapsed))
    assets = [a for a in assets if not (num(a.get("Contract ends (year)")) is not None and years_left(a) == 0)]
    income_assets = [a for a in assets if num(a.get("Base income (ΔI)")) is not None]

    mods = []
    for m in tabs_data["modifiers"]:
        change = num(m.get("Change"))
        if change is None:
            continue
        frm, to = num(m.get("From turn")), num(m.get("To turn"))
        if (frm is not None and frm > turn) or (to is not None and to < turn):
            continue
        if not any(modifier_applies(m, a, name) for a in income_assets):
            continue
        shown = str(m.get("Shown to player") or "Yes").strip().lower()
        label = "Unexplained change" if shown.startswith("effect") else (m.get("Reason") or "Change")
        mods.append({"label": label, "scope": scope_text(m), "change": change, "from": intish(frm), "to": intish(to)})

    expenses = []
    for x in tabs_data["expenses"]:
        if x.get("Entity") != name or num(x.get("Amount")) is None:
            continue
        frm, to, charged = num(x.get("From turn")), num(x.get("To turn")), str(x.get("Charged") or "")
        if to is not None and to < turn:
            continue
        if charged == "Once" and frm is not None and frm < turn:
            continue
        expenses.append({"name": x.get("Cost") or "Cost", "kind": x.get("Kind") or "", "amount": num(x.get("Amount")),
                         "charged": charged or "Per session", "from": intish(frm), "to": intish(to),
                         "active": truthy(x.get("Active now")), "thisTurn": num(x.get("This turn"))})

    loans = []
    for l in tabs_data["loans"]:
        if l.get("Entity") != name:
            continue
        remaining = num(l.get("Remaining"))
        if remaining is not None and remaining <= 0:
            continue
        loans.append({"name": l.get("Loan") or "Loan", "terms": l.get("Terms") or "", "total": num(l.get("Total owed")),
                      "installment": num(l.get("Installment (per year)") or l.get("Installment")),
                      "paid": intish(l.get("Installments paid")), "remaining": remaining})

    operators = []
    for o in tabs_data["operators"]:
        if o.get("Entity") != name or not o.get("Operator"):
            continue
        loyalty = intish(o.get("Loyalty"))
        operators.append({"name": o["Operator"], "role": o.get("Role") or "", "specialty": o.get("Specialty") or "",
                          "grade": intish(o.get("Grade")), "condition": o.get("Condition") or "",
                          "loyalty": LOYALTY_MOODS.get(loyalty, "") if isinstance(loyalty, int) else "",
                          "age": o.get("Age") if o.get("Age") not in (None, "") else ""})

    history = []
    for h in tabs_data["history"]:
        if h.get("Entity") != name or num(h.get("Turn")) is None:
            continue
        exp = intish(h.get("Exposure"))
        history.append({"turn": intish(h["Turn"]), "years": intish(h.get("Years")),
                        "fundsBefore": num(h.get("Funds before")), "income": num(h.get("Income")),
                        "costs": num(h.get("Costs")), "loans": num(h.get("Loan payments")),
                        "net": num(h.get("Net")), "fundsAfter": num(h.get("Funds after")),
                        "ip": intish(h.get("IP")), "exposure": EXPOSURE_BANDS.get(exp, "") if isinstance(exp, int) else "",
                        "action": h.get("Action") or "", "result": h.get("Result") or "", "note": h.get("Note") or "",
                        "gm": "" if str(h.get("GM adjustment") or "None") == "None" else str(h.get("GM adjustment")),
                        "gmReason": h.get("GM reason") or ""})
    history.sort(key=lambda r: r["turn"])

    exposure = intish(ent.get("Exposure"))
    illicit = num(ent.get("Illicit pool")) or 0
    view = {
        "v": 1,
        "builtAt": built_at,
        "turn": turn,
        "yearsElapsed": years_elapsed,
        "entity": {"name": name, "type": ent.get("Type") or "", "status": ent.get("Status") or "",
                   "location": ent.get("Location") or "", "standingOrder": ent.get("Standing order") or "",
                   "lastUpdated": str(ent.get("Last updated") or "")},
        "status": {"funds": num(ent.get("Funds")), "ip": intish(ent.get("IP")),
                   "exposure": EXPOSURE_BANDS.get(exposure, "") if isinstance(exposure, int) else "",
                   "incomePerYear": num(ent.get("Income per year") or ent.get("Income now")),
                   "pools": {k: num(ent.get(f"{k} pool")) for k in ("Stable", "Contract", "Political", "Illicit")},
                   "loanCap": num(ent.get("Loan cap")),
                   "launderingCap": num(ent.get("Laundering cap")) if illicit > 0 else None},
        "capabilities": {k: intish(ent.get(f"Cap {k}")) for k in ("SC", "TC", "MP", "RK", "RS")},
        "domains": {"core": ent.get("Core domains") or "", "developing": ent.get("Developing domains") or ""},
        "assets": [{"name": a["Asset"], "category": a.get("Category") or "", "region": a.get("Region") or "",
                    "base": num(a.get("Base income (ΔI)")), "multiplier": num(a.get("Modifier (×)")),
                    "income": num(a.get("Income now")), "kind": a.get("Kind") or "",
                    "turnBuilt": intish(a.get("Turn built")), "yearsLeft": years_left(a),
                    "saleValue": num(a.get("Sale value (A)"))} for a in assets],
        "modifiers": mods,
        "expenses": expenses,
        "loans": loans,
        "operators": operators,
        "history": history,
    }
    # Cross-check: the asset lines should add up to the entity's yearly income.
    total = sum(x["income"] or 0 for x in view["assets"])
    stated = view["status"]["incomePerYear"]
    warn = None if stated is None or abs(total - stated) <= 1.0 else f"assets add up to {total:,.0f} but Entities says {stated:,.0f}"
    return view, warn


# ---------------------------------------------------------------- main
def build(ledger, out_dir, built_at, keep_stale):
    tabs = load_tabs(ledger)
    need = ["Entities", "Assets", "Modifiers", "Expenses", "Operators", "Loans", "Turn"]
    missing = [t for t in need if t not in tabs]
    if missing:
        sys.exit("Missing tabs: " + ", ".join(missing))
    tabs_data = {
        "entities": table(tabs["Entities"], ["Entity", "Funds"]),
        "assets": table(tabs["Assets"], ["Asset", "Entity"]),
        "modifiers": table(tabs["Modifiers"], ["Reason", "Change"]),
        "expenses": table(tabs["Expenses"], ["Entity", "Cost", "Amount"]),
        "operators": table(tabs["Operators"], ["Operator", "Entity"]),
        "loans": table(tabs["Loans"], ["Entity", "Loan"]),
        "history": table(tabs.get("History", []), ["Turn", "Entity"]),
    }
    turn = intish(label_value(tabs["Turn"], "Current turn"))
    years_elapsed = intish(label_value(tabs["Turn"], "Years passed before this turn"))
    if not isinstance(turn, int):
        sys.exit("Could not read the current session from the Session tab")

    os.makedirs(out_dir, exist_ok=True)
    written, ids, problems = [], set(), 0
    print(f"Session {turn} · {len(tabs_data['entities'])} entities")
    for ent in tabs_data["entities"]:
        name = ent.get("Entity")
        if not name:
            continue
        pid, code = str(ent.get("Portal ID") or "").strip(), str(ent.get("Registration code") or "").strip()
        if not pid and not code:
            print(f"  skip  {name}: no Portal ID or registration code yet")
            continue
        if not ID_RE.match(pid):
            print(f"  ERROR {name}: Portal ID missing or invalid")
            problems += 1
            continue
        if pid in ids:
            print(f"  ERROR {name}: Portal ID used twice")
            problems += 1
            continue
        ids.add(pid)
        if not code:
            print(f"  skip  {name}: waiting for a registration code")
            continue
        try:
            reg = parse_code(code)
        except Exception as e:  # noqa: BLE001
            print(f"  ERROR {name}: registration code rejected ({e})")
            problems += 1
            continue
        view, warn = entity_view(name, ent, tabs_data, turn, built_at, years_elapsed)
        box = seal(reg["pub"], pid, view)
        path = os.path.join(out_dir, pid + ".json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"v": 1, "id": pid, "key": reg["key"], "box": box}, f, separators=(",", ":"))
        written.append(path)
        print(f"  ok    {name}: key {reg['fingerprint']}, {os.path.getsize(path):,} bytes" + (f"  (check: {warn})" if warn else ""))
    if not keep_stale:
        for fn in os.listdir(out_dir):
            if fn.endswith(".json") and fn[:-5] not in ids:
                os.remove(os.path.join(out_dir, fn))
                print(f"  removed stale file {fn}")
    print(f"{len(written)} file(s) written, {problems} problem(s)")
    return 1 if problems else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("ledger", nargs="?")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data"))
    ap.add_argument("--date", default=dt.date.today().isoformat())
    ap.add_argument("--keep-stale", action="store_true", help="do not delete files of IDs no longer on the Entities tab")
    ap.add_argument("--new-id", nargs="?", const=1, type=int, metavar="N", help="print N new Portal IDs")
    ap.add_argument("--check-code", metavar="CODE", help="validate a registration code and show its fingerprint")
    a = ap.parse_args()
    if a.new_id:
        for _ in range(a.new_id):
            print(b64u(secrets.token_bytes(16)))
        return 0
    if a.check_code:
        r = parse_code(a.check_code)
        print(f"Valid code · label: {r['label'] or '(none)'} · fingerprint {r['fingerprint']}")
        return 0
    if not a.ledger:
        ap.error("give the ledger file")
    return build(a.ledger, os.path.normpath(a.out), a.date, a.keep_stale)


if __name__ == "__main__":
    sys.exit(main())
