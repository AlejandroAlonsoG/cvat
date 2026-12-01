// Copyright (C) CVAT.ai Corporation
//
// SPDX-License-Identifier: MIT

// Client side of the paleontological taxonomic standard.
//
// The standard is a flat table served by /api/paleo/taxonomy-standard: one row
// per accepted branch, one column per rank, in hierarchy order. It is NOT a
// strict tree -- e.g. the family Araucariaceae sits under both Pinales and
// Araucariales -- so nothing here walks parent pointers. Every question is
// answered by filtering the set of rows, which degrades gracefully wherever the
// sheet is ambiguous.
//
// An empty cell is meaningful: it says the rank does not apply to that branch
// (Superclass is empty for 218 of 252 rows), so '' is a valid selected state.

export interface TaxonomyLevel {
    attr: string;
    title: string;
}

export interface TaxonomyStandard {
    version: string;
    sheet: string;
    levels: TaxonomyLevel[];
    rows: string[][];
    // Folded copy of `rows`, built once, so matching never re-folds per call.
    folded: string[][];
    indexByAttr: Map<string, number>;
}

// A value per level, aligned with `levels`. '' means "not set".
export type Selection = string[];

export type FieldStatus =
    | 'ok' // matches the standard, consistent with the ranks above
    | 'empty' // nothing recorded (includes the importer's Unknown_* placeholders)
    | 'not-applicable' // the standard leaves this rank empty for the current branch
    | 'off-standard' // the value does not appear anywhere in this rank's column
    | 'conflict'; // a real term at this rank, but it contradicts a rank above

const PLACEHOLDER_RE = /^(unknown|sin|desconocido)([\s_-].*)?$/i;
// The dataset writes this where the standard leaves the cell empty for the branch.
const NOT_APPLICABLE_RE = /^not[\s_-]?applicable$/i;

export const NOT_APPLICABLE_VALUE = 'Not_Applicable';

/** The registry's placeholder for an unset rank: Unknown_Class, Unknown_Phylum_Division... */
export function unknownValue(attr: string): string {
    return `Unknown_${attr.split('_').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join('_')}`;
}

/** Collapse the whitespace variants that survive an Excel round-trip. */
export function normalize(value: unknown): string {
    if (typeof value !== 'string') return '';
    return value.replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Values the importer writes when a rank was never annotated
 * (see UNKNOWN_VALUES / Unknown_<Level> in generar_cvat_rondas.py). They mean
 * "not filled", so they render blank rather than as a standard violation.
 */
export function isPlaceholder(value: unknown): boolean {
    const text = normalize(value);
    if (!text || text === '-' || text === '--') return true;
    if (/^n\/?a$/i.test(text) || /^none$/i.test(text)) return true;
    return PLACEHOLDER_RE.test(text) || NOT_APPLICABLE_RE.test(text);
}

/** Case- and accent-insensitive key, so 'Huergina' and 'huergina' are the same term. */
export function fold(value: unknown): string {
    return normalize(value)
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase();
}

// ===================== FETCHING =====================

const ENDPOINT = '/api/paleo/taxonomy-standard';

let pending: Promise<TaxonomyStandard | null> | null = null;

function build(payload: any): TaxonomyStandard {
    const levels: TaxonomyLevel[] = (payload.levels ?? []).map((level: any) => ({
        attr: String(level.attr),
        title: String(level.title ?? level.attr),
    }));

    const rows: string[][] = (payload.rows ?? []).map((row: any[]) => (
        levels.map((_, index) => normalize(row?.[index]))
    ));

    return {
        version: String(payload.version ?? ''),
        sheet: String(payload.sheet ?? ''),
        levels,
        rows,
        folded: rows.map((row) => row.map(fold)),
        indexByAttr: new Map(levels.map((level, index) => [level.attr, index])),
    };
}

/**
 * Fetch the standard once per page load. Resolves to null when the standard is
 * unavailable (not mounted, unreadable, endpoint missing) -- callers fall back
 * to rendering plain attribute fields rather than breaking the panel.
 */
export function fetchTaxonomyStandard(): Promise<TaxonomyStandard | null> {
    if (!pending) {
        // CVAT only renders its vendor media type; plain application/json gets a 406.
        pending = fetch(ENDPOINT, { credentials: 'same-origin', headers: { Accept: 'application/vnd.cvat+json' } })
            .then((response) => {
                if (!response.ok) return null;
                return response.json();
            })
            .then((payload) => {
                if (!payload || !Array.isArray(payload.levels) || !payload.levels.length) return null;
                return build(payload);
            })
            .catch(() => null);
    }

    return pending;
}

/** Drop the memoized copy so the next call re-reads the sheet. Used by tests. */
export function resetTaxonomyStandardCache(): void {
    pending = null;
}

// ===================== SELECTION =====================

/** Read the current attribute values of a tag into a level-aligned selection. */
export function selectionFromValues(
    standard: TaxonomyStandard,
    valueByAttr: Record<string, string>,
): Selection {
    return standard.levels.map((level) => {
        const raw = valueByAttr[level.attr];
        return isPlaceholder(raw) ? '' : normalize(raw);
    });
}

/**
 * Rows still reachable, applying the set ranks top-down and dropping any that
 * would empty the set.
 *
 * Dropping rather than intersecting matters: a record loaded with a
 * contradictory value (Class=Insecta under Kingdom=Plantae) matches no row at
 * all, and a plain intersection would leave every other field with an empty
 * dropdown and no way out. Ignoring the offending rank keeps the rest of the
 * form usable while validateSelection flags it in red.
 */
function narrowTopDown(
    standard: TaxonomyStandard,
    selection: Selection,
    skipIndex = -1,
): number[] {
    let candidates = standard.rows.map((_, index) => index);

    for (let level = 0; level < standard.levels.length; level++) {
        if (level === skipIndex || !selection[level]) continue;

        const wanted = fold(selection[level]);
        const narrowed = candidates.filter((row) => standard.folded[row][level] === wanted);
        if (narrowed.length) candidates = narrowed;
    }

    return candidates;
}

/** Row indices agreeing with every set level of `selection`. */
export function matchRows(standard: TaxonomyStandard, selection: Selection): number[] {
    return narrowTopDown(standard, selection);
}

export interface LevelOptions {
    // Distinct non-empty values still reachable at this rank.
    values: string[];
    // Some reachable branch leaves this rank empty.
    allowEmpty: boolean;
    // The standard has no value for this rank on the current branch.
    notApplicable: boolean;
}

/**
 * What can still be chosen at `index`, given every *other* set level. The
 * level's own value is excluded from the filter so that re-opening a field
 * offers its siblings rather than only itself.
 */
export function optionsForLevel(
    standard: TaxonomyStandard,
    selection: Selection,
    index: number,
): LevelOptions {
    const candidates = narrowTopDown(standard, selection, index);

    const seen = new Map<string, string>();
    let allowEmpty = false;

    for (const row of candidates) {
        const value = standard.rows[row][index];
        if (!value) {
            allowEmpty = true;
        } else if (!seen.has(standard.folded[row][index])) {
            seen.set(standard.folded[row][index], value);
        }
    }

    const values = Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
    return { values, allowEmpty, notApplicable: !values.length && allowEmpty };
}

/**
 * Apply a choice and propagate it.
 *
 * - every rank *below* `index` is cleared, because it described a branch that
 *   may no longer apply;
 * - every rank *above* `index` is filled when the remaining rows leave it with
 *   exactly one value (an empty cell counts as a value: the rank genuinely does
 *   not apply to this branch). Where the sheet is ambiguous -- Araucariaceae
 *   under two orders -- the rank is left for the annotator instead of guessed.
 *
 * Clearing a field (value === '') runs the same path.
 */
export function applySelection(
    standard: TaxonomyStandard,
    selection: Selection,
    index: number,
    value: string,
): Selection {
    const next = selection.slice();
    next[index] = normalize(value);

    for (let below = index + 1; below < next.length; below++) {
        next[below] = '';
    }

    // The explicit choice wins. Seed from the rows that carry it, then re-apply
    // the ranks above one by one, dropping any that contradicts it -- otherwise
    // picking Kingdom=Plantae under Macroclass=Arthropoda would leave a record
    // matching no branch at all.
    const folded = fold(next[index]);
    let candidates = next[index]
        ? standard.folded.reduce<number[]>((acc, row, position) => {
            if (row[index] === folded) acc.push(position);
            return acc;
        }, [])
        : standard.rows.map((_, position) => position);

    if (!candidates.length) {
        // The value is not in the standard (only reachable for a stale stored
        // value); leave the rest alone rather than wiping the record.
        return next;
    }

    for (let above = 0; above < index; above++) {
        if (!next[above]) continue;
        const ancestor = fold(next[above]);
        const narrowed = candidates.filter((row) => standard.folded[row][above] === ancestor);
        if (narrowed.length) {
            candidates = narrowed;
        } else {
            next[above] = '';
        }
    }

    for (let above = 0; above < index; above++) {
        const distinct = new Map<string, string>();
        for (const row of candidates) {
            distinct.set(standard.folded[row][above], standard.rows[row][above]);
        }

        if (distinct.size === 1) {
            next[above] = distinct.values().next().value as string;
        } else if (!distinct.has(fold(next[above]))) {
            // Still undetermined and the previous value is no longer reachable.
            next[above] = '';
        }
    }

    return next;
}

// ===================== VALIDATION =====================

export interface FieldIssue {
    status: FieldStatus;
    // Set for 'conflict': the rank above that the value contradicts.
    conflictsWith?: { title: string; value: string };
}

/**
 * Classify every level in one top-down pass, holding the set of rows still
 * consistent with the ranks seen so far.
 *
 * A value that empties the set is flagged but does NOT narrow it, so the ranks
 * below are judged against the last consistent context instead of cascading red
 * from a single bad cell.
 */
export function validateSelection(
    standard: TaxonomyStandard,
    selection: Selection,
): FieldIssue[] {
    const issues: FieldIssue[] = standard.levels.map(() => ({ status: 'empty' as FieldStatus }));

    let matched: number[] = standard.rows.map((_, index) => index);
    // The deepest rank accepted so far, used to name the conflicting ancestor.
    let lastAccepted = -1;

    standard.levels.forEach((_, index) => {
        const value = selection[index];

        if (!value) {
            const stillPossible = matched.some((row) => !standard.rows[row][index]);
            const hasAlternatives = matched.some((row) => standard.rows[row][index]);
            issues[index] = {
                status: stillPossible && !hasAlternatives ? 'not-applicable' : 'empty',
            };
            return;
        }

        const folded = fold(value);
        const narrowed = matched.filter((row) => standard.folded[row][index] === folded);

        if (narrowed.length) {
            issues[index] = { status: 'ok' };
            matched = narrowed;
            lastAccepted = index;
            return;
        }

        const existsAtRank = standard.folded.some((row) => row[index] === folded);
        if (!existsAtRank) {
            issues[index] = { status: 'off-standard' };
            return;
        }

        issues[index] = {
            status: 'conflict',
            conflictsWith: lastAccepted >= 0 ? {
                title: standard.levels[lastAccepted].title,
                value: selection[lastAccepted],
            } : undefined,
        };
    });

    return issues;
}

export function countProblems(issues: FieldIssue[]): number {
    return issues.filter((issue) => issue.status === 'off-standard' || issue.status === 'conflict').length;
}
