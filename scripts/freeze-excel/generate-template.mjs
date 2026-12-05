import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const sheets = {
  '01_customers.csv': 'customer_ref,name,contact_name,phone,email,address,notes',
  '02_projects.csv': 'project_code,name,customer_ref,status,contract_value,closed_at,notes',
  '03_vendors.csv': 'vendor_ref,name,contact_name,phone,email,address,bank_name,bank_account_number,bank_account_holder,is_active,notes',
  '04_materials_stock.csv': 'material_ref,sku,name,unit,category,reference_price,current_stock,as_of_date',
  '05_workers.csv': 'worker_ref,full_name,phone,is_active,notes',
  '06_finance_opening.csv': 'project_code,cutoff_date,material_cost,labor_cost,other_cost,notes',
  '07_open_kasbon.csv': 'kasbon_ref,worker_ref,project_code,advance_date,original_amount,remaining_amount,as_of_date,evidence_ref,notes',
  '08_open_invoices.csv': 'brand,invoice_number,customer_ref,project_code,issue_date,due_date,total_amount,paid_amount,remaining_amount,as_of_date,evidence_ref,notes',
  '09_invoice_sequences.csv': 'brand,year,last_number',
};

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || !args[0].trim() || args[0].startsWith('-')) {
    console.error('Pemakaian: node scripts/freeze-excel/generate-template.mjs <direktori-target>');
    process.exitCode = 1;
  } else {
    const target = resolve(args[0]);
    try {
      await mkdir(target, { recursive: true });
      for (const [file, header] of Object.entries(sheets)) {
        // BOM UTF-8 dan CRLF untuk Excel; flag wx melindungi data yang sudah diisi.
        await writeFile(join(target, file), `\uFEFF${header}\r\n`, { flag: 'wx', encoding: 'utf8' });
      }
      console.log(`${Object.keys(sheets).length} template CSV dibuat di ${target}`);
    } catch (error) {
      console.error(`Gagal membuat template: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
