import fs from "node:fs";
import path from "node:path";
import type { NetworkSettings } from "../shared/types";

export function networkSettingsPath(userDataPath: string): string {
  return path.join(userDataPath, "network-settings.json");
}

export function loadNetworkSettings(userDataPath: string): NetworkSettings {
  const filePath = networkSettingsPath(userDataPath);
  if (!fs.existsSync(filePath)) {
    return { mode: "server", device_role: "unconfigured", setup_complete: false, host: "", port: 4747, pairing_code: "", paired: false };
  }
  try {
    return {
      mode: "server",
      device_role: "unconfigured",
      setup_complete: false,
      host: "",
      port: 4747,
      pairing_code: "",
      paired: false,
      ...JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<NetworkSettings>,
    };
  } catch {
    return { mode: "server", device_role: "unconfigured", setup_complete: false, host: "", port: 4747, pairing_code: "", paired: false };
  }
}

export function saveNetworkSettings(userDataPath: string, value: NetworkSettings): NetworkSettings {
  fs.mkdirSync(userDataPath, { recursive: true });
  if (!["server", "client"].includes(value.mode)) throw new Error("وضع الشبكة غير صالح.");
  if (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535) {
    throw new Error("رقم المنفذ غير صالح.");
  }
  if (value.mode === "client" && !/^([A-Za-z0-9.-]+)$/.test(value.host.trim())) {
    throw new Error("عنوان جهاز الرئيس غير صالح.");
  }
  const normalized: NetworkSettings = {
    mode: value.mode,
    device_role: value.device_role,
    setup_complete: value.setup_complete,
    host: value.host.trim(),
    port: value.port,
    pairing_code: value.pairing_code.trim(),
    paired: value.paired,
  };
  fs.writeFileSync(networkSettingsPath(userDataPath), JSON.stringify(normalized, null, 2), "utf8");
  return normalized;
}
