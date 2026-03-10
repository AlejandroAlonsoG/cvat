// Copyright (C) CVAT.ai Corporation
//
// SPDX-License-Identifier: MIT

import './styles.scss';
import React from 'react';
import Layout from 'antd/lib/layout';

import CanvasLayout from 'components/annotation-page/canvas/grid-layout/canvas-layout';
import RemoveConfirmComponent from 'components/annotation-page/standard-workspace/remove-confirm';
import CanvasContextMenuContainer from 'containers/annotation-page/canvas/canvas-context-menu';
import CanvasPointContextMenuComponent from 'components/annotation-page/canvas/views/canvas2d/canvas-point-context-menu';
import BrushTools from 'components/annotation-page/canvas/views/canvas2d/brush-tools';

import SimplifiedRightPanel from './simplified-right-panel';
import MetadataTopBox from './metadata-top-box';

export default function SimplifiedWorkspace(): JSX.Element {
    return (
        <Layout hasSider className='cvat-simplified-workspace'>
            <Layout className='cvat-simplified-workspace-center'>
                <MetadataTopBox />
                <CanvasLayout />
            </Layout>
            <BrushTools />
            <SimplifiedRightPanel />
            <CanvasContextMenuContainer />
            <CanvasPointContextMenuComponent />
            <RemoveConfirmComponent />
        </Layout>
    );
}
