import { FilterQuery } from '@mikro-orm/core';

export interface ParsedTag {
  namespace?: string;
  value: string;
  negated?: boolean;
}

export interface TagGroup {
  namespace: string | null;
  values: string[];
}

export interface TagBadge {
  raw: string;
  namespace: string | null;
  value: string;
  filterUrl: string;
}

export interface ActiveTagChip {
  raw: string;
  namespace?: string;
  value: string;
  negated?: boolean;
  removeUrl: string;
}

/**
 * Parse raw tag inputs (single string, array, or JSON-encoded array) into
 * deduplicated `{ namespace, value }` pairs.
 */
export function parseTagStrings(raw?: string | string[]): ParsedTag[] {
  if (!raw) return [];
  let items: string[];
  if (Array.isArray(raw)) {
    items = raw;
  } else {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        items = Array.isArray(parsed) ? parsed.map(String) : [raw];
      } catch {
        items = [raw];
      }
    } else {
      items = [raw];
    }
  }

  const seen = new Set<string>();
  const result: ParsedTag[] = [];
  for (const item of items) {
    let trimmed = item.trim();
    if (!trimmed) continue;
    let negated = false;
    if (trimmed.startsWith('!')) {
      negated = true;
      trimmed = trimmed.slice(1).trim();
      if (!trimmed) continue;
    }
    const colonIdx = trimmed.indexOf(':');
    let namespace: string | undefined;
    let value: string;
    if (colonIdx !== -1) {
      const ns = trimmed.slice(0, colonIdx).trim();
      value = trimmed.slice(colonIdx + 1).trim();
      namespace = ns.length > 0 ? ns : undefined;
    } else {
      value = trimmed;
    }
    if (!value) continue;
    const dedupeKey = `${negated ? '!' : ''}${(namespace ?? '').toLowerCase()}::${value.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    result.push(negated ? { namespace, value, negated: true } : { namespace, value });
  }
  return result;
}

export function formatTagRaw(tag: {
  namespace?: string | null;
  value: string;
  negated?: boolean;
}): string {
  const base = tag.namespace ? `${tag.namespace}:${tag.value}` : tag.value;
  return tag.negated ? `!${base}` : base;
}

export const NONE_FILTER_VALUE = '__none__';

export function formatTagChipValue(tag: {
  namespace?: string | null;
  value: string;
}): string {
  if (tag.value === NONE_FILTER_VALUE) {
    return tag.namespace ? `${tag.namespace}: None` : 'Other: None';
  }
  return tag.value;
}

/**
 * Build MikroORM filter conditions for tag filtering:
 * OR within the same namespace for included tags, AND across namespaces;
 * excluded tags (`negated: true`) require `$none` matching.
 * `__none__` matches items with no tag in that namespace (or any tag in that namespace when negated).
 */
export function buildTagFilterConditions<T>(
  parsedTags: ParsedTag[],
): FilterQuery<T>[] {
  if (parsedTags.length === 0) return [];
  const noneFilters = parsedTags.filter((t) => t.value === NONE_FILTER_VALUE);
  const included = parsedTags.filter(
    (t) => !t.negated && t.value !== NONE_FILTER_VALUE,
  );
  const excluded = parsedTags.filter(
    (t) => t.negated && t.value !== NONE_FILTER_VALUE,
  );
  const byNs = new Map<string, ParsedTag[]>();
  for (const t of included) {
    const key = (t.namespace ?? '').toLowerCase();
    const list = byNs.get(key) ?? [];
    list.push(t);
    byNs.set(key, list);
  }
  const conditions: FilterQuery<T>[] = [];
  for (const group of byNs.values()) {
    if (group.length === 1) {
      const t = group[0];
      conditions.push({
        tags: { namespace: t.namespace ?? null, value: t.value },
      } as FilterQuery<T>);
    } else {
      conditions.push({
        $or: group.map((t) => ({
          tags: { namespace: t.namespace ?? null, value: t.value },
        })),
      } as FilterQuery<T>);
    }
  }
  for (const t of excluded) {
    conditions.push({
      tags: { $none: { namespace: t.namespace ?? null, value: t.value } },
    } as FilterQuery<T>);
  }
  for (const t of noneFilters) {
    if (t.negated) {
      conditions.push({
        tags: { namespace: t.namespace ?? null },
      } as FilterQuery<T>);
    } else {
      conditions.push({
        tags: { $none: { namespace: t.namespace ?? null } },
      } as FilterQuery<T>);
    }
  }
  return conditions;
}

/**
 * Group tags by namespace (sorted alphabetically, ungrouped `null` last),
 * with values ordered by descending usage count (alphabetical tie-breaker).
 */
export function groupTags(
  tags: Iterable<{ namespace?: string | null; value: string }>,
): TagGroup[] {
  const tagMap = new Map<string | null, Map<string, number>>();
  for (const tag of tags) {
    const ns = tag.namespace ?? null;
    let counts = tagMap.get(ns);
    if (!counts) {
      counts = new Map<string, number>();
      tagMap.set(ns, counts);
    }
    counts.set(tag.value, (counts.get(tag.value) ?? 0) + 1);
  }
  return [...tagMap.entries()]
    .sort(([a], [b]) => {
      if (a === null && b === null) return 0;
      if (a === null) return 1;
      if (b === null) return -1;
      return a.localeCompare(b);
    })
    .map(([namespace, counts]) => ({
      namespace,
      values: [...counts.entries()]
        .sort(([aVal, aCount], [bVal, bCount]) =>
          bCount !== aCount ? bCount - aCount : aVal.localeCompare(bVal),
        )
        .map(([val]) => val),
    }));
}

export function formatTagsForView(
  tags: Iterable<{ namespace?: string | null; value: string }>,
  basePath: string,
): TagBadge[] {
  return [...tags].map((t) => {
    const raw = formatTagRaw(t);
    const params = new URLSearchParams({ tag: raw });
    return {
      raw,
      namespace: t.namespace ?? null,
      value: t.value,
      filterUrl: `${basePath}?${params.toString()}`,
    };
  });
}

export function buildActiveTagChips(
  parsedTags: ParsedTag[],
  basePath: string,
): { activeTags: ActiveTagChip[]; activeTagKeys: string[] } {
  const activeTags = parsedTags.map((t, idx) => {
    const raw = formatTagRaw(t);
    const params = new URLSearchParams();
    parsedTags.forEach((other, otherIdx) => {
      if (otherIdx !== idx) {
        params.append('tag', formatTagRaw(other));
      }
    });
    const qs = params.toString();
    return {
      raw,
      namespace: t.namespace,
      value: formatTagChipValue(t),
      negated: Boolean(t.negated),
      removeUrl: qs ? `${basePath}?${qs}` : basePath,
    };
  });
  return {
    activeTags,
    activeTagKeys: activeTags.map((t) => t.raw),
  };
}
