"""Read confirmed Finance costs from the existing Google Sheets ledger."""
import datetime as dt
import math
import re
import urllib.parse

COST_SHEET = 'COST ITEMS'
COLUMNS = {
    'cost_id': ('cost id',),
    'project_no': ('project no', 'project number', 'no proyek'),
    'item_name': ('deskripsi', 'description', 'item', 'item name', 'nama barang', 'item description'),
    'cost_date': ('tanggal', 'cost date', 'date', 'purchase date', 'tanggal nota', 'transaction date'),
    'quantity': ('jumlah', 'qty', 'quantity'),
    'unit_cost': ('harga satuan', 'unit price', 'unit cost'),
    'amount': ('total biaya', 'total cost', 'amount'),
    'purchase_ref': ('purchase id',),
    'document_ref': ('document reference', 'document ref'),
    'status': ('status', 'verification status', 'cost status'),
}


def column_map(header):
    names = [' '.join(str(cell).lower().split()) for cell in header]
    result = {}
    for field, labels in COLUMNS.items():
        matches = [i for i, name in enumerate(names) if name in labels]
        if len(matches) != 1:
            raise ValueError(f'COST ITEMS: kolom {field} tidak ditemukan atau tidak unik.')
        result[field] = matches[0]
    return result


def cell(row, index):
    return row[index] if index < len(row) else ''


def text(value):
    return str(value).strip()


def number(value):
    if value == '':
        return None
    if type(value) not in (int, float) or not math.isfinite(value):
        raise ValueError('Angka harus berupa sel numerik Google Sheets, bukan teks.')
    return value


def cost_date(value):
    if value == '':
        return None
    if type(value) in (int, float) and math.isfinite(value) and int(value) == value:
        return (dt.date(1899, 12, 30) + dt.timedelta(days=int(value))).isoformat()
    value = text(value)
    for fmt in ('%Y-%m-%d', '%d/%m/%Y'):
        try:
            return dt.datetime.strptime(value, fmt).date().isoformat()
        except ValueError:
            pass
    raise ValueError('Tanggal COST ITEMS tidak valid.')


def parse_cost_items(values):
    if not values:
        raise ValueError('COST ITEMS tidak memiliki header.')
    columns = column_map(values[0])
    by_id = {}
    by_transfer = {}
    for i, raw in enumerate(values[1:], 2):
        row = {key: cell(raw, col) for key, col in columns.items()}
        if text(row['status']).upper() != 'CONFIRMED':
            continue
        code = text(row['project_no'])
        if code.lower() == 'operasional ws':
            continue
        try:
            if not re.fullmatch(r'[0-9]+', code):
                raise ValueError('Kode proyek kosong/tidak valid; jangan alokasikan berdasarkan nama.')
            item = {
                'cost_id': text(row['cost_id']).upper(),
                'project_no': code.lstrip('0') or '0',
                'item_name': text(row['item_name']) or None,
                'cost_date': cost_date(row['cost_date']),
                'quantity': number(row['quantity']),
                'unit_cost': number(row['unit_cost']),
                'amount': number(row['amount']),
                'purchase_ref': text(row['purchase_ref']) or None,
                'document_ref': text(row['document_ref']) or None,
            }
            if not item['cost_id'] or item['amount'] is None:
                raise ValueError('Cost ID dan Total Biaya wajib ada.')
            ref = item['document_ref'] or ''
            if ref.upper().startswith('WS:'):
                ref = 'WS:' + ref[3:].lower()
                item['document_ref'] = ref
                prior = by_transfer.setdefault(ref, item)
                if prior != item:
                    raise ValueError('ID Serah Terima dipakai pada lebih dari satu baris berbeda.')
            prior = by_id.setdefault(item['cost_id'], item)
            if prior != item:
                raise ValueError('Cost ID dipakai pada lebih dari satu baris berbeda.')
        except (ValueError, OverflowError) as exc:
            raise ValueError(f'COST ITEMS baris {i}: {exc}') from exc
    return list(by_id.values())


def fetch_cost_values(http_json, spreadsheet_id, access_token):
    sheet = urllib.parse.quote(f"'{COST_SHEET}'", safe='')
    url = f'https://sheets.googleapis.com/v4/spreadsheets/{spreadsheet_id}/values/{sheet}'
    status, data = http_json(url + '?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER',
                             headers={'Authorization': f'Bearer {access_token}'})
    if status != 200 or not isinstance(data, dict):
        raise RuntimeError(f'COST ITEMS tidak dapat dibaca (HTTP {status}).')
    return data.get('values', [])
