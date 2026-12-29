import fs from "node:fs";
import path from "node:path";
import { normalizeDatabaseUrl } from "../src/db.ts";

export { normalizeDatabaseUrl };

export function readEnvKeyFromDevVars(
  devVarsPath: string,
  targetKey: string,
): string | undefined {
  if (!fs.existsSync(devVarsPath)) {
    return undefined;
  }

  const lines = fs.readFileSync(devVarsPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (key === targetKey && val) {
      return val;
    }
  }

  return undefined;
}

export function resolveCliDatabaseUrl(
  stepDir: string,
  envKey = "DATABASE_URL",
): string | undefined {
  const fromEnv = process.env[envKey]?.trim();
  if (fromEnv) {
    return normalizeDatabaseUrl(fromEnv);
  }
  const fromDevVars = readEnvKeyFromDevVars(
    path.join(stepDir, ".dev.vars"),
    envKey,
  );
  return fromDevVars ? normalizeDatabaseUrl(fromDevVars) : undefined;
}
