FROM node:24-bookworm-slim AS visitor
WORKDIR /build
COPY visitor-web/package.json visitor-web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY visitor-web/ ./
RUN npm run build

FROM python:3.12-slim AS dependencies
WORKDIR /app
COPY requirements.lock .
RUN pip install --no-cache-dir --prefix=/install --only-binary=:all: -r requirements.lock

FROM python:3.12-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
COPY --from=dependencies /install /usr/local
RUN python -c "import PIL; assert PIL.__version__ == '13.0.0'"
COPY api ./api
COPY migrations ./migrations
COPY admin-web ./admin-web
COPY hosted-web ./hosted-web
COPY --from=visitor /build/dist ./visitor-web/dist
COPY deploy/staging.py ./
USER 10001:10001
ENTRYPOINT ["python", "-m", "staging"]

