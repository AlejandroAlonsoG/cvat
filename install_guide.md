# 🚀 Standalone CVAT Installation Guide (UAM / VPU)

**Features:** Corporate Proxy Bypass, UAM LDAP Integration, Internal Email Relay, Custom UI build, and GPU AI Model Deployment (SAM).

---

## ⚠️ READ THIS FIRST — How this install actually works

This machine runs **rootless Docker**, not the normal system (root) Docker daemon. Almost every confusing failure on this box traces back to mixing up the two daemons. Understand this section and you will save yourself hours.

### Two separate Docker daemons live on this machine

| | Rootless daemon (THE ONE WE USE) | Root daemon (DO NOT USE for CVAT) |
|---|---|---|
| Command | `docker ...` (no sudo) | `sudo docker ...` |
| Socket | `/run/user/10096/docker.sock` | `/var/run/docker.sock` |
| Context | `docker context ls` shows `rootless *` | `default` |
| Our CVAT images | ✅ `cvat/server:dev`, `cvat/ui:dev` | ❌ none |
| Our CVAT data volumes | ✅ `cvat_cvat_db`, `cvat_cvat_data`, … | (only stale/old copies) |
| The other lab app (phdAlex, :8081) | ✅ runs here | — |

**Golden rules:**

1. **NEVER run CVAT with `sudo`.** Run every `docker` / `docker compose` command as your normal user (`aag`). Using `sudo` talks to a *different, empty* daemon and will appear to "build everything from scratch" or "lose all your data". It is the #1 cause of breakage on this box.
2. `sudo` is only needed for **installing binaries** into `/usr/local` (Steps 1 & 8) — never for running CVAT.
3. `docker compose` must be run from the CVAT directory: `cd ~/Desktop/rhome/aag/cvat`. The bare `docker`/`docker volume` commands work from anywhere because they reference containers by name.
4. **The other app `phdAlex_WebApp` (port 8081) is untouchable.** Never stop, remove, or modify any `phdalex*` container or volume.

### Confirm you're on the right daemon

```bash
docker context ls          # the line with '*' should say: rootless
docker images | grep cvat  # should list cvat/server:dev and cvat/ui:dev
```

If those look right, you never need `sudo` for CVAT again.

---

## Prerequisites: Define Your Environment

> ⚠️ **Do NOT include the angle brackets when typing commands.** The `<...>` below are just markdown formatting. Type the bare value: `http://192.168.22.3:8080` — never `<http://192.168.22.3:8080>`. Including them causes `proxyconnect tcp: lookup <http: no such host` build failures.

Export the proxy variables and set `CVAT_HOST` to the **real IP** of this machine (so it's reachable across the intranet without an SSH tunnel). Traefik only routes requests whose `Host:` header matches `CVAT_HOST`, so this must be the IP people type in the browser.

```bash
export http_proxy="http://192.168.22.3:8080"
export https_proxy="http://192.168.22.3:8080"
export HTTP_PROXY="http://192.168.22.3:8080"
export HTTPS_PROXY="http://192.168.22.3:8080"
export no_proxy="localhost,127.0.0.1,host.docker.internal"
export NO_PROXY="localhost,127.0.0.1,host.docker.internal"

# The IP address of the server hosting CVAT (browse to http://CVAT_HOST:8080)
export CVAT_HOST="192.168.23.228"
```

---

## Step 1: Install Docker Compose V2 (one-time, needs sudo)

`sudo` is fine here — we're only writing a binary to `/usr/local`, not running CVAT.

```bash
sudo mkdir -p /usr/local/lib/docker/cli-plugins
sudo curl -x "$http_proxy" -SL "https://github.com/docker/compose/releases/download/v2.26.1/docker-compose-linux-x86_64" -o /usr/local/lib/docker/cli-plugins/docker-compose
sudo chmod +x /usr/local/lib/docker/cli-plugins/docker-compose

# Verify (run as your user, against the rootless daemon)
docker compose version    # should output v2.26.1
```

---

## Step 2: Clone CVAT & Configure the Docker Proxy

```bash
git clone https://github.com/cvat-ai/cvat
cd cvat
```

Tell the **rootless** Docker daemon how to pull base images through the proxy. Note: this is your **user** config only — we do NOT touch `/root/.docker` because we never use the root daemon.

```bash
mkdir -p ~/.docker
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
```

---

## Step 3: Configure Yarn for the UI Build

The dev compose builds the UI from source, so Yarn must use the proxy. Create `.yarnrc.yml` in the `cvat` root:

```bash
cat <<EOF > .yarnrc.yml
nodeLinker: node-modules
httpProxy: "$http_proxy"
httpsProxy: "$https_proxy"
enableStrictSsl: false
EOF
```

---

## Step 4: Configure UAM LDAP & Email Settings

Create `ldap_settings.py` in the `cvat` root. This handles AD login, default role, and the internal UAM email relay (raw IP to dodge Docker DNS issues).

```bash
nano ldap_settings.py
```

```python
from cvat.settings.production import *
import ldap
from django_auth_ldap.config import LDAPSearch

IAM_TYPE = 'LDAP'

# --- 1. LDAP CONNECTION ---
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

# --- 2. ROLE & SECURITY ---
# Prevents a 500 error during a user's first login
DJANGO_AUTH_LDAP_GROUPS = {
    'admin': [], 'user': [], 'builder': [], 'worker': []
}
# Force new LDAP users to "worker" so they can't consume server space
IAM_DEFAULT_ROLE = 'worker'
AUTHENTICATION_BACKENDS += ['django_auth_ldap.backend.LDAPBackend']

# --- 3. EMAIL ---
# Raw IP of smtp.vpu.eps.uam.es to bypass Docker DNS errors
EMAIL_BACKEND = 'django.core.mail.backends.smtp.EmailBackend'
EMAIL_HOST = '192.168.22.12'
EMAIL_PORT = 25
EMAIL_USE_TLS = False
DEFAULT_FROM_EMAIL = 'cvat@vpu.eps.uam.es'
```

---

## Step 5: Create the Docker Compose Override (rootless-aware)

This file is the heart of the local config. It does four things:

1. **Mounts the rootless socket** (`/run/user/10096/docker.sock`) into the containers that need the Docker API — **traefik** (service discovery) and **nuclio** (building/running model containers). Without this, traefik and nuclio crash with `permission denied ... /var/run/docker.sock` because they default to the root daemon's socket path.
2. **Publishes traefik on 8080/8090** and runs it as `root` (needed for socket access).
3. **Injects proxy + LDAP + email** into the server and all workers via YAML anchors (`&cvat_env`, `&cvat_vols`).
4. **Blanks the proxy** for traefik/opa so internal Docker traffic isn't sent out to the corporate proxy ("proxy poisoning").

> 🔑 If you are on a different machine, replace `10096` with your own UID (`id -u`).

```bash
nano docker-compose.override.yml
```

```yaml
services:
  traefik:
    user: root
    volumes:
      # Rootless socket — required for traefik service discovery
      - /run/user/10096/docker.sock:/var/run/docker.sock:ro
    ports:
      - "8080:8080"
      - "8090:8090"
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

  # Rootless Docker: mount the user-level socket so nuclio can build/run model
  # containers. Without this nuclio restarts forever ("permission denied while
  # trying to connect to the docker API at unix:///var/run/docker.sock").
  nuclio:
    volumes:
      - /run/user/10096/docker.sock:/var/run/docker.sock

  cvat_server:
    environment: &cvat_env
      DJANGO_SETTINGS_MODULE: 'settings'
      http_proxy: 'http://192.168.22.3:8080'
      https_proxy: 'http://192.168.22.3:8080'
      no_proxy: 'localhost,127.0.0.1,host.docker.internal,cvat_db,cvat_redis_inmem,cvat_redis_ondisk,cvat_opa,opa,nuclio,traefik,cvat_ui,cvat_server,cvat_vector,vector,cvat_clickhouse,clickhouse,db,redis'
      # Native CVAT email settings (raw IP of the UAM relay)
      DJANGO_EMAIL_HOST: '192.168.22.12'
      DJANGO_EMAIL_PORT: 25
      DJANGO_DEFAULT_FROM_EMAIL: 'cvat@vpu.eps.uam.es'
    volumes: &cvat_vols
      - ./ldap_settings.py:/home/django/settings.py:ro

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

  # Background worker responsible for sending emails
  cvat_worker_utils:
    environment: *cvat_env
    volumes: *cvat_vols
```

---

## Step 6: Build and Launch CVAT (NO sudo)

> ⚠️ **No `sudo`. No `-E`.** Run as your user, from the `cvat` directory. `sudo` here points at the empty root daemon — the classic "it rebuilt everything / my data is gone" trap.

```bash
cd ~/Desktop/rhome/aag/cvat

# 1. Build (only needed the first time, or after code changes)
CVAT_HOST=192.168.23.228 docker compose -f docker-compose.yml \
               -f docker-compose.dev.yml \
               -f components/serverless/docker-compose.serverless.yml \
               -f docker-compose.override.yml \
               build \
               --build-arg http_proxy=$http_proxy \
               --build-arg https_proxy=$https_proxy \
               --build-arg no_proxy="localhost,127.0.0.1,host.docker.internal"

# 2. Start the cluster
CVAT_HOST=192.168.23.228 docker compose -f docker-compose.yml \
               -f docker-compose.dev.yml \
               -f components/serverless/docker-compose.serverless.yml \
               -f docker-compose.override.yml \
               up -d
```

**Daily start/stop** (images already built — no rebuild needed):

```bash
cd ~/Desktop/rhome/aag/cvat
# start
CVAT_HOST=192.168.23.228 docker compose -f docker-compose.yml -f docker-compose.dev.yml -f components/serverless/docker-compose.serverless.yml -f docker-compose.override.yml up -d
# stop (keeps data volumes)
CVAT_HOST=192.168.23.228 docker compose -f docker-compose.yml -f docker-compose.dev.yml -f components/serverless/docker-compose.serverless.yml -f docker-compose.override.yml stop
```

### Verify it's actually up

```bash
# All containers should be Up; nothing "Restarting"
docker ps --format '{{.Names}}\t{{.Status}}' | grep -E 'cvat|traefik|nuclio'

# Health check — MUST send the correct Host header (traefik routes by CVAT_HOST)
curl -s -o /dev/null -w "UI  -> %{http_code}\n"  -H "Host: $CVAT_HOST" http://localhost:8080/
curl -s -o /dev/null -w "API -> %{http_code}\n"  -H "Host: $CVAT_HOST" http://localhost:8080/api/server/about
```

Both should return `200`. Then open **`http://192.168.23.228:8080`** in a browser (use the IP, not `localhost` — traefik only serves the `CVAT_HOST` hostname).

---

## Step 7: Account & Email Setup (NO sudo)

**1. Create the master superuser:**

```bash
docker exec -it cvat_server bash -ic 'python3 manage.py createsuperuser'
```

**2. Promote your LDAP account to Admin** (replace `aag` with your LDAP username — log in once first so the account exists):

```bash
docker exec -it cvat_server bash -ic 'python3 manage.py shell -c "from django.contrib.auth.models import User, Group; u = User.objects.get(username=\"aag\"); u.groups.add(Group.objects.get(name=\"admin\")); u.is_superuser=True; u.is_staff=True; u.save()"'
```

**3. Fix invitation-email links** (replace the default `example.com`):

```bash
docker exec -it cvat_server bash -ic 'python3 manage.py shell -c "from django.contrib.sites.models import Site; site = Site.objects.get(id=1); site.domain = \"192.168.23.228:8080\"; site.name = \"CVAT VPU\"; site.save()"'
```

---

## Step 8: Deploy AI Models (SAM) to the GPU

**1. Install `nuctl`** (sudo OK — installing a binary):

```bash
sudo curl -x "$http_proxy" -SL "https://github.com/nuclio/nuclio/releases/download/1.13.0/nuctl-1.13.0-linux-amd64" -o /usr/local/bin/nuctl
sudo chmod +x /usr/local/bin/nuctl
```

**2. Configure SAM proxy settings.** Edit `serverless/pytorch/facebookresearch/sam/nuclio/function-gpu.yaml` and inject the proxy in **two** places (`spec.env` and `build.directives.preCopy`):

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
      value: 'http://192.168.22.3:8080'
    - name: https_proxy
      value: 'http://192.168.22.3:8080'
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
          value: curl -O https://dl.fbaipublicfiles.com/segment_anything/sam_vit_h_4b8939.pth
```

**3. Deploy** (NO sudo — the deploy script talks to the rootless daemon and builds the model image there; `sudo` would build it on the wrong daemon where nuclio can't see it):

```bash
env PATH=$PATH:/usr/local/bin ./serverless/deploy_gpu.sh serverless/pytorch/facebookresearch/sam/nuclio/
```

Check it deployed:

```bash
nuctl get functions
# or browse the nuclio dashboard at http://localhost:8070
```

---

## Step 9: Organization & Work Distribution

Users can't run AI models unless they're in an Organization and assigned to the parent Task.

**Add colleagues:**
1. Colleague logs in once to create their profile.
2. As Admin, create an Organization (e.g. `VPU`).
3. Switch your active workspace to `VPU`.
4. Create the Project/Task and assign it.

**"Missing email" workaround** (LDAP user without an email → the UI "Invite Member" button fails):
1. Username (top right) → **Admin page**.
2. `Organizations` section → **Memberships** → **Add Membership**.
3. Pick the user + Organization (`VPU`), set role **Worker**, save.

*(Colleagues must switch their active workspace to the Organization or they won't see the tasks.)*

---

## Step 10: Managing GPU Resources (VRAM)

SAM uses ~**6577 MiB** of VRAM. Toggle it off/on to free the GPU for training.

**Turn SAM OFF** (no sudo):

```bash
/usr/local/bin/nuctl delete function pth-facebookresearch-sam-vit-h
```

**Turn SAM ON** (no sudo):

```bash
env PATH=$PATH:/usr/local/bin ./serverless/deploy_gpu.sh serverless/pytorch/facebookresearch/sam/nuclio/
```

*(The 2.5 GB weights are cached, so redeploy takes seconds.)*

---

## 🔧 Troubleshooting (real incidents on this box)

### "It was working, now it rebuilds everything / data looks empty"
You ran a command with **`sudo`**, hitting the empty root daemon. Re-run **without sudo**, from the `cvat` directory. Confirm with `docker context ls` (should show `rootless *`) and `docker images | grep cvat`.

### `bind: address already in use` on port 8070 (nuclio won't start)
A stale CVAT/nuclio from a previous **`sudo`** run is squatting on the port in the *root* daemon. Find and remove ONLY the cvat/nuclio containers there (never `phdalex*`):

```bash
sudo ss -ltnp | grep ':8070'                     # see who owns it
sudo docker ps -a --format '{{.Names}}\t{{.Status}}\t{{.Ports}}'   # find stale cvat_*/nuclio
sudo docker rm -f nuclio cvat_ui cvat_server cvat_db cvat_redis_inmem cvat_redis_ondisk cvat_clickhouse cvat_opa
```

Then start CVAT normally (no sudo). **Note:** `docker rm` removes containers but NOT volumes — your old data on the root daemon's volumes is preserved (see Backup & Restore).

### nuclio keeps restarting: `permission denied ... /var/run/docker.sock`
The `nuclio:` socket mount is missing from `docker-compose.override.yml` (Step 5). Add it and recreate just nuclio:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml -f components/serverless/docker-compose.serverless.yml -f docker-compose.override.yml up -d nuclio
docker logs --tail 20 nuclio   # should be healthy, no permission errors
```

### Browser shows 404 / "page not found"
Traefik routes by `Host:` header = `CVAT_HOST`. Use the real IP **`http://192.168.23.228:8080`**, not `localhost`. A `curl localhost:8080` returning 404 is normal; `curl -H "Host: 192.168.23.228" ...` returns 200.

### `no such file or directory: docker-compose.dev.yml`
You're in the wrong folder. `cd ~/Desktop/rhome/aag/cvat` first — `docker compose` reads the compose files by relative path.

### A container is `Created` but never `Up`
Just start it: `docker start <name>` (e.g. `docker start cvat_ui`). Then re-run `docker compose ... up -d` to settle the rest.

### `proxyconnect tcp: dial tcp: lookup <http: no such host` during build
Your shell has the proxy set with literal angle brackets (e.g. `http_proxy='<http://192.168.22.3:8080>'`). This happens when you copy-paste the proxy URL including the markdown `<` `>` characters. Diagnose and fix:

```bash
# Check — if you see <http://... in the output, that's the bug
echo "http_proxy='${http_proxy}'"

# Fix — re-export without angle brackets
export http_proxy="http://192.168.22.3:8080"
export https_proxy="http://192.168.22.3:8080"
export HTTP_PROXY="http://192.168.22.3:8080"
export HTTPS_PROXY="http://192.168.22.3:8080"
export no_proxy="localhost,127.0.0.1,.vpu.eps.uam.es"
export NO_PROXY="localhost,127.0.0.1,.vpu.eps.uam.es"
```

Then retry the compose command. Note: this fix only lasts for the current terminal session. Open a fresh terminal and the env will be clean again (values come from `/etc/environment` which is already correct).

---

## 💾 Backup & Restore (DB + media)

CVAT data lives in two rootless volumes:
- **`cvat_cvat_db`** — Postgres database (users, projects, tasks, annotations).
- **`cvat_cvat_data`** — uploaded media (images/videos) for tasks. **The DB references these files**, so the two must be kept together — restoring one without the other gives tasks with no images, or images with no tasks.

### Back up the database

```bash
docker exec cvat_db bash -c 'pg_dump -U root -d cvat' | gzip > ~/cvat_db_$(date +%F).sql.gz
```

### Back up the media volume

```bash
docker run --rm -v cvat_cvat_data:/data -v ~:/backup alpine \
  tar -C /data -czf /backup/cvat_data_$(date +%F).tar.gz .
```

### Restore the database (into a stopped/empty stack)

```bash
# stop app containers (keep cvat_db running)
docker stop cvat_server cvat_ui cvat_worker_import cvat_worker_export cvat_worker_annotation cvat_worker_webhooks cvat_worker_utils cvat_worker_chunks cvat_worker_consensus cvat_worker_quality_reports

# drop + recreate + load
docker cp ~/cvat_db_YYYY-MM-DD.sql.gz cvat_db:/tmp/restore.sql.gz
docker exec cvat_db psql -U root -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='cvat' AND pid<>pg_backend_pid();"
docker exec cvat_db psql -U root -d postgres -c "DROP DATABASE cvat;"
docker exec cvat_db psql -U root -d postgres -c "CREATE DATABASE cvat OWNER root;"
docker exec cvat_db bash -c "gzip -dc /tmp/restore.sql.gz | psql -U root -d cvat"

# bring the stack back
docker compose -f docker-compose.yml -f docker-compose.dev.yml -f components/serverless/docker-compose.serverless.yml -f docker-compose.override.yml up -d
```

### Restore the media volume

```bash
docker run --rm -v cvat_cvat_data:/data -v ~:/backup alpine \
  sh -c 'tar -C /data -xzf /backup/cvat_data_YYYY-MM-DD.tar.gz'
```

### Migrating data from the ROOT daemon into rootless (what we did 2026-05-29)

If your real data is stranded in a **root-daemon** volume (e.g. after an accidental `sudo` run), copy it into the rootless volume. The two daemons are isolated, so stream via tar — `sudo docker` reads, plain `docker` writes:

```bash
# DB: dump the old root-daemon volume to a file, then restore as above
sudo docker run --rm -v cvat_cvat_db:/var/lib/postgresql/data -v /tmp:/backup --entrypoint bash postgres:15-alpine -c '
  chown -R postgres:postgres /var/lib/postgresql/data
  su postgres -c "pg_ctl -D /var/lib/postgresql/data -o \"-c listen_addresses=127.0.0.1\" -w start"
  su postgres -c "pg_dump -h 127.0.0.1 -U root -d cvat" | gzip > /backup/cvat_old.sql.gz
  su postgres -c "pg_ctl -D /var/lib/postgresql/data -m fast -w stop"'

# Media: stream root-daemon volume -> rootless volume (preserves owners/perms)
sudo docker run --rm -v cvat_cvat_data:/from alpine sh -c 'tar -C /from -cf - .' \
  | docker run --rm -i -v cvat_cvat_data:/to alpine sh -c 'tar -C /to -xf -'
```

> The Postgres major version of the dump must match the running `cvat_db` (currently **15**). Check the source with:
> `sudo docker run --rm -v cvat_cvat_db:/data alpine cat /data/PG_VERSION`

---

## 📌 Quick reference

| Task | Command (run from `~/Desktop/rhome/aag/cvat`, NO sudo) |
|---|---|
| Start | `CVAT_HOST=192.168.23.228 docker compose -f docker-compose.yml -f docker-compose.dev.yml -f components/serverless/docker-compose.serverless.yml -f docker-compose.override.yml up -d` |
| Stop | same as above with `stop` instead of `up -d` |
| Status | `docker ps --format '{{.Names}}\t{{.Status}}' \| grep cvat` |
| Server logs | `docker logs -f cvat_server` |
| URL | `http://192.168.23.228:8080` (use the IP, not localhost) |
| Nuclio dashboard | `http://localhost:8070` |
| The untouchable other app | phdAlex on `:8081` — never modify |
