import { describe, expect, it } from "vitest";
import { classifyWorkerResult, safeWorkerDetail, workerRunSummary } from "./worker-health.ts";

describe("worker result quality", () => {
  it("distinguishes successful, partial and fully failed batches", () => {
    expect(classifyWorkerResult({processed:2,errors:0})).toBe("ok");
    expect(classifyWorkerResult({processed:2,errors:[{symbol:"private",message:"upstream secret"}]})).toBe("partial");
    expect(classifyWorkerResult({claimed:3,done:0,failed:3})).toBe("failed");
    expect(classifyWorkerResult({claimed:3,sent:2,dead:1,failed:0})).toBe("partial");
    expect(classifyWorkerResult({skipped:3,errors:0})).toBe("ok");
    expect(classifyWorkerResult({dividendProcessed:2,errors:1})).toBe("partial");
  });
  it("exposes aggregate safe fields without ids, targets or upstream messages", () => {
    const source = {processed:2.9,errors:[{target:"secret-key",message:"private@example.test"}],userId:"private",message:"/secret/path",sent:Infinity};
    expect(safeWorkerDetail(source)).toEqual({processed:2,errors:1});
    expect(workerRunSummary("partial",{dividendErrors:2})).toContain("分红更新异常");
    expect(workerRunSummary("failed",source)).not.toContain("private");
  });
});
