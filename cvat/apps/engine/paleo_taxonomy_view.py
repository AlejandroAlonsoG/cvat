# Copyright (C) CVAT.ai Corporation
#
# SPDX-License-Identifier: MIT

"""Read-only endpoint exposing the paleontological taxonomic standard.

Kept apart from ``paleo_taxonomy`` so that the parser stays importable without
CVAT's server dependencies.
"""

from __future__ import annotations

from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from cvat.apps.engine.paleo_taxonomy import TaxonomyStandardError, get_standard


@extend_schema(exclude=True)
@api_view(["GET"])
# An explicit list is required: the project default is PolicyEnforcer, which
# asserts the view exposes 'iam_permission_class'. This resource is a static
# reference table with no object to authorize against, so plain authentication
# is the right check -- same approach as ServerViewSet.about.
@permission_classes([IsAuthenticated])
def taxonomy_standard(request):
    del request  # the standard is identical for every user

    try:
        standard = get_standard()
    except TaxonomyStandardError as exc:
        # 503 rather than 500: the UI treats it as "no standard available" and
        # falls back to rendering the plain legacy attribute fields.
        return Response({"detail": str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)

    return Response(standard)
