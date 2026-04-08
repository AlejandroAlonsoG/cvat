from cvat.settings.production import *
import ldap
from django_auth_ldap.config import LDAPSearch

IAM_TYPE = 'LDAP'

AUTH_LDAP_SERVER_URI = "ldap://192.168.22.5"

AUTH_LDAP_USER_SEARCH = LDAPSearch(
    "ou=Users,dc=vpu,dc=eps,dc=uam,dc=es",
    ldap.SCOPE_SUBTREE,
    "(uid=%(user)s)"
)

AUTH_LDAP_USER_ATTR_MAP = {
    "first_name": "givenName",
    "last_name": "sn",
    "email": "mail",
}

DJANGO_AUTH_LDAP_GROUPS = {
    'admin':[],
    'user': [],
    'builder': [],
    'worker':[]
}

# --- CORRECTED VARIABLE NAME ---
# Overrides CVAT's default global assignment of 'user'
IAM_DEFAULT_ROLE = 'worker'

AUTHENTICATION_BACKENDS +=['django_auth_ldap.backend.LDAPBackend']

EMAIL_BACKEND = 'django.core.mail.backends.smtp.EmailBackend'
EMAIL_HOST = '192.168.22.12'
EMAIL_PORT = 25
EMAIL_USE_TLS = False
DEFAULT_FROM_EMAIL = 'cvat@vpu.eps.uam.es'