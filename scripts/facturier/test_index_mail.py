import unittest
from index_mail import classify, build


class TestTri(unittest.TestCase):
    def test_company(self):
        self.assertIsNone(classify("MTG France Invest", "Facture.pdf", "MTG OI INVEST"))
        self.assertIsNone(classify("MTG OI INVEST", "photo.png", "MTG OI INVEST"))

    def test_variantes(self):
        self.assertEqual(classify("", "Facture_MTGOIINVESTSAS.pdf", "MTG OI INVEST"), "Facture probable")
        self.assertIsNone(classify("MTG OI INVEST", "MTG France Invest facture.pdf", "MTG OI INVEST"))
        self.assertIsNone(classify("MTG", "OI INVEST.pdf", "MTG OI INVEST"))
        self.assertIsNone(classify("", "Facture_MTGOIINVESTMENT.pdf", "MTG OI INVEST"))

    def test_tri(self):
        for name, kind in [("Facture.pdf", "Facture probable"), ("Avoir.xml", "Avoir probable"),
                           ("devis facture.pdf", "À examiner"), ("Relevé.pdf", "À examiner")]:
            self.assertEqual(classify("MTG OI-INVEST", name, "MTG OI INVEST"), kind)

    def test_minimal(self):
        result = build({9:"MTG OI INVEST confidentiel"}, {9:["facture.pdf"]}, "MTG OI INVEST", "s")
        self.assertNotIn("confidentiel", str(result))
        self.assertEqual(result["rows"][0]["id"], "9:1")
