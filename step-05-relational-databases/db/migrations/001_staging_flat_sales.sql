CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE staging.flat_sales (
  source_row BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT 'demo-stockroom',
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_name TEXT NOT NULL,
  quantity TEXT NOT NULL,
  unit_price TEXT NOT NULL
);

-- 240 orders spread across a full year, with repeat customers and products.
INSERT INTO staging.flat_sales
  (order_id, order_date, customer_name, customer_email, customer_city,
   product_name, category_name, quantity, unit_price)
SELECT
  'SO-' || lpad(n::text, 5, '0'),
  DATE '2025-01-01' + ((n * 37) % 365),
  (ARRAY['Amina Yusuf','Bilal Ahmed','Chen Wei','Diana Okafor','Ethan Brooks','Farah Khan','Grace Mwangi','Hassan Ali','Imani Cole','Jonas Meyer','Kavita Shah','Leo Martin'])[1 + ((n * 7) % 12)],
  lower((ARRAY['amina.yusuf','bilal.ahmed','chen.wei','diana.okafor','ethan.brooks','farah.khan','grace.mwangi','hassan.ali','imani.cole','jonas.meyer','kavita.shah','leo.martin'])[1 + ((n * 7) % 12)]) || '@example.test',
  (ARRAY['Karachi','Lahore','Islamabad','Nairobi','Accra','Lagos','Dubai','Singapore'])[1 + ((n * 3) % 8)],
  (ARRAY['Thermal Label Roll','Handheld Scanner','Packing Tape','Shipping Scale','Receipt Printer','Barcode Labels','Carton Sealer','Desk Scanner'])[1 + ((n * 5) % 8)],
  (ARRAY['Labels','Scanners','Packing','Scales','Printers','Labels','Packing','Scanners'])[1 + ((n * 5) % 8)],
  (1 + (n % 24))::text,
  (ARRAY[12.50, 89.00, 4.75, 64.00, 145.00, 18.25, 210.00, 72.00])[1 + ((n * 5) % 8)]::text
FROM generate_series(1, 240) AS series(n);

-- These rows deliberately preserve spreadsheet cells containing lists.
INSERT INTO staging.flat_sales
  (order_id, order_date, customer_name, customer_email, customer_city,
   product_name, category_name, quantity, unit_price)
VALUES
  ('SO-MULTI-001', DATE '2025-03-12', 'Amina Yusuf', 'amina.yusuf@example.test', 'Karachi', 'Thermal Label Roll, Packing Tape', 'Labels, Packing', '12, 6', '12.50, 4.75'),
  ('SO-MULTI-002', DATE '2025-07-08', 'Chen Wei', 'chen.wei@example.test', 'Islamabad', 'Handheld Scanner, Barcode Labels, Packing Tape', 'Scanners, Labels, Packing', '2, 20, 8', '89.00, 18.25, 4.75'),
  ('SO-MULTI-003', DATE '2025-11-21', 'Grace Mwangi', 'grace.mwangi@example.test', 'Nairobi', 'Receipt Printer, Shipping Scale', 'Printers, Scales', '1, 2', '145.00, 64.00');
