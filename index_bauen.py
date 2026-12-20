#!/usr/bin/env python3
"""LEDFactory-Suche: Suchindex bauen.

Liest den öffentlichen Katalog von www.ledfactory.at (dieselben Daten, die jeder
Besucher sieht) und schreibt daraus `suchindex.json` für das Such-Skript.
Braucht keine Zugangsdaten und ändert im Shop nichts.

Aufruf:  python3 index_bauen.py            (schreibt suchindex.json neben dieses Skript)
         python3 index_bauen.py --ziel pfad/suchindex.json
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.request

SHOP = "https://www.ledfactory.at"
BILD = "https://cdn.webshopapp.com/shops/{shop}/files/{bild}/{groesse}/file.jpg"
PAUSE = 0.4  # Sekunden zwischen zwei Abrufen, damit der Shop nicht belastet wird


def holen(pfad, versuch=0):
    url = f"{SHOP}/{pfad}"
    req = urllib.request.Request(url, headers={"User-Agent": "LEDFactory-Suchindex/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            daten = json.load(r)
    except Exception as e:  # noqa: BLE001
        if versuch < 3:
            time.sleep(3 * (versuch + 1))
            return holen(pfad, versuch + 1)
        raise RuntimeError(f"Abruf fehlgeschlagen: {url}: {e}") from e
    time.sleep(PAUSE)
    return daten


def liste(x):
    if isinstance(x, dict):
        return list(x.values())
    return list(x) if isinstance(x, list) else []


def seiten(basis):
    """Alle Produkte einer Liste (Katalog oder Kategorie), Seite für Seite."""
    erste = holen(f"{basis}page1.html?format=json&limit=100")
    if "collection" not in erste:
        return erste, None
    c = erste["collection"]
    produkte = liste(c.get("products"))
    for n in range(2, int(c.get("pages") or 1) + 1):
        c2 = holen(f"{basis}page{n}.html?format=json&limit=100")["collection"]
        produkte += liste(c2.get("products"))
    return erste, produkte


def kategorien_flach(baum, eltern=()):
    for k in baum.values():
        titel = eltern + (k["title"],)
        yield k, titel
        if k.get("subs"):
            yield from kategorien_flach(k["subs"], titel)


def titel_ohne_doppelte_marke(t):
    """'Twinkly Twinkly Dots' -> 'Twinkly Dots', 'SC Power SC Power 80W' -> 'SC Power 80W'."""
    return re.sub(r"^(\S+(?: \S+)?) \1(?=\s|$)", r"\1", t or "").strip()


def vorherigen_index_holen(url):
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "LEDFactory-Suchindex/1.0"})
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)
    except Exception as e:  # noqa: BLE001
        print(f"Vorheriger Index nicht lesbar ({e}) – kein Vergleich", file=sys.stderr)
        return None


def text_kurz(t, n=400):
    t = re.sub(r"<[^>]+>", " ", t or "")
    t = re.sub(r"\s+", " ", t).strip()
    return t[:n]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ziel", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "suchindex.json"))
    ap.add_argument("--ohne-kategorien", action="store_true", help="schneller Test ohne Kategorie-Zuordnung")
    ap.add_argument("--vergleich", help="Adresse des bisherigen Index; bricht ab, wenn der neue viel kleiner ist")
    args = ap.parse_args()

    start = time.time()
    erste, alle = seiten("collection/")
    shop_id = erste["shop"]["id"]
    print(f"Katalog: {len(alle)} Produkte", file=sys.stderr)

    # Kategorien des Shops (Baum) und Zuordnung Produkt -> Kategorien
    kats = []
    zuordnung = {}
    for k, pfad in kategorien_flach(erste["shop"]["categories"]):
        kats.append({
            "id": k["id"],
            "t": k["title"],
            "p": " › ".join(pfad[:-1]),
            "u": f"{SHOP}/{k['url']}/",
            "d": text_kurz(k.get("description"), 200),
            "n": k.get("count", 0),
        })
        if args.ohne_kategorien or not k.get("count"):
            continue
        _, ps = seiten(f"{k['url']}/")
        if ps is None:
            continue  # Oberkategorie mit Unterkategorien: Produkte kommen über die Unterkategorien
        for p in ps:
            # Produkt gehört auch zu allen Oberkategorien (z. B. Leuchtmittel › LED E27)
            for kid in k.get("path") or [k["id"]]:
                zuordnung.setdefault(p["id"], set()).add(int(kid))
    print(f"Kategorien: {len(kats)}, Produkte mit Kategorie: {len(zuordnung)}", file=sys.stderr)

    produkte = []
    gesehen = set()
    for p in alle:
        if p["id"] in gesehen:
            continue
        gesehen.add(p["id"])
        preis = p.get("price") or {}
        produkte.append({
            "id": p["id"],
            "t": titel_ohne_doppelte_marke(p.get("fulltitle") or p.get("title")),
            "c": p.get("code") or "",
            "e": p.get("ean") or "",
            "s": p.get("sku") or "",
            "d": text_kurz(p.get("description")),
            "u": f"{SHOP}/{p['url']}",
            "b": BILD.format(shop=shop_id, bild=p["image"], groesse="200x200x2") if p.get("image") else "",
            "pr": preis.get("price_incl") or preis.get("price") or 0,
            "po": preis.get("price_old_incl") or 0,
            "a": 1 if p.get("available") else 0,
            "k": sorted(zuordnung.get(p["id"], ())),
        })

    # Schutz: Liefert der Shop (z. B. wegen einer Sperre) viel weniger, den alten Index behalten
    if args.vergleich:
        alt = vorherigen_index_holen(args.vergleich)
        if alt:
            n_alt = len(alt.get("produkte", []))
            k_alt = sum(1 for p in alt.get("produkte", []) if p.get("k"))
            k_neu = sum(1 for p in produkte if p["k"])
            print(f"Vergleich: Produkte {n_alt} -> {len(produkte)}, mit Kategorie {k_alt} -> {k_neu}", file=sys.stderr)
            if len(produkte) < 0.8 * n_alt or k_neu < 0.8 * k_alt:
                sys.exit("ABBRUCH: neuer Index ist viel kleiner als der alte – alter Index bleibt online. Bitte prüfen (Shop-Sperre?).")

    einst_pfad = os.path.join(os.path.dirname(os.path.abspath(__file__)), "einstellungen.json")
    with open(einst_pfad, encoding="utf-8") as f:
        einstellungen = json.load(f)

    index = {
        "version": 1,
        "erstellt": time.strftime("%Y-%m-%d %H:%M"),
        "shop": SHOP,
        "einstellungen": einstellungen,
        "produkte": produkte,
        "kategorien": kats,
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.ziel)), exist_ok=True)
    tmp = args.ziel + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, args.ziel)
    print(f"Fertig: {args.ziel} ({os.path.getsize(args.ziel)//1024} KB, {time.time()-start:.0f} s)", file=sys.stderr)


if __name__ == "__main__":
    main()
