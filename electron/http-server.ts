import express, { type NextFunction, type Request, type Response } from "express";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseContext } from "./database";
import { BusinessService } from "./service";

export interface LocalServerHandle {
  port: number;
  close: () => Promise<void>;
  broadcast: (event: string, payload?: unknown) => void;
}

export async function startLocalServer(
  context: DatabaseContext,
  service: BusinessService,
  port: number,
): Promise<LocalServerHandle> {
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
    response.header("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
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
    if (!service.activateSession(token)) {
      response.status(401).json({ error: "انتهت الجلسة أو أُلغيت." });
      return;
    }
    response.locals.authToken = token;
    next();
  }

  app.get("/api/health", (_request, response) => {
    response.json({ ok: true, name: "Cyber-Café Gestion", port });
  });
  app.get("/api/auth/status", (request, response) => {
    const authorization = request.header("authorization");
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
    response.json(service.authStatus(token));
  });
  app.post("/api/auth/setup-owner", (request, response) => {
    try { response.json(service.setupOwner(request.body)); }
    catch (error) { response.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
  });
  app.post("/api/auth/login", (request, response) => {
    try { response.json(service.login(request.body)); }
    catch (error) { response.status(401).json({ error: error instanceof Error ? error.message : String(error) }); }
  });
  app.post("/api/auth/logout", activate, (request, response) => {
    try {
      service.logout(response.locals.authToken);
      response.json({ ok: true });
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

  app.get("/api/business", activate, (_request, response) => {
    try { response.json(service.getBusinessSettings()); } catch (error) { response.status(400).json({ error: String(error) }); }
    finally { service.clearSession(); }
  });
  app.post("/api/business", activate, (request, response) => {
    try { const saved = service.saveBusinessSettings(request.body); broadcastChange("business.changed", saved); response.json(saved); }
    catch (error) { response.status(403).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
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
  app.get("/api/service-suggestions", activate, (_request, response) => {
    try { response.json(service.listServiceSuggestions()); }
    finally { service.clearSession(); }
  });
  app.get("/api/note-suggestions", activate, (_request, response) => {
    try { response.json(service.listNoteSuggestions()); }
    finally { service.clearSession(); }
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
    try { response.json(service.addFileCategory(String(request.body.name ?? ""))); }
    catch (error) { response.status(400).json({ error: error instanceof Error ? error.message : String(error) }); }
    finally { service.clearSession(); }
  });
  app.post("/api/file-categories/reorder", activate, (request, response) => {
    try { service.reorderFileCategories(request.body.ids); response.json({ ok: true }); }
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
  app.post("/api/files/upload", activate, upload.single("file"), (request, response) => {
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
      response.json(service.renameManagedFile(Number(request.params.id), String(request.body.display_name ?? "")));
    } catch (error) {
      response.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      service.clearSession();
    }
  });
  app.patch("/api/files/:id/category", activate, (request, response) => {
    try {
      response.json(service.setManagedFileCategory(Number(request.params.id), Number(request.body.category_id)));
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
  const webSockets = new Set<WebSocket>();
  const wss = new WebSocketServer({ server, path: "/ws" });
  wss.on("connection", (socket) => {
    webSockets.add(socket);
    socket.on("close", () => webSockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", resolve);
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  broadcastChange = (event, payload) => {
    const message = JSON.stringify({ event, payload });
    for (const socket of webSockets) {
      if (socket.readyState === socket.OPEN) socket.send(message);
    }
  };

  return {
    port: actualPort,
    broadcast: (event, payload) => {
      const message = JSON.stringify({ event, payload });
      for (const socket of webSockets) {
        if (socket.readyState === socket.OPEN) socket.send(message);
      }
    },
    close: () => new Promise<void>((resolve, reject) => {
      wss.close(() => server.close((error) => error ? reject(error) : resolve()));
    }),
  };
}
