# Etapa 1: compila el Observatorio. Node existe solo en esta etapa: a la
# imagen final pasan únicamente los archivos compilados (dist/).
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# Etapa 2: nginx sirve esos archivos y hace de proxy hacia la API (nginx.conf).
FROM nginx:1.27-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
