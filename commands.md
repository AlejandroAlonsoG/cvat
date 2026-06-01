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
