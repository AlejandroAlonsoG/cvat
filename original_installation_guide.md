# Cómo instalar CVAT en las MV

# 🚀 Standalone CVAT Installation Guide

**Features:** Corporate Proxy Bypass, UAM LDAP Integration, Internal Email Relay Configuration, Custom UI Compilation, and GPU AI Model Deployment (SAM).

### Prerequisites: Define Your Environment

Before running any commands, export your proxy variables and set `CVAT_HOST` to the **real IP address** of the machine on the network. This allows the platform to be accessed by anyone on the university intranet without an SSH tunnel.

```bash
export HTTP_PROXY="<http://192.168.22.3:8080>"
export HTTPS_PROXY="<http://192.168.22.3:8080>"
export http_proxy="<http://192.168.22.3:8080>"
export https_proxy="<http://192.168.22.3:8080>"
export no_proxy="localhost,127.0.0.1,host.docker.internal"
export NO_PROXY="localhost,127.0.0.1,host.docker.internal"

# The IP address of the server hosting CVAT
export CVAT_HOST="192.168.23.228"
```

### Step 1: Install Docker Compose V2 Manually

To avoid modifying `apt` repositories and potentially breaking NVIDIA GPU drivers, download the Compose V2 binary directly through the proxy:

```bash
sudo mkdir -p /usr/local/lib/docker/cli-plugins
sudo curl -x "$http_proxy" -SL "<https://github.com/docker/compose/releases/download/v2.26.1/docker-compose-linux-x86_64>" -o /usr/local/lib/docker/cli-plugins/docker-compose
sudo chmod +x /usr/local/lib/docker/cli-plugins/docker-compose

# Verify installation (Should output v2.26.1)
sudo docker compose version
```

### Step 2: Clone CVAT & Configure the Global Docker Proxy

Clone the repository:

```bash
git clone <https://github.com/cvat-ai/cvat>
cd cvat
```

Tell the Docker daemon how to pull base images through the proxy (applied to both your user and the root user):

```bash
mkdir -p ~/.docker
sudo mkdir -p /root/.docker

cat <<EOF > ~/.docker/config.json
{
  "proxies": {
    "default": {
      "httpProxy": "$http_proxy",
      "httpsProxy": "$https_proxy",
      "noProxy": "localhost,127.0.0.1,host.docker.internal"
    }
  }
}
EOF

sudo cp ~/.docker/config.json /root/.docker/config.json
```

### Step 3: Configure Yarn for the UI Build

Because the CVAT Developer environment compiles the Custom UI from source, Yarn needs to bypass its default behavior and use your proxy to fetch JavaScript packages. Create a `.yarnrc.yml` file in the `cvat` root directory:

```bash
cat <<EOF > .yarnrc.yml
httpProxy: "$http_proxy"
httpsProxy: "$https_proxy"
enableStrictSsl: false
EOF
```

### Step 4: Configure UAM LDAP & Email Settings

Create a file named `ldap_settings.py` in the `cvat` root folder. This handles Active Directory login, role assignment, and the internal UAM Email relay (bypassing DNS issues by using the raw IP).

```bash
nano ldap_settings.py
```

```python
from cvat.settings.production import *
import ldap
from django_auth_ldap.config import LDAPSearch

IAM_TYPE = 'LDAP'

# --- 1. LDAP CONNECTION CONFIGURATION ---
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

# --- 2. ROLE & SECURITY CONFIGURATION ---
# Prevents a 500 Internal Server Error during a user's first login
DJANGO_AUTH_LDAP_GROUPS = {
    'admin':[], 'user': [], 'builder':[], 'worker':[]
}
# Forces all new LDAP users to become "workers" so they cannot waste server space
IAM_DEFAULT_ROLE = 'worker'
AUTHENTICATION_BACKENDS +=['django_auth_ldap.backend.LDAPBackend']

# --- 3. EMAIL CONFIGURATION ---
# Uses the raw IP of smtp.vpu.eps.uam.es to bypass Docker DNS resolution errors
EMAIL_BACKEND = 'django.core.mail.backends.smtp.EmailBackend'
EMAIL_HOST = '192.168.22.12'
EMAIL_PORT = 25
EMAIL_USE_TLS = False
DEFAULT_FROM_EMAIL = 'cvat@vpu.eps.uam.es'
```

### Step 5: Prevent Internal "Proxy Poisoning"

Create the Docker Compose override file. This uses YAML anchors (`&cvat_env`, `&cvat_vols`) to inject the proxy, LDAP, and Email settings into the server **and all background workers**, while explicitly protecting internal Docker traffic.

```bash
nano docker-compose.override.yml
```

```yaml
services:
  # Force Traefik and OPA to route traffic internally
  traefik:
    environment:
      http_proxy: ''
      https_proxy: ''
      HTTP_PROXY: ''
      HTTPS_PROXY: ''
      no_proxy: ''

  cvat_opa:
    environment:
      http_proxy: ''
      https_proxy: ''
      HTTP_PROXY: ''
      HTTPS_PROXY: ''
      no_proxy: ''

  cvat_server:
    environment: &cvat_env
      DJANGO_SETTINGS_MODULE: 'settings'
      http_proxy: '<http://192.168.22.3:8080>'
      https_proxy: '<http://192.168.22.3:8080>'
      no_proxy: 'localhost,127.0.0.1,host.docker.internal,cvat_db,cvat_redis_inmem,cvat_redis_ondisk,cvat_opa,opa,nuclio,traefik,cvat_ui,cvat_server,cvat_vector,vector,cvat_clickhouse,clickhouse,db,redis'
    volumes: &cvat_vols
      - ./ldap_settings.py:/home/django/settings.py:ro

  # Distribute configs to all workers (Especially cvat_worker_utils for emails)
  cvat_worker_import:
    environment: *cvat_env
    volumes: *cvat_vols

  cvat_worker_export:
    environment: *cvat_env
    volumes: *cvat_vols

  cvat_worker_annotation:
    environment: *cvat_env
    volumes: *cvat_vols

  cvat_worker_webhooks:
    environment: *cvat_env
    volumes: *cvat_vols

  cvat_worker_utils:
    environment: *cvat_env
    volumes: *cvat_vols
```

### Step 6: Build and Launch CVAT

Run the build command with explicit build-args, then start the cluster.

```bash
# 1. Build the images (Injecting build-args for the UI compilation)
sudo -E docker compose -f docker-compose.yml \\
               -f docker-compose.dev.yml \\
               -f components/serverless/docker-compose.serverless.yml \\
               -f docker-compose.override.yml \\
               build \\
               --build-arg http_proxy=$http_proxy \\
               --build-arg https_proxy=$https_proxy \\
               --build-arg HTTP_PROXY=$HTTP_PROXY \\
               --build-arg HTTPS_PROXY=$HTTPS_PROXY \\
               --build-arg no_proxy="localhost,127.0.0.1,host.docker.internal" \\
               --build-arg NO_PROXY="localhost,127.0.0.1,host.docker.internal"

# 2. Start the cluster
sudo -E docker compose -f docker-compose.yml \\
               -f docker-compose.dev.yml \\
               -f components/serverless/docker-compose.serverless.yml \\
               -f docker-compose.override.yml \\
               up -d
```

### Step 7: Account & Email Setup

**1. Create the Master Superuser:**

```bash
sudo docker exec -it cvat_server bash -ic 'python3 manage.py createsuperuser'
```

**2. Promote your personal LDAP account to Admin:**
Give your specific LDAP username (e.g., `aag`) full Admin rights over the system:

```bash
sudo docker exec -it cvat_server bash -ic 'python3 manage.py shell -c "from django.contrib.auth.models import User, Group; u = User.objects.get(username=\\"aag\\"); u.groups.add(Group.objects.get(name=\\"admin\\")); u.is_superuser=True; u.is_staff=True; u.save()"'
```

**3. Configure Email Subjects & Links:**
Change the default `[example.com]` in invitation emails to your proper lab name and IP:

```bash
sudo docker exec -it cvat_server bash -ic 'python3 manage.py shell -c "from django.contrib.sites.models import Site; site = Site.objects.get(id=1); site.domain = \\"192.168.23.228:8080\\"; site.name = \\"CVAT VPU\\"; site.save()"'
```

---

### Step 8: Deploy AI Models (SAM) to the GPU

**1. Install `nuctl` (Nuclio CLI Tool)**

```bash
sudo curl -x "$http_proxy" -SL "<https://github.com/nuclio/nuclio/releases/download/1.13.0/nuctl-1.13.0-linux-amd64>" -o /usr/local/bin/nuctl
sudo chmod +x /usr/local/bin/nuctl
```

**2. Configure the SAM Model Proxy settings**
Edit the SAM GPU configuration file:

```bash
nano serverless/pytorch/facebookresearch/sam/nuclio/function-gpu.yaml
```

Inject the proxy in **two** places (`env` and `build.directives.preCopy`):

```yaml
spec:
  description: Interactive object segmentation with Segment-Anything
  runtime: 'python:3.10'
  handler: main:handler
  eventTimeout: 30s
  env:
    - name: PYTHONPATH
      value: /opt/nuclio/sam
    - name: http_proxy
      value: '<http://192.168.22.3:8080>'
    - name: https_proxy
      value: '<http://192.168.22.3:8080>'
    - name: no_proxy
      value: 'localhost,127.0.0.1,host.docker.internal'

  build:
    image: cvat.pth.facebookresearch.sam.vit_h:latest-gpu
    baseImage: ubuntu:22.04
    directives:
      preCopy:
      # --- BUILD-TIME PROXY ---
        - kind: ENV
          value: http_proxy=http://192.168.22.3:8080
        - kind: ENV
          value: https_proxy=http://192.168.22.3:8080
      # ------------------------
        - kind: ENV
          value: NVIDIA_VISIBLE_DEVICES=all
        - kind: ENV
          value: NVIDIA_DRIVER_CAPABILITIES=compute,utility
        - kind: ENV
          value: DEBIAN_FRONTEND=noninteractive
        - kind: WORKDIR
          value: /opt/nuclio/sam
        - kind: RUN
          value: apt-get update && apt-get -y install curl git python3 python3-pip python-is-python3 ffmpeg libsm6 libxext6 && rm -rf /var/lib/apt/lists/*
        - kind: RUN
          value: pip3 install torch torchvision torchaudio pycocotools matplotlib onnxruntime onnx --no-cache-dir
        - kind: RUN
          value: pip3 install git+https://github.com/facebookresearch/segment-anything.git --no-cache-dir
        - kind: RUN
          value: curl -O <https://dl.fbaipublicfiles.com/segment_anything/sam_vit_h_4b8939.pth>
```

**3. Run the Deployment Script**

```bash
sudo -E env PATH=$PATH:/usr/local/bin ./serverless/deploy_gpu.sh serverless/pytorch/facebookresearch/sam/nuclio/
```

---

### Step 9: Organization & Work Distribution

In CVAT, users cannot execute AI models if they aren't part of an Organization and assigned to the parent Task.

**Standard Workflow to Add Colleagues:**

1. Tell your colleague to log in once to create their profile.
2. Log in as your Admin account and create an Organization (e.g., `VPU`).
3. Switch your active workspace to `VPU`.
4. Create your Project/Task and assign it to your colleague.

**The "Missing Email" Workaround:**
If your LDAP server does not provide an email address for a user, CVAT's standard "Invite Member" button in the UI will fail. To bypass this:

1. Click your username (top right) -> **Admin page**.
2. Scroll down to the `Organizations` section and click on **Memberships**.
3. Click **Add Membership** in the top right.
4. Select the user from the dropdown, select the Organization (`VPU`), set their role to **Worker**, and save.

*(Remind colleagues: When they log in, they must click their name in the top right and **switch their workspace** to the Organization, otherwise they won't see the tasks).*

---

### Step 10: Managing GPU Resources (VRAM)

SAM uses exactly **6577 MiB of VRAM**. If another researcher needs the whole GPU memory for training, you can safely turn SAM off and on.

**To Turn SAM OFF (Free 6.5GB VRAM):**

```bash
sudo /usr/local/bin/nuctl delete function pth-facebookresearch-sam-vit-h
```

**To Turn SAM ON:**

```bash
sudo -E env PATH=$PATH:/usr/local/bin ./serverless/deploy_gpu.sh serverless/pytorch/facebookresearch/sam/nuclio/
```

*(Because Docker caches the 2.5GB weights locally, redeploying takes less than 10 seconds).*