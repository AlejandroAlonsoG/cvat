#!/usr/bin/env python3
# Copyright (C) CVAT.ai Corporation
#
# SPDX-License-Identifier: MIT

"""Label definition of the MUPA annotation project, in one place.

The labels used to live only in the CVAT project, edited by hand. This script is now the
source of truth: it builds the full spec (the Metadata ranks read from the taxonomic
standard with the server's own parser) and can create a project with it.

    python mupa_labels.py --dump-spec > labels.json           # inspect the spec
    python mupa_labels.py --create-project "MUPA-Anotacion" \\
        --org LHA --host http://192.168.23.228:8080 -u aag     # dry run
    python mupa_labels.py ... --apply                          # create it

Data model (see the annotation guide):
    Metadata  tag      uuid, specimen_id, original_path and every taxonomic rank (text)
    Fossil    polygon  specimen_intactness, surface_integrity, visual_contrast (primary
                       annotator) and visual_contrast_v2 (secondary annotator)
    Noise, Multiple_Different, Part_Counterpart, Different_Condition,
    Low_annotation_confidence   frame flags, as tags without attributes

Multiple_Fossils is gone: part and counterpart of one specimen are annotated with one
polygon each under Part_Counterpart; several different specimens are flagged with
Multiple_Different and skipped.
"""

from __future__ import annotations

import argparse
import getpass
import json
import os
import sys

from sync_taxonomy_label import Client, _load_parser

# Where the server's mounted standard lives on this host (docker-compose.override.yml)
HOST_STANDARD_PATH = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'datasets', 'standard_taxo', 'estandard_taxo.xlsx'))

CONTRAST_VALUES = ['Good', 'Medium', 'Bad', 'Unknown_Contrast']

FLAG_LABELS = [
    ('Noise', '#476876'),
    ('Multiple_Different', '#4183d6'),
    ('Part_Counterpart', '#2fa36b'),
    ('Different_Condition', '#b31d67'),
    ('Low_annotation_confidence', '#c940b8'),
]


def _text(name: str, default: str = '') -> dict:
    # CVAT stores a text attribute's default as its only "value"
    return {
        'name': name, 'mutable': False, 'input_type': 'text',
        'default_value': default, 'values': [default] if default else [],
    }


def _select(name: str, values: list[str], default: str) -> dict:
    assert default in values, (name, default)
    return {'name': name, 'mutable': False, 'input_type': 'select', 'default_value': default, 'values': values}


def build_labels(rank_attrs: list[str]) -> list[dict]:
    metadata_attrs = [_text('uuid'), _text('specimen_id', 'UNK-00000000'), _text('original_path')]
    # Ranks are text, not select: CVAT rejects a select value missing from the label's own
    # list, and the standard sheet keeps gaining values (see sync_taxonomy_label.py).
    metadata_attrs += [_text(rank) for rank in rank_attrs]

    fossil_attrs = [
        _select('specimen_intactness', ['Fully_Visible', 'Partially_Visible', 'Unknown_Completeness'],
                'Unknown_Completeness'),
        _select('surface_integrity', ['Intact', 'Chipped', 'Fissured', 'Separated', 'Unknown_Physical_Integrity'],
                'Unknown_Physical_Integrity'),
        _select('visual_contrast', CONTRAST_VALUES, 'Unknown_Contrast'),
        _select('visual_contrast_v2', CONTRAST_VALUES, 'Unknown_Contrast'),
    ]

    labels = [
        {'name': 'Metadata', 'type': 'tag', 'color': '#bdb95f', 'attributes': metadata_attrs},
        {'name': 'Fossil', 'type': 'polygon', 'color': '#eeac4e', 'attributes': fossil_attrs},
    ]
    labels += [{'name': name, 'type': 'tag', 'color': color, 'attributes': []} for name, color in FLAG_LABELS]
    return labels


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--standard', default=None, help='Path to the standard .xlsx.')
    parser.add_argument('--sheet', default=None, help='Worksheet name (default: Limpia).')
    parser.add_argument('--dump-spec', action='store_true', help='Print the label spec as JSON and exit.')
    parser.add_argument('--create-project', metavar='NAME', help='Create a project with these labels.')
    parser.add_argument('--org', default='LHA', help='Organization slug for the new project.')
    parser.add_argument('--host', default='http://localhost:8080', help='CVAT base URL.')
    parser.add_argument('-u', '--username')
    parser.add_argument('-p', '--password', help='Prompted for when omitted.')
    parser.add_argument('--token', help='Use an existing API token instead of Basic auth.')
    parser.add_argument('--apply', action='store_true', help='Create the project (otherwise dry run).')
    args = parser.parse_args()

    taxonomy = _load_parser()
    standard_path = args.standard or (
        taxonomy.DEFAULT_STANDARD_PATH if os.path.exists(taxonomy.DEFAULT_STANDARD_PATH) else HOST_STANDARD_PATH)
    sheet = args.sheet or taxonomy.DEFAULT_SHEET_NAME
    standard = taxonomy.read_standard(standard_path, sheet)
    rank_attrs = [level['attr'] for level in standard['levels']]
    labels = build_labels(rank_attrs)

    if args.dump_spec or not args.create_project:
        print(json.dumps(labels, indent=2, ensure_ascii=False))
        return 0

    print(f'Standard: {standard_path} [{sheet}] -> {len(rank_attrs)} ranks', file=sys.stderr)
    print(f'Project {args.create_project!r} in org {args.org!r} with labels:')
    for label in labels:
        print(f"  {label['name']:28s} {label['type']:8s} {len(label['attributes'])} attributes")

    if not args.apply:
        print('\nDry run. Re-run with --apply to create the project.')
        return 0

    client = Client(args.host, args.token)
    if not client.token:
        if not args.username:
            parser.error('--username is required unless --token is given')
        client.use_basic_auth(args.username, args.password or getpass.getpass(f'Password for {args.username}: '))

    existing = client.request('GET', f'/api/projects?org={args.org}&name={args.create_project}')
    if any(p['name'] == args.create_project for p in existing.get('results', [])):
        raise SystemExit(f'A project named {args.create_project!r} already exists in {args.org!r}.')

    project = client.request('POST', f'/api/projects?org={args.org}',
                             {'name': args.create_project, 'labels': labels})
    print(f"\nCreated project {project['id']} ({project['name']}).")
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
