/**
 * The rows a model picker shows: everything current, plus a retired model only
 * while it is the one selected.
 *
 * A retired model has a better successor, often at a lower price, so a new
 * visitor has no reason to see it. It stays in the catalog and stays runnable
 * because a person may already be on it, and removing the selected row would
 * leave them running a model the list no longer names, with no way to see the
 * switch `ReplaceDeprecatedModel` offers.
 *
 * A model with a dated `retirement` is current until that instant and retired
 * after it, so a tab or Worker left open across the removal stops offering it
 * without a deploy. `at` is the time the list is drawn for.
 */
export interface RetirementNotice {
  /** Vendor's removal instant, epoch milliseconds. */
  at: number;
  /** Short date as the vendor's notice prints it ("Mar 1"). */
  label: string;
  /** Id of the suggested successor, if the vendor names one. */
  replacedBy?: string;
}

type Retirable = { id: string; deprecated?: boolean; retirement?: RetirementNotice };

/** True once the vendor's removal instant has passed. */
export function hasRetired(model: Pick<Retirable, 'retirement'>, at = Date.now()): boolean {
  return model.retirement !== undefined && at >= model.retirement.at;
}

export function hideRetiredModels<T extends Retirable>(
  models: readonly T[],
  selectedId: string | undefined,
  at = Date.now()
): T[] {
  return models.filter((model) => (!model.deprecated && !hasRetired(model, at)) || model.id === selectedId);
}

/**
 * The picker's pointer for a model that is leaving: "Retiring Mar 1", with a
 * tooltip naming the removal and the replacement. Null for a model that is not
 * on a dated retirement, or whose date has passed (it then shows as retired).
 */
export function retirementBadge(
  model: Retirable,
  successorLabel: string | undefined,
  at = Date.now()
): { label: string; title: string } | null {
  const retirement = model.retirement;
  if (!retirement || hasRetired(model, at)) return null;
  return {
    label: `Retiring ${retirement.label}`,
    title: `The vendor removes this model on ${retirement.label}${successorLabel ? `. Use ${successorLabel} instead.` : '.'} It still runs until then.`,
  };
}
