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
