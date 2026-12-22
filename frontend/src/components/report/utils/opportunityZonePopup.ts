interface OpportunityZonePopupFeature {
  id?: string | number;
  properties?: Record<string, unknown> | null;
}

type OpportunityZoneFeature = GeoJSON.Feature<GeoJSON.Geometry, GeoJSON.GeoJsonProperties>;

export function combineOpportunityZoneFeatures(
  federalFeatures: readonly OpportunityZoneFeature[],
  stateFeatures: readonly OpportunityZoneFeature[],
): OpportunityZoneFeature[] {
  const federal = federalFeatures.map((feature) => ({
    ...feature,
    properties: {
      ...(feature.properties ?? {}),
      zone_type: "federal",
      zone_id: feature.properties?.zone_id ?? feature.id,
      designation_name: "Federal Opportunity Zone",
    },
  }));
  const state = stateFeatures
    .filter((feature) => feature.properties?.project_relationship === "intersects")
    .map((feature) => ({
      ...feature,
      properties: {
        ...(feature.properties ?? {}),
        zone_type: "state",
        zone_id: feature.properties?.zone_id ?? feature.id,
        designation_name: "State Opportunity Zone",
      },
    }));

  return [...federal, ...state];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildOpportunityZonePopupHTML(
  features: readonly OpportunityZonePopupFeature[],
): string | null {
  const entries = new Map<string, { type: "federal" | "state"; details: Set<string> }>();

  features.forEach((feature) => {
    const properties = feature.properties ?? {};
    const type = properties?.zone_type;
    if (type !== "federal" && type !== "state") return;

    const identity = String(
      properties.zone_id ??
      feature.id ??
      [type, properties.census_tract, properties.county, properties.state].join("|"),
    );
    const key = `${type}:${identity}`;
    let entry = entries.get(key);
    if (!entry) {
      entry = { type, details: new Set<string>() };
      entries.set(key, entry);
    }

    const tract = properties.census_tract;
    const county = properties.county;
    const state = properties.state;
    const tractText = typeof tract === "string" || typeof tract === "number"
      ? String(tract).replace(/^Census Tract\s*/i, "")
      : "";
    const detail = [
      tractText ? `Census Tract ${tractText}` : "",
      typeof county === "string" || typeof county === "number" ? String(county).trim() : "",
      typeof state === "string" || typeof state === "number" ? String(state).trim() : "",
    ].filter(Boolean).join(", ");
    if (detail) entry.details.add(detail);
  });

  if (!entries.size) return null;

  const rows = [...entries.values()].map(({ type, details }) => {
    const label = type === "federal" ? "Federal Opportunity Zone" : "State Opportunity Zone";
    const detailHtml = [...details]
      .map((detail) => `<div class="opportunity-zone-popup-detail">${escapeHtml(detail)}</div>`)
      .join("");
    return `<section class="opportunity-zone-popup-item"><strong>${label}</strong>${detailHtml}</section>`;
  }).join("");

  return `<div class="popup-container"><div class="popup-title">Opportunity Zones at this location</div><div class="popup-content">${rows}</div></div>`;
}
