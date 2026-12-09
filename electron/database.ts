import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

export const documentTypes = [
  "INVOICE",
  "PROFORMA",
  "QUOTE",
  "PURCHASE_ORDER",
  "RECEIPT",
  "CREDIT_NOTE",
] as const;

const prefixes: Record<(typeof documentTypes)[number], string> = {
  INVOICE: "FAC",
  PROFORMA: "PRO",
  QUOTE: "DEV",
  PURCHASE_ORDER: "BC",
  RECEIPT: "REC",
  CREDIT_NOTE: "AV",
};

const schema = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS business_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '', website TEXT NOT NULL DEFAULT '', rc TEXT NOT NULL DEFAULT '',
  nif TEXT NOT NULL DEFAULT '', nis TEXT NOT NULL DEFAULT '', ai TEXT NOT NULL DEFAULT '',
  bank_info TEXT NOT NULL DEFAULT '', footer TEXT NOT NULL DEFAULT '',
  logo_path TEXT NOT NULL DEFAULT '', signature_path TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO business_settings (id, updated_at) VALUES (1, datetime('now'));
CREATE TABLE IF NOT EXISTS tax_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  default_rate REAL, price_mode TEXT NOT NULL DEFAULT 'HT' CHECK (price_mode IN ('HT', 'TTC')),
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO tax_settings (id, updated_at) VALUES (1, datetime('now'));
CREATE TABLE IF NOT EXISTS document_sequences (
  id INTEGER PRIMARY KEY, type TEXT NOT NULL, year INTEGER NOT NULL, prefix TEXT NOT NULL,
  next_number INTEGER NOT NULL CHECK (next_number >= 1), start_number INTEGER NOT NULL CHECK (start_number >= 1),
  UNIQUE(type, year)
);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', nif TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY, number TEXT UNIQUE, type TEXT NOT NULL, status TEXT NOT NULL,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  customer_snapshot TEXT NOT NULL, business_snapshot TEXT NOT NULL, tax_snapshot TEXT NOT NULL,
  subtotal_ht REAL NOT NULL DEFAULT 0, total_tax REAL NOT NULL DEFAULT 0, total_ttc REAL NOT NULL DEFAULT 0,
  paid_amount REAL NOT NULL DEFAULT 0, balance REAL NOT NULL DEFAULT 0,
  issue_date TEXT NOT NULL, due_date TEXT NOT NULL DEFAULT '', validity_days INTEGER,
  payment_terms TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
  cancel_reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_documents_type_date ON documents(type, issue_date);
CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);
CREATE INDEX IF NOT EXISTS idx_documents_customer ON documents(customer_id);
CREATE TABLE IF NOT EXISTS document_items (
  id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id),
  description TEXT NOT NULL, quantity REAL NOT NULL, unit_price REAL NOT NULL,
  discount REAL NOT NULL DEFAULT 0, tax_rate REAL, line_ht REAL NOT NULL,
  tax_amount REAL NOT NULL, line_ttc REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_document_items_document ON document_items(document_id);
CREATE TABLE IF NOT EXISTS service_suggestions (
  id INTEGER PRIMARY KEY,
  description TEXT NOT NULL COLLATE NOCASE UNIQUE,
  unit_price REAL NOT NULL CHECK (unit_price >= 0),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS note_suggestions (
  id INTEGER PRIMARY KEY,
  text TEXT NOT NULL COLLATE NOCASE UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS document_relations (
  id INTEGER PRIMARY KEY, source_document_id INTEGER NOT NULL REFERENCES documents(id),
  target_document_id INTEGER NOT NULL REFERENCES documents(id),
  relation_type TEXT NOT NULL, created_at TEXT NOT NULL,
  UNIQUE(source_document_id, target_document_id, relation_type)
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES documents(id),
  receipt_document_id INTEGER REFERENCES documents(id), amount REAL NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL, payment_date TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);
CREATE TABLE IF NOT EXISTS document_status_history (
  id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id),
  old_status TEXT NOT NULL, new_status TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS document_numbering_history (
  id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES documents(id),
  type TEXT NOT NULL, year INTEGER NOT NULL, prefix TEXT NOT NULL, sequence_number INTEGER NOT NULL,
  document_number TEXT NOT NULL UNIQUE, issued_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS word_documents (
  id INTEGER PRIMARY KEY,
  display_name TEXT NOT NULL,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  extension TEXT NOT NULL CHECK (extension IN ('.doc', '.docx')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_word_documents_name ON word_documents(display_name);
CREATE TABLE IF NOT EXISTS file_categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
  created_at TEXT NOT NULL
);
INSERT OR IGNORE INTO file_categories(id, name, sort_order, created_at)
VALUES (1, 'غير مصنف', 0, datetime('now'));
CREATE TABLE IF NOT EXISTS managed_files (
  id INTEGER PRIMARY KEY,
  display_name TEXT NOT NULL,
  original_name TEXT NOT NULL,
  stored_name TEXT NOT NULL UNIQUE,
  extension TEXT NOT NULL CHECK (extension IN ('.doc', '.docx', '.pdf', '.xls', '.xlsx')),
  category_id INTEGER NOT NULL DEFAULT 1 REFERENCES file_categories(id),
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_managed_files_name ON managed_files(display_name);
CREATE INDEX IF NOT EXISTS idx_managed_files_category ON managed_files(category_id);
INSERT OR IGNORE INTO managed_files(id, display_name, original_name, stored_name, extension, category_id, size_bytes, created_at)
SELECT id, display_name, original_name, stored_name, extension, 1, size_bytes, created_at
FROM word_documents;
CREATE TABLE IF NOT EXISTS daily_income (
  id INTEGER PRIMARY KEY,
  business_date TEXT NOT NULL UNIQUE,
  opening_amount REAL NOT NULL CHECK (opening_amount >= 0),
  closing_amount REAL NOT NULL CHECK (closing_amount >= 0),
  daily_income REAL NOT NULL,
  revenue_amount REAL NOT NULL DEFAULT 0 CHECK (revenue_amount >= 0),
  expenses_amount REAL NOT NULL DEFAULT 0 CHECK (expenses_amount >= 0),
  shop_expenses_amount REAL NOT NULL DEFAULT 0 CHECK (shop_expenses_amount >= 0),
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_daily_income_date ON daily_income(business_date DESC);
CREATE TABLE IF NOT EXISTS daily_expenses (
  id INTEGER PRIMARY KEY,
  business_date TEXT NOT NULL,
  name TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  expense_type TEXT NOT NULL CHECK (expense_type IN ('GENERAL', 'SHOP')),
  category_id INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_daily_expenses_date ON daily_expenses(business_date DESC);
CREATE TABLE IF NOT EXISTS expense_categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
INSERT OR IGNORE INTO expense_categories(id,name,sort_order,created_at)
VALUES
  (1,'مصروفات المحل',0,datetime('now')),
  (2,'كهرباء',1,datetime('now')),
  (3,'إنترنت',2,datetime('now')),
  (4,'مستلزمات',3,datetime('now')),
  (5,'مصاريف عامة',4,datetime('now'));
`;

export interface DatabaseContext {
  db: Database.Database;
  databasePath: string;
  userDataPath: string;
  attachmentsPath: string;
  wordDocumentsPath: string;
}

export function openDatabase(userDataPath: string): DatabaseContext {
  fs.mkdirSync(userDataPath, { recursive: true });
  const attachmentsPath = path.join(userDataPath, "attachments");
  fs.mkdirSync(attachmentsPath, { recursive: true });
  const wordDocumentsPath = path.join(attachmentsPath, "word_documents");
  fs.mkdirSync(wordDocumentsPath, { recursive: true });
  const databasePath = path.join(userDataPath, "business.sqlite");
  const db = new Database(databasePath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  const version = db.pragma("user_version", { simple: true }) as number;
  if (version > 14) {
    db.close();
    throw new Error(`قاعدة البيانات بإصدار أحدث غير مدعوم: ${version}.`);
  }
  const migrate = db.transaction(() => {
    db.exec(schema);
    const documentColumns = db.pragma("table_info(documents)") as Array<{ name: string }>;
    if (!documentColumns.some((column) => column.name === "deleted_at")) {
      db.exec("ALTER TABLE documents ADD COLUMN deleted_at TEXT");
    }
    const incomeColumns = db.pragma("table_info(daily_income)") as Array<{ name: string }>;
    for (const column of [
      ["revenue_amount", "REAL NOT NULL DEFAULT 0"],
      ["expenses_amount", "REAL NOT NULL DEFAULT 0"],
      ["shop_expenses_amount", "REAL NOT NULL DEFAULT 0"],
    ] as const) {
      if (!incomeColumns.some((entry) => entry.name === column[0])) {
        db.exec(`ALTER TABLE daily_income ADD COLUMN ${column[0]} ${column[1]}`);
      }
    }
    db.exec(`UPDATE daily_income SET
      revenue_amount = CASE WHEN closing_amount >= opening_amount THEN closing_amount - opening_amount ELSE 0 END,
      expenses_amount = 0,
      shop_expenses_amount = 0,
      daily_income = closing_amount - opening_amount`);
    const expenseColumns = db.pragma("table_info(daily_expenses)") as Array<{ name: string }>;
    if (!expenseColumns.some((column) => column.name === "category_id")) {
      db.exec("ALTER TABLE daily_expenses ADD COLUMN category_id INTEGER NOT NULL DEFAULT 1");
    }
    const closedIncomeColumns = db.pragma("table_info(daily_income)") as Array<{ name: string }>;
    if (!closedIncomeColumns.some((column) => column.name === "closed_at")) {
      db.exec("ALTER TABLE daily_income ADD COLUMN closed_at TEXT");
      db.exec("UPDATE daily_income SET closed_at = CASE WHEN closing_amount > 0 THEN updated_at ELSE NULL END");
    }
    db.pragma("user_version = 10");
  });
  migrate();
  const migrationVersion = db.pragma("user_version", { simple: true }) as number;
  if (migrationVersion < 11) {
    db.pragma("wal_checkpoint(FULL)");
    const backupName = `pre-migration-v${migrationVersion}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    const backupPath = path.join(userDataPath, "automatic-backups", backupName);
    fs.mkdirSync(path.join(backupPath, "attachments"), { recursive: true });
    fs.copyFileSync(databasePath, path.join(backupPath, "business.sqlite"));
    fs.cpSync(attachmentsPath, path.join(backupPath, "attachments"), { recursive: true });
    fs.writeFileSync(path.join(backupPath, "manifest.json"), JSON.stringify({
      version: 1,
      created_at: new Date().toISOString(),
      database: "business.sqlite",
      attachments: "attachments",
      migration_from: migrationVersion,
      migration_to: 11,
    }, null, 2), "utf8");

    const migratePhaseOne = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS roles (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          description TEXT NOT NULL DEFAULT '',
          is_system INTEGER NOT NULL DEFAULT 1 CHECK (is_system IN (0,1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS permissions (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          resource TEXT NOT NULL,
          action TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          UNIQUE(resource, action)
        );
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY,
          username TEXT NOT NULL COLLATE NOCASE UNIQUE,
          full_name TEXT NOT NULL,
          password_hash TEXT NOT NULL DEFAULT '',
          role TEXT NOT NULL CHECK (role IN ('OWNER','MANAGER','CASHIER','ACCOUNTANT','VIEWER')),
          is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0,1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_login_at TEXT,
          must_change_password INTEGER NOT NULL DEFAULT 1 CHECK (must_change_password IN (0,1))
        );
        CREATE TABLE IF NOT EXISTS role_permissions (
          role TEXT NOT NULL,
          permission_id INTEGER NOT NULL REFERENCES permissions(id),
          PRIMARY KEY (role, permission_id)
        );
        CREATE TABLE IF NOT EXISTS user_permissions (
          user_id INTEGER NOT NULL REFERENCES users(id),
          permission_id INTEGER NOT NULL REFERENCES permissions(id),
          granted INTEGER NOT NULL CHECK (granted IN (0,1)),
          PRIMARY KEY (user_id, permission_id)
        );
        CREATE TABLE IF NOT EXISTS auth_sessions (
          id INTEGER PRIMARY KEY,
          token_hash TEXT NOT NULL UNIQUE,
          user_id INTEGER NOT NULL REFERENCES users(id),
          device_name TEXT NOT NULL DEFAULT '',
          ip_address TEXT NOT NULL DEFAULT '127.0.0.1',
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          revoked_at TEXT
        );
        CREATE TABLE IF NOT EXISTS login_attempts (
          id INTEGER PRIMARY KEY,
          username TEXT NOT NULL,
          ip_address TEXT NOT NULL DEFAULT '127.0.0.1',
          failed_at TEXT NOT NULL,
          successful INTEGER NOT NULL DEFAULT 0 CHECK (successful IN (0,1))
        );
        CREATE INDEX IF NOT EXISTS idx_login_attempts_username ON login_attempts(username, failed_at);
        CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id, revoked_at);
      `);

      const timestamp = new Date().toISOString();
      const insertRole = db.prepare(
        "INSERT OR IGNORE INTO roles(name,description,is_system,created_at,updated_at) VALUES(?,?,?,?,?)",
      );
      for (const [name, description] of [
        ["OWNER", "صاحب المحل وكل الصلاحيات"],
        ["MANAGER", "إدارة المحل دون إدارة المستخدمين والاستعادة"],
        ["CASHIER", "المستندات والدفعات والدخل اليومي"],
        ["ACCOUNTANT", "التقارير والمصروفات والعرض"],
        ["VIEWER", "قراءة فقط"],
      ] as const) insertRole.run(name, description, 1, timestamp, timestamp);

      const permissions = [
        ["documents.create", "documents", "create"],
        ["documents.issue", "documents", "issue"],
        ["documents.cancel", "documents", "cancel"],
        ["documents.delete", "documents", "delete"],
        ["payments.add", "payments", "add"],
        ["income.edit", "income", "edit"],
        ["expenses.edit", "expenses", "edit"],
        ["customers.edit", "customers", "edit"],
        ["files.upload", "files", "upload"],
        ["files.delete", "files", "delete"],
        ["reports.export", "reports", "export"],
        ["settings.edit", "settings", "edit"],
        ["tax.edit", "tax", "edit"],
        ["backup.create", "backup", "create"],
        ["backup.restore", "backup", "restore"],
        ["users.manage", "users", "manage"],
        ["audit.view", "audit", "view"],
      ];
      const insertPermission = db.prepare(
        "INSERT OR IGNORE INTO permissions(name,resource,action,description) VALUES(?,?,?,?)",
      );
      for (const [name, resource, action] of permissions) {
        insertPermission.run(name, resource, action, "");
      }

      for (const role of ["MANAGER", "CASHIER", "ACCOUNTANT", "VIEWER"]) {
        db.prepare(
          `INSERT OR IGNORE INTO role_permissions(role,permission_id)
           SELECT ?,id FROM permissions`,
        ).run(role);
      }
      db.prepare(
        `INSERT OR IGNORE INTO role_permissions(role,permission_id)
         SELECT 'OWNER',id FROM permissions`,
      ).run();
      db.prepare("DELETE FROM role_permissions WHERE role='MANAGER' AND permission_id IN (SELECT id FROM permissions WHERE name IN ('users.manage','backup.restore'))").run();
      db.prepare("DELETE FROM role_permissions WHERE role='CASHIER' AND permission_id IN (SELECT id FROM permissions WHERE name NOT IN ('documents.create','documents.issue','payments.add','income.edit','customers.edit'))").run();
      db.prepare("DELETE FROM role_permissions WHERE role='ACCOUNTANT' AND permission_id IN (SELECT id FROM permissions WHERE name NOT IN ('expenses.edit','reports.export','audit.view'))").run();
      db.prepare("DELETE FROM role_permissions WHERE role='VIEWER'").run();

      db.prepare(
        `INSERT OR IGNORE INTO users(username,full_name,password_hash,role,is_active,created_at,updated_at,must_change_password)
         VALUES('owner','حساب الرئيس','', 'OWNER',0,?,?,1)`,
      ).run(timestamp, timestamp);
      const owner = db.prepare("SELECT id FROM users WHERE role='OWNER' ORDER BY id LIMIT 1").get() as
        | { id: number }
        | undefined;
      if (!owner) throw new Error("تعذر إنشاء حساب الرئيس أثناء الترحيل.");

      const addActorColumns = (table: string, extra: string[] = []) => {
        const columns = db.pragma(`table_info(${table})`) as Array<{ name: string }>;
        if (!columns.some((column) => column.name === "created_by")) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN created_by INTEGER REFERENCES users(id)`);
        }
        if (!columns.some((column) => column.name === "updated_by")) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN updated_by INTEGER REFERENCES users(id)`);
        }
        for (const column of extra) {
          if (!columns.some((entry) => entry.name === column)) {
            db.exec(`ALTER TABLE ${table} ADD COLUMN ${column}`);
          }
        }
        db.exec(`UPDATE ${table} SET created_by=COALESCE(created_by,${owner.id}), updated_by=COALESCE(updated_by,${owner.id})`);
      };

      for (const table of [
        "customers", "documents", "document_items", "payments", "daily_income",
        "daily_expenses", "expense_categories", "managed_files", "business_settings", "tax_settings",
      ]) addActorColumns(table);

      for (const table of ["document_status_history", "document_numbering_history"]) {
        const columns = db.pragma(`table_info(${table})`) as Array<{ name: string }>;
        if (!columns.some((column) => column.name === "user_id")) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN user_id INTEGER REFERENCES users(id)`);
        }
        db.exec(`UPDATE ${table} SET user_id=COALESCE(user_id,${owner.id})`);
      }

      db.pragma("user_version = 11");
    });
    migratePhaseOne();
  }
  if ((db.pragma("user_version", { simple: true }) as number) < 12) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS audit_log (
          id INTEGER PRIMARY KEY,
          user_id INTEGER REFERENCES users(id),
          action TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL DEFAULT '',
          before_json TEXT,
          after_json TEXT,
          ip_address TEXT NOT NULL DEFAULT '127.0.0.1',
          device_name TEXT NOT NULL DEFAULT '',
          timestamp TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_audit_log_timestamp ON audit_log(timestamp DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_log_user ON audit_log(user_id,timestamp DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log(entity_type,entity_id);
      `);
      db.pragma("user_version = 12");
    })();
  }
  if ((db.pragma("user_version", { simple: true }) as number) < 13) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS pairing_codes (
          id INTEGER PRIMARY KEY,
          code_hash TEXT NOT NULL UNIQUE,
          created_by INTEGER NOT NULL REFERENCES users(id),
          device_name TEXT NOT NULL DEFAULT '',
          expires_at TEXT NOT NULL,
          used_at TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pairing_codes_expiry ON pairing_codes(expires_at);
        INSERT OR IGNORE INTO app_settings(key,value,updated_at)
        VALUES('network_mode','server',datetime('now'));
      `);
      db.pragma("user_version = 13");
    })();
  }
  if ((db.pragma("user_version", { simple: true }) as number) < 14) {
    db.transaction(() => {
      for (const table of ["customers", "documents", "document_items", "payments", "daily_income", "daily_expenses", "expense_categories", "managed_files", "business_settings", "tax_settings"]) {
        const columns = db.pragma(`table_info(${table})`) as Array<{ name: string }>;
        if (!columns.some((column) => column.name === "version")) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN version INTEGER NOT NULL DEFAULT 1`);
        }
        db.exec(`UPDATE ${table} SET version=COALESCE(version,1)`);
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS soft_locks (
          id INTEGER PRIMARY KEY,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          user_id INTEGER NOT NULL REFERENCES users(id),
          acquired_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          UNIQUE(entity_type, entity_id)
        );
        CREATE INDEX IF NOT EXISTS idx_soft_locks_expiry ON soft_locks(expires_at);
      `);
      db.pragma("user_version = 14");
    })();
  }
  const insertSequence = db.prepare(
    "INSERT OR IGNORE INTO document_sequences(type, year, prefix, next_number, start_number) VALUES (?, ?, ?, 1, 1)",
  );
  const year = new Date().getFullYear();
  for (const type of documentTypes) {
    insertSequence.run(type, year, prefixes[type]);
  }
  return { db, databasePath, userDataPath, attachmentsPath, wordDocumentsPath };
}
