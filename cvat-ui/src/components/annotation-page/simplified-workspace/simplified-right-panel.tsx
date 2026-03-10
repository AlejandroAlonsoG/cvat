// Copyright (C) CVAT.ai Corporation
//
// SPDX-License-Identifier: MIT

import React, { useCallback, useEffect, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import Layout from 'antd/lib/layout';
import Collapse from 'antd/lib/collapse';
import Switch from 'antd/lib/switch';
import Button from 'antd/lib/button';
import Typography from 'antd/lib/typography';
import Empty from 'antd/lib/empty';
import Divider from 'antd/lib/divider';
import { Row } from 'antd/lib/grid';
import { DeleteOutlined } from '@ant-design/icons';

import { ActiveControl, CombinedState } from 'reducers';
import { ObjectType, ShapeType, getCore } from 'cvat-core-wrapper';
import { Canvas } from 'cvat-canvas-wrapper';
import {
    activateObject as activateObjectAction,
    createAnnotationsAsync,
    updateAnnotationsAsync,
    removeObjectAsync,
    rememberObject,
} from 'actions/annotation-actions';
import ItemAttributeComponent from 'components/annotation-page/standard-workspace/objects-side-bar/object-item-attribute';

const cvat = getCore();
const { Panel } = Collapse;
const { Text } = Typography;

// Metadata attribute names to display in the form (excluding uuid & original_path)
const METADATA_DISPLAY_ATTRS = ['specimen_id', 'macroclass', 'class', 'genera', 'campaign_year'];

// Taphonomy attribute names
const TAPHONOMY_ATTRS = ['completeness', 'physical_integrity', 'visual_contrast'];

// Quick flag tag label names
const QUICK_FLAG_LABELS = ['Noise', 'Multiple_Fossils', 'Different_Condition'];

/**
 * Find tag on current frame by label name.
 */
function findTag(states: any[], labelName: string): any | null {
    return states.find(
        (s: any) => s.objectType === ObjectType.TAG && s.label?.name === labelName,
    ) || null;
}

/**
 * Find ALL polygons with label 'Fossil' (case-insensitive) on the current frame.
 * Matches both shapes and tracks.
 */
function findAllFossilPolygons(states: any[]): any[] {
    return states.filter(
        (s: any) =>
            (s.objectType === ObjectType.SHAPE || s.objectType === ObjectType.TRACK) &&
            s.shapeType === ShapeType.POLYGON &&
            s.label?.name?.toLowerCase() === 'fossil',
    );
}

// ===================== ATTRIBUTE LIST =====================
interface AttributeListProps {
    objectState: any;
    attrNames: string[];
}

function AttributeList({ objectState, attrNames }: AttributeListProps): JSX.Element {
    const dispatch = useDispatch();
    const states = useSelector((state: CombinedState) => state.annotation.annotations.states);
    const label = objectState.label;

    // Use a ref that always points to the latest version of objectState from Redux.
    // This fixes the stale-closure bug: when the user rapidly changes field A then field B,
    // the callback for field B will read the post-A objectState from Redux instead of the
    // stale captured reference.
    const stateRef = useRef(objectState);
    useEffect(() => {
        const fresh = states.find((s: any) => s.clientID === objectState.clientID);
        if (fresh) {
            stateRef.current = fresh;
        }
    }, [states, objectState.clientID]);

    const changeAttribute = useCallback((attrID: number, value: string) => {
        const current = stateRef.current;
        current.attributes = { [attrID]: value };
        dispatch(updateAnnotationsAsync([current]));
    }, [dispatch]);

    return (
        <div className='cvat-simplified-attribute-list'>
            {attrNames.map((attrName: string) => {
                const attrDef = label?.attributes?.find((a: any) => a.name === attrName);
                if (!attrDef) return null;

                const attrID = attrDef.id;
                const currentValue = objectState.attributes[attrID] ?? '';

                return (
                    <Row key={attrID} className='cvat-simplified-attribute-row'>
                        <ItemAttributeComponent
                            readonly={false}
                            attrInputType={attrDef.inputType}
                            attrValues={attrDef.values}
                            attrValue={String(currentValue)}
                            attrName={attrName}
                            attrID={attrID}
                            changeAttribute={changeAttribute}
                        />
                    </Row>
                );
            })}
        </div>
    );
}

// ===================== METADATA SECTION =====================
function MetadataSection({ states }: { states: any[] }): JSX.Element {
    const metadataTag = findTag(states, 'Metadata');

    if (!metadataTag) {
        return (
            <div style={{ padding: 8 }}>
                <Empty description='No Metadata tag on this frame' image={Empty.PRESENTED_IMAGE_SIMPLE} />
            </div>
        );
    }

    return <AttributeList objectState={metadataTag} attrNames={METADATA_DISPLAY_ATTRS} />;
}

// ===================== SINGLE FOSSIL ITEM =====================
interface FossilItemProps {
    fossil: any;
    index: number;
}

function FossilItem({ fossil, index }: FossilItemProps): JSX.Element {
    const dispatch = useDispatch();
    const activeControl = useSelector(
        (state: CombinedState) => state.annotation.canvas.activeControl,
    );
    const activatedStateID = useSelector(
        (state: CombinedState) => state.annotation.annotations.activatedStateID,
    );

    const isActive = activatedStateID === fossil.clientID;

    // Click toggles selection: click to select (stays active), click again to deselect
    const handleClick = useCallback(() => {
        if (isActive) {
            // Deselect
            dispatch(activateObjectAction(null, null, null));
        } else {
            // Select — activates on canvas so user can edit points
            dispatch(activateObjectAction(fossil.clientID, null, null));
        }
    }, [isActive, fossil.clientID, dispatch]);

    const handleDelete = useCallback((e: React.MouseEvent) => {
        e.stopPropagation();
        dispatch(removeObjectAsync(fossil, true));
    }, [fossil, dispatch]);

    return (
        <div
            className={`cvat-simplified-fossil-item${isActive ? ' cvat-simplified-fossil-item-active' : ''}`}
        >
            <div
                className='cvat-simplified-fossil-item-header'
                onClick={handleClick}
                role='button'
                tabIndex={0}
            >
                <Text strong style={{ cursor: 'pointer' }}>
                    {isActive ? '▼ ' : '▶ '}
                    {`Fossil #${index + 1}`}
                    <Text type='secondary' style={{ marginLeft: 6, fontWeight: 'normal', fontSize: 11 }}>
                        {`(ID: ${fossil.clientID})`}
                    </Text>
                </Text>
                <Button
                    type='text'
                    danger
                    size='small'
                    icon={<DeleteOutlined />}
                    onClick={handleDelete}
                    title='Delete this fossil polygon'
                />
            </div>
            <AttributeList objectState={fossil} attrNames={TAPHONOMY_ATTRS} />
        </div>
    );
}

// ===================== FOSSILS SECTION (DRAW + LIST) =====================
function FossilsSection(): JSX.Element {
    const dispatch = useDispatch();
    const states = useSelector((state: CombinedState) => state.annotation.annotations.states);
    const labels = useSelector((state: CombinedState) => state.annotation.job.labels);
    const canvasInstance = useSelector(
        (state: CombinedState) => state.annotation.canvas.instance as Canvas,
    );
    const activeControl = useSelector(
        (state: CombinedState) => state.annotation.canvas.activeControl,
    );
    const frameData = useSelector(
        (state: CombinedState) => state.annotation.player.frame.data,
    );

    const fossilPolygons = findAllFossilPolygons(states);

    const isDrawing = activeControl === ActiveControl.DRAW_POLYGON;
    const controlsDisabled = !labels.length || frameData?.deleted;

    // Pick the fossil label for drawing
    const polygonLabels = labels.filter(
        (l: any) => l.type === 'polygon' || l.type === 'any',
    );
    const fossilLabel = polygonLabels.find(
        (l: any) => l.name?.toLowerCase() === 'fossil',
    ) || polygonLabels[0] || null;

    const startDrawing = useCallback(() => {
        if (!fossilLabel || !canvasInstance) return;
        canvasInstance.cancel();
        canvasInstance.draw({
            enabled: true,
            shapeType: ShapeType.POLYGON,
            crosshair: false,
        });
        dispatch(rememberObject({
            activeObjectType: ObjectType.SHAPE,
            activeShapeType: ShapeType.POLYGON,
            activeLabelID: fossilLabel.id as number,
        }));
    }, [canvasInstance, fossilLabel, dispatch]);

    const stopDrawing = useCallback(() => {
        if (!canvasInstance) return;
        canvasInstance.draw({ enabled: false });
    }, [canvasInstance]);

    const handleDrawClick = useCallback(() => {
        if (isDrawing) {
            stopDrawing();
        } else {
            startDrawing();
        }
    }, [isDrawing, startDrawing, stopDrawing]);

    // Keyboard: Enter → finish, N → finish + new, Esc → cancel
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent): void => {
            if (activeControl !== ActiveControl.DRAW_POLYGON) return;
            if (e.key === 'Enter') {
                e.preventDefault();
                stopDrawing();
            } else if (e.key === 'n' || e.key === 'N') {
                e.preventDefault();
                stopDrawing();
                setTimeout(() => startDrawing(), 100);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [activeControl, stopDrawing, startDrawing]);

    return (
        <div>
            <div className='cvat-simplified-draw-fossil-row'>
                <Button
                    type={isDrawing ? 'primary' : 'default'}
                    danger={isDrawing}
                    disabled={controlsDisabled || !fossilLabel}
                    onClick={handleDrawClick}
                    block
                    size='middle'
                >
                    {isDrawing ? 'Stop Drawing (Enter / Esc)' : '⬠ Draw Fossil Polygon'}
                </Button>
            </div>

            {fossilPolygons.length === 0 ? (
                <div style={{ padding: 8 }}>
                    <Empty
                        description='No Fossil polygons on this frame'
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                    />
                </div>
            ) : (
                fossilPolygons.map((fossil: any, idx: number) => (
                    <FossilItem key={fossil.clientID} fossil={fossil} index={idx} />
                ))
            )}
        </div>
    );
}

// ===================== QUICK FLAGS SECTION =====================
interface QuickFlagsSectionProps {
    states: any[];
    labels: any[];
    frameNumber: number;
}

function QuickFlagsSection({ states, labels, frameNumber }: QuickFlagsSectionProps): JSX.Element {
    const dispatch = useDispatch();

    const handleToggle = useCallback((labelName: string, checked: boolean) => {
        const existingTag = findTag(states, labelName);

        if (checked && !existingTag) {
            const label = labels.find((l: any) => l.name === labelName);
            if (!label) return;
            const objectState = new cvat.classes.ObjectState({
                objectType: ObjectType.TAG,
                label,
                frame: frameNumber,
            });
            dispatch(createAnnotationsAsync([objectState]));
        } else if (!checked && existingTag) {
            dispatch(removeObjectAsync(existingTag, true));
        }
    }, [states, labels, frameNumber, dispatch]);

    return (
        <div className='cvat-simplified-quick-flags'>
            {QUICK_FLAG_LABELS.map((labelName) => {
                const exists = !!findTag(states, labelName);
                const labelDef = labels.find((l: any) => l.name === labelName);

                return (
                    <div key={labelName} className='cvat-simplified-quick-flag-row'>
                        <Text strong>{labelName.replace(/_/g, ' ')}</Text>
                        <Switch
                            checked={exists}
                            disabled={!labelDef}
                            onChange={(checked: boolean) => handleToggle(labelName, checked)}
                        />
                    </div>
                );
            })}
        </div>
    );
}

// ===================== MAIN RIGHT PANEL =====================
function SimplifiedRightPanel(): JSX.Element {
    const states = useSelector((state: CombinedState) => state.annotation.annotations.states);
    const labels = useSelector((state: CombinedState) => state.annotation.job.labels);
    const frameNumber = useSelector((state: CombinedState) => state.annotation.player.frame.number);

    return (
        <Layout.Sider
            className='cvat-simplified-right-panel'
            theme='light'
            width={360}
            collapsible={false}
        >
            <div className='cvat-simplified-right-panel-inner'>
                <Collapse
                    defaultActiveKey={['metadata', 'fossils', 'quickflags']}
                    bordered={false}
                    ghost
                >
                    <Panel header='Metadata' key='metadata' className='cvat-simplified-section'>
                        <MetadataSection states={states} />
                    </Panel>

                    <Divider style={{ margin: '4px 0' }} />

                    <Panel header='Fossils' key='fossils' className='cvat-simplified-section'>
                        <FossilsSection />
                    </Panel>

                    <Divider style={{ margin: '4px 0' }} />

                    <Panel header='Quick Flags' key='quickflags' className='cvat-simplified-section'>
                        <QuickFlagsSection
                            states={states}
                            labels={labels}
                            frameNumber={frameNumber}
                        />
                    </Panel>
                </Collapse>
            </div>
        </Layout.Sider>
    );
}

export default React.memo(SimplifiedRightPanel);
