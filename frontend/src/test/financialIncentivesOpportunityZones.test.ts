import { describe, expect, it } from "vitest";
import { getLegendData } from "@/components/report/components/Legend";
import { SECTION_CONFIGS } from "@/components/report/utils/sectionConfigs";

describe("financial incentives opportunity zones report tab", () => {
  it("keeps the combined and State-only map captures available", () => {
    const section = SECTION_CONFIGS.find(({ id }) => id === "financial_incentives");
    const opportunityZoneTabs = section?.tabs?.filter(
      ({ id }) => id === "opportunity-zones" || id === "state-opportunity-zones",
    );

    expect(opportunityZoneTabs).toEqual([
      { id: "opportunity-zones", name: "Opportunity Zones" },
      { id: "state-opportunity-zones", name: "State Opportunity Zones Map" },
    ]);
  });

  it("draws the federal and state legend colors on the exported opportunity zone image", () => {
    expect(getLegendData("financial-incentives-opportunity-zones")).toEqual({
      title: "Opportunity Zones",
      items: [
        { color: "#6DE1D2", label: "Federal Opportunity Zones" },
      ],
    });
    expect(getLegendData("financial-incentives-state-opportunity-zones")).toEqual({
      title: "State Opportunity Zones",
      items: [{ color: "#3B82F6", label: "State Opportunity Zone" }],
    });
  });
});
