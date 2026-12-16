/**
 * How the cloud library can be ordered. Shared by the Worker, which sorts and
 * pages inside SQL, and the account page, which only names the order: sorting a
 * fetched page of fifty would hide whatever the next page holds, so the order
 * has to be the query's.
 *
 * Worker-safe on purpose (no `@/` imports): `cloud/src/job-routes.ts` imports it.
 *
 * Duration is not an order here. A clip's length is only stored as the
 * *requested* setting, under different keys per model (`durationSeconds`,
 * `duration`, sometimes a string), edits store the source's length rather than
 * the output's, and imports and saved YouTube sections carry neither. Sorting on
 * that would put every clip without the key in one arbitrary block.
 */
export const ASSET_SORTS = ['newest', 'oldest', 'largest', 'smallest', 'rating'] as const;
export type AssetSort = (typeof ASSET_SORTS)[number];

/** The order a client gets when it sends none, and the only one whose cursor has no prefix. */
export const DEFAULT_ASSET_SORT: AssetSort = 'newest';

export function isAssetSort(value: unknown): value is AssetSort {
  return typeof value === 'string' && (ASSET_SORTS as readonly string[]).includes(value);
}

/** The option labels in the library's Sort menu. */
export const ASSET_SORT_LABELS: Record<AssetSort, string> = {
  newest: 'Newest first',
  oldest: 'Oldest first',
  largest: 'Largest first',
  smallest: 'Smallest first',
  rating: 'Highest rated',
};

/** The same order as it reads at the end of a sentence ("…, newest first."). */
export const ASSET_SORT_PHRASES: Record<AssetSort, string> = {
  newest: 'newest first',
  oldest: 'oldest first',
  largest: 'largest files first',
  smallest: 'smallest files first',
  rating: 'highest rated first',
};
