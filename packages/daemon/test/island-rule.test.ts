import { describe, expect, test } from "bun:test";
import { ISLAND_RULE_ID, ISLAND_TITLE, islandRuleKeys, MASCOT_RULE_ID, upsertKwinRule } from "../../desktop/kwin-rules.mjs";

describe("Tasarım — Ada KWin kuralı (FAZ 3 mekanizması korunur)", () => {
  test("[yaren-island] title 'Yaren Ada', positionrule=2 Force; maskot kuralı ayrı kalır", () => {
    expect(ISLAND_RULE_ID).toBe("yaren-island");
    expect(ISLAND_TITLE).toBe("Yaren Ada");
    expect(MASCOT_RULE_ID).toBe("yaren-mascot");
    const keys = islandRuleKeys({ x: 868, y: 1058 });
    expect(keys).toMatchObject({ title: "Yaren Ada", titlematch: "2", position: "868,1058", positionrule: "2" });
    const out = upsertKwinRule("", ISLAND_RULE_ID, keys);
    expect(out).toContain("[General]\nOrder=yaren-island");
    expect(out).toContain("[yaren-island]");
    const withMascot = upsertKwinRule(out, MASCOT_RULE_ID, { title: "Yaren Maskot", positionrule: "2", position: "2040,1092" });
    expect(withMascot).toContain("Order=yaren-island,yaren-mascot");
    expect(withMascot).toContain("[yaren-island]");
    expect(withMascot).toContain("position=868,1058");
  });
});
