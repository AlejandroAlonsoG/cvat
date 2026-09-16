#!/usr/bin/env python3
# Copyright (C) CVAT.ai Corporation
#
# SPDX-License-Identifier: MIT

"""Align a CVAT label's attributes with the taxonomic standard.

The simplified workspace drives every rank from the standard sheet, which means
the ranks have to be `text` attributes: CVAT refuses to store a `select` value
that is not in the label's own list (cvat-core/src/object-utils.ts), so a
`select` rank could never hold a value the sheet gained later.

This script reads the ranks straight from the standard -- the same parser the
server uses -- and reports what the label is missing. It prints the plan and
exits; pass --apply to send it.

    python sync_taxonomy_label.py --host http://192.168.23.228 --project-id 1 \
        --standard ../../../datasets/standard_taxo/estandard_taxo.xlsx -u admin

Existing values are never touched: adding an attribute leaves the stored
annotations alone, and switching macroclass from select to text keeps whatever
it already holds.
"""

from __future__ import annotations

import argparse
import base64
import getpass
import importlib.util
import json
import os
import sys
import urllib.error
import urllib.request

_HERE = os.path.dirname(os.path.abspath(__file__))
_PARSER_PATH = os.path.join(_HERE, "..", "..", "cvat", "apps", "engine", "paleo_taxonomy.py")


def _load_parser():
    """Import the server's parser by path.

    Importing cvat.apps.engine as a package would pull in Django, which this
    script does not need and probably does not have.
    """
    path = os.path.normpath(_PARSER_PATH)
    spec = importlib.util.spec_from_file_location("paleo_taxonomy", path)
    if spec is None or spec.loader is None:
        raise SystemExit(f"Cannot load the standard parser from {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# ---------------------------------------------------------------------------
# Minimal CVAT REST client
# ---------------------------------------------------------------------------

class Client:
    def __init__(self, host: str, token: str | None = None):
        self.host = host.rstrip("/")
        self.token = token
        self.basic: str | None = None

    def request(self, method: str, path: str, payload: dict | None = None) -> dict:
        url = f"{self.host}{path}"
        data = json.dumps(payload).encode() if payload is not None else None

        request = urllib.request.Request(url, data=data, method=method)
        # CVAT only renders its vendor media type; plain application/json gets a 406.
        request.add_header("Accept", "application/vnd.cvat+json")
        if data is not None:
            request.add_header("Content-Type", "application/json")
        if self.token:
            request.add_header("Authorization", f"Token {self.token}")
        elif self.basic:
            request.add_header("Authorization", f"Basic {self.basic}")

        try:
            # The standard is served over the site's own host; no proxy.
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with opener.open(request, timeout=60) as response:
                body = response.read().decode()
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode(errors="replace")[:600]
            raise SystemExit(f"{method} {path} failed: HTTP {exc.code}\n{detail}") from exc
        except urllib.error.URLError as exc:
            raise SystemExit(f"{method} {path} failed: {exc.reason}") from exc

        return json.loads(body) if body else {}

    def use_basic_auth(self, username: str, password: str) -> None:
        """Authenticate each request with HTTP Basic.

        Preferred over /api/auth/login, which would leave a persistent API token
        behind in the database. Basic auth goes through the same Django backends,
        LDAP included.
        """
        credentials = f"{username}:{password}".encode()
        self.basic = base64.b64encode(credentials).decode()


# ---------------------------------------------------------------------------
# Planning
# ---------------------------------------------------------------------------

def build_plan(rank_attrs: list[str], label: dict) -> tuple[list[dict], list[str]]:
    """Return the attributes to submit and a human-readable description."""
    existing = {attr["name"]: attr for attr in label.get("attributes", [])}

    submitted: list[dict] = []
    notes: list[str] = []

    for name in rank_attrs:
        current = existing.get(name)

        if current is None:
            submitted.append({
                "name": name,
                "mutable": False,
                "input_type": "text",
                "default_value": "",
                "values": [],
            })
            notes.append(f"  + add    {name:24s} (text)")
            continue

        if current["input_type"] != "text":
            submitted.append({
                "id": current["id"],
                "name": name,
                "mutable": current.get("mutable", False),
                "input_type": "text",
                "default_value": "",
                "values": [],
            })
            notes.append(
                f"  ~ change {name:24s} {current['input_type']} -> text "
                f"(stored values kept)"
            )
        else:
            notes.append(f"  = keep   {name:24s} (text)")

    for name, attr in existing.items():
        if name not in rank_attrs:
            notes.append(f"  . leave  {name:24s} ({attr['input_type']}, not a rank in the standard)")

    return submitted, notes


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--host", default="http://localhost", help="CVAT base URL.")
    parser.add_argument("--project-id", type=int, help="Project whose label is patched.")
    parser.add_argument("--label", default="Metadata", help="Label name (default: Metadata).")
    parser.add_argument("--standard", default=None, help="Path to the standard .xlsx.")
    parser.add_argument("--sheet", default=None, help="Worksheet name (default: Limpia).")
    parser.add_argument("-u", "--username")
    parser.add_argument("-p", "--password", help="Prompted for when omitted.")
    parser.add_argument("--token", help="Use an existing API token instead of logging in.")
    parser.add_argument("--apply", action="store_true", help="Send the change (otherwise dry run).")
    parser.add_argument("--dump-spec", action="store_true",
                        help="Print the full label spec as JSON and exit, for creating a new project by hand.")
    args = parser.parse_args()

    taxonomy = _load_parser()
    standard_path = args.standard or taxonomy.DEFAULT_STANDARD_PATH
    sheet = args.sheet or taxonomy.DEFAULT_SHEET_NAME

    standard = taxonomy.read_standard(standard_path, sheet)
    rank_attrs = [level["attr"] for level in standard["levels"]]
    print(f"Standard: {standard_path} [{sheet}] -> {len(rank_attrs)} ranks, {len(standard['rows'])} branches")

    if args.dump_spec:
        print(json.dumps({
            "name": args.label,
            "type": "tag",
            "attributes": [
                {"name": name, "mutable": False, "input_type": "text", "default_value": "", "values": []}
                for name in rank_attrs
            ],
        }, indent=2))
        return 0

    if args.project_id is None:
        parser.error("--project-id is required unless --dump-spec is used")

    client = Client(args.host, args.token)
    if not client.token:
        if not args.username:
            parser.error("--username is required unless --token is given")
        client.use_basic_auth(args.username, args.password or getpass.getpass(f"Password for {args.username}: "))

    project = client.request("GET", f"/api/projects/{args.project_id}")
    labels_page = client.request("GET", f"/api/labels?project_id={args.project_id}&page_size=100")
    labels = labels_page.get("results", [])

    label = next((item for item in labels if item["name"] == args.label), None)
    if label is None:
        available = ", ".join(sorted(item["name"] for item in labels)) or "(none)"
        raise SystemExit(f"Project {args.project_id} has no label {args.label!r}. Available: {available}")

    print(f"Project: {project.get('name')!r} (id {args.project_id}), label {args.label!r} (id {label['id']})\n")

    submitted, notes = build_plan(rank_attrs, label)
    print("\n".join(notes))

    changes = sum(1 for note in notes if note.strip().startswith(("+", "~")))
    if not changes:
        print("\nNothing to do: the label already matches the standard.")
        return 0

    if not args.apply:
        print(f"\n{changes} change(s) pending. Re-run with --apply to send them.")
        return 0

    client.request("PATCH", f"/api/projects/{args.project_id}", {
        "labels": [{"id": label["id"], "name": label["name"], "attributes": submitted}],
    })
    print(f"\nApplied {changes} change(s). Annotators must reload any open job to pick up the new schema.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
