import unittest
from tempfile import TemporaryDirectory
from collecte import destination,store,Path,extract
class Tests(unittest.TestCase):
    companies=["MTG OI INVEST","MTG FRANCE INVEST","LA RUBANERIE","AJ-HOLD","MTG HOLDING","MTG HOTEL INVEST"]
    def test_tri(self):
        for c in self.companies:
            folder,kind=destination("Facture du 12/01/2027\nClient : "+c,self.companies)
            self.assertEqual(folder.parts[0],c)
            self.assertEqual(folder.parts[2],"2026-2027" if c=="AJ-HOLD" else "2027")
            self.assertEqual(kind,"Facture probable")
    def test_review(self):
        for s in ["MTG OI INVEST","Client : MTG HOLDING\nMTG OI INVEST","Client: AJ-HOLD\nDevis","Client: AJ-HOLD\nFacture du 01/02/2027"]:
            self.assertIsNone(destination("Facture du 12/01/2027\n"+s,self.companies))
    def test_atomic(self):
        with TemporaryDirectory() as d:
            root=Path(d).resolve()
            (root/"a").mkdir()
            b=b"%PDF-dummy"
            x=store(root,Path("a"),"../test.pdf",b)
            self.assertEqual(x,store(root,Path("a"),"x.pdf",b))
            self.assertNotEqual(x,store(root,Path("a"),"test.pdf",b+b))
            self.assertEqual(x.read_bytes(),b)
            (root/"link").symlink_to(root/"a")
            with self.assertRaises(ValueError):
                store(root,Path("link"),"test.pdf",b)
    def test_xml(self):
        with TemporaryDirectory() as d:
            f=Path(d)/"1"
            f.write_text("<Invoice><IssueDate>2026-12-01</IssueDate><AccountingCustomerParty><Party><PartyLegalEntity><RegistrationName>MTG HOLDING</RegistrationName></PartyLegalEntity></Party></AccountingCustomerParty></Invoice>")
            self.assertEqual(destination(extract(f)[0],self.companies)[0].parts[0],"MTG HOLDING")
    def test_building(self):
        from collecte import subdivision
        rules={"SCI":{"Site A":["rue du lac"],"Site B":["rue du bois"]}}
        rel=Path("SCI/Charges/2027-01")
        self.assertEqual(subdivision(Path("."),rel,"Rue du lac",rules),rel/"Site A")
        self.assertIsNone(subdivision(Path("."),rel,"rue du lac et rue du bois",rules))
