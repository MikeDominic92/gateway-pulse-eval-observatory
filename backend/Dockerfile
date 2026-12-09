# GatewayPulse API (FastAPI + Uvicorn). Zero keys required; mock mode by default.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONPATH=/app \
    APP_LLM_MODE=mock \
    APP_DEFAULT_PROFILE=openrouter-multi-provider

WORKDIR /app

COPY requirements.txt /app/requirements.txt
RUN pip install -r /app/requirements.txt

COPY . /app

RUN useradd --create-home --uid 10001 gatewaypulse && chown -R gatewaypulse /app
USER gatewaypulse

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
