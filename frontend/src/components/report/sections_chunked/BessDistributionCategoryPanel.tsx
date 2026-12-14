import React from 'react';
import type { Feature } from 'geojson';
import { Legend } from '../components/Legend';
import {
  BESS_DISTRIBUTION_LEGEND_ID,
  allBessDistributionFeatures,
  bessScreenshotForUnifiedTab,
  countBessDistributionAll,
  countBessDistributionByCategory,
  type BessDistribution1MiLike,
} from '../utils/bessDistributionUtils';
import {
  bessCategorySectionNote,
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

function buildBessDistributionSummaryParagraph(options: {
  segmentCount: number;
  chargingCount: number;
  dischargingCount: number;
  otherCount: number;
}): string {
  const { segmentCount, chargingCount, dischargingCount, otherCount } = options;

  const intro =
    'This section evaluates the distribution network infrastructure within a 1-mile radius of the proposed BESS project site to identify network segments associated with battery charging and discharging activities. ';

  const closing =
    ' This analysis provides an overview of the nearby distribution network and supports the preliminary assessment of grid connectivity, infrastructure availability, and potential interconnection opportunities for the proposed BESS project.';

  if (segmentCount <= 0) {
    return (
      intro +
      'No distribution network facilities were identified within the 1-mile study area.' +
      closing
    );
  }

  const fmt = (n: number) => n.toLocaleString('en-US');
  let counts =
    `A total of ${fmt(segmentCount)} distribution network facilit${segmentCount !== 1 ? 'ies' : 'y'} were identified, comprising ${fmt(chargingCount)} charging facilit${chargingCount !== 1 ? 'ies' : 'y'} and ${fmt(dischargingCount)} discharging facilit${dischargingCount !== 1 ? 'ies' : 'y'}`;
  if (otherCount > 0) {
    counts += `, and ${fmt(otherCount)} other facilit${otherCount !== 1 ? 'ies' : 'y'}`;
  }
  counts += '.';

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

function CategorySegmentTable({
  group,
}: {
  group: BessCategoryLimitedGroup;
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
  const localConstants = constantFields.filter((f) => f.key !== 'owner_name');
  const uniqueSegmentRows = dedupeUniqueSegmentAttributeRows(displayRows, varyingKeys);
  const segmentTableColumns = varyingKeys.length ? [...varyingKeys] : [];
  const note = bessCategorySectionNote(group);

  return (
    <div className="space-y-3">
      <h6 className="text-sm font-semibold text-foreground">
        {BUCKET_TITLE[group.bucket]}
        <span className="ml-2 font-normal text-muted-foreground">
          ({group.displayFeatures.length.toLocaleString()} of{' '}
          {group.totalInBuffer.toLocaleString()} in buffer)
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
 * (up to 100 attribute-complete segments per category).
 */
export const BessDistributionCategoryPanel: React.FC<Props> = ({
  bessDistribution1mi,
  screenshots = {},
}) => {
  const segmentCount = countBessDistributionAll(bessDistribution1mi);
  const chargingCount = countBessDistributionByCategory(bessDistribution1mi, 'charging');
  const dischargingCount = countBessDistributionByCategory(bessDistribution1mi, 'discharging');
  const otherCount = Math.max(0, segmentCount - chargingCount - dischargingCount);
  const screenshotUrl = bessScreenshotForUnifiedTab(screenshots);
  const hasScreenshot = !!screenshotUrl;
  const hasRows = segmentCount > 0;

  const summaryParagraph = buildBessDistributionSummaryParagraph({
    segmentCount,
    chargingCount,
    dischargingCount,
    otherCount,
  });

  if (!hasScreenshot && !hasRows) {
    return (
      <div className="space-y-4">
        <div className="bg-muted p-4">
          <p className="text-sm leading-relaxed text-foreground">{summaryParagraph}</p>
        </div>
      </div>
    );
  }

  const allFeatures = allBessDistributionFeatures(bessDistribution1mi).filter(
    (f) => f.properties != null,
  );
  const limited = limitBessFeaturesByCategoryForDisplay(allFeatures);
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
                <CategorySegmentTable key={group.bucket} group={group} />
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
