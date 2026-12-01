// Copyright (C) CVAT.ai Corporation
//
// SPDX-License-Identifier: MIT

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import message from 'antd/lib/message';
import { DeleteOutlined, EyeInvisibleOutlined, EyeOutlined } from '@ant-design/icons';

import { ActiveControl, CombinedState, Rotation } from 'reducers';
import { ObjectType, ShapeType, getCore } from 'cvat-core-wrapper';
import { Canvas } from 'cvat-canvas-wrapper';
import {
    activateObject as activateObjectAction,
    changeFrameAsync,
    createAnnotationsAsync,
    saveAnnotationsAsync,
    updateAnnotationsAsync,
    removeObjectAsync,
    rememberObject,
    rotateCurrentFrame,
} from 'actions/annotation-actions';
import ItemAttributeComponent from 'components/annotation-page/standard-workspace/objects-side-bar/object-item-attribute';
import isAbleToChangeFrame from 'utils/is-able-to-change-frame';

import {
    FieldIssue, Selection, TaxonomyStandard,
    countProblems, fetchTaxonomyStandard,
    applySelection, selectionFromValues, validateSelection,
    NOT_APPLICABLE_VALUE, unknownValue,
} from './taxonomy-standard';
import { TaxonomyLevelList, TaxonomyProblemsBadge } from './taxonomy-fields';
import {
    SECONDARY_CONTRAST_ATTR, SECONDARY_CONTRAST_KEYS, SECONDARY_FLAG_KEYS,
    SECONDARY_SAVE_EVERY, SECONDARY_TOGGLE_POLYGONS_KEY,
} from './secondary-mode';

const cvat = getCore();
const { Panel } = Collapse;
const { Text } = Typography;

// Always-visible metadata fields shown above the collapsible taxonomy.
const METADATA_PRIMARY_ATTRS = ['specimen_id', 'macroclass'];

// Bookkeeping attributes that are never annotated by hand.
const METADATA_HIDDEN_ATTRS = ['uuid', 'original_path', 'source'];

// The taxonomy panel switches to standard-driven dropdowns only when the label
// actually carries the hierarchy. Legacy labels hold only a couple of ranks
// (e.g. macroclass/class) and keep rendering as plain fields; a label synced
// with the standard carries all of them. Expressed as a share of whatever the sheet
// defines, so adding a rank column does not change the rule.
const STANDARD_MODE_MIN_RANK_RATIO = 0.5;

const SPECIMEN_PREFIX_OPTIONS = ['LH', 'MCCM-LH', 'UNK', 'NO', 'ADR', 'CER-BUE', 'K-BUE'];
const SPECIMEN_PLATE_OPTIONS = ['', 'a', 'b', 'ab', 'c'];

// Taphonomy attribute names. visual_contrast_v2 belongs to the secondary annotator and is
// deliberately absent: neither annotator sees the other's contrast.
const TAPHONOMY_ATTRS = ['specimen_intactness', 'surface_integrity', 'visual_contrast'];

// Quick flag tag label names
const QUICK_FLAG_LABELS = [
    'Noise', 'Multiple_Different', 'Part_Counterpart', 'Different_Condition', 'Low_annotation_confidence',
];

// Part and counterpart are annotated with one polygon each.
const PART_COUNTERPART_LABEL = 'Part_Counterpart';

const SECONDARY_FLAG_KEY_BY_LABEL: Record<string, string> = Object.fromEntries(
    Object.entries(SECONDARY_FLAG_KEYS).map(([key, labelName]) => [labelName, key.toUpperCase()]),
);

/**
 * True when a key press is meant for a form field rather than a shortcut.
 */
function isTypingTarget(target: EventTarget | null): boolean {
    const element = target as HTMLElement | null;
    if (!element) return false;
    return ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName) ||
        element.isContentEditable ||
        !!element.closest?.('.ant-select');
}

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

/**
 * Writers for a tag's attributes.
 *
 * Uses a ref that always points to the latest version of objectState from Redux.
 * This fixes the stale-closure bug: when the user rapidly changes field A then field B,
 * the callback for field B will read the post-A objectState from Redux instead of the
 * stale captured reference.
 */
function useAttributeWriter(objectState: any): {
    changeAttribute(attrID: number, value: string): void;
    changeAttributes(values: Record<number, string>): void;
} {
    const dispatch = useDispatch();
    const states = useSelector((state: CombinedState) => state.annotation.annotations.states);

    const stateRef = useRef(objectState);
    useEffect(() => {
        const fresh = states.find((s: any) => s.clientID === objectState.clientID);
        if (fresh) {
            stateRef.current = fresh;
        }
    }, [states, objectState.clientID]);

    // ObjectState merges the assigned attributes into the existing ones, so a
    // single call can carry a whole auto-filled branch — one server update and
    // one undo step instead of a cascade of them.
    const changeAttributes = useCallback((values: Record<number, string>) => {
        if (!Object.keys(values).length) return;
        const current = stateRef.current;
        current.attributes = values;
        dispatch(updateAnnotationsAsync([current]));
    }, [dispatch]);

    const changeAttribute = useCallback((attrID: number, value: string) => {
        changeAttributes({ [attrID]: value });
    }, [changeAttributes]);

    return { changeAttribute, changeAttributes };
}

function AttributeList({ objectState, attrNames }: AttributeListProps): JSX.Element {
    const label = objectState.label;
    const { changeAttribute } = useAttributeWriter(objectState);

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

// ===================== TAXONOMIC STANDARD =====================

/**
 * Load the standard once per page load. `undefined` while in flight, `null`
 * when unavailable — in which case every label falls back to legacy fields.
 */
function useTaxonomyStandard(): TaxonomyStandard | null | undefined {
    const [standard, setStandard] = useState<TaxonomyStandard | null | undefined>(undefined);

    useEffect(() => {
        let active = true;
        fetchTaxonomyStandard().then((result) => {
            if (active) setStandard(result);
        });
        return () => { active = false; };
    }, []);

    return standard;
}

interface StandardTaxonomyProps {
    metadataTag: any;
    standard: TaxonomyStandard;
    // Ranks the label carries, as indices into standard.levels.
    rankIndices: number[];
    // Attributes on the label that are neither ranks nor primary/hidden fields.
    extraAttrNames: string[];
}

/**
 * Taxonomy driven by the standard: every rank is a searchable dropdown whose
 * options are only the values still reachable given the rest of the selection,
 * so nothing outside the sheet can be entered.
 */
function StandardTaxonomySection(props: StandardTaxonomyProps): JSX.Element {
    const {
        metadataTag, standard, rankIndices, extraAttrNames,
    } = props;

    const { changeAttributes } = useAttributeWriter(metadataTag);

    const attrIDByName = useMemo(() => {
        const map = new Map<string, number>();
        (metadataTag.label?.attributes ?? []).forEach((attr: any) => map.set(attr.name, attr.id));
        return map;
    }, [metadataTag.label]);

    // Rebuilt from the store on every change, so the fields always show what is
    // actually persisted rather than a divergent local copy.
    const selection: Selection = useMemo(() => {
        const valueByAttr: Record<string, string> = {};
        standard.levels.forEach((level) => {
            const attrID = attrIDByName.get(level.attr);
            if (attrID !== undefined) {
                valueByAttr[level.attr] = String(metadataTag.attributes[attrID] ?? '');
            }
        });
        return selectionFromValues(standard, valueByAttr);
    }, [standard, attrIDByName, metadataTag.attributes]);

    const issues: FieldIssue[] = useMemo(
        () => validateSelection(standard, selection),
        [standard, selection],
    );

    const handleChange = useCallback((index: number, value: string) => {
        const next = applySelection(standard, selection, index, value);
        const nextIssues = validateSelection(standard, next);

        // One update carrying every rank the change touched. An empty rank is stored the
        // way the dataset writes it: Not_Applicable where the standard leaves it empty for
        // this branch, Unknown_<Level> where it is simply not known.
        const updates: Record<number, string> = {};
        standard.levels.forEach((level, position) => {
            const attrID = attrIDByName.get(level.attr);
            if (attrID === undefined || next[position] === selection[position]) return;
            if (next[position]) {
                updates[attrID] = next[position];
            } else {
                updates[attrID] = nextIssues[position].status === 'not-applicable' ?
                    NOT_APPLICABLE_VALUE : unknownValue(level.attr);
            }
        });

        changeAttributes(updates);
    }, [standard, selection, attrIDByName, changeAttributes]);

    const macroclassIndex = standard.indexByAttr.get('macroclass');
    const primaryIndices = rankIndices.filter((index) => index === macroclassIndex);
    const detailIndices = rankIndices.filter((index) => index !== macroclassIndex);
    const problems = countProblems(issues);

    return (
        <div>
            <AttributeList objectState={metadataTag} attrNames={['specimen_id']} />
            <TaxonomyLevelList
                standard={standard}
                selection={selection}
                issues={issues}
                indices={primaryIndices}
                onChange={handleChange}
            />

            <Collapse bordered={false} ghost className='cvat-simplified-taxonomy-collapse'>
                <Panel
                    key='taxonomy-details'
                    header={(
                        <span className='cvat-simplified-taxonomy-header'>
                            Taxonomy details
                            <TaxonomyProblemsBadge count={problems} />
                        </span>
                    )}
                >
                    <TaxonomyLevelList
                        standard={standard}
                        selection={selection}
                        issues={issues}
                        indices={detailIndices}
                        onChange={handleChange}
                    />
                    {!!extraAttrNames.length && (
                        <>
                            <Divider style={{ margin: '6px 0' }} plain>
                                <Text type='secondary' style={{ fontSize: 11 }}>Not in the standard</Text>
                            </Divider>
                            <AttributeList objectState={metadataTag} attrNames={extraAttrNames} />
                        </>
                    )}
                </Panel>
            </Collapse>
        </div>
    );
}

// ===================== METADATA SECTION =====================
function MetadataSection({ states }: { states: any[] }): JSX.Element {
    const metadataTag = findTag(states, 'Metadata');
    const standard = useTaxonomyStandard();

    if (!metadataTag) {
        return (
            <div style={{ padding: 8 }}>
                <Empty description='No Metadata tag on this frame' image={Empty.PRESENTED_IMAGE_SIMPLE} />
            </div>
        );
    }

    const labelAttrs: string[] = metadataTag.label?.attributes?.map((a: any) => a.name) ?? [];

    // Ranks this label carries, keeping the standard's hierarchy order.
    const rankIndices = standard ?
        standard.levels
            .map((level, index) => (labelAttrs.includes(level.attr) ? index : -1))
            .filter((index) => index >= 0) :
        [];

    const standardMode = !!standard &&
        rankIndices.length >= Math.ceil(standard.levels.length * STANDARD_MODE_MIN_RANK_RATIO);

    if (standard === undefined) {
        // Still fetching. Show the primary fields rather than briefly rendering
        // a hierarchy-sized label as raw text boxes and then swapping them out.
        return (
            <div>
                <AttributeList objectState={metadataTag} attrNames={METADATA_PRIMARY_ATTRS} />
                <div className='cvat-simplified-taxonomy-loading'>
                    <Text type='secondary'>Loading taxonomic standard…</Text>
                </div>
            </div>
        );
    }

    if (standardMode && standard) {
        const rankAttrs = new Set(rankIndices.map((index) => standard.levels[index].attr));
        const extraAttrNames = labelAttrs.filter((name) => (
            !rankAttrs.has(name) &&
            !METADATA_PRIMARY_ATTRS.includes(name) &&
            !METADATA_HIDDEN_ATTRS.includes(name)
        ));

        return (
            <StandardTaxonomySection
                metadataTag={metadataTag}
                standard={standard}
                rankIndices={rankIndices}
                extraAttrNames={extraAttrNames}
            />
        );
    }

    // Legacy labels (and any case where the standard is unavailable): plain
    // fields, exactly as before. Derived from the label rather than a fixed
    // list, so nothing the label carries is hidden.
    const detailAttrs = labelAttrs.filter((name) => (
        !METADATA_PRIMARY_ATTRS.includes(name) && !METADATA_HIDDEN_ATTRS.includes(name)
    ));

    return (
        <div>
            <AttributeList objectState={metadataTag} attrNames={METADATA_PRIMARY_ATTRS} />
            {!!detailAttrs.length && (
                <Collapse bordered={false} ghost className='cvat-simplified-taxonomy-collapse'>
                    <Panel header='Taxonomy details' key='taxonomy-details'>
                        <AttributeList objectState={metadataTag} attrNames={detailAttrs} />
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
function useFlagToggle(states: any[], labels: any[], frameNumber: number):
(labelName: string, checked: boolean) => void {
    const dispatch = useDispatch();

    return useCallback((labelName: string, checked: boolean) => {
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
}

interface QuickFlagsSectionProps {
    states: any[];
    labels: any[];
    frameNumber: number;
    secondary: boolean;
}

function QuickFlagsSection({
    states, labels, frameNumber, secondary,
}: QuickFlagsSectionProps): JSX.Element {
    const handleToggle = useFlagToggle(states, labels, frameNumber);
    const polygonCount = findAllFossilPolygons(states).length;

    return (
        <div className='cvat-simplified-quick-flags'>
            {QUICK_FLAG_LABELS.map((labelName) => {
                const exists = !!findTag(states, labelName);
                const labelDef = labels.find((l: any) => l.name === labelName);
                const shortcut = secondary ? SECONDARY_FLAG_KEY_BY_LABEL[labelName] : undefined;
                const editable = !!labelDef && (!secondary || !!shortcut);

                return (
                    <div key={labelName}>
                        <div className='cvat-simplified-quick-flag-row'>
                            <Text strong type={editable ? undefined : 'secondary'}>
                                {labelName.replace(/_/g, ' ')}
                                {shortcut && <span className='cvat-simplified-key-hint'>{shortcut}</span>}
                            </Text>
                            <Switch
                                checked={exists}
                                disabled={!editable}
                                onChange={(checked: boolean) => handleToggle(labelName, checked)}
                            />
                        </div>
                        {!secondary && exists && labelName === PART_COUNTERPART_LABEL && polygonCount < 2 && (
                            <Text type='warning' className='cvat-simplified-flag-warning'>
                                Draw one polygon per piece (part and counterpart)
                            </Text>
                        )}
                    </div>
                );
            })}
        </div>
    );
}

// ===================== SECONDARY ANNOTATOR =====================
function MetadataReadOnly({ states }: { states: any[] }): JSX.Element {
    const metadataTag = findTag(states, 'Metadata');
    if (!metadataTag) {
        return <Empty description='No Metadata tag on this frame' image={Empty.PRESENTED_IMAGE_SIMPLE} />;
    }

    return (
        <div className='cvat-simplified-attribute-list'>
            {METADATA_PRIMARY_ATTRS.map((attrName) => {
                const attrDef = metadataTag.label?.attributes?.find((a: any) => a.name === attrName);
                if (!attrDef) return null;
                return (
                    <Row key={attrName} className='cvat-simplified-attribute-row'>
                        <Col span={8}><Text className='cvat-text'>{attrName}</Text></Col>
                        <Col span={16}><Text strong>{String(metadataTag.attributes[attrDef.id] ?? '')}</Text></Col>
                    </Row>
                );
            })}
        </div>
    );
}

interface SecondaryReviewSectionProps {
    states: any[];
    labels: any[];
    frameNumber: number;
    showPolygons: boolean;
    onTogglePolygons(): void;
}

/**
 * The secondary annotator's whole job on a frame: one contrast judgement, made with the
 * keyboard (1/2/3 rate and move on), with the primary's polygons hidden unless asked for.
 */
function SecondaryReviewSection(props: SecondaryReviewSectionProps): JSX.Element {
    const {
        states, labels, frameNumber, showPolygons, onTogglePolygons,
    } = props;
    const dispatch = useDispatch();
    const jobInstance = useSelector((state: CombinedState) => state.annotation.job.instance);
    const fossils = findAllFossilPolygons(states);
    const toggleFlag = useFlagToggle(states, labels, frameNumber);
    const ratedSinceSave = useRef(0);

    const contrastAttr = fossils[0]?.label?.attributes?.find((a: any) => a.name === SECONDARY_CONTRAST_ATTR);
    const values = contrastAttr ? fossils.map((f: any) => String(f.attributes[contrastAttr.id] ?? '')) : [];
    const current = values.length && values.every((v) => v === values[0]) ? values[0] : null;

    const goToNextFrame = useCallback(async (): Promise<void> => {
        if (!jobInstance) return;
        const from = Math.min(jobInstance.stopFrame, frameNumber + 1);
        const next = await jobInstance.frames.search({ notDeleted: true }, from, jobInstance.stopFrame);
        if (next === null || next === frameNumber) {
            dispatch(saveAnnotationsAsync());
            ratedSinceSave.current = 0;
            message.info('Last frame of the job: annotations saved');
            return;
        }
        if (isAbleToChangeFrame(next)) {
            dispatch(changeFrameAsync(next));
        }
    }, [jobInstance, frameNumber, dispatch]);

    const rate = useCallback(async (value: string): Promise<void> => {
        if (!fossils.length || !contrastAttr) {
            message.warning('No Fossil polygon on this frame: nothing to rate (F skips it)');
            return;
        }
        fossils.forEach((fossil: any) => {
            fossil.attributes = { [contrastAttr.id]: value };
        });
        await dispatch(updateAnnotationsAsync(fossils));

        ratedSinceSave.current += 1;
        if (ratedSinceSave.current >= SECONDARY_SAVE_EVERY) {
            ratedSinceSave.current = 0;
            dispatch(saveAnnotationsAsync());
        }
        await goToNextFrame();
    }, [fossils, contrastAttr, dispatch, goToNextFrame]);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
            if (isTypingTarget(event.target)) return;
            const key = event.key.toLowerCase();
            if (key in SECONDARY_CONTRAST_KEYS) {
                event.preventDefault();
                rate(SECONDARY_CONTRAST_KEYS[key]);
            } else if (key === SECONDARY_TOGGLE_POLYGONS_KEY) {
                event.preventDefault();
                onTogglePolygons();
            } else if (key in SECONDARY_FLAG_KEYS) {
                event.preventDefault();
                const labelName = SECONDARY_FLAG_KEYS[key];
                toggleFlag(labelName, !findTag(states, labelName));
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [rate, onTogglePolygons, toggleFlag, states]);

    return (
        <div className='cvat-simplified-secondary-review'>
            <Button
                block
                icon={showPolygons ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                onClick={onTogglePolygons}
                disabled={!fossils.length}
            >
                {showPolygons ? 'Hide polygons' : 'Show polygons'}
                <span className='cvat-simplified-key-hint'>H</span>
            </Button>

            <Text strong className='cvat-simplified-secondary-title'>Contrast (secondary)</Text>
            {fossils.length === 0 ? (
                <Empty
                    description='No Fossil polygons on this frame (F: next)'
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                />
            ) : (
                <>
                    <div className='cvat-simplified-secondary-buttons'>
                        {Object.entries(SECONDARY_CONTRAST_KEYS).map(([key, value]) => (
                            <Button
                                key={value}
                                type={current === value ? 'primary' : 'default'}
                                onClick={() => rate(value)}
                            >
                                {value}
                                <span className='cvat-simplified-key-hint'>{key}</span>
                            </Button>
                        ))}
                    </div>
                    {fossils.length > 1 && (
                        <>
                            <Text type='secondary' style={{ fontSize: 11 }}>
                                1/2/3 rate every polygon; adjust one here if they differ
                            </Text>
                            {fossils.map((fossil: any, index: number) => (
                                <div key={fossil.clientID} className='cvat-simplified-fossil-item'>
                                    <Text strong>{`Fossil #${index + 1}`}</Text>
                                    <AttributeList objectState={fossil} attrNames={[SECONDARY_CONTRAST_ATTR]} />
                                </div>
                            ))}
                        </>
                    )}
                </>
            )}
            <Text type='secondary' className='cvat-simplified-secondary-help'>
                1 Good · 2 Medium · 3 Bad (and next) · H polygons · N noise · L low confidence · F/D next/previous
            </Text>
        </div>
    );
}

// ===================== MAIN RIGHT PANEL =====================
interface SimplifiedRightPanelProps {
    secondary: boolean;
    showPolygons: boolean;
    onTogglePolygons(): void;
}

function SimplifiedRightPanel(props: SimplifiedRightPanelProps): JSX.Element {
    const { secondary, showPolygons, onTogglePolygons } = props;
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
                        {secondary ? <MetadataReadOnly states={states} /> : <MetadataSection states={states} />}
                    </Panel>

                    <Divider style={{ margin: '4px 0' }} />

                    <Panel
                        header={secondary ? 'Secondary review' : 'Fossils'}
                        key='fossils'
                        className='cvat-simplified-section'
                    >
                        {secondary ? (
                            <SecondaryReviewSection
                                states={states}
                                labels={labels}
                                frameNumber={frameNumber}
                                showPolygons={showPolygons}
                                onTogglePolygons={onTogglePolygons}
                            />
                        ) : <FossilsSection />}
                    </Panel>

                    <Divider style={{ margin: '4px 0' }} />

                    <Panel header='Quick Flags' key='quickflags' className='cvat-simplified-section'>
                        <QuickFlagsSection
                            states={states}
                            labels={labels}
                            frameNumber={frameNumber}
                            secondary={secondary}
                        />
                    </Panel>
                </Collapse>

                <SimplifiedRotateControls />
            </div>
        </Layout.Sider>
    );
}

export default React.memo(SimplifiedRightPanel);
