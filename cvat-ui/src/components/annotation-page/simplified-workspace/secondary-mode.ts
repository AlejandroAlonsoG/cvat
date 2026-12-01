// Copyright (C) CVAT.ai Corporation
//
// SPDX-License-Identifier: MIT

import { useSelector } from 'react-redux';

import { CombinedState } from 'reducers';
import { JobStage } from 'cvat-core-wrapper';

// The secondary annotator reviews the primary's work in the job's validation stage:
// once the primary finishes a job it is moved to "validation" and assigned to them.
export function isSecondaryStage(stage: string | undefined | null): boolean {
    return stage === JobStage.VALIDATION;
}

export function useSecondaryMode(): boolean {
    return useSelector(
        (state: CombinedState) => isSecondaryStage(state.annotation.job.instance?.stage),
    );
}

// The only field the secondary annotator fills in, on every Fossil polygon.
export const SECONDARY_CONTRAST_ATTR = 'visual_contrast_v2';

export const SECONDARY_CONTRAST_KEYS: Record<string, string> = {
    1: 'Good',
    2: 'Medium',
    3: 'Bad',
};

// Flags the secondary annotator may still change; the rest are the primary's call.
export const SECONDARY_FLAG_KEYS: Record<string, string> = {
    n: 'Noise',
    l: 'Low_annotation_confidence',
};

export const SECONDARY_TOGGLE_POLYGONS_KEY = 'h';

// Save every this many rated frames, so a closed tab loses little work.
export const SECONDARY_SAVE_EVERY = 10;
