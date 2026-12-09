import express, { type NextFunction, type Request, type Response } from "express";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseContext } from "./database";
import { BusinessService, type ActiveSession } from "./service";
import type { UserRole } from "../shared/types";

export interface LocalServerHandle {
  port: number;
  close: () => Promise<void>;
  broadcast: (event: string, payload?: unknown) => void;
}

export interface LocalServerCallbacks {
  createBackup?: () => Promise<string | null>;
  restoreBackup?: () => Promise<{ context: DatabaseContext; service: BusinessService } | null>;
  openDataFolder?: () => Promise<void>;
}

export async function startLocalServer(
  initialContext: DatabaseContext,
  initialService: BusinessService,
  port: number,
  callbacks: LocalServerCallbacks = {},
): Promise<LocalServerHandle> {
  let context = initialContext;
  let service = initialService;
  const app = express();
  let broadcastChange = (_event: string, _payload?: unknown) => {};
  app.disable("x-powered-by");
  app.use(express.json({ limit: "20mb" }));
  const uploadDirectory = path.join(context.userDataPath, "network-uploads");
  fs.mkdirSync(uploadDirectory, { recursive: true });
  const upload = multer({
    storage: multer.diskStorage({
      destination: uploadDirectory,
      filename: (_request, file, callback) => {
        callback(null, `${randomUUID()}${path.extname(file.originalname).toLowerCase()}`);
      },
    }),
    limits: { fileSize: 50 * 1024 * 1024 },
  });
  const requests = new Map<string, { count: number; resetAt: number }>();
  app.use((request, response, next) => {
    const address = request.socket.remoteAddress ?? "unknown";
    const now = Date.now();
    const record = requests.get(address);
    if (!record || record.resetAt <= now) {
      requests.set(address, { count: 1, resetAt: now + 60_000 });
      next();
      return;
    }
    record.count += 1;
    if (record.count > 300) {
      response.status(429).json({ error: "تم تجاوز حد الطلبات مؤقتاً." });
      return;
    }
    next();
  });

  app.use((request, response, next) => {
    response.header("Access-Control-Allow-Origin", "*");
    response.header("Access-Control-Allow-Headers", "Authorization, Content-Type");
    response.header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    if (request.method === "OPTIONS") {
      response.sendStatus(204);
      return;
    }
    next();
  });

  function activate(request: Request, response: Response, next: NextFunction): void {
    const authorization = request.header("authorization");
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!token) {
      response.status(401).json({ error: "يلزم تسجيل الدخول." });
      return;
    }
    const requestService = service;
    const previousSession = requestService.captureSession();
    if (!requestService.activateSession(token)) {
      requestService.restoreSession(previousSession);
      response.status(401).json({ error: "انتهت الجلسة أو أُلغيت." });
      return;
    }
    const restoreSession = () => requestService.restoreSession(previousSession);
    response.once("finish", restoreSession);
    response.once("close", restoreSession);
    response.locals.authToken = token;
    next();
  }

  function restoreSessionAfterResponse(response: Response, requestService: BusinessService, previousSession: ActiveSession): void {
    const restoreSession = () => requestService.restoreSession(previousSession);
    response.once("finish", restoreSession);
    response.once("close", restoreSession);
  }

  function preAuthenticate(request: Request, response: Response, next: NextFunction): void {
    const authorization = request.header("authorization");
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!token || !service.authStatus(token).session_user) {
      response.status(401).json({ error: "يلزم تسجيل الدخول." });
      return;
    }
    response.locals.authToken = token;
    next();
  }

  function parseRole(value: string): UserRole {
    if (value === "OWNER" || value === "MANAGER" || value === "CASHIER" ||
        value === "ACCOUNTANT" || value === "VIEWER") return value;
    throw new Error("الدور المحدد غير صالح.");
  }

  app.post("/api/images", preAuthenticate, upload.single("file"), activate, (request, response) => {
    try {
      if (!request.file) throw new Error("لم تُرفع أي صورة.");
      service.requirePermission("settings.edit");
      const imagePath = service.saveImage(request.file.path);
      response.json({ path: imagePath });
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      if (request.file && fs.existsSync(request.file.path)) fs.rmSync(request.file.path, { force: true });
      service.clearSession();
    }
  });
  app.get("/api/images/:filename", activate, (request, response) => {
    try {
      const filename = String(request.params.filename);
      if (!/^[0-9a-f-]{36}\.(png|jpe?g|webp)$/i.test(filename)) {
        response.status(400).json({ error: "اسم الصورة غير صالح." });
        return;
      }
      const filePath = path.join(context.attachmentsPath, filename);
      if (!fs.existsSync(filePath)) {
        response.status(404).json({ error: "الصورة غير موجودة." });
        return;
      }
      response.sendFile(filePath);
    } finally { service.clearSession(); }
  });

  app.get("/api/health", (_request, response) => {
    response.json({ ok: true, name: "Cyber-Café Gestion", port });
  });
  app.get("/api/auth/status", (request, response) => {
    const authorization = request.header("authorization");
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
    response.json(service.authStatus(token));
  });
  app.post("/api/auth/setup-owner", (request, response) => {
    const address = request.socket.remoteAddress ?? "";
    if (address !== "127.0.0.1" && address !== "::1" && address !== "::ffff:127.0.0.1") {
      response.status(403).json({ error: "يجب إعداد حساب الرئيس من جهاز الخادم نفسه." });
      return;
    }
    const requestService = service;
    restoreSessionAfterResponse(response, requestService, requestService.captureSession());
    try { response.json(service.setupOwner(request.body)); }
    catch (error) { response.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.post("/api/auth/login", (request, response) => {
    const requestService = service;
    restoreSessionAfterResponse(response, requestService, requestService.captureSession());
    try {
      const login = service.login(request.body);
      response.json(login);
      broadcastChange("users.changed", { id: login.session.user.id, login: true });
    } catch (error) {
      response.status(401).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.post("/api/auth/logout", activate, (request, response) => {
    try {
      service.logout(response.locals.authToken);
      response.json({ ok: true });
      broadcastChange("users.changed", { logout: true });
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      service.clearSession();
    }
  });

  app.post("/api/pairing/validate", (request, response) => {
    try {
      service.validatePairingCode(String(request.body.code ?? ""), String(request.body.device_name ?? "عميل شبكة"));
      response.json({ paired: true });
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });
  app.post("/api/pairing/code", activate, (request, response) => {
    try { response.json({ code: service.createPairingCode(String(request.body.device_name ?? ""), 10) }); }
    catch (error) { response.status(403).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.get("/api/customers/:id/summary", activate, (request, response) => {
    try { response.json(service.customerSummary(Number(request.params.id))); }
    catch (error) { response.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });

  app.get("/api/business", activate, (_request, response) => {
    try { response.json(service.getBusinessSettings()); } catch (error) { response.status(400).json({ error: String(error) }); }
    finally { service.clearSession(); }
  });
  app.patch("/api/users/:id", activate, (request, response) => {
    try {
      const updated = service.updateUser(Number(request.params.id), request.body);
      broadcastChange("users.changed", updated);
      response.json(updated);
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.post("/api/users/:id/reset-password", activate, (request, response) => {
    try {
      service.resetUserPassword(Number(request.params.id), String(request.body.password ?? ""));
      broadcastChange("users.changed", { id: Number(request.params.id) });
      response.json({ ok: true });
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.post("/api/users/:id/revoke-sessions", activate, (request, response) => {
    try {
      service.revokeUserSessions(Number(request.params.id));
      broadcastChange("users.changed", { id: Number(request.params.id), sessions_revoked: true });
      response.json({ ok: true });
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.get("/api/permissions", activate, (_request, response) => {
    try { response.json(service.listPermissions()); }
    catch (error) { response.status(403).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.get("/api/permissions/:role", activate, (request, response) => {
    try { response.json(service.listRolePermissions(parseRole(String(request.params.role)))); }
    catch (error) { response.status(403).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.put("/api/permissions/:role", activate, (request, response) => {
    try {
      service.updateRolePermissions(parseRole(String(request.params.role)), request.body.permission_ids);
      broadcastChange("users.changed");
      response.json({ ok: true });
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.post("/api/business", activate, (request, response) => {
    try { const saved = service.saveBusinessSettings(request.body); broadcastChange("business.changed", saved); response.json(saved); }
    catch (error) { response.status(403).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.delete("/api/expenses/:id", activate, (request, response) => {
    try {
      service.deleteDailyExpense(Number(request.params.id));
      broadcastChange("expenses.changed", { id: Number(request.params.id), deleted: true });
      response.json({ ok: true });
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.get("/api/expense-categories", activate, (_request, response) => {
    try { response.json(service.listExpenseCategories()); }
    finally { service.clearSession(); }
  });
  app.post("/api/expense-categories", activate, (request, response) => {
    try {
      service.requirePermission("expenses.edit");
      const category = service.addExpenseCategory(String(request.body.name ?? ""));
      broadcastChange("expenses.changed", category);
      response.json(category);
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.get("/api/income/report", activate, (request, response) => {
    try {
      service.requirePermission("reports.export");
      const from = String(request.query.from ?? "");
      const to = String(request.query.to ?? "");
      response.json({ rows: service.getIncomeReport(from, to), expenses: service.getExpenseReport(from, to) });
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.get("/api/tax", activate, (_request, response) => {
    try { response.json(service.getTaxSettings()); } finally { service.clearSession(); }
  });
  app.post("/api/tax", activate, (request, response) => {
    try { const saved = service.saveTaxSettings(request.body); broadcastChange("tax.changed", saved); response.json(saved); }
    catch (error) { response.status(403).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.get("/api/sequences", activate, (_request, response) => {
    try { response.json(service.getSequences()); }
    catch (error) { response.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.post("/api/sequences", activate, (request, response) => {
    try {
      service.requirePermission("settings.edit");
      service.saveSequences(request.body);
      broadcastChange("sequences.changed", service.getSequences());
      response.json({ ok: true });
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.get("/api/service-suggestions", activate, (_request, response) => {
    try { response.json(service.listServiceSuggestions()); }
    finally { service.clearSession(); }
  });
  app.post("/api/service-suggestions", activate, (request, response) => {
    try {
      service.requirePermission("documents.create");
      const saved = service.saveServiceSuggestion(request.body);
      broadcastChange("suggestions.changed", saved);
      response.json(saved);
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.get("/api/note-suggestions", activate, (_request, response) => {
    try { response.json(service.listNoteSuggestions()); }
    finally { service.clearSession(); }
  });
  app.post("/api/note-suggestions", activate, (request, response) => {
    try {
      service.requirePermission("documents.create");
      const saved = service.saveNoteSuggestion(String(request.body.text ?? ""));
      broadcastChange("suggestions.changed", saved);
      response.json(saved);
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.delete("/api/note-suggestions/:id", activate, (request, response) => {
    try {
      service.requirePermission("documents.create");
      service.deleteNoteSuggestion(Number(request.params.id));
      broadcastChange("suggestions.changed");
      response.json({ ok: true });
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.get("/api/customers", activate, (request, response) => {
    try { response.json(service.listCustomers(String(request.query.search ?? ""))); }
    finally { service.clearSession(); }
  });
  app.post("/api/customers", activate, (request, response) => {
    try { const saved = service.saveCustomer(request.body); broadcastChange("customers.changed", saved); response.json(saved); }
    catch (error) { response.status(403).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.get("/api/documents", activate, (request, response) => {
    try {
      response.json(service.listDocuments({
        search: String(request.query.search ?? ""),
        type: String(request.query.type ?? "") as never,
        status: String(request.query.status ?? "") as never,
        from: String(request.query.from ?? ""),
        to: String(request.query.to ?? ""),
        min_amount: String(request.query.min_amount ?? ""),
        max_amount: String(request.query.max_amount ?? ""),
      }));
    }
    finally { service.clearSession(); }
  });
  app.post("/api/documents", activate, (request, response) => {
    try { const saved = service.saveDocument(request.body); broadcastChange("documents.changed", saved); response.json(saved); }
    catch (error) { response.status(403).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.get("/api/documents/:id", activate, (request, response) => {
    try {
      const document = service.getDocument(Number(request.params.id));
      if (!document) throw new Error("المستند غير موجود.");
      response.json(document);
    } catch (error) {
      response.status(404).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.get("/api/documents/:id/related", activate, (request, response) => {
    try { response.json(service.getRelatedDocuments(Number(request.params.id))); }
    catch (error) { response.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.get("/api/documents/:id/history", activate, (request, response) => {
    try { response.json(service.getHistory(Number(request.params.id))); }
    catch (error) { response.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.patch("/api/documents/:id", activate, (request, response) => {
    try {
      const saved = service.updateDocument(Number(request.params.id), request.body);
      broadcastChange("documents.changed", saved);
      response.json(saved);
    } catch (error) {
      response.status(409).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.delete("/api/documents/:id", activate, (request, response) => {
    try {
      service.deleteDocument(Number(request.params.id));
      broadcastChange("documents.changed", { id: Number(request.params.id), deleted: true });
      response.json({ ok: true });
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.post("/api/documents/:id/issue", activate, (request, response) => {
    try {
      const issued = service.issueDocument(Number(request.params.id));
      broadcastChange("documents.changed", issued);
      response.json(issued);
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.post("/api/documents/:id/convert", activate, (request, response) => {
    try {
      service.requirePermission("documents.issue");
      const converted = service.convertProforma(Number(request.params.id));
      broadcastChange("documents.changed", converted);
      response.json(converted);
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.post("/api/documents/:id/cancel", activate, (request, response) => {
    try {
      service.cancelDocument(Number(request.params.id), String(request.body.reason ?? ""));
      broadcastChange("documents.changed", { id: Number(request.params.id), status: "CANCELLED" });
      response.json({ ok: true });
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.post("/api/documents/:id/duplicate", activate, (request, response) => {
    try {
      service.requirePermission("documents.create");
      const duplicate = service.duplicateDocument(Number(request.params.id));
      broadcastChange("documents.changed", duplicate);
      response.json(duplicate);
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.post("/api/documents/:id/quote-status", activate, (request, response) => {
    try {
      service.requirePermission("documents.issue");
      service.setQuoteStatus(Number(request.params.id), request.body.status);
      broadcastChange("documents.changed", { id: Number(request.params.id), status: request.body.status });
      response.json({ ok: true });
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.post("/api/payments", activate, (request, response) => {
    try {
      const paid = service.addPayment(request.body);
      broadcastChange("documents.changed", paid);
      response.json(paid);
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.get("/api/users", activate, (_request, response) => {
    try { response.json(service.listUsers()); }
    catch (error) { response.status(403).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.post("/api/users", activate, (request, response) => {
    try { const created = service.createUser(request.body); broadcastChange("users.changed", created); response.json(created); }
    catch (error) { response.status(403).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.post("/api/income", activate, (request, response) => {
    try { const saved = service.saveDailyIncome(request.body); broadcastChange("income.changed", saved); response.json(saved); }
    catch (error) { response.status(403).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.get("/api/income", activate, (_request, response) => {
    try { response.json(service.listDailyIncome()); }
    finally { service.clearSession(); }
  });
  app.post("/api/income/opening", activate, (request, response) => {
    try {
      const saved = service.saveDailyOpening(String(request.body.date ?? ""), Number(request.body.amount));
      broadcastChange("income.changed", saved);
      response.json(saved);
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.post("/api/income/closing", activate, (request, response) => {
    try {
      const saved = service.finalizeDailyIncome(String(request.body.date ?? ""), Number(request.body.amount));
      broadcastChange("income.changed", saved);
      response.json(saved);
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.get("/api/expenses", activate, (request, response) => {
    try { response.json(service.listDailyExpenses(String(request.query.date ?? ""))); }
    finally { service.clearSession(); }
  });
  app.post("/api/expenses", activate, (request, response) => {
    try { const expense = service.addDailyExpense(request.body); broadcastChange("expenses.changed", expense); response.json(expense); }
    catch (error) { response.status(403).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.get("/api/audit", activate, (request, response) => {
    try {
      response.json(service.listAuditLog({
        search: String(request.query.search ?? ""),
        user_id: request.query.user_id ? Number(request.query.user_id) : "",
        entity_type: String(request.query.entity_type ?? ""),
        from: String(request.query.from ?? ""),
        to: String(request.query.to ?? ""),
      }));
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      service.clearSession();
    }
  });
  app.post("/api/backup/create", activate, async (request, response) => {
    const token = response.locals.authToken as string;
    try {
      service.requirePermission("backup.create");
      service.clearSession();
      if (!callbacks.createBackup) throw new Error("إنشاء النسخة الاحتياطية غير متاح على هذا الخادم.");
      const created = await callbacks.createBackup();
      if (created) {
        if (service.activateSession(token)) service.logAudit("backup.create", "backup", created, null, { folder: created });
        broadcastChange("backup.created", { folder: created });
      }
      response.json({ path: created });
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.post("/api/backup/restore", activate, async (_request, response) => {
    try {
      service.requirePermission("backup.restore");
      service.clearSession();
      if (!callbacks.restoreBackup) throw new Error("استعادة النسخة الاحتياطية غير متاحة على هذا الخادم.");
      broadcastChange("backup.restoring", { message: "سيتم استعادة النسخة الاحتياطية." });
      const restored = await callbacks.restoreBackup();
      if (!restored) {
        response.json({ restored: false });
        return;
      }
      context = restored.context;
      service = restored.service;
      service.activateSession(String(response.locals.authToken ?? ""));
      service.logAudit("backup.restore", "backup", "", null, { restored: true });
      broadcastChange("backup.restored", { message: "اكتملت الاستعادة؛ أعد تسجيل الدخول." });
      response.json({ restored: true });
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.post("/api/data/open-folder", activate, async (_request, response) => {
    try {
      service.requirePermission("backup.create");
      service.clearSession();
      if (!callbacks.openDataFolder) throw new Error("فتح مجلد البيانات غير متاح على هذا الخادم.");
      await callbacks.openDataFolder();
      response.json({ ok: true });
    } catch (error) {
      response.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    } finally { service.clearSession(); }
  });
  app.get("/api/locks", activate, (request, response) => {
    try { response.json(service.getSoftLock(String(request.query.entity_type ?? ""), String(request.query.entity_id ?? ""))); }
    finally { service.clearSession(); }
  });
  app.post("/api/locks/acquire", activate, (request, response) => {
    try { response.json(service.acquireSoftLock(String(request.body.entity_type), String(request.body.entity_id))); }
    catch (error) { response.status(409).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.post("/api/locks/release", activate, (request, response) => {
    try { service.releaseSoftLock(String(request.body.entity_type), String(request.body.entity_id)); response.json({ ok: true }); }
    catch (error) { response.status(409).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });

  app.get("/api/file-categories", activate, (_request, response) => {
    try { response.json(service.listFileCategories()); }
    finally { service.clearSession(); }
  });
  app.post("/api/file-categories", activate, (request, response) => {
    try {
      service.requirePermission("files.upload");
      const category = service.addFileCategory(String(request.body.name ?? ""));
      broadcastChange("files.changed", category);
      response.json(category);
    }
    catch (error) { response.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.post("/api/file-categories/reorder", activate, (request, response) => {
    try {
      service.requirePermission("files.upload");
      service.reorderFileCategories(request.body.ids);
      broadcastChange("files.changed");
      response.json({ ok: true });
    }
    catch (error) { response.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.get("/api/files", activate, (request, response) => {
    try {
      response.json(service.listFiles(String(request.query.search ?? ""), request.query.category_id === undefined ? null : Number(request.query.category_id)));
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      service.clearSession();
    }
  });
  app.post("/api/files/upload", preAuthenticate, upload.single("file"), activate, (request, response) => {
    try {
      if (!request.file) throw new Error("لم يُرفع أي ملف.");
      const created = service.addManagedFile(
        request.file.path,
        String(request.body.display_name ?? ""),
        Number(request.body.category_id),
      );
      broadcastChange("files.changed", created);
      response.json(created);
    } catch (error) {
      if (request.file) fs.rmSync(request.file.path, { force: true });
      response.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      if (request.file && fs.existsSync(request.file.path)) fs.rmSync(request.file.path, { force: true });
      service.clearSession();
    }
  });
  app.get("/api/files/:id", activate, (request, response) => {
    try {
      const file = service.getManagedFile(Number(request.params.id));
      if (!file) throw new Error("الملف غير موجود.");
      response.json(file);
    } catch (error) {
      response.status(404).json({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      service.clearSession();
    }
  });
  app.patch("/api/files/:id/rename", activate, (request, response) => {
    try {
      service.requirePermission("files.upload");
      const updated = service.renameManagedFile(Number(request.params.id), String(request.body.display_name ?? ""));
      broadcastChange("files.changed", updated);
      response.json(updated);
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      service.clearSession();
    }
  });
  app.patch("/api/files/:id/category", activate, (request, response) => {
    try {
      service.requirePermission("files.upload");
      const updated = service.setManagedFileCategory(Number(request.params.id), Number(request.body.category_id));
      broadcastChange("files.changed", updated);
      response.json(updated);
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      service.clearSession();
    }
  });
  app.get("/api/files/:id/download", activate, (request, response) => {
    try {
      const file = service.getManagedFile(Number(request.params.id));
      if (!file) throw new Error("الملف غير موجود.");
      const filePath = service.getManagedFilePath(file.id);
      response.download(filePath, `${file.display_name}${file.extension}`);
    } catch (error) {
      response.status(404).json({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      service.clearSession();
    }
  });
  app.delete("/api/files/:id", activate, (request, response) => {
    try {
      service.deleteManagedFile(Number(request.params.id));
      broadcastChange("files.deleted", { id: Number(request.params.id) });
      response.json({ ok: true });
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      service.clearSession();
    }
  });

  const server = http.createServer(app);
  const webSockets = new Map<WebSocket, string>();
  const sessionTimer = setInterval(() => {
    for (const [socket, token] of webSockets) {
      if (!service.authStatus(token).session_user) {
        webSockets.delete(socket);
        socket.close(1008, "Session expired");
      }
    }
  }, 30_000);
  sessionTimer.unref();
  const wss = new WebSocketServer({ server, path: "/ws" });
  wss.on("connection", (socket) => {
    let authenticated = false;
    const authTimeout = setTimeout(() => socket.close(1008, "Authentication required"), 5000);
    socket.on("message", (data) => {
      if (authenticated) {
        socket.close(1008, "Unexpected message");
        return;
      }
      const requestService = service;
      const previousSession = requestService.captureSession();
      try {
        const message = JSON.parse(data.toString()) as { type?: string; token?: string };
        if (message.type !== "authenticate" || !message.token || !requestService.activateSession(message.token)) {
          requestService.restoreSession(previousSession);
          socket.close(1008, "Authentication failed");
          return;
        }
        requestService.restoreSession(previousSession);
        authenticated = true;
        clearTimeout(authTimeout);
        webSockets.set(socket, message.token);
        socket.send(JSON.stringify({ event: "connected" }));
      } catch {
        requestService.restoreSession(previousSession);
        socket.close(1008, "Authentication failed");
      }
    });
    socket.on("close", () => {
      clearTimeout(authTimeout);
      webSockets.delete(socket);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", resolve);
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  broadcastChange = (event, payload) => {
    const message = JSON.stringify({ event, payload });
    for (const [socket, token] of webSockets) {
      if (!service.authStatus(token).session_user) {
        webSockets.delete(socket);
        socket.close(1008, "Session expired");
      } else if (socket.readyState === socket.OPEN) {
        socket.send(message);
      }
    }
  };

  return {
    port: actualPort,
    broadcast: (event, payload) => {
      const message = JSON.stringify({ event, payload });
      for (const [socket, token] of webSockets) {
        if (!service.authStatus(token).session_user) {
          webSockets.delete(socket);
          socket.close(1008, "Session expired");
        } else if (socket.readyState === socket.OPEN) {
          socket.send(message);
        }
      }
    },
    close: () => {
      clearInterval(sessionTimer);
      return new Promise<void>((resolve, reject) => {
        wss.close(() => server.close((error) => error ? reject(error) : resolve()));
      });
    },
  };
}
