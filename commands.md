## 0. It is a service now — normally you do nothing

systemctl --user status cvat.service cvat-watchdog.timer cvat-backup.timer
journalctl --user -u cvat-watchdog.service -n 30 --no-pager     # what the watchdog has been doing
ls -lh ~/cvat-backups/                                         # 14 dailies + 8 weeklies, 03:30

# Boot and OOM both recover on their own: docker.service ExecStartPre reaps the stale
# runc state, then restart:always brings the containers back. Measured 2026-10-15:
# SIGKILL dockerd -> API 200 again in 1m59s, unattended, postgres shut down cleanly.
# The watchdog (every 30 min) is only a backstop for what that cannot fix.

# Before working on the stack by hand, stand the watchdog down so it cannot fight you:
touch ~/.cvat-maintenance
rm ~/.cvat-maintenance        # re-arm when done

# Manual equivalents of what the service does:
~/bin/cvat-up.sh              # compose up -d, idempotent
~/bin/cvat-reap.sh -n         # dry run: show orphans/stale runc state
~/bin/cvat-reap.sh            # reap them
~/bin/cvat-watchdog.sh        # one watchdog pass now
~/bin/cvat-backup.sh          # one backup now

# NEVER sudo any of the above — the stack is on the rootless daemon and the
# scripts refuse to run as root. Only §0b needs root.

## 0b. Root setup — ONE TIME, needed for reboots to work

# Without this, rootless docker fails at every boot (see §2) and the stack never starts.
sudo cp /tmp/rootlesskit-apparmor.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now rootlesskit-apparmor.service

# Optional: make aag's slice a worse OOM target when other users fill the RAM.
sudo mkdir -p /etc/systemd/system/user@10096.service.d
sudo cp /tmp/user-memory.conf /etc/systemd/system/user@10096.service.d/memory.conf
sudo systemctl daemon-reload

cd ~/Desktop/rhome/aag/cvat
export http_proxy="http://192.168.22.3:8080"
export https_proxy="http://192.168.22.3:8080"
export HTTP_PROXY="http://192.168.22.3:8080"
export HTTPS_PROXY="http://192.168.22.3:8080"
export no_proxy="localhost,127.0.0.1,.vpu.eps.uam.es"
export NO_PROXY="localhost,127.0.0.1,.vpu.eps.uam.es"

CVAT_HOST=192.168.23.228 docker compose \
  -f docker-compose.yml \
  -f docker-compose.dev.yml \
  -f components/serverless/docker-compose.serverless.yml \
  -f docker-compose.override.yml \
  up --build -d


## 2. If "Cannot connect to the Docker daemon at .../10096/docker.sock" or `fork/exec /proc/self/exe: permission denied`.

sudo apparmor_parser -r /etc/apparmor.d/rootlesskit
systemctl --user reset-failed docker.service
systemctl --user start docker

## 3. If cvat_server hangs on wait-for-it

ps -ef | grep -i kvrocks | grep -v grep
kill -TERM <PID> <PID>          # graceful, so the WAL flushes
docker restart cvat_redis_ondisk cvat_server

## 4. If login returns "Server Error (500)" and cvat_server logs MultipleObjectsReturned

docker logs --tail 50 cvat_server                  # confirm: User.MultipleObjectsReturned ... it returned 2
docker exec cvat_db psql -U root -d cvat -c "select ctid,xmin,xmax,id,username,last_login from auth_user order by id;"

# backup first
docker exec cvat_db pg_dump -U root -d cvat -Fc -f /tmp/cvat.dump
docker cp cvat_db:/tmp/cvat.dump ~/cvat_db_$(date +%F).dump

# delete the stale copies (adjust the cutoff date + user id), then rebuild the indexes
docker exec -i cvat_db psql -U root -d cvat <<'SQL'
BEGIN;
SET LOCAL session_replication_role = replica;   -- don't fire the deferred FK checks
DELETE FROM engine_profile WHERE user_id = 1 AND last_activity_date < '2026-09-01';
DELETE FROM auth_user      WHERE id = 1      AND last_login         < '2026-09-01';
COMMIT;
SQL
docker exec cvat_db psql -U root -d cvat -c "REINDEX TABLE auth_user;" -c "REINDEX TABLE engine_profile;" -c "VACUUM ANALYZE auth_user, engine_profile;"

# expect DELETE 1 twice, then 3 = 3. No restart needed, just log in again.
docker exec cvat_db psql -U root -d cvat -c "select count(*), count(distinct id) from auth_user;"

# which tables are affected (Sep 2026: only auth_user + engine_profile, user id 1)
docker exec cvat_db psql -U root -d cvat -At -c "select format('select %L, count(*) from %I where xmax::text::bigint <> 0;', relname, relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace and n.nspname='public' where relkind='r';" | docker exec -i cvat_db psql -U root -d cvat -At -F'|' | awk -F'|' '$2+0>0'

## Don't touch

`phdalex_webapp-*` (port 8081, root daemon) and the stale root-daemon `cvat_*` containers.
