"""
Loads the rounds written by generar_cvat_rondas.py into the CVAT of this machine.

    .venv_cvat/bin/python cargar_cvat.py --rounds R1            # dry run: what would be created
    .venv_cvat/bin/python cargar_cvat.py --rounds R1 --apply    # create the tasks

For each task: create it in the project, upload the staged images in their position order
(jobs of --segment-size images), then import its XML so every image carries its Metadata tag.
A task whose name already exists in the project is skipped, so a run can be repeated after
a failure without duplicating anything.

Needs cvat-sdk matching the server (2.59.1), installed in .venv_cvat next to this script.
The password is read from CVAT_PASSWORD or asked for; CVAT_TOKEN (an API token) is used instead when set.
"""

import argparse
import fnmatch
import getpass
import os
import sys
import xml.etree.ElementTree as ET

from cvat_sdk import make_client

# Same default as generar_cvat_rondas.py (not imported: it needs pandas and PIL)
DEFAULT_ROUNDS_DIR = '/home/aag/Desktop/rhome/aag/phdAlex_classification_framework/tmp_cvat_load/rondas_v05'

HERE = os.path.dirname(os.path.abspath(__file__))
IMPORT_FORMAT = 'CVAT 1.1'


def _build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description='Crea en CVAT las tareas generadas por generar_cvat_rondas.py.')
    p.add_argument('--output-dir', default=DEFAULT_ROUNDS_DIR,
                   help='Salida de generar_cvat_rondas.py (cvat_xmls/ y cvat_staging/).')
    p.add_argument('--rounds', default=None, help='Rondas a cargar, p. ej. "R1" o "R1,R2".')
    p.add_argument('--tasks', default=None, help='Patrones de nombre de tarea, p. ej. "R3_1_Botany_0*".')
    p.add_argument('--host', default='http://localhost')
    p.add_argument('--port', type=int, default=8080)
    p.add_argument('--user', default=os.environ.get('USER', ''))
    p.add_argument('--org', default='LHA', help='Slug de la organización del proyecto.')
    p.add_argument('--project-id', type=int, default=2, help='Proyecto MUPA-Anotacion (el 1 es la calibración antigua).')
    p.add_argument('--assignee', default='aag', help='Usuario al que se asignan todos los jobs ("" para ninguno).')
    p.add_argument('--segment-size', type=int, default=100, help='Imágenes por job.')
    p.add_argument('--image-quality', type=int, default=70)
    p.add_argument('--apply', action='store_true', help='Crear las tareas. Sin esto solo se muestra el plan.')
    return p


def _selected_tasks(args) -> list[str]:
    xml_dir = os.path.join(args.output_dir, 'cvat_xmls')
    names = sorted(os.path.splitext(f)[0] for f in os.listdir(xml_dir) if f.endswith('.xml'))
    if args.rounds:
        rounds = {r.strip() for r in args.rounds.split(',')}
        names = [n for n in names if n.split('_')[0] in rounds]
    if args.tasks:
        patterns = [p.strip() for p in args.tasks.split(',')]
        names = [n for n in names if any(fnmatch.fnmatch(n, p) for p in patterns)]
    return names


def _task_files(args, name: str) -> tuple[list[str], str]:
    xml_path = os.path.join(args.output_dir, 'cvat_xmls', f'{name}.xml')
    staging = os.path.join(args.output_dir, 'cvat_staging', name)
    # Staged names start with the zero-padded position, so name order is annotation order
    files = sorted(os.path.join(staging, f) for f in os.listdir(staging))
    xml_names = [img.get('name') for img in ET.parse(xml_path).getroot().iter('image')]
    if [os.path.basename(f) for f in files] != xml_names:
        raise SystemExit(f'{name}: las imágenes de staging no coinciden con el XML; regenerar la ronda.')
    return files, xml_path


def main() -> None:
    args = _build_parser().parse_args()
    names = _selected_tasks(args)
    if not names:
        raise SystemExit('Ninguna tarea coincide con --rounds / --tasks.')

    # The server is local; a proxy exported in the shell must not catch these requests
    for var in ('no_proxy', 'NO_PROXY'):
        os.environ[var] = ','.join(filter(None, [os.environ.get(var, ''), 'localhost', '127.0.0.1']))

    token = os.environ.get('CVAT_TOKEN')
    password = None if token else (
        os.environ.get('CVAT_PASSWORD') or getpass.getpass(f'Contraseña CVAT de {args.user}: '))
    with make_client(args.host, port=args.port, credentials=None if token else (args.user, password)) as client:
        if token:
            client.api_client.set_default_header('Authorization', f'Token {token}')
        client.organization_slug = args.org
        project = client.projects.retrieve(args.project_id)
        existing = {t.name for t in project.get_tasks()}

        formats = client.api_client.server_api.retrieve_annotation_formats()[0]
        if IMPORT_FORMAT not in {f.name for f in formats.importers}:
            raise SystemExit(f'El servidor no ofrece el formato de importación {IMPORT_FORMAT!r}.')

        assignee_id = None
        if args.assignee:
            users = client.api_client.users_api.list(search=args.assignee)[0].results
            assignee_id = next((u.id for u in users if u.username == args.assignee), None)
            if assignee_id is None:
                raise SystemExit(f'No existe el usuario {args.assignee!r} en CVAT.')

        plan = [(n, *_task_files(args, n)) for n in names]
        print(f'Proyecto {args.project_id} ({project.name}), {len(existing)} tareas ya existentes.\n')
        for name, files, _ in plan:
            state = 'ya existe, se salta' if name in existing else 'se crea'
            print(f'  {name:28s} {len(files):5d} imágenes  -> {state}')

        if not args.apply:
            print('\n[dry-run] No se ha creado nada. Repetir con --apply para crear las tareas.')
            return

        for name, files, xml_path in plan:
            if name in existing:
                continue
            print(f'\nCreando {name} ({len(files)} imágenes)...')
            task = client.tasks.create_from_data(
                spec={'name': name, 'project_id': args.project_id, 'segment_size': args.segment_size},
                resources=files,
                data_params={'image_quality': args.image_quality, 'sorting_method': 'predefined'},
                annotation_path=xml_path,
                annotation_format=IMPORT_FORMAT,
            )
            task.fetch()
            if task.size != len(files):
                sys.exit(f'{name}: CVAT tiene {task.size} imágenes y se subieron {len(files)}; revisar la tarea {task.id}.')
            jobs = task.get_jobs()
            if assignee_id is not None:
                for job in jobs:
                    job.update({'assignee': assignee_id})
            print(f'  tarea {task.id} creada, {task.size} imágenes, {len(jobs)} jobs'
                  + (f', asignados a {args.assignee}' if assignee_id is not None else ''))


if __name__ == '__main__':
    main()
