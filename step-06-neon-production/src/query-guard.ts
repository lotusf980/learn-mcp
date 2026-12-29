/**
 * Verifies that every SQL query touching business or staging tables contains an
 * explicit `org_id` filter so application queries never rely solely on RLS
 * (catches Bug #3 where RLS masks a missing WHERE clause on a normal run).
 */
const BUSINESS_TABLE_PATTERN =
  /\b(?:public\.)?(?:customers|categories|products|orders|order_items)\b|\bstaging\.(?:flat_sales|sales_1nf|orders_2nf|products_2nf|order_items_2nf)\b/i;

export interface QueryCheckResult {
  totalChecked: number;
  missingOrgFilter: string[];
}

export function extractTemplateSqlStatements(sourceText: string): string[] {
  const results: string[] = [];
  const regex = /`([\s\S]*?)`/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(sourceText)) !== null) {
    const body = match[1]?.trim() ?? "";
    if (
      /^\s*(?:SELECT|WITH|INSERT|UPDATE|DELETE)\b/i.test(body) &&
      BUSINESS_TABLE_PATTERN.test(body) &&
      !/information_schema\.|pg_catalog\.|pg_constraint/i.test(body)
    ) {
      results.push(body);
    }
  }
  return results;
}

export function checkBusinessQueriesForOrgFilter(
  statements: string[],
): QueryCheckResult {
  const missingOrgFilter: string[] = [];
  for (const sql of statements) {
    if (!/\borg_id\b/i.test(sql)) {
      missingOrgFilter.push(sql.replace(/\s+/g, " ").slice(0, 120));
    }
  }
  return {
    totalChecked: statements.length,
    missingOrgFilter,
  };
}

export function checkSalesToolsBoundaries(salesToolsSource: string): {
  usesDirectPgClient: boolean;
  callsForTenant: boolean;
} {
  return {
    usesDirectPgClient:
      /from\s+["']pg["']/.test(salesToolsSource) ||
      /\bnew\s+Client\b/.test(salesToolsSource),
    callsForTenant: /\bforTenant\s*\(/.test(salesToolsSource),
  };
}
