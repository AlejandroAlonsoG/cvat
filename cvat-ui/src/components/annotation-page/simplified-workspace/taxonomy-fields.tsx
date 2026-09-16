// Copyright (C) CVAT.ai Corporation
//
// SPDX-License-Identifier: MIT

import React, { useCallback, useMemo } from 'react';
import Select from 'antd/lib/select';
import Tooltip from 'antd/lib/tooltip';
import Typography from 'antd/lib/typography';
import Col from 'antd/lib/col';
import { Row } from 'antd/lib/grid';

import {
    FieldIssue, Selection, TaxonomyStandard,
    fold, optionsForLevel,
} from './taxonomy-standard';

const { Text } = Typography;

const attrNameStyle: React.CSSProperties = { wordBreak: 'break-word', lineHeight: '1em', fontSize: 12 };

function issueMessage(issue: FieldIssue, title: string): string | null {
    if (issue.status === 'off-standard') {
        return `"${title}" holds a value that does not appear anywhere in the standard. ` +
            'Pick one from the list, or add the term to the standard sheet.';
    }

    if (issue.status === 'conflict') {
        const parent = issue.conflictsWith;
        return parent ?
            `This value exists in the standard, but not under ${parent.title} = "${parent.value}". ` +
            'No branch of the standard combines them.' :
            'This value contradicts the ranks above it — no branch of the standard combines them.';
    }

    return null;
}

interface TaxonomyLevelFieldProps {
    standard: TaxonomyStandard;
    selection: Selection;
    index: number;
    issue: FieldIssue;
    disabled: boolean;
    onChange(index: number, value: string): void;
}

/**
 * One rank. The options are whatever the rest of the selection still allows, so
 * only combinations present in the standard can be produced. `showSearch`
 * filters the list as you type but, without `tags` mode, arbitrary text can
 * never be committed.
 */
export function TaxonomyLevelField(props: TaxonomyLevelFieldProps): JSX.Element {
    const {
        standard, selection, index, issue, disabled, onChange,
    } = props;

    const level = standard.levels[index];
    const value = selection[index];
    const { values, notApplicable } = useMemo(
        () => optionsForLevel(standard, selection, index),
        [standard, selection, index],
    );

    const options = useMemo(() => {
        const list = values.map((option) => ({ value: option, label: option }));

        // A stored value that the current branch no longer allows still has to be
        // visible — dropping it silently would hide exactly the data we flag.
        if (value && !values.some((option) => fold(option) === fold(value))) {
            list.unshift({ value, label: value });
        }

        return list;
    }, [values, value]);

    const handleChange = useCallback((next: string | undefined) => {
        onChange(index, next ?? '');
    }, [index, onChange]);

    const invalid = issue.status === 'off-standard' || issue.status === 'conflict';
    const message = issueMessage(issue, level.title);

    const select = (
        <Select
            size='small'
            className={`cvat-taxonomy-field${invalid ? ' cvat-taxonomy-field-invalid' : ''}`}
            style={{ width: '100%' }}
            value={value || undefined}
            options={options}
            onChange={handleChange}
            disabled={disabled || (notApplicable && !value)}
            status={invalid ? 'error' : undefined}
            placeholder={notApplicable ? '— not in this branch' : level.title.toLowerCase()}
            showSearch
            allowClear
            dropdownMatchSelectWidth={false}
            optionFilterProp='label'
            filterOption={(input: string, option): boolean => (
                fold(option?.label).includes(fold(input))
            )}
            notFoundContent='No match in the standard'
        />
    );

    return (
        <Row className='cvat-simplified-attribute-row'>
            <Col span={8} style={attrNameStyle}>
                <Text className='cvat-text'>{level.title}</Text>
            </Col>
            <Col span={16}>
                {message ? <Tooltip title={message}>{select}</Tooltip> : select}
            </Col>
        </Row>
    );
}

interface TaxonomyLevelListProps {
    standard: TaxonomyStandard;
    selection: Selection;
    issues: FieldIssue[];
    indices: number[];
    disabled?: boolean;
    onChange(index: number, value: string): void;
}

export function TaxonomyLevelList(props: TaxonomyLevelListProps): JSX.Element {
    const {
        standard, selection, issues, indices, disabled, onChange,
    } = props;

    return (
        <div className='cvat-simplified-attribute-list'>
            {indices.map((index) => (
                <TaxonomyLevelField
                    key={standard.levels[index].attr}
                    standard={standard}
                    selection={selection}
                    index={index}
                    issue={issues[index]}
                    disabled={!!disabled}
                    onChange={onChange}
                />
            ))}
        </div>
    );
}

/** Header badge, so a red field is noticeable while the collapse is shut. */
export function TaxonomyProblemsBadge({ count }: { count: number }): JSX.Element | null {
    if (!count) return null;

    return (
        <span className='cvat-taxonomy-problems-badge'>
            {`${count} off-standard`}
        </span>
    );
}
