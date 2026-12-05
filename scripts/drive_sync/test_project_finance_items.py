import unittest

from project_finance_items import parse_cost_items

HEADER = ['Cost ID', 'Purchase ID', 'Project No', 'Tanggal', 'Deskripsi', 'Jumlah', 'Harga Satuan',
          'Total Biaya', 'Status', 'Document Reference']
DIRECT = ['COST-1', 'PUR-7', '083', 46000, 'Sekrup', 2.5, 12000.5, 30001, 'CONFIRMED', 'DOC-7']
WAREHOUSE = ['COST-2', '', '83', '2026-11-26', 'Multipleks', 3, '', 70000, 'CONFIRMED',
             'WS:10000000-0000-4000-8000-000000000001']


class CostItemsTest(unittest.TestCase):
    def test_confirmed_items_preserve_rupiah_quantity_and_reference(self):
        rows = parse_cost_items([HEADER, DIRECT, WAREHOUSE,
                                 [*DIRECT[:2], 'operasional ws', *DIRECT[3:]],
                                 [*DIRECT[:8], 'PENDING', DIRECT[9]],
                                 DIRECT.copy()])
        self.assertEqual(sum(x['amount'] for x in rows), 100001)
        self.assertEqual(rows[0]['project_no'], '83')
        self.assertEqual(rows[0]['cost_date'], '2025-12-09')
        self.assertEqual(rows[0]['quantity'], 2.5)
        self.assertEqual(rows[0]['unit_cost'], 12000.5)
        self.assertEqual(rows[1]['document_ref'], WAREHOUSE[-1])
        self.assertIsNone(rows[1]['unit_cost'])

    def test_different_items_cannot_reuse_cost_id_or_warehouse_reference(self):
        with self.assertRaisesRegex(ValueError, 'Cost ID'):
            parse_cost_items([HEADER, DIRECT, [*DIRECT[:7], 100, *DIRECT[8:]]])
        with self.assertRaisesRegex(ValueError, 'ID Serah Terima'):
            parse_cost_items([HEADER, WAREHOUSE, ['COST-3', *WAREHOUSE[1:-1], WAREHOUSE[-1].lower()]])

    def test_bad_project_or_localized_amount_rejects_snapshot(self):
        with self.assertRaisesRegex(ValueError, 'Kode proyek'):
            parse_cost_items([HEADER, [*DIRECT[:2], '83 proyek', *DIRECT[3:]]])
        with self.assertRaisesRegex(ValueError, 'sel numerik'):
            parse_cost_items([HEADER, [*DIRECT[:7], 'Rp 30.001', *DIRECT[8:]]])

    def test_split_receipt_is_not_deduplicated_by_document(self):
        rows = parse_cost_items([HEADER, DIRECT, ['COST-3', DIRECT[1], '87', *DIRECT[3:]]])
        self.assertEqual([(x['project_no'], x['amount']) for x in rows], [('83', 30001), ('87', 30001)])


if __name__ == '__main__':
    unittest.main()
