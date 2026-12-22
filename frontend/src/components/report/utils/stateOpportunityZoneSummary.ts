export interface StateOpportunityZoneFeature {
  properties?: Record<string, unknown> | null;
}

export const STATE_OPPORTUNITY_ZONE_DESCRIPTION =
  "State Opportunity Zones are designated by individual states to encourage investment and economic development. Programs, benefits, and eligibility requirements vary by state; inclusion in a mapped zone does not by itself confirm eligibility for a specific tax credit or incentive.";

export const STATE_OPPORTUNITY_ZONE_UNDETERMINED =
  "State Opportunity Zone designation could not be determined for the project area.";

function propertyText(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).trim();
}

function formatLocation(properties: Record<string, unknown> | null | undefined): string {
  const tractValue = propertyText(properties?.census_tract);
  const countyValue = propertyText(properties?.county);
  const state = propertyText(properties?.state);
  const tract = tractValue && /^census tract/i.test(tractValue)
    ? tractValue
    : tractValue
      ? `Census Tract ${tractValue}`
      : "";
  const county = countyValue && !/county$/i.test(countyValue)
    ? `${countyValue} County`
    : countyValue;
  return [tract, county, state].filter(Boolean).join(", ");
}

export function stateOpportunityZoneSummary(
  features: readonly StateOpportunityZoneFeature[] | undefined,
  error?: unknown,
): string {
  if (typeof error === "string" && error.trim()) return STATE_OPPORTUNITY_ZONE_UNDETERMINED;
  if (features == null) return STATE_OPPORTUNITY_ZONE_UNDETERMINED;
  if (!features.length) {
    return "No State Opportunity Zone designation was identified for the project area.";
  }

  const intersecting = features.filter(
    (feature) => feature.properties?.project_relationship === "intersects",
  );
  if (!intersecting.length) {
    return "No State Opportunity Zone designation was identified for the project area.";
  }

  const locations = [...new Set(
    intersecting
      .map((feature) => formatLocation(feature.properties))
      .filter(Boolean),
  )];
  const locationText = locations.length ? ` in ${locations.join("; ")}` : "";

  return `The project area intersects a designated State Opportunity Zone${locationText}.`;
}
