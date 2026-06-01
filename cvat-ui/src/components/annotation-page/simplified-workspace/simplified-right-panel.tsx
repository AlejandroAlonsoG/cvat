// Copyright (C) CVAT.ai Corporation
//
// SPDX-License-Identifier: MIT

import React, { useCallback, useEffect, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import Layout from 'antd/lib/layout';
import Collapse from 'antd/lib/collapse';
import Switch from 'antd/lib/switch';
import Button from 'antd/lib/button';
import Input from 'antd/lib/input';
import Select from 'antd/lib/select';
import Typography from 'antd/lib/typography';
import Empty from 'antd/lib/empty';
import Divider from 'antd/lib/divider';
import { Row } from 'antd/lib/grid';
import Col from 'antd/lib/col';
import { DeleteOutlined } from '@ant-design/icons';

import { ActiveControl, CombinedState, Rotation } from 'reducers';
import { ObjectType, ShapeType, getCore } from 'cvat-core-wrapper';
import { Canvas } from 'cvat-canvas-wrapper';
import {
    activateObject as activateObjectAction,
    createAnnotationsAsync,
    updateAnnotationsAsync,
    removeObjectAsync,
    rememberObject,
    rotateCurrentFrame,
} from 'actions/annotation-actions';
import ItemAttributeComponent from 'components/annotation-page/standard-workspace/objects-side-bar/object-item-attribute';

const cvat = getCore();
const { Panel } = Collapse;
const { Text } = Typography;

// Always-visible metadata fields shown above the collapsible taxonomy.
const METADATA_PRIMARY_ATTRS = ['specimen_id', 'macroclass'];

// Taxonomy detail levels (collapsed by default, shown below macroclass).
// Full hierarchy used by updated datasets. Old datasets only carry a subset
// (e.g. class/genera) — AttributeList silently skips attrs not on the label,
// so this list stays retrocompatible.
const TAXONOMY_DETAIL_ATTRS = [
    'kingdom', 'subkingdom', 'phylum_division', 'subphylum', 'superclass',
    'class', 'subclass', 'infraclass', 'order', 'suborder',
    'infraorder_superfamily', 'family', 'subfamily', 'genus', 'species',
    'genera',
];

const SPECIMEN_PREFIX_OPTIONS = ['LH', 'MCCM-LH', 'UNK', 'NO', 'ADR', 'CER-BUE', 'K-BUE'];
const SPECIMEN_PLATE_OPTIONS = ['', 'a', 'b', 'ab', 'c'];

// Taphonomy attribute names
const TAPHONOMY_ATTRS = ['specimen_intactness', 'surface_integrity', 'visual_contrast'];

// Quick flag tag label names
const QUICK_FLAG_LABELS = ['Noise', 'Multiple_Fossils', 'Different_Condition', 'Low_annotation_confidence'];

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

function parseSpecimenID(rawValue: string): { prefix: string; numberPart: string; plate: string } {
    const value = (rawValue || '').trim();
    if (!value) {
        return { prefix: SPECIMEN_PREFIX_OPTIONS[0], numberPart: '', plate: '' };
    }

    const parts = value.split('-');

    // Full format: <prefix>-<number>-<plate>
    if (parts.length >= 3) {
        const plateCandidate = parts[parts.length - 1];
        const numberCandidate = parts[parts.length - 2];
        const prefixCandidate = parts.slice(0, -2).join('-');

        if (
            SPECIMEN_PREFIX_OPTIONS.includes(prefixCandidate) &&
            SPECIMEN_PLATE_OPTIONS.includes(plateCandidate)
        ) {
            return {
                prefix: prefixCandidate,
                numberPart: numberCandidate,
                plate: plateCandidate,
            };
        }
    }

    // No-plate form: <prefix>-<number>
    if (parts.length >= 2) {
        const numberCandidate = parts[parts.length - 1];
        const prefixCandidate = parts.slice(0, -1).join('-');

        if (SPECIMEN_PREFIX_OPTIONS.includes(prefixCandidate)) {
            return {
                prefix: prefixCandidate,
                numberPart: numberCandidate,
                plate: '',
            };
        }
    }

    // Unparseable: keep whole value in number part so user can edit it
    return {
        prefix: SPECIMEN_PREFIX_OPTIONS[0],
        numberPart: value,
        plate: '',
    };
}

function composeSpecimenID(prefix: string, numberPart: string, plate: string): string {
    const safePrefix = (prefix || '').trim();
    const safeNumber = (numberPart || '').trim();
    const safePlate = (plate || '').trim();

    if (!safePrefix && !safeNumber && !safePlate) {
        return '';
    }

    if (safePlate) {
        return [safePrefix, safeNumber, safePlate].filter(Boolean).join('-');
    }

    return [safePrefix, safeNumber].filter(Boolean).join('-');
}

interface SpecimenIDAttributeComponentProps {
    attrID: number;
    attrName: string;
    value: string;
    changeAttribute(attrID: number, value: string): void;
}

function SpecimenIDAttributeComponent({
    attrID,
    attrName,
    value,
    changeAttribute,
}: SpecimenIDAttributeComponentProps): JSX.Element {
    const attrNameStyle: React.CSSProperties = { wordBreak: 'break-word', lineHeight: '1em', fontSize: 12 };
    const [editing, setEditing] = React.useState(false);
    const [prefix, setPrefix] = React.useState(SPECIMEN_PREFIX_OPTIONS[0]);
    const [numberPart, setNumberPart] = React.useState('');
    const [plate, setPlate] = React.useState('');
    const wrapperRef = React.useRef<HTMLDivElement | null>(null);

    const syncFromValue = useCallback((currentValue: string) => {
        const parsed = parseSpecimenID(currentValue);
        setPrefix(parsed.prefix);
        setNumberPart(parsed.numberPart);
        setPlate(parsed.plate);
    }, []);

    useEffect(() => {
        if (!editing) {
            syncFromValue(value);
        }
    }, [value, editing, syncFromValue]);

    const openEditor = useCallback(() => {
        syncFromValue(value);
        setEditing(true);
    }, [syncFromValue, value]);

    const persist = useCallback((nextPrefix: string, nextNumber: string, nextPlate: string) => {
        const composed = composeSpecimenID(nextPrefix, nextNumber, nextPlate);
        changeAttribute(attrID, composed);
    }, [attrID, changeAttribute]);

    useEffect(() => {
        if (!editing) return () => {};

        const onMouseDown = (event: MouseEvent): void => {
            const target = event.target as Node;
            const targetElement = event.target as Element | null;

            // Antd Select dropdowns are rendered in a portal. Clicking an option should not
            // be treated as an outside click that closes this editor.
            if (targetElement?.closest('.ant-select-dropdown')) {
                return;
            }

            if (wrapperRef.current && !wrapperRef.current.contains(target)) {
                setEditing(false);
            }
        };

        document.addEventListener('mousedown', onMouseDown);
        return () => document.removeEventListener('mousedown', onMouseDown);
    }, [editing]);

    if (!editing) {
        return (
            <>
                <Col span={8} style={attrNameStyle}>
                    <Text className='cvat-text'>{attrName}</Text>
                </Col>
                <Col span={16}>
                    <Input
                        size='small'
                        value={value}
                        placeholder='specimen_id'
                        onClick={openEditor}
                        onFocus={openEditor}
                        readOnly
                    />
                </Col>
            </>
        );
    }

    return (
        <>
            <Col span={8} style={attrNameStyle}>
                <Text className='cvat-text'>{attrName}</Text>
            </Col>
            <Col span={16}>
                <div
                    ref={wrapperRef}
                    style={{
                        width: '100%',
                        minWidth: 0,
                        display: 'grid',
                        gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 1fr) minmax(72px, 0.8fr)',
                        gap: 6,
                    }}
                >
                    <Select
                        value={prefix}
                        style={{ width: '100%', minWidth: 0 }}
                        dropdownMatchSelectWidth={false}
                        onChange={(nextPrefix: string) => {
                            setPrefix(nextPrefix);
                            persist(nextPrefix, numberPart, plate);
                        }}
                        options={SPECIMEN_PREFIX_OPTIONS.map((option) => ({ value: option, label: option }))}
                    />

                    <Input
                        size='small'
                        value={numberPart}
                        placeholder='number'
                        onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
                            const nextNumber = event.target.value;
                            setNumberPart(nextNumber);
                            persist(prefix, nextNumber, plate);
                        }}
                        style={{ width: '100%', minWidth: 0 }}
                    />

                    <Select
                        value={plate}
                        style={{ width: '100%', minWidth: 0 }}
                        dropdownMatchSelectWidth={false}
                        onChange={(nextPlate: string) => {
                            setPlate(nextPlate);
                            persist(prefix, numberPart, nextPlate);
                        }}
                        options={SPECIMEN_PLATE_OPTIONS.map((option) => ({
                            value: option,
                            label: option || '(empty)',
                        }))}
                    />
                </div>
            </Col>
        </>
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
                        {attrName === 'specimen_id' ? (
                            <SpecimenIDAttributeComponent
                                attrID={attrID}
                                attrName={attrName}
                                value={String(currentValue)}
                                changeAttribute={changeAttribute}
                            />
                        ) : (
                            <ItemAttributeComponent
                                readonly={false}
                                attrInputType={attrDef.inputType}
                                attrValues={attrDef.values}
                                attrValue={String(currentValue)}
                                attrName={attrName}
                                attrID={attrID}
                                changeAttribute={changeAttribute}
                            />
                        )}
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

    const labelAttrs: string[] = metadataTag.label?.attributes?.map((a: any) => a.name) ?? [];
    // Only render the taxonomy collapse if the label actually carries any detail level.
    const hasDetailAttrs = TAXONOMY_DETAIL_ATTRS.some((name) => labelAttrs.includes(name));

    return (
        <div>
            <AttributeList objectState={metadataTag} attrNames={METADATA_PRIMARY_ATTRS} />
            {hasDetailAttrs && (
                <Collapse bordered={false} ghost className='cvat-simplified-taxonomy-collapse'>
                    <Panel header='Taxonomy details' key='taxonomy-details'>
                        <AttributeList objectState={metadataTag} attrNames={TAXONOMY_DETAIL_ATTRS} />
                    </Panel>
                </Collapse>
            )}
        </div>
    );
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

function SimplifiedRotateControls(): JSX.Element {
    const dispatch = useDispatch();
    const labels = useSelector((state: CombinedState) => state.annotation.job.labels);
    const frameData = useSelector((state: CombinedState) => state.annotation.player.frame.data);
    const canvasInstance = useSelector(
        (state: CombinedState) => state.annotation.canvas.instance as Canvas,
    );
    const activeControl = useSelector(
        (state: CombinedState) => state.annotation.canvas.activeControl,
    );

    const controlsDisabled = !labels.length || frameData?.deleted;
    const isDrawing = activeControl === ActiveControl.DRAW_POLYGON;

    const handleRotate = useCallback((rotation: Rotation) => {
        // Avoid edge cases while actively drawing a polygon.
        if (isDrawing && canvasInstance) {
            canvasInstance.draw({ enabled: false });
        }
        dispatch(rotateCurrentFrame(rotation));
    }, [dispatch, isDrawing, canvasInstance]);

    return (
        <div className='cvat-simplified-right-panel-footer'>
            <div className='cvat-simplified-rotate-row'>
                <Button
                    onClick={() => handleRotate(Rotation.ANTICLOCKWISE90)}
                    disabled={controlsDisabled}
                    size='middle'
                >
                    ↺ Rotate Left
                </Button>
                <Button
                    onClick={() => handleRotate(Rotation.CLOCKWISE90)}
                    disabled={controlsDisabled}
                    size='middle'
                >
                    ↻ Rotate Right
                </Button>
            </div>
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
                    className='cvat-simplified-right-panel-collapse'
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

                <SimplifiedRotateControls />
            </div>
        </Layout.Sider>
    );
}

export default React.memo(SimplifiedRightPanel);
