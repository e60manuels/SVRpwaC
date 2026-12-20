"""
Maak WebP-thumbnails (vaste breedte 240px, aspect behouden, geen crop) van de
EERSTE foto per camping. Haalt elke eerste foto 1x op via de publieke
/api/images-URL en schrijft lokaal in de R2-key-layout:
  tools/thumbs-out/thumbs/{camping_id}/{base}-thumb.webp   (gitignored)
Uploadt niets. Exitcode 0 = alle interne eerste foto's gelukt.
Gebruik: python tools/generate_thumbs.py [--limit N]
"""
import argparse, io, json, os, re, statistics, sys, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

from PIL import Image

API_BASE = "https://svr-backend.e60-manuels.workers.dev"
OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "thumbs-out")
TARGET_W, QUALITY, MAX_BYTES = 240, 70, 12 * 1024
QUALITIES = (70, 60, 50, 40, 30, 20)


def fetch_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "SVRpwaC-thumb-dryrun"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def fetch_all_campings():
    out, page = [], 0
    while True:
        data = fetch_json("%s/api/objects?page=%d" % (API_BASE, page))
        for o in data.get("objects") or []:
            p = o.get("properties") or {}
            out.append({"id": o.get("id"), "name": p.get("name") or "",
                        "city": p.get("city") or "", "images": p.get("images") or []})
        if (data.get("meta") or {}).get("pagination", {}).get("no_next_page"):
            break
        page += 1
    return out


def image_url(ref):
    path = ref.split("?", 1)[0]
    segs = [urllib.parse.quote(urllib.parse.unquote(s), safe="") for s in path.split("/")]
    return API_BASE + "/".join(segs)


def thumb_filename(ref):
    fname = urllib.parse.unquote(ref.split("?", 1)[0].rsplit("/", 1)[-1])
    return re.sub(r"\.webp$", "", fname, flags=re.I) + "-thumb.webp"


def thumb_key(ref):
    """R2-key van de thumbnail: thumbs/{camping_id}/{base}-thumb.webp."""
    parts = urllib.parse.unquote(ref.split("?", 1)[0]).strip("/").split("/")
    cid, fname = parts[-2], parts[-1]
    return "thumbs/%s/%s" % (cid, re.sub(r"\.webp$", "", fname, flags=re.I) + "-thumb.webp")


def process(camping, ref):
    req = urllib.request.Request(image_url(ref), headers={"User-Agent": "SVRpwaC-thumb-dryrun"})
    with urllib.request.urlopen(req, timeout=30) as r:
        raw = r.read()
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    w, h = img.size
    # Vaste breedte 240px, aspect behouden, geen crop (de tegel cropt met CSS).
    # Alleen als q70 > ~12 KB uitkomt: quality stapsgewijs verlagen tot <=12 KB.
    new_h = max(1, round(h * TARGET_W / w))
    thumb = img.resize((TARGET_W, new_h), Image.LANCZOS)
    data, used_q = b"", QUALITY
    for q in QUALITIES:
        buf = io.BytesIO()
        thumb.save(buf, "WEBP", quality=q)
        data, used_q = buf.getvalue(), q
        if len(data) <= MAX_BYTES:
            break
    path = os.path.join(OUT_DIR, *thumb_key(ref).split("/"))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)
    return {"id": camping["id"], "name": camping["name"], "orig_bytes": len(raw),
            "orig_w": w, "orig_h": h, "thumb_bytes": len(data), "quality": used_q,
            "thumb_w": TARGET_W, "thumb_h": new_h, "key": thumb_key(ref)}


def stats(values):
    if not values:
        return "n.v.t."
    s = sorted(values)
    return ("min %.1f KB, mediaan %.1f KB, max %.1f KB, totaal %.2f MB (n=%d)"
            % (s[0] / 1024, statistics.median(s) / 1024, s[-1] / 1024,
               sum(s) / 1024 / 1024, len(s)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()
    os.makedirs(OUT_DIR, exist_ok=True)
    campings = fetch_all_campings()
    no_photo = [c for c in campings if not c["images"]]
    todo = [(c, c["images"][0]) for c in campings
            if c["images"] and str(c["images"][0]).startswith("/api/images/")]
    external = [(c, c["images"][0]) for c in campings
                if c["images"] and not str(c["images"][0]).startswith("/api/images/")]
    if args.limit:
        todo = todo[:args.limit]
    print("campings totaal=%d, zonder foto=%d, eerste foto intern=%d, extern=%d"
          % (len(campings), len(no_photo), len(todo), len(external)))
    results, failures = [], []
    with ThreadPoolExecutor(max_workers=2) as ex:
        futs = {ex.submit(process, c, r): (c, r) for c, r in todo}
        for i, fut in enumerate(as_completed(futs), 1):
            c, r = futs[fut]
            try:
                results.append(fut.result())
            except Exception as e:
                failures.append({"name": c["name"], "ref": r, "error": str(e)})
            if i % 200 == 0:
                print("  ... %d/%d" % (i, len(todo)))
    results.sort(key=lambda x: x["thumb_bytes"])
    print("\nORIGINELEN (eerste foto): %s" % stats([r["orig_bytes"] for r in results]))
    dims = {}
    for r in results:
        dims[(r["orig_w"], r["orig_h"])] = dims.get((r["orig_w"], r["orig_h"]), 0) + 1
    print("Top afmetingen originelen: %s" % sorted(dims.items(), key=lambda kv: -kv[1])[:5])
    print("THUMBNAILS (240px breed, q70): %s" % stats([r["thumb_bytes"] for r in results]))
    print("Failures: %d" % len(failures))
    for f in failures[:10]:
        print("  FAIL %s -> %s (%s)" % (f["name"], f["ref"][:100], f["error"][:120]))
    # Contact sheets: 5 normale + 5 portret, nu getoond zoals de tegel ze
    # cropt (16:9, object-fit: cover, object-position center 35%), 2x vergroot.
    from PIL import ImageDraw
    cmap = {c["id"]: c for c in campings}
    by_id = {r["id"]: r for r in results}

    def make_sheet(ids, path, header):
        W, row_h, pad = 480, 270, 34
        sheet = Image.new("RGB", (W, 26 + (row_h + pad) * len(ids)), "#222228")
        d = ImageDraw.Draw(sheet)
        d.text((8, 6), header, fill="#ffffff")
        for i, cid in enumerate(ids):
            r = by_id[cid]
            t = Image.open(os.path.join(OUT_DIR, *r["key"].split("/")))
            # simuleer tegel-crop: 16:9 raam, verticaal op 35% van de hoogte
            cw = t.width
            ch = round(cw * 9 / 16)
            if t.height > ch:
                y0 = max(0, round((t.height - ch) * 0.35))
                t = t.crop((0, y0, cw, y0 + ch))
            t = t.resize((W, row_h), Image.LANCZOS)
            y = 26 + i * (row_h + pad)
            sheet.paste(t, (0, y))
            d.text((8, y + row_h + 8),
                   "%s | orig %dx%d %.0f KB -> thumb %dx%d %.1f KB" % (r["name"][:36], r["orig_w"], r["orig_h"], r["orig_bytes"] / 1024, r["thumb_w"], r["thumb_h"], r["thumb_bytes"] / 1024),
                   fill="#FDCC01")
        sheet.save(path, "WEBP", quality=80)
        print("Contact-sheet: %s" % path)

    normal_ids = [c["id"] for c, _ in todo if by_id.get(c["id"]) and by_id[c["id"]]["orig_w"] >= by_id[c["id"]]["orig_h"]][:5]
    portrait_ids = [c["id"] for c, _ in todo if by_id.get(c["id"]) and by_id[c["id"]]["orig_h"] > by_id[c["id"]]["orig_w"]][:5]
    if normal_ids:
        make_sheet(normal_ids, os.path.join(OUT_DIR, "sheet-normal.webp"), "Normaal, tegel-crop 16:9 center 35%")
    if portrait_ids:
        make_sheet(portrait_ids, os.path.join(OUT_DIR, "sheet-portrait.webp"), "Portret originelen, tegel-crop 16:9 center 35%")
    with open(os.path.join(OUT_DIR, "report.json"), "w", encoding="utf-8") as f:
        json.dump({"no_photo": no_photo, "external_first": len(external),
                   "generated": len(results), "failures": failures,
                   "results": results}, f, indent=1, ensure_ascii=False)
    print("Rapport: %s" % os.path.join(OUT_DIR, "report.json"))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
