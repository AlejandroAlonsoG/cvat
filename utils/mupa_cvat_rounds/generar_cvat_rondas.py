"""
Generates the CVAT annotation rounds (R1-R8) of the MUPA plan agreed on 2026-12-01.

    python generar_cvat_rondas.py --dataset-dir /mnt/rhome/aag/datasets/MUPA --dry-run
    python generar_cvat_rondas.py --dataset-dir /mnt/rhome/aag/datasets/MUPA

Rounds (each one closes a problem that can be trained while the next is annotated):
    R1  Balanced 4-way macroclass: Botany, Pisces, Arthropoda, Insects.
        50 test, 50 val and 150 train specimens per macroclass, one photo each.
    R2  Same problem, larger: up to 100 test/val specimens and 400 train photos per macroclass.
    R3  The rest of Botany.
    R4  The rest of Tetrapoda (specimen ids are read from the labels while annotating).
    R5  The rest of the well-documented core images (specimen id and family or deeper;
        order or deeper for Insects), natural distribution.
    R6  The rest of the core macroclasses (shallow taxonomy or no specimen id).
    R7  Minor macroclasses: Ichnofossils, Mollusca, Vermes.
    R8  Images with no macroclass, grouped by predicted macroclass when --r8-predictions is given.

Inside every round there is one group per macroclass, so one task holds a single macroclass.
Inside a task the images go test -> val -> train, then by folder, specimen and pHash.
No specimen (or duplicate group from split_groups.csv) gets more than --cap photos in total;
Spinolestes, a single specimen with ~900 photos of its preparation, gets --spinolestes-sample.

The selection is deterministic for a given registry, split and --seed. Generate once and keep
the output: re-running on a changed registry picks different images.

Outputs, in --output-dir:
    cvat_xmls/<task>.xml        CVAT for images 1.1 annotations, a Metadata tag per image
    cvat_staging/<task>/        hard links to the images, prefixed with their position
    manifest_rondas.csv         one row per image: round, group, task, position, split, unit
"""

import argparse
import importlib.util
import os
import re
import shutil
import sys
import warnings
import xml.etree.ElementTree as ET
from xml.dom import minidom

import numpy as np
import pandas as pd
from PIL import Image

Image.MAX_IMAGE_PIXELS = None
warnings.simplefilter('ignore', Image.DecompressionBombWarning)


# ---------------------------------------------------------------------------
# Plan constants
# ---------------------------------------------------------------------------

# Registry macroclass -> group name used in task names. Order = annotation order inside a round.
CORE = {
    'Botany': 'Botany',
    'Pisces': 'Pisces',
    'Arthropoda (Non-Insecta)': 'Arthropoda',
    'Insects': 'Insects',
}
TETRAPODA = {'Tetrapoda': 'Tetrapoda'}
MINOR = {'Icnofossil': 'Ichnofossils', 'Mollusca': 'Mollusca', 'Vermes': 'Vermes'}
UNKNOWN_MACROCLASS = 'Unknown_Macroclass'
NO_MACROCLASS_GROUP = 'Sin_Macroclase'

R1_UNITS = {'test': 50, 'val': 50, 'train': 150}
R2_UNITS_TOTAL = {'test': 100, 'val': 100}   # after R1, per macroclass
R2_TRAIN_TOTAL = 400                          # train photos per macroclass after R1 + R2
SPLIT_ORDER = {'test': 0, 'val': 1, 'train': 2}

# Insects families are sparse in the registry, so order is its well-documented threshold
WELL_DOCUMENTED_MIN_RANK = {'Insects': 'order'}

SPINOLESTES_GENUS = 'spinolestes'

TAXONOMY_LEVELS_FALLBACK = [
    'macroclass', 'kingdom', 'subkingdom', 'phylum_division', 'subphylum',
    'superclass', 'class', 'subclass', 'infraclass', 'order', 'suborder',
    'infraorder_superfamily', 'family', 'subfamily', 'genus', 'species',
]
DEFAULT_STANDARD_PATH = '/mnt/rhome/aag/datasets/standard_taxo/estandard_taxo.xlsx'
DEFAULT_STANDARD_SHEET = 'Limpia'
# This repository (the script lives in utils/mupa_cvat_rounds/)
DEFAULT_CVAT_DIR = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
# The generated rounds are ~34 GB of hard links: kept out of this repository
DEFAULT_ROUNDS_DIR = '/home/aag/Desktop/rhome/aag/phdAlex_classification_framework/tmp_cvat_load/rondas_v05'

CVAT_ATTR_MAX_LEN = 4096
MISSING_HASH = 'f' * 16
PLACEHOLDER_RE = re.compile(r'^(unknown|sin|not_applicable|nan|none)([\s_-].*)?$', re.IGNORECASE)
PLACEHOLDER_ID_RE = re.compile(r'0{8}$')


def _build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description='Genera las rondas R1-R8 de anotación MUPA para CVAT.')
    p.add_argument('--dataset-dir', required=True,
                   help='Raíz del dataset MUPA (contiene artifacts/ y split_groups.csv).')
    p.add_argument('--output-dir', default=None,
                   help=f'Directorio de salida (por defecto: {DEFAULT_ROUNDS_DIR}).')
    p.add_argument('--registry', default=None, help='Por defecto: <dataset>/artifacts/registry.parquet')
    p.add_argument('--splits', default=None, help='Por defecto: <dataset>/artifacts/splits.parquet')
    p.add_argument('--split-groups', default=None,
                   help='Por defecto: <dataset>/split_groups.csv (grupos de duplicados; un grupo = una unidad).')
    p.add_argument('--hashes', default=None, help='Por defecto: <dataset>/registries/hashes.xlsx')
    p.add_argument('--standard', default=DEFAULT_STANDARD_PATH,
                   help='Estándar taxonómico del que se leen los rangos que se escriben en CVAT.')
    p.add_argument('--cvat-dir', default=DEFAULT_CVAT_DIR,
                   help='Repositorio de CVAT (para leer el estándar con el mismo parser que el servidor).')
    p.add_argument('--rounds', default='R1,R2,R3,R4,R5,R6,R7,R8',
                   help='Rondas a escribir. La selección siempre se calcula entera, así que '
                        'escribir solo algunas no cambia lo que cae en cada una.')
    p.add_argument('--task-size', type=int, default=500,
                   help='Máximo de imágenes por tarea CVAT; un grupo mayor se parte en _01, _02...')
    p.add_argument('--cap', type=int, default=10, help='Máximo de fotos por espécimen o grupo de duplicados.')
    p.add_argument('--spinolestes-sample', type=int, default=40,
                   help='Fotos que se anotan del grupo de Spinolestes.')
    p.add_argument('--r8-predictions', default=None,
                   help='CSV opcional (uuid, macroclass) con la macroclase predicha para agrupar R8.')
    p.add_argument('--seed', type=int, default=0)
    p.add_argument('--dry-run', action='store_true', help='Solo muestra el reparto; no escribe nada.')
    return p


# ---------------------------------------------------------------------------
# Loading
# ---------------------------------------------------------------------------

def _is_known(series: pd.Series) -> pd.Series:
    s = series.astype(str).str.strip()
    return series.notna() & (s != '') & ~s.str.match(PLACEHOLDER_RE)


def _load_dataset(args) -> pd.DataFrame:
    root = args.dataset_dir
    registry_path = args.registry or os.path.join(root, 'artifacts', 'registry.parquet')
    splits_path = args.splits or os.path.join(root, 'artifacts', 'splits.parquet')
    groups_path = args.split_groups or os.path.join(root, 'split_groups.csv')

    reg = pd.read_parquet(registry_path)
    splits = pd.read_parquet(splits_path)[['uuid', 'split']]
    df = reg.merge(splits, on='uuid', how='left', validate='one_to_one')
    if df['split'].isna().any():
        raise SystemExit(f"{int(df['split'].isna().sum())} imágenes del registry no tienen split en {splits_path}.")

    if os.path.exists(groups_path):
        groups = pd.read_csv(groups_path)[['uuid', 'group_id']]
        df = df.merge(groups, on='uuid', how='left', validate='one_to_one')
    else:
        print(f'[Aviso] No existe {groups_path}: los duplicados no se agrupan.')
        df['group_id'] = np.nan

    # The builder stores -1 when it could not read the file header (empty or not an image)
    unreadable = (df['orig_width'].fillna(-1) <= 0) | (df['orig_height'].fillna(-1) <= 0)
    if unreadable.any():
        print(f'[Aviso] {int(unreadable.sum())} imágenes ilegibles quedan fuera de las rondas:')
        for row in df[unreadable].itertuples():
            print(f'    {row.uuid}  {row.current_path}')
    df = df[~unreadable].reset_index(drop=True)

    print(f'Registry: {registry_path} ({len(df)} imágenes legibles)')
    return df


def _load_taxonomy_levels(standard_path: str, cvat_dir: str) -> list[str]:
    # Same parser as the CVAT server, so the written ranks match the label's attributes
    parser_path = os.path.join(cvat_dir, 'cvat', 'apps', 'engine', 'paleo_taxonomy.py')
    try:
        spec = importlib.util.spec_from_file_location('paleo_taxonomy', parser_path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        standard = module.read_standard(standard_path, DEFAULT_STANDARD_SHEET)
        levels = [level['attr'] for level in standard['levels']]
        print(f'Estándar taxonómico: {len(levels)} rangos')
        return levels
    except Exception as e:
        print(f'[Aviso] No se pudo leer el estándar ({e}); se usan los 16 rangos por defecto.')
        return list(TAXONOMY_LEVELS_FALLBACK)


def _load_phashes(hashes_path: str) -> dict:
    if not os.path.exists(hashes_path):
        print(f'[Aviso] No existe {hashes_path}: el orden dentro de carpeta no usará pHash.')
        return {}
    h = pd.read_excel(hashes_path, usecols=['uuid', 'phash'])
    h['phash'] = h['phash'].astype(str).str.lower().str.replace(r'[^0-9a-f]', '', regex=True).str.zfill(16).str[:16]
    return dict(zip(h['uuid'].astype(str), h['phash']))


# ---------------------------------------------------------------------------
# Round assignment
# ---------------------------------------------------------------------------

def _add_unit_and_quality(df: pd.DataFrame) -> pd.DataFrame:
    df = df.copy()
    df['has_id'] = ~df['specimen_id'].astype(str).str.strip().str.contains(PLACEHOLDER_ID_RE)
    # A duplicate group (retakes, part/counterpart) is one specimen for sampling and capping
    df['unit'] = np.where(
        df['group_id'].notna(), 'G' + df['group_id'].astype('Int64').astype(str),
        np.where(df['has_id'], 'S' + df['specimen_id'].astype(str), 'U' + df['uuid'].astype(str)))

    family_or_deeper = _is_known(df['family']) | _is_known(df['genus']) | _is_known(df['species'])
    order_or_deeper = family_or_deeper | _is_known(df['order'])
    min_rank_ok = np.where(df['macroclass'].map(WELL_DOCUMENTED_MIN_RANK).eq('order'),
                           order_or_deeper, family_or_deeper)
    df['well_documented'] = df['has_id'] & min_rank_ok & df['macroclass'].isin(CORE)
    return df


def _apply_cap(df: pd.DataFrame, cap: int, spinolestes_sample: int) -> pd.DataFrame:
    # Kept photos are spread over the unit (by campaign and path) instead of the first ones,
    # so a long series, e.g. Spinolestes' preparation stages, is covered end to end
    df = df.copy()
    df['skipped_by_cap'] = False
    spinolestes_units = set(df.loc[df['genus'].astype(str).str.lower().eq(SPINOLESTES_GENUS), 'unit'])
    for unit, idx in df.groupby('unit').groups.items():
        limit = spinolestes_sample if unit in spinolestes_units else cap
        if len(idx) <= limit:
            continue
        ordered = df.loc[idx].sort_values(['campaign_year', 'original_path']).index
        keep = ordered[np.unique(np.linspace(0, len(ordered) - 1, limit).round().astype(int))]
        df.loc[ordered.difference(keep), 'skipped_by_cap'] = True
    return df


def _pick_units(df: pd.DataFrame, mask: pd.Series, n: int, used_units: set, rng) -> pd.Index:
    # One photo per unit, taken round-robin over campaigns so no campaign dominates
    pool = df[mask & df['round'].isna() & ~df['skipped_by_cap'] & ~df['unit'].isin(used_units)]
    if n <= 0 or pool.empty:
        return pd.Index([])
    pool = pool.sample(frac=1, random_state=rng.integers(2**31))
    one_per_unit = pool.drop_duplicates('unit')
    turn = one_per_unit.groupby('campaign_year').cumcount()
    return one_per_unit.assign(_turn=turn).sort_values('_turn', kind='stable').index[:n]


def assign_rounds(df: pd.DataFrame, seed: int, r8_predictions: dict | None) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    df = df.copy()
    df['round'] = pd.NA
    df['group'] = pd.NA
    used_units: set = set()

    def take(index, round_name, group):
        df.loc[index, 'round'] = round_name
        df.loc[index, 'group'] = group
        used_units.update(df.loc[index, 'unit'])

    for macro, group in CORE.items():
        for split, n in R1_UNITS.items():
            mask = df['well_documented'] & df['macroclass'].eq(macro) & df['split'].eq(split)
            take(_pick_units(df, mask, n, used_units, rng), 'R1', group)

    for macro, group in CORE.items():
        for split, total in R2_UNITS_TOTAL.items():
            have = (df['round'].eq('R1') & df['macroclass'].eq(macro) & df['split'].eq(split)).sum()
            mask = df['well_documented'] & df['macroclass'].eq(macro) & df['split'].eq(split)
            take(_pick_units(df, mask, total - have, used_units, rng), 'R2', group)
        have = (df['round'].eq('R1') & df['macroclass'].eq(macro) & df['split'].eq('train')).sum()
        mask = df['well_documented'] & df['macroclass'].eq(macro) & df['split'].eq('train')
        take(_pick_units(df, mask, R2_TRAIN_TOTAL - have, used_units, rng), 'R2', group)

    free = lambda: df['round'].isna() & ~df['skipped_by_cap']
    for macro, group in [('Botany', 'Botany')]:
        take(df.index[free() & df['macroclass'].eq(macro)], 'R3', group)
    for macro, group in TETRAPODA.items():
        take(df.index[free() & df['macroclass'].eq(macro)], 'R4', group)
    for macro, group in CORE.items():
        take(df.index[free() & df['macroclass'].eq(macro) & df['well_documented']], 'R5', group)
    for macro, group in CORE.items():
        take(df.index[free() & df['macroclass'].eq(macro)], 'R6', group)
    for macro, group in MINOR.items():
        take(df.index[free() & df['macroclass'].eq(macro)], 'R7', group)

    rest = df.index[free()]
    if r8_predictions:
        predicted = df.loc[rest, 'uuid'].astype(str).map(r8_predictions)
        names = {**CORE, **TETRAPODA, **MINOR}
        df.loc[rest, 'group'] = predicted.map(lambda m: names.get(m, NO_MACROCLASS_GROUP))
        df.loc[rest, 'round'] = 'R8'
    else:
        take(rest, 'R8', NO_MACROCLASS_GROUP)

    leftover = df['round'].isna() & ~df['skipped_by_cap']
    if leftover.any():
        raise SystemExit(f'{int(leftover.sum())} imágenes sin ronda: revisar las macroclases del registry '
                         f"({sorted(df.loc[leftover, 'macroclass'].unique())}).")
    return df


# ---------------------------------------------------------------------------
# Tasks and ordering
# ---------------------------------------------------------------------------

GROUP_ORDER = list(CORE.values()) + list(TETRAPODA.values()) + list(MINOR.values()) + [NO_MACROCLASS_GROUP]


def build_tasks(df: pd.DataFrame, phashes: dict, task_size: int) -> pd.DataFrame:
    sel = df[df['round'].notna()].copy()
    sel['_split_order'] = sel['split'].map(SPLIT_ORDER)
    first_path = sel['original_path'].astype(str).str.split(';').str[0].str.replace('\\', '/', regex=False)
    sel['_folder'] = first_path.str.rsplit('/', n=1).str[0].str.lower()
    sel['_phash'] = sel['uuid'].astype(str).map(phashes).fillna(MISSING_HASH)
    # Photos of one specimen stay together, and specimens follow each other by visual similarity
    sel['_unit_phash'] = sel.groupby(['round', 'group', '_split_order', '_folder', 'unit'])['_phash'].transform('min')
    sel['_group_order'] = sel['group'].map({g: i for i, g in enumerate(GROUP_ORDER)})
    sel = sel.sort_values(['round', '_group_order', '_split_order', '_folder', '_unit_phash', 'unit', '_phash', 'uuid'],
                          kind='mergesort')

    tasks = []
    for (round_name, group), block in sel.groupby(['round', 'group'], sort=False):
        group_pos = GROUP_ORDER.index(group) + 1
        base = f'{round_name}_{group_pos}_{group}'
        n_parts = -(-len(block) // task_size)
        for part, start in enumerate(range(0, len(block), task_size), start=1):
            chunk = block.iloc[start:start + task_size].copy()
            chunk['task'] = base if n_parts == 1 else f'{base}_{part:02d}'
            chunk['position'] = np.arange(1, len(chunk) + 1)
            tasks.append(chunk)
    out = pd.concat(tasks)
    out['staged_name'] = [f'{p:04d}_{os.path.basename(str(c))}' for p, c in zip(out['position'], out['current_path'])]
    return out.drop(columns=[c for c in out.columns if c.startswith('_')])


# ---------------------------------------------------------------------------
# Output
# ---------------------------------------------------------------------------

def _clean(val, default: str) -> str:
    if val is None or (isinstance(val, float) and np.isnan(val)):
        return default
    s = str(val).strip()
    if not s or s.lower() in {'nan', 'none'}:
        return default
    suffix = '...[TRUNCATED]'
    return s if len(s) <= CVAT_ATTR_MAX_LEN else s[:CVAT_ATTR_MAX_LEN - len(suffix)] + suffix


def _unknown_default(level: str) -> str:
    return 'Unknown_' + level.replace('_', ' ').title().replace(' ', '_')


def write_task(task: pd.DataFrame, dataset_dir: str, xml_dir: str, staging_dir: str, levels: list[str]) -> list:
    name = task['task'].iloc[0]
    task_dir = os.path.join(staging_dir, name)
    if os.path.exists(task_dir):
        shutil.rmtree(task_dir)
    os.makedirs(task_dir)

    problems = []
    annotations = ET.Element('annotations')
    ET.SubElement(annotations, 'version').text = '1.1'
    for frame, row in enumerate(task.itertuples(index=False)):
        src = os.path.join(dataset_dir, str(row.current_path))
        dest = os.path.join(task_dir, row.staged_name)
        if not os.path.exists(src):
            problems.append((name, row.uuid, 'archivo no encontrado', src))
            continue
        try:
            os.link(src, dest)
        except OSError:
            shutil.copy2(src, dest)
        image = ET.SubElement(annotations, 'image', id=str(frame), name=row.staged_name,
                              width=str(int(row.orig_width)), height=str(int(row.orig_height)))
        tag = ET.SubElement(image, 'tag', label='Metadata', source='manual')
        values = row._asdict()
        ET.SubElement(tag, 'attribute', name='uuid').text = _clean(values['uuid'], 'unknown')
        ET.SubElement(tag, 'attribute', name='specimen_id').text = _clean(values['specimen_id'], 'UNK-00000000')
        ET.SubElement(tag, 'attribute', name='original_path').text = _clean(values['original_path'], 'N/A')
        for level in levels:
            ET.SubElement(tag, 'attribute', name=level).text = _clean(values.get(level), _unknown_default(level))

    xml = minidom.parseString(ET.tostring(annotations)).toprettyxml(indent='  ')
    with open(os.path.join(xml_dir, f'{name}.xml'), 'w', encoding='utf-8') as f:
        f.write(xml)
    return problems


def print_summary(df: pd.DataFrame, tasks: pd.DataFrame) -> None:
    table = pd.crosstab(tasks['round'], tasks['group']).reindex(columns=[g for g in GROUP_ORDER if g in set(tasks['group'])])
    table['Total'] = table.sum(axis=1)
    table['Horas (100/h)'] = (table['Total'] / 100).round(1)
    table['Horas acumuladas'] = table['Horas (100/h)'].cumsum().round(1)
    print('\nReparto por ronda y grupo:')
    print(table.to_string())
    print(f"\nImágenes en rondas: {len(tasks)} | saltadas por el límite por espécimen: {int(df['skipped_by_cap'].sum())}"
          f" | total registry: {len(df)}")
    per_split = pd.crosstab([tasks['round'], tasks['group']], tasks['split']).reindex(columns=['test', 'val', 'train'])
    print('\nR1 y R2 por split:')
    print(per_split.loc[['R1', 'R2']].to_string())
    print(f"\nTareas: {tasks['task'].nunique()}")
    for name, n in tasks.groupby('task', sort=False).size().items():
        print(f'    {name:28s} {n:5d}')


def main() -> None:
    args = _build_parser().parse_args()
    args.dataset_dir = os.path.abspath(args.dataset_dir)
    output_dir = os.path.abspath(args.output_dir or DEFAULT_ROUNDS_DIR)

    df = _load_dataset(args)
    df = _add_unit_and_quality(df)
    df = _apply_cap(df, args.cap, args.spinolestes_sample)

    r8_predictions = None
    if args.r8_predictions:
        pred = pd.read_csv(args.r8_predictions)
        r8_predictions = dict(zip(pred['uuid'].astype(str), pred['macroclass']))

    df = assign_rounds(df, args.seed, r8_predictions)
    tasks = build_tasks(df, _load_phashes(args.hashes or os.path.join(args.dataset_dir, 'registries', 'hashes.xlsx')),
                        args.task_size)

    if tasks['uuid'].duplicated().any():
        raise SystemExit('Hay imágenes repetidas entre tareas; no se escribe nada.')
    print_summary(df, tasks)

    if args.dry_run:
        print('\n[dry-run] No se ha escrito nada.')
        return

    wanted = {r.strip() for r in args.rounds.split(',') if r.strip()}
    levels = _load_taxonomy_levels(args.standard, args.cvat_dir)
    xml_dir = os.path.join(output_dir, 'cvat_xmls')
    staging_dir = os.path.join(output_dir, 'cvat_staging')
    os.makedirs(xml_dir, exist_ok=True)
    os.makedirs(staging_dir, exist_ok=True)

    manifest_cols = ['uuid', 'round', 'group', 'task', 'position', 'staged_name', 'split', 'unit',
                     'specimen_id', 'macroclass', 'campaign_year', 'current_path']
    tasks[manifest_cols].to_csv(os.path.join(output_dir, 'manifest_rondas.csv'), index=False)

    problems = []
    for name, task in tasks[tasks['round'].isin(wanted)].groupby('task', sort=False):
        print(f'  {name} ({len(task)} imágenes)')
        problems += write_task(task, args.dataset_dir, xml_dir, staging_dir, levels)

    print(f'\nEscrito en {output_dir}')
    if problems:
        print(f'[Error] {len(problems)} imágenes no se pudieron preparar:')
        for p in problems[:50]:
            print('   ', *p)
        sys.exit(1)


if __name__ == '__main__':
    main()
