"""MyGestia — copie Storage en lecture seule et exercice hors production."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import uuid
import zipfile
from datetime import datetime, timezone, timedelta
from urllib import request, parse


def check(ok, message):
    if not ok:
        raise ValueError(message)


def now():
    return datetime.now(timezone.utc)


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class Storage:
    def __init__(self):
        self.url = os.environ["NEXT_PUBLIC_SUPABASE_URL"].rstrip("/")
        check(re.fullmatch(r"https://[a-z0-9]+\.supabase\.co", self.url), "projet invalide")
        key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
        self.headers = {"apikey": key, "Content-Type": "application/json"}
        if not key.startswith("sb_secret_"):
            self.headers["Authorization"] = "Bearer " + key
        self.client = request.build_opener(NoRedirect)

    def call(self, endpoint, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = request.Request(self.url + "/storage/v1/" + endpoint, data, self.headers)
        return self.client.open(req, timeout=90)

    def inventory(self):
        with self.call("bucket") as response:
            buckets = sorted(b["id"] for b in json.load(response))
        check(os.getenv("SUPABASE_STORAGE_BUCKET", "documents") in buckets, "espace attendu absent")
        files = {}
        for bucket in buckets:
            endpoint = "object/list-v2/" + parse.quote(bucket, safe="")
            body = {"limit": 500, "with_delimiter": False}
            seen = set()
            while True:
                with self.call(endpoint, body) as response:
                    page = json.load(response)
                check(not page["folders"], "inventaire incomplet")
                for obj in page["objects"]:
                    name = obj.get("key") or obj["name"]
                    check(all(p not in ("", ".", "..") for p in name.split("/")), "nom invalide")
                    path = bucket + "/" + name
                    check(path not in files and obj["id"], "objet dupliqué")
                    files[path] = {k: obj[k] for k in ("id", "updated_at", "metadata")}
                if page["hasNext"] is False:
                    break
                cursor = page["nextCursor"]
                check(cursor and cursor not in seen, "pagination incohérente")
                seen.add(cursor)
                body["cursor"] = cursor
        check(any(path.startswith(os.getenv("SUPABASE_STORAGE_BUCKET", "documents") + "/") for path in files), "espace attendu vide")
        return {"project": self.url, "buckets": buckets, "files": files}

    def download(self, path):
        return self.call("object/" + parse.quote(path))


def copy(source, target, size):
    digest = hashlib.sha256()
    total = 0
    while True:
        chunk = source.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        check(total <= size, "taille dépassée")
        digest.update(chunk)
        target.write(chunk)
    check(total == size, "copie tronquée")
    return digest.hexdigest()


def backup(storage, root, recipient):
    check(re.fullmatch("age1[a-z0-9]{58}", recipient), "destinataire age invalide")
    started = now()
    snapshot = storage.inventory()
    hashes = {}
    name = started.strftime("%Y%m%dT%H%M%SZ-") + uuid.uuid4().hex + ".zip.age"
    with tempfile.TemporaryDirectory(dir=root) as work:
        tmp = Path(work) / "partial"
        paths = set(snapshot["files"])
        for path in paths:
            check(not any(str(parent) in paths for parent in Path(path).parents), "conflit de chemins")
        with tmp.open("xb") as out:
            with subprocess.Popen(["age", "-r", recipient], stdin=subprocess.PIPE, stdout=out) as proc:
                with proc.stdin, zipfile.ZipFile(proc.stdin, "w") as archive:
                    for i, (path, obj) in enumerate(snapshot["files"].items()):
                        with storage.download(path) as source, archive.open(str(i), "w", force_zip64=True) as target:
                            hashes[path] = copy(source, target, int(obj["metadata"]["size"]))
                    check(storage.inventory() == snapshot, "inventaire modifié, recommencer")
                    snapshot.update(sha256=hashes, started=started.isoformat(), completed=now().isoformat())
                    archive.writestr("manifest.json", json.dumps(snapshot))
                check(proc.wait() == 0, "chiffrement en échec")
            os.fsync(out.fileno())
        tmp.rename(root / name)
    return root / name


def restore(archive, identity, dest):
    # Le répertoire parent est un volume privé chiffré, hors du dépôt.
    check(not dest.exists(), "destination existante")
    with tempfile.TemporaryDirectory(dir=dest.parent) as work:
        data = Path(work) / "data"
        data.mkdir(mode=0o700)
        with tempfile.TemporaryFile(dir=work) as decrypted:
            subprocess.run(["age", "-d", "-i", str(identity), str(archive)], stdout=decrypted, check=True)
            with zipfile.ZipFile(decrypted) as z:
                m = json.loads(z.read("manifest.json"))
                check(m["files"] and len(z.infolist()) == len(m["files"]) + 1, "inventaire invalide")
                for i, (path, obj) in enumerate(m["files"].items()):
                    parts = path.split("/")
                    check(len(parts) > 1 and parts[0] in m["buckets"] and
                          all(p not in ("", ".", "..") for p in parts), "chemin invalide")
                    target = data.joinpath(*parts)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with z.open(str(i)) as src, target.open("xb") as out:
                        digest = copy(src, out, int(obj["metadata"]["size"]))
                    check(digest == m["sha256"][path], "empreinte invalide")
        (data / "manifest.json").write_text(json.dumps(m))
        data.rename(dest)
    return len(m["files"])


def measure(point, incident, validated):
    dates = [datetime.fromisoformat(x.replace("Z", "+00:00")) for x in (point, incident, validated)]
    check(all(d.utcoffset() is not None for d in dates), "fuseau manquant")
    point, incident, validated = dates
    check(point <= incident <= validated <= now(), "chronologie invalide")
    loss, delay = incident - point, validated - incident
    print("Perte potentielle", loss, "Durée de reprise", delay)
    return loss < timedelta(hours=24) and delay < timedelta(hours=4)


def valid_archive(path):
    if not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[0-9a-f]{32}\.zip\.age", path.name):
        return False
    if path.is_symlink() or not path.is_file() or path.stat().st_size < 200:
        return False
    with path.open("rb") as f:
        return f.readline(32) == b"age-encryption.org/v1\n"


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    for cmd in ("backup", "freshness"):
        commands.add_parser(cmd).add_argument("root", type=Path)
    p = commands.add_parser("restore")
    for arg in ("archive", "identity", "dest"):
        p.add_argument(arg, type=Path)
    p = commands.add_parser("measure")
    for arg in ("point", "incident", "validated"):
        p.add_argument(arg)
    args = parser.parse_args()
    if args.command == "measure":
        return 0 if measure(args.point, args.incident, args.validated) else 1
    if args.command == "restore":
        print(restore(args.archive, args.identity, args.dest), "objets vérifiés")
    elif args.command == "backup":
        print(backup(Storage(), args.root, os.environ["PRA_AGE_RECIPIENT"]).name)
    else:
        latest = max(datetime.strptime(f.name[:16], "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
                     for f in args.root.glob("*.zip.age") if valid_archive(f))
        check(timedelta(0) <= now() - latest < timedelta(hours=18), "copie ancienne ou date invalide")
        print("Copie récente, intégrité à confirmer par restauration")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        # Ne jamais envoyer de noms de pièces ou de réponses fournisseur aux journaux.
        print("Échec PRA", type(exc).__name__, getattr(exc, "code", ""), file=sys.stderr)
        sys.exit(2)
