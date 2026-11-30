// Migrations versionadas. Nunca editar uma migration já aplicada: crie uma nova.
// Convenções: dinheiro em centavos (INTEGER), estoque em REAL, datas em ISO-8601 UTC (TEXT),
// booleanos 0/1, JSON em TEXT. store_id obrigatório em dados de negócio.

export const migrations: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: /* sql */ `
CREATE TABLE stores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  tagline TEXT,
  timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
  currency TEXT NOT NULL DEFAULT 'BRL',
  phone TEXT,
  whatsapp TEXT,
  email TEXT,
  address TEXT,
  logo_url TEXT,
  hero_image_url TEXT,
  base_prep_minutes INTEGER NOT NULL DEFAULT 30,
  base_delivery_minutes INTEGER NOT NULL DEFAULT 20,
  extra_minutes INTEGER NOT NULL DEFAULT 0,
  min_order_cents INTEGER NOT NULL DEFAULT 0,
  capacity_per_slot INTEGER NOT NULL DEFAULT 0,
  slot_minutes INTEGER NOT NULL DEFAULT 30,
  paused INTEGER NOT NULL DEFAULT 0,
  pause_reason TEXT,
  delivery_enabled INTEGER NOT NULL DEFAULT 1,
  pickup_enabled INTEGER NOT NULL DEFAULT 1,
  payment_methods TEXT NOT NULL DEFAULT '["PIX","CARD_ONLINE","CASH","CARD_ON_DELIVERY"]',
  auto_accept INTEGER NOT NULL DEFAULT 0,
  kitchen_can_accept INTEGER NOT NULL DEFAULT 0,
  allow_negative_stock INTEGER NOT NULL DEFAULT 0,
  hide_out_of_stock INTEGER NOT NULL DEFAULT 0,
  customer_cancel_minutes INTEGER NOT NULL DEFAULT 5,
  cancellation_policy TEXT,
  privacy_text_version TEXT NOT NULL DEFAULT 'v1',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE business_hours (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  opens TEXT NOT NULL,
  closes TEXT NOT NULL
);
CREATE INDEX idx_hours_store ON business_hours(store_id, weekday);

CREATE TABLE hour_exceptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  date TEXT NOT NULL,
  closed INTEGER NOT NULL DEFAULT 1,
  opens TEXT,
  closes TEXT,
  note TEXT
);
CREATE UNIQUE INDEX idx_hour_exceptions ON hour_exceptions(store_id, date);

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_users_email ON users(store_id, email);

CREATE TABLE customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  birth_date TEXT,
  marketing_consent INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  anonymized_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_customers_phone ON customers(store_id, phone);

CREATE TABLE consents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  type TEXT NOT NULL,
  granted INTEGER NOT NULL,
  text_version TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_consents_customer ON consents(customer_id, created_at);

CREATE TABLE sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('USER','CUSTOMER')),
  user_id INTEGER REFERENCES users(id),
  customer_id INTEGER REFERENCES customers(id),
  ip TEXT,
  user_agent TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE otp_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL,
  phone TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_otp_phone ON otp_codes(store_id, phone, created_at);

CREATE TABLE addresses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  label TEXT,
  street TEXT NOT NULL,
  number TEXT NOT NULL,
  complement TEXT,
  district TEXT NOT NULL,
  city TEXT NOT NULL,
  state TEXT NOT NULL,
  zip TEXT NOT NULL,
  reference TEXT,
  lat REAL,
  lng REAL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_addresses_customer ON addresses(customer_id);

CREATE TABLE categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  visible INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_categories_slug ON categories(store_id, slug);

CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  category_id INTEGER NOT NULL REFERENCES categories(id),
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT,
  image_url TEXT,
  sku TEXT,
  price_cents INTEGER NOT NULL,
  promo_price_cents INTEGER,
  promo_starts_at TEXT,
  promo_ends_at TEXT,
  cost_cents INTEGER,
  tags TEXT NOT NULL DEFAULT '[]',
  allergens TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','PAUSED','HIDDEN')),
  featured INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  available_days TEXT NOT NULL DEFAULT '[0,1,2,3,4,5,6]',
  available_from TEXT,
  available_to TEXT,
  serves INTEGER,
  pieces INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_products_slug ON products(store_id, slug);
CREATE INDEX idx_products_category ON products(category_id, position);

CREATE TABLE option_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  min_select INTEGER NOT NULL DEFAULT 0,
  max_select INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES option_groups(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE inventory_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL,
  unit TEXT NOT NULL,
  stock_qty REAL NOT NULL DEFAULT 0,
  min_qty REAL NOT NULL DEFAULT 0,
  unit_cost_cents INTEGER NOT NULL DEFAULT 0,
  supplier TEXT,
  perishable INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE recipe_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id),
  quantity REAL NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_recipe_product ON recipe_items(product_id);

CREATE TABLE stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id),
  type TEXT NOT NULL CHECK (type IN ('IN','OUT','REVERSAL','LOSS','ADJUST','INVENTORY')),
  quantity REAL NOT NULL,
  balance_after REAL NOT NULL,
  unit_cost_cents INTEGER,
  reason TEXT,
  order_id TEXT,
  user_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_movements_item ON stock_movements(inventory_item_id, created_at);
CREATE INDEX idx_movements_order ON stock_movements(order_id);

CREATE TABLE delivery_zones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('DISTRICT','ZIP_RANGE')),
  districts TEXT NOT NULL DEFAULT '[]',
  zip_start TEXT,
  zip_end TEXT,
  fee_cents INTEGER NOT NULL DEFAULT 0,
  free_above_cents INTEGER,
  min_order_cents INTEGER NOT NULL DEFAULT 0,
  extra_minutes INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE coupons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  code TEXT NOT NULL,
  description TEXT,
  type TEXT NOT NULL CHECK (type IN ('PERCENT','FIXED','FREE_DELIVERY')),
  value INTEGER NOT NULL DEFAULT 0,
  max_discount_cents INTEGER,
  min_order_cents INTEGER NOT NULL DEFAULT 0,
  max_uses INTEGER,
  max_uses_per_customer INTEGER,
  first_order_only INTEGER NOT NULL DEFAULT 0,
  category_ids TEXT NOT NULL DEFAULT '[]',
  starts_at TEXT,
  ends_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_coupons_code ON coupons(store_id, code);

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  public_number TEXT NOT NULL,
  seq INTEGER NOT NULL,
  tracking_token TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'WEB',
  customer_id INTEGER REFERENCES customers(id),
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  fulfillment TEXT NOT NULL CHECK (fulfillment IN ('DELIVERY','PICKUP')),
  status TEXT NOT NULL,
  payment_method TEXT NOT NULL,
  payment_status TEXT NOT NULL,
  subtotal_cents INTEGER NOT NULL,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  delivery_fee_cents INTEGER NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL,
  change_for_cents INTEGER,
  coupon_id INTEGER REFERENCES coupons(id),
  coupon_code TEXT,
  notes TEXT,
  address TEXT,
  zone_name TEXT,
  estimated_min INTEGER,
  estimated_max INTEGER,
  promised_at TEXT,
  courier_id INTEGER REFERENCES users(id),
  courier_name TEXT,
  stock_committed INTEGER NOT NULL DEFAULT 0,
  cost_cents INTEGER,
  cancel_reason TEXT,
  problem_reason TEXT,
  delivery_attempts INTEGER NOT NULL DEFAULT 0,
  delivery_evidence TEXT,
  print_count INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  confirmed_at TEXT,
  preparation_started_at TEXT,
  ready_at TEXT,
  dispatched_at TEXT,
  completed_at TEXT,
  cancelled_at TEXT
);
CREATE UNIQUE INDEX idx_orders_public ON orders(store_id, public_number);
CREATE UNIQUE INDEX idx_orders_idem ON orders(store_id, idempotency_key);
CREATE INDEX idx_orders_status ON orders(store_id, status, created_at);
CREATE INDEX idx_orders_customer ON orders(customer_id, created_at);
CREATE INDEX idx_orders_created ON orders(store_id, created_at);

CREATE TABLE order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders(id),
  product_id INTEGER REFERENCES products(id),
  category_id INTEGER,
  name TEXT NOT NULL,
  unit_price_cents INTEGER NOT NULL,
  options_price_cents INTEGER NOT NULL DEFAULT 0,
  quantity INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,
  options TEXT NOT NULL DEFAULT '[]',
  allergens TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  unit_cost_cents INTEGER,
  ready INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_order_items_order ON order_items(order_id);

CREATE TABLE order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders(id),
  type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  actor_type TEXT NOT NULL,
  actor_id INTEGER,
  actor_name TEXT,
  reason TEXT,
  data TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_order_events_order ON order_events(order_id, created_at);

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  provider TEXT NOT NULL,
  provider_reference TEXT NOT NULL,
  method TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL,
  pix_code TEXT,
  checkout_url TEXT,
  expires_at TEXT,
  paid_at TEXT,
  refunded_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_payments_provider ON payments(provider, provider_reference);
CREATE INDEX idx_payments_order ON payments(order_id);

CREATE TABLE webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  type TEXT,
  payload TEXT,
  result TEXT,
  received_at TEXT NOT NULL,
  processed_at TEXT
);
CREATE UNIQUE INDEX idx_webhook_events ON webhook_events(provider, event_id);

CREATE TABLE coupon_redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  coupon_id INTEGER NOT NULL REFERENCES coupons(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  customer_phone TEXT NOT NULL,
  discount_cents INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('RESERVED','CONFIRMED','RELEASED')),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_redemptions_coupon ON coupon_redemptions(coupon_id, status);

CREATE TABLE outbox_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  store_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  aggregate_version INTEGER,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENT','FAILED','DEAD','SKIPPED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX idx_outbox_status ON outbox_events(status, next_attempt_at);

CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id INTEGER,
  actor_name TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  before TEXT,
  after TEXT,
  ip TEXT,
  user_agent TEXT,
  request_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_created ON audit_logs(store_id, created_at);
CREATE INDEX idx_audit_entity ON audit_logs(entity, entity_id);

-- Auditoria imutável (RNF-012): bloqueia UPDATE/DELETE.
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit_logs é imutável'); END;
CREATE TRIGGER audit_logs_no_delete BEFORE DELETE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit_logs é imutável'); END;
CREATE TRIGGER order_events_no_update BEFORE UPDATE ON order_events BEGIN SELECT RAISE(ABORT, 'order_events é imutável'); END;
CREATE TRIGGER order_events_no_delete BEFORE DELETE ON order_events BEGIN SELECT RAISE(ABORT, 'order_events é imutável'); END;
CREATE TRIGGER stock_movements_no_delete BEFORE DELETE ON stock_movements BEGIN SELECT RAISE(ABORT, 'stock_movements é imutável'); END;

CREATE TABLE cash_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  opened_by INTEGER NOT NULL REFERENCES users(id),
  opened_by_name TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  opening_cents INTEGER NOT NULL DEFAULT 0,
  closed_by INTEGER REFERENCES users(id),
  closed_by_name TEXT,
  closed_at TEXT,
  expected_cents INTEGER,
  counted_cents INTEGER,
  difference_cents INTEGER,
  note TEXT
);

CREATE TABLE cash_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES cash_sessions(id),
  type TEXT NOT NULL CHECK (type IN ('SUPPLY','WITHDRAWAL')),
  amount_cents INTEGER NOT NULL,
  reason TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  user_name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    sql: /* sql */ `
-- Imagens armazenadas no próprio banco (logo e capa da loja). Servidas em /media/{id}.
CREATE TABLE media (
  id TEXT PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  purpose TEXT NOT NULL CHECK (purpose IN ('STORE_LOGO','STORE_HERO')),
  mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp')),
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_media_store ON media(store_id, purpose);
`,
  },
]
