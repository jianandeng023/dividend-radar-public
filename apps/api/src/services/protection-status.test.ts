import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, it, expect } from "vitest";
import { protectionStatus } from "./protection-status.ts";

describe("protection status", () => {
  it("does not report missing, malformed, stale or failed protection as healthy", async () => {
    const dir = await mkdtemp(join(tmpdir(), "radar-protection-"));
    const now = Date.now(); const fresh = new Date(now).toISOString();
    try {
      expect((await protectionStatus(dir, now)).every(item => item.attention)).toBe(true);
      await writeFile(join(dir,"recovery.json"), JSON.stringify({status:"healthy", checkedAt:fresh, lastSuccessAt:fresh, message:"secret path"}));
      await writeFile(join(dir,"backup.json"), JSON.stringify({status:"backed_up", checkedAt:fresh, lastSuccessAt:new Date(now - 40*3600_000).toISOString()}));
      await writeFile(join(dir,"restore.json"), "invalid");
      let checks = await protectionStatus(dir, now);
      expect(checks[0].attention).toBe(false); expect(JSON.stringify(checks)).not.toContain("secret path");
      expect(checks[1]).toMatchObject({status:"stale", attention:true});
      expect(checks[2]).toMatchObject({status:"unknown", attention:true});
      await writeFile(join(dir,"backup.json"), JSON.stringify({status:"failed", checkedAt:fresh, lastSuccessAt:fresh}));
      checks = await protectionStatus(dir, now);
      expect(checks[1]).toMatchObject({status:"failed", lastSuccessAt:fresh, attention:true});
    } finally { await rm(dir,{recursive:true,force:true}); }
  });
});
