import React from 'react';
import type { Feature } from 'geojson';
import { Legend } from '../components/Legend';
import {
  BESS_DISTRIBUTION_LEGEND_ID,
  BESS_TABLE_LINE_LIMIT,
  allBessDistributionFeatures,
  bessCategoryLineTotal,
  bessFeatureCategory,
  bessLineTotalsForCollection,
  bessScreenshotForUnifiedTab,
  bessTableLineCount,
  type BessDistribution1MiLike,
  type BessLineTotals,
} from '../utils/bessDistributionUtils';
import {
  BESS_HOSTING_CAPACITY_FIELDS,
  BESS_VOLTAGE_FIELDS,
  bessCategorySectionNote,
  hasMeaningfulBessField,
  limitBessFeaturesByCategoryForDisplay,
  propsFromFeature,
  type BessCategoryBucket,
  type BessCategoryLimitedGroup,
} from '../utils/bessDistributionDisplayLimit';
import {
  buildBessDistributionTableColumns,
  formatBessAttributeLabel,
} from '../utils/bessDistributionReportFields';
import {
  dedupeUniqueSegmentAttributeRows,
  hasDisplayableFieldValue,
  partitionConstantVsVaryingFields,
} from '../utils/partitionConstantVaryingFields';

interface Props {
  bessDistribution1mi?: BessDistribution1MiLike;
  screenshots?: Record<string, string>;
}

function buildBessDistributionSummaryParagraph(
  totals: BessLineTotals,
  tableLineCount?: number,
): string {
  const intro =
    'This section evaluates the distribution network infrastructure within a 1-mile radius of the proposed BESS project site to identify network segments associated with battery charging and discharging activities. ';

  const closing =
    ' This analysis provides an overview of the nearby distribution network and supports the preliminary assessment of grid connectivity, infrastructure availability, and potential interconnection opportunities for the proposed BESS project.';

  if (totals.segmentCount <= 0) {
    return (
      intro +
      'No distribution network facilities were identified within the 1-mile study area.' +
      closing
    );
  }

  const fmt = (n: number) => n.toLocaleString('en-US');
  const lineWord = totals.lineCount === 1 ? 'line' : 'lines';
  let counts = totals.joined
    ? `A total of ${fmt(totals.segmentCount)} segments on ${fmt(totals.lineCount)} ${lineWord} were identified within 1 mile (${fmt(totals.chargingSegments)} charging, ${fmt(totals.dischargingSegments)} discharging`
    : `A total of ${fmt(totals.segmentCount)} distribution network facilit${totals.segmentCount !== 1 ? 'ies' : 'y'} were identified, comprising ${fmt(totals.chargingSegments)} charging facilit${totals.chargingSegments !== 1 ? 'ies' : 'y'} and ${fmt(totals.dischargingSegments)} discharging facilit${totals.dischargingSegments !== 1 ? 'ies' : 'y'}`;
  if (totals.otherSegments > 0) {
    counts += totals.joined
      ? `, ${fmt(totals.otherSegments)} other`
      : `, and ${fmt(totals.otherSegments)} other facilit${totals.otherSegments !== 1 ? 'ies' : 'y'}`;
  }
  counts += totals.joined ? ').' : '.';
  if (
    totals.joined &&
    tableLineCount != null &&
    tableLineCount < totals.lineCount
  ) {
    const shown = Math.min(BESS_TABLE_LINE_LIMIT, tableLineCount);
    const shownWord = shown === 1 ? 'line' : 'lines';
    counts += ` The table lists the ${shown.toLocaleString('en-US')} nearest ${shownWord} that publish a feeder or hosting capacity.`;
  } else if (totals.joined && totals.lineCount > BESS_TABLE_LINE_LIMIT) {
    counts += ` Showing the ${BESS_TABLE_LINE_LIMIT} nearest lines.`;
  }

  return intro + counts + closing;
}

const BUCKET_TITLE: Record<BessCategoryBucket, string> = {
  charging: 'Charging',
  discharging: 'Discharging',
  other: 'Other / Uncategorized',
};

const formatValue = (value: unknown): string => {
  if (!hasDisplayableFieldValue(value)) return '-';
  if (typeof value === 'number') {
    if (Number.isInteger(value)) return value.toString();
    return value.toFixed(2);
  }
  return String(value);
};

const isNumericColumn = (key: string): boolean => {
  const lowerKey = key.toLowerCase();
  return (
    lowerKey.includes('kv') ||
    lowerKey.includes('kw') ||
    lowerKey.includes('mw') ||
    lowerKey.includes('mva') ||
    lowerKey.includes('capacity') ||
    lowerKey.includes('voltage') ||
    lowerKey.includes('distance') ||
    lowerKey.includes('count') ||
    lowerKey.includes('amount') ||
    lowerKey.includes('value') ||
    lowerKey.includes('flicker') ||
    lowerKey.includes('deviation') ||
    lowerKey.includes('rating') ||
    lowerKey.includes('load')
  );
};

function rowsFromFeatures(features: Feature[]): Array<Record<string, unknown>> {
  return features.map((f) => propsFromFeature(f));
}

const LINE_IDENTITY_FIELDS = [
  'feeder_id',
  'feeder_circuit_designation_file',
  'circuit_id',
  'feeder1',
  'base_voltage_kvll',
  'base_voltage_(kvll)',
];

/** Table rows need a feeder id or a hosting/voltage value. Section-only pieces stay on the map. */
function joinedLineForTable(feature: Feature): boolean {
  const props = propsFromFeature(feature);
  return (
    hasMeaningfulBessField(props, LINE_IDENTITY_FIELDS) ||
    hasMeaningfulBessField(props, BESS_HOSTING_CAPACITY_FIELDS) ||
    hasMeaningfulBessField(props, BESS_VOLTAGE_FIELDS)
  );
}

function CategorySegmentTable({
  group,
  joined = false,
  sharedKeys,
}: {
  group: BessCategoryLimitedGroup;
  joined?: boolean;
  sharedKeys?: Set<string>;
}) {
  if (group.displayFeatures.length === 0) return null;

  const displayRows = rowsFromFeatures(group.displayFeatures);
  const availableKeys = new Set<string>();
  displayRows.forEach((props) => {
    Object.keys(props).forEach((key) => {
      if (key === 'raw') return;
      if (hasDisplayableFieldValue(props[key])) availableKeys.add(key);
    });
  });

  const candidateColumns = buildBessDistributionTableColumns(availableKeys, displayRows).filter(
    (key) => key !== 'category',
  );
  const { constantFields, varyingKeys } = partitionConstantVsVaryingFields(
    displayRows,
    candidateColumns,
  );
  // Category-local constants that are not already in the shared Properties block
  // still appear here as a compact Attribute/Value strip when useful.
  const localConstants = constantFields.filter(
    (f) => f.key !== 'owner_name' && !sharedKeys?.has(f.key),
  );
  const uniqueSegmentRows = dedupeUniqueSegmentAttributeRows(displayRows, varyingKeys);
  const segmentTableColumns = varyingKeys.length ? [...varyingKeys] : [];
  const note = joined ? null : bessCategorySectionNote(group);
  const shownLabel = joined ? 'lines' : 'in buffer';

  return (
    <div className="space-y-3">
      <h6 className="text-sm font-semibold text-foreground">
        {BUCKET_TITLE[group.bucket]}
        <span className="ml-2 font-normal text-muted-foreground">
          ({group.displayFeatures.length.toLocaleString()} of{' '}
          {group.totalInBuffer.toLocaleString()} {shownLabel})
        </span>
      </h6>
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}

      {localConstants.length > 0 && varyingKeys.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm table-auto border-collapse">
            <tbody>
              {localConstants.map(({ key, value }) => (
                <tr key={key} className="border-t">
                  <th className="p-2 text-left font-medium bg-muted/50 w-1/3 align-top">
                    {formatBessAttributeLabel(key)}
                  </th>
                  <td
                    className={`p-2 ${isNumericColumn(key) ? 'text-right' : 'text-left'} break-all`}
                  >
                    {formatValue(value)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {uniqueSegmentRows.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm table-auto border-collapse">
            <thead>
              <tr className="bg-muted/50">
                {segmentTableColumns.map((colKey) => (
                  <th
                    key={colKey}
                    className={`p-2 ${isNumericColumn(colKey) ? 'text-right' : 'text-left'}`}
                  >
                    {formatBessAttributeLabel(colKey)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {uniqueSegmentRows.map((row, i) => (
                <tr key={i} className="border-t">
                  {segmentTableColumns.map((colKey) => (
                    <td
                      key={colKey}
                      className={`p-2 ${isNumericColumn(colKey) ? 'text-right' : 'text-left'} break-all`}
                    >
                      {formatValue(row.values[colKey])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : localConstants.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm table-auto border-collapse">
            <tbody>
              {localConstants.map(({ key, value }) => (
                <tr key={key} className="border-t">
                  <th className="p-2 text-left font-medium bg-muted/50 w-1/3 align-top">
                    {formatBessAttributeLabel(key)}
                  </th>
                  <td
                    className={`p-2 ${isNumericColumn(key) ? 'text-right' : 'text-left'} break-all`}
                  >
                    {formatValue(value)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No displayable attributes for this category.</p>
      )}
    </div>
  );
}

/**
 * BESS distribution report panel (1 mile).
 * Layout: summary → map → shared infrastructure attributes → Charging / Discharging / Other tables
 * Joined lines: the map draws every line and the table shows the 25 nearest.
 */
export const BessDistributionCategoryPanel: React.FC<Props> = ({
  bessDistribution1mi,
  screenshots = {},
}) => {
  const allForTotals = allBessDistributionFeatures(bessDistribution1mi).filter(
    (f) => f.properties != null,
  );
  const totals = bessLineTotalsForCollection(bessDistribution1mi, allForTotals);
  const tableLines = totals.joined ? allForTotals.filter(joinedLineForTable) : null;
  const screenshotUrl = bessScreenshotForUnifiedTab(screenshots);
  const hasScreenshot = !!screenshotUrl;
  const hasRows = totals.segmentCount > 0;

  const summaryParagraph = buildBessDistributionSummaryParagraph(
    totals,
    tableLines ? bessTableLineCount(bessDistribution1mi, tableLines.length) : undefined,
  );

  if (!hasScreenshot && !hasRows) {
    return (
      <div className="space-y-4">
        <div className="bg-muted p-4">
          <p className="text-sm leading-relaxed text-foreground">{summaryParagraph}</p>
        </div>
      </div>
    );
  }

  const allFeatures = allForTotals;
  const nearestLines = tableLines ? tableLines.slice(0, BESS_TABLE_LINE_LIMIT) : null;
  const lineTotalFor = (bucket: BessCategoryBucket) => {
    const pool = tableLines ?? [];
    const shown = pool.filter((feature) => {
      const category = bessFeatureCategory(feature.properties as Record<string, unknown>);
      const rowBucket: BessCategoryBucket =
        category === 'charging' || category === 'discharging' ? category : 'other';
      return rowBucket === bucket;
    }).length;
    return bessCategoryLineTotal(bessDistribution1mi, bucket, true, shown);
  };
  const limited = nearestLines
    ? {
        displayFeatures: nearestLines,
        groups: (['charging', 'discharging', 'other'] as BessCategoryBucket[])
          .map((bucket) => ({
            bucket,
            totalInBuffer: lineTotalFor(bucket),
            eligibleCount: lineTotalFor(bucket),
            displayFeatures: nearestLines.filter((feature) => {
              const category = bessFeatureCategory(
                feature.properties as Record<string, unknown>,
              );
              const rowBucket: BessCategoryBucket =
                category === 'charging' || category === 'discharging' ? category : 'other';
              return rowBucket === bucket;
            }),
          }))
          .filter((group) => group.displayFeatures.length > 0),
      }
    : (() => {
        // Unjoined: category headings count every line found, not just the stored subset.
        const byCategory = limitBessFeaturesByCategoryForDisplay(allFeatures);
        return {
          ...byCategory,
          groups: byCategory.groups.map((group) => ({
            ...group,
            totalInBuffer: bessCategoryLineTotal(
              bessDistribution1mi,
              group.bucket,
              false,
              group.totalInBuffer,
            ),
          })),
        };
      })();
  const allDisplayRows = rowsFromFeatures(limited.displayFeatures);
  const availableKeys = new Set<string>();
  allDisplayRows.forEach((props) => {
    Object.keys(props).forEach((key) => {
      if (key === 'raw') return;
      if (hasDisplayableFieldValue(props[key])) availableKeys.add(key);
    });
  });
  const sharedCandidateColumns = buildBessDistributionTableColumns(
    availableKeys,
    allDisplayRows,
  );
  const { constantFields: sharedProperties } = partitionConstantVsVaryingFields(
    allDisplayRows,
    sharedCandidateColumns,
  );

  const visibleGroups = limited.groups.filter((g) => g.displayFeatures.length > 0);
  const sharedKeys = new Set(sharedProperties.map((field) => field.key));

  return (
    <div className="space-y-4">
      <div className="bg-muted p-4">
        <p className="text-sm leading-relaxed text-foreground">{summaryParagraph}</p>
      </div>

      <div className="bg-muted p-4 space-y-4">
        {hasScreenshot && (
          <>
            <h4 className="font-semibold">BESS Distribution Lines Map</h4>
            <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
              <div className="absolute inset-0 bg-muted/50 flex items-center justify-center border overflow-hidden">
                <img
                  src={screenshotUrl}
                  alt="BESS Distribution Lines Map"
                  className="w-full h-full object-contain"
                />
              </div>
            </div>
            <Legend tabId={BESS_DISTRIBUTION_LEGEND_ID} />
          </>
        )}

        {hasRows && (
          <div className="space-y-5">
            <div>
              <h5 className="font-semibold text-lg">BESS Distribution Lines within 1 Mile</h5>
            </div>

            {sharedProperties.length > 0 && (
              <div className="space-y-2">
                <h6 className="text-sm font-semibold text-foreground">
                  Shared infrastructure attributes
                </h6>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm table-auto border-collapse">
                    <tbody>
                      {sharedProperties.map(({ key, value }) => (
                        <tr key={key} className="border-t">
                          <th className="p-2 text-left font-medium bg-muted/50 w-1/3 align-top">
                            {formatBessAttributeLabel(key)}
                          </th>
                          <td
                            className={`p-2 ${isNumericColumn(key) ? 'text-right' : 'text-left'} break-all`}
                          >
                            {formatValue(value)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {visibleGroups.length > 0 ? (
              visibleGroups.map((group) => (
                <CategorySegmentTable
                  key={group.bucket}
                  group={group}
                  joined={totals.joined}
                  sharedKeys={sharedKeys}
                />
              ))
            ) : (
              <p className="text-sm text-muted-foreground">
                No displayable BESS facilities for the selected categories.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
