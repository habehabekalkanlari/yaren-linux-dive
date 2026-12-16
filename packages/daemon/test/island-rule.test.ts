import { describe, expect, test } from "bun:test";
import { ISLAND_RULE_ID, ISLAND_TITLE, islandRuleKeys, upsertKwinRule } from "../../desktop/kwin-rules.mjs";

describe("Tasarım — Ada KWin kuralı", () => {
  test("[yaren-island] title 'Yaren Ada', positionrule=2 Force; diğer kurallar korunur", () => {
    expect(ISLAND_RULE_ID).toBe("yaren-island");
    expect(ISLAND_TITLE).toBe("Yaren Ada");
    const keys = islandRuleKeys({ x: 868, y: 1058 });
    expect(keys).toMatchObject({ title: "Yaren Ada", titlematch: "2", position: "868,1058", positionrule: "2" });
    const out = upsertKwinRule("", ISLAND_RULE_ID, keys);
    expect(out).toContain("[General]\nOrder=yaren-island");
    expect(out).toContain("[yaren-island]");
    const withOther = upsertKwinRule(out, "baska-kural", { title: "Baska", positionrule: "2", position: "2040,1092" });
    expect(withOther).toContain("Order=yaren-island,baska-kural");
    expect(withOther).toContain("[yaren-island]");
    expect(withOther).toContain("position=868,1058");
  });
});
