// Copyright (C) CVAT.ai Corporation
//
// SPDX-License-Identifier: MIT

import React, { useState } from 'react';
import { useSelector } from 'react-redux';
import Alert from 'antd/lib/alert';
import { DownOutlined, RightOutlined } from '@ant-design/icons';
import { CombinedState } from 'reducers';
import { ObjectType } from 'cvat-core-wrapper';

function MetadataTopBox(): JSX.Element | null {
    const [collapsed, setCollapsed] = useState(false);
    const states = useSelector((state: CombinedState) => state.annotation.annotations.states);

    // Find the Metadata tag on the current frame
    const metadataTag = states.find(
        (s: any) => s.objectType === ObjectType.TAG && s.label?.name === 'Metadata',
    );

    if (!metadataTag) {
        return (
            <div className='cvat-simplified-metadata-top-box'>
                <Alert
                    type='info'
                    showIcon
                    message='No Metadata tag found on this frame.'
                />
            </div>
        );
    }

    // Extract uuid and original_path from tag attributes
    const attributes = metadataTag.attributes || {};
    const labelAttrs = metadataTag.label?.attributes || [];

    let uuid = '';
    let originalPath = '';

    for (const attr of labelAttrs) {
        const val = attributes[attr.id];
        if (attr.name === 'uuid') {
            uuid = val || '';
        } else if (attr.name === 'original_path') {
            originalPath = val || '';
        }
    }

    // Split original_path by semicolons and render as a list
    const paths = originalPath
        ? originalPath.split(';').map((p: string) => p.trim()).filter(Boolean)
        : [];

    const toggleIcon = collapsed
        ? <RightOutlined style={{ cursor: 'pointer', marginRight: 6 }} onClick={() => setCollapsed(false)} />
        : <DownOutlined style={{ cursor: 'pointer', marginRight: 6 }} onClick={() => setCollapsed(true)} />;

    return (
        <div className='cvat-simplified-metadata-top-box'>
            <Alert
                type='info'
                showIcon={false}
                message={(
                    <div>
                        <div
                            style={{ cursor: 'pointer', userSelect: 'none' }}
                            onClick={() => setCollapsed(!collapsed)}
                            role='button'
                            tabIndex={0}
                        >
                            {toggleIcon}
                            <strong>UUID:</strong>
                            {' '}
                            {uuid || 'N/A'}
                        </div>
                        {!collapsed && paths.length > 0 && (
                            <div style={{ marginTop: 4 }}>
                                <strong>Original Paths:</strong>
                                <ul className='cvat-simplified-metadata-paths-list'>
                                    {paths.map((p: string, idx: number) => (
                                        <li key={idx}>{p}</li>
                                    ))}
                                </ul>
                            </div>
                        )}
                    </div>
                )}
            />
        </div>
    );
}

export default React.memo(MetadataTopBox);
