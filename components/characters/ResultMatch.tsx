'use client';

import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { shotLabel } from '@/lib/characters/chain-browser';
import { hasDrift, rerollFromAsset, rerollFromRecord } from '@/lib/characters/reroll';
import { ensureResultMatch, matchEntries, needsScoring, type MatchTarget } from '@/lib/characters/result-match';
import { matchBand, matchDisplayScore, type MatchBand } from '@/lib/characters/thresholds';
import type { ResultCastMember, ResultMatch as Match, UnscoredReason } from '@/lib/characters/types';
import { useAccountStore } from '@/store/useAccountStore';
import { useGalleryStore } from '@/store/useGalleryStore';
import { useRerollStore } from '@/store/useRerollStore';

import ChainActions from './ChainActions';
import PromoteFrame from './PromoteFrame';

/** Green holds, amber is worth a look, red reads as drift. The same tones the rating control uses. */
const TONE: Record<MatchBand, string> = {
  holds: 'border-[var(--neon-cyan)]/50 bg-[var(--neon-cyan)]/10 text-[var(--neon-cyan)]',
  check: 'border-[var(--brand-accent)]/50 bg-[var(--brand-accent)]/10 text-[var(--brand-accent)]',
  drifted: 'border-red-300/50 bg-red-400/10 text-red-200',
};
const QUIET = 'border-[var(--border)] text-[var(--foreground-muted)]';

const UNSCORED: Record<UnscoredReason, string> = {
  'no-face': 'No face was found in this result, so there is nothing to compare.',
  'too-large': 'This file is too large to score in the browser.',
  'scorer-failed': 'This result could not be compared to the master image.',
};

const seconds = (value: number) => `${value.toFixed(1)}s`;

/**
 * What one character's score says. The wording asks for a look before it
 * claims anything: a turned head or a small face can score low on a shot that
 * is fine, so even the lowest band leads with "Check".
 */
export function matchLabel(member: Pick<ResultCastMember, 'name'>, match: Match): { text: string; detail: string; band: MatchBand | null } {
  if (match.status !== 'scored') {
    if (match.status === 'pending') return { text: `${member.name}: scoring match`, detail: 'Comparing this result to the master image.', band: null };
    return { text: `${member.name}: not scored`, detail: UNSCORED[match.reason ?? 'scorer-failed'], band: null };
  }
  const band = matchBand(match.cosine);
  const score = matchDisplayScore(match.cosine);
  const weakest = match.minAtSeconds !== undefined && match.framesWithFace > 1 ? ` Weakest frame at ${seconds(match.minAtSeconds)}.` : '';
  const frames = match.framesSampled > 1 ? ` Face found in ${match.framesWithFace} of ${match.framesSampled} sampled frames.` : '';
  if (band === 'holds') return { text: `${member.name}: match ${score}`, detail: `Compared to the master image.${frames}`, band };
  if (band === 'check') return { text: `${member.name}: match ${score}, worth a check`, detail: `Close to the master image, but not a clear match.${frames}${weakest}`, band };
  return { text: `Check ${member.name}: match ${score}, may have drifted`, detail: `This does not look like the master image.${frames}${weakest}`, band };
}

/**
 * The face-match score under a result with a cast, with "Reroll this shot"
 * when a character drifted. Renders nothing for a result without characters,
 * and only a result with a missing score ever starts the scorer.
 */
export default function ResultMatch({ target, className = '' }: { target: MatchTarget; className?: string }) {
  const record = useGalleryStore((state) =>
    target.kind === 'browser' ? state.records.find((entry) => entry.id === target.recordId) : undefined
  );
  const asset = useAccountStore((state) =>
    target.kind === 'cloud' ? state.assets.find((entry) => entry.id === target.assetId) : undefined
  );
  const reroll = useRerollStore((state) => state.handler);
  const pricer = useRerollStore((state) => state.price);
  const [rerolling, setRerolling] = useState(false);

  const cast = target.kind === 'browser' ? record?.cast : asset?.metadata.cast;
  const match = target.kind === 'browser' ? record?.match : asset?.match;
  const waiting = needsScoring({ cast, match });
  const key = target.kind === 'browser' ? target.recordId : target.assetId;
  // Set when "Continue from this shot" found no frame that holds: the reroll is
  // then offered even if the stored score did not show drift. Per result.
  const [chainMissed, setChainMissed] = useState<string | null>(null);

  useEffect(() => {
    // Lazy: this is the only place a shown result starts the scorer, and only when a score is missing.
    if (waiting) void ensureResultMatch(target.kind === 'browser' ? { kind: 'browser', recordId: key } : { kind: 'cloud', assetId: key });
  }, [waiting, target.kind, key]);

  if (!cast?.members.length) return null;
  const entries = matchEntries(cast, match);
  const kind = target.kind === 'browser' ? record?.kind : asset?.kind;
  const rating = target.kind === 'browser' ? record?.rating : asset?.rating;
  const from = shotLabel(record?.slug, cast.prompt || record?.prompt || asset?.metadata.prompt || '');
  const drifted = hasDrift(entries);
  const rerollRequest = record ? rerollFromRecord(record) : asset ? rerollFromAsset(asset) : null;
  const request = drifted || chainMissed === key ? rerollRequest : null;
  const price = request && pricer ? pricer(request) : null;

  const run = async () => {
    if (!reroll || !request) return;
    setRerolling(true);
    try {
      await reroll(request);
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : 'Could not reroll this shot.');
    } finally {
      setRerolling(false);
    }
  };

  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      <ul aria-label="Character match" className="flex flex-wrap items-center gap-1.5">
        {cast.members.map((member, index) => {
          const label = matchLabel(member, entries[index]);
          return (
            <li
              key={member.characterId}
              title={label.detail}
              className={`inline-flex min-h-7 items-center rounded-md border px-2 text-[0.71875rem] font-medium ${label.band ? TONE[label.band] : QUIET}`}
            >
              {label.text}
              <span className="sr-only">. {label.detail}</span>
            </li>
          );
        })}
      </ul>
      {reroll && request && (
        <button type="button" disabled={rerolling} onClick={() => void run()} className="btn-secondary text-xs">
          <RefreshCw size={14} aria-hidden="true" />
          {price !== null && Number.isFinite(price) ? `Reroll this shot · $${price.toFixed(2)}` : 'Reroll this shot'}
        </button>
      )}
      {kind === 'video' && (
        <ChainActions
          key={'chain:' + key}
          target={target}
          cast={cast}
          from={from}
          {...(asset?.jobId ? { fromJobId: asset.jobId } : {})}
          canReroll={Boolean(reroll && rerollRequest)}
          onNoFrame={() => setChainMissed(key)}
        />
      )}
      {rating === 'great' && <PromoteFrame key={'promote:' + key} target={target} cast={cast} />}
    </div>
  );
}
