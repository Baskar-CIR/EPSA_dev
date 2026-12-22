import { describe, expect, it } from "vitest";
import { stateOpportunityZoneSummary } from "@/components/report/utils/stateOpportunityZoneSummary";

describe("state opportunity zone summary", () => {
  it("describes intersecting zones by tract and jurisdiction", () => {
    expect(stateOpportunityZoneSummary([
      {
        properties: {
          census_tract: "Census Tract 9603",
          county: "Wilcox",
          state: "Georgia",
          project_relationship: "intersects",
        },
      },
      {
        properties: {
          census_tract: "Census Tract 9604",
          county: "Wilcox",
          state: "Georgia",
          project_relationship: "intersects",
        },
      },
    ])).toBe(
      "The project area intersects a designated State Opportunity Zone in Census Tract 9603, Wilcox County, Georgia; Census Tract 9604, Wilcox County, Georgia.",
    );
  });

  it("does not report zones that are merely nearby", () => {
    expect(stateOpportunityZoneSummary([{
      properties: {
        census_tract: "9603",
        county: "Wilcox County",
        state: "Georgia",
        project_relationship: "within_one_mile",
      },
    }])).toBe(
      "No State Opportunity Zone designation was identified for the project area.",
    );
  });

  it("does not infer an intersection from saved data without relationship metadata", () => {
    expect(stateOpportunityZoneSummary([{
      properties: { census_tract: "9603", county: "Wilcox", state: "Georgia" },
    }])).toBe("No State Opportunity Zone designation was identified for the project area.");
  });

  it("reports when no intersecting state zone is identified", () => {
    expect(stateOpportunityZoneSummary([])).toBe(
      "No State Opportunity Zone designation was identified for the project area.",
    );
  });

  it("does not treat a failed lookup as a negative finding", () => {
    expect(stateOpportunityZoneSummary([], "State Opportunity Zones data could not be loaded.")).toBe(
      "State Opportunity Zone designation could not be determined for the project area.",
    );
  });

  it("does not treat a report without state-zone data as a negative finding", () => {
    expect(stateOpportunityZoneSummary(undefined)).toBe(
      "State Opportunity Zone designation could not be determined for the project area.",
    );
  });
});
