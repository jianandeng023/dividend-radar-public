import { describe, expect, it } from "vitest";
import { formatAlertDate, formatFullDateTime, formatQuoteTime } from "./time-format";

describe("行情与提醒时间格式化", () => {
  it("按北京时间展示并带上日期，不依赖运行环境的本地时区", () => {
    expect(formatQuoteTime("2026-08-08T01:42:00.000Z")).toBe("08-08 09:42");
    expect(formatFullDateTime("2026-08-08T01:42:00.000Z")).toBe("2026-08-08 09:42");
  });

  it("带 +08:00 偏移的时间不会被再次换算", () => {
    expect(formatQuoteTime("2026-08-08T09:42:00+08:00")).toBe("08-08 09:42");
  });

  it("提醒时间不再用「刚刚」冒充有效时间", () => {
    expect(formatAlertDate("2026-11-05T02:18:00.000Z")).toBe("11-05 10:18");
    expect(formatAlertDate("不是时间")).toBe("时间未知");
  });

  it("缺失与非法行情时间分别给出明确说明", () => {
    expect(formatQuoteTime(null)).toBe("无行情时间");
    expect(formatQuoteTime("不是时间")).toBe("时间未知");
  });
});
