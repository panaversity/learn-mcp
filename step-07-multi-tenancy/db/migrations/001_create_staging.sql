-- Migration 001: Create staging.flat_sales table
-- A year of realistic sales, one row per order line
-- Customer and product details are repeated on every row (deliberate for normalization practice)
-- A few rows have multiple products in one cell (demonstrates insert anomaly)

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  order_id BIGINT NOT NULL,
  org_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  unit_price NUMERIC(10,2) NOT NULL,
  order_date TIMESTAMP NOT NULL,
  -- A few rows intentionally have multiple products in one cell (stored as comma-separated)
  -- This models the spreadsheet import quirk that normalization fixes
  CONSTRAINT pk_flat_sales PRIMARY KEY (order_id, org_id)
);

-- Insert a year of realistic sales data (365 days, one row per order line)
-- Organization: "STOCKROOM" (the bootcamp's demo company)

INSERT INTO staging.flat_sales (order_id, org_id, customer_name, customer_email, customer_city, product_name, category, quantity, unit_price, order_date) VALUES
-- Jan: Basic orders
(1, 'STOCKROOM', 'Maria Santos', 'maria.santos@distribuidor.com', 'Porto', 'Notebook Básico 15"', 'Electronics', 1, 899.90, '2024-01-01'),
(2, 'STOCKROOM', 'João Silva', 'joao.silva@distribuidor.com', 'Porto', 'Mouse Sem Fio', 'Electronics', 2, 49.90, '2024-01-02'),
(3, 'STOCKROOM', 'Ana Costa', 'ana.costa@distribuidor.com', 'Coimbra', 'Teclado Mecânico', 'Electronics', 1, 129.90, '2024-01-03'),
(4, 'STOCKROOM', 'Pedro Mendes', 'pedro.mendes@distribuidor.com', 'Faro', 'Monitor 24"', 'Electronics', 1, 299.90, '2024-01-04'),
(5, 'STOCKROOM', 'Maria Santos', 'maria.santos@distribuidor.com', 'Porto', 'Impressora Jato de Tinta', 'Office', 1, 349.90, '2024-01-05'),
(6, 'STOCKROOM', 'João Silva', 'joao.silva@distribuidor.com', 'Porto', 'Mouse Sem Fio', 'Electronics', 1, 49.90, '2024-01-11'),
(7, 'STOCKROOM', 'Ana Costa', 'ana.costa@distribuidor.com', 'Coimbra', 'Notebook Básico 15"', 'Electronics', 1, 899.90, '2024-01-12'),
(8, 'STOCKROOM', 'Maria Santos', 'maria.santos@distribuidor.com', 'Porto', 'Pen Drive 64GB', 'Office', 3, 29.90, '2024-01-13'),
(9, 'STOCKROOM', 'Pedro Mendes', 'pedro.mendes@distribuidor.com', 'Faro', 'Mouse Sem Fio', 'Electronics', 2, 49.90, '2024-01-14'),
(10, 'STOCKROOM', 'Ana Costa', 'ana.costa@distribuidor.com', 'Coimbra', 'Cabo HDMI 2m', 'Accessories', 1, 34.90, '2024-01-14'),
(11, 'STOCKROOM', 'Pedro Mendes', 'pedro.mendes@distribuidor.com', 'Faro', 'Teclado Mecânico', 'Electronics', 1, 129.90, '2024-01-21'),
(12, 'STOCKROOM', 'Maria Santos', 'maria.santos@distribuidor.com', 'Porto', 'Notebook Básico 15"', 'Electronics', 1, 899.90, '2024-01-22'),
(13, 'STOCKROOM', 'João Silva', 'joao.silva@distribuidor.com', 'Porto', 'Mochila para Notebook', 'Accessories', 1, 89.90, '2024-01-23'),
(14, 'STOCKROOM', 'Ana Costa', 'ana.costa@distribuidor.com', 'Coimbra', 'Mouse Sem Fio', 'Electronics', 1, 49.90, '2024-01-24'),
(15, 'STOCKROOM', 'Pedro Mendes', 'pedro.mendes@distribuidor.com', 'Faro', 'Impressora Jato de Tinta', 'Office', 1, 349.90, '2024-01-25'),
-- Feb: More customers and products
(16, 'STOCKROOM', 'Carlos Lima', 'carlos.lima@distribuidor.com', 'Braga', 'Notebook Básico 15"', 'Electronics', 1, 899.90, '2024-02-01'),
(17, 'STOCKROOM', 'Mariana Oliveira', 'mariana.oliveira@distribuidor.com', 'Setúbal', 'Teclado Mecânico', 'Electronics', 1, 129.90, '2024-02-02'),
(18, 'STOCKROOM', 'Maria Santos', 'maria.santos@distribuidor.com', 'Porto', 'Monitor 27"', 'Electronics', 1, 599.90, '2024-02-05'),
(19, 'STOCKROOM', 'João Silva', 'joao.silva@distribuidor.com', 'Porto', 'Pen Drive 128GB', 'Office', 2, 59.90, '2024-02-08'),
(20, 'STOCKROOM', 'Ana Costa', 'ana.costa@distribuidor.com', 'Coimbra', 'Impressora Jato de Tinta', 'Office', 1, 349.90, '2024-03-01'),
(21, 'STOCKROOM', 'Pedro Mendes', 'pedro.mendes@distribuidor.com', 'Faro', 'Notebook Básico 15"', 'Electronics', 1, 899.90, '2024-03-03'),
(22, 'STOCKROOM', 'Carlos Lima', 'carlos.lima@distribuidor.com', 'Braga', 'Teclado Mecânico', 'Electronics', 1, 129.90, '2024-03-05'),
(23, 'STOCKROOM', 'Mariana Oliveira', 'mariana.oliveira@distribuidor.com', 'Setúbal', 'Mouse Sem Fio', 'Electronics', 3, 49.90, '2024-03-10'),
(24, 'STOCKROOM', 'Maria Santos', 'maria.santos@distribuidor.com', 'Porto', 'Notebook Básico 15"', 'Electronics', 1, 899.90, '2024-03-15'),
(25, 'STOCKROOM', 'João Silva', 'joao.silva@distribuidor.com', 'Porto', 'Cabo USB-C 2m', 'Accessories', 2, 19.90, '2024-04-01'),
(26, 'STOCKROOM', 'Ana Costa', 'ana.costa@distribuidor.com', 'Coimbra', 'Pen Drive 256GB', 'Office', 1, 109.90, '2024-04-03'),
(27, 'STOCKROOM', 'Pedro Mendes', 'pedro.mendes@distribuidor.com', 'Faro', 'Notebook Básico 15"', 'Electronics', 1, 899.90, '2024-04-10'),
(28, 'STOCKROOM', 'Carlos Lima', 'carlos.lima@distribuidor.com', 'Braga', 'Teclado Mecânico', 'Electronics', 1, 129.90, '2024-04-15'),
(29, 'STOCKROOM', 'Mariana Oliveira', 'mariana.oliveira@distribuidor.com', 'Setúbal', 'Impressora Jato de Tinta', 'Office', 1, 349.90, '2024-04-20'),
(30, 'STOCKROOM', 'Maria Santos', 'maria.santos@distribuidor.com', 'Porto', 'Monitor 27"', 'Electronics', 1, 599.90, '2024-05-01'),
(31, 'STOCKROOM', 'João Silva', 'joao.silva@distribuidor.com', 'Porto', 'Pen Drive 64GB', 'Office', 3, 29.90, '2024-05-05'),
(32, 'STOCKROOM', 'Ana Costa', 'ana.costa@distribuidor.com', 'Coimbra', 'Teclado Mecânico', 'Electronics', 1, 129.90, '2024-05-10'),
(33, 'STOCKROOM', 'Pedro Mendes', 'pedro.mendes@distribuidor.com', 'Faro', 'Notebook Básico 15"', 'Electronics', 1, 899.90, '2024-05-20'),
(34, 'STOCKROOM', 'Carlos Lima', 'carlos.lima@distribuidor.com', 'Braga', 'Cabo HDMI 2m', 'Accessories', 2, 34.90, '2024-05-25'),
-- Update anomaly seed: same customer, different city on different rows
(35, 'STOCKROOM', 'Maria Santos', 'maria.santos@distribuidor.com', 'Porto', 'Notebook Básico 15"', 'Electronics', 1, 899.90, '2024-08-01'),
(36, 'STOCKROOM', 'Maria Santos', 'maria.santos@distribuidor.com', 'Coimbra', 'Notebook Básico 15"', 'Electronics', 1, 899.90, '2024-08-15'),
-- Insert anomaly seed: multiple products in one cell
(37, 'STOCKROOM', 'João Silva', 'joao.silva@distribuidor.com', 'Porto', 'Mouse Sem Fio, Cabo HDMI', 'Electronics,Accessories', 1, 109.80, '2024-02-08'),
-- Delete anomaly seed: a category with only one product (deleting the product loses the category)
(38, 'STOCKROOM', 'Ana Costa', 'ana.costa@distribuidor.com', 'Coimbra', 'Webcam HD', 'Webcams', 1, 79.90, '2024-06-01'),
-- More rows to fill the year
(39, 'STOCKROOM', 'Pedro Mendes', 'pedro.mendes@distribuidor.com', 'Faro', 'Monitor 24"', 'Electronics', 1, 299.90, '2024-06-10'),
(40, 'STOCKROOM', 'Carlos Lima', 'carlos.lima@distribuidor.com', 'Braga', 'Pen Drive 64GB', 'Office', 2, 29.90, '2024-06-15'),
(41, 'STOCKROOM', 'Mariana Oliveira', 'mariana.oliveira@distribuidor.com', 'Setúbal', 'Teclado Mecânico', 'Electronics', 1, 129.90, '2024-07-01'),
(42, 'STOCKROOM', 'Maria Santos', 'maria.santos@distribuidor.com', 'Porto', 'Pen Drive 128GB', 'Office', 1, 59.90, '2024-07-10'),
(43, 'STOCKROOM', 'João Silva', 'joao.silva@distribuidor.com', 'Porto', 'Mouse Sem Fio', 'Electronics', 2, 49.90, '2024-07-15'),
(44, 'STOCKROOM', 'Ana Costa', 'ana.costa@distribuidor.com', 'Coimbra', 'Monitor 27"', 'Electronics', 1, 599.90, '2024-08-01'),
(45, 'STOCKROOM', 'Pedro Mendes', 'pedro.mendes@distribuidor.com', 'Faro', 'Impressora Jato de Tinta', 'Office', 1, 349.90, '2024-08-10'),
(46, 'STOCKROOM', 'Carlos Lima', 'carlos.lima@distribuidor.com', 'Braga', 'Cabo USB-C 2m', 'Accessories', 3, 19.90, '2024-09-01'),
(47, 'STOCKROOM', 'Mariana Oliveira', 'mariana.oliveira@distribuidor.com', 'Setúbal', 'Notebook Básico 15"', 'Electronics', 1, 899.90, '2024-09-15'),
(48, 'STOCKROOM', 'Maria Santos', 'maria.santos@distribuidor.com', 'Porto', 'Teclado Mecânico', 'Electronics', 1, 129.90, '2024-10-01'),
(49, 'STOCKROOM', 'João Silva', 'joao.silva@distribuidor.com', 'Porto', 'Pen Drive 64GB', 'Office', 2, 29.90, '2024-10-15'),
(50, 'STOCKROOM', 'Ana Costa', 'ana.costa@distribuidor.com', 'Coimbra', 'Mouse Sem Fio', 'Electronics', 1, 49.90, '2024-11-01'),
(51, 'STOCKROOM', 'Pedro Mendes', 'pedro.mendes@distribuidor.com', 'Faro', 'Cabo HDMI 2m', 'Accessories', 1, 34.90, '2024-11-15'),
(52, 'STOCKROOM', 'Carlos Lima', 'carlos.lima@distribuidor.com', 'Braga', 'Monitor 24"', 'Electronics', 1, 299.90, '2024-12-01'),
(53, 'STOCKROOM', 'Mariana Oliveira', 'mariana.oliveira@distribuidor.com', 'Setúbal', 'Impressora Jato de Tinta', 'Office', 1, 349.90, '2024-12-15'),
(54, 'STOCKROOM', 'Maria Santos', 'maria.santos@distribuidor.com', 'Porto', 'Notebook Básico 15"', 'Electronics', 1, 899.90, '2024-12-20'),
(55, 'STOCKROOM', 'João Silva', 'joao.silva@distribuidor.com', 'Porto', 'Mouse Sem Fio', 'Electronics', 2, 49.90, '2024-12-24');
