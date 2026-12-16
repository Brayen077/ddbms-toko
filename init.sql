-- Skema yang SAMA dipasang di setiap shard.
-- Fragmentasi horizontal (hash md5(customer_id) mod N):
--   customers, accounts, orders  -> di-shard, ketiganya ber-kunci customer_id (co-located)
-- Replikasi penuh (ada di semua shard):
--   products                      -> tabel referensi kecil, jarang ditulis, sering di-JOIN

CREATE TABLE IF NOT EXISTS customers (
  id         INT PRIMARY KEY,
  name       TEXT NOT NULL,
  region     TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounts (
  customer_id INT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  balance     NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (balance >= 0)
);

CREATE TABLE IF NOT EXISTS products (
  id    INT PRIMARY KEY,
  name  TEXT NOT NULL,
  price NUMERIC(14,2) NOT NULL CHECK (price >= 0)
);

CREATE TABLE IF NOT EXISTS orders (
  id          BIGSERIAL PRIMARY KEY,
  customer_id INT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  product_id  INT NOT NULL REFERENCES products(id),
  qty         INT NOT NULL CHECK (qty > 0),
  total       NUMERIC(14,2) NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_customers_region ON customers(region);
