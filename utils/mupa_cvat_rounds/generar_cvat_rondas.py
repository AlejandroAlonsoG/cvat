"""
Generates CVAT tasks (XML annotations + staging directories) from the MUPA dataset.

Usage:
    python generar_cvat_rondas.py --dataset-dir /path/to/dataset [options]

The dataset directory must contain:
    registries/anotaciones.xlsx  OR  artifacts/registry.parquet   (the newer of the two wins)
    registries/hashes.xlsx                                         (optional, speeds up pHash)

Use --registry to load a specific file instead, and --dry-run to check the round
assignment and the taxonomy against the standard without writing anything.

The taxonomy ranks written to CVAT are read from the taxonomic standard
(--standard), the same sheet the CVAT server and sync_taxonomy_label.py use, so
a rank added to the sheet flows through without code changes.

Outputs (written next to this script, or to --output-dir):
    cvat_xmls/<task>.xml         pre-filled CVAT annotation XML per task
    cvat_staging/<task>/         hard-linked (or copied) images per task
"""

import os
import re
import argparse
import importlib.util
import warnings
import shutil
import struct
import xml.etree.ElementTree as ET
from xml.dom import minidom
from itertools import combinations

import numpy as np

try:
    import pandas as pd
except ImportError as exc:
    raise SystemExit("pandas is required: pip install pandas openpyxl pyarrow") from exc

try:
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = None
    warnings.simplefilter('ignore', Image.DecompressionBombWarning)
except ImportError as exc:
    raise SystemExit("Pillow is required: pip install Pillow") from exc

try:
    import imagehash
except ImportError:
    imagehash = None


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def _build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Genera tareas CVAT por rondas para el dataset MUPA.")
    p.add_argument('--dataset-dir', required=True,
                   help='Directorio raíz del dataset (contiene registries/ y/o artifacts/).')
    p.add_argument('--output-dir', default=None,
                   help='Directorio de salida (por defecto: junto al script).')
    p.add_argument('--solo-calibracion', action='store_true',
                   help='Solo genera R0 (calibración), sin procesar R1-R6.')
    p.add_argument('--registry', default=None,
                   help='Registry concreto (.xlsx o .parquet). Por defecto se usa el más reciente '
                        'entre artifacts/registry.parquet y registries/anotaciones.xlsx.')
    p.add_argument('--standard', default=DEFAULT_STANDARD_PATH,
                   help='Estándar taxonómico (.xlsx) del que se leen los rangos a escribir '
                        f'(por defecto: {DEFAULT_STANDARD_PATH}).')
    p.add_argument('--dry-run', action='store_true',
                   help='Solo muestra el reparto por rondas y el informe taxonómico; no escribe nada.')

    g = p.add_argument_group('R0 – calibración')
    g.add_argument('--r0-annotators', default='Alex,Paula,JC',
                   help='Anotadores para R0, separados por comas.')
    g.add_argument('--r0-images-per-annotator', type=int, default=1000,
                   help='Imágenes objetivo por anotador en R0.')
    g.add_argument('--r0-overlap-pair-pct', type=float, default=10.0,
                   help='%% de imágenes solapadas exclusivamente por cada par de anotadores.')
    g.add_argument('--r0-overlap-all-pct', type=float, default=10.0,
                   help='%% de imágenes solapadas entre TODOS los anotadores.')
    g.add_argument('--r0-chunk-size', type=int, default=100,
                   help='Tamaño de lote para dividir las tareas R0 por anotador.')
    g.add_argument('--r0-seed', type=int, default=None,
                   help='Semilla para reproducibilidad del muestreo de R0.')
    return p


# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------

CVAT_ATTR_MAX_LEN = 4096

# Fallback when the standard cannot be read. Normally the ranks come from the
# standard sheet itself (see _load_taxonomy_levels).
TAXONOMY_LEVELS = [
    'macroclass', 'kingdom', 'subkingdom', 'phylum_division', 'subphylum',
    'superclass', 'class', 'subclass', 'infraclass', 'order', 'suborder',
    'infraorder_superfamily', 'family', 'subfamily', 'genus', 'species',
]

# Sources that are kept in the main annotation pool (not sent to R6).
ALLOWED_SOURCES = {'LH', 'MCCM-LH', 'MUPA', 'YCLH'}

# Unknown / placeholder values that count as "not annotated" per field, on top
# of the generic Unknown*/Sin_* pattern below.
UNKNOWN_VALUES: dict[str, set[str]] = {
    'specimen_id': {'unk-00000000', 'unknown', 'sin_specimen'},
    'genus':       {'unknown_genus', 'unknown_genera', 'unknown', 'sin_genero'},
    'class':       {'unknown_class', 'unknown', 'sin_clase'},
    'macroclass':  {'unknown', 'sin_macroclase', 'unknown_macroclass'},
}

# Placeholders written by this script (Unknown_<Level>), by phdAlex_data_management
# (Unknown_Class, Unknown_Genera, ...) and in folder names (Sin_Kingdom, ...).
# The CVAT UI renders the same pattern as an empty field.
PLACEHOLDER_RE = re.compile(r'^(unknown|sin)([\s_-].*)?$', re.IGNORECASE)

# Registry column names that differ between producers, mapped to the name this
# script uses. Only true synonyms belong here: `genera` is deliberately absent,
# it held mixed ranks (family, order, species...) and is not the same as genus.
COLUMN_ALIASES = {
    'fuente': 'source',
}

DEFAULT_STANDARD_PATH = '/mnt/rhome/aag/datasets/standard_taxo/estandard_taxo.xlsx'
DEFAULT_STANDARD_SHEET = 'Limpia'

_PARSER_PATH = os.path.normpath(os.path.join(
    os.path.dirname(os.path.abspath(__file__)), '..', '..', 'cvat', 'apps', 'engine', 'paleo_taxonomy.py'))

MISSING_DIR_SENTINEL  = '￿'
MISSING_HASH_SENTINEL = 'f' * 16


# ---------------------------------------------------------------------------
# Data loading
# ---------------------------------------------------------------------------

def _read_registry_file(path: str) -> 'pd.DataFrame':
    if path.lower().endswith('.parquet'):
        return pd.read_parquet(path)
    return pd.read_excel(path)


def _load_registry(dataset_dir: str, explicit_path: str | None = None) -> 'pd.DataFrame':
    """Load the annotation registry.

    With --registry, that exact file. Otherwise the newer of
    artifacts/registry.parquet and registries/anotaciones.xlsx: the xlsx is the
    file people edit by hand, and silently preferring an older parquet would
    make those edits invisible.
    """
    if explicit_path:
        if not os.path.exists(explicit_path):
            raise FileNotFoundError(f"No existe el registry indicado: {explicit_path!r}")
        print(f"Cargando registry: {explicit_path}")
        return _normalize_registry(_read_registry_file(explicit_path))

    parquet_path = os.path.join(dataset_dir, 'artifacts', 'registry.parquet')
    xlsx_path    = os.path.join(dataset_dir, 'registries', 'anotaciones.xlsx')

    candidates = [p for p in (parquet_path, xlsx_path) if os.path.exists(p)]
    if not candidates:
        raise FileNotFoundError(
            f"No se encontró registry.parquet en {parquet_path!r} "
            f"ni anotaciones.xlsx en {xlsx_path!r}."
        )

    candidates.sort(key=os.path.getmtime, reverse=True)
    for path in candidates:
        try:
            print(f"Cargando registry: {path}")
            if len(candidates) > 1 and path == candidates[0]:
                print(f"  (más reciente que {os.path.basename(candidates[1])}; usa --registry para forzar otro)")
            return _normalize_registry(_read_registry_file(path))
        except Exception as e:
            reason = str(e).strip().splitlines()[0] if str(e).strip() else type(e).__name__
            print(f"  [Aviso] No se pudo leer {os.path.basename(path)} ({reason}).")

    raise RuntimeError('No se pudo leer ningún registry.')


def _normalize_registry(df: 'pd.DataFrame') -> 'pd.DataFrame':
    """Align column names across registry producers (e.g. `fuente` -> `source`)."""
    df = df.rename(columns=lambda c: str(c).strip())

    renames = {}
    for alias, canonical in COLUMN_ALIASES.items():
        if alias in df.columns and canonical not in df.columns:
            renames[alias] = canonical
    if renames:
        print(f"  Columnas renombradas: {', '.join(f'{a} -> {c}' for a, c in renames.items())}")
        df = df.rename(columns=renames)

    return df


def _load_taxonomy(standard_path: str) -> tuple[list[str], list[tuple[str, ...]] | None]:
    """Rank attribute names (and accepted branches) from the taxonomic standard.

    Uses the CVAT server's own parser so the ranks written here always match the
    attributes sync_taxonomy_label.py creates on the label.
    """
    try:
        spec = importlib.util.spec_from_file_location('paleo_taxonomy', _PARSER_PATH)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        standard = module.read_standard(standard_path, DEFAULT_STANDARD_SHEET)
    except Exception as e:
        print(f"[Aviso] No se pudo leer el estándar ({e}). Se usan los rangos por defecto "
              f"y se omite la validación taxonómica.")
        return list(TAXONOMY_LEVELS), None

    levels = [level['attr'] for level in standard['levels']]
    branches = [tuple(_fold(v) for v in row) for row in standard['rows']]
    print(f"Estándar taxonómico: {standard_path} -> {len(levels)} rangos, {len(branches)} ramas")
    return levels, branches


def _load_hashes(dataset_dir: str) -> tuple[dict, dict]:
    """Load pHash lookup tables indexed by uuid and file_path."""
    hashes_path = os.path.join(dataset_dir, 'registries', 'hashes.xlsx')
    if not os.path.exists(hashes_path):
        print(f"[Aviso] hashes.xlsx no encontrado en {hashes_path!r}. Se calculará pHash desde imagen.")
        return {}, {}

    try:
        hdf = pd.read_excel(hashes_path)
    except Exception as e:
        print(f"[Aviso] No se pudo leer hashes.xlsx ({e}).")
        return {}, {}

    required = {'uuid', 'phash', 'file_path'}
    if not required.issubset(hdf.columns):
        missing = required - set(hdf.columns)
        print(f"[Aviso] hashes.xlsx sin columnas {missing}. Se calculará pHash desde imagen.")
        return {}, {}

    uuid_to_phash: dict = {}
    path_to_phash: dict = {}

    for _, row in hdf.iterrows():
        phex = _normalize_phash(row.get('phash'))
        if phex == MISSING_HASH_SENTINEL:
            continue
        uid = str(row.get('uuid', '')).strip().lower()
        if uid:
            uuid_to_phash[uid] = phex
        pkey = _normalize_path(row.get('file_path'))
        if pkey:
            path_to_phash[pkey] = phex

    print(f"Hashes cargados: uuid={len(uuid_to_phash)}, path={len(path_to_phash)}")
    return uuid_to_phash, path_to_phash


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _normalize_path(val) -> str:
    if val is None or (hasattr(val, '__class__') and val.__class__.__name__ == 'float'):
        return ''
    import math
    try:
        if math.isnan(float(val)):
            return ''
    except (TypeError, ValueError):
        pass
    p = str(val).strip().replace('\\', '/')
    while '//' in p:
        p = p.replace('//', '/')
    return p.rstrip('/').lower()


def _normalize_phash(raw) -> str:
    if raw is None:
        return MISSING_HASH_SENTINEL
    s = str(raw).strip().lower()
    s = ''.join(c for c in s if c in '0123456789abcdef')
    return (s.zfill(16)[:16]) if s else MISSING_HASH_SENTINEL


def _is_valid(val, field: str) -> bool:
    """Return True if val is a meaningful (non-unknown) annotation for `field`."""
    if val is None:
        return False
    try:
        import math
        if math.isnan(float(val)):
            return False
    except (TypeError, ValueError):
        pass
    s = str(val).strip()
    if not s or s.lower() in {'nan', 'none', ''}:
        return False
    if PLACEHOLDER_RE.match(s):
        return False
    unknowns = UNKNOWN_VALUES.get(field, set())
    return s.lower() not in unknowns


def _fold(val) -> str:
    """Case/whitespace-insensitive comparison key for taxonomy values."""
    if val is None:
        return ''
    s = str(val).replace('\u00a0', ' ').strip()
    if not s or s.lower() in {'nan', 'none'} or PLACEHOLDER_RE.match(s):
        return ''
    return re.sub(r'\s+', ' ', s).lower()


def _clean_val(val, default: str, max_len: int = CVAT_ATTR_MAX_LEN) -> str:
    """Stringify and truncate a value for a CVAT attribute."""
    try:
        import math
        if math.isnan(float(val)):
            return default
    except (TypeError, ValueError):
        pass
    if val is None:
        return default
    s = str(val).strip()
    if not s or s.lower() in {'nan', 'none'}:
        return default
    if len(s) <= max_len:
        return s
    suffix = '...[TRUNCATED]'
    return s[:max_len - len(suffix)] + suffix if max_len > len(suffix) else s[:max_len]


def _sanitize_name(name: str) -> str:
    safe = ''.join(c if c.isalnum() or c in {'_', '-'} else '_' for c in str(name).strip())
    while '__' in safe:
        safe = safe.replace('__', '_')
    return safe.strip('_') or 'Anotador'


def _parse_annotators(raw: str) -> list[str]:
    names = [_sanitize_name(x) for x in str(raw).split(',') if str(x).strip()]
    seen: set = set()
    unique = []
    for n in names:
        if n.lower() not in seen:
            seen.add(n.lower())
            unique.append(n)
    return unique


# ---------------------------------------------------------------------------
# Round assignment
# ---------------------------------------------------------------------------

def _assign_round(row: 'pd.Series') -> 'pd.Series':
    """
    Assign each image to a round and a macro-label.

    Priority cascade:
      R6 – source is non-empty and not in ALLOWED_SOURCES (external images)
      R1 – specimen_id is valid
      R2 – genus is valid
      R3 – class is valid
      R4 – macroclass is valid
      R5 – everything else
    """
    macro = str(row.get('macroclass', '')).strip()
    # Standard macroclasses contain spaces and parentheses ("Arthropoda (Non-Insecta)");
    # the task name doubles as a file and directory name, so keep it filesystem-safe.
    macro_clean = _sanitize_name(macro) if _is_valid(macro, 'macroclass') else 'Sin_Macroclase'

    source = str(row.get('source', '')).strip().upper()
    if source and source not in ALLOWED_SOURCES:
        ronda = 'R6'
        return pd.Series([ronda, macro_clean, f'{ronda}_{macro_clean}'])

    if _is_valid(row.get('specimen_id'), 'specimen_id'):
        ronda = 'R1'
    elif _is_valid(row.get('genus'), 'genus'):
        ronda = 'R2'
    elif _is_valid(row.get('class'), 'class'):
        ronda = 'R3'
    elif _is_valid(row.get('macroclass'), 'macroclass'):
        ronda = 'R4'
    else:
        ronda = 'R5'

    return pd.Series([ronda, macro_clean, f'{ronda}_{macro_clean}'])


# ---------------------------------------------------------------------------
# R0 calibration round
# ---------------------------------------------------------------------------

def _build_r0(
    df: 'pd.DataFrame',
    pool: 'pd.DataFrame',
    annotators: list[str],
    images_per_annotator: int,
    pair_pct: float,
    all_pct: float,
    chunk_size: int,
    seed,
) -> tuple['pd.DataFrame', dict]:
    """
    Build calibration tasks (R0) with controlled overlap.

    Overlap model (all percentages are relative to images_per_annotator):
      - all_pct  → images seen by EVERY annotator
      - pair_pct → images seen by EXACTLY each pair of annotators (exclusive)
      - remainder → images seen by exactly ONE annotator

    R0 is independent: sampled images remain in the main pool and can still
    appear in R1–R6.
    """
    n = int(images_per_annotator)
    m = len(annotators)

    if n <= 0 or m == 0:
        return df, {'enabled': False, 'reason': 'no annotators or images_per_annotator <= 0'}

    if chunk_size <= 0:
        raise ValueError('--r0-chunk-size must be > 0')

    pair_count = int(n * pair_pct / 100.0) if m > 1 else 0
    all_count  = int(n * all_pct  / 100.0) if m > 1 else n
    unique_count = n - all_count - (m - 1) * pair_count

    if unique_count < 0:
        raise ValueError(
            f'R0 configuration is invalid: unique_count={unique_count} < 0. '
            'Reduce --r0-overlap-pair-pct / --r0-overlap-all-pct or increase '
            '--r0-images-per-annotator.'
        )

    pair_list = list(combinations(range(m), 2))
    required  = all_count + len(pair_list) * pair_count + m * unique_count

    if required <= 0:
        return df, {'enabled': False, 'reason': 'required_unique_images <= 0'}

    if len(pool) < required:
        raise ValueError(
            f'Not enough images for R0: available={len(pool)}, required={required}.'
        )

    sampled = pool.sample(n=required, random_state=seed).index.tolist()
    cursor = 0

    shared_all = sampled[cursor: cursor + all_count];              cursor += all_count
    pair_blocks: dict = {}
    for pair in pair_list:
        pair_blocks[pair] = sampled[cursor: cursor + pair_count];  cursor += pair_count
    unique_blocks: dict = {}
    for i in range(m):
        unique_blocks[i] = sampled[cursor: cursor + unique_count]; cursor += unique_count

    # Compose per-annotator index lists
    ann_indices: dict[str, list] = {a: [] for a in annotators}
    for i, ann in enumerate(annotators):
        ann_indices[ann] += shared_all
        for (ia, ib), block in pair_blocks.items():
            if i in (ia, ib):
                ann_indices[ann] += block
        ann_indices[ann] += unique_blocks[i]

    rng = np.random.default_rng(seed)
    for ann in ann_indices:
        arr = np.array(ann_indices[ann], dtype=object)
        rng.shuffle(arr)
        ann_indices[ann] = arr.tolist()

    # R0 is independent: sampled images are NOT removed from the main flow,
    # so the same images can still appear in R1–R6.
    r0_rows = []
    task_counts: dict = {}
    for ann, idxs in ann_indices.items():
        for chunk_num, start in enumerate(range(0, len(idxs), chunk_size), start=1):
            block = idxs[start: start + chunk_size]
            task_name = f'R0_Calibracion_{ann}_{chunk_num:02d}'
            task_counts[task_name] = len(block)
            for idx in block:
                row_copy = df.loc[idx].copy()
                row_copy['cvat_task'] = task_name
                r0_rows.append(row_copy)

    df_r0 = pd.DataFrame(r0_rows, columns=df.columns) if r0_rows else pd.DataFrame(columns=df.columns)
    df_out = pd.concat([df, df_r0], axis=0, ignore_index=True)

    summary = {
        'enabled': True,
        'annotators': annotators,
        'images_per_annotator': n,
        'all_count': all_count,
        'pair_count': pair_count,
        'unique_count': unique_count,
        'required_unique_images': required,
        'task_counts': task_counts,
    }
    return df_out, summary


# ---------------------------------------------------------------------------
# Ordering: non-R0 rows sorted by parent directory + pHash
# ---------------------------------------------------------------------------

def _canonical_path(val) -> str:
    if val is None:
        return ''
    raw = str(val).strip()
    if not raw or raw.lower() in {'nan', 'none'}:
        return ''
    first = raw.split(';')[0].strip().replace('\\', '/')
    while '//' in first:
        first = first.replace('//', '/')
    return first


def _parent_dir(canonical: str) -> str:
    p = canonical.rstrip('/')
    if '/' not in p:
        return MISSING_DIR_SENTINEL
    parent = p.rsplit('/', 1)[0].strip().lower()
    return parent or MISSING_DIR_SENTINEL


_DCT32 = None

def _dct32():
    global _DCT32
    if _DCT32 is None:
        n = 32
        mat = np.zeros((n, n), dtype=np.float32)
        f0 = np.sqrt(1.0 / n)
        f  = np.sqrt(2.0 / n)
        for k in range(n):
            alpha = f0 if k == 0 else f
            for i in range(n):
                mat[k, i] = alpha * np.cos(np.pi * (2 * i + 1) * k / (2 * n))
        _DCT32 = mat
    return _DCT32


def _phash_from_file(abs_path: str) -> str:
    if not abs_path or not os.path.exists(abs_path):
        return MISSING_HASH_SENTINEL
    try:
        with Image.open(abs_path) as img:
            if imagehash is not None:
                return str(imagehash.phash(img, hash_size=8)).lower().zfill(16)[:16]
            gray   = img.convert('L').resize((32, 32), Image.Resampling.LANCZOS)
            pixels = np.asarray(gray, dtype=np.float32)
            dct    = _dct32() @ pixels @ _dct32().T
            low    = dct[:8, :8].flatten()
            median = np.median(low[1:])
            value  = 0
            for bit in (low > median):
                value = (value << 1) | int(bit)
            return f'{value:016x}'
    except Exception:
        return MISSING_HASH_SENTINEL


def _order_non_r0(df: 'pd.DataFrame', dataset_dir: str, hashes_by_uuid: dict, hashes_by_path: dict) -> 'pd.DataFrame':
    """
    Sort non-R0 rows by: task → parent_dir → specimen group pHash → specimen → pHash → stable id.
    R0 rows are left in their original order.
    """
    task_col   = df['cvat_task'].fillna('').astype(str)
    non_r0_mask = ~task_col.str.startswith('R0_')

    if not non_r0_mask.any():
        return df

    ndf = df.loc[non_r0_mask].copy()

    # Directory key
    orig = ndf['original_path'] if 'original_path' in ndf.columns else pd.Series('', index=ndf.index)
    ndf['_dir'] = orig.apply(_canonical_path).apply(_parent_dir)

    # pHash (lookup first, compute from file as fallback)
    phash_cache: dict = {}

    def _row_phash(row):
        uid = str(row.get('uuid', '')).strip().lower()
        if uid and uid in hashes_by_uuid:
            return hashes_by_uuid[uid]
        for col in ('current_path', 'original_path'):
            pval = str(row.get(col, '')).strip()
            if pval:
                first = pval.split(';')[0].strip()
                key = _normalize_path(first)
                if key and key in hashes_by_path:
                    return hashes_by_path[key]
        # fallback: compute from image file
        rel = str(row.get('current_path', '')).strip()
        if not rel:
            return MISSING_HASH_SENTINEL
        abs_path = os.path.normpath(os.path.join(dataset_dir, rel))
        if abs_path not in phash_cache:
            phash_cache[abs_path] = _phash_from_file(abs_path)
        return phash_cache[abs_path]

    ndf['_phash'] = ndf.apply(_row_phash, axis=1)
    ndf['_sid']   = ndf.index.astype(str)

    def _norm_specimen(val):
        if val is None:
            return ''
        s = str(val).strip()
        if s.lower() in {'', 'nan', 'none', 'unk-00000000', 'unknown', 'sin_specimen'}:
            return ''
        return s

    spec = ndf['specimen_id'].apply(_norm_specimen) if 'specimen_id' in ndf.columns else pd.Series('', index=ndf.index)
    ndf['_sgrp'] = np.where(spec == '', 'UNK:' + ndf['_sid'], 'ID:' + spec)

    ndf['_sgrp_phash'] = ndf.groupby(['cvat_task', '_dir', '_sgrp'])['_phash'].transform('min')

    ndf = ndf.sort_values(
        ['cvat_task', '_dir', '_sgrp_phash', '_sgrp', '_phash', '_sid'],
        ascending=True, kind='mergesort',
    )

    r0_df  = df.loc[~non_r0_mask].copy()
    merged = pd.concat([ndf, r0_df])

    merged['_tsort'] = merged['cvat_task'].fillna('').astype(str)
    merged['_is_r0'] = merged['_tsort'].str.startswith('R0_')
    for col in ('_dir', '_phash', '_sid', '_sgrp', '_sgrp_phash'):
        merged.loc[merged['_is_r0'], col] = MISSING_HASH_SENTINEL if 'phash' in col else ''

    merged = merged.sort_values(
        ['_tsort', '_dir', '_sgrp_phash', '_sgrp', '_phash', '_sid'],
        ascending=True, kind='mergesort',
    )
    return merged.drop(columns=['_dir', '_phash', '_sid', '_sgrp', '_sgrp_phash', '_tsort', '_is_r0'], errors='ignore')


# ---------------------------------------------------------------------------
# Taxonomy report
# ---------------------------------------------------------------------------

def _report_taxonomy(df: 'pd.DataFrame', levels: list[str], branches: list[tuple[str, ...]] | None) -> None:
    """Warn about registry columns and values the CVAT UI will not accept.

    A row is consistent when some branch of the standard agrees with every rank
    the row fills. Inconsistent rows still load; they show up in red in CVAT.
    """
    missing = [level for level in levels if level not in df.columns]
    if missing:
        print(f"  [Aviso] El registry no tiene columnas para {len(missing)} rango(s): {', '.join(missing)}. "
              f"Se escribirán como desconocidos.")

    if branches is None:
        return

    present = [(i, level) for i, level in enumerate(levels) if level in df.columns]
    if not present:
        return

    keys = df[[level for _, level in present]].apply(
        lambda row: tuple(_fold(v) for v in row), axis=1)

    verdicts: dict[tuple, bool] = {}
    for key in keys.unique():
        filled = [(i, value) for (i, _), value in zip(present, key) if value]
        verdicts[key] = any(all(branch[i] == value for i, value in filled) for branch in branches)

    bad = keys[~keys.map(verdicts)]
    total = len(keys)
    print(f"  Taxonomía: {total - len(bad)}/{total} filas coherentes con el estándar.")
    if bad.empty:
        return

    print(f"  [Aviso] {len(bad)} filas no encajan en ninguna rama del estándar (saldrán en rojo en CVAT).")
    # Name the first offending value per distinct combination, top 10.
    culprits: dict[str, int] = {}
    for key, count in bad.value_counts().items():
        for i, (idx, level) in enumerate(present):
            prefix = [(present[j][0], key[j]) for j in range(i + 1) if key[j]]
            if key[i] and not any(all(b[k] == v for k, v in prefix) for b in branches):
                label = f"{level}={key[i]}"
                culprits[label] = culprits.get(label, 0) + int(count)
                break
    for label, count in sorted(culprits.items(), key=lambda kv: -kv[1])[:10]:
        print(f"      {count:6d}  {label}")


# ---------------------------------------------------------------------------
# XML + staging generation
# ---------------------------------------------------------------------------

def _make_xml(
    group: 'pd.DataFrame', dataset_dir: str, task_staging_dir: str, taxonomy_levels: list[str],
) -> tuple[ET.Element, int, int, list, list]:
    """
    Build an <annotations> XML element for one task, and hard-link/copy images
    into `task_staging_dir`.

    Returns (annotations_elem, files_ok, errors, error_details, warning_details).
    """
    annotations = ET.Element('annotations')
    ET.SubElement(annotations, 'version').text = '1.1'

    files_ok = 0
    errors   = 0
    error_details: list = []
    warn_details:  list = []
    cross_drive_warned = [False]

    for idx, row in group.reset_index(drop=True).iterrows():
        rel_path = str(row.get('current_path', ''))
        abs_path = os.path.normpath(os.path.join(dataset_dir, rel_path))
        filename = os.path.basename(abs_path)

        w, h = 1000, 1000
        dest  = os.path.join(task_staging_dir, filename)

        if os.path.exists(abs_path):
            try:
                with Image.open(abs_path) as img:
                    w, h = img.size
            except Exception as e:
                warn_details.append({
                    'task': row.get('cvat_task', ''),
                    'uuid': str(row.get('uuid', 'unknown')),
                    'current_path': rel_path,
                    'warning': f'Cannot read image dimensions: {e}',
                })

            if not os.path.exists(dest):
                try:
                    os.link(abs_path, dest)
                except OSError:
                    if not cross_drive_warned[0]:
                        print('  [Aviso] Copiando archivos (discos distintos).')
                        cross_drive_warned[0] = True
                    try:
                        shutil.copy2(abs_path, dest)
                    except Exception as e:
                        errors += 1
                        error_details.append({
                            'task': row.get('cvat_task', ''),
                            'uuid': str(row.get('uuid', 'unknown')),
                            'current_path': rel_path,
                            'error': f'Copy failed: {e}',
                        })
                        _write_image_xml(annotations, idx, filename, w, h, row, taxonomy_levels)
                        continue
            files_ok += 1
        else:
            errors += 1
            error_details.append({
                'task': row.get('cvat_task', ''),
                'uuid': str(row.get('uuid', 'unknown')),
                'current_path': rel_path,
                'error': 'File not found',
            })

        _write_image_xml(annotations, idx, filename, w, h, row, taxonomy_levels)

    return annotations, files_ok, errors, error_details, warn_details


def _write_image_xml(
    annotations: ET.Element, idx: int, filename: str, w: int, h: int, row: 'pd.Series',
    taxonomy_levels: list[str],
) -> None:
    """Append one <image> element with a full <tag label="Metadata"> to `annotations`."""
    image_elem = ET.SubElement(annotations, 'image', id=str(idx), name=filename, width=str(w), height=str(h))
    tag_elem   = ET.SubElement(image_elem, 'tag', label='Metadata', source='manual')

    # Fixed fields
    fixed = {
        'uuid':          _clean_val(row.get('uuid'),          'unknown'),
        'specimen_id':   _clean_val(row.get('specimen_id'),   'UNK-00000000'),
        'original_path': _clean_val(row.get('original_path'), 'N/A'),
        'source':        _clean_val(row.get('source'),        'Unknown_Source'),
    }
    for k, v in fixed.items():
        ET.SubElement(tag_elem, 'attribute', name=k).text = v

    # Every rank of the standard
    for level in taxonomy_levels:
        unknown_default = f'Unknown_{level.replace("_", " ").title().replace(" ", "_")}'
        val = _clean_val(row.get(level), unknown_default)
        ET.SubElement(tag_elem, 'attribute', name=level).text = val


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main() -> None:
    args = _build_parser().parse_args()

    dataset_dir = os.path.abspath(args.dataset_dir)
    output_dir  = os.path.abspath(args.output_dir) if args.output_dir else os.path.dirname(os.path.abspath(__file__))
    xml_dir     = os.path.join(output_dir, 'cvat_xmls')
    staging_dir = os.path.join(output_dir, 'cvat_staging')
    if not args.dry_run:
        os.makedirs(xml_dir,     exist_ok=True)
        os.makedirs(staging_dir, exist_ok=True)

    # --- Load data ---
    df = _load_registry(dataset_dir, args.registry)
    taxonomy_levels, branches = _load_taxonomy(args.standard)
    _report_taxonomy(df, taxonomy_levels, branches)

    # --- Assign rounds R1-R6 ---
    print('Clasificando imágenes en rondas R1–R6...')
    df[['ronda_base', 'macro_limpia', 'cvat_task']] = df.apply(_assign_round, axis=1)
    print('  ' + ', '.join(f'{r}={n}' for r, n in df['ronda_base'].value_counts().sort_index().items()))

    if args.dry_run:
        tasks = df.groupby('cvat_task').size()
        print(f"\n[dry-run] {len(tasks)} tareas R1-R6 (R0 no se muestrea en dry-run):")
        for task, n in tasks.items():
            print(f"    {task:40s} {n:6d}")
        print('\n[dry-run] No se ha escrito nada.')
        return

    hashes_by_uuid, hashes_by_path = _load_hashes(dataset_dir)

    # --- Build R0 calibration ---
    annotators = _parse_annotators(args.r0_annotators)
    if not annotators:
        raise ValueError('No valid annotators found in --r0-annotators.')

    print('Configurando R0 (calibración)...')
    df, r0_summary = _build_r0(
        df=df,
        pool=df,
        annotators=annotators,
        images_per_annotator=args.r0_images_per_annotator,
        pair_pct=args.r0_overlap_pair_pct,
        all_pct=args.r0_overlap_all_pct,
        chunk_size=args.r0_chunk_size,
        seed=args.r0_seed,
    )

    if r0_summary.get('enabled'):
        s = r0_summary
        print(
            f'R0 generada:\n'
            f'  Anotadores:             {", ".join(s["annotators"])}\n'
            f'  Imágenes / anotador:    {s["images_per_annotator"]}\n'
            f'  Solapadas (todos):      {s["all_count"]}\n'
            f'  Solapadas (por par):    {s["pair_count"]}\n'
            f'  Exclusivas / anotador:  {s["unique_count"]}\n'
            f'  Imágenes únicas usadas: {s["required_unique_images"]}'
        )
    else:
        print(f'R0 no generada: {r0_summary.get("reason")}')

    # --- Order non-R0 rows ---
    print('Ordenando rondas R1+ por directorio y similitud visual (pHash)...')
    df = _order_non_r0(df, dataset_dir, hashes_by_uuid, hashes_by_path)

    # --- Generate outputs ---
    if args.solo_calibracion:
        grouped = df[df['cvat_task'].str.startswith('R0_')].groupby('cvat_task')
        print(f'\n[Modo solo-calibración] Generando solo R0 en: {output_dir}\n')
    else:
        grouped = df.groupby('cvat_task', sort=False)
        print(f'\nGenerando XMLs y staging en: {output_dir}\n')

    total_files = 0
    total_errors = 0
    all_error_details: list = []
    all_warn_details:  list = []

    for task_name, group in grouped:
        print(f'  {task_name} ({len(group)} imágenes)...')

        task_staging = os.path.join(staging_dir, task_name)
        if os.path.exists(task_staging):
            shutil.rmtree(task_staging)
        os.makedirs(task_staging, exist_ok=True)

        annotations, n_ok, n_err, errs, warns = _make_xml(group, dataset_dir, task_staging, taxonomy_levels)
        total_files  += n_ok
        total_errors += n_err
        all_error_details.extend(errs)
        all_warn_details.extend(warns)

        xml_str  = minidom.parseString(ET.tostring(annotations)).toprettyxml(indent='  ')
        xml_path = os.path.join(xml_dir, f'{task_name}.xml')
        with open(xml_path, 'w', encoding='utf-8') as f:
            f.write(xml_str)

    print(f'\n¡Completado!')
    print(f'  Archivos enlazados/copiados: {total_files}')

    if total_errors:
        print(f'  Errores: {total_errors}')
        for i, e in enumerate(all_error_details, 1):
            print(f'    [{i}] task={e["task"]} uuid={e["uuid"]} path={e["current_path"]} → {e["error"]}')

    if all_warn_details:
        print(f'  Advertencias (tamaño no legible): {len(all_warn_details)}')


if __name__ == '__main__':
    main()
