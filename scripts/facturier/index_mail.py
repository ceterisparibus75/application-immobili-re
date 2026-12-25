"""Inventaire local pour Apple Mail. Aucune modification du courrier ou de la GED."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import unicodedata


def normal(text):
    return re.sub(r"[^a-z0-9]+", " ", unicodedata.normalize("NFKD", text.casefold())
                  .encode("ascii", "ignore").decode()).strip()


def classify(subject, filename, company):
    if not filename.lower().endswith((".pdf", ".xml")):
        return None
    target = normal(company)
    text = normal(subject + " " + filename)
    # La raison sociale doit apparaître intégralement dans un seul champ.
    words = target.split()
    if len(target.replace(" ", "")) < 5 or len(words) > 20:
        return None
    pattern = r"\b" + r" *".join(map(re.escape, words)) + r"(?:sas|sarl|sasu|sci)?\b"
    if not any(re.search(pattern, normal(f)) for f in (subject, filename)):
        return None
    if re.search(r"\b(mtg *france *invest|mtg *holding|aj *hold)\b", text) and target == "mtg oi invest":
        return None
    if re.search(r"\b(devis|proforma|pro forma|commande|relance|rib|quittance|echeancier|releve|duplicata|annexe|bon de livraison)\b", text):
        return "À examiner"
    credit = re.search(r"\bavoirs?\b", text)
    bill = re.search(r"\b(factures?|invoices?|fac|fct|fa[0-9]+)\b", text)
    if credit and not bill:
        return "Avoir probable"
    if bill and not credit:
        return "Facture probable"
    return "À examiner"


def build(subjects, names, company, sid):
    rows = []
    for mid, subject in subjects.items():
        for pos, filename in enumerate(names.get(mid, []), 1):
            if not isinstance(filename, str):
                continue
            kind = classify(subject or "", filename, company)
            if kind:
                rows.append(dict(id=f"{mid}:{pos}", name=filename[:255], kind=kind))
    return dict(version=1, societyId=sid, rows=rows)


def main():
    parser = argparse.ArgumentParser()
    for arg in ("account", "society", "company", "out"):
        parser.add_argument("--" + arg, required=True)
    opt = parser.parse_args()
    os.umask(0o077)
    def read(lo, hi):
        data = subprocess.check_output(["osascript", str(Path(__file__).with_name("mail.applescript")),
                                        opt.account, str(lo), str(hi)], timeout=270)
        ids, vals = json.loads(data)
        if len(set(ids)) != len(vals) or len(ids) != len(vals):
            raise ValueError("Lecture incomplète")
        return dict(zip(ids, vals))
    subjects = read(0, 0)
    names = {}
    for i in range(1, len(subjects)+1, 250):
        names.update(read(i, min(i+249, len(subjects))))
    if subjects.keys() != names.keys():
        raise ValueError("La boîte a changé pendant le relevé. Recommencer.")
    data = build(subjects, names, opt.company, opt.society)
    with open(opt.out, "x", encoding="utf-8") as out:
        json.dump(data, out, ensure_ascii=False)
    print(len(names), "messages analysés,", len(data["rows"]), "propositions locales")


if __name__ == "__main__":
    main()
