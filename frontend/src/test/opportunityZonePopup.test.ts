import { describe, expect, it } from "vitest";
import {
  buildOpportunityZonePopupHTML,
  combineOpportunityZoneFeatures,
} from "@/components/report/utils/opportunityZonePopup";

describe("opportunity zone popup", () => {
  it("shows federal and state designations when both zones overlap", () => {
    const sharedPolygon = {
      type: "Polygon" as const,
      coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
    };
    const features = combineOpportunityZoneFeatures(
      [{
        type: "Feature",
        id: "federal-123",
        geometry: sharedPolygon,
        properties: {
          census_tract: "123",
          county: "Example County",
          state: "Example State",
        },
      }],
      [{
        type: "Feature",
        id: "state-456",
        geometry: sharedPolygon,
        properties: {
          project_relationship: "intersects",
          census_tract: "456",
          county: "Example County",
          state: "Example State",
        },
      }],
    );
    const html = buildOpportunityZonePopupHTML(features);

    expect(html).toContain("Federal Opportunity Zone");
    expect(html).toContain("State Opportunity Zone");
    expect(html).toContain("Census Tract 123");
    expect(html).toContain("Census Tract 456");
  });

  it("excludes state zones that do not intersect the project", () => {
    const features = combineOpportunityZoneFeatures([], [{
      type: "Feature",
      geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] },
      properties: { project_relationship: "within_one_mile" },
    }]);

    expect(features).toHaveLength(0);
  });

  it("escapes popup details and ignores features without a known designation", () => {
    const html = buildOpportunityZonePopupHTML([
      {
        properties: {
          zone_type: "state",
          county: "<Example & County>",
        },
      },
      { properties: { zone_type: "other" } },
    ]);

    expect(html).toContain("&lt;Example &amp; County&gt;");
    expect(html).not.toContain("<Example & County>");
    expect(buildOpportunityZonePopupHTML([{ properties: {} }])).toBeNull();
  });
});
