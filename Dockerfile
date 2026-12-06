# Backend: FastAPI con el agente. La pantalla va en su propia imagen
# (frontend/Dockerfile); ver docker-compose.yml.
FROM python:3.12-slim

# ffmpeg para preparar y renderizar video.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

# Editable (-e) a propósito: config.py calcula PROJECT_ROOT desde su propia
# ubicación, así data/ y storage/ quedan en /app como en desarrollo.
COPY pyproject.toml ./
COPY src/ src/
RUN pip install -e ".[video]"

COPY data/ data/

EXPOSE 8000
CMD ["uvicorn", "yourebrand.api.app:app", "--host", "0.0.0.0", "--port", "8000"]
