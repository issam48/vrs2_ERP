export type DocumentType =
  | "INVOICE"
  | "PROFORMA"
  | "QUOTE"
  | "PURCHASE_ORDER"
  | "RECEIPT"
  | "CREDIT_NOTE";

export type DocumentStatus =
  | "DRAFT"
  | "ISSUED"
  | "CONVERTED"
  | "CANCELLED"
  | "ACCEPTED"
  | "REJECTED"
  | "PENDING";

export type UserRole = "OWNER" | "MANAGER" | "CASHIER" | "ACCOUNTANT" | "VIEWER";

export interface AppUser {
  id: number;
  username: string;
  full_name: string;
  role: UserRole;
  is_active: boolean;
  must_change_password: boolean;
  last_login_at: string | null;
  created_at: string;
}

export interface AuthStatus {
  setup_required: boolean;
  session_user: AppUser | null;
}

export interface AuthSession {
  token: string;
  user: AppUser;
  expires_at: string;
}

export interface LoginResult {
  session: AuthSession;
  must_change_password: boolean;
}

export interface PermissionRecord {
  id: number;
  name: string;
  resource: string;
  action: string;
  granted: boolean;
}

export interface AuditLogRecord {
  id: number;
  user_id: number | null;
  user_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  before_json: string | null;
  after_json: string | null;
  ip_address: string;
  device_name: string;
  timestamp: string;
}

export interface AuditFilters {
  search: string;
  user_id: number | "";
  entity_type: string;
  from: string;
  to: string;
}

export interface NetworkSettings {
  mode: "server" | "client";
  device_role: "owner" | "employee" | "unconfigured";
  setup_complete: boolean;
  host: string;
  port: number;
  pairing_code: string;
  paired: boolean;
}

export interface SoftLock {
  entity_type: string;
  entity_id: string;
  user_id: number;
  full_name: string;
  expires_at: string;
}

export interface BusinessSettings {
  id?: number;
  name: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  rc: string;
  nif: string;
  nis: string;
  ai: string;
  bank_info: string;
  footer: string;
  logo_path: string;
  signature_path: string;
}

export interface TaxSettings {
  enabled: boolean;
  default_rate: number | null;
  price_mode: "HT" | "TTC";
}

export interface Customer {
  id: number;
  version?: number;
  name: string;
  address: string;
  phone: string;
  email: string;
  nif: string;
  notes: string;
  created_at: string;
}

export interface DocumentItem {
  id?: number;
  description: string;
  quantity: number;
  unit_price: number;
  discount: number;
  tax_rate: number | null;
  line_ht: number;
  tax_amount: number;
  line_ttc: number;
}

export interface DocumentRecord {
  id: number;
  version?: number;
  number: string | null;
  type: DocumentType;
  status: DocumentStatus;
  customer_id: number | null;
  customer_snapshot: string;
  business_snapshot: string;
  tax_snapshot: string;
  subtotal_ht: number;
  total_tax: number;
  total_ttc: number;
  paid_amount: number;
  balance: number;
  issue_date: string;
  due_date: string;
  validity_days: number | null;
  payment_terms: string;
  notes: string;
  cancel_reason: string;
  created_at: string;
  items?: DocumentItem[];
}

export interface DocumentDraft {
  version?: number;
  type: DocumentType;
  customer_id: number | null;
  related_document_id: number | null;
  customer: Omit<Customer, "id" | "created_at">;
  issue_date: string;
  due_date: string;
  validity_days: number | null;
  payment_terms: string;
  notes: string;
  items: Array<{
    description: string;
    quantity: number;
    unit_price: number;
    discount: number;
    tax_rate: number | null;
  }>;
  issue_now: boolean;
}

export interface ServiceSuggestionRecord {
  id: number;
  description: string;
  unit_price: number;
  created_at: string;
}

export interface NoteSuggestionRecord {
  id: number;
  text: string;
  created_at: string;
}

export interface DocumentFilters {
  search: string;
  type: DocumentType | "";
  status: DocumentStatus | "";
  from: string;
  to: string;
  min_amount?: string;
  max_amount?: string;
}

export interface CustomerSummary {
  documents: DocumentRecord[];
  unpaid: DocumentRecord[];
  paid_total: number;
  balance_total: number;
}

export type ManagedFileExtension = ".doc" | ".docx" | ".pdf" | ".xls" | ".xlsx";

export interface FileCategoryRecord {
  id: number;
  name: string;
  sort_order: number;
  file_count: number;
}

export interface ManagedFileRecord {
  id: number;
  display_name: string;
  original_name: string;
  extension: ManagedFileExtension;
  category_id: number;
  category_name: string;
  size_bytes: number;
  created_at: string;
}

export interface DailyIncomeRecord {
  id: number;
  business_date: string;
  opening_amount: number;
  closing_amount: number;
  daily_income: number;
  revenue_amount: number;
  expenses_amount: number;
  shop_expenses_amount: number;
  closed_at?: string | null;
  updated_at: string;
}

export interface DailyExpenseRecord {
  id: number;
  business_date: string;
  name: string;
  amount: number;
  expense_type: "GENERAL" | "SHOP";
  category_id: number;
  category_name: string;
  created_at: string;
}

export interface ExpenseCategoryRecord {
  id: number;
  name: string;
  sort_order: number;
}

export interface IncomeReportRecord {
  date: string;
  opening: number;
  closing: number;
  revenue: number;
  expenses: number;
  shop_expenses: number;
  net: number;
}

export interface AppApi {
  onNetworkEvent(listener: (event: { event: string; payload?: unknown }) => void): () => void;
  acquireSoftLock(entity_type: string, entity_id: string): Promise<SoftLock>;
  releaseSoftLock(entity_type: string, entity_id: string): Promise<void>;
  getSoftLock(entity_type: string, entity_id: string): Promise<SoftLock | null>;
  getNetworkSettings(): Promise<NetworkSettings>;
  saveNetworkSettings(value: NetworkSettings): Promise<NetworkSettings>;
  createPairingCode(device_name?: string): Promise<string>;
  pairWithServer(value: { host: string; port: number; code: string; device_name?: string }): Promise<{ paired: boolean }>;
  authStatus(token?: string): Promise<AuthStatus>;
  setupOwner(value: { username: string; full_name: string; password: string }): Promise<LoginResult>;
  login(value: { username: string; password: string; device_name?: string }): Promise<LoginResult>;
  logout(token: string): Promise<void>;
  listUsers(): Promise<AppUser[]>;
  createUser(value: { username: string; full_name: string; password: string; role: UserRole }): Promise<AppUser>;
  updateUser(id: number, value: { full_name: string; role: UserRole; is_active: boolean }): Promise<AppUser>;
  resetUserPassword(id: number, password: string): Promise<void>;
  revokeUserSessions(id: number): Promise<void>;
  listPermissions(): Promise<PermissionRecord[]>;
  listRolePermissions(role: UserRole): Promise<PermissionRecord[]>;
  updateRolePermissions(role: UserRole, permissionIds: number[]): Promise<void>;
  listAuditLog(filters: AuditFilters): Promise<AuditLogRecord[]>;
  getBusinessSettings(): Promise<BusinessSettings>;
  saveBusinessSettings(value: BusinessSettings): Promise<BusinessSettings>;
  getTaxSettings(): Promise<TaxSettings>;
  saveTaxSettings(value: TaxSettings): Promise<TaxSettings>;
  getSequences(): Promise<Array<{ type: DocumentType; prefix: string; start_number: number }>>;
  saveSequences(values: Array<{ type: DocumentType; prefix: string; start_number: number }>): Promise<void>;
  listServiceSuggestions(): Promise<ServiceSuggestionRecord[]>;
  saveServiceSuggestion(value: Pick<ServiceSuggestionRecord, "description" | "unit_price">): Promise<ServiceSuggestionRecord>;
  listNoteSuggestions(): Promise<NoteSuggestionRecord[]>;
  saveNoteSuggestion(text: string): Promise<NoteSuggestionRecord>;
  deleteNoteSuggestion(id: number): Promise<void>;
  chooseImage(): Promise<string | null>;
  listCustomers(search: string): Promise<Customer[]>;
  saveCustomer(value: Partial<Customer>): Promise<Customer>;
  customerSummary(id: number): Promise<CustomerSummary>;
  listDocuments(filters: DocumentFilters): Promise<DocumentRecord[]>;
  getDocument(id: number): Promise<DocumentRecord | null>;
  getRelatedDocuments(id: number): Promise<Array<DocumentRecord & { relation_type: string; direction: "INCOMING" | "OUTGOING" }>>;
  saveDocument(value: DocumentDraft): Promise<DocumentRecord>;
  updateDocument(id: number, value: DocumentDraft): Promise<DocumentRecord>;
  deleteDocument(id: number): Promise<void>;
  issueDocument(id: number): Promise<DocumentRecord>;
  convertProforma(id: number): Promise<DocumentRecord>;
  cancelDocument(id: number, reason: string): Promise<void>;
  duplicateDocument(id: number): Promise<DocumentRecord>;
  setQuoteStatus(id: number, status: "ACCEPTED" | "REJECTED"): Promise<void>;
  addPayment(value: { invoice_id: number; amount: number; method: string; date: string }): Promise<DocumentRecord>;
  getHistory(id: number): Promise<Array<{ action: string; reason: string; created_at: string }>>;
  printDocument(id: number, exportPdf: boolean): Promise<string | null>;
  openDocumentWord(id: number): Promise<void>;
  createBackup(): Promise<string | null>;
  restoreBackup(): Promise<void>;
  openDataFolder(): Promise<void>;
  listFiles(search: string, categoryId: number | null): Promise<ManagedFileRecord[]>;
  listFileCategories(): Promise<FileCategoryRecord[]>;
  addFileCategory(name: string): Promise<FileCategoryRecord>;
  reorderFileCategories(ids: number[]): Promise<void>;
  uploadFile(displayName: string, categoryId: number): Promise<ManagedFileRecord | null>;
  renameFile(id: number, displayName: string): Promise<ManagedFileRecord>;
  deleteFile(id: number): Promise<void>;
  setFileCategory(id: number, categoryId: number): Promise<ManagedFileRecord>;
  downloadFile(id: number): Promise<string | null>;
  openFile(id: number): Promise<void>;
  listDailyIncome(): Promise<DailyIncomeRecord[]>;
  saveDailyIncome(value: Pick<DailyIncomeRecord, "business_date" | "opening_amount" | "closing_amount" | "revenue_amount" | "expenses_amount" | "shop_expenses_amount">): Promise<DailyIncomeRecord>;
  saveDailyOpening(business_date: string, opening_amount: number): Promise<DailyIncomeRecord>;
  finalizeDailyIncome(business_date: string, closing_amount: number): Promise<DailyIncomeRecord>;
  listExpenseCategories(): Promise<ExpenseCategoryRecord[]>;
  addExpenseCategory(name: string): Promise<ExpenseCategoryRecord>;
  listDailyExpenses(date: string): Promise<DailyExpenseRecord[]>;
  addDailyExpense(value: Pick<DailyExpenseRecord, "business_date" | "name" | "amount" | "expense_type" | "category_id">): Promise<DailyExpenseRecord>;
  deleteDailyExpense(id: number): Promise<void>;
  exportIncomeReport(from: string, to: string, format: "xlsx" | "docx"): Promise<string | null>;
}

declare global {
  interface Window {
    appApi: AppApi;
  }
}
