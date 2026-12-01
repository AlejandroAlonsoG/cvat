// Copyright (C) CVAT.ai Corporation
//
// SPDX-License-Identifier: MIT

import './styles.scss';
import React, { useCallback, useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import Layout from 'antd/lib/layout';

import { CombinedState } from 'reducers';
import { Canvas } from 'cvat-canvas-wrapper';

import CanvasLayout from 'components/annotation-page/canvas/grid-layout/canvas-layout';
import RemoveConfirmComponent from 'components/annotation-page/standard-workspace/remove-confirm';
import CanvasContextMenuContainer from 'containers/annotation-page/canvas/canvas-context-menu';
import CanvasPointContextMenuComponent from 'components/annotation-page/canvas/views/canvas2d/canvas-point-context-menu';
import BrushTools from 'components/annotation-page/canvas/views/canvas2d/brush-tools';

import SimplifiedRightPanel from './simplified-right-panel';
import MetadataTopBox from './metadata-top-box';
import { useSecondaryMode } from './secondary-mode';

export default function SimplifiedWorkspace(): JSX.Element {
    const secondary = useSecondaryMode();
    const frameNumber = useSelector((state: CombinedState) => state.annotation.player.frame.number);

    // The secondary annotator starts every frame without the primary's polygons, so their
    // contrast judgement is their own; they can reveal them when they cannot find the fossil.
    const [showPolygons, setShowPolygons] = useState(!secondary);
    useEffect(() => {
        setShowPolygons(!secondary);
    }, [frameNumber, secondary]);
    const togglePolygons = useCallback(() => setShowPolygons((shown) => !shown), []);

    // The secondary annotator may look at the primary's polygons but never change them:
    // the canvas treats every object as locked (no dragging, no point editing).
    const canvasInstance = useSelector((state: CombinedState) => state.annotation.canvas.instance as Canvas | null);
    useEffect(() => {
        if (!canvasInstance) return () => {};
        canvasInstance.configure({ forceDisableEditing: secondary });
        return () => canvasInstance.configure({ forceDisableEditing: false });
    }, [canvasInstance, secondary]);

    const classNames = [
        'cvat-simplified-workspace',
        secondary ? 'cvat-simplified-secondary' : '',
        showPolygons ? '' : 'cvat-simplified-polygons-hidden',
    ].filter(Boolean).join(' ');

    return (
        <Layout hasSider className={classNames}>
            <Layout className='cvat-simplified-workspace-center'>
                <MetadataTopBox />
                <CanvasLayout />
            </Layout>
            <BrushTools />
            <SimplifiedRightPanel
                secondary={secondary}
                showPolygons={showPolygons}
                onTogglePolygons={togglePolygons}
            />
            <CanvasContextMenuContainer />
            <CanvasPointContextMenuComponent />
            <RemoveConfirmComponent />
        </Layout>
    );
}
