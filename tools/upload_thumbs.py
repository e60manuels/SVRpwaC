"""
Upload lokale thumbnails (tools/thumbs-out/thumbs/) naar R2 bucket svr-images,
uitsluitend onder het prefix thumbs/. Idempotent: slaat bestaande keys over,
overschrijft of verwijdert nooit iets.

Standaard is dit een dry-run (--dry-run): er wordt alleen een R2-listing van
thumbs/ gelezen en afgedrukt wat er zou worden geüpload. Pas met --upload
wordt er echt geschreven.

Credentials: uitsluitend uit environmentvariabelen (nooit in code of git):
  SVR_R2_ENDPOINT, SVR_R2_ACCESS_KEY_ID, SVR_R2_SECRET_KEY
  (optioneel: SVR_R2_BUCKET, default "svr-images").
Het script telt vóór en ná het uploaden de objecten BUITEN thumbs/ (aantal +
totale grootte); die tellingen moeten identiek zijn.
Gebruik: python tools/upload_thumbs.py [--dry-run|--upload] [--limit N]
"""
import argparse, os, re, sys

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

R2_BUCKET = os.environ.get("SVR_R2_BUCKET") or "svr-images"
R2_ENDPOINT = os.environ.get("SVR_R2_ENDPOINT")
R2_ACCESS_KEY_ID = os.environ.get("SVR_R2_ACCESS_KEY_ID")
R2_SECRET_KEY = os.environ.get("SVR_R2_SECRET_KEY")
LOCAL_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "thumbs-out", "thumbs")


def require_env():
    missing = [n for n, v in [("SVR_R2_ENDPOINT", R2_ENDPOINT),
                              ("SVR_R2_ACCESS_KEY_ID", R2_ACCESS_KEY_ID),
                              ("SVR_R2_SECRET_KEY", R2_SECRET_KEY)] if not v]
    if missing:
        raise SystemExit(
            "Ontbrekende environmentvariabelen: %s. Zet ze in je PowerShell-sessie "
            "(bijv. $env:SVR_R2_ACCESS_KEY_ID = '...'); de secret nooit in code/git."
            % ", ".join(missing))


def r2_credentials():
    require_env()
    return R2_ACCESS_KEY_ID, R2_SECRET_KEY


def r2_client():
    ak, sk = r2_credentials()
    return boto3.client("s3", endpoint_url=R2_ENDPOINT, aws_access_key_id=ak,
                        aws_secret_access_key=sk, region_name="auto",
                        config=Config(signature_version="s3v4"))


def existing_thumb_keys(s3):
    keys, token = set(), None
    while True:
        kw = {"Bucket": R2_BUCKET, "Prefix": "thumbs/"}
        if token:
            kw["ContinuationToken"] = token
        page = s3.list_objects_v2(**kw)
        for obj in page.get("Contents", []):
            keys.add(obj["Key"])
        if not page.get("IsTruncated"):
            return keys
        token = page.get("NextContinuationToken")


def count_outside_thumbs(s3):
    """(aantal, totale bytes) van alle objecten die NIET onder thumbs/ liggen."""
    count, total, token = 0, 0, None
    while True:
        kw = {"Bucket": R2_BUCKET}
        if token:
            kw["ContinuationToken"] = token
        page = s3.list_objects_v2(**kw)
        for obj in page.get("Contents", []):
            if not obj["Key"].startswith("thumbs/"):
                count += 1
                total += obj.get("Size", 0)
        if not page.get("IsTruncated"):
            return count, total
        token = page.get("NextContinuationToken")


def main():
    ap = argparse.ArgumentParser()
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="alleen tonen (default)")
    mode.add_argument("--upload", action="store_true", help="echt uploaden")
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()
    upload = args.upload  # zonder vlag = dry-run

    files = []
    for root, _dirs, names in os.walk(LOCAL_DIR):
        for name in sorted(names):
            path = os.path.join(root, name)
            key = "thumbs/" + os.path.relpath(path, LOCAL_DIR).replace(os.sep, "/")
            if not key.startswith("thumbs/"):
                raise SystemExit("onveilige key buiten thumbs/: %s" % key)
            files.append((key, path, os.path.getsize(path)))
    if args.limit:
        files = files[:args.limit]
    print("lokaal: %d thumbs, %.2f MB" % (len(files), sum(s for _, _, s in files) / 1024 / 1024))

    s3 = r2_client()
    before_count, before_bytes = count_outside_thumbs(s3)
    print("VÓÓR upload, buiten thumbs/: %d objecten, %.2f MB" % (before_count, before_bytes / 1024 / 1024))
    existing = existing_thumb_keys(s3)
    todo = [(k, p, s) for k, p, s in files if k not in existing]
    skipped = len(files) - len(todo)
    print("in R2 onder thumbs/: %d keys; over te slaan (bestaat al): %d; te uploaden: %d (%.2f MB)"
          % (len(existing), skipped, len(todo), sum(s for _, _, s in todo) / 1024 / 1024))
    for key, _path, size in todo[:15]:
        print("  %s (%.1f KB)" % (key, size / 1024))
    if len(todo) > 15:
        print("  ... en %d meer" % (len(todo) - 15))

    if not upload:
        print("\nDRY-RUN: er is niets geüpload. Met --upload worden alleen de keys hierboven geschreven (nooit overschrijven/verwijderen).")
        return 0

    uploaded, total, failed = 0, 0, 0
    for key, path, size in todo:
        try:
            try:
                s3.head_object(Bucket=R2_BUCKET, Key=key)  # bestaat inmiddels -> overslaan
                uploaded += 0
                continue
            except ClientError as e:
                if e.response["ResponseMetadata"]["HTTPStatusCode"] != 404:
                    raise
            with open(path, "rb") as f:
                s3.put_object(Bucket=R2_BUCKET, Key=key, Body=f, ContentType="image/webp")
            uploaded += 1
            total += size
        except Exception as err:
            failed += 1
            print("  FAIL %s: %s" % (key, str(err)[:120]))
    after_count, after_bytes = count_outside_thumbs(s3)
    print("NÁ upload, buiten thumbs/ : %d objecten, %.2f MB" % (after_count, after_bytes / 1024 / 1024))
    same = (before_count, before_bytes) == (after_count, after_bytes)
    print("Buiten thumbs/ identiek: %s" % ("JA" if same else "NEE -- STOP, controleer wat er gebeurd is"))
    print("\nUPLOAD KLAAR: %d objecten, %.2f MB, %d failures" % (uploaded, total / 1024 / 1024, failed))
    return 1 if (failed or not same) else 0


if __name__ == "__main__":
    sys.exit(main())
