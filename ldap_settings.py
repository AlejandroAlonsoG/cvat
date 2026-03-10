from cvat.settings.production import *
import ldap
from django_auth_ldap.config import LDAPSearch

IAM_TYPE = 'LDAP'

# Pointing to the specific LDAP server from your conf file
AUTH_LDAP_SERVER_URI = "ldap://192.168.22.5"

# No BIND_DN or PASSWORD needed assuming anonymous binding is allowed (based on your host conf)

# The exact Search Base for users in your infrastructure
AUTH_LDAP_USER_SEARCH = LDAPSearch(
    "ou=Users,dc=vpu,dc=eps,dc=uam,dc=es", 
    ldap.SCOPE_SUBTREE, 
    "(uid=%(user)s)"
)

# Map university LDAP attributes to Django
AUTH_LDAP_USER_ATTR_MAP = {
    "first_name": "givenName",
    "last_name": "sn",
    "email": "mail",
}

# Ensure LDAP backend is loaded
AUTHENTICATION_BACKENDS += ['django_auth_ldap.backend.LDAPBackend']
