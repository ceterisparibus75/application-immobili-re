import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch
import pra


def storage():
    client = object.__new__(pra.Storage)
    client.url = "https://test.supabase.co"
    return client


class Recovery(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.key = self.root / "key"
        subprocess.run(["age-keygen", "-o", str(self.key)], capture_output=True, check=True)
        self.recipient = subprocess.check_output(["age-keygen", "-y", str(self.key)], text=True).strip()
        self.files = {"documents/société/bail.pdf": b"bail signe", "factures/test.pdf": b"facture"}
        self.client = Mock()
        self.client.inventory.return_value = {"buckets": ["documents", "factures"],
            "files": {p: {"metadata": {"size": len(v)}} for p, v in self.files.items()}}
        self.client.download.side_effect = lambda p: io.BytesIO(self.files[p])

    def save(self):
        return pra.backup(self.client, self.root, self.recipient)

    def test_roundtrip(self):
        f = self.save()
        self.assertNotIn(b"bail signe", f.read_bytes())
        dest = self.root / "out"
        self.assertEqual(pra.restore(f, self.key, dest), 2)
        for p, content in self.files.items():
            self.assertEqual((dest / p).read_bytes(), content)
        with self.assertRaises(ValueError):
            pra.restore(f, self.key, dest)

    def test_damage(self):
        f = self.save()
        f.write_bytes(f.read_bytes()[:-12])
        with self.assertRaises(subprocess.CalledProcessError):
            pra.restore(f, self.key, self.root / "out")
        self.assertFalse((self.root / "out").exists())

    def test_changing_inventory(self):
        self.client.inventory.side_effect = [self.client.inventory.return_value, {}]
        with self.assertRaises(ValueError):
            self.save()
        self.assertFalse(list(self.root.glob("*.age")))

    def test_interruption(self):
        self.client.download.side_effect = [io.BytesIO(b"short")]
        with self.assertRaises(ValueError):
            self.save()
        self.assertFalse(list(self.root.glob("*.age")))

    def test_pages(self):
        client = storage()
        def pages(endpoint, body=None):
            if body is None:
                return io.BytesIO(b'[{"id":"documents"}]')
            i = int(body.get("cursor", 0))
            return io.BytesIO(json.dumps({"objects": [
                dict(name=str(j), metadata={"size": 1}, id=str(j), updated_at="date")
                for j in range(i, i + 500)], "folders": [], "hasNext": i < 10000,
                "nextCursor": str(i + 500)}).encode())
        client.call = pages
        self.assertEqual(len(client.inventory()["files"]), 10500)

    def test_freshness(self):
        f = self.save()
        with patch("sys.argv", ["pra.py", "freshness", str(self.root)]):
            self.assertEqual(pra.main(), 0)
            f.rename(self.root / "20010101T000000Z-old.zip.age")
            with self.assertRaises(ValueError):
                pra.main()

    def test_empty_expected_bucket(self):
        client = storage()
        client.call = Mock(side_effect=[
            io.BytesIO(b'[{"id":"documents"},{"id":"other"}]'),
            io.BytesIO(b'{"folders":[],"objects":[],"hasNext":false}'),
            io.BytesIO(b'{"folders":[],"objects":[{"name":"x","id":"1","updated_at":"date","metadata":{"size":1}}],"hasNext":false}')])
        with self.assertRaises(ValueError):
            client.inventory()

    def test_conflict(self):
        self.client.inventory.return_value["files"]["documents/société"] = {}
        with self.assertRaises(ValueError):
            self.save()

    def test_bad_path(self):
        client = storage()
        client.call = Mock(side_effect=[
            io.BytesIO(b'[{"id":"documents"}]'),
            io.BytesIO(b'{"folders":[],"objects":[{"name":"../piece"}],"hasNext":false}')])
        with self.assertRaises(ValueError):
            client.inventory()

    def test_targets(self):
        incident = "2024-02-02T00:00:00Z"
        self.assertTrue(pra.measure("2024-02-01T01:00:00Z", incident, "2024-02-02T04:59:00+01:00"))
        self.assertFalse(pra.measure("2024-02-01T00:00:00Z", incident, incident))
        self.assertFalse(pra.measure(incident, incident, "2024-02-02T04:00:00Z"))
        with self.assertRaises(ValueError):
            pra.measure(incident, incident, "2024-02-01T04:00:00Z")


if __name__ == "__main__":
    unittest.main()
