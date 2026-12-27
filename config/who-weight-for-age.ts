/**
 * Single source of truth for WHO weight-for-age reference values.
 *
 * WARNING: THESE VALUES ARE APPROXIMATE (linearly interpolated between 36, 48, and 60 months).
 * VERIFY AGAINST THE OFFICIAL WHO CHILD GROWTH STANDARDS TABLE BEFORE REAL CLINICAL OR FIELD USE.
 */

export const WHO_WARNING =
  'Approximate WHO weight-for-age limits — verify against the official WHO table before real use.';

export interface WhoAnchor {
  sex: 'M' | 'F';
  ageMonths: number;
  sd3: number;
  sd2: number;
  median: number;
}

export const WHO_WEIGHT_FOR_AGE: Record<'M' | 'F', Record<number, [number, number, number]>> = {
  M: {
    36: [10.0, 11.3, 14.3],
    48: [11.2, 12.7, 16.3],
    60: [12.4, 14.1, 18.3],
  },
  F: {
    36: [9.6, 10.8, 13.9],
    48: [10.8, 12.3, 16.1],
    60: [11.8, 13.7, 18.2],
  },
};

export const WHO_ANCHOR_ROWS: WhoAnchor[] = (['M', 'F'] as const).flatMap((sex) =>
  Object.entries(WHO_WEIGHT_FOR_AGE[sex]).map(([age, [sd3, sd2, median]]) => ({
    sex,
    ageMonths: Number(age),
    sd3,
    sd2,
    median,
  }))
);

export const VALID_WEIGHT_KG = { min: 5, max: 40 } as const;
export const VALID_HEIGHT_CM = { min: 40, max: 140 } as const;
export const WEIGHT_DROP_WATCH_KG = 0.3;

export function whoThresholds(sex: 'M' | 'F', ageMonths: number): [number, number, number] {
  const table = WHO_WEIGHT_FOR_AGE[sex];
  const m = Math.max(36, Math.min(60, ageMonths));
  const lo = m <= 48 ? 36 : 48;
  const hi = lo + 12;
  const frac = (m - lo) / 12;
  return [
    Number((table[lo][0] + (table[hi][0] - table[lo][0]) * frac).toFixed(2)),
    Number((table[lo][1] + (table[hi][1] - table[lo][1]) * frac).toFixed(2)),
    Number((table[lo][2] + (table[hi][2] - table[lo][2]) * frac).toFixed(2)),
  ];
}

export type GrowthStatus = 'ok' | 'watch' | 'under' | 'severe';

export function classifyWeightForAge(
  sex: 'M' | 'F',
  ageMonths: number,
  kg: number,
  previousKg?: number | null
): { status: GrowthStatus; sd3: number; sd2: number; median: number; dropKg: number } {
  const [sd3, sd2, median] = whoThresholds(sex, ageMonths);
  const dropKg =
    typeof previousKg === 'number' && !Number.isNaN(previousKg)
      ? Math.round((previousKg - kg) * 100) / 100
      : 0;
  let status: GrowthStatus = kg < sd3 ? 'severe' : kg < sd2 ? 'under' : 'ok';
  if (status === 'ok' && dropKg >= WEIGHT_DROP_WATCH_KG) {
    status = 'watch';
  }
  return { status, sd3, sd2, median, dropKg };
}

export function ageInMonths(dobIso: string, refIso?: string): number {
  const [y, m, d] = dobIso.split('-').map(Number);
  const ref = refIso ? new Date(`${refIso}T00:00:00Z`) : new Date();
  let mo = (ref.getUTCFullYear() - y) * 12 + (ref.getUTCMonth() + 1 - m);
  if (ref.getUTCDate() < d) mo -= 1;
  return Math.max(0, mo);
}
